/**
 * NEO-978 — `backfillAutographChips`: a saved card with a known autograph type
 * and no AU gets it. Pinned: the dry run is the default and writes nothing; an
 * armed invocation on an unarmed deployment is refused; an armed run adds AU,
 * rebuilds only a title the builder made, queues listed cards on every
 * marketplace, and leaves teams, players, print runs, `lastUpdated` and cards
 * with AU but no type alone; a second run and a resumed one change nothing more.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { titleForStoredCard } from "./storedCardTitle";
import { CONFIRM_TOKEN, ENV_FLAG } from "./backfillAutographChips";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Card = Doc<"cardChecklist">;
const ARMED = { confirm: CONFIRM_TOKEN };
const OWNER = "collector_neo978";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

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
    const setA = await row("setName", "Set A", brand);
    const setB = await row("setName", "Set B", brand);
    const leafA = await row("variantType", "Base", setA);
    const leafB = await row("variantType", "Base", setB);
    const player = await ctx.db.insert("players", {
      name: "Aaron Judge",
      nameNormalized: "aaron judge",
      sportId: sport,
      lastUpdated: 1,
    });
    let n = 0;
    const card = async (leaf: Id<"selectorOptions">, extra: Partial<Card>, typedTitle?: string) => {
      const id = await insertTestCard(ctx, {
        selectorOptionId: leaf,
        sportId: sport,
        cardNumber: String(++n),
        cardName: "Aaron Judge",
        playerIds: [player],
        platformData: {},
        sortOrder: n,
        lastUpdated: 111,
        ...extra,
      });
      const title = typedTitle ?? (await titleForStoredCard(ctx, (await ctx.db.get(id))!)).title;
      await ctx.db.patch(id, { listingTitle: title });
      return id;
    };
    const sticker = { autographed: "Sticker/Label", signedBy: "Aaron Judge" };
    const ids = {
      generated: await card(leafA, { attributes: ["RC"], features: sticker, printRun: 99, platformData: { bsc: { ref: "bsc-1" } } }),
      typed: await card(leafA, { features: { autographed: "On Card" } }, "My own words"),
      typedAuto: await card(leafA, { features: { autographed: "On Card" } }, "My own Autograph words"),
      otherSet: await card(leafB, { features: sticker }),
      whole: await card(leafA, { attributes: ["AU"], features: sticker }),
      noType: await card(leafA, { attributes: ["AU"], features: { autographed: "None" } }),
      plain: await card(leafA, { features: { autographed: "None" } }),
    };
    for (const platform of ["bsc", "ebay"] as const) {
      await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform, listingStartedAt: 1, lastUpdated: 1 });
    }
    const homeId = await ctx.db.insert("collectionContainers", { ownerId: OWNER, kind: "box", name: "Box", lastUpdated: 1 });
    await ctx.db.insert("collectionCopies", {
      ownerId: OWNER,
      cardId: ids.generated,
      variantId: leafA,
      setId: setA,
      homeId,
      quantity: 1,
      lastUpdated: 1,
    });
    return { ids, setA, setB };
  });
  return { t, fx };
}

const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id)) as Promise<Card>;
const allCards = (t: T) => t.run((ctx) => ctx.db.query("cardChecklist").collect());
const outbox = (t: T) => t.run((ctx) => ctx.db.query("listingOutbox").collect());

describe("backfillAutographChips", () => {
  test("the dry run is the default: it counts cards and sets and writes nothing", async () => {
    const { t, fx } = await setup();
    const before = await allCards(t);
    const result = await t.action(internal.backfillAutographChips.run, {});
    expect(result.armed).toBe(false);
    expect(result.message).toMatch(/^Dry run/);
    expect(result.counts).toMatchObject({
      scanned: 7,
      changed: 4,
      titlesRebuilt: 2,
      keptTitlesWithoutAuto: 1,
      signedNoType: 1,
      queued: 0,
    });
    expect(result.sets).toEqual([
      { setId: fx.setA, name: "Set A", cards: 3 },
      { setId: fx.setB, name: "Set B", cards: 1 },
    ]);
    expect(result.keptTitles).toEqual([{ cardId: fx.ids.typed, title: "My own words" }]);
    expect(await allCards(t)).toEqual(before);
    expect(await outbox(t)).toEqual([]);
  });

  test("an armed invocation on an unarmed deployment is refused and writes nothing", async () => {
    const { t } = await setup();
    const before = await allCards(t);
    const result = await t.action(internal.backfillAutographChips.run, ARMED);
    expect(result.armed).toBe(false);
    expect(result.message).toMatch(/^Refused/);
    const page = await t.mutation(internal.backfillAutographChips.backfillAutographChipsPage, { cursor: null, ...ARMED });
    expect(page.armed).toBe(false);
    expect(await allCards(t)).toEqual(before);
  });

  test("the flag without the token is still a dry run", async () => {
    const { t } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const before = await allCards(t);
    expect((await t.action(internal.backfillAutographChips.run, {})).armed).toBe(false);
    expect(await allCards(t)).toEqual(before);
  });

  test("an armed run adds AU, rebuilds only generated titles, touches nothing else, and a rerun finds none", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const before = new Map((await allCards(t)).map((c) => [c._id, c]));
    const result = await t.action(internal.backfillAutographChips.run, ARMED);
    expect(result.armed).toBe(true);
    expect(result.counts).toMatchObject({ changed: 4, titlesRebuilt: 2, queued: 4 });

    const generated = await get(t, fx.ids.generated);
    expect(generated.attributes).toEqual(["RC", "AU"]);
    expect(generated.listingTitle).toContain("AUTO");
    expect(generated.listingTitle).toBe(
      await t.run(async (ctx) => (await titleForStoredCard(ctx, (await ctx.db.get(fx.ids.generated))!)).title),
    );
    expect((await get(t, fx.ids.typed)).listingTitle).toBe("My own words");
    expect((await get(t, fx.ids.typed)).attributes).toEqual(["AU"]);
    for (const id of [fx.ids.whole, fx.ids.noType, fx.ids.plain]) expect(await get(t, id)).toEqual(before.get(id));

    const TEXT = ["attributes", "listingTitle", "listingDescription", "stickerCaption"];
    for (const after of await allCards(t)) {
      const was = before.get(after._id)! as Record<string, unknown>;
      const changed = Object.keys({ ...was, ...after }).filter(
        (k) => JSON.stringify(was[k]) !== JSON.stringify((after as Record<string, unknown>)[k]),
      );
      expect(changed.filter((k) => !TEXT.includes(k))).toEqual([]);
    }
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await outbox(t)).map((r) => [r.platform, r.cardId]).sort()).toEqual([
      ["bsc", fx.ids.generated],
      ["ebay", fx.ids.generated],
    ]);

    const settled = await allCards(t);
    const again = await t.action(internal.backfillAutographChips.run, ARMED);
    expect(again.counts).toMatchObject({ scanned: 7, changed: 0, queued: 0, signedNoType: 1 });
    expect(await allCards(t)).toEqual(settled);
  });

  test("a run stopped early hands back a cursor that finishes the job", async () => {
    const { t } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const first = await t.action(internal.backfillAutographChips.run, { ...ARMED, numItems: 2, maxPages: 1 });
    expect(first.isDone).toBe(false);
    expect(first.message).toContain("continueCursor");
    const rest = await t.action(internal.backfillAutographChips.run, { ...ARMED, numItems: 2, cursor: first.continueCursor });
    expect(rest.isDone).toBe(true);
    expect(first.counts.changed + rest.counts.changed).toBe(4);
    expect((await t.action(internal.backfillAutographChips.run, {})).counts.changed).toBe(0);
  });
});
