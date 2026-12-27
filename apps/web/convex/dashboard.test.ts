/**
 * NEO-464 — the dashboard's own reads and its visit stamp
 * (`convex/dashboard.ts`): the pure rules first, then each function on the
 * small collection catalog (`lib/testing/collection-fixture.ts`), then the
 * slice-4 reads (could fit, intake, sales):
 *
 *   Topps Chrome  Base #1 Gooden, #2 Strawberry, #1 Gooden "Sliding" (variation)
 *                 Parallels › Gold Refractor #1 Gooden /50
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { createCardCountLedger } from "./cardCounts";
import {
  COULD_FIT_CARDS,
  DAY_START_MAX_AGE_MS,
  FILED_ONLY_ERA_END,
  FRESH_PULL_LINES,
  STAMP_SLACK_MS,
  SYNC_ALERTS_SHOWN,
  SYNC_CARDS_NAMED,
  INTAKE_PREVIEW_CARDS,
  INTAKE_RECENT_MS,
  CARD_STAMP_SLACK_MS,
  NEW_SETS_HOPS,
  INTAKE_RUNS,
  NEW_SETS_SHOWN,
  NEW_SETS_VARIANTS,
  SALE_LINES,
  SET_LOAD_MS,
  SALES_SHOWN,
  SALES_TOTALS_SCAN,
  STAMP_MIN_MS,
  VISIT_GAP_MS,
  arrivalOf,
  baseCompletion,
  checklistLoads,
  intakeRunSorted,
  intakeRunTally,
  legacyStampOf,
  mergeStamped,
  newSetsSettled,
  nextVisit,
  ruleNamesChecklist,
  saleLinesOf,
  smartChecklistCount,
  syncOutcome,
  validDayStart,
} from "./dashboard";
import { awaitingShipment } from "./listingSales";
import { MAX_PICK_FROM } from "./lib/pickLines";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const DAY = 86_400_000;

// ───────────────────────────────────────────────────────────────────────────
// Pure rules
// ───────────────────────────────────────────────────────────────────────────

describe("arrivalOf", () => {
  test("the acquired day, at noon UTC, keeps the day itself", () => {
    expect(arrivalOf({ acquiredOn: "2026-11-05", _creationTime: 1 })).toEqual({
      ms: Date.UTC(2026, 10, 5, 12),
      day: "2026-11-05",
    });
  });

  test("no acquired day (or a malformed one): when the line was first written", () => {
    expect(arrivalOf({ _creationTime: 1234 })).toEqual({ ms: 1234, day: null });
    expect(arrivalOf({ acquiredOn: "last week", _creationTime: 99 })).toEqual({ ms: 99, day: null });
  });
});

describe("baseCompletion", () => {
  const at = (cardId: string, day: string) => ({ cardId, acquiredOn: day, _creationTime: 0 });

  test("finished when the last card was FIRST held; a later second copy finishes nothing", () => {
    const done = baseCompletion(
      ["a", "b", "c"],
      [at("a", "2026-11-01"), at("c", "2026-11-03"), at("b", "2026-11-02"), at("a", "2026-11-08")],
    );
    expect(done).toEqual({
      whenMs: Date.UTC(2026, 10, 3, 12),
      whenDay: "2026-11-03",
      lastCardId: "c",
      byArrival: ["c", "b", "a"],
    });
  });

  test("a card with no copy: not finished", () => {
    expect(baseCompletion(["a", "b"], [at("a", "2026-11-01")])).toBeNull();
  });

  test("a parallel or variation copy (a card outside the checklist) counts for nothing", () => {
    expect(baseCompletion(["a", "b"], [at("a", "2026-11-01"), at("b-gold", "2026-11-02")])).toBeNull();
  });

  test("an empty checklist is never finished", () => {
    expect(baseCompletion([], [at("a", "2026-11-01")])).toBeNull();
  });

  test("a tie on the finishing moment goes to the card later in the checklist", () => {
    expect(baseCompletion(["a", "b"], [at("a", "2026-11-02"), at("b", "2026-11-02")])?.lastCardId).toBe("b");
  });
});

describe("nextVisit", () => {
  const T = 1_800_000_000_000;

  test("the first open ever: nothing to compare, stamped", () => {
    expect(nextVisit(undefined, T)).toEqual({ visit: { seenAt: T }, since: null, write: true });
  });

  test("a later open starts a new visit whose news starts at the last open", () => {
    const later = T + VISIT_GAP_MS + 1;
    expect(nextVisit({ seenAt: T, sinceAt: T - DAY }, later)).toEqual({
      visit: { seenAt: later, sinceAt: T },
      since: T,
      write: true,
    });
  });

  test("Back within the visit keeps its news and slides the visit along", () => {
    const back = T + 5 * 60_000;
    expect(nextVisit({ seenAt: T, sinceAt: T - DAY }, back)).toEqual({
      visit: { seenAt: back, sinceAt: T - DAY },
      since: T - DAY,
      write: true,
    });
  });

  test("a reopen within STAMP_MIN_MS (a double mount) writes nothing", () => {
    expect(nextVisit({ seenAt: T, sinceAt: T - DAY }, T + STAMP_MIN_MS - 1)).toEqual({
      visit: { seenAt: T, sinceAt: T - DAY },
      since: T - DAY,
      write: false,
    });
    // A clock that ran backwards is the same visit, unwritten.
    expect(nextVisit({ seenAt: T }, T - 10_000).write).toBe(false);
  });
});

describe("checklistLoads (New on NeonBinder's grouping)", () => {
  const T = 1_800_000_000_000;
  const hop = (setId: string, name: string, at: number, isBase = false) => ({ variantId: `${setId}/${name}`, setId, name, at, isBase });
  const read = (hops: ReturnType<typeof hop>[]) => checklistLoads(hops).map((e) => [e.kind, e.opens.name, e.at]);

  test("a set loaded with its Base, inserts and parallels is one entry, the set, opening on its Base", () => {
    expect(read([hop("s", "Gold", T), hop("s", "Base", T - 10, true), hop("s", "Future Stars", T - 20)])).toEqual([
      ["set", "Base", T],
    ]);
  });

  test("a lone variant is its own entry; several without the Base are one entry each, newest first", () => {
    expect(read([hop("s", "Gold", T)])).toEqual([["variant", "Gold", T]]);
    expect(read([hop("s", "Gold", T), hop("t", "Base", T - 5, true), hop("s", "Red", T - 10)])).toEqual([
      ["variant", "Gold", T],
      ["set", "Base", T - 5],
      ["variant", "Red", T - 10],
    ]);
  });

  test("a variant uploaded long after its set's load is news of its own; the set's old load stays a set entry", () => {
    const later = T + SET_LOAD_MS + 1;
    expect(read([hop("s", "Gold", later), hop("s", "Base", T, true), hop("s", "Red", T - 1)])).toEqual([
      ["variant", "Gold", later],
      ["set", "Base", T],
    ]);
  });

  test("a checklist opens once: an older load of the same Base is dropped, and a repeat inside a load counts once", () => {
    const later = T + SET_LOAD_MS + 1;
    expect(read([hop("s", "Base", later, true), hop("s", "Gold", T), hop("s", "Base", T - 1, true)])).toEqual([["set", "Base", later]]);
    expect(read([hop("s", "Gold", T), hop("s", "Gold", T - 5)])).toEqual([["variant", "Gold", T]]);
  });

  test("settled only once the walk is below every shown entry's load window", () => {
    const entries = checklistLoads([hop("s", "Gold", T), hop("t", "Base", T - 5, true)]);
    expect(newSetsSettled(entries, T - 100, 3)).toBe(false); // too few
    expect(newSetsSettled(entries, T - 100, 2)).toBe(false); // a Base could still fold Gold into its set
    expect(newSetsSettled(entries, T - SET_LOAD_MS, 2)).toBe(false); // t's load is still open
    expect(newSetsSettled(entries, T - 5 - SET_LOAD_MS, 2)).toBe(true);
  });
});

describe("ruleNamesChecklist", () => {
  const set = { test: { kind: "set" as const, setIds: ["s"] } };
  const player = { test: { kind: "player" as const, playerIds: ["p"] } };

  test("all-of with a set term names a checklist; a player or team rule does not", () => {
    expect(ruleNamesChecklist({ match: "all", terms: [set, player] })).toBe(true);
    expect(ruleNamesChecklist({ match: "all", terms: [player] })).toBe(false);
    expect(ruleNamesChecklist({ match: "all", terms: [{ ...set, negate: true }] })).toBe(false);
  });

  test("any-of names a checklist only when every term is a set", () => {
    expect(ruleNamesChecklist({ match: "any", terms: [set, set] })).toBe(true);
    expect(ruleNamesChecklist({ match: "any", terms: [set, player] })).toBe(false);
    expect(ruleNamesChecklist({ match: "any", terms: [] })).toBe(false);
  });
});

describe("smartChecklistCount", () => {
  test("counts the fits as the empty slots draw them: a parallel only once the binder holds a card of it", () => {
    const fits = [
      { cardId: "b1", variantId: "base" },
      { cardId: "b2", variantId: "base" },
      { cardId: "g1", variantId: "gold" },
      { cardId: "g2", variantId: "gold" },
      { cardId: "r1", variantId: "red" },
    ];
    const parallels = new Set(["gold", "red"]);
    const none = { have: 0, total: 0 };
    expect(smartChecklistCount(fits, new Set(["b1"]), parallels)).toEqual({ have: 1, total: 2, secondary: none });
    expect(smartChecklistCount(fits, new Set(["b1", "g2"]), parallels)).toEqual({ have: 2, total: 4, secondary: none });
  });

  test("NEO-925: with show every parallel on, every parallel counts whether or not one is filed", () => {
    const fits = [
      { cardId: "b1", variantId: "base" },
      { cardId: "g1", variantId: "gold" },
      { cardId: "r1", variantId: "red" },
    ];
    const parallels = new Set(["gold", "red"]);
    const none = { have: 0, total: 0 };
    expect(smartChecklistCount(fits, new Set(["b1"]), parallels, true)).toEqual({ have: 1, total: 3, secondary: none });
    expect(smartChecklistCount(fits, new Set(["b1"]), parallels, false)).toEqual({ have: 1, total: 1, secondary: none });
  });

  test("NEO-528: cameo fits count on their own side, and a filed cameo opens its parallel for both sides", () => {
    const fits = [
      { cardId: "b1", variantId: "base" },
      { cardId: "b2", variantId: "base", secondary: true },
      { cardId: "b3", variantId: "base", secondary: true },
      { cardId: "g1", variantId: "gold" },
      { cardId: "g2", variantId: "gold", secondary: true },
    ];
    const parallels = new Set(["gold"]);
    // Gold held by nobody: its fits count on neither side.
    expect(smartChecklistCount(fits, new Set(["b2"]), parallels)).toEqual({
      have: 0,
      total: 1,
      secondary: { have: 1, total: 2 },
    });
    // A CAMEO filed in Gold opens Gold's gaps on the primary side too: the
    // holds are decided over every fit before the split.
    expect(smartChecklistCount(fits, new Set(["g2"]), parallels)).toEqual({
      have: 0,
      total: 2,
      secondary: { have: 1, total: 3 },
    });
  });
});

describe("intakeRunTally", () => {
  const row = (id: string, frontIndex: number, extra: { cardId?: string; savedAt?: number; setAside?: boolean } = {}) => ({
    _id: id,
    frontIndex,
    ...extra,
  });

  test("saved or set aside is out; open with a card waits on a yes; open with none is unidentified", () => {
    const tally = intakeRunTally([
      row("m3", 3, { cardId: "c3" }),
      row("m1", 1, { cardId: "c1", savedAt: 5 }),
      row("m2", 2, { setAside: true }),
      row("m4", 4),
      row("m0", 0, { cardId: "c0" }),
    ]);
    expect(tally).toEqual({
      scans: 5,
      done: 2,
      needsYou: 2,
      unidentified: 1,
      guesses: [
        { id: "m0", cardId: "c0" },
        { id: "m3", cardId: "c3" },
      ],
    });
  });

  test("the preview is capped; the counts are not", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`g${i}`, i, { cardId: `c${i}` }));
    const tally = intakeRunTally(rows);
    expect(tally.needsYou).toBe(10);
    expect(tally.guesses.map((g) => g.id)).toEqual(["g0", "g1", "g2"]);
  });

  test("an empty run counts nothing", () => {
    expect(intakeRunTally([])).toEqual({ scans: 0, done: 0, needsYou: 0, unidentified: 0, guesses: [] });
  });
});

describe("intakeRunSorted", () => {
  test("every scan saved or set aside is sorted; one open scan is not; an empty run never is", () => {
    expect(intakeRunSorted({ scans: 4, done: 4 })).toBe(true);
    expect(intakeRunSorted({ scans: 4, done: 3 })).toBe(false);
    expect(intakeRunSorted({ scans: 0, done: 0 })).toBe(false);
  });
});

describe("awaitingShipment", () => {
  test("a sold order the platform has not reported shipped", () => {
    expect(awaitingShipment("bsc", "READY_TO_SHIP", [])).toBe(true);
    expect(awaitingShipment("bsc", "PARTIALLY_REFUNDED_READY_TO_SHIP", [])).toBe(true);
    expect(awaitingShipment("ebay", "PAID", [])).toBe(true);
    expect(awaitingShipment("ebay", "NOT_STARTED", [])).toBe(true);
    expect(awaitingShipment("ebay", "IN_PROGRESS", [])).toBe(true);
  });

  test("shipped, cancelled, or a status NB does not know: nothing to ship", () => {
    expect(awaitingShipment("bsc", "SHIPPED", [])).toBe(false);
    expect(awaitingShipment("bsc", "PARTIALLY_REFUNDED_SHIPPED", [])).toBe(false);
    expect(awaitingShipment("bsc", "CANCELLED", [])).toBe(false);
    expect(awaitingShipment("bsc", "SOMETHING_NEW", [])).toBe(false);
    expect(awaitingShipment("ebay", "FULFILLED", [])).toBe(false);
    expect(awaitingShipment("ebay", "PARTIALLY_REFUNDED_FULFILLED", [])).toBe(false);
    expect(awaitingShipment("ebay", "CANCELED", [])).toBe(false);
    expect(awaitingShipment("ebay", "FULLY_REFUNDED", [])).toBe(false);
    expect(awaitingShipment("ebay", "PENDING", [])).toBe(false);
    expect(awaitingShipment("ebay", "FAILED", [])).toBe(false);
    expect(awaitingShipment("ebay", "SOMETHING_NEW", [])).toBe(false);
  });
});

describe("awaitingShipment, MySlabs (NEO-749)", () => {
  test("a paid slab is to ship until every line is pulled on the Pick List", () => {
    expect(awaitingShipment("myslabs", "PAID", [{ pulledAt: undefined }])).toBe(true);
    expect(awaitingShipment("myslabs", "PAID", [{ pulledAt: 5 }, { pulledAt: undefined }])).toBe(true);
    expect(awaitingShipment("myslabs", "PAID", [{ pulledAt: 5 }])).toBe(false);
  });
});

describe("saleLinesOf", () => {
  const card = "card_1" as Id<"cardChecklist">;

  test("a line NB could not tie to a card carries no card and no problem; a tied line keeps its card", () => {
    const out = saleLinesOf([
      { cardId: card, quantity: 1 },
      { quantity: 2 },
      { cardId: card, quantity: 3, problem: "oversold", shortBy: 1 },
    ]);
    expect(out.lines).toEqual([
      { cardId: card, quantity: 1 },
      { quantity: 2 },
      { cardId: card, quantity: 3, problem: "oversold", shortBy: 1 },
    ]);
    expect(out.cardCount).toBe(6);
    expect(out.oversoldPastCut).toBe(false);
  });

  test("a linkMismatch or unmatched line has neither a problem nor a card id", () => {
    const out = saleLinesOf([
      { cardId: card, quantity: 1, problem: "linkMismatch" },
      { cardId: card, quantity: 1, problem: "unmatched" },
    ]);
    expect(out.lines).toEqual([{ quantity: 1 }, { quantity: 1 }]);
  });

  test("a line's listed words pass through, on a line with a card and one without", () => {
    const listed = { title: "2023 Topps Chrome #121 Gunnar Henderson RC" };
    const tiedListed = { year: "1990", setName: "Score", cardNo: "12" };
    const out = saleLinesOf([
      { quantity: 1, listed },
      { cardId: card, quantity: 1, listed: tiedListed },
      { quantity: 1, problem: "linkMismatch", listed },
    ]);
    expect(out.lines).toEqual([
      { quantity: 1, listed },
      { cardId: card, quantity: 1, listed: tiedListed },
      { quantity: 1, listed },
    ]);
  });

  test("past SALE_LINES the lines are cut and still counted; only an oversold line there is reported", () => {
    const items = Array.from({ length: SALE_LINES + 3 }, () => ({ cardId: card, quantity: 1 }));
    expect(saleLinesOf(items)).toMatchObject({ cardCount: SALE_LINES + 3, oversoldPastCut: false });
    expect(saleLinesOf(items).lines).toHaveLength(SALE_LINES);
    expect(saleLinesOf([...items, { quantity: 1 }]).oversoldPastCut).toBe(false);
    expect(saleLinesOf([...items, { cardId: card, quantity: 1, problem: "unmatched" }]).oversoldPastCut).toBe(false);
    expect(saleLinesOf([...items, { cardId: card, quantity: 1, problem: "linkMismatch" }]).oversoldPastCut).toBe(false);
    expect(saleLinesOf([...items, { cardId: card, quantity: 1, problem: "oversold", shortBy: 1 }]).oversoldPastCut).toBe(true);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The functions, on the fixture catalog
// ───────────────────────────────────────────────────────────────────────────

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  await priceEveryVariant(t, THEM.subject);
  const homes = await t.run(async (ctx) => {
    const home = (ownerId: string, kind: "binder" | "box", name: string, system?: "main" | "unsorted") =>
      ctx.db.insert("collectionContainers", {
        ownerId,
        kind,
        ...(system ? { system } : {}),
        name,
        lastUpdated: 0,
      });
    return {
      main: await home(ME.subject, "binder", "Main", "main"),
      box: await home(ME.subject, "box", "Unsorted", "unsorted"),
      theirMain: await home(THEM.subject, "binder", "Main", "main"),
    };
  });
  return { t, fx, homes, me: t.withIdentity(ME), them: t.withIdentity(THEM) };
}
type S = Awaited<ReturnType<typeof setup>>;

/** A line of `cardId` in `homeId`, as the copy writes store it (variant and set denormalised). */
function line(
  s: S,
  cardId: Id<"cardChecklist">,
  variantId: Id<"selectorOptions">,
  opts: { homeId?: Id<"collectionContainers">; ownerId?: string; acquiredOn?: string; lastUpdated: number; filedAt?: number },
) {
  return s.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: opts.ownerId ?? ME.subject,
      cardId,
      variantId,
      setId: s.fx.setId,
      homeId: opts.homeId ?? s.homes.main,
      quantity: 1,
      ...(opts.acquiredOn ? { acquiredOn: opts.acquiredOn } : {}),
      lastUpdated: opts.lastUpdated,
      ...(opts.filedAt !== undefined ? { filedAt: opts.filedAt } : {}),
    }),
  );
}

