/**
 * NEO-815 — a box's section rows: how many lines (and copies) of one variant
 * each row of a box holds, kept so a box over `BIG_BOX_LINES` lines can open
 * as piles without reading its lines.
 *
 * Counts only (product rule 9): `collectionBoxSections` holds ids and the
 * collector's own counts, nothing derived from card data. The order the
 * cards page in is read live from NB's catalog rows by the readers
 * (`boxPages.ts`), never stored.
 *
 * ## One writer
 *
 * `moveSections` is called by `collection.applyCopyChanges`, in the write's
 * own transaction, from the same `CountChange`s that move the tally and the
 * container counts. Each side of a change (the row before, the row after)
 * carries its row `slot`, `setId`, `variantId`, and `at` (its
 * `_creationTime`). The AFTER side of a change must be built from the row AS
 * PATCHED (`collection.counted` / `countedNew`), or a count lands under the
 * old key; `expectSectionsMatchRecount` (the `.test-helpers` file) pins
 * every write path against a recount.
 *
 * The same deltas move the box's own per-row sums (`sections.rows`,
 * `sections.unplaced`) and bump `sections.version`, in the same transaction,
 * so the desk subscribes to the box document alone and reads the section
 * rows only on demand (`boxPages.boxSectionList`, when `version` moves). A
 * row move inside one box is the one write this adds a container patch to;
 * every other box write already patches the container's `count`.
 *
 * ## States (`collectionContainers.sections`)
 *
 *   - absent: not built (an older box, or cleared on drift). Writes touch
 *     nothing; the next open of a big box calls `ensureBoxSections`.
 *   - `built`: every write keeps the rows equal to the box's lines. A new
 *     box is born built.
 *   - `building`: a chain of `buildBoxSectionsStep`s, each a transaction.
 *     First it deletes stale rows (`phase: "clear"`), then it walks the box's
 *     lines on `by_owner_home_slot` in (row, `_creationTime`) order, adding
 *     what it reads to the rows. The cursor is (`slot`, `time`): `slot` -1
 *     is "in no row". A write landing during the walk counts a side only if
 *     that side's place is at or before the cursor (the walk has passed it,
 *     or will never meet it); a side ahead of the cursor is left to the
 *     walk. Each side is judged on its own place, so a row moved across the
 *     cursor is subtracted where it was counted and added where it now is.
 *
 * ## Drift heals itself
 *
 * A count that would go below zero means the rows have drifted from the
 * lines: `sections` is cleared (the stale rows stay, unread) and the next
 * `ensureBoxSections` rebuilds. `ensureBoxSections({ rebuild: true })` is
 * the client's own repair when a page of lines disagrees with the rows.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireSignedIn } from "./auth";
import { BOX_ROWS, COLLECTION_ERRORS, refuse } from "./collection";
import type { CountChange, Counted } from "./collection";

type ContainerRow = Doc<"collectionContainers">;
type SectionRow = Doc<"collectionBoxSections">;
type SectionsState = NonNullable<ContainerRow["sections"]>;
type Tally = { lines: number; copies: number };
/** The per-row sums both states carry (`collectionBoxSectionsStateValidator`). */
export type SectionTotals = Pick<SectionsState, "rows" | "unplaced" | "version">;

/**
 * A box over this many lines opens as piles. The client's `BIG_BOX_LINES`
 * (`data/store.ts`) is the same number; keep them in step.
 */
export const BIG_BOX_LINES = 2000;
/** Lines one build step counts at most. */
export const BOX_SECTION_STEP_LINES = 1000;
/** Section rows one build step touches at most (a read and a write each). */
export const BOX_SECTION_STEP_KEYS = 250;
/** Stale section rows one clearing step deletes at most. */
export const BOX_SECTION_CLEAR_BATCH = 400;
/** A build whose last step is older than this is taken as dead. */
export const BOX_SECTION_STUCK_MS = 2 * 60 * 1000;

/** The cursor's `slot` for lines in no row (they sort first on `by_owner_home_slot`). */
const NO_ROW = -1;

