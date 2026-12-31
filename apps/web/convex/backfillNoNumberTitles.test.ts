/**
 * NEO-1075 — `backfillNoNumberTitles`: titles saved while a card with no number
 * still said "NNO". Pinned: the dry run writes nothing; each kind; a live card
 * is written only from an approved row that still matches; an unarmed call is
 * refused; a second run finds nothing; only a changed title is queued. Live is
 * any link filed under the card, and a distinct copy's own link wherever it is
 * filed. A cut flag an operator cleared stays cleared.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { insertTestCard } from "../lib/testing/card-row";
import {
  assessListingTitle,
  preNeo1075Inputs,
  preNeo1099Inputs,
  preNeo693Inputs,
  TIDY_UP_STEP_NUMBER,
  TIDY_UP_STEP_TEAM,
  type ListingCardInputs,
} from "./features/generateListing";
import { NO_TITLE_CUT, titleCutFields, type TitleCutFields } from "./features/listingInputs";
import { copyListingTitle } from "./lib/copyListingTitle";
import { listingInputsForStoredCard } from "./storedCardTitle";
import { teamRowFields } from "./lib/teamRow";
import { saysNoNumber } from "../lib/cards/card-number";
import { CONFIRM_TOKEN, ENV_FLAG, LINKS_PER_CARD, MAX_APPROVED_ROWS } from "./backfillNoNumberTitles";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

// convex-test ids are not Convex's own, which the eBay fold's SKUs check.
vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
});

/** Set to a card's id, planning that card throws: a page or a chunk that fails part way. */
const failOn = vi.hoisted(() => ({ cardId: null as string | null }));
vi.mock("./storedCardTitle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./storedCardTitle")>();
  const listingInputsForStoredCard: typeof actual.listingInputsForStoredCard = (ctx, card, ...rest) => {
    if (card._id === failOn.cardId) throw new Error("boom: too many documents read");
    return actual.listingInputsForStoredCard(ctx, card, ...rest);
  };
  return { ...actual, listingInputsForStoredCard };
});

type T = ReturnType<typeof convexTest>;
type Card = Doc<"cardChecklist">;
type Built = { title: string; cut: TitleCutFields };
const ARMED = { confirm: CONFIRM_TOKEN };
const OWNER = "collector_neo1075";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  failOn.cardId = null;
});

const says = (title: string) => title.split(" ").some(saysNoNumber);
const longName = (n: number) => "Aaron " + "J".padEnd(n, "u");

/** As production wrote a title before NEO-1075: the old cut rules, "#NNO" said. */
const beforeNeo1075 = (inputs: ListingCardInputs) => preNeo1075Inputs(preNeo1099Inputs(inputs));

/**
 * The cut facts of a build. `titleCutFields` reads today's step numbers, and the
 * cut list before NEO-1099 numbered a whole team 19 and the card number 20.
 */
function cutOf(inputs: ListingCardInputs, built: ReturnType<typeof assessListingTitle>): TitleCutFields {
  if (inputs.preNeo1099 !== true) return titleCutFields(inputs, built, built.title);
  const tidyUpSteps = built.tidyUpSteps.flatMap((step) =>
    step === 19 ? [TIDY_UP_STEP_TEAM] : step === 20 ? [TIDY_UP_STEP_NUMBER] : [],
  );
  return titleCutFields(inputs, { ...built, tidyUpSteps }, built.title);
}

/**
 * The shortest name length whose two builds (before NEO-1075, and the one the
 * pass rebuilds with: the same rules without NNO) satisfy `wanted`.
 */
function nameLengthWhere(
  inputs: ListingCardInputs,
  wanted: (old: Built, now: Built, named: ListingCardInputs) => boolean,
  nameOf: (n: number) => string = longName,
): number {
  for (let n = 1; n < 90; n += 1) {
    const name = nameOf(n);
    const named = { ...inputs, playerNames: [name], subjectName: name } as ListingCardInputs;
    const old = beforeNeo1075(named);
    const now = preNeo1099Inputs(named);
    const before = assessListingTitle(old);
    const after = assessListingTitle(now);
    if (
      wanted(
        { title: before.title, cut: cutOf(old, before) },
        { title: after.title, cut: cutOf(now, after) },
        named,
      )
    ) {
      return n;
    }
  }
  throw new Error("no name length makes this case");
}

/** Only the stored cut facts differ: the number was cut, so the title already lacks it. */
const onlyTheCutFacts = (old: Built, now: Built) =>
  old.title === now.title &&
  !says(old.title) &&
  old.cut.listingTitleCutReason?.cut.number === true &&
  now.cut.listingTitleCutReason?.cut.number !== true;

/** The rebuild takes more back than the number gave up, so much that a copy's "FOX" no longer fits it. */
const addOnLeavesNoRoom = (old: Built, now: Built) => {
  const withFox = (title: string) =>
    copyListingTitle({ title, sport: "Baseball", copy: { listingLabel: "FOX" }, hasOtherListing: false, max: 80 });
  const removed = old.title.split(" ").filter((w) => !saysNoNumber(w)).join(" ");
  return says(old.title) && withFox(now.title).length > 80 && withFox(removed).length <= 80;
};

