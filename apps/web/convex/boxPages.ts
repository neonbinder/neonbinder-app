/**
 * NEO-815 — the readers of a big box (a box over `BIG_BOX_LINES` lines), the
 * collector's own side. The visitor's twins live in `publicCollection.ts` and
 * share `readBoxPage`, `readBoxSectionsState` and `readBoxSectionList` below.
 *
 *   - `boxSectionsState` (subscribed): ONE document, the box itself: how far
 *     the build has got, or each row's line and copy totals and a `version`
 *     that every write moving a section row bumps. Never the section rows:
 *     a 25k-line box has about 2,000 of them, and a subscribed query re-runs
 *     on every write to the box (CLAUDE.md, "A subscribed query stays small").
 *   - `boxSectionList` (read on demand, paged): the section rows themselves,
 *     counts only, for the sorted-by-set layout. The desk reads it again when
 *     `version` moves, never subscribes to it.
 *   - `boxSectionPage` (read once, on demand): one page of one pile's lines, in
 *     the order the small box draws them. Never subscribed: it reads several
 *     hundred documents.
 *
 * ## What a page reads
 *
 * Order is read live from NB's rows, never stored (product rule 9).
 *
 *   - Row mode (a pile is a row of the box): sets in box order (year, name,
 *     id; `lib/collection/box-order`), and inside a set the row's variants
 *     merged by card number, then variant rank (`compareBoxStreamKeys`).
 *   - Section mode (a pile is one set/variant of a box sorted by set): that one
 *     variant's lines, across every row, in the checklist's own order.
 *
 * Each variant with lines in the pile is a stream in the checklist's own order
 * (`cardChecklist.sortOrder`, then creation time). A SMALL stream (at most
 * `SMALL_STREAM_LINES` lines of the variant in the pile: in a row, that row's
 * lines only, on `by_owner_home_slot_set_variant`, so a row never reads the
 * lines its variants have in the box's other rows) is read whole from the
 * copies index, in one go. A BIG one walks the catalog on
 * `by_selector_option_and_sort` and probes each card's copies on
 * `by_owner_and_card`, `SCAN_BATCH` cards at a time. The merge emits a card
 * only up to the lowest point the unfinished big streams have scanned to (their
 * frontier), so a card is never emitted ahead of one a stream has yet to
 * reach.
 *
 * The cursor is JSON: the set the page stopped in and, per stream, the last
 * card position consumed (`sortOrder`, `_creationTime`). It holds positions
 * only, no card data, so a rename or an add between pages cannot skip or
 * double a card.
 *
 * Every function checks the caller (`requireSignedIn`) and reads only under the
 * caller's own index prefix, so another collector's box id reads as nothing.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { requireSignedIn } from "./auth";
import { MAX_LINES_PER_CARD, copyOut, copyValidator } from "./collection";
import { CatalogReader, catalogCardWithPathValidator } from "./lib/catalogView";
import {
  BOX_KIND_ORDER,
  compareBoxSets,
  compareBoxStreamKeys,
  variantSortLabel,
  type BoxStreamKey,
} from "../lib/collection/box-order";
import { variantWords } from "../lib/collection/variant-words";

type ContainerRow = Doc<"collectionContainers">;
type CardRow = Doc<"cardChecklist">;
type CopyRow = Doc<"collectionCopies">;

/**
 * Section rows one read of a row's sections takes. A row page reads every
 * section row the row has, `BOX_ROW_SECTION_CHUNK` at a time, to order the row's
 * sets: none is ever left out, and no one read is larger than this.
 */
export const BOX_ROW_SECTION_CHUNK = 1000;
/** Section rows one `boxSectionList` call returns at most. */
export const BOX_SECTION_LIST_PAGE = 1000;
/** Lines one page returns at most. */
export const BOX_PAGE_LINES = 200;
/** The page size when a 200-line page would pass `MAX_PAGE_BYTES`. */
export const BOX_PAGE_LINES_FALLBACK = 120;
/** A page's answer, serialised, past which the page is read again at the fallback size. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** Catalog cards one page scans at most once it has a line to show. */
export const BOX_PAGE_SCAN = 400;
/** Catalog cards a page scans at most while it has found nothing yet. */
export const BOX_PAGE_SCAN_HARD = 2400;
/** A variant with at most this many lines in the pile (a row, or a section) is read whole. */
export const SMALL_STREAM_LINES = 300;
/** Catalog cards one scan step reads. */
export const SCAN_BATCH = 50;
/** Lines of private cards one page reads at most. */
const PRIVATE_READ = 2000;

// ───────────────────────────────────────────────────────────────────────────
// Validators
// ───────────────────────────────────────────────────────────────────────────

