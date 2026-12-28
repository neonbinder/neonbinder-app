/**
 * NEO-1075 — `backfillNoNumberTitles`: titles saved while a card with no number
 * still said "NNO". Pinned: the dry run writes nothing; each kind; a live card
 * is written only from an approved row that still matches; an unarmed call is
 * refused; a second run finds nothing; only a changed title is queued.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { assessListingTitle, preNeo1075Inputs, type ListingCardInputs } from "./features/generateListing";
import { titleCutFields, type TitleCutFields } from "./features/listingInputs";
import { copyListingTitle } from "./lib/copyListingTitle";
import { listingInputsForStoredCard } from "./storedCardTitle";
import { teamRowFields } from "./lib/teamRow";
import { saysNoNumber } from "../lib/cards/card-number";
import { CONFIRM_TOKEN, ENV_FLAG, MAX_APPROVED_ROWS } from "./backfillNoNumberTitles";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

// convex-test ids are not Convex's own, which the eBay fold's SKUs check.
vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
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
});

const says = (title: string) => title.split(" ").some(saysNoNumber);
const longName = (n: number) => "Aaron " + "J".padEnd(n, "u");

/** The shortest name length whose two builds (before NEO-1075, and today) satisfy `wanted`. */
function nameLengthWhere(
  inputs: ListingCardInputs,
  wanted: (old: Built, now: Built) => boolean,
): number {
  for (let n = 1; n < 90; n += 1) {
    const name = longName(n);
    const named = { ...inputs, playerNames: [name], subjectName: name } as ListingCardInputs;
    const old = preNeo1075Inputs(named);
    const before = assessListingTitle(old);
    const after = assessListingTitle(named);
    if (
      wanted(
        { title: before.title, cut: titleCutFields(old, before, before.title) },
        { title: after.title, cut: titleCutFields(named, after, after.title) },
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

/** Today's title takes more back than the number gave up, and a copy's "FOX" no longer fits it. */
const addOnLeavesNoRoom = (old: Built, now: Built) => {
  const withFox = (title: string) =>
    copyListingTitle({ title, sport: "Baseball", copy: { listingLabel: "FOX" }, hasOtherListing: false, max: 80 });
  const removed = old.title.split(" ").filter((w) => !saysNoNumber(w)).join(" ");
  return says(old.title) && withFox(now.title).length > 80 && withFox(removed).length <= 80;
};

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
    let n = 0;
    /** A card titled as it was before NEO-1075 (`old`), today (`now`) or by hand. */
    const card = async (nameLength: number, title: "old" | "now" | { typed: string }, extra: Partial<Card> = {}) => {
      const name = longName(nameLength);
      const playerId = await ctx.db.insert("players", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId: sport,
        lastUpdated: 1,
      });
      const id = await insertTestCard(ctx, {
        selectorOptionId: leaf,
        sportId: sport,
        cardNumber: "NNO",
        cardName: name,
        playerIds: [playerId],
        teamOnCardIds: [teamId],
        platformData: {},
        sortOrder: ++n,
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
      const used = title === "old" ? preNeo1075Inputs(inputs) : inputs;
      const built = assessListingTitle(used);
      await ctx.db.patch(id, { listingTitle: built.title, ...titleCutFields(used, built, built.title) });
      return { id, playerId };
    };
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
      /** The rebuilt title takes the team back; a copy's add-on leaves no room for it. */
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
    return { ids, link, addOnCopy };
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
      wordRemoved: 2,
      wordRemovedForCopyTitle: 1,
      flagOnly: 1,
      live: 1,
      written: 0,
      queued: 0,
      skippedLive: 0,
      skippedBlank: 1,
      skippedTooManyCopies: 0,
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
    expect(addOn).toMatchObject({ kind: "wordRemoved", forCopyTitle: true });
    expect(addOn.after).toBe(addOn.before.replace(" #NNO", ""));
    expect(addOn.copies).toHaveLength(1);
    expect(addOn.copies![0].after).toContain("FOX");
    expect(addOn.copies![0].after.length).toBeLessThanOrEqual(80);
    expect(JSON.stringify(result)).not.toContain(OWNER);

    expect(await allCards(t)).toEqual(before);
    expect(await scheduled(t)).toEqual([]);
  });

  test("the rebuilt title kept from the add-on copy would have gone over 80", async () => {
    const { t, fx } = await setup();
    await t.run((ctx) => ctx.db.patch(fx.addOnCopy, { listingLabel: undefined }));

    const result = await dry(t);

    const addOn = result.rows.find((r) => r.cardId === fx.ids.addOn);
    // Without the add-on it is a plain rebuild (and only a sample).
    expect(result.counts).toMatchObject({ rebuilt: 3, wordRemovedForCopyTitle: 0 });
    expect(addOn!.after).toContain("Yankees");
    const withAddOn = copyListingTitle({
      title: addOn!.after,
      sport: "Baseball",
      copy: { serialNumber: "A1", listingLabel: "FOX" },
      hasOtherListing: false,
      max: 80,
    });
    expect(withAddOn.length).toBeGreaterThan(80);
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
      wordRemovedForCopyTitle: 0,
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
});
