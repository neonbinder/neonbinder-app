/**
 * NEO-1002 / NEO-1020 / NEO-985 / NEO-1054 / NEO-1029 — `cardEdits`: read back a
 * set's built cards and correct many of them.
 *
 *   Baseball › 2024 › Topps › Chrome (setName)
 *     › Base (variantType)
 *     › Parallels (variantType)  › Gold, Black (insert, copied from Base)
 *     › Inserts (variantType)    › Heritage (insert) › Heritage Red (parallel)
 */

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, addTeam } from "../lib/testing/tidy-world";
import { syncCardPlayerLinks } from "./cardPlayerLinks";
import { syncPlayerSports } from "./players";
import { generateListingDescription } from "./features/generateListing";
import { listingInputsForStoredCard, titleForStoredCard } from "./storedCardTitle";
import {
  CARD_EDIT_LIMITS,
  CARD_GONE,
  CARD_NOT_IN_SET,
  CHECKLIST_CHANGED,
  EDIT_FAILED,
  ROW_NOT_IN_SET,
  SEARCH_TEXT_TOO_LONG,
  SWAP_PLAYER_GONE,
  SWAP_TEAM_GONE,
} from "./cardEdits";
import {
  CARD_TWICE_REFUSAL,
  NOTHING_TO_SET_REFUSAL,
  ONE_OF_EDITS_OR_SWAP,
  TEAMS_AND_NO_TEAM_REFUSAL,
  typedTitleTooLongRefusal,
} from "./lib/cardEdits/rules";

/** The card editor's writer, made to throw what a test hands it, for one card or for all. Off by default. */
const writer = vi.hoisted(() => ({ throws: null as Error | null, only: null as string | null }));
vi.mock("./selectorOptions", async (importOriginal) => {
  const real = await importOriginal<typeof import("./selectorOptions")>();
  return {
    ...real,
    updateCardImpl: (...args: Parameters<typeof real.updateCardImpl>) => {
      if (writer.throws && (writer.only === null || writer.only === args[2].id)) throw writer.throws;
      return real.updateCardImpl(...args);
    },
  };
});

/** A swap's pager, made to throw once it has answered `throwsAfter` pages. Off by default. */
const pager = vi.hoisted(() => ({ throwsAfter: null as number | null, error: null as Error | null }));
vi.mock("./cardPlayerLinks", async (importOriginal) => {
  const real = await importOriginal<typeof import("./cardPlayerLinks")>();
  return {
    ...real,
    pageCardPlayerLinksForPlayer: (...args: Parameters<typeof real.pageCardPlayerLinksForPlayer>) => {
      if (pager.throwsAfter !== null && pager.throwsAfter-- <= 0) throw pager.error;
      return real.pageCardPlayerLinksForPlayer(...args);
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;
type CardId = Id<"cardChecklist">;
type Card = Doc<"cardChecklist">;

const ADMIN = { subject: "user_card_edits_admin", role: "admin" };
const NOW = 1_700_000_000_000;
const BSC_REF = "bsc-ref-9f31";
const SL_REF = "sl-ref-77c2";
const limits = { ...CARD_EDIT_LIMITS };

let live: T[] = [];
function harness(): T {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
}
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Scheduled work (eBay queue, re-sort) is asserted on, not run behind the test's back.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  Object.assign(CARD_EDIT_LIMITS, limits);
  writer.throws = null;
  writer.only = null;
  pager.throwsAfter = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function world(t: T) {
  return t.run(async (ctx) => {
    const node = async (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId?: RowId,
    ): Promise<RowId> => {
      const id = await ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      if (parentId) {
        const parent = (await ctx.db.get(parentId))!;
        await ctx.db.patch(parentId, { children: [...(parent.children ?? []), id] });
      }
      return id;
    };
    const sport = await node("sport", "Baseball");
    const year = await node("year", "2024", sport);
    const brand = await node("manufacturer", "Topps", year);
    const set = await node("setName", "Chrome", brand);
    const base = await node("variantType", "Base", set);
    const parallels = await node("variantType", "Parallels", set);
    const gold = await node("insert", "Gold", parallels);
    const black = await node("insert", "Black", parallels);
    const inserts = await node("variantType", "Inserts", set);
    const heritage = await node("insert", "Heritage", inserts);
    const red = await node("parallel", "Heritage Red", heritage);
    const otherSet = await node("setName", "Bowman", brand);
    const otherBase = await node("variantType", "Base", otherSet);
    const league = await ctx.db.insert("leagues", {
      level: "major",
      name: "Major League Baseball",
      nameNormalized: "baseball league major",
      sportId: sport,
      lastUpdated: NOW,
    });
    const padres = await addTeam(ctx, { sport, league }, "San Diego", "Padres");
    const mets = await addTeam(ctx, { sport, league }, "New York", "Mets");
    const yankees = await addTeam(ctx, { sport, league }, "New York", "Yankees");
    const gooden = await addPlayer(ctx, { sport }, "Dwight Gooden");
    const rose = await addPlayer(ctx, { sport }, "Pete Rose");
    const bench = await addPlayer(ctx, { sport }, "Johnny Bench");
    return {
      sport, set, base, parallels, gold, black, heritage, red, otherSet, otherBase,
      padres, mets, yankees, gooden, rose, bench,
    };
  });
}
type World = Awaited<ReturnType<typeof world>>;

type Seed = {
  row?: RowId;
  number?: string;
  players?: Array<{ id: Id<"players">; printed?: string }>;
  teams?: Array<Id<"teams">>;
  extra?: Partial<Card>;
  /** Leave the title as the builder would not have written it. */
  typedTitle?: string;
};

let seq = 0;
/** A built card: linked, indexed, with the title and description the builder writes. */
async function card(t: T, w: World, seed: Seed = {}): Promise<CardId> {
  seq++;
  const number = seed.number ?? String(seq);
  return t.run(async (ctx) => {
    const players = seed.players ?? [];
    const names: string[] = [];
    for (const p of players) names.push(p.printed ?? (await ctx.db.get(p.id))!.name);
    const id = await insertTestCard(ctx, {
      selectorOptionId: seed.row ?? w.base,
      cardNumber: number,
      cardName: names.join(" / ") || `Card ${number}`,
      platformData: {},
      sortOrder: seq,
      lastUpdated: NOW,
      ...(players.length
        ? {
            playerIds: players.map((p) => p.id),
            playerLinks: players.map((p, i) => ({ playerId: p.id, nameOnCard: names[i] })),
          }
        : {}),
      ...(seed.teams ? { teamOnCardIds: seed.teams } : {}),
      ...(seed.extra ?? {}),
    });
    if (players.length) await syncCardPlayerLinks(ctx, id, players.map((p) => p.id), w.sport);
    const stored = (await ctx.db.get(id))!;
    const built = await titleForStoredCard(ctx, stored);
    const { inputs } = await listingInputsForStoredCard(ctx, stored);
    await ctx.db.patch(id, {
      listingTitle: seed.typedTitle ?? built.title,
      listingDescription: seed.extra?.listingDescription ?? generateListingDescription(inputs),
    });
    return id;
  });
}

const get = async (t: T, id: CardId) => (await t.run((ctx) => ctx.db.get(id)))!;
const admin = (t: T) => t.withIdentity(ADMIN);

type EditArgs = Record<string, unknown>;
const edit = (t: T, w: World, args: EditArgs, dryRun = false) =>
  admin(t).action(api.cardEdits.edit, { setId: w.set, dryRun, ...args } as never);
const one = (t: T, w: World, cardId: CardId, set: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  edit(t, w, { edits: [{ cardIds: [cardId], set, ...more }] });
const list = (t: T, w: World, args: Record<string, unknown> = {}) =>
  admin(t).action(api.cardEdits.list, { setId: w.set, ...args } as never);

const scheduled = (t: T, name: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((job) => job.name.replace(/\.js(?=:)/, "") === name)
      .map((job) => job.args[0] as Record<string, unknown>),
  );
const queuedForEbay = async (t: T) =>
  (await scheduled(t, "listingTitleRequeue:queueRetitledCard")).map((a) => a.cardId);

// ─── who may call ──────────────────────────────────────────────────────────

describe("auth", () => {
  test("list and edit are admin only, and a refused edit writes nothing", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w);
    const member = t.withIdentity({ subject: "user_member" });
    await expect(t.action(api.cardEdits.list, { setId: w.set })).rejects.toThrow(/not authenticated/i);
    await expect(member.action(api.cardEdits.list, { setId: w.set })).rejects.toThrow(/admin/i);
    const args = { setId: w.set, dryRun: false, edits: [{ cardIds: [id], set: { rookie: true } }] };
    await expect(t.action(api.cardEdits.edit, args)).rejects.toThrow(/not authenticated/i);
    await expect(member.action(api.cardEdits.edit, args)).rejects.toThrow(/admin/i);
    expect((await get(t, id)).attributes).toBeUndefined();
  });
});

// ─── reading back ──────────────────────────────────────────────────────────

describe("list", () => {
  test("gives each card's data, says linked per site, and no marketplace id", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, {
      number: "7",
      players: [{ id: w.gooden, printed: "Doc Gooden" }],
      teams: [w.mets],
      extra: {
        attributes: ["RC", "unmatched-bsc"],
        printRun: 50,
        platformData: { bsc: { ref: BSC_REF }, sportlots: { ref: SL_REF } },
        pendingPlayerNames: ["Someone Waiting"],
        stickerCaption: "Doc",
      },
    });
    const out = await list(t, w);
    expect(out).toMatchObject({ ok: true, complete: true, continueCursor: null, scanned: 1 });
    expect(out.cards).toEqual([
      expect.objectContaining({
        cardId: id,
        rowId: w.base,
        rowName: "Base",
        number: "7",
        name: "Doc Gooden",
        caption: "Doc",
        players: [{ playerId: w.gooden, name: "Dwight Gooden", printed: "Doc Gooden" }],
        teams: [{ teamId: w.mets, name: "New York Mets" }],
        waitingNames: ["Someone Waiting"],
        noTeam: false,
        flags: ["RC"],
        autographFormat: null,
        printRun: 50,
        unnumberedPrintRun: null,
        variation: null,
        linked: { bsc: true, sportlots: true },
      }),
    ]);
    expect(JSON.stringify(out)).not.toContain(BSC_REF);
    expect(JSON.stringify(out)).not.toContain(SL_REF);
  });

  test("filters by row, name, title, number, player, team and flag", async () => {
    const t = harness();
    const w = await world(t);
    const a = await card(t, w, { number: "1", players: [{ id: w.gooden, printed: "Doc Gooden" }], teams: [w.mets], extra: { attributes: ["RC"] } });
    const b = await card(t, w, { number: "2", players: [{ id: w.rose }], teams: [w.padres], typedTitle: "Vintage Béisbol #2" });
    const c = await card(t, w, { number: "1", row: w.gold, players: [{ id: w.bench }] });
    const ids = async (args: Record<string, unknown>) => (await list(t, w, args)).cards.map((x) => x.cardId);
    expect(await ids({})).toEqual([a, b, c]);
    expect(await ids({ rowId: w.gold })).toEqual([c]);
    expect(await ids({ name: "dwight" })).toEqual([a]);
    expect(await ids({ name: "DOC" })).toEqual([a]);
    expect(await ids({ title: "beisbol" })).toEqual([b]);
    expect(await ids({ number: "1" })).toEqual([a, c]);
    const lettered = await card(t, w, { number: "12a" });
    expect(await ids({ number: "12A" })).toEqual([lettered]);
    expect(await ids({ playerId: w.rose })).toEqual([b]);
    expect(await ids({ teamId: w.mets })).toEqual([a]);
    expect(await ids({ flag: "RC" })).toEqual([a]);
  });

  test("refuses a row of another set, and search text past 100 characters", async () => {
    const t = harness();
    const w = await world(t);
    expect(await list(t, w, { rowId: w.otherBase })).toMatchObject({ ok: false, message: ROW_NOT_IN_SET, cards: [] });
    expect(await list(t, w, { title: "x".repeat(101) })).toMatchObject({ ok: false, message: SEARCH_TEXT_TOO_LONG });
    expect(await admin(t).action(api.cardEdits.list, { setId: w.base })).toMatchObject({ ok: false, message: "Pick a set." });
  });

  test("walks a 3,000-card row to the end, each card once, and binds the cursor to its filters", async () => {
    const t = harness();
    const w = await world(t);
    await t.run(async (ctx) => {
      for (let i = 1; i <= 3000; i++) {
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: w.base,
          cardNumber: String(i),
          cardName: `Card ${i}`,
          listingTitle: i % 100 === 0 ? `Century #${i}` : `#${i}`,
          platformData: {},
          sportId: w.sport,
          sortOrder: i,
          lastUpdated: NOW,
        });
      }
    });
    const seen = new Set<string>();
    let cursor: string | undefined;
    let calls = 0;
    do {
      const out = await list(t, w, { limit: 200, ...(cursor ? { cursor } : {}) });
      expect(out.ok).toBe(true);
      expect(out.cards.length).toBeLessThanOrEqual(200);
      for (const c of out.cards) seen.add(c.cardId);
      cursor = out.continueCursor ?? undefined;
      calls++;
    } while (cursor);
    expect(seen.size).toBe(3000);
    expect(calls).toBeLessThanOrEqual(17);

    // Out of time: one walk a call, and the next carries on from it.
    CARD_EDIT_LIMITS.budgetMs = 0;
    const first = await list(t, w, { title: "century" });
    expect(first).toMatchObject({ complete: false, scanned: 200 });
    expect(first.cards.map((c) => c.number)).toEqual(["100", "200"]);
    const second = await list(t, w, { title: "century", cursor: first.continueCursor! });
    expect(second.cards.map((c) => c.number)).toEqual(["300", "400"]);
    expect(await list(t, w, { title: "other", cursor: first.continueCursor! })).toMatchObject({ ok: false, message: CHECKLIST_CHANGED });
    expect(await list(t, w, { cursor: "nonsense" })).toMatchObject({ ok: false, message: CHECKLIST_CHANGED });
  }, 60_000);
});