const NOW = Date.UTC(2026, 10, 9, 15);
const WINDOW = NOW - 11 * DAY;

describe("justCompleted", () => {
  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).rejects.toThrow(/Not authenticated/);
  });

  test("a base checklist held whole, its last card in the window: the set, its count and its finishing card", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { acquiredOn: "2026-10-01", lastUpdated: NOW - 2 * DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - 2 * DAY });
    const done = await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW });
    expect(done).toEqual([
      {
        setId: s.fx.setId,
        setLabel: "2024 Topps Chrome",
        checklistName: null,
        total: 2,
        whenMs: Date.UTC(2026, 10, 7, 12),
        whenDay: "2026-11-07",
        lastCardId: s.fx.strawberry2,
        cardIds: [s.fx.strawberry2, s.fx.gooden1],
      },
    ]);
  });

  test("names the set with its brand, as its cards' listing titles do (NEO-464)", async () => {
    const s = await setup();
    // A set filed under Topps whose own name does not lead with it.
    await s.t.run((ctx) => ctx.db.patch(s.fx.setId, { value: "Chrome" }));
    await line(s, s.fx.gooden1, s.fx.baseId, { acquiredOn: "2026-10-01", lastUpdated: NOW - 2 * DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - 2 * DAY });
    const done = await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW });
    expect(done.map((d) => d.setLabel)).toEqual(["2024 Topps Chrome"]);
  });

  test("finished before the window: left out, even though a line was touched in it", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { acquiredOn: "2026-09-01", lastUpdated: NOW - DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-09-02", lastUpdated: NOW - DAY });
    expect(await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
  });

  test("a set not complete is left out", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    expect(await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
  });

  test("a parallel never stands in for its base card", async () => {
    const s = await setup();
    await line(s, s.fx.gold1, s.fx.goldId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    expect(await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
  });

  test("an image variation never stands in for the regular card", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1Sliding, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    expect(await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
  });

  test("a box's copy is for sale, not in the collection: it does not complete the set", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.box, acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    expect(await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
  });

  test("another collector's copies are theirs, and an empty collection finishes nothing", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.theirMain, ownerId: THEM.subject, acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { acquiredOn: "2026-11-07", lastUpdated: NOW - DAY });
    expect(await s.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
    const fresh = await setup();
    expect(await fresh.me.query(api.dashboard.justCompleted, { sinceMs: WINDOW })).toEqual([]);
  });
});

describe("setBoard", () => {
  test("the set's regular base cards in order, lit where held in the collection; a parallel lights nothing", async () => {
    const s = await setup();
    await line(s, s.fx.strawberry2, s.fx.baseId, { lastUpdated: NOW });
    await line(s, s.fx.gold1, s.fx.goldId, { lastUpdated: NOW });
    expect(await s.me.query(api.dashboard.setBoard, { setId: s.fx.setId })).toEqual({
      cards: [
        { cardId: s.fx.gooden1, cardNumber: "1", owned: false },
        { cardId: s.fx.strawberry2, cardNumber: "2", owned: true },
      ],
      truncated: false,
    });
  });

  test("another collector's copy lights nothing on mine, and mine nothing on theirs", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.theirMain, ownerId: THEM.subject, lastUpdated: NOW });
    await line(s, s.fx.strawberry2, s.fx.baseId, { lastUpdated: NOW });
    const lit = async (who: S["me"]) =>
      (await who.query(api.dashboard.setBoard, { setId: s.fx.setId }))!.cards.filter((c) => c.owned).map((c) => c.cardId);
    expect(await lit(s.me)).toEqual([s.fx.strawberry2]);
    expect(await lit(s.them)).toEqual([s.fx.gooden1]);
  });

  test("null for an id that is not a set", async () => {
    const s = await setup();
    expect(await s.me.query(api.dashboard.setBoard, { setId: s.fx.baseId })).toBeNull();
    expect(await s.me.query(api.dashboard.setBoard, { setId: "not-an-id" })).toBeNull();
  });
});

describe("smartChecklist", () => {
  async function smartBinder(s: S, rule: unknown, opts: { state?: boolean } = {}) {
    return s.t.run(async (ctx) => {
      const binderId = await ctx.db.insert("collectionContainers", {
        ownerId: ME.subject,
        kind: "binder",
        name: "Chrome, every card",
        rule: rule as never,
        lastUpdated: 0,
      });
      const fits: Array<[Id<"cardChecklist">, Id<"selectorOptions">]> = [
        [s.fx.gooden1, s.fx.baseId],
        [s.fx.strawberry2, s.fx.baseId],
        [s.fx.gold1, s.fx.goldId],
      ];
      for (const [i, [cardId, variantId]] of fits.entries()) {
        await ctx.db.insert("collectionBinderFits", { ownerId: ME.subject, binderId, cardId, variantId, order: i, generation: 1 });
      }
      if (opts.state !== false) {
        await ctx.db.insert("collectionBinderFitsState", {
          ownerId: ME.subject,
          binderId,
          computedAt: 0,
          supported: true,
          complete: true,
          count: fits.length,
          generation: 1,
        });
      }
      return binderId;
    });
  }
  const setRule = (setId: string) => ({ version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [setId] } }] });

  test("counts the filed fits against the checklist, the Gold parallel left out until one is filed", async () => {
    const s = await setup();
    const binderId = await smartBinder(s, setRule(s.fx.setId));
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: binderId, lastUpdated: NOW });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: binderId })).toEqual({ have: 1, total: 2 });
    await line(s, s.fx.gold1, s.fx.goldId, { homeId: binderId, lastUpdated: NOW });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: binderId })).toEqual({ have: 2, total: 3 });
  });

  test("NEO-925: show every parallel counts the Gold parallel before any of it is filed", async () => {
    const s = await setup();
    const binderId = await smartBinder(s, setRule(s.fx.setId));
    await s.t.run((ctx) => ctx.db.patch(binderId, { settings: { allParallels: true } }));
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: binderId, lastUpdated: NOW });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: binderId })).toEqual({ have: 1, total: 3 });
  });

  test("NEO-528: a binder with its cameo option on counts cameo fits apart; off, the shape is unchanged", async () => {
    const s = await setup();
    const rule = (secondaryPlayers: boolean) => ({
      version: 1,
      match: "all",
      terms: [
        { test: { kind: "set", setIds: [s.fx.setId] } },
        { test: { kind: "player", playerIds: [s.fx.goodenId] } },
      ],
      ...(secondaryPlayers ? { secondaryPlayers: true } : {}),
    });
    const on = await smartBinder(s, rule(true));
    const off = await smartBinder(s, rule(false));
    // Strawberry's #2 fits both binders only as a cameo (Gooden pictured).
    await s.t.run(async (ctx) => {
      for (const binderId of [on, off]) {
        const row = await ctx.db
          .query("collectionBinderFits")
          .withIndex("by_binder_card", (q) => q.eq("binderId", binderId).eq("cardId", s.fx.strawberry2))
          .unique();
        await ctx.db.patch(row!._id, { secondary: true });
      }
    });
    await line(s, s.fx.strawberry2, s.fx.baseId, { homeId: on, lastUpdated: NOW });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: on })).toEqual({
      have: 0,
      total: 1,
      secondary: { have: 1, total: 1 },
    });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: off })).toEqual({ have: 0, total: 1 });
  });

  test("no honest number: a player rule, fits not computed yet, or another collector asking", async () => {
    const s = await setup();
    const player = await smartBinder(s, { version: 1, match: "all", terms: [{ test: { kind: "player", playerIds: [s.fx.goodenId] } }] });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: player })).toBeNull();
    const pending = await smartBinder(s, setRule(s.fx.setId), { state: false });
    expect(await s.me.query(api.dashboard.smartChecklist, { containerId: pending })).toBeNull();
    const mine = await smartBinder(s, setRule(s.fx.setId));
    expect(await s.them.query(api.dashboard.smartChecklist, { containerId: mine })).toBeNull();
  });
});

describe("newSince", () => {
  /** Let the wall clock pass a millisecond, so a later write's stamp is strictly later. */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 3));

  test("the collection lines filed after the stamp, newest first; never a box's, never another collector's", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { lastUpdated: NOW - 3 * DAY, filedAt: NOW - 3 * DAY });
    await line(s, s.fx.strawberry2, s.fx.baseId, { lastUpdated: NOW - DAY, filedAt: NOW - DAY });
    await line(s, s.fx.gold1, s.fx.goldId, { lastUpdated: NOW, filedAt: NOW });
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.box, lastUpdated: NOW, filedAt: NOW });
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.theirMain, ownerId: THEM.subject, lastUpdated: NOW, filedAt: NOW });
    const result = await s.me.query(api.dashboard.newSince, { sinceMs: NOW - 2 * DAY });
    expect(result).toEqual({
      lines: [
        { homeId: s.homes.main, cardId: s.fx.gold1, filedAt: NOW },
        { homeId: s.homes.main, cardId: s.fx.strawberry2, filedAt: NOW - DAY },
      ],
      truncated: false,
    });
  });

  test("a line written after the stamp but not filed since (an edit, a sale) is not news", async () => {
    const s = await setup();
    await line(s, s.fx.gooden1, s.fx.baseId, { lastUpdated: NOW });
    await line(s, s.fx.strawberry2, s.fx.baseId, { lastUpdated: NOW, filedAt: NOW - 3 * DAY });
    expect(await s.me.query(api.dashboard.newSince, { sinceMs: NOW - 2 * DAY })).toEqual({ lines: [], truncated: false });
  });

  test("through the real writes: any add into a binder is filed, Main included; an edit, a trade flag or a pocket shuffle is not", async () => {
    const s = await setup();
    const mets = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Mets", lastUpdated: 0 }),
    );
    const since = Date.now() - 1;
    const news = async (sinceMs = since) =>
      (await s.me.query(api.dashboard.newSince, { sinceMs })).lines.map((l) => `${l.homeId}|${l.cardId}`).sort();
    const filedAtOf = async (id: Id<"collectionCopies">) => (await s.t.run((ctx) => ctx.db.get(id)))?.filedAt;

    // Adds (Jason, 2026-11-10: "adding cards to a binder in any way is filed"):
    // one into Main, one straight into a binder. Both are news, each in its own home.
    const gooden = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    const straw = await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2, homeId: mets });
    expect(await news()).toEqual([`${mets}|${s.fx.strawberry2}`, `${s.homes.main}|${s.fx.gooden1}`].sort());
    const stamped = await filedAtOf(straw.copyId);
    expect(stamped).toBeGreaterThan(since);

    // An edit, a pocket shuffle inside the same binder and a trade flag keep the stamp as it was.
    await tick();
    await s.me.mutation(api.collection.updateCopy, { copyId: straw.copyId, details: { quantity: 1, notes: "corner ding" } });
    await s.me.mutation(api.collection.placeCopy, { copyId: straw.copyId, slot: 5 });
    await s.me.mutation(api.collection.setTrade, { copyId: straw.copyId, on: true });
    expect(await filedAtOf(straw.copyId)).toBe(stamped);
    expect(await news(stamped!)).toEqual([]);

    // A second add that folds into the line files it again.
    await tick();
    const again = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    expect(again).toMatchObject({ copyId: gooden.copyId, merged: true });
    expect(await news(stamped!)).toEqual([`${s.homes.main}|${s.fx.gooden1}`]);

    // Filing Gooden out of Main into the Mets binder is news in the binder it went to.
    await tick();
    const afterFold = (await filedAtOf(gooden.copyId))!;
    await s.me.mutation(api.collection.moveCopy, { copyId: gooden.copyId, toHomeId: mets });
    expect(await news(afterFold)).toEqual([`${mets}|${s.fx.gooden1}`]);
  });

  test("a part split off inside the same binder keeps its source's stamp; split into another home, it is filed now", async () => {
    const s = await setup();
    const mets = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Mets", lastUpdated: 0 }),
    );
    const added = await s.me.mutation(api.collection.addHaves, { cardIds: [s.fx.gooden1, s.fx.gooden1], homeId: mets });
    const copyId = added[0].copyId;
    const stamp = (await s.t.run((ctx) => ctx.db.get(copyId)))!.filedAt!;
    await tick();
    const shuffled = await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: mets, quantity: 1, slot: 7 });
    expect(shuffled.split).toBe(true);
    expect((await s.t.run((ctx) => ctx.db.get(shuffled.copyId)))!.filedAt).toBe(stamp);
    await tick();
    const toMain = await s.me.mutation(api.collection.moveCopy, { copyId: shuffled.copyId, toHomeId: s.homes.main });
    expect((await s.t.run((ctx) => ctx.db.get(toMain.copyId)))!.filedAt).toBeGreaterThan(stamp);
  });

  test("a box raise files cards into the box; taking it back with Undo does not stamp again", async () => {
    const s = await setup();
    const raised = await s.me.mutation(api.collectionInventory.setBoxQuantity, {
      cardId: s.fx.gooden1,
      boxId: s.homes.box,
      quantity: 2,
    });
    const rows = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.gooden1))
        .collect(),
    );
    expect(rows).toHaveLength(1);
    const stamp = rows[0].filedAt!;
    expect(typeof stamp).toBe("number");
    // A box is never on the dashboard's binder shelf.
    expect((await s.me.query(api.dashboard.newSince, { sinceMs: stamp - 1 })).lines).toEqual([]);
    await tick();
    const lowered = await s.me.mutation(api.collectionInventory.setBoxQuantity, {
      cardId: s.fx.gooden1,
      boxId: s.homes.box,
      quantity: 1,
    });
    expect((await s.t.run((ctx) => ctx.db.get(rows[0]._id)))!.filedAt).toBe(stamp);
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: lowered.inverse });
    expect((await s.t.run((ctx) => ctx.db.get(rows[0]._id)))!.filedAt).toBe(stamp);
    expect(raised.after).toBe(2);
  });

  test("emptying a binder back to Main moves its cards, so they are news in Main", async () => {
    const s = await setup();
    const mets = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Mets", lastUpdated: 0 }),
    );
    const straw = await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2, homeId: mets });
    await tick();
    const since = Date.now();
    expect((await s.me.query(api.dashboard.newSince, { sinceMs: since })).lines).toEqual([]);
    // The move's stamp must be strictly later than `since`; on a fast run both land in one millisecond.
    await tick();
    await s.me.mutation(api.collectionContainers.empty, { containerId: mets });
    const lines = (await s.me.query(api.dashboard.newSince, { sinceMs: since })).lines;
    expect(lines.map((l) => [l.homeId, l.cardId])).toEqual([[s.homes.main, s.fx.strawberry2]]);
    expect(straw.copyId).toBeDefined();
  });
});