/** Nothing counted yet: every row and "in no row" at zero. */
function zeroTotals(version: number): SectionTotals {
  return {
    rows: Array.from({ length: BOX_ROWS }, () => ({ lines: 0, copies: 0 })),
    unplaced: { lines: 0, copies: 0 },
    version,
  };
}

/** The `sections` state of a box made empty: built, every total zero. */
export function bornBuilt(): SectionsState {
  return { state: "built", ...zeroTotals(0) };
}

/**
 * `totals` with `lines` and `copies` added to the row a line at `slot` sits
 * in (none: in no row). Null when a sum would go below zero (drift).
 */
function addToTotals(totals: SectionTotals, slot: number | undefined, delta: Tally): SectionTotals | null {
  const add = (t: Tally): Tally | null => {
    const lines = t.lines + delta.lines;
    const copies = t.copies + delta.copies;
    return lines < 0 || copies < 0 ? null : { lines, copies };
  };
  if (slot === undefined) {
    const unplaced = add(totals.unplaced);
    return unplaced ? { ...totals, unplaced } : null;
  }
  const rows = [...totals.rows];
  // A slot past the box's rows (never written by a handler) still sums somewhere visible.
  while (rows.length <= slot) rows.push({ lines: 0, copies: 0 });
  const next = add(rows[slot]);
  if (!next) return null;
  rows[slot] = next;
  return { ...totals, rows };
}

/** The totals a state carries, without its build bookkeeping. */
function totalsOf(state: SectionsState): SectionTotals {
  return { rows: state.rows, unplaced: state.unplaced, version: state.version };
}

/** A random token naming one build chain. */
function newToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ───────────────────────────────────────────────────────────────────────────
// The writer
// ───────────────────────────────────────────────────────────────────────────

/** Whether a build at `state` has already counted a line at this place (or never will meet it). */
function behindCursor(state: Extract<SectionsState, { state: "building" }>, side: Counted): boolean {
  if (state.phase !== "walk") return false;
  const slot = side.slot ?? NO_ROW;
  if (slot !== state.slot) return slot < state.slot;
  // A line this write inserts is newer than any the walk has read.
  return side.at !== undefined && side.at <= state.time;
}

/** Whether `home`'s section rows take a write to a line at `side`. */
function takes(home: ContainerRow, side: Counted): boolean {
  if (home.kind !== "box" || !home.sections) return false;
  return home.sections.state === "built" || behindCursor(home.sections, side);
}

type KeyDelta = {
  homeId: Id<"collectionContainers">;
  slot: number | undefined;
  setId: Id<"selectorOptions"> | undefined;
  variantId: Id<"selectorOptions"> | undefined;
  lines: number;
  copies: number;
};

function keyOf(side: Pick<Counted, "homeId" | "slot" | "setId" | "variantId">): string {
  return `${side.homeId}|${side.slot ?? ""}|${side.setId ?? ""}|${side.variantId ?? ""}`;
}

function sectionRowOf(
  ctx: MutationCtx,
  ownerId: string,
  key: Pick<KeyDelta, "homeId" | "slot" | "setId" | "variantId">,
): Promise<SectionRow | null> {
  return ctx.db
    .query("collectionBoxSections")
    .withIndex("by_owner_home_slot_set_variant", (q) =>
      q
        .eq("ownerId", ownerId)
        .eq("homeId", key.homeId)
        .eq("slot", key.slot)
        .eq("setId", key.setId)
        .eq("variantId", key.variantId),
    )
    .first();
}

/**
 * Move the section rows of every built (or building, behind the cursor) box
 * `changes` touch, AFTER the writes, in the same transaction. Called by
 * `collection.applyCopyChanges` and the set-shape re-points; nothing else
 * writes these rows except the build.
 */