// ─── the input ─────────────────────────────────────────────────────────────

describe("edit: input", () => {
  test("a bad call is refused whole and writes nothing", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w);
    const before = await get(t, id);
    const refusal = async (args: EditArgs) => (await edit(t, w, args)).message;
    expect(await refusal({})).toBe(ONE_OF_EDITS_OR_SWAP);
    expect(await refusal({ edits: [{ cardIds: [id], set: {} }] })).toBe(NOTHING_TO_SET_REFUSAL);
    expect(await refusal({ edits: [{ cardIds: [id, id], set: { rookie: true } }] })).toBe(CARD_TWICE_REFUSAL);
    expect(await refusal({ edits: [{ cardIds: [id], set: { teamIds: [w.mets], noTeam: true } }] })).toBe(TEAMS_AND_NO_TEAM_REFUSAL);
    expect(await refusal({ edits: [{ cardIds: [id], set: { cardNumber: "  " } }] })).toBe("A card needs a number.");
    expect(await refusal({ edits: [{ cardIds: [id], set: { cardNumber: "9".repeat(33) } }] })).toBe(
      "Card number is 33 characters; the limit is 32.",
    );
    expect(await get(t, id)).toEqual(before);
  });

  test("a card of another set and a card that is gone are refused one by one; the rest apply", async () => {
    const t = harness();
    const w = await world(t);
    const mine = await card(t, w);
    const theirs = await card(t, w, { row: w.otherBase });
    const gone = await card(t, w);
    await t.run((ctx) => ctx.db.delete(gone));
    const out = await edit(t, w, { edits: [{ cardIds: [theirs, mine, gone], set: { rookie: true } }] });
    expect(out.counts).toEqual({ applied: 1, alreadySo: 0, refused: 2, typedTitleKept: 0 });
    expect(out.cards.filter((c) => c.status === "refused")).toEqual([
      { cardId: theirs, rowName: "", number: "", status: "refused", reason: CARD_NOT_IN_SET, changes: [] },
      { cardId: gone, rowName: "", number: "", status: "refused", reason: CARD_GONE, changes: [] },
    ]);
    expect((await get(t, theirs)).attributes).toBeUndefined();
    expect((await get(t, mine)).attributes).toEqual(["RC"]);
  });

  test("a card the editor refuses is rolled back alone", async () => {
    const t = harness();
    const w = await world(t);
    const a = await card(t, w);
    const b = await card(t, w);
    const out = await edit(t, w, {
      edits: [
        { cardIds: [a], set: { printRun: 25 } },
        { cardIds: [b], set: { autograph: "On Card", printRun: -1 } },
      ],
    });
    expect(out.counts).toMatchObject({ applied: 1, refused: 1 });
    expect(out.cards.find((c) => c.cardId === b)?.reason).toMatch(/^Print run must be a whole number/);
    expect((await get(t, a)).printRun).toBe(25);
    // The autograph type was saved before the print run was refused: it went back with it.
    expect((await get(t, b)).features?.autographed).toBeUndefined();
  });
});