describe("freshPulls", () => {
  /** Let the wall clock pass a millisecond, so a later write's stamp is strictly later. */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 3));
  /** The line's `addedAt`, null when it has none (`t.run` answers a missing value as null). */
  const addedAtOf = (s: S, id: Id<"collectionCopies">) => s.t.run(async (ctx) => (await ctx.db.get(id))?.addedAt ?? null);
  const binder = (s: S, name: string) =>
    s.t.run((ctx) => ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name, lastUpdated: 0 }));
  const pulls = async (s: S, sinceMs: number) =>
    (await s.me.query(api.dashboard.freshPulls, { sinceMs })).lines.map((l) => `${l.homeId}|${l.cardId}`);

  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.dashboard.freshPulls, { sinceMs: 0 })).rejects.toThrow(/Not authenticated/);
  });

  test("cards added on Collection (a full line, a pasted range) are fresh, newest first; never a box's, never another collector's", async () => {
    const s = await setup();
    const windowStart = Date.now() - 14 * DAY;
    const variations = await binder(s, "Variations");
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1 } });
    await tick();
    await s.me.mutation(api.collection.addHaves, { cardIds: [s.fx.strawberry2, s.fx.gold1], homeId: variations });
    // An add into a box is stock, not a pull; and another collector's adds are theirs.
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.futureStar, homeId: s.homes.box });
    await s.them.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    const read = await pulls(s, windowStart);
    // The pasted range came in last, so it leads (its two lines share a moment); the Main add follows.
    expect(read.slice(0, 2).sort()).toEqual([`${variations}|${s.fx.gold1}`, `${variations}|${s.fx.strawberry2}`].sort());
    expect(read.slice(2)).toEqual([`${s.homes.main}|${s.fx.gooden1}`]);
  });

  test("an add stamps `addedAt` (folded or a new line); a move, an edit, a split, a box raise and an empty never do", async () => {
    const s = await setup();
    const mets = await binder(s, "Mets");
    const first = await s.me.mutation(api.collection.addHaves, { cardIds: [s.fx.gooden1, s.fx.gooden1, s.fx.gooden1], homeId: mets });
    const copyId = first[0].copyId;
    const stamp = (await addedAtOf(s, copyId))!;
    expect(typeof stamp).toBe("number");

    // An edit and a move into another binder keep it; the move is filed, not added.
    await tick();
    await s.me.mutation(api.collection.updateCopy, { copyId, details: { quantity: 3, notes: "sharp" } });
    expect(await addedAtOf(s, copyId)).toBe(stamp);
    const since = Date.now();
    await tick();
    const moved = await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.homes.main });
    expect(moved.split).toBe(false);
    expect(await addedAtOf(s, copyId)).toBe(stamp);
    expect(await pulls(s, since)).toEqual([]);
    const news = (await s.me.query(api.dashboard.newSince, { sinceMs: since })).lines.map((l) => `${l.homeId}|${l.cardId}`);
    expect(news).toEqual([`${s.homes.main}|${s.fx.gooden1}`]);

    // A part split off, in the same binder or into another, inherits its source's.
    await tick();
    const split = await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: mets, quantity: 1 });
    expect(split.split).toBe(true);
    expect(await addedAtOf(s, split.copyId)).toBe(stamp);
    const shuffled = await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.homes.main, quantity: 1, slot: 7 });
    expect(shuffled.split).toBe(true);
    expect(await addedAtOf(s, shuffled.copyId)).toBe(stamp);

    // Emptying the binder back to Main moves its cards: never added again.
    await tick();
    await s.me.mutation(api.collectionContainers.empty, { containerId: mets });
    const inMain = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.gooden1))
        .collect(),
    );
    expect(inMain.length).toBeGreaterThan(0);
    for (const row of inMain) expect(row.addedAt).toBe(stamp);
    expect(await pulls(s, since)).toEqual([]);

    // A box raise brings stock into a box: no `addedAt`, before or after a move into a binder.
    const raised = await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.fx.strawberry2, boxId: s.homes.box, quantity: 2 });
    expect(raised.after).toBe(2);
    const boxed = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.strawberry2))
        .unique(),
    );
    expect(boxed!.addedAt).toBeUndefined();
    await s.me.mutation(api.collection.moveCopy, { copyId: boxed!._id, toHomeId: s.homes.main });
    expect(await addedAtOf(s, boxed!._id)).toBeNull();
    expect(await pulls(s, since)).toEqual([]);

    // A new add of the same card is a pull, on its own line.
    await tick();
    const again = await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2 });
    expect(await addedAtOf(s, again.copyId)).toBeGreaterThan(stamp);
    expect(await pulls(s, since)).toEqual([`${s.homes.main}|${s.fx.strawberry2}`]);
  });

  test("an add that folds stamps the line again; cards folding in by a move leave it the newer `addedAt` of the two", async () => {
    const s = await setup();
    const mets = await binder(s, "Mets");
    const old = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    const firstStamp = (await addedAtOf(s, old.copyId))!;
    await tick();
    const folded1 = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    expect(folded1).toMatchObject({ copyId: old.copyId, merged: true });
    const oldStamp = (await addedAtOf(s, old.copyId))!;
    expect(oldStamp).toBeGreaterThan(firstStamp);
    await tick();
    await tick();
    const fresh = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1, homeId: mets });
    const freshStamp = (await addedAtOf(s, fresh.copyId))!;
    expect(freshStamp).toBeGreaterThan(oldStamp);
    // The fresh card moves onto Main's older line: the line now holds a fresh card.
    const folded = await s.me.mutation(api.collection.moveCopy, { copyId: fresh.copyId, toHomeId: s.homes.main });
    expect(folded).toMatchObject({ copyId: old.copyId, folded: true });
    expect(await addedAtOf(s, old.copyId)).toBe(freshStamp);
    // A part split back off carries the line's.
    const back = await s.me.mutation(api.collection.moveCopy, { copyId: old.copyId, toHomeId: mets, quantity: 1 });
    expect(await addedAtOf(s, back.copyId)).toBe(freshStamp);
  });

  test("more fresh lines than the cap returns exactly the cap, newest first, and reports truncation; at the cap it does not", async () => {
    const s = await setup();
    const base = 1_000_000;
    const lineAt = (addedAt: number, slot: number) =>
      s.t.run((ctx) =>
        ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: s.fx.gooden1,
          variantId: s.fx.baseId,
          setId: s.fx.setId,
          homeId: s.homes.main,
          slot,
          quantity: 1,
          lastUpdated: 0,
          addedAt,
        }),
      );
    // Exactly the cap: everything is returned and nothing is cut.
    for (let i = 0; i < FRESH_PULL_LINES; i++) await lineAt(base + i, i);
    const atCap = await s.me.query(api.dashboard.freshPulls, { sinceMs: 0 });
    expect(atCap.lines).toHaveLength(FRESH_PULL_LINES);
    expect(atCap.truncated).toBe(false);
    // One more, and the oldest falls off.
    await lineAt(base + FRESH_PULL_LINES, FRESH_PULL_LINES);
    const over = await s.me.query(api.dashboard.freshPulls, { sinceMs: 0 });
    expect(over.truncated).toBe(true);
    expect(over.lines).toHaveLength(FRESH_PULL_LINES);
    const stamps = over.lines.map((l) => l.addedAt);
    expect(stamps[0]).toBe(base + FRESH_PULL_LINES);
    expect(stamps).toEqual([...stamps].sort((a, b) => b - a));
    expect(stamps[stamps.length - 1]).toBe(base + 1);
  });

  test("an undo's put-back is not a pull", async () => {
    const s = await setup();
    const added = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    const since = (await addedAtOf(s, added.copyId))! - 1;
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: added.copyId });
    const back = await s.me.mutation(api.collection.restoreCopy, { cardId: removed.cardId, details: removed.details });
    expect(await addedAtOf(s, back.copyId)).toBeNull();
    expect(await pulls(s, since)).toEqual([]);
  });
});