/** One stored count, as the desk reads it. Never an owner or box id. */
export const boxSectionOutValidator = v.object({
  slot: v.union(v.number(), v.null()),
  setId: v.union(v.string(), v.null()),
  variantId: v.union(v.string(), v.null()),
  lines: v.number(),
  copies: v.number(),
});

/** One row's totals: `slot` null is "in no row". */
export const boxRowTotalValidator = v.object({
  slot: v.union(v.number(), v.null()),
  lines: v.number(),
  copies: v.number(),
});

/**
 * Where a box's counts stand, from the box document alone. `absent`: not built
 * yet (the desk starts the build); `building`: lines counted so far; `built`:
 * each row's totals (rows 1-5 in slot order, then "in no row") and the
 * `version` to read the section list at.
 */
export const boxSectionsStateValidator = v.union(
  v.object({ state: v.literal("absent") }),
  v.object({ state: v.literal("building"), sortedLines: v.number(), totalLines: v.union(v.number(), v.null()) }),
  v.object({ state: v.literal("built"), rows: v.array(boxRowTotalValidator), version: v.number() }),
);

/**
 * One page of a built box's section rows. `version` is the box's at this read:
 * a page whose version differs from the first page's means a write landed
 * between them, and the list is read again from the start. Null, empty and
 * done when the box is not built.
 */
export const boxSectionListValidator = v.object({
  sections: v.array(boxSectionOutValidator),
  version: v.union(v.number(), v.null()),
  cursor: v.union(v.string(), v.null()),
  done: v.boolean(),
});

export const pileValidator = v.union(
  v.object({ kind: v.literal("row"), slot: v.union(v.number(), v.null()) }),
  v.object({ kind: v.literal("section"), setId: v.union(v.string(), v.null()), variantId: v.union(v.string(), v.null()) }),
);
export type Pile = typeof pileValidator.type;

// ───────────────────────────────────────────────────────────────────────────
// The subscribed read, and the list read on demand
// ───────────────────────────────────────────────────────────────────────────

/**
 * Where `home`'s counts stand: one document, `home` itself, already read by
 * the caller (which checked the reader may see it).
 */
export function readBoxSectionsState(home: ContainerRow): typeof boxSectionsStateValidator.type {
  const state = home.sections;
  if (!state || home.kind !== "box") return { state: "absent" };
  if (state.state === "building") {
    let sorted = state.unplaced.lines;
    for (const row of state.rows) sorted += row.lines;
    return { state: "building", sortedLines: sorted, totalLines: home.count?.lines ?? null };
  }
  return {
    state: "built",
    rows: [
      ...state.rows.map((row, slot) => ({ slot, lines: row.lines, copies: row.copies })),
      { slot: null, lines: state.unplaced.lines, copies: state.unplaced.copies },
    ],
    version: state.version,
  };
}

/**
 * One page of `home`'s section rows, in index order (row, set, variant), at
 * most `BOX_SECTION_LIST_PAGE`. Read on demand only; the caller has checked
 * that `home` is a box the reader may see.
 */
export async function readBoxSectionList(
  ctx: QueryCtx,
  home: ContainerRow,
  cursor: string | null,
): Promise<typeof boxSectionListValidator.type> {
  if (home.kind !== "box" || home.sections?.state !== "built") {
    return { sections: [], version: null, cursor: null, done: true };
  }
  const page = await ctx.db
    .query("collectionBoxSections")
    .withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", home.ownerId).eq("homeId", home._id))
    .paginate({ numItems: BOX_SECTION_LIST_PAGE, cursor });
  return {
    sections: page.page.map((row) => ({
      slot: row.slot ?? null,
      setId: row.setId ?? null,
      variantId: row.variantId ?? null,
      lines: row.lines,
      copies: row.copies,
    })),
    version: home.sections.version,
    cursor: page.isDone ? null : page.continueCursor,
    done: page.isDone,
  };
}

/** One of the caller's boxes, or null (a bad id, someone else's, not a box). */
async function ownBox(ctx: QueryCtx, ownerId: string, raw: string): Promise<ContainerRow | null> {
  const id = ctx.db.normalizeId("collectionContainers", raw);
  const row = id ? await ctx.db.get(id) : null;
  return row && row.ownerId === ownerId && row.kind === "box" ? row : null;
}

/**
 * Where the caller's box's counts stand (`readBoxSectionsState`): subscribed by
 * the big-box desk, and it reads the box document only. Null for a box that is
 * not theirs.
 */
export const boxSectionsState = query({
  args: { containerId: v.string() },
  returns: v.union(boxSectionsStateValidator, v.null()),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const home = await ownBox(ctx, ownerId, args.containerId);
    return home ? readBoxSectionsState(home) : null;
  },
});