// ─── each field ────────────────────────────────────────────────────────────

describe("edit: fields", () => {
  test("an empty field is filled; a different value needs overwrite; the same value is alreadySo", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, { players: [{ id: w.rose }] });

    const filled = await one(t, w, id, { teamIds: [w.padres], printRun: 50 });
    expect(filled.counts).toMatchObject({ applied: 1 });
    expect(filled.cards[0].changes).toEqual([
      { field: "printRun", before: null, after: "/50" },
      { field: "teams", before: null, after: "San Diego Padres" },
    ]);
    expect(filled.cards[0].title).toMatchObject({ typed: false, kept: false });
    expect(filled.cards[0].title!.after).toContain("/50");
    expect((await get(t, id)).listingTitle).toBe(filled.cards[0].title!.after);

    const same = await one(t, w, id, { teamIds: [w.padres], printRun: 50 });
    expect(same.counts).toEqual({ applied: 0, alreadySo: 1, refused: 0, typedTitleKept: 0 });
    expect(same.cards).toEqual([]);

    const held = await get(t, id);
    const refused = await one(t, w, id, { teamIds: [w.mets], printRun: null });
    expect(refused.cards[0].reason).toBe("Has /50, San Diego Padres already. Set overwrite to change it.");
    expect(await get(t, id)).toEqual(held);

    await one(t, w, id, { teamIds: [w.mets], printRun: null }, { overwrite: true });
    const after = await get(t, id);
    expect(after.teamOnCardIds).toEqual([w.mets]);
    expect(after.printRun).toBeUndefined();
  });

  test("No Team, and a team over it", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, { teams: [w.padres] });
    const refused = await one(t, w, id, { noTeam: true });
    expect(refused.cards[0].reason).toContain("San Diego Padres");
    const out = await one(t, w, id, { noTeam: true }, { overwrite: true });
    expect(out.cards[0].changes).toEqual([
      { field: "teams", before: "San Diego Padres", after: null },
      { field: "noTeam", before: null, after: "No Team" },
    ]);
    expect((await get(t, id)).teamNoneConfirmedByUserId).toBe(ADMIN.subject);
    expect(JSON.stringify(out)).not.toContain(ADMIN.subject);
    expect((await one(t, w, id, { noTeam: true })).counts.alreadySo).toBe(1);
    expect((await one(t, w, id, { teamIds: [w.mets] })).cards[0].reason).toContain("No Team");
  });

  test("No Team clears team text on a card already stamped, previewed the same", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, {
      extra: { teamNoneConfirmedAt: NOW, pendingTeamNames: ["Nowhere Nines"] },
    });
    const args = { edits: [{ cardIds: [id], set: { noTeam: true } }] };
    const preview = await edit(t, w, args, true);
    const applied = await edit(t, w, args);
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.counts).toMatchObject({ applied: 1, alreadySo: 0, refused: 0 });
    expect(applied.cards[0].changes).toEqual([
      { field: "waitingNames", before: "Nowhere Nines", after: null },
    ]);
    expect(await get(t, id)).toMatchObject({ teamNoneConfirmedAt: NOW });
    expect((await get(t, id)).pendingTeamNames).toBeUndefined();
    expect((await edit(t, w, args)).counts).toMatchObject({ applied: 0, alreadySo: 1 });
  });

  test("flags and short print: on fills, off and another short print overwrite", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, { extra: { attributes: ["SP"] } });
    await one(t, w, id, { rookie: true, relic: true, caseHit: true });
    expect((await get(t, id)).attributes).toEqual(["SP", "RC", "RELIC", "CASEHIT"]);
    const off = await one(t, w, id, { rookie: false, shortPrint: "SSP" });
    expect(off.cards[0].reason).toBe("Has the RC flag, SP already. Set overwrite to change it.");
    await one(t, w, id, { rookie: false, shortPrint: "SSP" }, { overwrite: true });
    expect((await get(t, id)).attributes).toEqual(["RELIC", "CASEHIT", "SSP"]);
    await one(t, w, id, { shortPrint: "none" }, { overwrite: true });
    expect((await get(t, id)).attributes).toEqual(["RELIC", "CASEHIT"]);
    expect((await one(t, w, id, { rookie: false })).counts.alreadySo).toBe(1);
  });

  test("autograph: a type, no type, and not signed", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w);
    await one(t, w, id, { autograph: "formatUnknown" });
    expect((await get(t, id)).attributes).toEqual(["AU"]);
    const typed = await one(t, w, id, { autograph: "On Card" });
    expect(typed.counts.applied).toBe(1);
    expect((await get(t, id)).features?.autographed).toBe("On Card");

    expect((await one(t, w, id, { autograph: "Sticker/Label" })).cards[0].reason).toContain("an On Card autograph");
    await one(t, w, id, { autograph: "formatUnknown" }, { overwrite: true });
    expect((await get(t, id)).attributes).toEqual(["AU"]);
    expect((await get(t, id)).features?.autographed).toBeUndefined();

    await one(t, w, id, { autograph: "Sticker/Label" });
    await one(t, w, id, { autograph: "none" }, { overwrite: true });
    const after = await get(t, id);
    expect(after.attributes).toEqual([]);
    expect(after.features?.autographed).toBeUndefined();
    expect((await one(t, w, id, { autograph: "none" })).counts.alreadySo).toBe(1);
  });

  test("a typed title and description are kept and called out; replaceTypedTitle rebuilds the title", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, {
      players: [{ id: w.rose }],
      typedTitle: "My own words",
      extra: { listingDescription: "My own description" },
    });
    const out = await one(t, w, id, { printRun: 10 });
    expect(out.counts).toMatchObject({ applied: 1, typedTitleKept: 1 });
    expect(out.cards[0]).toMatchObject({
      title: { before: "My own words", after: "My own words", typed: true, kept: true },
      descriptionKept: true,
    });
    expect(await get(t, id)).toMatchObject({ listingTitle: "My own words", listingDescription: "My own description", printRun: 10 });

    // The data is already so: asking to replace the title is still a write.
    const replaced = await one(t, w, id, { printRun: 10 }, { replaceTypedTitle: true });
    expect(replaced.counts).toMatchObject({ applied: 1, typedTitleKept: 0 });
    expect(replaced.cards[0].title).toMatchObject({ typed: true, kept: false });
    const after = await get(t, id);
    expect(after.listingTitle).toContain("/10");
    expect(after.listingDescription).toBe("My own description");
  });

  test("a player edit keeps the printed names: the new player takes the old one's", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, {
      players: [
        { id: w.gooden, printed: "Doc Gooden" },
        { id: w.rose, printed: "Charlie Hustle" },
      ],
    });
    const out = await one(t, w, id, { player: { fromPlayerId: w.gooden, toPlayerId: w.bench } });
    expect(out.cards[0].changes).toEqual([
      {
        field: "players",
        before: "Dwight Gooden (printed Doc Gooden) / Pete Rose (printed Charlie Hustle)",
        after: "Johnny Bench (printed Doc Gooden) / Pete Rose (printed Charlie Hustle)",
      },
    ]);
    expect((await get(t, id)).playerLinks).toEqual([
      { playerId: w.bench, nameOnCard: "Doc Gooden" },
      { playerId: w.rose, nameOnCard: "Charlie Hustle" },
    ]);
    const refused = await one(t, w, await card(t, w), { player: { fromPlayerId: w.gooden, toPlayerId: w.bench } });
    expect(refused.cards[0].reason).toBe("Dwight Gooden isn't on this card.");
  });
});

// ─── swaps ─────────────────────────────────────────────────────────────────