type Titled = "old" | "now" | { typed: string };
type Base = { sport: Id<"selectorOptions">; leaf: Id<"selectorOptions">; teamId: Id<"teams"> };

/** A card titled as it was before NEO-1075 (`old`), today (`now`) or by hand. */
async function makeCard(
  ctx: MutationCtx,
  base: Base,
  sortOrder: number,
  name: string,
  title: Titled,
  extra: Partial<Card> = {},
) {
  const playerId = await ctx.db.insert("players", {
    name,
    nameNormalized: name.toLowerCase(),
    sportId: base.sport,
    lastUpdated: 1,
  });
  const id = await insertTestCard(ctx, {
    selectorOptionId: base.leaf,
    sportId: base.sport,
    cardNumber: "NNO",
    cardName: name,
    playerIds: [playerId],
    teamOnCardIds: [base.teamId],
    platformData: {},
    sortOrder,
    lastUpdated: 111,
    listingDescription: "A description naming NNO",
    stickerCaption: "A caption",
    ...extra,
  });
  if (typeof title === "object") {
    await ctx.db.patch(id, { listingTitle: title.typed });
    return { id, playerId };
  }
  const { inputs } = await listingInputsForStoredCard(ctx, (await ctx.db.get(id))!);
  const used = title === "old" ? beforeNeo1075(inputs) : inputs;
  const built = assessListingTitle(used);
  await ctx.db.patch(id, { listingTitle: built.title, ...cutOf(used, built) });
  return { id, playerId };
}

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await t.run(async (ctx) => {
    const row = async (level: Doc<"selectorOptions">["level"], value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Set A", brand);
    const leaf = await row("variantType", "Base", set);
    const teamId = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "New York", name: "Yankees" }),
      sportId: sport,
      lastUpdated: 1,
    });
    const base = { sport, leaf, teamId };
    let n = 0;
    const card = (nameLength: number, title: Titled, extra: Partial<Card> = {}) =>
      makeCard(ctx, base, ++n, longName(nameLength), title, extra);
    // One card's inputs, to find the name lengths the two tuned cases need.
    const probe = await card(5, "old");
    const template = (await listingInputsForStoredCard(ctx, (await ctx.db.get(probe.id))!)).inputs;
    await ctx.db.delete(probe.id);
    const ids = {
      /** Builder's own, "#NNO" printed; live on eBay. */
      live: (await card(5, "old")).id,
      /** The same, held by nobody listing it. */
      idle: (await card(6, "old")).id,
      typed: (await card(5, { typed: "My NNO words #NNO nno." })).id,
      /** Only the stored cut facts counted the number. */
      flag: (await card(nameLengthWhere(template, onlyTheCutFacts), "old")).id,
      /** A rebuild would bring a piece back, so only the word comes out. */
      addOn: (await card(nameLengthWhere(template, addOnLeavesNoRoom), "old")).id,
      current: (await card(7, "now")).id,
      numbered: (await card(5, { typed: "My #12 NNO words" }, { cardNumber: "12" })).id,
      blank: (await card(5, { typed: "NNO" })).id,
      unresolved: null as unknown as Id<"cardChecklist">,
    };
    const gone = await card(8, "old");
    await ctx.db.delete(gone.playerId);
    ids.unresolved = gone.id;

    for (const platform of ["ebay", "myslabs"] as const) {
      await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform, listingStartedAt: 1, lastUpdated: 1 });
    }
    const homeId = await ctx.db.insert("collectionContainers", { ownerId: OWNER, kind: "box", name: "Box", lastUpdated: 1 });
    const copy = async (cardId: Id<"cardChecklist">, more: Partial<Doc<"collectionCopies">> = {}) =>
      ctx.db.insert("collectionCopies", {
        ownerId: OWNER,
        cardId,
        variantId: leaf,
        setId: set,
        homeId,
        quantity: 1,
        condition: "Near Mint",
        lastUpdated: 1,
        ...more,
      });
    for (const id of [ids.live, ids.idle, ids.typed, ids.flag]) await copy(id);
    const addOnCopy = await copy(ids.addOn, { serialNumber: "A1", listingLabel: "FOX" });
    const link = await ctx.db.insert("marketplaceListingLinks", {
      ownerId: OWNER,
      platform: "ebay",
      cardId: ids.live,
      conditionCode: "NM",
      sku: "sku-live",
      status: "live",
      lastUpdated: 1,
    });
    return { ids, link, addOnCopy, base: { sport, leaf, teamId }, set, homeId, template };
  });
  return { t, fx };
}

const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id)) as Promise<Card>;
const allCards = (t: T) => t.run((ctx) => ctx.db.query("cardChecklist").collect());
const scheduled = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).map((s) => ({
      name: s.name,
      cardId: (s.args[0] as { cardId: Id<"cardChecklist"> }).cardId,
    })),
  );