describe("newSets", () => {
  // Driven on Date only (convex-test stamps `_creationTime` from it), from a
  // moment after the real clock, so a later upload is truly later.
  const BASE = Date.now() + 365 * DAY;
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /** The armed lastCardAt backfill, as the operator runs it on rows from before the field. */
  async function stampFromCards(t: S["t"]) {
    vi.stubEnv("ALLOW_LAST_CARD_AT_BACKFILL", "1");
    return t.action(internal.cardCounts.backfillLastCardAt, { confirm: "BACKFILL" });
  }

  async function fakeSetup() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BASE);
    const s = await setup();
    // The fixture's cards were written without a ledger; stamp them the way the backfill does.
    await stampFromCards(s.t);
    return s;
  }

  /** A row under `parentId`. */
  function option(s: S, level: string, value: string, parentId: Id<"selectorOptions">) {
    return s.t.run((ctx) =>
      ctx.db.insert("selectorOptions", { level, value, parentId, platformData: {}, children: [], lastUpdated: 0 } as never),
    );
  }

  /** `n` cards uploaded now onto `variantId`, through a ledger like every real writer (so the row is stamped). */
  function upload(s: S, variantId: Id<"selectorOptions">, n: number, title = "Card") {
    return s.t.run(async (ctx) => {
      const ledger = createCardCountLedger();
      const cards: Id<"cardChecklist">[] = [];
      for (let i = 0; i < n; i++) {
        cards.push(
          await ctx.db.insert("cardChecklist", {
            selectorOptionId: variantId,
            cardNumber: String(i + 1),
            cardName: `Player ${i + 1}`,
            listingTitle: `${title} #${i + 1}`,
            sportId: s.fx.sportId,
            platformData: {},
            sortOrder: i,
            lastUpdated: 0,
          } as never),
        );
        ledger.addCard((await ctx.db.get(cards[cards.length - 1]))!);
      }
      await ledger.flush(ctx);
      return cards;
    });
  }

  /** One card written straight to the table, with no ledger: a row from before the stamp. */
  function unstampedCard(s: S, variantId: Id<"selectorOptions">) {
    return s.t.run((ctx) =>
      ctx.db.insert("cardChecklist", {
        selectorOptionId: variantId,
        cardNumber: "1",
        cardName: "Player 1",
        listingTitle: "Old #1",
        sportId: s.fx.sportId,
        platformData: {},
        sortOrder: 0,
        lastUpdated: 0,
      } as never),
    );
  }

  /** A set under 1986 Topps with a bare Base type (no cards yet). */
  async function emptyBase(s: S, name: string) {
    const setId = await option(s, "setName", name, s.fx.topps86Id);
    return { setId, baseId: await option(s, "variantType", "Base", setId) };
  }

  /** A set under 1986 Topps with a Base of `n` cards, uploaded now. */
  async function setWithBase(s: S, name: string, n: number) {
    const setId = await option(s, "setName", name, s.fx.topps86Id);
    const baseId = await option(s, "variantType", "Base", setId);
    const cards = await upload(s, baseId, n, name);
    return { setId, baseId, cards };
  }

  test("a full set load (Base, an insert, a parallel) is one entry: the set, opening on its Base, its count and Base cover", async () => {
    const s = await fakeSetup();
    // A set row made after everything, with no card: a marketplace's list of sets. Never news.
    await option(s, "setName", "Empty Set", s.fx.toppsId);
    await s.t.run((ctx) => ctx.db.patch(s.fx.setId, { subtreeCardCount: 5 }));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      wholeSet: true,
      cardCount: 5,
      coverCardId: s.fx.gooden1,
      set: { _id: s.fx.setId, name: "Topps Chrome", season: "2024", sport: { name: "Baseball" } },
      opens: { _id: s.fx.baseId, level: "variantType", kind: "base" },
    });
  });

  test("a parallel found after its set's load is news of its own, named for itself and opening on itself", async () => {
    const s = await fakeSetup();
    vi.setSystemTime(BASE + SET_LOAD_MS + DAY);
    const red = await option(s, "insert", "Red Refractor", s.fx.parallelsTypeId);
    const reds = await upload(s, red, 3, "Red");
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => [e.wholeSet, e.opens.name])).toEqual([
      [false, "Red Refractor"],
      [true, "Base"],
    ]);
    expect(out[0]).toMatchObject({
      set: { _id: s.fx.setId },
      opens: { _id: red, level: "insert", kind: "parallel", variantType: { _id: s.fx.parallelsTypeId } },
      coverCardId: reds[0],
    });
    expect(out[0].addedAt).toBeGreaterThanOrEqual(BASE + SET_LOAD_MS + DAY);
  });

  test("several variants uploaded without the Base: one entry each, newest first", async () => {
    const s = await fakeSetup();
    vi.setSystemTime(BASE + SET_LOAD_MS + DAY);
    const red = await option(s, "insert", "Red Refractor", s.fx.parallelsTypeId);
    await upload(s, red, 2);
    vi.setSystemTime(BASE + SET_LOAD_MS + 2 * DAY);
    const blue = await option(s, "insert", "Blue Refractor", s.fx.parallelsTypeId);
    await upload(s, blue, 2);
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => [e.wholeSet, e.opens.name])).toEqual([
      [false, "Blue Refractor"],
      [false, "Red Refractor"],
      [true, "Base"],
    ]);
  });

  test("a card added to an old checklist never carries the walk back past newer uploads", async () => {
    const s = await fakeSetup();
    vi.setSystemTime(BASE + 30 * DAY);
    await setWithBase(s, "Topps Traded Update", 2);
    vi.setSystemTime(BASE + 40 * DAY);
    // One late card on Topps Chrome's Base: the set is news again (once), and the walk still finds the Traded load.
    await upload(s, s.fx.baseId, 1, "Late");
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => [e.set.name, e.wholeSet])).toEqual([
      ["Topps Chrome", true],
      ["Topps Traded Update", true],
    ]);
  });

  test("a set known to hold no cards is passed over", async () => {
    const s = await fakeSetup();
    vi.setSystemTime(BASE + DAY);
    const hidden = await setWithBase(s, "Pulled Set", 1);
    await s.t.run((ctx) => ctx.db.patch(hidden.setId, { subtreeCardCount: 0 }));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((n) => n.set.name)).toEqual(["Topps Chrome"]);
  });

  test("the same for every collector, and capped at NEW_SETS_SHOWN entries", async () => {
    const s = await fakeSetup();
    for (let i = 0; i < NEW_SETS_SHOWN + 2; i++) {
      vi.setSystemTime(BASE + (i + 1) * DAY);
      await setWithBase(s, `Set ${i}`, 2);
    }
    const mine = await s.me.query(api.dashboard.newSets, {});
    expect(mine).toHaveLength(NEW_SETS_SHOWN);
    expect(mine[0].set.name).toBe(`Set ${NEW_SETS_SHOWN + 1}`);
    expect(mine.every((e) => e.wholeSet)).toBe(true);
    expect(await s.them.query(api.dashboard.newSets, {})).toEqual(mine);
  });

  test("two variants uploaded side by side (interleaved) are both listed", async () => {
    const s = await fakeSetup();
    const T = BASE + 30 * DAY;
    const a = await emptyBase(s, "Set A");
    const b = await emptyBase(s, "Set B");
    // A at T, T+2, T+4 min; B at T+1, T+3 min.
    for (const [who, min] of [["a", 0], ["b", 1], ["a", 2], ["b", 3], ["a", 4]] as const) {
      vi.setSystemTime(T + min * 60_000);
      await upload(s, who === "a" ? a.baseId : b.baseId, 1);
    }
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["Set A", "Set B", "Topps Chrome"]);
  });

  test("a late card on an earlier upload does not hide a set uploaded between", async () => {
    const s = await fakeSetup();
    const T = BASE + 30 * DAY;
    const a = await emptyBase(s, "Set A");
    const b = await emptyBase(s, "Set B");
    vi.setSystemTime(T);
    await upload(s, a.baseId, 1);
    vi.setSystemTime(T + 60_000);
    await upload(s, b.baseId, 1);
    vi.setSystemTime(T + 2 * 60_000);
    await upload(s, a.baseId, 1);
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["Set A", "Set B", "Topps Chrome"]);
  });

  test("a stamp left newer by a deleted card lists the checklist at its real newest card's time", async () => {
    const s = await fakeSetup();
    const T = BASE + 30 * DAY;
    const x = await emptyBase(s, "Set X");
    const y = await emptyBase(s, "Set Y");
    vi.setSystemTime(T);
    const [kept] = await upload(s, x.baseId, 1);
    vi.setSystemTime(T + 10 * 60_000);
    const [gone] = await upload(s, x.baseId, 1);
    vi.setSystemTime(T + 5 * 60_000);
    await upload(s, y.baseId, 1);
    // The newest card is deleted straight off the table; X's stamp (T+10m) now outruns its cards.
    await s.t.run((ctx) => ctx.db.delete(gone));
    const keptAt = await s.t.run(async (ctx) => (await ctx.db.get(kept))!._creationTime);
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["Set Y", "Set X", "Topps Chrome"]);
    expect(out[1].addedAt).toBe(keptAt);
  });

  test("a stamped row whose cards are all gone lists nothing", async () => {
    const s = await fakeSetup();
    vi.setSystemTime(BASE + 30 * DAY);
    const z = await emptyBase(s, "Set Z");
    const [only] = await upload(s, z.baseId, 1);
    await s.t.run((ctx) => ctx.db.delete(only));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["Topps Chrome"]);
  });

  test("a variant with cards but no stamp is not listed until the backfill stamps it", async () => {
    const s = await fakeSetup();
    vi.setSystemTime(BASE + 30 * DAY);
    const old = await emptyBase(s, "Old Set");
    await unstampedCard(s, old.baseId);
    expect((await s.me.query(api.dashboard.newSets, {})).map((e) => e.set.name)).toEqual(["Topps Chrome"]);
    await stampFromCards(s.t);
    expect((await s.me.query(api.dashboard.newSets, {})).map((e) => e.set.name)).toEqual(["Old Set", "Topps Chrome"]);
  });

  test("more than NEW_SETS_VARIANTS stamped variants: still NEW_SETS_SHOWN entries, the newest ones", async () => {
    const s = await fakeSetup();
    const total = NEW_SETS_VARIANTS + 50;
    for (let i = 0; i < total; i++) {
      vi.setSystemTime(BASE + (i + 1) * DAY);
      await setWithBase(s, `Bulk ${i}`, 1);
    }
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out).toHaveLength(NEW_SETS_SHOWN);
    expect(out.map((e) => e.set.name)).toEqual(
      Array.from({ length: NEW_SETS_SHOWN }, (_, k) => `Bulk ${total - 1 - k}`),
    );
  });

  /**
   * Six sets F1..F6 a day apart (each with a Base card), and Set X, whose
   * card lands 2 s after F1's (creation times only move forward, so X is
   * written between F1 and F2). Returns F1's card time and X's Base.
   */
  async function sixFillers(s: S) {
    const T = BASE + 30 * DAY;
    let f1At = 0;
    let xBase: Id<"selectorOptions"> | undefined;
    for (let i = 1; i <= 6; i++) {
      vi.setSystemTime(T + i * DAY);
      const f = await emptyBase(s, `F${i}`);
      const [card] = await upload(s, f.baseId, 1);
      if (i === 1) {
        f1At = await s.t.run(async (ctx) => (await ctx.db.get(card))!._creationTime);
        vi.setSystemTime(f1At + 2000);
        const x = await emptyBase(s, "Set X");
        await upload(s, x.baseId, 1);
        xBase = x.baseId;
      }
    }
    return { f1At, xBase: xBase! };
  }

  test("a stamp whose slack reaches the settled frontier is read: X outranks F1 (boundary pins CARD_STAMP_SLACK_MS)", async () => {
    const s = await fakeSetup();
    const { f1At, xBase } = await sixFillers(s);
    await s.t.run((ctx) => ctx.db.patch(xBase, { lastCardAt: f1At - SET_LOAD_MS - CARD_STAMP_SLACK_MS }));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["F6", "F5", "F4", "F3", "F2", "Set X"]);
  });

  test("a stamp one ms short of the frontier is never read: the settled walk stops first (older stamp unread)", async () => {
    const s = await fakeSetup();
    const { f1At, xBase } = await sixFillers(s);
    await s.t.run((ctx) => ctx.db.patch(xBase, { lastCardAt: f1At - SET_LOAD_MS - CARD_STAMP_SLACK_MS - 1 }));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["F6", "F5", "F4", "F3", "F2", "F1"]);
  });

  test("a stamped variant whose set row is gone is skipped and the other sets still list", async () => {
    const s = await fakeSetup();
    const T = BASE + 30 * DAY;
    vi.setSystemTime(T);
    const ok = await emptyBase(s, "Set Ok");
    await upload(s, ok.baseId, 1);
    vi.setSystemTime(T + DAY);
    const gone = await emptyBase(s, "Set Gone");
    await upload(s, gone.baseId, 1);
    await s.t.run((ctx) => ctx.db.delete(gone.setId));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["Set Ok", "Topps Chrome"]);
  });

  test("more than NEW_SETS_HOPS single-card uploads of one variant: the walk stops at the cap and still returns", async () => {
    const s = await fakeSetup();
    const T = BASE + 30 * DAY;
    const h = await emptyBase(s, "Set H");
    for (let i = 0; i < NEW_SETS_HOPS + 10; i++) {
      vi.setSystemTime(T + i * 25 * 3_600_000);
      await upload(s, h.baseId, 1);
    }
    const out = await s.me.query(api.dashboard.newSets, {});
    // One entry for the variant; the older Topps Chrome sits past the hop cap.
    expect(out.map((e) => e.set.name)).toEqual(["Set H"]);
  });

  test("a set known to hold no cards still lets the walk reach its earlier upload and the sets behind it", async () => {
    const s = await fakeSetup();
    const T = BASE + 30 * DAY;
    vi.setSystemTime(T);
    const q = await emptyBase(s, "Set Q");
    await upload(s, q.baseId, 1);
    vi.setSystemTime(T + DAY);
    const hid = await emptyBase(s, "Set Hidden");
    await upload(s, hid.baseId, 1);
    vi.setSystemTime(T + 3 * DAY);
    await upload(s, hid.baseId, 1);
    await s.t.run((ctx) => ctx.db.patch(hid.setId, { subtreeCardCount: 0 }));
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual(["Set Q", "Topps Chrome"]);
  });

  test("past a full page of stamps, a variant inside the page with an earlier upload newer than the last stamp read changes nothing", async () => {
    const s = await fakeSetup();
    const T = BASE + 10 * DAY;
    const total = NEW_SETS_VARIANTS + 5;
    for (let i = 0; i < total; i++) {
      vi.setSystemTime(T + i * DAY);
      await setWithBase(s, `P${i}`, 1);
    }
    // W: an early upload among the newest fillers, and a later one that makes it the newest stamp.
    const w = await emptyBase(s, "Set W");
    vi.setSystemTime(T + (total - 2) * DAY + 12 * 3_600_000);
    await upload(s, w.baseId, 1);
    vi.setSystemTime(T + (total + 2) * DAY);
    await upload(s, w.baseId, 1);
    const out = await s.me.query(api.dashboard.newSets, {});
    expect(out.map((e) => e.set.name)).toEqual([
      "Set W",
      `P${total - 1}`,
      `P${total - 2}`,
      `P${total - 3}`,
      `P${total - 4}`,
      `P${total - 5}`,
    ]);
  });

  test("an empty catalog: nothing", async () => {
    const t = convexTest(schema, modules);
    expect(await t.withIdentity(ME).query(api.dashboard.newSets, {})).toEqual([]);
  });
});

describe("markVisit", () => {
  test("refuses a signed-out caller and writes nothing", async () => {
    const s = await setup();
    await expect(s.t.mutation(api.dashboard.markVisit, {})).rejects.toThrow(/Not authenticated/);
    expect(await s.t.run((ctx) => ctx.db.query("userProfiles").collect())).toEqual([]);
  });

  test("the first visit has nothing before it; a reopen moments later is the same visit", async () => {
    const s = await setup();
    expect(await s.me.mutation(api.dashboard.markVisit, {})).toEqual({ sinceMs: null });
    expect(await s.me.mutation(api.dashboard.markVisit, {})).toEqual({ sinceMs: null });
    const rows = await s.t.run((ctx) => ctx.db.query("userProfiles").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(ME.subject);
    expect(typeof rows[0].dashboardVisit?.seenAt).toBe("number");
  });

  test("after a long gap, the news starts at the last open, read before the stamp moves", async () => {
    const s = await setup();
    const longAgo = Date.now() - VISIT_GAP_MS - DAY;
    await s.t.run((ctx) =>
      ctx.db.insert("userProfiles", { userId: ME.subject, preferences: { theme: "dark" }, dashboardVisit: { seenAt: longAgo } }),
    );
    expect(await s.me.mutation(api.dashboard.markVisit, {})).toEqual({ sinceMs: longAgo });
    const [row] = await s.t.run((ctx) => ctx.db.query("userProfiles").collect());
    expect(row.dashboardVisit?.sinceAt).toBe(longAgo);
    expect(row.dashboardVisit!.seenAt).toBeGreaterThan(longAgo);
    // The rest of the profile is untouched.
    expect(row.preferences).toEqual({ theme: "dark" });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Slice 4: could fit, intake, sales
// ───────────────────────────────────────────────────────────────────────────

describe("couldFit", () => {
  /**
   * A smart binder whose stored fits are `cards`, each with its `held` mark
   * and (NEO-925) its `owned` mark when one is given.
   */
  async function fitted(
    s: S,
    cards: Array<[Id<"cardChecklist">, boolean] | [Id<"cardChecklist">, boolean, boolean]>,
    state: { pending?: boolean; extraCopies?: boolean } = {},
  ) {
    return s.t.run(async (ctx) => {
      const binderId = await ctx.db.insert("collectionContainers", {
        ownerId: ME.subject,
        kind: "binder",
        name: "Mets",
        rule: { version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [s.fx.setId] } }] } as never,
        ...(state.extraCopies ? { settings: { extraCopies: true as const } } : {}),
        lastUpdated: 0,
      });
      for (const [i, [cardId, held, owned]] of cards.entries()) {
        await ctx.db.insert("collectionBinderFits", {
          ownerId: ME.subject,
          binderId,
          cardId,
          variantId: cardId === s.fx.gold1 ? s.fx.goldId : s.fx.baseId,
          order: i,
          generation: 1,
          held,
          ...(owned !== undefined ? { owned } : {}),
        });
      }
      await ctx.db.insert("collectionBinderFitsState", {
        ownerId: ME.subject,
        binderId,
        computedAt: 0,
        supported: true,
        complete: true,
        count: cards.length,
        generation: 1,
        ...(state.pending ? { pending: true } : {}),
      });
      return binderId;
    });
  }

  test("held elsewhere, not filed here, not declined: in the fits' order", async () => {
    const s = await setup();
    const binderId = await fitted(s, [
      [s.fx.gooden1, true],
      [s.fx.strawberry2, true],
      [s.fx.gold1, false],
      [s.fx.futureStar, true],
    ]);
    // Strawberry is filed here as well: nothing to suggest.
    await line(s, s.fx.strawberry2, s.fx.baseId, { homeId: binderId, lastUpdated: NOW });
    // The future star was declined for this binder.
    await s.t.run((ctx) =>
      ctx.db.insert("collectionBinderDeclines", { ownerId: ME.subject, binderId, cardId: s.fx.futureStar, declinedAt: NOW }),
    );
    expect(await s.me.query(api.dashboard.couldFit, { containerId: binderId })).toEqual({
      cardIds: [s.fx.gooden1],
      more: false,
      boxed: [],
    });
  });

  test("NEO-925: a card kept only in a box could fit too, marked boxed; one held in a binder is not boxed", async () => {
    const s = await setup();
    const binderId = await fitted(s, [
      [s.fx.gooden1, false, true],
      [s.fx.strawberry2, true, true],
      [s.fx.futureStar, false, false],
    ]);
    expect(await s.me.query(api.dashboard.couldFit, { containerId: binderId })).toEqual({
      cardIds: [s.fx.gooden1, s.fx.strawberry2],
      more: false,
      // No copy line in a box found (the fits row a step ahead of the lines): boxed, with no box to name.
      boxed: [{ cardId: s.fx.gooden1 }],
    });
  });

  test("NEO-925: a boxed card names the first box holding a copy; a line in a binder, an empty line or this binder never names one", async () => {
    const s = await setup();
    const binderId = await fitted(s, [[s.fx.gooden1, false, true]], { extraCopies: true });
    const dime = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Dime Box", lastUpdated: 0 }),
    );
    // Oldest first: a line in this binder, an empty one in a box, one in a plain binder, then the two boxes.
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: binderId, lastUpdated: NOW });
    const empty = await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.box, lastUpdated: NOW });
    await s.t.run((ctx) => ctx.db.patch(empty, { quantity: 0 }));
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.main, lastUpdated: NOW });
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: dime, lastUpdated: NOW });
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.box, lastUpdated: NOW });
    expect(await s.me.query(api.dashboard.couldFit, { containerId: binderId })).toEqual({
      cardIds: [s.fx.gooden1],
      more: false,
      boxed: [{ cardId: s.fx.gooden1, boxName: "Dime Box" }],
    });
  });

  test("NEO-925: an owned parallel card the binder holds none of could fit", async () => {
    const s = await setup();
    const binderId = await fitted(s, [[s.fx.gold1, false, true]]);
    expect(await s.me.query(api.dashboard.couldFit, { containerId: binderId })).toEqual({
      cardIds: [s.fx.gold1],
      more: false,
      boxed: [{ cardId: s.fx.gold1 }],
    });
  });

  test("NEO-925: with more than one copy on, a card already filed here could fit again", async () => {
    const s = await setup();
    const off = await fitted(s, [[s.fx.gooden1, true, true]]);
    const on = await fitted(s, [[s.fx.gooden1, true, true]], { extraCopies: true });
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: off, lastUpdated: NOW });
    await line(s, s.fx.gooden1, s.fx.baseId, { homeId: on, lastUpdated: NOW });
    expect((await s.me.query(api.dashboard.couldFit, { containerId: off }))?.cardIds).toEqual([]);
    expect((await s.me.query(api.dashboard.couldFit, { containerId: on }))?.cardIds).toEqual([s.fx.gooden1]);
  });

  test("NEO-925: a row stored before the owned mark reads its held mark", async () => {
    const s = await setup();
    const binderId = await fitted(s, [
      [s.fx.gooden1, true],
      [s.fx.strawberry2, false],
    ]);
    expect(await s.me.query(api.dashboard.couldFit, { containerId: binderId })).toEqual({
      cardIds: [s.fx.gooden1],
      more: false,
      boxed: [],
    });
  });

  test(`at most COULD_FIT_CARDS (${COULD_FIT_CARDS}) cards, with more said`, async () => {
    const s = await setup();
    const many = await s.t.run(async (ctx) => {
      const ids: Id<"cardChecklist">[] = [];
      for (let i = 0; i < COULD_FIT_CARDS + 5; i++) {
        ids.push(await ctx.db.insert("cardChecklist", { selectorOptionId: s.fx.baseId, cardNumber: `X${i}`, cardName: `Extra ${i}`, listingTitle: `Extra ${i}`, platformData: {}, sportId: s.fx.sportId, isCustom: false, sortOrder: 100 + i, lastUpdated: NOW } as never));
      }
      return ids;
    });
    const binderId = await fitted(s, many.map((id) => [id, true] as [Id<"cardChecklist">, boolean]));
    const out = await s.me.query(api.dashboard.couldFit, { containerId: binderId });
    expect(out?.cardIds).toEqual(many.slice(0, COULD_FIT_CARDS));
    expect(out?.more).toBe(true);
  });

  test("no honest answer: fits being recomputed, a plain binder, another collector asking", async () => {
    const s = await setup();
    const pending = await fitted(s, [[s.fx.gooden1, true]], { pending: true });
    expect(await s.me.query(api.dashboard.couldFit, { containerId: pending })).toBeNull();
    expect(await s.me.query(api.dashboard.couldFit, { containerId: s.homes.main })).toBeNull();
    const mine = await fitted(s, [[s.fx.gooden1, true]]);
    expect(await s.them.query(api.dashboard.couldFit, { containerId: mine })).toBeNull();
  });
});