describe("edit: swap", () => {
  test("a team swap moves only that player's cards of this set, and keeps a second team", async () => {
    const t = harness();
    const w = await world(t);
    const two = await card(t, w, { players: [{ id: w.rose }], teams: [w.padres, w.yankees] });
    const parallel = await card(t, w, { row: w.gold, players: [{ id: w.rose }], teams: [w.padres] });
    const already = await card(t, w, { players: [{ id: w.rose }], teams: [w.mets] });
    const unrelatedTeam = await card(t, w, { players: [{ id: w.rose }], teams: [w.yankees] });
    const otherPlayer = await card(t, w, { players: [{ id: w.bench }], teams: [w.padres] });
    const otherSet = await card(t, w, { row: w.otherBase, players: [{ id: w.rose }], teams: [w.padres] });
    const swap = { kind: "team", playerId: w.rose, fromTeamId: w.padres, toTeamId: w.mets };

    const oneRow = await edit(t, w, { swap: { ...swap, rowId: w.gold } }, true);
    expect(oneRow.cards.map((c) => c.cardId)).toEqual([parallel]);
    expect(await edit(t, w, { swap: { ...swap, rowId: w.otherBase } })).toMatchObject({ ok: false, message: ROW_NOT_IN_SET });

    const out = await edit(t, w, { swap });
    expect(out).toMatchObject({ ok: true, complete: true, counts: { applied: 2, alreadySo: 1, refused: 0 } });
    expect((await get(t, two)).teamOnCardIds).toEqual([w.mets, w.yankees]);
    expect((await get(t, parallel)).teamOnCardIds).toEqual([w.mets]);
    expect((await get(t, already)).teamOnCardIds).toEqual([w.mets]);
    expect((await get(t, unrelatedTeam)).teamOnCardIds).toEqual([w.yankees]);
    expect((await get(t, otherPlayer)).teamOnCardIds).toEqual([w.padres]);
    expect((await get(t, otherSet)).teamOnCardIds).toEqual([w.padres]);
  });

  test("a player swap relinks across pages of links and keeps each printed name", async () => {
    CARD_EDIT_LIMITS.swapLinks = 7;
    CARD_EDIT_LIMITS.writesPerPage = 3;
    const t = harness();
    const w = await world(t);
    const ids: CardId[] = [];
    for (let i = 0; i < 25; i++) {
      ids.push(await card(t, w, { players: [{ id: w.gooden, printed: `Doc ${i}` }] }));
    }
    const other = await card(t, w, { row: w.otherBase, players: [{ id: w.gooden }] });
    const swap = { kind: "player", fromPlayerId: w.gooden, toPlayerId: w.rose };
    const preview = await edit(t, w, { swap }, true);
    const applied = await edit(t, w, { swap });
    expect(applied.counts.applied).toBe(25);
    expect(preview).toEqual({ ...applied, dryRun: true });
    for (const [i, id] of ids.entries()) {
      expect((await get(t, id)).playerLinks).toEqual([{ playerId: w.rose, nameOnCard: `Doc ${i}` }]);
    }
    expect((await get(t, other)).playerIds).toEqual([w.gooden]);
  });

  test("out of time, a swap hands back a cursor that finishes it", async () => {
    CARD_EDIT_LIMITS.swapLinks = 2;
    CARD_EDIT_LIMITS.budgetMs = 0;
    const t = harness();
    const w = await world(t);
    for (let i = 0; i < 5; i++) await card(t, w, { players: [{ id: w.gooden }] });
    const swap = { kind: "player", fromPlayerId: w.gooden, toPlayerId: w.rose };
    let cursor: string | undefined;
    let applied = 0;
    let calls = 0;
    do {
      const out = await edit(t, w, { swap, ...(cursor ? { cursor } : {}) });
      applied += out.counts.applied;
      cursor = out.continueCursor ?? undefined;
      calls++;
    } while (cursor);
    expect(applied).toBe(5);
    expect(calls).toBe(3);
  });
});

// ─── carrying to parallels ─────────────────────────────────────────────────

describe("edit: carryToParallels", () => {
  const source = (t: T, w: World) => card(t, w, { number: "10", players: [{ id: w.rose }], teams: [w.padres] });
  const copy = (t: T, w: World, row: RowId) => card(t, w, { row, number: "10", players: [{ id: w.rose }], teams: [w.padres] });
  const carry = (t: T, w: World, cardId: CardId, set: Record<string, unknown>, dryRun = false) =>
    edit(t, w, { edits: [{ cardIds: [cardId], set, overwrite: true, carryToParallels: true }] }, dryRun);

  test("writes the one match of each row built from the card's row, reports none and several", async () => {
    const t = harness();
    const w = await world(t);
    const base = await source(t, w);
    const gold = await copy(t, w, w.gold);
    const blackA = await copy(t, w, w.black);
    const blackB = await copy(t, w, w.black);
    // Heritage is built from nothing here; its own parallel is built from Heritage, not from Base.
    const heritage = await copy(t, w, w.heritage);

    const out = await carry(t, w, base, { teamIds: [w.mets] });
    expect(out.counts).toMatchObject({ applied: 2, refused: 0 });
    // The parallel first, the card itself last.
    expect(out.cards.map((c) => [c.cardId, c.carriedFrom])).toEqual([
      [gold, base],
      [base, undefined],
    ]);
    expect(out.notCarried).toEqual([{ rowId: w.black, rowName: "Black", none: [], several: ["10"] }]);
    expect((await get(t, gold)).teamOnCardIds).toEqual([w.mets]);
    for (const id of [blackA, blackB, heritage]) expect((await get(t, id)).teamOnCardIds).toEqual([w.padres]);

    const inHeritage = await carry(t, w, heritage, { teamIds: [w.mets] });
    expect(inHeritage.notCarried).toEqual([{ rowId: w.red, rowName: "Heritage Red", none: ["10"], several: [] }]);
  });

  test("two alike cards in the card's own row pair with nothing", async () => {
    const t = harness();
    const w = await world(t);
    const a = await source(t, w);
    await source(t, w);
    const gold = await copy(t, w, w.gold);
    const out = await carry(t, w, a, { teamIds: [w.mets] });
    expect(out.notCarried.find((r) => r.rowId === w.gold)).toMatchObject({ several: ["10"] });
    expect((await get(t, gold)).teamOnCardIds).toEqual([w.padres]);
  });

  test("numbers that differ only by capitals match, and two such in one row are a tie", async () => {
    const t = harness();
    const w = await world(t);
    const lettered = (number: string, row?: RowId) =>
      card(t, w, { number, ...(row ? { row } : {}), players: [{ id: w.rose }], teams: [w.padres] });
    const base = await lettered("12a");
    const gold = await lettered("12A", w.gold);
    const blackA = await lettered("12a", w.black);
    const blackB = await lettered("12A", w.black);

    const out = await carry(t, w, base, { teamIds: [w.mets] });
    expect(out.cards.map((c) => [c.cardId, c.carriedFrom])).toEqual([
      [gold, base],
      [base, undefined],
    ]);
    expect(out.notCarried).toEqual([{ rowId: w.black, rowName: "Black", none: [], several: ["12a"] }]);
    expect(await get(t, gold)).toMatchObject({ cardNumber: "12A", teamOnCardIds: [w.mets] });
    for (const id of [blackA, blackB]) expect((await get(t, id)).teamOnCardIds).toEqual([w.padres]);

    // A twin that differs only by capitals in the card's own row pairs with nothing.
    await lettered("12A");
    const tied = await carry(t, w, base, { teamIds: [w.padres] });
    expect(tied.notCarried.find((r) => r.rowId === w.gold)).toMatchObject({ several: ["12a"] });
    expect((await get(t, gold)).teamOnCardIds).toEqual([w.mets]);
  });

  test("a prefix and a variation letter match in either case, and both spellings in one row are a tie", async () => {
    const t = harness();
    const w = await world(t);
    const lettered = (number: string, row?: RowId) =>
      card(t, w, { number, ...(row ? { row } : {}), players: [{ id: w.rose }], teams: [w.padres] });
    const base = await lettered("RC-27A");
    const gold = await lettered("RC-27a", w.gold);
    const blackA = await lettered("RC-27A", w.black);
    const blackB = await lettered("RC-27a", w.black);

    const out = await carry(t, w, base, { teamIds: [w.mets] });
    expect(out.notCarried).toEqual([{ rowId: w.black, rowName: "Black", none: [], several: ["RC-27A"] }]);
    expect(await get(t, gold)).toMatchObject({ cardNumber: "RC-27a", teamOnCardIds: [w.mets] });
    for (const id of [blackA, blackB]) expect((await get(t, id)).teamOnCardIds).toEqual([w.padres]);

    // The same two spellings in the card's own row: it pairs with nothing.
    await lettered("RC-27a");
    const tied = await carry(t, w, base, { teamIds: [w.padres] });
    expect(tied.notCarried.find((r) => r.rowId === w.gold)).toMatchObject({ several: ["RC-27A"] });
    expect((await get(t, gold)).teamOnCardIds).toEqual([w.mets]);
  });

  test("a number and player fix carries, preview equals apply, and a repeat is alreadySo", async () => {
    const t = harness();
    const w = await world(t);
    const base = await source(t, w);
    const gold = await copy(t, w, w.gold);
    const black = await copy(t, w, w.black);
    const set = { cardNumber: "10a", player: { fromPlayerId: w.rose, toPlayerId: w.bench } };
    const preview = await carry(t, w, base, set, true);
    const applied = await carry(t, w, base, set);
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.counts.applied).toBe(3);
    for (const id of [base, gold, black]) {
      expect(await get(t, id)).toMatchObject({ cardNumber: "10a", playerIds: [w.bench] });
    }
    const again = await carry(t, w, base, set);
    expect(again.counts).toEqual({ applied: 0, alreadySo: 3, refused: 0, typedTitleKept: 0 });
    expect(again.notCarried).toEqual([]);
  });

  test("a call that stops part way is finished by its cursor, and by asking again", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 1;
    CARD_EDIT_LIMITS.budgetMs = 0;
    const t = harness();
    const w = await world(t);
    const base = await source(t, w);
    const gold = await copy(t, w, w.gold);
    const black = await copy(t, w, w.black);
    const first = await carry(t, w, base, { cardNumber: "11" });
    expect(first).toMatchObject({ complete: false, counts: { applied: 1 } });
    expect((await get(t, gold)).cardNumber).toBe("11");
    expect((await get(t, base)).cardNumber).toBe("10");

    // A fresh call still finds the rest by the number the card holds, and the done one by what it reads now.
    CARD_EDIT_LIMITS.budgetMs = 20_000;
    const rest = await carry(t, w, base, { cardNumber: "11" });
    expect(rest).toMatchObject({ complete: true, counts: { applied: 2, alreadySo: 1 }, notCarried: [] });
    for (const id of [base, gold, black]) expect((await get(t, id)).cardNumber).toBe("11");
  });

  test("a cursor continues only its own input", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 1;
    CARD_EDIT_LIMITS.budgetMs = 0;
    const t = harness();
    const w = await world(t);
    const base = await source(t, w);
    await copy(t, w, w.gold);
    const first = await carry(t, w, base, { printRun: 5 });
    const cursor = first.continueCursor!;
    const edits = [{ cardIds: [base], set: { printRun: 5 }, overwrite: true, carryToParallels: true }];
    expect(await edit(t, w, { edits, cursor }, true)).toMatchObject({ ok: false, message: CHECKLIST_CHANGED });
    expect(await edit(t, w, { edits: [{ ...edits[0], set: { printRun: 6 } }], cursor })).toMatchObject({ ok: false });
    CARD_EDIT_LIMITS.budgetMs = 20_000;
    const done = await edit(t, w, { edits, cursor });
    expect(done).toMatchObject({ ok: true, complete: true, counts: { applied: 1 } });
  });
});