/**
 * One page of the caller's box's section rows (counts only), READ ON DEMAND
 * (`useConvex().query`), never subscribed: the sorted-by-set layout needs every
 * section, and a big box has thousands. Read again when `boxSectionsState`'s
 * `version` moves. Hand `cursor` back for the next page; null once done. Null
 * for a box that is not theirs.
 */
export const boxSectionList = query({
  args: { containerId: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.union(boxSectionListValidator, v.null()),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const home = await ownBox(ctx, ownerId, args.containerId);
    return home ? await readBoxSectionList(ctx, home, args.cursor) : null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The page reader
// ───────────────────────────────────────────────────────────────────────────

type Pos = readonly [number, number];

/** A card and the copy lines of it that this page's pile holds, oldest first. */
export interface BoxGroup {
  /** Null for a line of the collector's own (private) card: it has no NB row. */
  card: CardRow | null;
  copies: CopyRow[];
}

export interface RawBoxPage {
  groups: BoxGroup[];
  cursor: string | null;
  done: boolean;
}

const EMPTY_RAW: RawBoxPage = { groups: [], cursor: null, done: true };

type Cursor = { s?: string; p?: Record<string, Pos>; c?: number; k?: string };

/** The `s` of a cursor that is in the private-card part of a row. */
const PRIVATE_SET = "~";

function isPos(x: unknown): x is Pos {
  return Array.isArray(x) && x.length === 2 && typeof x[0] === "number" && typeof x[1] === "number";
}

function parseCursor(raw: string | null | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const x = JSON.parse(raw) as unknown;
    if (!x || typeof x !== "object") return null;
    const { s, p, c, k } = x as Record<string, unknown>;
    const out: Cursor = {};
    if (typeof s === "string") out.s = s;
    if (typeof c === "number") out.c = c;
    if (typeof k === "string") out.k = k;
    if (p && typeof p === "object") {
      const map: Record<string, Pos> = {};
      for (const [key, pos] of Object.entries(p)) if (isPos(pos)) map[key] = pos;
      out.p = map;
    }
    return out;
  } catch {
    return null;
  }
}

/** Is a card at (`sortOrder`, `_creationTime`) strictly after `pos`? */
function after(card: Pick<CardRow, "sortOrder" | "_creationTime">, pos: Pos | null): boolean {
  if (!pos) return true;
  return card.sortOrder !== pos[0] ? card.sortOrder > pos[0] : card._creationTime > pos[1];
}

interface Env {
  ctx: QueryCtx;
  ownerId: string;
  homeId: Id<"collectionContainers">;
  /**
   * A visitor's read: where it stands among the private lines is handed back sealed (`sealTime`), never as the
   * creation time of the last line it read.
   */
  sealed: boolean;
  /** Row mode: only lines in this row (undefined: in no row). Section mode: every row. */
  anySlot: boolean;
  slot: number | undefined;
}

function slotOk(env: Env, line: Pick<CopyRow, "slot">): boolean {
  return env.anySlot || line.slot === env.slot;
}

interface Item {
  key: BoxStreamKey;
  pos: Pos;
  card: CardRow;
  copies: CopyRow[];
}

interface Rank {
  kindRank: number;
  order: number;
  label: string;
}

interface Stream {
  setId: Id<"selectorOptions">;
  variantId: Id<"selectorOptions">;
  rank: Rank;
  big: boolean;
  /** Cards found, in the variant's own order, not yet emitted. */
  items: Item[];
  /** The last card emitted, or null. */
  consumed: Pos | null;
  /** Where the cursor said this stream was. */
  prior: Pos | null;
  /** Big streams: the last catalog card scanned. */
  scanPos: Pos | null;
  /** The key of the last card scanned; null until the first scan (nothing is known below it). */
  frontier: BoxStreamKey | null;
  finished: boolean;
}

function keyOf(card: CardRow, rank: Rank, variantId: string): BoxStreamKey {
  return {
    cardNumber: card.cardNumber,
    kindRank: rank.kindRank,
    order: rank.order,
    label: rank.label,
    variantId,
    sortOrder: card.sortOrder,
    created: card._creationTime,
  };
}

/**
 * The variant's lines in this pile, at most `SMALL_STREAM_LINES + 1` of them:
 * a row's own lines (`by_owner_home_slot_set_variant`), or, for a section, the
 * box's lines over every row.
 */
function variantLines(env: Env, setId: Id<"selectorOptions">, variantId: Id<"selectorOptions">): Promise<CopyRow[]> {
  if (!env.anySlot) {
    return env.ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot_set_variant", (q) =>
        q.eq("ownerId", env.ownerId).eq("homeId", env.homeId).eq("slot", env.slot).eq("setId", setId).eq("variantId", variantId),
      )
      .take(SMALL_STREAM_LINES + 1);
  }
  return env.ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_home_set_variant", (q) =>
      q.eq("ownerId", env.ownerId).eq("homeId", env.homeId).eq("setId", setId).eq("variantId", variantId),
    )
    .take(SMALL_STREAM_LINES + 1);
}