describe("intake", () => {
  /** A run into `homeId` with one match row per entry: a card (a guess), "saved", "aside" or null (no guess). */
  async function run(
    s: S,
    rows: Array<Id<"cardChecklist"> | "saved" | "aside" | null>,
    opts: { userId?: string; lastActivityAt?: number; homeId?: Id<"collectionContainers"> } = {},
  ) {
    const userId = opts.userId ?? ME.subject;
    return s.t.run(async (ctx) => {
      const jobId = `job-${Math.random()}`;
      const at = opts.lastActivityAt ?? Date.now();
      const runId = await ctx.db.insert("intakeRuns", {
        userId,
        jobId,
        homeId: opts.homeId ?? s.homes.main,
        createdAt: at,
        lastActivityAt: at,
      });
      const ids: Id<"intakeMatches">[] = [];
      for (const [i, what] of rows.entries()) {
        const pairId = await ctx.db.insert("placeholderPairs", {
          jobId,
          userId,
          frontIndex: i * 2,
          backIndex: i * 2 + 1,
          confidence: "exact",
          mechanism: "adjacency",
          score: 1,
        });
        ids.push(
          await ctx.db.insert("intakeMatches", {
            runId,
            userId,
            pairId,
            frontIndex: i * 2,
            backIndex: i * 2 + 1,
            readKey: "",
            confidence: 1,
            band: what && what !== "aside" ? "matched" : "none",
            reason: "numberAndPlayer",
            candidates: [],
            variations: [],
            ...(what && what !== "saved" && what !== "aside" ? { cardId: what } : {}),
            ...(what === "saved" ? { cardId: s.fx.gooden1, savedAt: at } : {}),
            ...(what === "aside" ? { setAside: true } : {}),
          }),
        );
      }
      return { runId, ids };
    });
  }

  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.dashboard.intake, {})).rejects.toThrow(/Not authenticated/);
  });

  test("open scans counted across runs and per run: a guess waits on a yes, none is unidentified; done ones are out", async () => {
    const s = await setup();
    const a = await run(s, [s.fx.gooden1, null, "saved", "aside"]);
    const b = await run(s, [s.fx.strawberry2], { homeId: s.homes.box });
    const out = await s.me.query(api.dashboard.intake, {});
    expect(out.needsYou).toBe(2);
    expect(out.unidentified).toBe(1);
    expect(out.truncated).toBe(false);
    expect(out.runs).toEqual(
      expect.arrayContaining([
        {
          runId: a.runId,
          homeName: "Main",
          side: "collection",
          needsYou: 1,
          unidentified: 1,
          lastActivityAt: expect.any(Number),
          guesses: [s.fx.gooden1],
        },
        {
          runId: b.runId,
          homeName: "Unsorted",
          side: "inventory",
          needsYou: 1,
          unidentified: 0,
          lastActivityAt: expect.any(Number),
          guesses: [s.fx.strawberry2],
        },
      ]),
    );
    expect(out.runs).toHaveLength(2);
    expect(out.sortedThisWeek).toBe(0);
  });

  test("a sorted run is a count, never a row, and only within the week; an open one stays however old", async () => {
    const s = await setup();
    const old = Date.now() - 30 * DAY;
    const lately = Date.now() - 2 * DAY;
    await run(s, ["saved", "aside"], { lastActivityAt: lately });
    await run(s, ["saved"], { lastActivityAt: Date.now() - INTAKE_RECENT_MS + 60_000 });
    await run(s, ["saved"], { lastActivityAt: old });
    const stale = await run(s, [null], { lastActivityAt: old });
    // No match rows yet (photos still processing): neither open nor sorted.
    await run(s, []);
    const out = await s.me.query(api.dashboard.intake, {});
    expect(out.runs.map((r) => r.runId)).toEqual([stale.runId]);
    // The open run carries its last activity, so two runs into one home read apart on the dashboard.
    expect(out.runs[0].lastActivityAt).toBe(old);
    expect(out).toMatchObject({ needsYou: 0, unidentified: 1, sortedThisWeek: 2 });
  });

  test("it reads only the newest runs: this week counts the sorted ones among them", async () => {
    const s = await setup();
    for (let i = 0; i < INTAKE_RUNS + 1; i++) await run(s, ["saved"], { lastActivityAt: Date.now() - (i + 1) * 60_000 });
    const out = await s.me.query(api.dashboard.intake, {});
    expect(out.runs).toEqual([]);
    expect(out.sortedThisWeek).toBe(INTAKE_RUNS);
  });

  test("thumbnails: a few best guesses per run, and a cap across runs", async () => {
    const s = await setup();
    const many = Array.from({ length: 5 }, () => s.fx.gooden1);
    for (let i = 0; i < 4; i++) await run(s, many, { lastActivityAt: Date.now() - (i + 1) * 60_000 });
    const out = await s.me.query(api.dashboard.intake, {});
    expect(out.runs.map((r) => r.needsYou)).toEqual([5, 5, 5, 5]);
    expect(out.runs.map((r) => r.guesses.length)).toEqual([3, 3, 3, 0]);
    expect(out.runs.reduce((n, r) => n + r.guesses.length, 0)).toBe(INTAKE_PREVIEW_CARDS);
  });

  test("a run whose home is another collector's never names that home", async () => {
    const s = await setup();
    // A run row can only point at the caller's own home through the app; pin the read anyway.
    const mine = await run(s, [null]);
    await run(s, [s.fx.gooden1], { homeId: s.homes.theirMain });
    const out = await s.me.query(api.dashboard.intake, {});
    expect(out.runs).toEqual([
      { runId: mine.runId, homeName: "Main", side: "collection", needsYou: 0, unidentified: 1, lastActivityAt: expect.any(Number), guesses: [] },
    ]);
    expect(out).toMatchObject({ needsYou: 0, unidentified: 1 });
  });

  test("a run whose home is gone is skipped, never counted", async () => {
    const s = await setup();
    await run(s, ["saved"]);
    const gone = await run(s, ["saved"], { homeId: s.homes.box });
    await s.t.run(async (ctx) => {
      const r = await ctx.db.get(gone.runId);
      await ctx.db.delete(r!.homeId);
    });
    const out = await s.me.query(api.dashboard.intake, {});
    expect(out).toMatchObject({ runs: [], sortedThisWeek: 1 });
  });

  test("nothing in intake, and another collector's runs are theirs: all zero", async () => {
    const s = await setup();
    await run(s, [s.fx.gooden1, null], { userId: THEM.subject, homeId: s.homes.theirMain });
    expect(await s.me.query(api.dashboard.intake, {})).toEqual({
      needsYou: 0,
      unidentified: 0,
      runs: [],
      sortedThisWeek: 0,
      sortedToday: 0,
      truncated: false,
    });
  });

  describe("NEO-853: sorted today", () => {
    const HOUR = 3_600_000;

    test("counts the sorted runs since the viewer's midnight, a subset of the week's; open runs are not sorted", async () => {
      const s = await setup();
      const now = Date.now();
      await run(s, ["saved"], { lastActivityAt: now - HOUR });
      await run(s, ["saved", "aside"], { lastActivityAt: now - 2 * HOUR });
      await run(s, ["saved"], { lastActivityAt: now - 8 * HOUR }); // before the viewer's midnight, still this week
      await run(s, ["saved"], { lastActivityAt: now - 3 * DAY });
      await run(s, [null], { lastActivityAt: now - 30 * 60_000 }); // open: not sorted
      const out = await s.me.query(api.dashboard.intake, { dayStartMs: now - 5 * HOUR });
      expect(out.sortedThisWeek).toBe(4);
      expect(out.sortedToday).toBe(2);
    });

    test("the start of the day is inclusive", async () => {
      const s = await setup();
      const dayStart = Date.now() - 4 * HOUR;
      await run(s, ["saved"], { lastActivityAt: dayStart });
      await run(s, ["saved"], { lastActivityAt: dayStart - 1 });
      const out = await s.me.query(api.dashboard.intake, { dayStartMs: dayStart });
      expect(out).toMatchObject({ sortedThisWeek: 2, sortedToday: 1 });
    });

    test("no day start (an already-open older page): today reads 0 and the rest is as it was", async () => {
      const s = await setup();
      await run(s, ["saved"], { lastActivityAt: Date.now() - HOUR });
      const out = await s.me.query(api.dashboard.intake, {});
      expect(out).toMatchObject({ sortedThisWeek: 1, sortedToday: 0 });
    });

    test("a day start that is not credible is refused, never trusted to count the week as today", async () => {
      const s = await setup();
      await run(s, ["saved"], { lastActivityAt: Date.now() - 3 * DAY });
      await run(s, ["saved"], { lastActivityAt: Date.now() - HOUR });
      for (const bad of [0, -1, Date.now() - 3 * DAY, Date.now() + 10 * HOUR, Number.NaN, Number.POSITIVE_INFINITY]) {
        const out = await s.me.query(api.dashboard.intake, { dayStartMs: bad });
        expect(out).toMatchObject({ sortedThisWeek: 2, sortedToday: 0 });
      }
    });

    test("another collector's sorted runs are never counted", async () => {
      const s = await setup();
      await run(s, ["saved"], { userId: THEM.subject, homeId: s.homes.theirMain, lastActivityAt: Date.now() - HOUR });
      const out = await s.me.query(api.dashboard.intake, { dayStartMs: Date.now() - 5 * HOUR });
      expect(out).toMatchObject({ sortedThisWeek: 0, sortedToday: 0 });
    });
  });
});

describe("validDayStart (NEO-853)", () => {
  const now = Date.UTC(2026, 11, 16, 20);

  test("a start in the last 26 hours, up to now, is kept", () => {
    expect(validDayStart(now, now - 5 * 3_600_000)).toBe(now - 5 * 3_600_000);
    expect(validDayStart(now, now)).toBe(now);
    expect(validDayStart(now, now - DAY_START_MAX_AGE_MS)).toBe(now - DAY_START_MAX_AGE_MS);
  });

  test("absent, older than a day plus slack, in the future, or not a finite number: refused", () => {
    expect(validDayStart(now, undefined)).toBeNull();
    expect(validDayStart(now, now - DAY_START_MAX_AGE_MS - 1)).toBeNull();
    expect(validDayStart(now, 0)).toBeNull();
    expect(validDayStart(now, now + 1)).toBeNull();
    expect(validDayStart(now, Number.NaN)).toBeNull();
    expect(validDayStart(now, Number.NEGATIVE_INFINITY)).toBeNull();
  });
});