// ─── the carry on a set with no Base ───────────────────────────────────────

describe("edit: carryToParallels from a chosen parallel", () => {
  test("carries from the row the Parallel type picked, and from no other", async () => {
    const t = harness();
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.delete(w.base);
      const set = (await ctx.db.get(w.set))!;
      await ctx.db.patch(w.set, { children: set.children!.filter((id) => id !== w.base) });
      await ctx.db.patch(w.parallels, { parallelSourceId: w.gold });
    });
    const gold = await card(t, w, { row: w.gold, number: "3", players: [{ id: w.rose }] });
    const black = await card(t, w, { row: w.black, number: "3", players: [{ id: w.rose }] });
    const carried = await edit(t, w, { edits: [{ cardIds: [gold], set: { rookie: true }, carryToParallels: true }] });
    expect(carried.cards.map((c) => [c.cardId, c.carriedFrom])).toEqual([
      [black, gold],
      [gold, undefined],
    ]);
    const other = await edit(t, w, { edits: [{ cardIds: [black], set: { relic: true }, carryToParallels: true }] });
    expect(other).toMatchObject({ counts: { applied: 1 }, notCarried: [] });
    expect((await get(t, gold)).attributes).toEqual(["RC"]);
  });
});

// ─── the carry on a large set ──────────────────────────────────────────────

/**
 * Convex allows a function 32,000 documents read, 16 MiB read and 4,096 reads
 * from the database. A carry must stay under a quarter of each on a set of 500
 * rows. Resolving every row in one query read 2,715 documents and 12 MB with
 * 1,915 database reads (2,914 / 12 MB / 2,114 for 200 cards), so the rows are
 * resolved a page at a time and only those that could copy from the card's row.
 */
describe("edit: carryToParallels on a 500-row set", () => {
  const QUARTER = { documentsRead: 8_000, bytesRead: 4 * 1024 * 1024, databaseQueries: 1_024 };
  const UNDER_BASE = 400;
  const UNDER_INSERT = 100;

  async function largeSet(t: T) {
    return t.run(async (ctx) => {
      // What a built row carries, so the bytes read are a real row's.
      const built = {
        platformData: {},
        children: [] as RowId[],
        lastUpdated: NOW,
        features: { season: "2024", manufacturer: "Topps", setName: "Chrome", cardType: "Parallel", printRun: "99" },
      };
      const node = (level: Doc<"selectorOptions">["level"], value: string, parentId?: RowId, extra = {}) =>
        ctx.db.insert("selectorOptions", { ...built, level, value, ...(parentId ? { parentId } : {}), ...extra });
      const sport = await node("sport", "Baseball");
      const year = await node("year", "2024", sport);
      const brand = await node("manufacturer", "Topps", year);
      const set = await node("setName", "Chrome", brand);
      const base = await node("variantType", "Base", set, { cardCount: 200 });
      const parallels = await node("variantType", "Parallels", set);
      const inserts = await node("variantType", "Inserts", set);
      const heritage = await node("insert", "Heritage", inserts);
      const underBase: RowId[] = [];
      for (let i = 0; i < UNDER_BASE; i++) underBase.push(await node("insert", `Gold Wave ${i}`, parallels));
      const underInsert: RowId[] = [];
      for (let i = 0; i < UNDER_INSERT; i++) underInsert.push(await node("parallel", `Heritage ${i}`, heritage));
      await ctx.db.patch(parallels, { children: underBase });
      await ctx.db.patch(heritage, { children: underInsert });
      await ctx.db.patch(inserts, { children: [heritage] });
      await ctx.db.patch(set, { children: [base, parallels, inserts] });
      const add = (row: RowId, number: number) =>
        ctx.db.insert("cardChecklist", {
          selectorOptionId: row,
          cardNumber: String(number),
          cardName: `Card ${number}`,
          listingTitle: `#${number}`,
          platformData: {},
          sportId: sport,
          sortOrder: number,
          lastUpdated: NOW,
        });
      const cards: CardId[] = [];
      for (let i = 1; i <= 200; i++) cards.push(await add(base, i));
      // Ten of the 400 rows hold card 1.
      for (let i = 0; i < 10; i++) await add(underBase[i], 1);
      return { set, base, parallels, heritage, cards, underBase, underInsert };
    });
  }

  /** What one internal function reads. */
  const cost = <X,>(t: T, run: (ctx: Parameters<Parameters<T["run"]>[0]>[0]) => Promise<X>) =>
    t.run(async (ctx) => {
      const before = await ctx.meta.getTransactionMetrics();
      const out = await run(ctx);
      const after = await ctx.meta.getTransactionMetrics();
      const used = (key: keyof typeof QUARTER) => after[key].used - before[key].used;
      return {
        out,
        documentsRead: used("documentsRead"),
        bytesRead: used("bytesRead"),
        databaseQueries: used("databaseQueries"),
      };
    });

  test("each query reads a pinned number of documents, under a quarter of every limit", async () => {
    const t = harness();
    const w = await largeSet(t);
    const edits = (n: number) => [{ cardIds: w.cards.slice(0, n), set: { rookie: true }, carryToParallels: true }];
    const under = (read: { documentsRead: number; bytesRead: number; databaseQueries: number }) => {
      for (const key of ["documentsRead", "bytesRead", "databaseQueries"] as const) {
        expect(read[key], key).toBeLessThan(QUARTER[key]);
      }
    };

    for (const [n, documents] of [[1, 4], [200, 203]] as const) {
      const plan = await cost(t, (ctx) => ctx.runQuery(internal.cardEdits.editPlan, { setId: w.set, edits: edits(n) }));
      expect(plan.documentsRead).toBe(documents);
      under(plan);
    }
    const candidates = await cost(t, (ctx) =>
      ctx.runQuery(internal.cardEdits.carryCandidates, { setId: w.set, sourceRowIds: [w.base] }),
    );
    // The rows under the Base's Parallel type, and none of the insert's.
    expect(candidates.out).toEqual([{ sourceRowId: w.base, rowIds: w.underBase }]);
    expect(candidates.documentsRead).toBe(4);
    under(candidates);

    const page = await cost(t, (ctx) =>
      ctx.runQuery(internal.cardEdits.carryPage, {
        sourceRowId: w.base,
        rowIds: w.underBase.slice(0, CARD_EDIT_LIMITS.carryRows),
      }),
    );
    expect(page.out).toHaveLength(50);
    expect(page.documentsRead).toBe(250);
    under(page);

    const writes = await cost(t, (ctx) =>
      ctx.runMutation(internal.cardEdits.editPage, {
        setId: w.set,
        userId: ADMIN.subject,
        dryRun: false,
        edits: edits(1),
        units: w.underBase.slice(0, CARD_EDIT_LIMITS.writesPerPage).map((carryRowId) => ({
          cardId: w.cards[0],
          edit: 0,
          carryRowId,
        })),
      }),
    );
    expect(writes.out.cards).toHaveLength(10);
    expect(writes.documentsRead).toBe(234);
    under(writes);
  }, 60_000);

  test("the whole call runs inside those bounds and reaches the same answer", async () => {
    const t = convexTest({ schema, modules, transactionLimits: QUARTER });
    live.push(t);
    const w = await largeSet(t);
    const out = await admin(t).action(api.cardEdits.edit, {
      setId: w.set,
      dryRun: true,
      edits: [{ cardIds: [w.cards[0]], set: { rookie: true }, carryToParallels: true }],
    });
    expect(out).toMatchObject({ ok: true, complete: true, counts: { applied: 11, refused: 0 } });
    // Parallels first, the card itself last; every row without its card is reported.
    expect(out.cards.at(-1)).toMatchObject({ cardId: w.cards[0], rowName: "Base" });
    expect(out.cards.slice(0, -1).every((c) => c.carriedFrom === w.cards[0])).toBe(true);
    expect(out.notCarried).toHaveLength(UNDER_BASE - 10);
  }, 60_000);
});