const dry = (t: T) => t.action(internal.backfillNoNumberTitles.run, {});
type Fx = Awaited<ReturnType<typeof setup>>["fx"];
const addCard = (t: T, fx: Fx, name: string, title: Titled, extra: Partial<Card> = {}) =>
  t.run(async (ctx) => (await makeCard(ctx, fx.base, 100, name, title, extra)).id);
const addCopy = (t: T, fx: Fx, cardId: Id<"cardChecklist">, more: Partial<Doc<"collectionCopies">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: OWNER,
      cardId,
      variantId: fx.base.leaf,
      setId: fx.set,
      homeId: fx.homeId,
      quantity: 1,
      condition: "Near Mint",
      lastUpdated: 1,
      ...more,
    }),
  );
const addEbayLink = (
  t: T,
  cardId: Id<"cardChecklist">,
  sku: string,
  status: "draft" | "live" | "ended" = "live",
) =>
  t.run((ctx) =>
    ctx.db.insert("marketplaceListingLinks", {
      ownerId: OWNER,
      platform: "ebay",
      cardId,
      conditionCode: "NM",
      sku,
      status,
      lastUpdated: 1,
    }),
  );
const liveRow = async (t: T, cardId: Id<"cardChecklist">) =>
  (await dry(t)).rows.find((r) => r.cardId === cardId)?.live;
const applyArmed = (t: T, rows: Array<{ cardId: Id<"cardChecklist">; before: string; after: string }>) =>
  t.action(internal.backfillNoNumberTitles.applyApproved, { ...ARMED, rows });
const runArmed = (t: T) => t.action(internal.backfillNoNumberTitles.run, ARMED);
/** The stored cut facts of a generated title that had a team cut. */
const cutReason = (title: string) => ({
  title,
  cut: { team: true, number: false },
  releasedBy: { team: true, number: false, both: true },
});
/** `count` typed titles that say NNO, each with the row a dry run would approve. */
async function typedCards(t: T, fx: Fx, count: number) {
  const rows: Array<{ cardId: Id<"cardChecklist">; before: string; after: string }> = [];
  for (let i = 0; i < count; i += 1) {
    const before = `Typed ${i} #NNO`;
    rows.push({ cardId: await addCard(t, fx, `Typed Player${i}`, { typed: before }), before, after: `Typed ${i}` });
  }
  return rows;
}

