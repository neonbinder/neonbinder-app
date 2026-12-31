/**
 * NEO-923 — `backfillAutoCardChips`: saved cards get the chips NB now gives a
 * new card by itself. Pinned: the dry run is the default and writes nothing; an
 * armed invocation on an unarmed deployment is refused (reported, not thrown);
 * an armed run adds TC to a card named after its team, STAD to a stadium, and
 * the codes a name still ends in ("Leo / Lina MAS" gets MAS and keeps its name)
 * and writes nothing else on the row (title, lastUpdated byte-identical, the
 * description follows an unedited one); it only adds, a second run writes
 * nothing, pages resume from the cursor, and a card whose players are in
 * dispute is left alone and counted.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { teamRowFields } from "./lib/teamRow";
import { insertTestCard } from "../lib/testing/card-row";
import { CONFIRM_TOKEN, ENV_FLAG } from "./backfillAutoCardChips";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Card = Doc<"cardChecklist">;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      parentId: sportId,
      children: [],
      lastUpdated: 1,
    });
    const hawks = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "Fukuoka", name: "SoftBank Hawks" }),
      aliases: ["Fukuoka Daiei Hawks"],
      sportId,
      lastUpdated: 1,
    });
    const royals = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "Kansas City", name: "Royals" }),
      sportId,
      lastUpdated: 1,
    });
    const judge = await ctx.db.insert("players", {
      name: "Aaron Judge",
      nameNormalized: "aaron judge",
      sportId,
      lastUpdated: 1,
    });
    let n = 0;
    const card = (cardName: string, extra: Partial<Card> = {}) =>
      insertTestCard(ctx, {
        selectorOptionId: leafId,
        cardNumber: String(++n),
        cardName,
        platformData: {},
        sortOrder: n,
        lastUpdated: 111,
        listingTitle: `Title ${n}`,
        ...extra,
      });
    const ids = {
      team: await card("Kansas City Royals", { teamOnCardIds: [royals] }),
      pendingTeam: await card("Kansas City Royals", { teamOnCardIds: [royals], pendingPlayerNames: ["Kansas City Royals"] }),
      alias: await card("Hawks", { teamOnCardIds: [hawks] }),
      teamPhoto: await card("Team Photo", { teamOnCardIds: [royals] }),
      stadium: await card("Haymarket Park"),
      stadiumTagged: await card("Hawks Field STAD"),
      mascot: await card("Leo / Lina MAS"),
      mascotKeeps: await card("Slugger MAS", { attributes: ["MAS"] }),
      player: await card("Kansas City Royals", {
        teamOnCardIds: [royals],
        playerIds: [judge],
        playerLinks: [{ playerId: judge, nameOnCard: "Aaron Judge" }],
      }),
      plain: await card("Home Run Leaders", { teamOnCardIds: [royals] }),
      holds: await card("Kansas City Royals", { teamOnCardIds: [royals], attributes: ["LL"] }),
      disputed: await card("Kansas City Royals", {
        teamOnCardIds: [royals],
        sourceDisagreements: [
          {
            field: "players",
            values: [
              { value: ["A"], sources: ["bsc"] },
              { value: ["B"], sources: ["sportlots"] },
            ],
          },
        ],
      }),
    };
    return { sportId, leafId, ids, royals };
  });
  return { t, fx };
}

const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id)) as Promise<Card>;
const allCards = (t: T) => t.run((ctx) => ctx.db.query("cardChecklist").collect());
const ARMED = { confirm: CONFIRM_TOKEN };

describe("arming", () => {
  test("the dry run is the default: it reports and writes nothing", async () => {
    const { t, fx } = await setup();
    const before = await allCards(t);
    const result = await t.action(internal.backfillAutoCardChips.run, {});
    expect(result.armed).toBe(false);
    expect(result.message).toMatch(/^Dry run/);
    expect(result.isDone).toBe(true);
    expect(result.counts.scanned).toBe(before.length);
    expect(result.counts.changed).toBeGreaterThan(0);
    expect(await allCards(t)).toEqual(before);
    expect((await get(t, fx.ids.team)).attributes).toBeUndefined();
  });

  test("an armed invocation on an unarmed deployment is refused, reported not thrown, and writes nothing", async () => {
    const { t, fx } = await setup();
    const result = await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect(result.armed).toBe(false);
    expect(result.message).toMatch(/^Refused/);
    expect((await get(t, fx.ids.team)).attributes).toBeUndefined();
  });

  test("the page mutation re-checks both arms itself", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const noToken = await t.mutation(internal.backfillAutoCardChips.backfillAutoCardChipsPage, { cursor: null });
    expect(noToken.armed).toBe(false);
    vi.stubEnv(ENV_FLAG, "");
    const noFlag = await t.mutation(internal.backfillAutoCardChips.backfillAutoCardChipsPage, {
      cursor: null,
      confirm: CONFIRM_TOKEN,
    });
    expect(noFlag.armed).toBe(false);
    expect((await get(t, fx.ids.team)).attributes).toBeUndefined();
  });
});

describe("what an armed run adds", () => {
  test("TC, STAD and the codes a name ends in; the name, title and lastUpdated stay as they were", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const before = new Map((await allCards(t)).map((c) => [c._id, c]));
    const result = await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect(result.armed).toBe(true);

    const attrs = async (id: Id<"cardChecklist">) => (await get(t, id)).attributes;
    expect(await attrs(fx.ids.team)).toEqual(["TC"]);
    expect(await attrs(fx.ids.pendingTeam)).toEqual(["TC"]);
    expect(await attrs(fx.ids.alias)).toEqual(["TC"]);
    expect(await attrs(fx.ids.teamPhoto)).toEqual(["TC"]);
    expect(await attrs(fx.ids.stadium)).toEqual(["STAD"]);
    expect(await attrs(fx.ids.stadiumTagged)).toEqual(["STAD"]);
    expect(await attrs(fx.ids.mascot)).toEqual(["MAS"]);
    // Add-only: what was there stays, first.
    expect(await attrs(fx.ids.holds)).toEqual(["LL", "TC"]);
    expect(await attrs(fx.ids.mascotKeeps)).toEqual(["MAS"]);
    // A linked player, a plain card and a dispute earn nothing.
    expect(await attrs(fx.ids.player)).toBeUndefined();
    expect(await attrs(fx.ids.plain)).toBeUndefined();
    expect(await attrs(fx.ids.disputed)).toBeUndefined();

    for (const card of await allCards(t)) {
      const was = before.get(card._id)!;
      expect(card.cardName).toBe(was.cardName);
      expect(card.listingTitle).toBe(was.listingTitle);
      expect(card.lastUpdated).toBe(was.lastUpdated);
    }
    const chipCount = (chip: string) => result.chips.find((c) => c.chip === chip)?.cards ?? 0;
    expect(chipCount("TC")).toBe(5);
    expect(chipCount("STAD")).toBe(2);
    expect(chipCount("MAS")).toBe(1);
    expect(result.counts.skippedDispute).toBe(1);
    expect(result.counts.changed).toBe(8);
    expect(result.examples.filter((e) => e.chip === "TC").length).toBe(5);
  });

  test("a generated description follows the chips; an operator's own words stay", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    await t.run((ctx) => ctx.db.patch(fx.ids.alias, { listingDescription: "My own words about this card." }));
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, fx.ids.alias)).listingDescription).toBe("My own words about this card.");
  });

  test("an unedited generated description names the new chip; the title is not rebuilt", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const id = await t
      .withIdentity({ subject: "admin_neo923_backfill", role: "admin" })
      .mutation(api.selectorOptions.addCustomCard, {
        selectorOptionId: fx.leafId,
        cardNumber: "70",
        cardName: "Kansas City Royals",
        teamOnCardIds: [fx.royals],
      });
    // Put it back as a card saved before the rule: no TC, and the description
    // the generator wrote without it.
    const born = await get(t, id);
    expect(born.listingDescription).toContain("Team Card (TC).");
    await t.run((ctx) =>
      ctx.db.patch(id, {
        attributes: undefined,
        listingDescription: born.listingDescription!.replace(/\s*Team Card \(TC\)\./, ""),
      }),
    );
    const before = await get(t, id);
    expect(before.listingDescription).not.toContain("Team Card (TC).");
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    const after = await get(t, id);
    expect(after.attributes).toEqual(["TC"]);
    expect(after.listingDescription).toContain("Team Card (TC).");
    expect(after.listingTitle).toBe(before.listingTitle);
    expect(after.lastUpdated).toBe(before.lastUpdated);
  });

  test("a second run writes nothing", async () => {
    const { t } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    const after = await allCards(t);
    const second = await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect(second.counts.changed).toBe(0);
    expect(second.chips).toEqual([]);
    expect(await allCards(t)).toEqual(after);
  });

  test("an OFH on the name is a chip only while the Tags list holds it", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const id = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: fx.leafId,
        cardNumber: "90",
        cardName: "Tremor / Aftershock MAS / OFH",
        platformData: {},
        sortOrder: 90,
        lastUpdated: 1,
      }),
    );
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    // MAS is a tag of its own wherever it stands (NEO-1109); OFH is not yet.
    expect((await get(t, id)).attributes).toEqual(["MAS"]);
    await t.run((ctx) => ctx.db.insert("attributeTags", { token: "OFH", meaning: { kind: "dropped" }, lastUpdated: 1 }));
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, id)).attributes).toEqual(["MAS", "OFH"]);
    expect((await get(t, id)).cardName).toBe("Tremor / Aftershock MAS / OFH");
  });

  test("a stadium whose name opens with a tag's letters gets STAD and no BC chip", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const id = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: fx.leafId,
        cardNumber: "91",
        cardName: "BC Place Stadium",
        platformData: {},
        sortOrder: 91,
        lastUpdated: 1,
      }),
    );
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, id)).attributes).toEqual(["STAD"]);
  });

  test("pages resume from the cursor and sum to the whole run", async () => {
    const { t } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const first = await t.action(internal.backfillAutoCardChips.run, { ...ARMED, numItems: 4, maxPages: 1 });
    expect(first.isDone).toBe(false);
    expect(first.continueCursor).toBeTruthy();
    const rest = await t.action(internal.backfillAutoCardChips.run, {
      ...ARMED,
      numItems: 4,
      cursor: first.continueCursor,
    });
    expect(rest.isDone).toBe(true);
    expect(first.counts.scanned + rest.counts.scanned).toBe((await allCards(t)).length);
    expect(first.counts.changed + rest.counts.changed).toBe(8);
  });
});

describe("backfill edge names (adversarial)", () => {
  async function extra(names: Array<{ name: string; over?: Partial<Card> }>) {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const hawks = await t.run((ctx) =>
      ctx.db.insert("teams", {
        ...teamRowFields({ location: "Quintana Roo", name: "Tigres" }),
        aliases: ["Tigres de Quintana Roo"],
        sportId: fx.sportId,
        lastUpdated: 1,
      }),
    );
    const ids: Id<"cardChecklist">[] = [];
    let n = 500;
    for (const { name, over } of names) {
      n += 1;
      ids.push(
        await t.run((ctx) =>
          insertTestCard(ctx, {
            selectorOptionId: fx.leafId,
            cardNumber: String(n),
            cardName: name,
            platformData: {},
            sortOrder: n,
            lastUpdated: 7,
            ...over,
          }),
        ),
      );
    }
    return { t, fx, hawks, ids };
  }

  test("a pending player named Park, a linked Central Park, an empty name and a WS card get nothing", async () => {
    const { t, fx, ids } = await extra([
      { name: "Chan Ho Park", over: { pendingPlayerNames: ["Chan Ho Park"] } },
      { name: "Central Park", over: { playerIds: [], pendingPlayerNames: [] } },
      { name: "   " },
      { name: "Kansas City Royals WS", over: { teamOnCardIds: [] } },
      { name: "Team Checklist Kansas City Royals" },
    ]);
    // The second one is given a real linked player so only the player blocks it.
    const judge = (await t.run((ctx) => ctx.db.query("players").first()))!._id;
    await t.run((ctx) => ctx.db.patch(ids[1], { playerIds: [judge], playerLinks: [{ playerId: judge, nameOnCard: "Aaron Judge" }] }));
    void fx;
    const result = await t.action(internal.backfillAutoCardChips.run, ARMED);
    for (const id of ids) expect((await get(t, id)).attributes).toBeUndefined();
    expect(result.counts.scanned).toBeGreaterThan(ids.length);
  });

  test("a Spanish-order name matches through the alias, accents folded", async () => {
    const { t, hawks, ids } = await extra([
      { name: "Tigres de Quintana Roo" },
      { name: "TÍGRES DE QUINTANA ROO" },
    ]);
    for (const id of ids) await t.run((ctx) => ctx.db.patch(id, { teamOnCardIds: [hawks] }));
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, ids[0])).attributes).toEqual(["TC"]);
    // "TÍGRES" is not "Tigres" with one accent folded away: 'í' folds to 'i', so it matches too.
    expect((await get(t, ids[1])).attributes).toEqual(["TC"]);
  });

  test("a card holding two teams is TC when named after either", async () => {
    const { t, fx, hawks, ids } = await extra([{ name: "Tigres" }]);
    await t.run((ctx) => ctx.db.patch(ids[0], { teamOnCardIds: [fx.royals, hawks] }));
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, ids[0])).attributes).toEqual(["TC"]);
  });

  test("a stadium card with a pending player name is left alone, and a disputed stadium is counted", async () => {
    const { t, ids } = await extra([
      { name: "Kauffman Stadium", over: { pendingPlayerNames: ["Salvador Perez"] } },
      {
        name: "Rickwood Field",
        over: {
          sourceDisagreements: [
            {
              field: "players",
              values: [
                { value: ["A"], sources: ["bsc"] },
                { value: ["B"], sources: ["sportlots"] },
              ],
            },
          ],
        },
      },
    ]);
    const result = await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, ids[0])).attributes).toBeUndefined();
    expect((await get(t, ids[1])).attributes).toBeUndefined();
    expect(result.counts.skippedDispute).toBe(2);
  });

  test("a dry run reports a stadium's chip with its example and writes nothing", async () => {
    const { t, ids } = await extra([{ name: "Hawks Field STAD" }]);
    const before = await get(t, ids[0]);
    const result = await t.action(internal.backfillAutoCardChips.run, {});
    expect(result.chips.find((c) => c.chip === "STAD")?.cards).toBeGreaterThan(0);
    expect(result.examples.some((e) => e.cardId === ids[0])).toBe(true);
    expect(await get(t, ids[0])).toEqual(before);
  });

  test("a card whose chip an operator removed is added back (add-only cannot know), and only once", async () => {
    const { t, ids } = await extra([{ name: "Haymarket Park", over: { attributes: [] } }]);
    await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect((await get(t, ids[0])).attributes).toEqual(["STAD"]);
    const second = await t.action(internal.backfillAutoCardChips.run, ARMED);
    expect(second.counts.changed).toBe(0);
  });
});