// ─── preview ───────────────────────────────────────────────────────────────

describe("edit: preview", () => {
  test("answers what the apply answers, field for field, and writes and schedules nothing", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 2;
    CARD_EDIT_LIMITS.appliedListed = 3;
    const t = harness();
    const w = await world(t);
    const ids: CardId[] = [];
    for (let i = 0; i < 5; i++) ids.push(await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] }));
    const typed = await card(t, w, { number: "900", typedTitle: "Typed" });
    const edits = [
      { cardIds: ids, set: { teamIds: [w.mets], autograph: "On Card", printRun: 99 }, overwrite: true },
      { cardIds: [typed], set: { cardNumber: "77" }, overwrite: true },
    ];
    const snapshot = () =>
      t.run(async (ctx) => ({
        cards: await ctx.db.query("cardChecklist").collect(),
        jobs: (await ctx.db.system.query("_scheduled_functions").collect()).length,
      }));
    const before = await snapshot();
    const preview = await edit(t, w, { edits }, true);
    expect(await snapshot()).toEqual(before);
    const applied = await edit(t, w, { edits });
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.counts).toEqual({ applied: 6, alreadySo: 0, refused: 0, typedTitleKept: 1 });
    expect(applied.cards).toHaveLength(3);
    expect(applied.cardsMore).toBe(3);
  });
});

// ─── card numbers (NEO-1029) ───────────────────────────────────────────────

describe("edit: card numbers", () => {
  const keys = (t: T, cardId: CardId) =>
    t.run((ctx) => ctx.db.query("cardMatchKeys").withIndex("by_card", (q) => q.eq("cardId", cardId)).collect());

  test("re-cuts the match keys, keeps the marketplace links and SKU, and queues eBay", async () => {
    const t = harness();
    const w = await world(t);
    const platformData = { bsc: { ref: BSC_REF }, sportlots: { ref: SL_REF } };
    const id = await card(t, w, { number: "5", players: [{ id: w.rose }], extra: { platformData, sku: "NB-5" } });
    const out = await one(t, w, id, { cardNumber: " RC-27a " }, { overwrite: true });
    expect(out.cards[0]).toMatchObject({ number: "RC-27a", changes: [{ field: "cardNumber", before: "5", after: "RC-27a" }] });
    const after = await get(t, id);
    expect(after).toMatchObject({ cardNumber: "RC-27a", platformData, sku: "NB-5" });
    expect((await keys(t, id)).map((k) => k.numberKey)).toEqual(["RC27A"]);
    // The title carries the number, so the card editor queues it itself and no second call is made.
    expect(after.listingTitle).toContain("RC-27a");
    expect(await queuedForEbay(t)).toEqual([]);
    expect(JSON.stringify(out)).not.toContain(BSC_REF);
    expect(JSON.stringify(out)).not.toContain(SL_REF);
  });

  test("queues eBay when the title doesn't move with the number", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, { number: "5", typedTitle: "Typed" });
    await one(t, w, id, { cardNumber: "6" }, { overwrite: true });
    expect((await get(t, id)).listingTitle).toBe("Typed");
    expect(await queuedForEbay(t)).toEqual([id]);
  });

  test("changing a number needs overwrite", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, { number: "5" });
    expect((await one(t, w, id, { cardNumber: "6" })).cards[0].reason).toBe(
      "Has number #5 already. Set overwrite to change it.",
    );
    expect((await one(t, w, id, { cardNumber: "5" })).counts.alreadySo).toBe(1);
  });

  test("re-sorts each touched row once", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 1;
    const t = harness();
    const w = await world(t);
    const first = await card(t, w, { number: "1" });
    const second = await card(t, w, { number: "2" });
    const gold = await card(t, w, { row: w.gold, number: "3" });
    const edits = [
      { cardIds: [first], set: { cardNumber: "9" }, overwrite: true },
      { cardIds: [second], set: { cardNumber: "4" }, overwrite: true },
      { cardIds: [gold], set: { cardNumber: "8" }, overwrite: true },
    ];
    await edit(t, w, { edits }, true);
    const name = "selectorOptions:restampCardChecklistSortOrdersBatch";
    expect(await scheduled(t, name)).toEqual([]);
    await edit(t, w, { edits });
    const jobs = await scheduled(t, name);
    expect(jobs.map((j) => j.selectorOptionId).sort()).toEqual([w.base, w.gold].sort());
    await t.mutation(internal.selectorOptions.restampCardChecklistSortOrdersBatch, jobs.find((j) => j.selectorOptionId === w.base) as never);
    expect((await get(t, second)).sortOrder).toBe(0);
    expect((await get(t, first)).sortOrder).toBe(1);
  });

  test("allows a repeated number and says which cards share it, the same in a preview", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 1;
    const t = harness();
    const w = await world(t);
    const holder = await card(t, w, { number: "50" });
    const mover = await card(t, w, { number: "51" });
    const leaver = await card(t, w, { number: "52" });
    const joiner = await card(t, w, { number: "53" });
    const edits = [
      { cardIds: [mover], set: { cardNumber: "52" }, overwrite: true },
      { cardIds: [leaver], set: { cardNumber: "60" }, overwrite: true },
      { cardIds: [joiner], set: { cardNumber: "50" }, overwrite: true },
    ];
    const preview = await edit(t, w, { edits }, true);
    const applied = await edit(t, w, { edits });
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.cards.map((c) => c.sameNumberCards)).toEqual([undefined, undefined, [holder]]);
  });

  test("updateCard trims, and refuses a blank or over-long number", async () => {
    const t = harness();
    const w = await world(t);
    const id = await card(t, w, { number: "5" });
    const update = (cardNumber: string) => admin(t).mutation(api.selectorOptions.updateCard, { id, cardNumber });
    await expect(update("   ")).rejects.toThrow("A card needs a number.");
    await expect(update("1".repeat(33))).rejects.toThrow("Card number is 33 characters; the limit is 32.");
    expect((await get(t, id)).cardNumber).toBe("5");
    await update(` ${"1".repeat(32)} `);
    expect((await get(t, id)).cardNumber).toBe("1".repeat(32));
  });
});