export async function moveSections(
  ctx: MutationCtx,
  ownerId: string,
  changes: ReadonlyArray<CountChange>,
): Promise<void> {
  const homes = new Map<Id<"collectionContainers">, ContainerRow | null>();
  const homeOf = async (id: Id<"collectionContainers">): Promise<ContainerRow | null> => {
    if (!homes.has(id)) {
      const row = await ctx.db.get(id);
      homes.set(id, row && row.ownerId === ownerId ? row : null);
    }
    return homes.get(id) ?? null;
  };
  const deltas = new Map<string, KeyDelta>();
  for (const change of changes) {
    for (const [side, sign] of [
      [change.before, -1],
      [change.after, 1],
    ] as const) {
      if (!side) continue;
      const home = await homeOf(side.homeId);
      if (!home || !takes(home, side)) continue;
      const key = keyOf(side);
      const entry =
        deltas.get(key) ??
        { homeId: side.homeId, slot: side.slot, setId: side.setId, variantId: side.variantId, lines: 0, copies: 0 };
      entry.lines += sign;
      entry.copies += sign * side.quantity;
      deltas.set(key, entry);
    }
  }
  if (deltas.size === 0) return;
  const now = Date.now();
  const drifted = new Set<Id<"collectionContainers">>();
  // Each touched home's per-row sums, moved by the same deltas as its section rows.
  const totals = new Map<Id<"collectionContainers">, SectionTotals>();
  for (const delta of deltas.values()) {
    if (delta.lines === 0 && delta.copies === 0) continue;
    if (drifted.has(delta.homeId)) continue;
    const home = homes.get(delta.homeId);
    if (!home?.sections) continue;
    const moved = addToTotals(totals.get(delta.homeId) ?? totalsOf(home.sections), delta.slot, delta);
    if (!moved) {
      console.warn(JSON.stringify({ event: "collection_box_sections_drift", totals: true, delta }));
      drifted.add(delta.homeId);
      continue;
    }
    totals.set(delta.homeId, moved);
    const row = await sectionRowOf(ctx, ownerId, delta);
    const lines = (row?.lines ?? 0) + delta.lines;
    const copies = (row?.copies ?? 0) + delta.copies;
    if (lines < 0 || copies < 0 || (lines === 0) !== (copies === 0)) {
      console.warn(
        JSON.stringify({ event: "collection_box_sections_drift", stored: row ? { lines: row.lines, copies: row.copies } : null, delta }),
      );
      drifted.add(delta.homeId);
      continue;
    }
    if (row) {
      if (lines === 0) await ctx.db.delete(row._id);
      else await ctx.db.patch(row._id, { lines, copies, lastUpdated: now });
    } else if (lines > 0) {
      await ctx.db.insert("collectionBoxSections", {
        ownerId,
        homeId: delta.homeId,
        ...(delta.slot !== undefined ? { slot: delta.slot } : {}),
        ...(delta.setId ? { setId: delta.setId } : {}),
        ...(delta.variantId ? { variantId: delta.variantId } : {}),
        lines,
        copies,
        lastUpdated: now,
      });
    }
  }
  // Drifted: forget the state (the stale rows stay, unread); the next open rebuilds.
  for (const homeId of drifted) await ctx.db.patch(homeId, { sections: undefined });
  // The sums and a new version, on the container the write already counted
  // (`moveCounts` patched it for an add or a removal; a row move inside one box
  // is the one write this adds a container patch to).
  for (const [homeId, moved] of totals) {
    if (drifted.has(homeId)) continue;
    const state = homes.get(homeId)?.sections;
    if (!state) continue;
    await ctx.db.patch(homeId, { sections: { ...state, ...moved, version: state.version + 1 } });
  }
}

// ───────────────────────────────────────────────────────────────────────────
// The build
// ───────────────────────────────────────────────────────────────────────────

/**
 * Start a build of `home`'s section rows now: the state goes to `building`
 * (a new token, so an older chain stands down) and the first step runs inline.
 * Stale rows are cleared first. Does not look at the old state.
 */