/** The rows of a box a copy's `slot` can name: five, and "in no row". */
const BOX_SLOTS: ReadonlyArray<number | undefined> = [undefined, 0, 1, 2, 3, 4];

/**
 * How many lines of a variant the box holds, over every row, from its section
 * rows: at most six point reads, never a read of the lines themselves. A
 * section's count; a row already holds its own from the row's section rows.
 */
async function homeLinesOf(env: Env, setId: Id<"selectorOptions">, variantId: Id<"selectorOptions">): Promise<number> {
  let lines = 0;
  for (const slot of BOX_SLOTS) {
    const row = await env.ctx.db
      .query("collectionBoxSections")
      .withIndex("by_owner_home_slot_set_variant", (q) =>
        q.eq("ownerId", env.ownerId).eq("homeId", env.homeId).eq("slot", slot).eq("setId", setId).eq("variantId", variantId),
      )
      .first();
    lines += row?.lines ?? 0;
  }
  return lines;
}

/**
 * A stream over one variant: read whole when the pile holds few of it, else
 * walked. `counted` is the pile's line count of the variant from its section
 * rows.
 */
async function openStream(
  env: Env,
  setId: Id<"selectorOptions">,
  variantId: Id<"selectorOptions">,
  rank: Rank,
  prior: Pos | null,
  counted: number,
): Promise<Stream> {
  const stream: Stream = {
    setId,
    variantId,
    rank,
    big: true,
    items: [],
    consumed: null,
    prior,
    scanPos: prior,
    frontier: null,
    finished: false,
  };
  if (counted > SMALL_STREAM_LINES) return stream;
  // Counted small. The count can lag a write; a read that finds more than the bound is still a big stream.
  const lines = await variantLines(env, setId, variantId);
  if (lines.length > SMALL_STREAM_LINES) return stream;
  stream.big = false;
  stream.finished = true;
  const byCard = new Map<string, CopyRow[]>();
  for (const line of lines) {
    if (!slotOk(env, line)) continue;
    const list = byCard.get(line.cardId as string);
    if (list) list.push(line);
    else byCard.set(line.cardId as string, [line]);
  }
  const items: Item[] = [];
  for (const [rawId, copies] of byCard) {
    const cardId = env.ctx.db.normalizeId("cardChecklist", rawId);
    const card = cardId ? await env.ctx.db.get(cardId) : null;
    if (!card || !after(card, prior)) continue;
    items.push({ key: keyOf(card, rank, variantId), pos: [card.sortOrder, card._creationTime], card, copies });
  }
  items.sort((a, b) => a.pos[0] - b.pos[0] || a.pos[1] - b.pos[1]);
  stream.items = items;
  return stream;
}

/** The catalog cards of a variant after `pos`, in the checklist's own order. */
async function catalogAfter(env: Env, variantId: Id<"selectorOptions">, pos: Pos | null, n: number): Promise<CardRow[]> {
  const db = env.ctx.db;
  if (!pos) {
    return await db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_sort", (q) => q.eq("selectorOptionId", variantId))
      .take(n);
  }
  const same = await db
    .query("cardChecklist")
    .withIndex("by_selector_option_and_sort", (q) =>
      q.eq("selectorOptionId", variantId).eq("sortOrder", pos[0]).gt("_creationTime", pos[1]),
    )
    .take(n);
  if (same.length >= n) return same;
  const later = await db
    .query("cardChecklist")
    .withIndex("by_selector_option_and_sort", (q) => q.eq("selectorOptionId", variantId).gt("sortOrder", pos[0]))
    .take(n - same.length);
  return [...same, ...later];
}

/** Scans one more batch of a big stream's catalog; the number of cards read. */
async function scan(env: Env, stream: Stream): Promise<number> {
  const cards = await catalogAfter(env, stream.variantId, stream.scanPos, SCAN_BATCH);
  for (const card of cards) {
    const lines = await env.ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", env.ownerId).eq("cardId", card._id))
      .take(MAX_LINES_PER_CARD + 1);
    const copies = lines.filter((line) => line.homeId === env.homeId && slotOk(env, line));
    const pos: Pos = [card.sortOrder, card._creationTime];
    stream.scanPos = pos;
    stream.frontier = keyOf(card, stream.rank, stream.variantId);
    if (copies.length > 0) stream.items.push({ key: stream.frontier, pos, card, copies });
  }
  if (cards.length < SCAN_BATCH) stream.finished = true;
  return cards.length;
}

/** The lower of two frontiers; null (nothing scanned yet) is below every key. */
function lowerFrontier(a: BoxStreamKey | null, b: BoxStreamKey | null): number {
  if (a === null || b === null) return Number(a !== null) - Number(b !== null);
  return compareBoxStreamKeys(a, b);
}