// ─── one field at a time, as the card editor saves them ────────────────────

describe("edit: several fields in one edit", () => {
  /** Everything the card holds that two routes can be compared on. */
  const stored = async (t: T, id: CardId) => {
    const { _id, _creationTime, lastUpdated, sortOrder, teamNoneConfirmedAt, ...rest } = await get(t, id);
    // The No Team stamp is the time of the save: only whether it is there compares.
    return { ...rest, noTeamStamped: teamNoneConfirmedAt !== undefined };
  };
  const editor = (t: T) => admin(t);
  const save = (t: T, id: CardId, patch: Record<string, unknown>) =>
    editor(t).mutation(api.selectorOptions.updateCard, { id, ...patch } as never);
  const signed = (t: T, id: CardId, value: string) =>
    editor(t).mutation(api.selectorOptions.setCardFeature, { cardChecklistId: id, key: "autographed", value });
  const chip = async (t: T, id: CardId, token: string) =>
    save(t, id, { attributes: [...((await get(t, id)).attributes ?? []), token] });
  /** The walk's rebuild of the title and description. */
  const rebuild = (t: T, id: CardId) => save(t, id, { regenerateListing: true });

  /**
   * Two cards alike: one edited here (previewed first), one saved a field at a
   * time. Both must read the same, and the preview must equal the apply.
   */
  async function bothRoutes(
    seed: Seed,
    set: (w: World) => Record<string, unknown>,
    byHand: (t: T, w: World, id: CardId) => Promise<unknown>,
    seedOf?: (w: World) => Partial<Seed>,
  ) {
    const t = harness();
    const w = await world(t);
    const full = { number: "10", ...seed, ...(seedOf?.(w) ?? {}) };
    const here = await card(t, w, full);
    const there = await card(t, w, full);
    const edits = [{ cardIds: [here], set: set(w), overwrite: true }];
    const preview = await edit(t, w, { edits }, true);
    const applied = await edit(t, w, { edits });
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.counts).toMatchObject({ applied: 1, refused: 0 });
    await byHand(t, w, there);
    await rebuild(t, there);
    expect(await stored(t, here)).toEqual(await stored(t, there));
    return { t, w, card: await get(t, here) };
  }

  test("a new player and an autograph type: Signed By names the new player", async () => {
    const { card: after } = await bothRoutes(
      {},
      (w) => ({ player: { fromPlayerId: w.rose, toPlayerId: w.bench }, autograph: "On Card" }),
      async (t, w, id) => {
        await save(t, id, { playerIds: [w.bench], playerNamesOnCard: [{ playerId: w.bench, nameOnCard: "Pete Rose" }] });
        await signed(t, id, "On Card");
      },
      (w) => ({ players: [{ id: w.rose }] }),
    );
    expect(after.features?.signedBy).toBe("Johnny Bench");
    expect(after.attributes).toEqual(["AU"]);
  });

  test("teams and a flag: the team card keeps its TC chip", async () => {
    const { card: after } = await bothRoutes(
      { extra: { cardName: "New York Mets" } },
      (w) => ({ teamIds: [w.mets], rookie: true }),
      async (t, w, id) => {
        await save(t, id, { teamOnCardIds: [w.mets] });
        await chip(t, id, "RC");
      },
    );
    expect(after.attributes).toEqual(["TC", "RC"]);
    expect(after.listingTitle).toContain("RC");
  });

  test("teams and a flag: the stadium card keeps its STAD chip", async () => {
    const { card: after } = await bothRoutes(
      { extra: { cardName: "Shea Park" } },
      (w) => ({ teamIds: [w.mets], relic: true }),
      async (t, w, id) => {
        await save(t, id, { teamOnCardIds: [w.mets] });
        await chip(t, id, "RELIC");
      },
    );
    expect(after.attributes).toEqual(["STAD", "RELIC"]);
  });

  test("number, print run, No Team, short print and an autograph taken off", async () => {
    const { card: after } = await bothRoutes(
      { extra: { attributes: ["SP", "AU"], features: { autographed: "On Card" } } },
      () => ({ cardNumber: "88", printRun: 25, noTeam: true, shortPrint: "SSP", autograph: "none" }),
      async (t, _w, id) => {
        await save(t, id, { teamNone: true });
        await save(t, id, { cardNumber: "88" });
        await save(t, id, { printRun: 25 });
        await signed(t, id, "");
        await save(t, id, { attributes: ["SSP"] });
      },
      (w) => ({ players: [{ id: w.rose }], teams: [w.padres] }),
    );
    expect(after.attributes).toEqual(["SSP"]);
    expect(after.features?.autographed).toBeUndefined();
  });

  test("a cameo who becomes the card's player stops being one", async () => {
    const { w, card: after } = await bothRoutes(
      {},
      (w) => ({ player: { fromPlayerId: w.rose, toPlayerId: w.bench } }),
      async (t, w, id) => {
        await save(t, id, {
          playerIds: [w.bench],
          playerNamesOnCard: [{ playerId: w.bench, nameOnCard: "Pete Rose" }],
          regenerateListing: true,
        });
      },
      (w) => ({ players: [{ id: w.rose }], extra: { secondaryPlayerIds: [w.bench] } }),
    );
    expect(after.playerIds).toEqual([w.bench]);
    expect(after.secondaryPlayerIds).toBeUndefined();
  });
});

// ─── a typed title too long to keep ────────────────────────────────────────

describe("edit: a kept title over the cap", () => {
  const LONG = "Typed by hand ".repeat(7).trim();

  test("refuses the card in words that name the way out, and writes nothing", async () => {
    const t = harness();
    const w = await world(t);
    const a = await card(t, w, { players: [{ id: w.rose }], teams: [w.padres], typedTitle: LONG });
    const before = await get(t, a);
    const edits = [{ cardIds: [a], set: { rookie: true } }];
    const preview = await edit(t, w, { edits }, true);
    const applied = await edit(t, w, { edits });
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.cards[0]).toMatchObject({
      status: "refused",
      reason: typedTitleTooLongRefusal("replaceTypedTitle"),
    });
    expect(await get(t, a)).toEqual(before);

    const swap = { kind: "team", playerId: w.rose, fromTeamId: w.padres, toTeamId: w.mets };
    const swapped = await edit(t, w, { swap });
    expect(swapped.cards[0].reason).toBe(typedTitleTooLongRefusal("replaceTypedTitles"));
    expect(await get(t, a)).toEqual(before);

    const rebuilt = await one(t, w, a, { rookie: true }, { replaceTypedTitle: true });
    expect(rebuilt.counts.applied).toBe(1);
    expect((await get(t, a)).listingTitle).not.toBe(LONG);
  });
});

// ─── a swap's target and its budget (S3) ───────────────────────────────────

describe("edit: swap, gone target and time", () => {
  test("a gone team or player refuses the whole swap, previewed or applied", async () => {
    const t = harness();
    const w = await world(t);
    const a = await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] });
    const before = await get(t, a);
    await t.run(async (ctx) => {
      await ctx.db.delete(w.yankees);
      await ctx.db.delete(w.bench);
    });
    const swaps = [
      [{ kind: "team", playerId: w.rose, fromTeamId: w.padres, toTeamId: w.yankees }, SWAP_TEAM_GONE],
      [{ kind: "player", fromPlayerId: w.rose, toPlayerId: w.bench }, SWAP_PLAYER_GONE],
    ] as const;
    for (const [swap, message] of swaps) {
      for (const dryRun of [true, false]) {
        const out = await edit(t, w, { swap }, dryRun);
        expect(out).toMatchObject({ ok: false, message, complete: false, continueCursor: null, cards: [] });
        expect(out.counts).toEqual({ applied: 0, alreadySo: 0, refused: 0, typedTitleKept: 0 });
      }
    }
    expect(await get(t, a)).toEqual(before);
  });

  test.each([
    ["a player swap", "player", false],
    ["a player swap's preview", "player", true],
    ["a team swap", "team", false],
  ] as const)("out of time, %s stops after one page of cards and resumes at the next", async (_l, kind, dryRun) => {
    CARD_EDIT_LIMITS.budgetMs = 0;
    const t = harness();
    const w = await world(t);
    const ids: CardId[] = [];
    for (let i = 0; i < 25; i++) ids.push(await card(t, w, { players: [{ id: w.gooden }], teams: [w.padres] }));
    const swap =
      kind === "player"
        ? { kind, fromPlayerId: w.gooden, toPlayerId: w.rose }
        : { kind, playerId: w.gooden, fromTeamId: w.padres, toTeamId: w.mets };
    let cursor: string | undefined;
    const seen: CardId[] = [];
    let alreadySo = 0;
    let calls = 0;
    do {
      const out = await edit(t, w, { swap, ...(cursor ? { cursor } : {}) }, dryRun);
      expect(out.cards.length).toBeLessThanOrEqual(CARD_EDIT_LIMITS.writesPerPage);
      seen.push(...out.cards.map((c) => c.cardId));
      alreadySo += out.counts.alreadySo;
      cursor = out.continueCursor ?? undefined;
      calls++;
    } while (cursor && calls < 10);
    expect(cursor).toBeUndefined();
    expect(alreadySo).toBe(0);
    expect([...seen].sort()).toEqual([...ids].sort());
  });
});