async function startBuild(ctx: MutationCtx, home: ContainerRow): Promise<void> {
  const token = newToken();
  await ctx.db.patch(home._id, {
    sections: {
      state: "building",
      token,
      phase: "clear",
      slot: NO_ROW,
      time: 0,
      lastTime: Date.now(),
      // Counted from zero by the walk; a new version, so the desk reads afresh.
      ...zeroTotals((home.sections?.version ?? 0) + 1),
    },
  });
  await buildStep(ctx, home._id, token);
}

/**
 * Start a build of `home`'s section rows unless they are built or a build is
 * alive (its last step is under `BOX_SECTION_STUCK_MS` old). True when one
 * started. Boxes only. The caller decides whether the box is worth building
 * (`BIG_BOX_LINES`) and who may ask (`ensureBoxSections`: the owner;
 * `publicCollection.startBoxSort`: anyone, for a public box).
 */
export async function startSortIfNeeded(ctx: MutationCtx, home: ContainerRow): Promise<boolean> {
  if (home.kind !== "box") return false;
  const state = home.sections;
  if (state?.state === "built") return false;
  if (state?.state === "building" && Date.now() - state.lastTime <= BOX_SECTION_STUCK_MS) return false;
  await startBuild(ctx, home);
  return true;
}

/**
 * Throw `home`'s section state away and build it again, whatever it says.
 * Boxes only; true when one started.
 */
export async function rebuild(ctx: MutationCtx, home: ContainerRow): Promise<boolean> {
  if (home.kind !== "box") return false;
  await startBuild(ctx, home);
  return true;
}

/** One link of the chain: stale rows cleared, or up to a step's lines counted. */
async function buildStep(
  ctx: MutationCtx,
  containerId: Id<"collectionContainers">,
  token: string,
): Promise<void> {
  const home = await ctx.db.get(containerId);
  if (!home || home.kind !== "box" || home.sections?.state !== "building" || home.sections.token !== token) return;
  const ownerId = home.ownerId;
  const now = Date.now();
  let state = home.sections;
  const next = async (patch: Pick<typeof state, "phase" | "slot" | "time">) => {
    await ctx.db.patch(containerId, { sections: { ...state, ...patch, lastTime: now } });
    await ctx.scheduler.runAfter(0, internal.collectionBoxSections.buildBoxSectionsStep, { containerId, token });
  };

  if (state.phase === "clear") {
    const stale = await ctx.db
      .query("collectionBoxSections")
      .withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", ownerId).eq("homeId", containerId))
      .take(BOX_SECTION_CLEAR_BATCH);
    for (const row of stale) await ctx.db.delete(row._id);
    if (stale.length > 0) {
      // Another step: more may be left, and the walk starts from a clean read.
      await next({ phase: stale.length === BOX_SECTION_CLEAR_BATCH ? "clear" : "walk", slot: NO_ROW, time: 0 });
      return;
    }
    state = { ...state, phase: "walk" };
  }

  // Walk: lines in (row, _creationTime) order from the cursor, up to the step's bounds.
  const counts = new Map<string, KeyDelta>();
  let slot = state.slot;
  let time = state.time;
  let read = 0;
  let finished = false;
  walk: for (;;) {
    const room = BOX_SECTION_STEP_LINES - read;
    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => {
        const base = q.eq("ownerId", ownerId).eq("homeId", containerId);
        return (slot === NO_ROW ? base.eq("slot", undefined) : base.eq("slot", slot)).gt("_creationTime", time);
      })
      .take(room);
    for (const line of lines) {
      const key = keyOf({ homeId: containerId, slot: line.slot, setId: line.setId, variantId: line.variantId });
      let entry = counts.get(key);
      if (!entry) {
        // One more section row would pass the step's bound: end the step before this line.
        if (counts.size >= BOX_SECTION_STEP_KEYS) break walk;
        entry = { homeId: containerId, slot: line.slot, setId: line.setId, variantId: line.variantId, lines: 0, copies: 0 };
        counts.set(key, entry);
      }
      entry.lines += 1;
      entry.copies += line.quantity;
      time = line._creationTime;
      read += 1;
    }
    // The step's lines are used up: the next step goes on from the cursor.
    if (lines.length === room) break;
    // This row is read to its end: on to the next one that holds lines, if any.
    const after = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", ownerId).eq("homeId", containerId).gt("slot", slot))
      .first();
    if (!after || after.slot === undefined) {
      finished = true;
      break;
    }
    slot = after.slot;
    time = 0;
  }

  const stamp = now;
  let sums: SectionTotals = totalsOf(state);
  for (const entry of counts.values()) {
    // Only adds: a walk never takes away, so a sum cannot go below zero here.
    sums = addToTotals(sums, entry.slot, entry) ?? sums;
    const row = await sectionRowOf(ctx, ownerId, entry);
    if (row) {
      await ctx.db.patch(row._id, { lines: row.lines + entry.lines, copies: row.copies + entry.copies, lastUpdated: stamp });
    } else {
      await ctx.db.insert("collectionBoxSections", {
        ownerId,
        homeId: containerId,
        ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
        ...(entry.setId ? { setId: entry.setId } : {}),
        ...(entry.variantId ? { variantId: entry.variantId } : {}),
        lines: entry.lines,
        copies: entry.copies,
        lastUpdated: stamp,
      });
    }
  }
  if (finished) {
    await ctx.db.patch(containerId, { sections: { state: "built", ...sums, version: sums.version + 1 } });
    return;
  }
  state = { ...state, ...sums };
  await next({ phase: "walk", slot, time });
}