interface RunState {
  groups: BoxGroup[];
  lines: number;
  scanned: number;
}

/**
 * Merges `streams` into `state.groups`, until `cap` lines are in or the streams
 * are used up, scanning big streams as needed within the scan budget. A card is
 * emitted only when no OTHER unfinished stream could still hold a card ahead of
 * it (its key is at or below every such stream's frontier). A page that has
 * found nothing keeps scanning to `BOX_PAGE_SCAN_HARD`; one that has stops at
 * `BOX_PAGE_SCAN`. A page that scanned its budget and emitted nothing emits the
 * smallest head it holds anyway, so every page moves the cursor.
 */
async function runMerge(env: Env, streams: Stream[], cap: number, state: RunState): Promise<void> {
  for (;;) {
    const unfinished = streams.filter((s) => !s.finished);
    // The two lowest frontiers: a stream is held back by the lowest one that is not its own.
    let low: Stream | null = null;
    let second: Stream | null = null;
    for (const s of unfinished) {
      if (!low || lowerFrontier(s.frontier, low.frontier) < 0) {
        second = low;
        low = s;
      } else if (!second || lowerFrontier(s.frontier, second.frontier) < 0) {
        second = s;
      }
    }
    for (;;) {
      if (state.lines >= cap) return;
      let best: Stream | null = null;
      for (const s of streams) {
        const head = s.items[0];
        if (!head) continue;
        const other = s === low ? second : low;
        if (other) {
          if (other.frontier === null || compareBoxStreamKeys(head.key, other.frontier) > 0) continue;
        }
        if (!best || compareBoxStreamKeys(head.key, best.items[0].key) < 0) best = s;
      }
      if (!best) break;
      emit(best, state);
    }
    if (!low) return;
    const budget = state.groups.length > 0 ? BOX_PAGE_SCAN : BOX_PAGE_SCAN_HARD;
    if (state.scanned >= budget) {
      if (state.groups.length === 0) {
        let best: Stream | null = null;
        for (const s of streams) {
          if (s.items[0] && (!best || compareBoxStreamKeys(s.items[0].key, best.items[0].key) < 0)) best = s;
        }
        if (best) emit(best, state);
      }
      return;
    }
    state.scanned += await scan(env, low);
  }
}

function emit(stream: Stream, state: RunState): void {
  const item = stream.items.shift();
  if (!item) return;
  stream.consumed = item.pos;
  state.groups.push({ card: item.card, copies: item.copies });
  state.lines += item.copies.length;
}

// A visitor's cursor into a box's private lines. Those lines are read oldest first after a creation time, and a
// creation time is when the collector added a private card: not the visitor's to read. The visitor's cursor holds it
// sealed instead: AES-CBC under a key made from the box's own id (which a visitor never sees), so it can be handed
// back and read here and nowhere else.
const SEAL_IV = new Uint8Array(16);

async function sealKey(homeId: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`private-line-cursor:${homeId}`));
  return await crypto.subtle.importKey("raw", raw, "AES-CBC", false, [usage]);
}