// ─── another sport's player or team (N1) ───────────────────────────────────

describe("edit: another sport", () => {
  async function football(t: T) {
    return t.run(async (ctx) => {
      const sport = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const league = await ctx.db.insert("leagues", {
        level: "major",
        name: "National Football League",
        nameNormalized: "football league national",
        sportId: sport,
        lastUpdated: NOW,
      });
      return {
        sport,
        chargers: await addTeam(ctx, { sport, league }, "San Diego", "Chargers"),
        elway: await addPlayer(ctx, { sport }, "John Elway"),
      };
    });
  }

  test("is allowed and marked on the change, the same in a preview", async () => {
    const t = harness();
    const w = await world(t);
    const f = await football(t);
    const a = await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] });
    const edits = [
      { cardIds: [a], set: { teamIds: [f.chargers], player: { fromPlayerId: w.rose, toPlayerId: f.elway } }, overwrite: true },
    ];
    const preview = await edit(t, w, { edits }, true);
    const applied = await edit(t, w, { edits });
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.counts.applied).toBe(1);
    const changes = applied.cards[0].changes;
    expect(changes.find((c) => c.field === "players")).toMatchObject({ otherSport: true });
    expect(changes.find((c) => c.field === "teams")).toMatchObject({ otherSport: true });
    expect((await get(t, a)).teamOnCardIds).toEqual([f.chargers]);
  });

  test("a swap between two of one name shows the change and its mark", async () => {
    const t = harness();
    const w = await world(t);
    const f = await football(t);
    const { mlb, nfl, namesake } = await t.run(async (ctx) => {
      const league = (await ctx.db.query("leagues").collect()).find((l) => l.sportId === w.sport)!._id;
      const nflLeague = (await ctx.db.query("leagues").collect()).find((l) => l.sportId === f.sport)!._id;
      return {
        mlb: await addTeam(ctx, { sport: w.sport, league }, "New York", "Giants"),
        nfl: await addTeam(ctx, { sport: f.sport, league: nflLeague }, "New York", "Giants"),
        namesake: await addPlayer(ctx, { sport: f.sport }, "Pete Rose"),
      };
    });
    const a = await card(t, w, { players: [{ id: w.rose }], teams: [mlb] });

    const teams = await edit(t, w, { swap: { kind: "team", playerId: w.rose, fromTeamId: mlb, toTeamId: nfl } });
    expect(teams.counts.applied).toBe(1);
    expect(teams.cards[0].changes).toContainEqual({
      field: "teams",
      before: "New York Giants",
      after: "New York Giants",
      otherSport: true,
    });

    const players = await edit(t, w, { swap: { kind: "player", fromPlayerId: w.rose, toPlayerId: namesake } });
    expect(players.cards[0].changes).toContainEqual({
      field: "players",
      before: "Pete Rose",
      after: "Pete Rose",
      otherSport: true,
    });
  });

  test("the set's own sport, and a player who also plays it, carry no mark", async () => {
    const t = harness();
    const w = await world(t);
    const f = await football(t);
    await t.run((ctx) => syncPlayerSports(ctx, f.elway, [w.sport]));
    const a = await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] });
    const out = await one(t, w, a, { teamIds: [w.mets], player: { fromPlayerId: w.rose, toPlayerId: f.elway } }, { overwrite: true });
    expect(out.counts.applied).toBe(1);
    for (const change of out.cards[0].changes) expect(change).not.toHaveProperty("otherSport");
    // Nothing marked: the counts are the four they always were.
    expect(out.counts).not.toHaveProperty("otherSport");
  });

  // NEO-1115: a marked card is a possible error, so the listing's limit never hides it.
  async function mixed(t: T, plain: number, other: number) {
    const w = await world(t);
    const f = await football(t);
    const ids = async (n: number) => {
      const out: CardId[] = [];
      for (let i = 0; i < n; i++) out.push(await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] }));
      return out;
    };
    const unmarked = await ids(plain);
    const marked = await ids(other);
    const edits = [
      { cardIds: unmarked, set: { rookie: true } },
      { cardIds: marked, set: { teamIds: [f.chargers] }, overwrite: true },
    ];
    return { w, edits, unmarked, marked };
  }

  test("a marked card past the listed ones is counted and listed, ahead of the rest", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 2;
    CARD_EDIT_LIMITS.appliedListed = 3;
    const t = harness();
    const { w, edits, unmarked, marked } = await mixed(t, 5, 2);
    const preview = await edit(t, w, { edits }, true);
    const applied = await edit(t, w, { edits });
    expect(preview).toEqual({ ...applied, dryRun: true });
    expect(applied.counts).toMatchObject({ applied: 7, otherSport: 2 });
    expect(applied.cards.map((c) => c.cardId)).toEqual([...marked, ...unmarked.slice(0, 3)]);
    expect(applied.cardsMore).toBe(2);
  });

  test("marked cards are listed up to their own limit, and counted past it", async () => {
    CARD_EDIT_LIMITS.writesPerPage = 2;
    CARD_EDIT_LIMITS.otherSportListed = 2;
    const t = harness();
    const { w, edits, unmarked, marked } = await mixed(t, 1, 4);
    const out = await edit(t, w, { edits });
    expect(out.counts).toMatchObject({ applied: 5, otherSport: 4 });
    expect(out.cards.map((c) => c.cardId)).toEqual([...marked.slice(0, 2), ...unmarked]);
    expect(out.cardsMore).toBe(2);
  });

  test("a call refused part way still counts the marked cards and lists them first", async () => {
    CARD_EDIT_LIMITS.swapLinks = 3;
    const t = harness();
    const w = await world(t);
    const f = await football(t);
    const ids: CardId[] = [];
    for (let i = 0; i < 4; i++) ids.push(await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] }));
    writer.throws = new ConvexError("That card is locked. Try again.");
    writer.only = ids[0];
    pager.error = new ConvexError("That team is gone. Refresh and pick again.");
    pager.throwsAfter = 1;
    const out = await edit(t, w, { swap: { kind: "team", playerId: w.rose, fromTeamId: w.padres, toTeamId: f.chargers } });
    expect(out).toMatchObject({ ok: false, message: "That team is gone. Refresh and pick again.", complete: false });
    expect(out.counts).toMatchObject({ applied: 2, refused: 1, otherSport: 2 });
    expect(out.cards.map((c) => c.cardId)).toEqual([ids[1], ids[2], ids[0]]);
  });
});

// ─── only our own sentences (N2) ───────────────────────────────────────────

describe("edit: what a thrown refusal says", () => {
  test.each([
    ["a sentence of ours", new ConvexError("That card is locked. Try again."), "That card is locked. Try again."],
    ["a coded refusal's words", new ConvexError({ code: "X_REFUSED", reason: "Pick that player." }), "Pick that player."],
    ["a URL", new ConvexError("Request to https://secret.example.com/v1 failed."), EDIT_FAILED],
    ["a machine code", new ConvexError("NAME_TAKEN:k57abc123def"), EDIT_FAILED],
    ["a plain error", new Error("boom at the back"), EDIT_FAILED],
  ])("%s", async (_label, thrown, reason) => {
    const t = harness();
    const w = await world(t);
    const a = await card(t, w, { players: [{ id: w.rose }], teams: [w.padres] });
    writer.throws = thrown;
    const out = await one(t, w, a, { rookie: true });
    expect(out.cards).toMatchObject([{ status: "refused", reason }]);
  });
});