/** The scheduled link of a build chain. Stands down when the box or its token is gone. */
export const buildBoxSectionsStep = internalMutation({
  args: { containerId: v.id("collectionContainers"), token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await buildStep(ctx, args.containerId, args.token);
    return null;
  },
});

/**
 * Delete up to `limit` of `homeId`'s section rows (a deleted box's); true
 * when rows may remain. Called by `collectionContainers.remove`.
 */
export async function dropSections(
  ctx: MutationCtx,
  ownerId: string,
  homeId: Id<"collectionContainers">,
  limit = BOX_SECTION_CLEAR_BATCH,
): Promise<boolean> {
  const rows = await ctx.db
    .query("collectionBoxSections")
    .withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", ownerId).eq("homeId", homeId))
    .take(limit);
  for (const row of rows) await ctx.db.delete(row._id);
  return rows.length === limit;
}

/** The rest of a deleted box's section rows, a batch at a time. */
export const sweepBoxSections = internalMutation({
  args: { ownerId: v.string(), homeId: v.id("collectionContainers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const home = await ctx.db.get(args.homeId);
    if (home) return null;
    if (await dropSections(ctx, args.ownerId, args.homeId)) {
      await ctx.scheduler.runAfter(0, internal.collectionBoxSections.sweepBoxSections, args);
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The owner's entry point
// ───────────────────────────────────────────────────────────────────────────

/**
 * Open a big box: make sure its section rows are built or being built.
 * Idempotent: a built box, or a build whose last step is recent, is left
 * alone; an absent state or a dead build starts a new one (the first
 * `BOX_SECTION_STEP_LINES` lines are counted in this call, the rest in a
 * scheduled chain). `rebuild` starts over whatever the state says (built,
 * absent or a dead build), except while a build is alive: the desk's repair
 * when a page of lines disagrees with the rows.
 */
export const ensureBoxSections = mutation({
  args: { containerId: v.id("collectionContainers"), rebuild: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const home = await ctx.db.get(args.containerId);
    if (!home || home.ownerId !== ownerId || home.kind !== "box") {
      refuse(COLLECTION_ERRORS.notFound, "That box isn't in your collection.");
    }
    if (args.rebuild) {
      // A build that is alive (its last step is recent) is left to finish: a repair asked for in the meantime would
      // only start it over and take its token.
      const state = home.sections;
      if (state?.state === "building" && Date.now() - state.lastTime <= BOX_SECTION_STUCK_MS) return null;
      await rebuild(ctx, home);
    } else await startSortIfNeeded(ctx, home);
    return null;
  },
});