describe("sales", () => {
  type Item = { cardId?: Id<"cardChecklist">; quantity?: number; problem?: "unmatched" | "linkMismatch" | "oversold"; shortBy?: number; listed?: { title?: string; players?: string }; pulledAt?: number; from?: Id<"collectionCopies">[] };
  function order(s: S, o: { platform?: "bsc" | "ebay" | "myslabs"; orderNo: string; status: string; orderDate: number; items?: Item[]; ownerId?: string; shipGroupKey?: string }) {
    return s.t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: o.ownerId ?? ME.subject,
        ...(o.shipGroupKey !== undefined ? { shipGroupKey: o.shipGroupKey } : {}),
        platform: o.platform ?? "bsc",
        orderId: `id-${o.orderNo}`,
        orderNo: o.orderNo,
        orderDate: o.orderDate,
        status: o.status,
        totals: {},
        items: (o.items ?? [{ cardId: s.fx.gooden1 }]).map((item, i) => ({
          platformCardId: `p${i}`,
          ...(item.cardId ? { cardId: item.cardId } : {}),
          condition: "NM",
          quantity: item.quantity ?? 1,
          priceCents: 100,
          applied: true,
          ...(item.problem ? { problem: item.problem } : {}),
          ...(item.shortBy !== undefined ? { shortBy: item.shortBy } : {}),
          ...(item.listed ? { listed: item.listed } : {}),
          ...(item.pulledAt !== undefined ? { pulledAt: item.pulledAt } : {}),
          ...(item.from ? { from: item.from.map((copyId) => ({ homeId: s.homes.box, copyId, quantity: 1 })) } : {}),
        })),
        firstSeenAt: o.orderDate,
        lastUpdated: o.orderDate,
      }),
    );
  }
  function connect(s: S, site: string) {
    return s.t.run((ctx) => ctx.db.insert("userProfiles", { userId: ME.subject, siteCredentials: [{ site, hasCredentials: true }] }));
  }
  /** A box copy the sale took, with live photo rows (a side, a token) and, by default, its row gone (the sale took the last one). */
  async function soldCopy(
    s: S,
    photos: Array<{ side: "front" | "back"; token: string; ownerId?: string }>,
    opts: { gone?: boolean } = {},
  ) {
    const copyId = await line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.box, lastUpdated: NOW });
    await s.t.run(async (ctx) => {
      for (const p of photos) {
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: p.ownerId ?? ME.subject, copyId, side: p.side, token: p.token, contentType: "image/jpeg",
          imageBytes: 1, thumbBytes: 1, status: "live", since: 0,
        });
      }
      if (opts.gone !== false) await ctx.db.delete(copyId);
    });
    return copyId;
  }

  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.dashboard.sales, {})).rejects.toThrow(/Not authenticated/);
  });

  test("no order stored: no sales section, whatever platforms are connected", async () => {
    // Jason, 2026-11-10: a widget shows for what the collector has, never for a login configured.
    for (const site of ["sportlots", "buysportscards", "ebay"]) {
      const s = await setup();
      await connect(s, site);
      await order(s, { orderNo: "THEIRS", status: "READY_TO_SHIP", orderDate: NOW, ownerId: THEM.subject });
      expect(await s.me.query(api.dashboard.sales, {})).toEqual({ dealer: false, orders: [], more: false });
    }
  });

  test("an order stored, every one shipped: a dealer with nothing to ship", async () => {
    const s = await setup();
    await order(s, { orderNo: "B-9", status: "SHIPPED", orderDate: NOW - DAY });
    expect(await s.me.query(api.dashboard.sales, {})).toEqual({ dealer: true, orders: [], more: false });
  });

  test("an order stored makes a dealer; shipped and cancelled orders are not to ship; newest first", async () => {
    const s = await setup();
    const older = await order(s, { orderNo: "B-1", status: "READY_TO_SHIP", orderDate: NOW - 3 * DAY });
    await order(s, { orderNo: "B-2", status: "SHIPPED", orderDate: NOW - 2 * DAY });
    await order(s, { orderNo: "B-3", status: "CANCELLED", orderDate: NOW - 2 * DAY });
    await order(s, { platform: "ebay", orderNo: "E-1", status: "FULFILLED", orderDate: NOW - DAY });
    const newer = await order(s, {
      platform: "ebay",
      orderNo: "E-2",
      status: "PAID",
      orderDate: NOW,
      items: [{ cardId: s.fx.gooden1, quantity: 2, problem: "oversold", shortBy: 1 }, { problem: "unmatched", listed: { title: "2023 Topps Chrome #121 Gunnar Henderson RC" } }],
    });
    const out = await s.me.query(api.dashboard.sales, {});
    expect(out.dealer).toBe(true);
    expect(out.orders.map((o) => o.id)).toEqual([newer, older]);
    expect(out.orders[0]).toMatchObject({
      platform: "ebay",
      orderNo: "E-2",
      cardCount: 3,
      lines: [
        { cardId: s.fx.gooden1, quantity: 2, problem: "oversold", shortBy: 1 },
        { quantity: 1, listed: { title: "2023 Topps Chrome #121 Gunnar Henderson RC" } },
      ],
    });
    expect(out.orders[0].oversoldPastCut).toBe(false);
    expect(out.orders[0]).not.toHaveProperty("status");
    expect(out.orders[0].lines[1]).not.toHaveProperty("problem");
  });

  test("NEO-749: a paid MySlabs order is to ship until every line is pulled, then it leaves", async () => {
    const s = await setup();
    const open = await order(s, { platform: "myslabs", orderNo: "SLAB-1", status: "PAID", orderDate: NOW - DAY });
    await order(s, { platform: "myslabs", orderNo: "SLAB-2", status: "PAID", orderDate: NOW - 2 * DAY, items: [{ cardId: s.fx.gooden1, pulledAt: 5 }] });
    await order(s, {
      platform: "myslabs", orderNo: "SLAB-3", status: "PAID", orderDate: NOW - 3 * DAY,
      items: [{ cardId: s.fx.gooden1, pulledAt: 5 }, { cardId: s.fx.gooden1 }],
    });
    const out = await s.me.query(api.dashboard.sales, {});
    // Dealer still (orders are stored); the fully pulled one has gone out.
    expect(out.dealer).toBe(true);
    expect(out.orders.map((o) => o.orderNo)).toEqual(["SLAB-1", "SLAB-3"]);
    expect(out.orders[0].id).toBe(open);
  });

  test("NEO-903: two eBay orders on one tracking number are both listed while unshipped, neither once shipped; the number never groups them here", async () => {
    const s = await setup();
    const key = "9400111899223197428490";
    await order(s, { platform: "ebay", orderNo: "E-A", status: "PARTIALLY_REFUNDED", orderDate: NOW - DAY });
    await order(s, { platform: "ebay", orderNo: "E-B", status: "PAID", orderDate: NOW });
    expect((await s.me.query(api.dashboard.sales, {})).orders.map((o) => o.orderNo)).toEqual(["E-B", "E-A"]);

    const shipped = await setup();
    await order(shipped, { platform: "ebay", orderNo: "E-A", status: "PARTIALLY_REFUNDED_FULFILLED", orderDate: NOW - DAY, shipGroupKey: key });
    await order(shipped, { platform: "ebay", orderNo: "E-B", status: "FULFILLED", orderDate: NOW, shipGroupKey: key });
    expect(await shipped.me.query(api.dashboard.sales, {})).toEqual({ dealer: true, orders: [], more: false });

    // A shared number on orders that are not yet shipped does not merge them in this list.
    const keyed = await setup();
    await order(keyed, { platform: "ebay", orderNo: "E-A", status: "PAID", orderDate: NOW - DAY, shipGroupKey: key });
    await order(keyed, { platform: "ebay", orderNo: "E-B", status: "PAID", orderDate: NOW, shipGroupKey: key });
    expect((await keyed.me.query(api.dashboard.sales, {})).orders.map((o) => o.orderNo)).toEqual(["E-B", "E-A"]);
  });

  test("an unpaid order, or one whose status NB does not know, stays hidden: never to ship", async () => {
    const s = await setup();
    await order(s, { platform: "ebay", orderNo: "E-UNPAID", status: "PENDING", orderDate: NOW - DAY });
    await order(s, { platform: "ebay", orderNo: "E-FAILED", status: "FAILED", orderDate: NOW - DAY });
    await order(s, { platform: "ebay", orderNo: "E-NEW", status: "SOMETHING_NEW", orderDate: NOW });
    await order(s, { orderNo: "B-NEW", status: "AWAITING_PAYMENT", orderDate: NOW });
    const paid = await order(s, { orderNo: "B-PAID", status: "READY_TO_SHIP", orderDate: NOW - 2 * DAY });
    const out = await s.me.query(api.dashboard.sales, {});
    expect(out.dealer).toBe(true);
    expect(out.orders.map((o) => o.id)).toEqual([paid]);
    expect(out.more).toBe(false);
  });

  describe("NEO-851: the photo of a sold card", () => {
    const tok = (c: string) => c.repeat(32);
    test("the last copy sold and its row gone: the line carries the photo, read off the photo rows", async () => {
      const s = await setup();
      const copy = await soldCopy(s, [{ side: "front", token: tok("a") }, { side: "back", token: tok("b") }]);
      await order(s, { orderNo: "P-1", status: "READY_TO_SHIP", orderDate: NOW, items: [{ cardId: s.fx.gooden1, from: [copy] }] });
      const out = await s.me.query(api.dashboard.sales, {});
      const photo = out.orders[0].lines[0].photo;
      expect(photo?.front?.thumbUrl).toMatch(/\/copy-photo\/a{32}\/thumb$/);
      expect(photo?.front?.imageUrl).toMatch(/\/copy-photo\/a{32}\/image$/);
      expect(photo?.back?.thumbUrl).toMatch(/\/copy-photo\/b{32}\/thumb$/);
      // No copy id leaves.
      expect(JSON.stringify(out)).not.toContain(copy);
    });

    test("a copy still owned reads the same way", async () => {
      const s = await setup();
      const copy = await soldCopy(s, [{ side: "front", token: tok("a") }], { gone: false });
      await order(s, { orderNo: "P-1b", status: "READY_TO_SHIP", orderDate: NOW, items: [{ cardId: s.fx.gooden1, from: [copy] }] });
      expect((await s.me.query(api.dashboard.sales, {})).orders[0].lines[0].photo?.front).toBeDefined();
    });

    test("another owner's photo row is never returned", async () => {
      const s = await setup();
      const copy = await soldCopy(s, [{ side: "front", token: tok("c"), ownerId: THEM.subject }]);
      await order(s, { orderNo: "P-2", status: "READY_TO_SHIP", orderDate: NOW, items: [{ cardId: s.fx.gooden1, from: [copy] }] });
      const out = await s.me.query(api.dashboard.sales, {});
      expect(out.orders[0].lines[0]).not.toHaveProperty("photo");
    });

    test("no photos, no from, or an item applied before from was stored: the field is absent", async () => {
      const s = await setup();
      const bare = await soldCopy(s, []);
      await order(s, {
        orderNo: "P-3", status: "READY_TO_SHIP", orderDate: NOW,
        items: [{ cardId: s.fx.gooden1, from: [bare] }, { cardId: s.fx.gooden1, from: [] }, { cardId: s.fx.gooden1 }],
      });
      const lines = (await s.me.query(api.dashboard.sales, {})).orders[0].lines;
      expect(lines).toHaveLength(3);
      for (const l of lines) expect(l).not.toHaveProperty("photo");
    });

    test("a line with no card (unmatched or a link mismatch) carries no photo, even with a photographed copy in from", async () => {
      const s = await setup();
      const copy = await soldCopy(s, [{ side: "front", token: tok("d") }]);
      await order(s, {
        orderNo: "P-4", status: "READY_TO_SHIP", orderDate: NOW,
        items: [
          { cardId: s.fx.gooden1, problem: "unmatched", from: [copy] },
          { cardId: s.fx.gooden1, problem: "linkMismatch", from: [copy] },
          { from: [copy], listed: { title: "A card" } },
        ],
      });
      const lines = (await s.me.query(api.dashboard.sales, {})).orders[0].lines;
      expect(lines).toHaveLength(3);
      for (const l of lines) expect(l).not.toHaveProperty("photo");
    });

    test("a back-only first copy and a front on the second: the front wins, as cardPhotos picks", async () => {
      const s = await setup();
      const backOnly = await soldCopy(s, [{ side: "back", token: tok("e") }]);
      const withFront = await soldCopy(s, [{ side: "front", token: tok("f") }]);
      await order(s, { orderNo: "P-5", status: "READY_TO_SHIP", orderDate: NOW, items: [{ cardId: s.fx.gooden1, quantity: 2, from: [backOnly, withFront] }] });
      const photo = (await s.me.query(api.dashboard.sales, {})).orders[0].lines[0].photo;
      expect(photo?.front?.thumbUrl).toMatch(/\/copy-photo\/f{32}\/thumb$/);
      expect(photo?.back).toBeUndefined();
    });

    test("only back photos: the first copy with a back", async () => {
      const s = await setup();
      const none = await soldCopy(s, []);
      const first = await soldCopy(s, [{ side: "back", token: tok("g") }]);
      const second = await soldCopy(s, [{ side: "back", token: tok("h") }]);
      await order(s, { orderNo: "P-6", status: "READY_TO_SHIP", orderDate: NOW, items: [{ cardId: s.fx.gooden1, quantity: 3, from: [none, first, second] }] });
      const photo = (await s.me.query(api.dashboard.sales, {})).orders[0].lines[0].photo;
      expect(photo?.front).toBeUndefined();
      expect(photo?.back?.thumbUrl).toMatch(/\/copy-photo\/g{32}\/thumb$/);
    });

    test(`only the first MAX_PICK_FROM (${MAX_PICK_FROM}) copies are read: a photo on the last of them shows, one past it does not`, async () => {
      const s = await setup();
      const bare = [];
      for (let i = 0; i < MAX_PICK_FROM; i++) bare.push(await soldCopy(s, []));
      const photographed = await soldCopy(s, [{ side: "front", token: tok("a") }]);
      await order(s, {
        orderNo: "P-7", status: "READY_TO_SHIP", orderDate: NOW,
        items: [
          { cardId: s.fx.gooden1, from: [...bare.slice(1), photographed] },
          { cardId: s.fx.gooden1, from: [...bare, photographed] },
        ],
      });
      const [last, past] = (await s.me.query(api.dashboard.sales, {})).orders[0].lines;
      expect(last.photo?.front).toBeDefined();
      expect(past).not.toHaveProperty("photo");
    });
  });

  test(`at most SALES_SHOWN (${SALES_SHOWN}) orders, the newest, with more said`, async () => {
    const s = await setup();
    for (let i = 0; i < SALES_SHOWN + 2; i++) {
      await order(s, { orderNo: `B-${i}`, status: "READY_TO_SHIP", orderDate: NOW - i * DAY });
    }
    const out = await s.me.query(api.dashboard.sales, {});
    expect(out.orders.map((o) => o.orderNo)).toEqual(Array.from({ length: SALES_SHOWN }, (_, i) => `B-${i}`));
    expect(out.more).toBe(true);
  });
});


// ───────────────────────────────────────────────────────────────────────────
// Review round 4: lines written before the stamps, New Listings, sync status
// ───────────────────────────────────────────────────────────────────────────

describe("salesTotals (NEO-853)", () => {
  const HOUR = 3_600_000;
  type Platform = "bsc" | "ebay" | "myslabs" | "inPerson";
  let n = 0;
  /** One stored order; `items` are [priceCents, quantity] pairs. */
  function order(
    s: S,
    o: {
      platform?: Platform;
      status?: string;
      orderDate: number;
      items?: Array<[number, number]>;
      ownerId?: string;
      totals?: { subtotalCents?: number; shippingCents?: number; feesCents?: number; netCents?: number; totalCents?: number };
      inPerson?: { listCents: number };
    },
  ) {
    n += 1;
    return s.t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: o.ownerId ?? ME.subject,
        platform: o.platform ?? "bsc",
        orderId: `tot-${n}`,
        orderNo: `T-${n}`,
        orderDate: o.orderDate,
        status: o.status ?? "SHIPPED",
        totals: o.totals ?? {},
        items: (o.items ?? [[100, 1]]).map(([priceCents, quantity], i) => ({
          platformCardId: `p${i}`,
          condition: "NM",
          quantity,
          priceCents,
          applied: true,
        })),
        ...(o.inPerson ? { inPerson: { method: "cash" as const, listCents: o.inPerson.listCents } } : {}),
        firstSeenAt: o.orderDate,
        lastUpdated: o.orderDate,
      }),
    );
  }
  const none = { cents: 0, orders: 0, more: false };

  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.dashboard.salesTotals, {})).rejects.toThrow(/Not authenticated/);
  });

  test("an account with no orders: zeros, never an error", async () => {
    const s = await setup();
    expect(await s.me.query(api.dashboard.salesTotals, { dayStartMs: Date.now() - 3 * HOUR })).toEqual({ today: none, week: none });
  });

  test("today is since the viewer's midnight, the week the rolling 7 days; each sums price x quantity in integer cents", async () => {
    const s = await setup();
    const now = Date.now();
    const dayStart = now - 6 * HOUR;
    await order(s, { orderDate: now - HOUR, items: [[250, 2], [199, 1]] }); // 699, today
    await order(s, { orderDate: dayStart, items: [[1000, 1]] }); // the instant of midnight is today
    await order(s, { orderDate: dayStart - 1, items: [[500, 3]] }); // yesterday, in the week
    await order(s, { orderDate: now - 6 * DAY - 23 * HOUR, items: [[7, 1]] }); // inside the 7 days
    await order(s, { orderDate: now - 7 * DAY - HOUR, items: [[9999, 1]] }); // outside
    expect(await s.me.query(api.dashboard.salesTotals, { dayStartMs: dayStart })).toEqual({
      today: { cents: 1699, orders: 2, more: false },
      week: { cents: 1699 + 1500 + 7, orders: 4, more: false },
    });
  });

  test("a sale counts whatever its platform, shipped or not; a cancelled one, and a status NB does not know, do not", async () => {
    const s = await setup();
    const at = Date.now() - HOUR;
    await order(s, { platform: "bsc", status: "READY_TO_SHIP", orderDate: at, items: [[100, 1]] });
    await order(s, { platform: "bsc", status: "SHIPPED", orderDate: at, items: [[200, 1]] });
    await order(s, { platform: "bsc", status: "CANCELLED", orderDate: at, items: [[400, 1]] });
    await order(s, { platform: "ebay", status: "FULFILLED", orderDate: at, items: [[800, 1]] });
    await order(s, { platform: "ebay", status: "FULLY_REFUNDED", orderDate: at, items: [[1600, 1]] });
    await order(s, { platform: "ebay", status: "PENDING", orderDate: at, items: [[3200, 1]] }); // not a status NB knows
    await order(s, { platform: "myslabs", status: "PAID", orderDate: at, items: [[6400, 1]] });
    const out = await s.me.query(api.dashboard.salesTotals, { dayStartMs: Date.now() - 3 * HOUR });
    expect(out.today).toEqual({ cents: 100 + 200 + 800 + 6400, orders: 4, more: false });
    expect(out.week).toEqual(out.today);
  });

  test("an in-person sale counts only once confirmed, and at what the buyer paid, not the list price", async () => {
    const s = await setup();
    const at = Date.now() - HOUR;
    // A confirmed sale after an accepted offer: the items carry the agreed price (the list was $20).
    await order(s, {
      platform: "inPerson",
      status: "PAID",
      orderDate: at,
      items: [[1500, 1]],
      totals: { subtotalCents: 1500, totalCents: 1500 },
      inPerson: { listCents: 2000 },
    });
    // Waiting for the seller to confirm: no sale yet.
    await order(s, { platform: "inPerson", status: "PENDING", orderDate: at, items: [[4000, 1]], inPerson: { listCents: 4000 } });
    const out = await s.me.query(api.dashboard.salesTotals, { dayStartMs: Date.now() - 3 * HOUR });
    expect(out.today).toEqual({ cents: 1500, orders: 1, more: false });
  });

  test("the amount is the cards: shipping, fees and the net on the order are never in it", async () => {
    const s = await setup();
    await order(s, {
      orderDate: Date.now() - HOUR,
      items: [[1000, 2]],
      totals: { subtotalCents: 2000, shippingCents: 500, feesCents: 300, netCents: 1700, totalCents: 2500 },
    });
    expect((await s.me.query(api.dashboard.salesTotals, {})).week).toEqual({ cents: 2000, orders: 1, more: false });
  });

  test("another collector's orders are theirs", async () => {
    const s = await setup();
    await order(s, { ownerId: THEM.subject, orderDate: Date.now() - HOUR, items: [[5000, 1]] });
    await order(s, { orderDate: Date.now() - HOUR, items: [[100, 1]] });
    expect(await s.me.query(api.dashboard.salesTotals, { dayStartMs: Date.now() - 3 * HOUR })).toEqual({
      today: { cents: 100, orders: 1, more: false },
      week: { cents: 100, orders: 1, more: false },
    });
    expect((await s.them.query(api.dashboard.salesTotals, {})).week.cents).toBe(5000);
  });

  test("a start of day that is absent or not credible loses only today: the week is the server's own 7 days", async () => {
    const s = await setup();
    const now = Date.now();
    await order(s, { orderDate: now - HOUR, items: [[100, 1]] });
    await order(s, { orderDate: now - 3 * DAY, items: [[300, 1]] });
    await order(s, { orderDate: now - 20 * DAY, items: [[900, 1]] });
    const week = { cents: 400, orders: 2, more: false };
    for (const bad of [undefined, 0, -5, now - 5 * DAY, now + 5 * HOUR, Number.NaN, Number.POSITIVE_INFINITY]) {
      const out = await s.me.query(api.dashboard.salesTotals, bad === undefined ? {} : { dayStartMs: bad });
      expect(out).toEqual({ today: none, week });
    }
  });

  test("it reads a bounded number of orders, newest first, and says when the count is a floor", async () => {
    const s = await setup();
    const now = Date.now();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < SALES_TOTALS_SCAN + 1; i++) {
        await ctx.db.insert("marketplaceSales", {
          ownerId: ME.subject,
          platform: "bsc",
          orderId: `bulk-${i}`,
          orderNo: `B-${i}`,
          orderDate: now - 60_000 - i,
          status: "SHIPPED",
          totals: {},
          items: [{ platformCardId: "p", condition: "NM", quantity: 1, priceCents: 100, applied: true }],
          firstSeenAt: now,
          lastUpdated: now,
        });
      }
    });
    const out = await s.me.query(api.dashboard.salesTotals, { dayStartMs: now - 3 * HOUR });
    expect(out.week).toEqual({ cents: SALES_TOTALS_SCAN * 100, orders: SALES_TOTALS_SCAN, more: true });
    // All of the newest ones are today's, so today is a floor too.
    expect(out.today).toEqual({ cents: SALES_TOTALS_SCAN * 100, orders: SALES_TOTALS_SCAN, more: true });
  });

  test("a full scan that reaches back past today's start leaves today exact", async () => {
    const s = await setup();
    const now = Date.now();
    const dayStart = now - 3 * HOUR;
    await s.t.run(async (ctx) => {
      for (let i = 0; i < SALES_TOTALS_SCAN + 1; i++) {
        await ctx.db.insert("marketplaceSales", {
          ownerId: ME.subject,
          platform: "bsc",
          orderId: `old-${i}`,
          orderNo: `O-${i}`,
          // two today, the rest earlier in the week
          orderDate: i < 2 ? now - (i + 1) * 60_000 : now - 2 * DAY - i,
          status: "SHIPPED",
          totals: {},
          items: [{ platformCardId: "p", condition: "NM", quantity: 1, priceCents: 100, applied: true }],
          firstSeenAt: now,
          lastUpdated: now,
        });
      }
    });
    const out = await s.me.query(api.dashboard.salesTotals, { dayStartMs: dayStart });
    expect(out.today).toEqual({ cents: 200, orders: 2, more: false });
    expect(out.week.more).toBe(true);
  });
});