async function sealTime(homeId: string, time: number): Promise<string> {
  const key = await sealKey(homeId, "encrypt");
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: SEAL_IV }, key, new TextEncoder().encode(String(time))));
  return btoa(String.fromCharCode(...sealed)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The time a sealed cursor holds, or 0 (the start) for one that is not this box's. */
async function openTime(homeId: string, sealed: string | undefined): Promise<number> {
  if (!sealed) return 0;
  try {
    const bytes = Uint8Array.from(atob(sealed.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
    const key = await sealKey(homeId, "decrypt");
    const time = Number(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-CBC", iv: SEAL_IV }, key, bytes)));
    return Number.isFinite(time) && time >= 0 ? time : 0;
  } catch {
    return 0;
  }
}

/** Where the private lines resume, as the cursor holds it. */
async function privateAfterOf(env: Env, cursor: Cursor | null): Promise<number> {
  return env.sealed ? await openTime(env.homeId, cursor?.k) : (cursor?.c ?? 0);
}

/** A cursor into the private lines, past `last` (`inRow`: a row's page, which also says it is past the sets). */
async function privateCursor(env: Env, last: number, inRow: boolean): Promise<string> {
  const at = env.sealed ? { k: await sealTime(env.homeId, last) } : { c: last };
  return JSON.stringify(inRow ? { s: PRIVATE_SET, ...at } : at);
}

/** A stream with nothing left to give. */
function exhausted(stream: Stream): boolean {
  return stream.finished && stream.items.length === 0;
}

/** Where a stream resumes: past what it emitted, and past every empty card it scanned when it holds nothing back. */
function resumeAt(stream: Stream): Pos | null {
  if (stream.big && stream.items.length === 0 && stream.scanPos) return stream.scanPos;
  return stream.consumed ?? stream.prior;
}

function positionsOf(streams: readonly Stream[]): Record<string, Pos> {
  const out: Record<string, Pos> = {};
  for (const s of streams) {
    const at = resumeAt(s);
    if (at) out[s.variantId as string] = at;
  }
  return out;
}

/**
 * The lines of the collector's own (private) cards in this box, oldest first,
 * after `afterCreated`, at most `room` of them. A private card has no set or
 * variant (`collectionBoxSections`: one section, last).
 */
async function privateLines(
  env: Env,
  afterCreated: number,
  room: number,
): Promise<{ groups: BoxGroup[]; last: number; done: boolean }> {
  const groups: BoxGroup[] = [];
  let last = afterCreated;
  let read = 0;
  while (groups.length < room && read < PRIVATE_READ) {
    // A row reads its own private lines only; a section reads every row's.
    const batch = env.anySlot
      ? await env.ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_home_set_variant", (q) =>
            q
              .eq("ownerId", env.ownerId)
              .eq("homeId", env.homeId)
              .eq("setId", undefined)
              .eq("variantId", undefined)
              .gt("_creationTime", last),
          )
          .take(200)
      : await env.ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_home_slot_set_variant", (q) =>
            q
              .eq("ownerId", env.ownerId)
              .eq("homeId", env.homeId)
              .eq("slot", env.slot)
              .eq("setId", undefined)
              .eq("variantId", undefined)
              .gt("_creationTime", last),
          )
          .take(200);
    read += batch.length;
    for (const line of batch) {
      last = line._creationTime;
      if (!slotOk(env, line)) continue;
      groups.push({ card: null, copies: [line] });
      if (groups.length >= room) return { groups, last, done: false };
    }
    if (batch.length < 200) return { groups, last, done: true };
  }
  return { groups, last, done: false };
}

/** A set a row holds lines of, ready to order. */
interface RowSet {
  id: Id<"selectorOptions">;
  year: number;
  name: string;
  /** variant id → lines of it in this row. */
  variants: Map<Id<"selectorOptions">, number>;
}

/** "2024" from a year row's name; 0 when it does not lead with a year (the desk's `yearOf`). */
function yearOf(name: string | undefined): number {
  const n = Number.parseInt(name ?? "", 10);
  return Number.isFinite(n) ? n : 0;
}

async function rankOf(reader: CatalogReader, variantId: Id<"selectorOptions">): Promise<Rank | null> {
  const ref = await reader.variantRef(variantId);
  if (!ref) return null;
  const words = variantWords({
    level: ref.level,
    kind: ref.kind,
    name: ref.name,
    insertName: ref.insert?.name ?? null,
  });
  return { kindRank: BOX_KIND_ORDER[words.kind], order: 0, label: variantSortLabel(words) };
}

export interface BoxPageArgs {
  pile: Pile;
  fromSet?: string | null;
  cursor: string | null;
  numItems: number;
  /** A visitor's read: the cursor into the private lines is sealed, never a creation time. */
  sealed?: boolean;
}

/**
 * One page of one pile's lines. `home` is a box the caller may read and `ownerId`
 * its owner; a box whose sections are not built reads as an empty, finished
 * page (the desk does not spread a pile it has no counts for).
 */
export async function readBoxPage(
  ctx: QueryCtx,
  home: ContainerRow,
  args: BoxPageArgs,
  cap: number = BOX_PAGE_LINES,
  reader: CatalogReader = new CatalogReader(ctx),
  sectionChunk: number = BOX_ROW_SECTION_CHUNK,
): Promise<RawBoxPage> {
  if (home.kind !== "box" || home.sections?.state !== "built") return EMPTY_RAW;
  const room = Math.max(1, Math.min(Number.isFinite(args.numItems) ? Math.floor(args.numItems) : 1, cap));
  const cursor = parseCursor(args.cursor);
  if (args.pile.kind === "row") {
    const slot = args.pile.slot ?? undefined;
    const env: Env = { ctx, ownerId: home.ownerId, homeId: home._id, sealed: !!args.sealed, anySlot: false, slot };
    return await readRow(env, reader, args.fromSet ?? null, cursor, room, sectionChunk);
  }
  const env: Env = { ctx, ownerId: home.ownerId, homeId: home._id, sealed: !!args.sealed, anySlot: true, slot: undefined };
  return await readSection(env, args.pile, cursor, room);
}

/**
 * Every section row of the row `env.slot`, in index order (set, variant),
 * `chunk` at a time. The sets are ordered by year and name, which the index does
 * not hold, so a page needs all of a row's sets; reading them in chunks leaves
 * none out however many a row has. The chunk's last set is finished first (its
 * remaining variants), then the next sets follow, so a set's variants are never
 * split across a read. A row's private (set-less) section sorts first and there
 * is one of it, so a chunk of at least two never ends on it.
 */
async function forEachRowSection(
  env: Env,
  chunk: number,
  visit: (row: Doc<"collectionBoxSections">) => void,
): Promise<void> {
  const { ctx, ownerId, homeId } = env;
  const size = Math.max(2, Math.floor(chunk));
  let batch = await ctx.db
    .query("collectionBoxSections")
    .withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", ownerId).eq("homeId", homeId).eq("slot", env.slot))
    .take(size);
  for (;;) {
    for (const row of batch) visit(row);
    if (batch.length < size) return;
    const last = batch[batch.length - 1];
    const lastSet = last.setId;
    if (!lastSet) return;
    const rest = last.variantId
      ? await ctx.db
          .query("collectionBoxSections")
          .withIndex("by_owner_home_slot_set_variant", (q) =>
            q.eq("ownerId", ownerId).eq("homeId", homeId).eq("slot", env.slot).eq("setId", lastSet).gt("variantId", last.variantId!),
          )
          .take(size)
      : [];
    const next =
      rest.length < size
        ? await ctx.db
            .query("collectionBoxSections")
            .withIndex("by_owner_home_slot_set_variant", (q) =>
              q.eq("ownerId", ownerId).eq("homeId", homeId).eq("slot", env.slot).gt("setId", lastSet),
            )
            .take(size - rest.length)
        : [];
    batch = [...rest, ...next];
    if (batch.length === 0) return;
  }
}

async function readRow(
  env: Env,
  reader: CatalogReader,
  fromSet: string | null,
  cursor: Cursor | null,
  room: number,
  sectionChunk: number,
): Promise<RawBoxPage> {
  const { ctx } = env;
  const bySet = new Map<Id<"selectorOptions">, Map<Id<"selectorOptions">, number>>();
  let hasPrivate = false;
  await forEachRowSection(env, sectionChunk, (row) => {
    if (!row.setId || !row.variantId) {
      hasPrivate = true;
      return;
    }
    const variants = bySet.get(row.setId) ?? new Map<Id<"selectorOptions">, number>();
    variants.set(row.variantId, (variants.get(row.variantId) ?? 0) + row.lines);
    bySet.set(row.setId, variants);
  });
  const sets: RowSet[] = [];
  for (const [id, variants] of bySet) {
    const ref = await reader.setRef(id);
    if (ref) sets.push({ id, year: yearOf(ref.year?.name ?? ref.season), name: ref.name, variants });
  }
  sets.sort((a, b) => compareBoxSets({ id: a.id, year: a.year, name: a.name }, { id: b.id, year: b.year, name: b.name }));

  // Where to start: the cursor's set, else the first set (or the one a hunt names).
  let index = 0;
  let priors: Record<string, Pos> = {};
  let inPrivate = false;
  let privateAfter = 0;
  if (cursor?.s === PRIVATE_SET) {
    inPrivate = true;
    privateAfter = await privateAfterOf(env, cursor);
    index = sets.length;
  } else if (cursor?.s) {
    const at = sets.findIndex((s) => s.id === cursor.s);
    if (at >= 0) {
      index = at;
      priors = cursor.p ?? {};
    } else {
      // The set left the row between pages: carry on from where it would stand.
      const id = ctx.db.normalizeId("selectorOptions", cursor.s);
      const ref = id ? await reader.setRef(id) : null;
      if (!id || !ref) return EMPTY_RAW;
      const gone = { id, year: yearOf(ref.year?.name ?? ref.season), name: ref.name };
      index = sets.findIndex((s) => compareBoxSets({ id: s.id, year: s.year, name: s.name }, gone) > 0);
      if (index < 0) index = sets.length;
    }
  } else if (fromSet) {
    const id = ctx.db.normalizeId("selectorOptions", fromSet);
    const ref = id ? await reader.setRef(id) : null;
    if (id && ref) {
      const hunted = { id, year: yearOf(ref.year?.name ?? ref.season), name: ref.name };
      index = sets.findIndex((s) => compareBoxSets({ id: s.id, year: s.year, name: s.name }, hunted) >= 0);
      if (index < 0) index = sets.length;
    }
  }

  const state: RunState = { groups: [], lines: 0, scanned: 0 };
  while (!inPrivate && index < sets.length && state.lines < room) {
    const set = sets[index];
    const streams: Stream[] = [];
    for (const [variantId, counted] of set.variants) {
      const rank = await rankOf(reader, variantId);
      if (!rank) continue;
      streams.push(await openStream(env, set.id, variantId, rank, priors[variantId as string] ?? null, counted));
    }
    await runMerge(env, streams, room, state);
    if (!streams.every(exhausted)) {
      return { groups: state.groups, cursor: JSON.stringify({ s: set.id, p: positionsOf(streams) }), done: false };
    }
    index += 1;
    priors = {};
    if (state.scanned >= BOX_PAGE_SCAN && state.groups.length > 0) break;
  }
  if (!inPrivate && index < sets.length) {
    return { groups: state.groups, cursor: JSON.stringify({ s: sets[index].id }), done: false };
  }
  if (!hasPrivate) return { groups: state.groups, cursor: null, done: true };
  if (state.lines >= room) {
    return { groups: state.groups, cursor: await privateCursor(env, privateAfter, true), done: false };
  }
  const priv = await privateLines(env, privateAfter, room - state.lines);
  state.groups.push(...priv.groups);
  return priv.done
    ? { groups: state.groups, cursor: null, done: true }
    : { groups: state.groups, cursor: await privateCursor(env, priv.last, true), done: false };
}

async function readSection(
  env: Env,
  pile: Extract<Pile, { kind: "section" }>,
  cursor: Cursor | null,
  room: number,
): Promise<RawBoxPage> {
  const { ctx } = env;
  if (pile.setId === null && pile.variantId === null) {
    const priv = await privateLines(env, await privateAfterOf(env, cursor), room);
    return priv.done
      ? { groups: priv.groups, cursor: null, done: true }
      : { groups: priv.groups, cursor: await privateCursor(env, priv.last, false), done: false };
  }
  const setId = pile.setId ? ctx.db.normalizeId("selectorOptions", pile.setId) : null;
  const variantId = pile.variantId ? ctx.db.normalizeId("selectorOptions", pile.variantId) : null;
  if (!setId || !variantId) return EMPTY_RAW;
  const prior = cursor?.p?.[variantId as string] ?? null;
  // One variant is its own order: no rank to merge against, and every row's lines count.
  const stream = await openStream(
    env,
    setId,
    variantId,
    { kindRank: 0, order: 0, label: "" },
    prior,
    await homeLinesOf(env, setId, variantId),
  );
  const state: RunState = { groups: [], lines: 0, scanned: 0 };
  await runMerge(env, [stream], room, state);
  return exhausted(stream)
    ? { groups: state.groups, cursor: null, done: true }
    : { groups: state.groups, cursor: JSON.stringify({ p: positionsOf([stream]) }), done: false };
}

// ───────────────────────────────────────────────────────────────────────────
// The collector's page
// ───────────────────────────────────────────────────────────────────────────

/** Serialised size of a page's answer, for the fallback test. */
function sizeOf(value: unknown): number {
  return JSON.stringify(value).length;
}

/** The collector's answer for one page: lines, their cards, the ids of private cards, the cursor. */
export async function ownerPage(ctx: QueryCtx, home: ContainerRow, args: BoxPageArgs) {
  const readAt = async (cap: number) => {
    // One reader for the page: the sets and variants the merge read are not read again for the cards.
    const reader = new CatalogReader(ctx);
    const raw = await readBoxPage(ctx, home, args, cap, reader);
    const cards = [];
    const own = new Set<string>();
    const copies = [];
    for (const group of raw.groups) {
      if (group.card) cards.push(await reader.cardWithPath(group.card));
      for (const row of group.copies) {
        copies.push(copyOut(row));
        if (!group.card) own.add(row.cardId as string);
      }
    }
    return { copies, cards, ownCardIds: [...own], cursor: raw.cursor, done: raw.done };
  };
  const page = await readAt(BOX_PAGE_LINES);
  // A page this heavy is read again smaller, so one answer never nears the transport's limit.
  if (page.copies.length > BOX_PAGE_LINES_FALLBACK && sizeOf(page) > MAX_PAGE_BYTES) {
    return await readAt(BOX_PAGE_LINES_FALLBACK);
  }
  return page;
}

export const boxSectionPage = query({
  args: {
    containerId: v.string(),
    pile: pileValidator,
    /** Row mode: start at this set (a hunt) instead of the row's front. */
    fromSet: v.optional(v.string()),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  returns: v.object({
    copies: v.array(copyValidator),
    /** The NB card of each line's card, once, in page order. */
    cards: v.array(catalogCardWithPathValidator),
    /** The ids of the collector's own (private) cards among the lines: hydrate them with `collectionRequests.privateCards`. */
    ownCardIds: v.array(v.string()),
    /** Hand back as `cursor` for the next page; null once the pile is read to its end. */
    cursor: v.union(v.string(), v.null()),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const home = await ownBox(ctx, ownerId, args.containerId);
    if (!home) return { copies: [], cards: [], ownCardIds: [], cursor: null, done: true };
    return await ownerPage(ctx, home, {
      pile: args.pile,
      fromSet: args.fromSet ?? null,
      cursor: args.cursor,
      numItems: args.numItems,
    });
  },
});
