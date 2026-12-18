/**
 * NEO-694 — a card must not hold a pending player name that one of its linked
 * names already covers ("Wikelman González" linked, "Wikelman Gonzalez"
 * pending: one name under `normalizeEntityName`), which showed as a further
 * Player row.
 *
 * The writer that left a card in that state is the commit's re-sync merge
 * (`selectorOptions.commitCardChecklistChunk`, the existing-row branch): it
 * unions the row's stored pending names with the incoming card's unresolved ones
 * and removes only the names THIS commit settled, so a spelling the card
 * already had linked from an earlier answer came back as waiting. The insert
 * paths (`buildCardRowForInsert`, which a parallel copy is born through too)
 * and the walk's open (`linkOnOpen`, `linkOnOpenCards`) are pinned here, the
 * open in `tidyCards.linkOnOpenCards.test.ts`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { type NewCardRow } from "./cardRowCreate";
import { buildCardRowForInsert } from "../lib/testing/build-card-row";
import { normalizePlayerName } from "./players";
import { withoutLinkedNames } from "./lib/pendingLinkedNames";
import { insertTestCard } from "../lib/testing/card-row";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_pending_linked_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_pending_linked_001",
  name: "Admin User",
  role: "admin",
};

const LINKED = "Wikelman González";
const PENDING = "Wikelman Gonzalez";

describe("withoutLinkedNames", () => {
  test("drops a pending name whose key a link already has: accents, case and edge space fold", () => {
    expect(withoutLinkedNames([PENDING], [{ nameOnCard: LINKED }])).toEqual([]);
    expect(withoutLinkedNames(["  wikelman GONZALEZ "], [{ nameOnCard: LINKED }])).toEqual([]);
  });

  test("keeps every other name, in order, and a list with no links as it was", () => {
    expect(withoutLinkedNames(["A B", PENDING, "C D"], [{ nameOnCard: LINKED }])).toEqual(["A B", "C D"]);
    expect(withoutLinkedNames([PENDING], undefined)).toEqual([PENDING]);
    expect(withoutLinkedNames([PENDING], [])).toEqual([PENDING]);
  });
});

describe("the insert writer", () => {
  const SELECTOR_ID = "selector-1" as unknown as Id<"selectorOptions">;
  const player = "player-1" as unknown as Id<"players">;
  const card = (overrides: Partial<NewCardRow>): NewCardRow => ({
    selectorOptionId: SELECTOR_ID,
    cardNumber: "10",
    cardName: "Card",
    playerIds: [player],
    playerLinks: [{ playerId: player, nameOnCard: LINKED }],
    teamOnCardIds: [],
    attributes: [],
    platformData: {},
    pendingPlayerNames: [],
    pendingTeamNames: [],
    sortOrder: 0,
    playerNames: [LINKED],
    ...overrides,
  });

  test("buildCardRowForInsert does not write a pending name a link of the same card covers", () => {
    const built = buildCardRowForInsert(
      card({ pendingPlayerNames: [PENDING, "Someone Else"] }),
      { sportValue: "Baseball", setNameValue: "Topps" },
      1_700_000_000_000,
    );
    expect(built.row.pendingPlayerNames).toEqual(["Someone Else"]);
    expect(built.row.playerLinks).toEqual([{ playerId: player, nameOnCard: LINKED }]);
  });

  test("and omits the field when that was the only pending name", () => {
    const built = buildCardRowForInsert(
      card({ pendingPlayerNames: [PENDING] }),
      { sportValue: "Baseball", setNameValue: "Topps" },
      1_700_000_000_000,
    );
    expect(built.row).not.toHaveProperty("pendingPlayerNames");
  });
});

describe("the commit's re-sync merge", () => {
  const makeCard = (players: string[]) => ({
    cardNumber: "1",
    cardName: "Card",
    team: undefined,
    teams: [],
    players,
    attributes: [],
    isRookie: false,
    isRelic: false,
    printRun: undefined,
    autographType: undefined,
    cardVariation: undefined,
    platformData: {},
    unmatched: undefined,
  });

  /** A card already linked to one of two same-name players, then re-synced under the other spelling. */
  async function seed(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const node = (
        level: "sport" | "setName" | "variantType",
        value: string,
        parentId?: Id<"selectorOptions">,
      ) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: {},
          ...(level === "sport" ? {} : { features: { manufacturer: "Topps", season: "2024" } }),
          children: [],
          lastUpdated: Date.now(),
        });
      const sportId = await node("sport", "Baseball");
      const setNameId = await node("setName", "Chrome", sportId);
      await ctx.db.patch(sportId, { children: [setNameId] });
      const variantTypeId = await node("variantType", "Base", setNameId);
      await ctx.db.patch(setNameId, { children: [variantTypeId] });
      const row = (birthYear: number) =>
        ctx.db.insert("players", {
          name: LINKED,
          nameNormalized: normalizePlayerName(LINKED),
          sportId,
          birthYear,
          lastUpdated: Date.now(),
        });
      const linkedPlayer = await row(1980);
      await row(1990);
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantTypeId,
        cardNumber: "1",
        cardName: "Card",
        playerIds: [linkedPlayer],
        playerLinks: [{ playerId: linkedPlayer, nameOnCard: LINKED }],
        platformData: {},
        sortOrder: 0,
        lastUpdated: Date.now(),
      });
      return { sportId, variantTypeId, cardId, linkedPlayer };
    });
  }

  test("a marketplace spelling of a name the card already has linked is not added as a pending name", async () => {
    const t = convexTest(schema, modules);
    const { sportId, variantTypeId, cardId, linkedPlayer } = await seed(t);

    // Two players answer to the name, so the commit cannot link it: it is unreviewed.
    await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [makeCard([PENDING])],
    });

    const row = await t.run((ctx) => ctx.db.get(cardId));
    expect(row?.pendingPlayerNames).toBeUndefined();
    expect(row?.playerLinks).toEqual([{ playerId: linkedPlayer, nameOnCard: LINKED }]);
  });

  test("a name the card has NOT linked is still stamped as waiting", async () => {
    const t = convexTest(schema, modules);
    const { sportId, variantTypeId, cardId } = await seed(t);

    await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [makeCard(["Never Reviewed"])],
    });

    const row = await t.run((ctx) => ctx.db.get(cardId));
    expect(row?.pendingPlayerNames).toEqual(["Never Reviewed"]);
  });
});