describe("legacyStampOf", () => {
  const MARK = FILED_ONLY_ERA_END + 30 * DAY;

  test("nothing reads as legacy before the dashboard has opened under the stamps, nor a line written since", () => {
    expect(legacyStampOf({ _creationTime: 100 }, undefined)).toBeNull();
    expect(legacyStampOf({ _creationTime: MARK }, MARK)).toBeNull();
    expect(legacyStampOf({ _creationTime: MARK + 1 }, MARK)).toBeNull();
  });

  test("a line never filed (production's legacy lines) counts by when it was written", () => {
    expect(legacyStampOf({ _creationTime: MARK - DAY }, MARK)).toBe(MARK - DAY);
  });

  test("filed-only era: filed in the same write counts; filed later (moved in) never", () => {
    const at = FILED_ONLY_ERA_END - DAY;
    expect(legacyStampOf({ _creationTime: at, filedAt: at + 3 }, MARK)).toBe(at);
    expect(legacyStampOf({ _creationTime: at, filedAt: at + STAMP_SLACK_MS + 1 }, MARK)).toBeNull();
  });

  test("written after that era, a filed line with no stamp was moved in, however soon: never legacy", () => {
    const at = FILED_ONLY_ERA_END + DAY;
    expect(legacyStampOf({ _creationTime: at, filedAt: at }, MARK)).toBeNull();
    expect(legacyStampOf({ _creationTime: at, filedAt: at + 1 }, MARK)).toBeNull();
  });
});

describe("mergeStamped", () => {
  test("newest first across both reads, cut at the cap, and the cut is said", () => {
    const out = mergeStamped([{ at: 5 }, { at: 1 }], [{ at: 3 }], 2, false);
    expect(out).toEqual({ lines: [{ at: 5 }, { at: 3 }], truncated: true });
    expect(mergeStamped([{ at: 1 }], [], 2, false).truncated).toBe(false);
    expect(mergeStamped([{ at: 1 }], [], 2, true).truncated).toBe(true);
  });
});

describe("syncOutcome", () => {
  const NOW = 1_800_000_000_000;
  const record = (over: Partial<Parameters<typeof syncOutcome>[0]> = {}) => ({
    status: "idle" as const,
    problems: [],
    ...over,
  });

  test("an error, then a later clean run: self-corrected, nothing to show", () => {
    // The record is the last run's summary: a clean run after a failure leaves it idle.
    expect(syncOutcome(record({ status: "idle", lastError: "old failure" }), NOW)).toEqual({ failed: false, heldBack: 0 });
  });

  test("a clean run, then a later error: shown", () => {
    expect(syncOutcome(record({ status: "error", lastError: "BuySportsCards didn't answer." }), NOW)).toEqual({
      failed: true,
      heldBack: 0,
    });
  });

  test("a run going now is not a failure; one that died holding an error is", () => {
    expect(syncOutcome(record({ status: "running", leaseExpiresAt: NOW + 1000, lastError: "x" }), NOW).failed).toBe(false);
    expect(syncOutcome(record({ status: "running", leaseExpiresAt: NOW - 1, lastError: "x" }), NOW).failed).toBe(true);
    expect(syncOutcome(record({ status: "running", leaseExpiresAt: NOW - 1 }), NOW).failed).toBe(false);
  });

  test("cards the last run held back are counted, the stored total when it was capped", () => {
    const problems = [{ cardId: undefined, reason: "noPrice" as const }];
    expect(syncOutcome(record({ problems }), NOW).heldBack).toBe(1);
    expect(syncOutcome(record({ problems, problemsTotal: 250 }), NOW).heldBack).toBe(250);
  });
});

describe("stamps before the dashboard opened, and moves into and out of a box", () => {
  // Driven on Date (convex-test stamps `_creationTime` from it), past the filed-only era.
  const BASE = Math.max(Date.now(), FILED_ONLY_ERA_END) + 365 * DAY;
  afterEach(() => vi.useRealTimers());
  async function at(ms: number) {
    vi.setSystemTime(ms);
  }
  async function fakeSetup() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BASE);
    return setup();
  }
  const pulls = async (s: S, sinceMs: number) =>
    (await s.me.query(api.dashboard.freshPulls, { sinceMs })).lines.map((l) => ({ home: l.homeId, card: l.cardId, at: l.addedAt }));
  const listings = async (s: S, sinceMs: number) => (await s.me.query(api.dashboard.newListings, { sinceMs })).lines;
  const rowOf = (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.get(id));
  const legacyLine = (
    s: S,
    o: { homeId: Id<"collectionContainers">; cardId?: Id<"cardChecklist">; ownerId?: string; filedAt?: number; quantity?: number },
  ) =>
    s.t.run((ctx) =>
      ctx.db.insert("collectionCopies", {
        ownerId: o.ownerId ?? ME.subject,
        cardId: o.cardId ?? s.fx.gooden1,
        variantId: s.fx.baseId,
        setId: s.fx.setId,
        homeId: o.homeId,
        quantity: o.quantity ?? 1,
        lastUpdated: 0,
        ...(o.filedAt !== undefined ? { filedAt: o.filedAt } : {}),
      }),
    );

  test("cards added before the stamps are Fresh Pulls by when they were written, once the dashboard has opened; never a box's, a moved-in line, another collector's, or a line written since", async () => {
    const s = await fakeSetup();
    const windowStart = BASE + 500;
    const variations = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Variations", lastUpdated: 0 }),
    );
    // Written before the window: too old to be fresh. (The window starts after it: convex-test keeps `_creationTime` rising.)
    await at(BASE + 100);
    await legacyLine(s, { homeId: variations, cardId: s.fx.gold1 });
    await at(BASE + 1000);
    const pull = await legacyLine(s, { homeId: variations });
    await at(BASE + 2000);
    await legacyLine(s, { homeId: s.homes.box, cardId: s.fx.strawberry2 });
    // Moved in after it was written (filed later): a move, never a pull.
    await at(BASE + 3000);
    await legacyLine(s, { homeId: s.homes.main, cardId: s.fx.futureStar, filedAt: BASE + 3000 + 10 * 60_000 });
    await legacyLine(s, { homeId: s.homes.theirMain, ownerId: THEM.subject });

    // Not until the dashboard opens under the stamps: until then nothing is read as legacy.
    await at(BASE + 4000);
    expect(await pulls(s, windowStart)).toEqual([]);
    await s.me.mutation(api.dashboard.markVisit, {});
    const written = (await rowOf(s, pull))!._creationTime;
    expect(await pulls(s, windowStart)).toEqual([{ home: variations, card: s.fx.gooden1, at: written }]);
    // A window starting after it leaves it out.
    expect(await pulls(s, written)).toEqual([]);

    // A later open does not move the moment the stamps started.
    await at(BASE + 2 * VISIT_GAP_MS);
    await s.me.mutation(api.dashboard.markVisit, {});
    // A line with no stamp written since (an undo's put-back) is never a pull.
    const added = await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2 });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: added.copyId });
    await s.me.mutation(api.collection.restoreCopy, { cardId: removed.cardId, details: removed.details });
    expect(await pulls(s, windowStart)).toEqual([{ home: variations, card: s.fx.gooden1, at: written }]);
  });

  test("Sell drops `addedAt` and stamps `listedAt`; Take off sale drops `listedAt` and is no pull, even with the legacy read on", async () => {
    const s = await fakeSetup();
    await s.me.mutation(api.dashboard.markVisit, {});
    await at(BASE + 1000);
    const added = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    expect((await rowOf(s, added.copyId))!.addedAt).toBe(BASE + 1000);
    await at(BASE + 2000);
    await s.me.mutation(api.collection.moveCopy, { copyId: added.copyId, toHomeId: s.homes.box });
    const boxed = (await rowOf(s, added.copyId))!;
    expect(boxed.addedAt).toBeUndefined();
    expect(boxed.listedAt).toBe(BASE + 2000);
    expect(await pulls(s, 0)).toEqual([]);
    expect((await listings(s, 0)).map((l) => l.id)).toEqual([added.copyId]);

    await at(BASE + 3000);
    await s.me.mutation(api.collection.moveCopy, { copyId: added.copyId, toHomeId: s.homes.main });
    const back = (await rowOf(s, added.copyId))!;
    expect(back.addedAt).toBeUndefined();
    expect(back.listedAt).toBeUndefined();
    expect(await pulls(s, 0)).toEqual([]);
    expect(await listings(s, 0)).toEqual([]);
  });

  test("the same with the dashboard opened after the moves: a line written then moved in still never reads as legacy", async () => {
    const s = await fakeSetup();
    const added = await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    await at(BASE + 1);
    await s.me.mutation(api.collection.moveCopy, { copyId: added.copyId, toHomeId: s.homes.box });
    await at(BASE + 2);
    await s.me.mutation(api.collection.moveCopy, { copyId: added.copyId, toHomeId: s.homes.main });
    await at(BASE + 3);
    await s.me.mutation(api.dashboard.markVisit, {});
    expect(await pulls(s, 0)).toEqual([]);
    expect(await listings(s, 0)).toEqual([]);
  });

  test("New Listings: an add into a box, a box raise and a Sell, newest first, each with its quantity and NB price", async () => {
    const s = await fakeSetup();
    const show = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Show box", lastUpdated: 0 }),
    );
    // No price at all: null. The common price for the variant fills a line with none of its own.
    await at(BASE + 1000);
    const plain = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 3, homeId: s.homes.box },
    });
    await at(BASE + 2000);
    await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.fx.gold1, boxId: show, quantity: 2 });
    await at(BASE + 3000);
    const binderCopy = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { quantity: 1, minPriceCents: 450 },
    });
    await at(BASE + 4000);
    await s.me.mutation(api.collection.moveCopy, { copyId: binderCopy.copyId, toHomeId: show });
    // Another collector's box lines are theirs.
    const theirBox = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: THEM.subject, kind: "box", name: "Theirs", lastUpdated: 0 }),
    );
    await s.them.mutation(api.collection.addHave, { cardId: s.fx.gooden1, homeId: theirBox });
    // NEO-844: the adds needed the common price; with it gone, a line with no price of its own reads null.
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
    });

    const before = await listings(s, BASE);
    expect(before.map((l) => [l.cardId, l.quantity, l.priceCents, l.listedAt])).toEqual([
      [s.fx.strawberry2, 1, 450, BASE + 4000],
      [s.fx.gold1, 2, null, BASE + 2000],
      [s.fx.gooden1, 3, null, BASE + 1000],
    ]);
    expect(before[2].id).toBe(plain.copyId);

    await s.t.run((ctx) =>
      ctx.db.insert("variantCommonPrices", { ownerId: ME.subject, variantId: s.fx.baseId, priceCents: 125, lastUpdated: 0 }),
    );
    const priced = await listings(s, BASE);
    expect(priced.find((l) => l.cardId === s.fx.gooden1)?.priceCents).toBe(125);
    // The Gold Refractor is another variant: no common price for it.
    expect(priced.find((l) => l.cardId === s.fx.gold1)?.priceCents).toBeNull();
    // The window: only what landed after `sinceMs`.
    expect((await listings(s, BASE + 2500)).map((l) => l.cardId)).toEqual([s.fx.strawberry2]);
  });

  test("a move between boxes carries `listedAt` (a split part too); emptying a box into Unsorted keeps it", async () => {
    const s = await fakeSetup();
    const show = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Show box", lastUpdated: 0 }),
    );
    await at(BASE + 1000);
    const line = await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 3, homeId: show } });
    await at(BASE + 5000);
    const part = await s.me.mutation(api.collection.moveCopy, { copyId: line.copyId, toHomeId: s.homes.box, quantity: 1 });
    expect(part.split).toBe(true);
    expect((await rowOf(s, part.copyId))!.listedAt).toBe(BASE + 1000);
    await at(BASE + 6000);
    await s.me.mutation(api.collectionContainers.empty, { containerId: show });
    const rows = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.gooden1))
        .collect(),
    );
    expect(rows.map((r) => [r.homeId, r.listedAt])).toEqual(rows.map(() => [s.homes.box, BASE + 1000]));
  });

  test("New Listings reads box lines written before the stamps by `_creationTime`, never a binder's", async () => {
    const s = await fakeSetup();
    await at(BASE + 1000);
    const boxed = await legacyLine(s, { homeId: s.homes.box, quantity: 4 });
    await legacyLine(s, { homeId: s.homes.main, cardId: s.fx.strawberry2 });
    await at(BASE + 2000);
    expect(await listings(s, BASE)).toEqual([]);
    await s.me.mutation(api.dashboard.markVisit, {});
    const out = await listings(s, BASE);
    expect(out.map((l) => [l.id, l.quantity, l.listedAt])).toEqual([[boxed, 4, (await rowOf(s, boxed))!._creationTime]]);
  });

  test("refuses a signed-out caller", async () => {
    const s = await fakeSetup();
    await expect(s.t.query(api.dashboard.newListings, { sinceMs: 0 })).rejects.toThrow(/Not authenticated/);
  });
});