describe("backfillNoNumberTitles", () => {
  test("the dry run writes nothing and reports each kind with no owner ids", async () => {
    const { t, fx } = await setup();
    const before = await allCards(t);

    const result = await dry(t);

    expect(result).toMatchObject({ armed: false, isDone: true });
    expect(result.message).toMatch(/^Dry run/);
    expect(result.counts).toEqual({
      scanned: 9,
      rebuilt: 2,
      rebuiltOlderRule: 0,
      wordRemoved: 3,
      flagOnly: 1,
      live: 1,
      written: 0,
      queued: 0,
      skippedLive: 0,
      skippedBlank: 1,
      skippedTooManyCopies: 0,
      skippedNumbered: 1,
      skippedRebuildDiffers: 0,
    });
    const rows = new Map(result.rows.map((r) => [r.cardId, r]));
    expect([...rows.keys()].sort()).toEqual(
      [fx.ids.live, fx.ids.idle, fx.ids.typed, fx.ids.flag, fx.ids.addOn, fx.ids.unresolved].sort(),
    );
    const live = rows.get(fx.ids.live)!;
    expect(live).toMatchObject({ set: "Set A", checklist: "Base", kind: "rebuilt", live: ["ebay"] });
    expect(says(live.before)).toBe(true);
    expect(says(live.after)).toBe(false);
    expect(rows.get(fx.ids.idle)).toMatchObject({ kind: "rebuilt", live: [] });
    expect(rows.get(fx.ids.typed)).toMatchObject({ kind: "wordRemoved", after: "My words" });
    expect(rows.get(fx.ids.unresolved)).toMatchObject({ kind: "wordRemoved" });
    expect(rows.get(fx.ids.unresolved)!.after).toBe(
      rows.get(fx.ids.unresolved)!.before.replace(" #NNO", ""),
    );
    const flag = rows.get(fx.ids.flag)!;
    expect(flag.kind).toBe("flagOnly");
    expect(flag.after).toBe(flag.before);
    const addOn = rows.get(fx.ids.addOn)!;
    expect(addOn).toMatchObject({ kind: "wordRemoved" });
    expect(addOn.after).toBe(addOn.before.replace(" #NNO", ""));
    expect(addOn.copies).toHaveLength(1);
    expect(addOn.copies![0].after).toContain("FOX");
    expect(addOn.copies![0].after.length).toBeLessThanOrEqual(80);
    expect(JSON.stringify(result)).not.toContain(OWNER);

    expect(await allCards(t)).toEqual(before);
    expect(await scheduled(t)).toEqual([]);
  });

  test("a rebuild that would bring words back only takes the word out, with or without a copy", async () => {
    const { t, fx } = await setup();
    await t.run((ctx) => ctx.db.patch(fx.addOnCopy, { listingLabel: undefined }));
    const card = await get(t, fx.ids.addOn);
    const { inputs } = await t.run((ctx) => listingInputsForStoredCard(ctx, card));
    const rebuild = assessListingTitle(preNeo1099Inputs(inputs)).title;
    const removed = card.listingTitle.replace(" #NNO", "");
    // The fixture is what it claims: the rebuild would bring a piece back.
    expect(rebuild.length).toBeGreaterThan(removed.length);

    const result = await dry(t);

    expect(result.counts).toMatchObject({ rebuilt: 2, wordRemoved: 3 });
    const row = result.rows.find((r) => r.cardId === fx.ids.addOn)!;
    expect(row.kind).toBe("wordRemoved");
    expect(row.after).toBe(removed);
  });

  test("an unarmed call is refused and writes nothing, at every entry", async () => {
    const { t } = await setup();
    const before = await allCards(t);
    const rows = (await dry(t)).rows.map(({ cardId, before, after }) => ({ cardId, before, after }));

    const walk = await t.action(internal.backfillNoNumberTitles.run, ARMED);
    const page = await t.mutation(internal.backfillNoNumberTitles.backfillNoNumberTitlesPage, { cursor: null, ...ARMED });
    const approved = await t.action(internal.backfillNoNumberTitles.applyApproved, { ...ARMED, rows });
    const chunk = await t.mutation(internal.backfillNoNumberTitles.applyApprovedRows, { ...ARMED, rows });

    expect(walk.message).toMatch(/^Refused/);
    expect(approved.message).toMatch(/^Refused/);
    expect(approved).toMatchObject({ armed: false, matched: rows.length, written: 0 });
    expect([walk.armed, page.armed, chunk.armed]).toEqual([false, false, false]);
    // The flag without the token is a dry run too.
    vi.stubEnv(ENV_FLAG, "1");
    expect((await t.action(internal.backfillNoNumberTitles.applyApproved, { rows })).written).toBe(0);
    expect((await dry(t)).armed).toBe(false);
    expect(await allCards(t)).toEqual(before);
    expect(await scheduled(t)).toEqual([]);
  });

  test("the armed walk skips live cards, writes only titles and cut facts, and queues only title changes", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const before = new Map((await allCards(t)).map((c) => [c._id, c]));

    const result = await t.action(internal.backfillNoNumberTitles.run, ARMED);

    expect(result.counts).toMatchObject({ live: 1, skippedLive: 1, written: 5, queued: 4 });
    expect(await get(t, fx.ids.live)).toEqual(before.get(fx.ids.live));
    for (const id of [fx.ids.current, fx.ids.numbered, fx.ids.blank]) expect(await get(t, id)).toEqual(before.get(id));
    expect((await get(t, fx.ids.typed)).listingTitle).toBe("My words");

    const flagged = await get(t, fx.ids.flag);
    expect(before.get(fx.ids.flag)!.listingTitleCutReason?.cut.number).toBe(true);
    expect(flagged.listingTitle).toBe(before.get(fx.ids.flag)!.listingTitle);
    expect(flagged.listingTitleCutReason?.cut.number).not.toBe(true);

    const TEXT = ["listingTitle", "listingTitleTruncated", "listingTitleCutReason"];
    for (const after of await allCards(t)) {
      const was = before.get(after._id)! as Record<string, unknown>;
      const changed = Object.keys({ ...was, ...after }).filter(
        (k) => JSON.stringify(was[k]) !== JSON.stringify((after as Record<string, unknown>)[k]),
      );
      expect(changed.filter((k) => !TEXT.includes(k))).toEqual([]);
    }
    const queued = await scheduled(t);
    expect(queued.every((s) => s.name.includes("queueRetitledCard"))).toBe(true);
    expect(queued.map((s) => s.cardId).sort()).toEqual(
      [fx.ids.idle, fx.ids.typed, fx.ids.addOn, fx.ids.unresolved].sort(),
    );
  });

  test("approved rows write a live card, a drifted one is skipped, and then nothing is left", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const rows = (await dry(t)).rows.map(({ cardId, before, after }) => ({ cardId, before, after }));
    await t.run((ctx) => ctx.db.patch(fx.ids.typed, { listingTitle: "Retyped NNO since" }));

    const result = await t.action(internal.backfillNoNumberTitles.applyApproved, { ...ARMED, rows });

    expect(result).toMatchObject({ armed: true, received: 6, matched: 5, written: 5, queued: 4, alreadyDone: 0 });
    expect(result.changedSince).toEqual([{ cardId: fx.ids.typed, title: "Retyped NNO since", after: "Retyped since" }]);
    expect((await get(t, fx.ids.typed)).listingTitle).toBe("Retyped NNO since");
    expect(says((await get(t, fx.ids.live)).listingTitle)).toBe(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const outbox = await t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(outbox.filter((r) => r.cardId === fx.ids.live).map((r) => r.platform)).toEqual(["ebay"]);
    expect(outbox.filter((r) => r.cardId === fx.ids.flag)).toEqual([]);

    const again = await t.action(internal.backfillNoNumberTitles.applyApproved, { ...ARMED, rows });
    expect(again).toMatchObject({ matched: 0, written: 0, queued: 0, alreadyDone: 5 });

    await t.action(internal.backfillNoNumberTitles.run, ARMED);
    const settled = await allCards(t);
    const second = await dry(t);
    expect(second.counts).toMatchObject({
      rebuilt: 0,
      wordRemoved: 0,
      flagOnly: 0,
      live: 0,
      skippedBlank: 1,
    });
    expect(second.rows).toEqual([]);
    expect(await allCards(t)).toEqual(settled);
  });

  test("what counts as live: an eBay link that is not ended, or a MySlabs slab that is up", async () => {
    const { t, fx } = await setup();
    const slab = await t.run(async (ctx) => {
      await ctx.db.patch(fx.link, { status: "ended" });
      return ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER,
        cardId: fx.ids.idle,
        listingKey: "k",
        target: { kind: "raw", condition: "B" },
        sku: "slab-1",
        status: "pending",
        lastUpdated: 1,
      });
    });
    const liveOf = async () =>
      (await dry(t)).rows.filter((r) => r.live.length > 0).map((r) => [r.cardId, r.live]);

    expect(await liveOf()).toEqual([[fx.ids.idle, ["myslabs"]]]);
    await t.run((ctx) => ctx.db.patch(slab, { status: "sold" }));
    await t.run((ctx) => ctx.db.patch(fx.link, { status: "draft" }));
    expect(await liveOf()).toEqual([[fx.ids.live, ["ebay"]]]);
  });

  test("a MySlabs slab still posting is live: reported, and left by the walk", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    await t.run((ctx) =>
      ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER,
        cardId: fx.ids.idle,
        listingKey: "k",
        target: { kind: "raw", condition: "B" },
        sku: "slab-1",
        status: "posting",
        lastUpdated: 1,
      }),
    );
    const was = await get(t, fx.ids.idle);

    const row = (await dry(t)).rows.find((r) => r.cardId === fx.ids.idle)!;
    const result = await runArmed(t);

    expect(row.live).toEqual(["myslabs"]);
    expect(result.counts).toMatchObject({ live: 2, skippedLive: 2 });
    expect(await get(t, fx.ids.idle)).toEqual(was);
  });

  test("a walk stopped early hands back a cursor that finishes the job", async () => {
    const { t } = await setup();
    const first = await t.action(internal.backfillNoNumberTitles.run, { numItems: 4, maxPages: 1 });
    expect(first.isDone).toBe(false);
    const rest = await t.action(internal.backfillNoNumberTitles.run, { numItems: 4, cursor: first.continueCursor });
    expect(rest.isDone).toBe(true);
    expect(first.counts.scanned + rest.counts.scanned).toBe(9);
    expect(first.rows.length + rest.rows.length).toBe(6);
  });

  test("more rows than one call takes are refused", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const rows = Array.from({ length: MAX_APPROVED_ROWS + 1 }, () => ({ cardId: fx.ids.idle, before: "a", after: "b" }));
    await expect(t.action(internal.backfillNoNumberTitles.applyApproved, { ...ARMED, rows })).rejects.toThrow(/at most 100/);
  });

  test.each(["before", "after"] as const)("an approved row with only `%s` wrong writes and queues nothing", async (side) => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const row = (await dry(t)).rows.find((r) => r.cardId === fx.ids.idle)!;
    const asked = { cardId: row.cardId, before: row.before, after: row.after, [side]: `${row[side]} x` };
    const before = await allCards(t);

    const result = await applyArmed(t, [asked]);

    expect(result).toMatchObject({ armed: true, matched: 0, written: 0, queued: 0, alreadyDone: 0 });
    expect(result.changedSince).toEqual([{ cardId: row.cardId, title: row.before, after: row.after }]);
    expect(await allCards(t)).toEqual(before);
    expect(await scheduled(t)).toEqual([]);
  });

  test("a typed title without NNO keeps its cut flags, though the number would have changed them", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    await t.run((ctx) => ctx.db.patch(fx.ids.flag, { listingTitle: "My own words" }));
    const was = await get(t, fx.ids.flag);
    expect(was.listingTitleTruncated).toBe(true);

    await runArmed(t);

    expect(await get(t, fx.ids.flag)).toEqual(was);
  });

  test("cut flags that are stale for another reason are left alone", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    await t.run((ctx) => ctx.db.patch(fx.ids.current, { listingTitleTruncated: true }));
    const was = await get(t, fx.ids.current);

    const result = await runArmed(t);

    expect(result.counts.flagOnly).toBe(1);
    expect(await get(t, fx.ids.current)).toEqual(was);
  });

  test("taking the word out moves the stored reason's title only when the reason described that title", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const own = await addCard(t, fx, "Reason Mine", { typed: "Mine #NNO" });
    const other = await addCard(t, fx, "Reason Other", { typed: "Other #NNO" });
    await t.run(async (ctx) => {
      await ctx.db.patch(own, { listingTitleTruncated: true, listingTitleCutReason: cutReason("Mine #NNO") });
      await ctx.db.patch(other, { listingTitleTruncated: true, listingTitleCutReason: cutReason("Some older title") });
    });

    await runArmed(t);

    expect((await get(t, own)).listingTitleCutReason).toEqual(cutReason("Mine"));
    expect(await get(t, other)).toMatchObject({
      listingTitle: "Other",
      listingTitleCutReason: cutReason("Some older title"),
    });
  });

  test("a card with more copies than are read is skipped and counted", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    for (let i = 0; i < 100; i += 1) await addCopy(t, fx, fx.ids.idle);
    const was = await get(t, fx.ids.idle);

    const result = await runArmed(t);

    expect(result.counts.skippedTooManyCopies).toBe(1);
    expect(await get(t, fx.ids.idle)).toEqual(was);
  });

  test("a second page that fails reports the first page and the cursor to resume from", async () => {
    const { t, fx } = await setup();
    // The fifth card in creation order, so in the second page of four.
    failOn.cardId = fx.ids.addOn;

    const first = await t.action(internal.backfillNoNumberTitles.run, { numItems: 4 });

    expect(first).toMatchObject({ pages: 1, isDone: false });
    expect(first.message).toMatch(/^Stopped on an error: .*boom/);
    expect(first.counts.scanned).toBe(4);
    expect(first.continueCursor).toBeDefined();
    failOn.cardId = null;
    const rest = await t.action(internal.backfillNoNumberTitles.run, { numItems: 4, cursor: first.continueCursor });
    expect(first.counts.scanned + rest.counts.scanned).toBe(9);
  });

  test("rows past one transaction sum across the transactions", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const rows = await typedCards(t, fx, 28);
    await t.run((ctx) => ctx.db.patch(rows[26].cardId, { listingTitle: rows[26].after }));
    await t.run((ctx) => ctx.db.patch(rows[27].cardId, { listingTitle: "Retyped since" }));

    const result = await applyArmed(t, rows);

    expect(result).toMatchObject({ received: 28, matched: 26, written: 26, queued: 26, alreadyDone: 1 });
    expect(result.changedSince).toEqual([{ cardId: rows[27].cardId, title: "Retyped since", after: null }]);
    expect(await scheduled(t)).toHaveLength(26);
  });

  test("a later transaction that fails returns what was written and says where it stopped", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const rows = await typedCards(t, fx, 28);
    failOn.cardId = rows[26].cardId;

    const result = await applyArmed(t, rows);

    expect(result).toMatchObject({ armed: true, received: 28, matched: 25, written: 25, queued: 25 });
    expect(result.message).toMatch(/^Stopped on an error after the first 25 of 28 rows: .*boom/);
    expect((await get(t, rows[24].cardId)).listingTitle).toBe(rows[24].after);
    expect((await get(t, rows[25].cardId)).listingTitle).toBe(rows[25].before);

    failOn.cardId = null;
    expect(await applyArmed(t, rows)).toMatchObject({ written: 3, alreadyDone: 25 });

    // Nothing written yet: the call fails outright.
    failOn.cardId = fx.ids.idle;
    await expect(applyArmed(t, [{ cardId: fx.ids.idle, before: "a", after: "b" }])).rejects.toThrow(/boom/);
  });

  test("an approved row for a deleted card is listed and nothing is written", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const [row] = await typedCards(t, fx, 1);
    await t.run((ctx) => ctx.db.delete(row.cardId));

    const result = await applyArmed(t, [row]);

    expect(result).toMatchObject({ matched: 0, written: 0, alreadyDone: 0 });
    expect(result.changedSince).toEqual([{ cardId: row.cardId, title: null, after: null }]);
    expect(await scheduled(t)).toEqual([]);
  });

  test("a listing nobody holds a copy for is live all the same", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const [onEbay, onMyslabs, fullRead] = await typedCards(t, fx, 3);
    await addEbayLink(t, onEbay.cardId, "nb2-orphan");
    await t.run((ctx) =>
      ctx.db.insert("myslabsListingLinks", {
        ownerId: "someone_else",
        cardId: onMyslabs.cardId,
        listingKey: "k",
        target: { kind: "raw", condition: "B" },
        sku: "slab-orphan",
        status: "live",
        lastUpdated: 1,
      }),
    );
    // A read that comes back full cannot say there is no live one past it.
    for (let i = 0; i < LINKS_PER_CARD; i += 1) await addEbayLink(t, fullRead.cardId, `nb2-ended-${i}`, "ended");

    const result = await runArmed(t);

    const live = new Map(result.rows.map((r) => [r.cardId, r.live]));
    expect(live.get(onEbay.cardId)).toEqual(["ebay"]);
    expect(live.get(onMyslabs.cardId)).toEqual(["myslabs"]);
    expect(live.get(fullRead.cardId)).toEqual(["ebay"]);
    for (const row of [onEbay, onMyslabs, fullRead]) {
      expect((await get(t, row.cardId)).listingTitle).toBe(row.before);
    }
  });

  test("a moved copy's own listing, still filed under the old card, makes its new card live", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const [row] = await typedCards(t, fx, 1);
    const copyId = await addCopy(t, fx, row.cardId, { serialNumber: "7/9" });
    const sku = `NB3-${copyId}-VG`;
    const link = await addEbayLink(t, fx.ids.current, sku, "ended");
    expect(await liveRow(t, row.cardId)).toEqual([]);
    await t.run((ctx) => ctx.db.patch(link, { status: "live" }));

    expect(await liveRow(t, row.cardId)).toEqual(["ebay"]);
    await runArmed(t);

    expect((await get(t, row.cardId)).listingTitle).toBe(row.before);
  });

  test("a cut flag an operator cleared stays cleared through a rebuild", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const length = nameLengthWhere(
      fx.template,
      (old, now) =>
        says(old.title) &&
        old.cut.listingTitleTruncated === true &&
        now.cut.listingTitleTruncated === true,
    );
    const flagged = await addCard(t, fx, longName(length), "old");
    const cleared = await addCard(t, fx, longName(length), "old");
    await t.run((ctx) => ctx.db.patch(cleared, NO_TITLE_CUT));

    await runArmed(t);

    expect((await get(t, flagged)).listingTitleTruncated).toBe(true);
    const after = await get(t, cleared);
    expect(says(after.listingTitle)).toBe(false);
    expect(after.listingTitle).toBe((await get(t, flagged)).listingTitle);
    expect(after.listingTitleTruncated).toBeUndefined();
    expect(after.listingTitleCutReason).toBeUndefined();
  });

  test("a copy's serial number is kept when a rebuild would have dropped it", async () => {
    const { t, fx } = await setup();
    const saysSerial = (title: string) =>
      copyListingTitle({
        title,
        sport: "Baseball",
        copy: { serialNumber: "12/50" },
        hasOtherListing: true,
        max: 80,
      })
        .split(" ")
        .includes("12/50");
    const length = nameLengthWhere(fx.template, (old, now) => {
      const removed = old.title.split(" ").filter((w) => !saysNoNumber(w)).join(" ");
      return says(old.title) && saysSerial(removed) && !saysSerial(now.title);
    });
    const id = await addCard(t, fx, longName(length), "old");
    await addCopy(t, fx, id, { serialNumber: "12/50" });
    await addCopy(t, fx, id);
    const result = await dry(t);

    const row = result.rows.find((r) => r.cardId === id)!;
    expect(row).toMatchObject({ kind: "wordRemoved" });
    expect(row.after).toBe(row.before.replace(" #NNO", ""));
    expect(row.copies![0].after).toContain("12/50");
  });

  /** A card with a TC chip, and its title and cut facts as written before the chips were read. */
  async function withOlderTitle(t: T, id: Id<"cardChecklist">) {
    return t.run(async (ctx) => {
      const { inputs } = await listingInputsForStoredCard(ctx, (await ctx.db.get(id))!);
      const older = preNeo693Inputs(beforeNeo1075(inputs));
      const built = assessListingTitle(older);
      await ctx.db.patch(id, { listingTitle: built.title, ...cutOf(older, built) });
      return { title: built.title, inputs };
    });
  }

  test("a title from an older rule is rebuilt, counted apart and listed", async () => {
    const { t, fx } = await setup();
    // Plain rebuilds past the sample limit come first: the older-rule card is listed all the same.
    for (let i = 0; i < 12; i += 1) await addCard(t, fx, `Plain Player${i}`, "old");
    const id = await addCard(t, fx, "Aaron Judge", "now", { attributes: ["TC"] });
    const older = await withOlderTitle(t, id);
    expect(says(older.title)).toBe(true);
    expect(older.title).not.toBe(assessListingTitle(beforeNeo1075(older.inputs)).title);

    const result = await dry(t);

    // Today's production rules would say the chip differently: only the word comes out.
    expect(result.counts).toMatchObject({ rebuilt: 14, rebuiltOlderRule: 0, skippedRebuildDiffers: 0 });
    expect(result.rows.find((r) => r.cardId === id)).toMatchObject({
      kind: "wordRemoved",
      before: older.title,
      after: older.title.split(" ").filter((w) => !saysNoNumber(w)).join(" "),
    });
  });

  test("a title that never said NNO and would rebuild differently is counted and left alone", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const probe = await addCard(t, fx, "Aaron Judge", "now", { attributes: ["TC"] });
    const { inputs } = await withOlderTitle(t, probe);
    await t.run((ctx) => ctx.db.delete(probe));
    const length = nameLengthWhere(inputs, (old, now, named) => {
      const older = preNeo693Inputs(beforeNeo1075(named));
      const built = assessListingTitle(older);
      return (
        !says(built.title) &&
        built.title !== now.title &&
        cutOf(older, built).listingTitleTruncated === true &&
        old.cut.listingTitleCutReason?.cut.number === true &&
        now.cut.listingTitleCutReason?.cut.number !== true
      );
    });
    const id = await addCard(t, fx, longName(length), "now", { attributes: ["TC"] });
    const older = await withOlderTitle(t, id);
    const was = await get(t, id);
    expect(says(was.listingTitle)).toBe(false);

    const result = await runArmed(t);

    expect(result.counts).toMatchObject({ rebuiltOlderRule: 0, skippedRebuildDiffers: 1 });
    expect(result.rows.map((r) => r.cardId)).not.toContain(id);
    expect(await get(t, id)).toEqual(was);
    expect((await scheduled(t)).map((s) => s.cardId)).not.toContain(id);
    // An approved row for it writes nothing: its title already reads as asked,
    // or the row is handed back with nothing to apply.
    const approved = await applyArmed(t, [{ cardId: id, before: "Earlier words", after: older.title }]);
    expect(approved).toMatchObject({ matched: 0, written: 0, alreadyDone: 1, changedSince: [] });
    const drifted = await applyArmed(t, [{ cardId: id, before: older.title, after: "Another title" }]);
    expect(drifted).toMatchObject({ matched: 0, written: 0 });
    expect(drifted.changedSince).toEqual([{ cardId: id, title: older.title, after: null }]);
    expect(await get(t, id)).toEqual(was);
  });

  test("a cleared cut flag stays cleared when today's title still says NNO from the card's own name", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const nameOf = (n: number) => `NNO ${longName(n)}`;
    const length = nameLengthWhere(
      fx.template,
      (_old, now) => says(now.title) && now.cut.listingTitleTruncated === true,
      nameOf,
    );
    const countsBefore = (await dry(t)).counts;
    const cleared = await addCard(t, fx, nameOf(length), "now");
    const generated = await get(t, cleared);
    expect(says(generated.listingTitle)).toBe(true);
    expect(generated.listingTitleTruncated).toBe(true);
    await t.run((ctx) => ctx.db.patch(cleared, NO_TITLE_CUT));
    const was = await get(t, cleared);

    const report = await dry(t);

    expect(report.rows.map((r) => r.cardId)).not.toContain(cleared);
    expect(report.counts).toEqual({ ...countsBefore, scanned: countsBefore.scanned + 1 });

    await runArmed(t);

    expect(await get(t, cleared)).toEqual(was);
    expect((await scheduled(t)).map((s) => s.cardId)).not.toContain(cleared);
  });

  test("a title written since NEO-1099 is judged by today's rules and keeps its own NNO word", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    // "NNO" is part of the card's own name here, and today's cut order writes
    // another title than the old one did.
    const nameOf = (n: number) => `NNO ${longName(n)}`;
    const length = nameLengthWhere(
      fx.template,
      (_old, _now, named) => {
        const card = { ...named, isRookie: true };
        const today = assessListingTitle(card).title;
        return says(today) && today !== assessListingTitle(beforeNeo1075(card)).title &&
          today !== assessListingTitle(preNeo1099Inputs(card)).title;
      },
      nameOf,
    );
    const id = await addCard(t, fx, nameOf(length), "now", { attributes: ["RC"] });
    const was = await get(t, id);

    expect((await dry(t)).rows.map((r) => r.cardId)).not.toContain(id);
    await runArmed(t);

    expect(await get(t, id)).toEqual(was);
  });

  test("a full read of MySlabs slabs that are all ended or sold counts as live", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const [row] = await typedCards(t, fx, 1);
    const addSlabs = (from: number, to: number) =>
      t.run(async (ctx) => {
        for (let i = from; i < to; i += 1) {
          await ctx.db.insert("myslabsListingLinks", {
            ownerId: OWNER,
            cardId: row.cardId,
            listingKey: `k-${i}`,
            target: { kind: "raw", condition: "B" },
            sku: `slab-${i}`,
            status: i % 2 === 0 ? "ended" : "sold",
            lastUpdated: 1,
          });
        }
      });
    await addSlabs(0, LINKS_PER_CARD - 1);
    expect(await liveRow(t, row.cardId)).toEqual([]);
    await addSlabs(LINKS_PER_CARD - 1, LINKS_PER_CARD);

    expect(await liveRow(t, row.cardId)).toEqual(["myslabs"]);
    await runArmed(t);

    expect((await get(t, row.cardId)).listingTitle).toBe(row.before);
  });

  test("a full read of one copy's own eBay links, all ended, counts as live", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const [row] = await typedCards(t, fx, 1);
    const copyId = await addCopy(t, fx, row.cardId, { serialNumber: "7/9" });
    // Filed under another card, so only the copy's own SKU prefix reaches them.
    // Ten is the module's own (private) bound on that read.
    const addLink = (i: number) => addEbayLink(t, fx.ids.current, `NB3-${copyId}-${i}`, "ended");
    for (let i = 0; i < 9; i += 1) await addLink(i);
    expect(await liveRow(t, row.cardId)).toEqual([]);
    await addLink(9);

    expect(await liveRow(t, row.cardId)).toEqual(["ebay"]);
    await runArmed(t);

    expect((await get(t, row.cardId)).listingTitle).toBe(row.before);
  });
});
