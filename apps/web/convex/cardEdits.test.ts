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
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, addTeam } from "../lib/testing/tidy-world";
import { syncCardPlayerLinks } from "./cardPlayerLinks";
import { generateListingDescription } from "./features/generateListing";
import { listingInputsForStoredCard, titleForStoredCard } from "./storedCardTitle";
import {
  CARD_EDIT_LIMITS,
  CARD_GONE,
  CARD_NOT_IN_SET,
  CHECKLIST_CHANGED,
  ROW_NOT_IN_SET,
  SEARCH_TEXT_TOO_LONG,
} from "./cardEdits";
import {
  CARD_TWICE_REFUSAL,
  NOTHING_TO_SET_REFUSAL,
  ONE_OF_EDITS_OR_SWAP,
  TEAMS_AND_NO_TEAM_REFUSAL,
} from "./lib/cardEdits/rules";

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