describe("syncAlerts", () => {
  const NOW = Date.now();
  function outbox(s: S, platform: "bsc" | "ebay", n: number, ownerId = ME.subject) {
    return s.t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        await ctx.db.insert("listingOutbox", { ownerId, platform, cardId: s.fx.gooden1, variantId: s.fx.baseId, seq: i, changedAt: NOW - i });
      }
    });
  }
  function record(
    s: S,
    o: {
      platform?: "bsc" | "ebay" | "myslabs";
      variantId?: Id<"selectorOptions">;
      status: "idle" | "running" | "error";
      lastRunAt: number;
      lastSuccessAt?: number;
      lastError?: string;
      problems?: Array<{
        cardId?: Id<"cardChecklist">;
        copyId?: Id<"collectionCopies">;
        reason: "noPrice" | "noPhoto" | "noLink" | "rejected" | "noCondition";
        detail?: string;
        stillUp?: true;
      }>;
      problemsTotal?: number;
      ownerId?: string;
    },
  ) {
    return s.t.run((ctx) =>
      ctx.db.insert("marketplaceListingSyncs", {
        ownerId: o.ownerId ?? ME.subject,
        variantId: o.variantId ?? s.fx.baseId,
        platform: o.platform ?? "bsc",
        status: o.status,
        lastRunAt: o.lastRunAt,
        ...(o.lastSuccessAt !== undefined ? { lastSuccessAt: o.lastSuccessAt } : {}),
        ...(o.lastError !== undefined ? { lastError: o.lastError } : {}),
        problems: o.problems ?? [],
        ...(o.problemsTotal !== undefined ? { problemsTotal: o.problemsTotal } : {}),
        conditionsPushed: [],
        lastUpdated: o.lastRunAt,
      }),
    );
  }

  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.dashboard.syncAlerts, {})).rejects.toThrow(/Not authenticated/);
  });

  test("nothing pending and nothing failing: empty (the widget stays hidden)", async () => {
    const s = await setup();
    // A set whose last run was clean, after an earlier failure: it self-corrected.
    await record(s, { status: "idle", lastRunAt: NOW, lastSuccessAt: NOW, lastError: "an earlier failure" });
    expect(await s.me.query(api.dashboard.syncAlerts, {})).toEqual({ pending: [], sets: [], more: false });
  });

  test("pending: the cards waiting per platform; another collector's are theirs", async () => {
    const s = await setup();
    await outbox(s, "bsc", 3);
    await outbox(s, "ebay", 1);
    await outbox(s, "bsc", 5, THEM.subject);
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.pending).toEqual([
      { platform: "bsc", cards: 3, more: false },
      { platform: "ebay", cards: 1, more: false },
    ]);
    expect(out.sets).toEqual([]);
  });

  test("a later failure shows with NB's sentence; held-back cards show by name (up to SYNC_CARDS_NAMED) and count; sets holding cards back first", async () => {
    const s = await setup();
    await record(s, {
      platform: "bsc",
      status: "error",
      // The newer run: still after the set that holds cards back.
      lastRunAt: NOW + 1000,
      lastSuccessAt: NOW - DAY,
      lastError: "BuySportsCards didn't answer. NB tries again on the next sync.",
    });
    await record(s, {
      platform: "ebay",
      variantId: s.fx.goldId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [
        { cardId: s.fx.gold1, reason: "noPrice" },
        { reason: "noLink" },
        { cardId: s.fx.gold1, reason: "rejected", detail: "Too blurry" },
        // Each in words of its own: repeats of one hold are one (NEO-973).
        ...Array.from({ length: SYNC_CARDS_NAMED + 2 }, (_, i) => ({ cardId: s.fx.gold1, reason: "noPrice" as const, detail: `d${i}` })),
      ],
      problemsTotal: SYNC_CARDS_NAMED + 40,
    });
    await record(s, { status: "error", lastRunAt: NOW, lastError: "theirs", ownerId: THEM.subject });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    // NEO-759: both sets have an error (a failed run; a card only the crew can fix), newest run first.
    expect(out.sets.map((x) => [x.platform, x.failed, x.heldBack])).toEqual([
      ["bsc", true, 0],
      ["ebay", false, SYNC_CARDS_NAMED + 40],
    ]);
    expect(out.sets[0].message).toBe("BuySportsCards didn't answer. NB tries again on the next sync.");
    expect(out.sets[1].message).toBeUndefined();
    expect(out.sets[1].cards).toHaveLength(SYNC_CARDS_NAMED);
    // The reportable card is named first, ahead of the seller-fix holds stored before it.
    expect(out.sets[1].cards[0]).toEqual({ cardId: s.fx.gold1, reason: "rejected", detail: "Too blurry" });
    expect(typeof out.sets[0].setLabel).toBe("string");
  });

  test("NEO-973: two copies of one card held for one reason are one held-back card; another reason is its own", async () => {
    const s = await setup();
    const copy = () => line(s, s.fx.gooden1, s.fx.baseId, { homeId: s.homes.box, lastUpdated: NOW });
    const [a, b] = [await copy(), await copy()];
    await record(s, {
      platform: "ebay",
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [
        { cardId: s.fx.gooden1, copyId: a, reason: "noPhoto" },
        { cardId: s.fx.gooden1, copyId: b, reason: "noPhoto" },
        { cardId: s.fx.gooden1, copyId: b, reason: "noPrice" },
        { cardId: s.fx.gold1, reason: "noPhoto" },
      ],
      problemsTotal: 4,
    });
    const [set] = (await s.me.query(api.dashboard.syncAlerts, {})).sets;
    expect(set.heldBack).toBe(3);
    expect(set.cards).toEqual([
      { cardId: s.fx.gooden1, reason: "noPhoto" },
      { cardId: s.fx.gooden1, reason: "noPrice" },
      { cardId: s.fx.gold1, reason: "noPhoto" },
    ]);
  });

  test("NEO-803: a MySlabs noPrice stored by an older run is neither counted nor named; BSC and eBay noPrice stay", async () => {
    const s = await setup();
    const problems = [
      { cardId: s.fx.gooden1, reason: "noPrice" as const },
      { cardId: s.fx.gold1, reason: "noPrice" as const },
    ];
    await record(s, { platform: "myslabs", variantId: s.fx.baseId, status: "idle", lastRunAt: NOW, lastSuccessAt: NOW, problems });
    await record(s, { platform: "bsc", variantId: s.fx.baseId, status: "idle", lastRunAt: NOW - 1, lastSuccessAt: NOW - 1, problems });
    // A MySlabs set holding a noPrice and a may-be-listed hold keeps only the second.
    await record(s, {
      platform: "myslabs",
      variantId: s.fx.goldId,
      status: "idle",
      lastRunAt: NOW - 2,
      lastSuccessAt: NOW - 2,
      problems: [
        { cardId: s.fx.gooden1, reason: "noPrice" },
        { cardId: s.fx.gold1, reason: "noCondition" },
      ],
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets.map((x) => [x.platform, x.variantId, x.heldBack, x.cards.map((c) => c.reason)])).toEqual([
      ["bsc", s.fx.baseId, 2, ["noPrice", "noPrice"]],
      ["myslabs", s.fx.goldId, 1, ["noCondition"]],
    ]);
  });

  test("NEO-982: a stuck listing's line is left to the stuck listings: not counted or named; the set's other holds stay", async () => {
    const s = await setup();
    await record(s, {
      platform: "ebay",
      variantId: s.fx.baseId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [{ cardId: s.fx.gooden1, reason: "rejected", detail: "no", stillUp: true }],
      problemsTotal: 1,
    });
    await record(s, {
      platform: "ebay",
      variantId: s.fx.goldId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [
        { cardId: s.fx.gold1, reason: "rejected", detail: "no", stillUp: true },
        { cardId: s.fx.gold1, reason: "noCondition" },
      ],
      problemsTotal: 2,
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets.map((x) => [x.variantId, x.heldBack, x.cards.map((c) => c.reason)])).toEqual([
      [s.fx.goldId, 1, ["noCondition"]],
    ]);
    // Inventory's Sync status still has both refused lines.
    const status = await s.me.query(api.listingSync.syncStatus, {});
    const ebay = status.platforms.find((p) => p.platform === "ebay")!;
    const rejected = ebay.sets
      .flatMap((x) => x.problems.filter((p) => p.reason === "rejected").map((p) => [x.variantId, p.cardId, p.detail]))
      .sort();
    expect(rejected).toEqual(
      [
        [s.fx.baseId, s.fx.gooden1, "no"],
        [s.fx.goldId, s.fx.gold1, "no"],
      ].sort(),
    );
  });

  test("NEO-982: a set's full held list keeps the stuck lines unless asked to leave them out", async () => {
    const s = await setup();
    await record(s, {
      platform: "ebay",
      variantId: s.fx.goldId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [
        { cardId: s.fx.gold1, reason: "rejected", detail: "no", stillUp: true },
        { cardId: s.fx.gooden1, reason: "noCondition" },
      ],
      problemsTotal: 2,
    });
    const read = async (omitStillUp?: boolean) => {
      const out = await s.me.query(api.listingSync.syncSetProblems, {
        variantId: s.fx.goldId,
        platform: "ebay",
        ...(omitStillUp === undefined ? {} : { omitStillUp }),
      });
      return [out.problemsTotal, out.problems.map((p) => p.reason).sort()];
    };
    expect(await read()).toEqual([2, ["noCondition", "rejected"]]);
    expect(await read(false)).toEqual([2, ["noCondition", "rejected"]]);
    expect(await read(true)).toEqual([1, ["noCondition"]]);
  });

  test("NEO-809: a BSC record holding only priceTooHigh is not alerted", async () => {
    const s = await setup();
    await record(s, {
      platform: "bsc",
      variantId: s.fx.baseId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [{ cardId: s.fx.gooden1, reason: "priceTooHigh" }],
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets).toEqual([]);
  });

  test("NEO-809: dashboard ignores a stored eBay priceTooHigh", async () => {
    const s = await setup();
    await record(s, {
      platform: "ebay",
      variantId: s.fx.baseId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [{ cardId: s.fx.gooden1, reason: "priceTooHigh" }],
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets).toEqual([]);
  });

  test("NEO-809: priceTooHigh beside a noPrice counts 1 and names only the noPrice", async () => {
    const s = await setup();
    await record(s, {
      platform: "bsc",
      variantId: s.fx.baseId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: [
        { cardId: s.fx.gooden1, reason: "priceTooHigh" },
        { cardId: s.fx.gold1, reason: "noPrice" },
      ],
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets.map((x) => [x.platform, x.heldBack, x.cards.map((c) => c.reason)])).toEqual([["bsc", 1, ["noPrice"]]]);
  });

  test("NEO-803: an old MySlabs record cut at the store cap counts only what it kept, never the unseen rest", async () => {
    const s = await setup();
    const noPrice = { cardId: s.fx.gooden1, reason: "noPrice" as const };
    // 305 holds, 200 stored, all retired: the 105 unseen are the same holds, so nothing is alerted.
    await record(s, {
      platform: "myslabs",
      variantId: s.fx.baseId,
      status: "idle",
      lastRunAt: NOW,
      lastSuccessAt: NOW,
      problems: Array.from({ length: 200 }, () => noPrice),
      problemsTotal: 305,
    });
    // One stored hold is still live: it counts 1, not 106.
    await record(s, {
      platform: "myslabs",
      variantId: s.fx.goldId,
      status: "idle",
      lastRunAt: NOW - 1,
      lastSuccessAt: NOW - 1,
      problems: [...Array.from({ length: 199 }, () => noPrice), { cardId: s.fx.gold1, reason: "noCondition" as const }],
      problemsTotal: 305,
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets.map((x) => [x.platform, x.variantId, x.heldBack, x.cards.map((c) => c.reason)])).toEqual([
      ["myslabs", s.fx.goldId, 1, ["noCondition"]],
    ]);
  });

  test("a held-back set is named with its brand, as its cards' listing titles do (NEO-464)", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.fx.setId, { value: "Chrome" }));
    await record(s, { platform: "ebay", variantId: s.fx.baseId, status: "idle", lastRunAt: NOW, lastSuccessAt: NOW, problems: [{ cardId: s.fx.gooden1, reason: "noPrice" }] });
    await record(s, { platform: "bsc", variantId: s.fx.goldId, status: "error", lastRunAt: NOW - 1, lastError: "theirs" });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    // Base reads as the set alone; any other variant after it. The failed run comes first (NEO-759).
    expect(out.sets.map((x) => x.setLabel)).toEqual(["2024 Topps Chrome Gold Refractor", "2024 Topps Chrome"]);
  });

  test("NEO-759: errors first, then seller-fix sets, newest first within each; informational holds go away", async () => {
    const s = await setup();
    const card = s.fx.gold1;
    // A seller-fix set, newest of all.
    await record(s, { platform: "bsc", variantId: s.fx.baseId, status: "idle", lastRunAt: NOW + 3000, problems: [{ cardId: card, reason: "noPrice" }] });
    // An error set (a reportable card), older.
    await record(s, { platform: "ebay", variantId: s.fx.baseId, status: "idle", lastRunAt: NOW + 1000, problems: [{ cardId: card, reason: "noLink" }] });
    // A failed set, newer than the error set above.
    await record(s, { platform: "bsc", variantId: s.fx.goldId, status: "error", lastRunAt: NOW + 2000, lastError: "It failed." });
    // Another seller-fix set, oldest.
    await record(s, { platform: "ebay", variantId: s.fx.goldId, status: "idle", lastRunAt: NOW, problems: [{ cardId: card, reason: "noCondition" }] });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets.map((x) => [x.platform, x.variantId, x.failed])).toEqual([
      ["bsc", s.fx.goldId, true],
      ["ebay", s.fx.baseId, false],
      ["bsc", s.fx.baseId, false],
      ["ebay", s.fx.goldId, false],
    ]);
  });

  test("NEO-759: graded and grader-not-taken are not returned; a set holding only those does not appear", async () => {
    const s = await setup();
    const card = s.fx.gold1;
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: ME.subject,
        variantId: s.fx.baseId,
        platform: "bsc",
        status: "idle",
        lastRunAt: NOW,
        problems: [
          { cardId: card, reason: "graded" },
          { cardId: card, reason: "graderNotTaken" },
        ],
        problemsTotal: 2,
        conditionsPushed: [],
        lastUpdated: NOW,
      });
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: ME.subject,
        variantId: s.fx.goldId,
        platform: "bsc",
        status: "idle",
        lastRunAt: NOW - 1,
        problems: [
          { cardId: card, reason: "graded" },
          { cardId: card, reason: "noPhoto" },
        ],
        problemsTotal: 2,
        conditionsPushed: [],
        lastUpdated: NOW,
      });
    });
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets).toHaveLength(1);
    expect(out.sets[0]).toMatchObject({ variantId: s.fx.goldId, heldBack: 1, cards: [{ cardId: card, reason: "noPhoto" }] });
  });

  test(`at most SYNC_ALERTS_SHOWN (${SYNC_ALERTS_SHOWN}) sets, with more said`, async () => {
    const s = await setup();
    for (let i = 0; i < SYNC_ALERTS_SHOWN + 1; i++) {
      await record(s, { status: "error", lastRunAt: NOW - i, lastError: `fail ${i}`, variantId: i % 2 ? s.fx.goldId : s.fx.baseId, platform: i % 2 ? "ebay" : "bsc" });
    }
    const out = await s.me.query(api.dashboard.syncAlerts, {});
    expect(out.sets).toHaveLength(SYNC_ALERTS_SHOWN);
    expect(out.more).toBe(true);
  });
});
