/**
 * NEO-312 — `buildCardRowForInsert` / `insertCardRow`, extracted from the
 * commit's insert branch so a parallel-build copy is born exactly like a
 * synced card (see the module doc in `cardRowCreate.ts`).
 *
 * `buildCardRowForInsert` is pure, so most of this is a plain unit test over
 * its output shape. `insertCardRow` is exercised with `convex-test` for the
 * insert-then-patch write, matching the pattern in `selectorOptions.test.ts`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { buildCardRowForInsert } from "../lib/testing/build-card-row";
import {
  insertCardRow,
  copyFeaturesForParallel,
  cardTagTokens,
  NO_CARD_SPORT_REFUSAL,
  type NewCardRow,
  type CardRowSetContext,
} from "./cardRowCreate";
import type { Id } from "./_generated/dataModel";
import { createCardCountLedger } from "./cardCounts";
import { titleForStoredCard } from "./storedCardTitle";
import { assessNewCardListing } from "./features/listingInputs";
import { NO_CAPTION_WORDS, type CaptionWords } from "./lib/stickerCaption";
import { newCaptionWordRowsCache } from "./lib/captionWordStore";

/**
 * NEO-358 — `insertCardRow` asks every card's sport (`sportId`); NEO-363
 * refuses a card with none.
 */
const NO_SPORT = { sport: async () => undefined };

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

/** A placeholder selectorOptionId for the pure-function tests, which never
 * touch a database. */
const SELECTOR_ID = "selector-1" as unknown as Id<"selectorOptions">;

function baseCard(overrides: Partial<NewCardRow> = {}): NewCardRow {
  return {
    selectorOptionId: SELECTOR_ID,
    cardNumber: "10",
    cardName: "Ken Griffey Jr.",
    playerIds: [],
    playerLinks: [],
    teamOnCardIds: [],
    attributes: [],
    platformData: {},
    pendingPlayerNames: [],
    pendingTeamNames: [],
    sortOrder: 0,
    playerNames: ["Ken Griffey Jr."],
    printedNames: [],
    ...overrides,
  };
}

function baseSet(overrides: Partial<CardRowSetContext> = {}): CardRowSetContext {
  return {
    sportValue: "Baseball",
    setNameValue: "Topps",
    ...overrides,
  };
}

describe("buildCardRowForInsert — the sticker caption's words (NEO-856)", () => {
  const donruss = (words: CaptionWords) =>
    buildCardRowForInsert(
      baseCard({ cardNumber: "5" }),
      baseSet({ setNameValue: "Donruss", titleLevels: [{ name: "Diamond Kings" }, { name: "Gold" }], year: "2024" } as Partial<CardRowSetContext>),
      1_700_000_000_000,
      words,
    ).row.stickerCaption;

  test("born with the table's abbreviation, before any piece drops", () => {
    expect(donruss({ ...NO_CAPTION_WORDS, abbreviations: [{ key: "diamond king", short: "DK" }] })).toBe("DK Gold #5 Griffey");
  });

  test("an empty table says the full names", () => {
    expect(donruss(NO_CAPTION_WORDS)).toBe("Diamond King Gold #5");
  });
});

describe("cardTagTokens — the chips a new card is born with that the vocabulary may speak to (NEO-915)", () => {
  test("a team card asks for TC", () => {
    expect(cardTagTokens({ attributes: [], teamCard: true })).toContain("TC");
  });

  test("a card that is not a team card does not ask for TC", () => {
    expect(cardTagTokens({ attributes: [] })).not.toContain("TC");
  });

  test("TC comes after the chips the card arrived with", () => {
    expect(cardTagTokens({ attributes: ["SP"], teamCard: true })).toEqual(["SP", "TC"]);
  });
});

describe("buildCardRowForInsert — imageUrls is never written", () => {
  test("the built row carries no imageUrls key at all", () => {
    const built = buildCardRowForInsert(baseCard(), baseSet(), 1_700_000_000_000);
    expect(built.row).not.toHaveProperty("imageUrls");
  });
});

describe("buildCardRowForInsert — carried fields (M3)", () => {
  test("a plain commit (no `carried`) writes none of the carried keys", () => {
    const built = buildCardRowForInsert(baseCard(), baseSet(), 1_700_000_000_000);
    for (const key of [
      "teamCheckDoneAt",
      "teamCheckOutcome",
      "bscTeamName",
      "teamNoneConfirmedAt",
      "teamNoneConfirmedByUserId",
      "variationOfCardId",
      "variationParentManual",
    ]) {
      expect(built.row).not.toHaveProperty(key);
    }
  });

  test("a copy's variationOfCardId is carried through verbatim", () => {
    const parentId = "parent-card-1" as unknown as Id<"cardChecklist">;
    const built = buildCardRowForInsert(
      baseCard({ carried: { variationOfCardId: parentId, variationParentManual: true } }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.variationOfCardId).toBe(parentId);
    expect(built.row.variationParentManual).toBe(true);
  });

  test("a carried team ruling (teamCheckDoneAt, bscTeamName) is copied, not recomputed", () => {
    const built = buildCardRowForInsert(
      baseCard({
        carried: {
          teamCheckDoneAt: 1_690_000_000_000,
          bscTeamName: "New York Yankees",
        },
      }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.teamCheckDoneAt).toBe(1_690_000_000_000);
    expect(built.row.bscTeamName).toBe("New York Yankees");
  });

  test("NEO-345: a carried teamCheckOutcome travels with its stamp", () => {
    for (const outcome of ["answered", "gaveUp"] as const) {
      const built = buildCardRowForInsert(
        baseCard({
          carried: { teamCheckDoneAt: 1_690_000_000_000, teamCheckOutcome: outcome },
        }),
        baseSet(),
        1_700_000_000_000,
      );
      expect(built.row.teamCheckOutcome).toBe(outcome);
    }
  });

  test("a carried field explicitly undefined is omitted, not written as undefined", () => {
    // `teamNoneConfirmedByUserId` present in the `carried` object but the
    // caller passed no value: the row must not carry the key at all, the same
    // as if `carried` had never mentioned it.
    const built = buildCardRowForInsert(
      baseCard({ carried: { teamNoneConfirmedByUserId: undefined } }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row).not.toHaveProperty("teamNoneConfirmedByUserId");
  });
});

describe("buildCardRowForInsert — never stores autographType", () => {
  test("autographType is neither stored nor a source of autographed (NEO-345)", () => {
    const built = buildCardRowForInsert(
      baseCard({ autographType: "On-Card Auto", attributes: ["AU"] }),
      baseSet({ inheritedFeatures: { autographed: "None" } }),
      1_700_000_000_000,
    );
    expect(built.row).not.toHaveProperty("autographType");
    // AU with no leaf format: the inherited "None" stands; no signer seeded.
    expect(built.row.features?.autographed).toBe("None");
    expect(built.row.features?.signedBy).toBeUndefined();
  });

  test("SportLots' literal \"Unknown\" is no longer read as On Card", () => {
    const built = buildCardRowForInsert(
      baseCard({ autographType: "Unknown", attributes: ["AU"] }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.features?.autographed).toBeUndefined();
  });

  test("an already-autographed inherited feature does not overwrite an existing signedBy", () => {
    const built = buildCardRowForInsert(
      baseCard({ playerNames: ["Ken Griffey Jr."] }),
      baseSet({ inheritedFeatures: { autographed: "Yes", signedBy: "Someone Else" } }),
      1_700_000_000_000,
    );
    expect(built.row.features?.signedBy).toBe("Someone Else");
  });
});

describe("buildCardRowForInsert — the leaf's autographFormat (NEO-345)", () => {
  const leaf = (format: string, extra: Record<string, string> = {}) =>
    baseSet({
      inheritedFeatures: { autographed: "None", autographFormat: format, ...extra },
    });

  test.each(["On Card", "Sticker/Label"])(
    "an AU card under a %s leaf is born autographed with it, Signed By seeded",
    (format) => {
      const built = buildCardRowForInsert(
        baseCard({ attributes: ["AU"], playerNames: ["Ken Griffey Jr."] }),
        leaf(format),
        1_700_000_000_000,
      );
      expect(built.row.features?.autographed).toBe(format);
      expect(built.row.features?.signedBy).toBe("Ken Griffey Jr.");
    },
  );

  test("a dual auto's Signed By names both players, in order", () => {
    const built = buildCardRowForInsert(
      baseCard({ attributes: ["AU"], playerNames: ["Ken Griffey Jr.", "Ken Griffey Sr."] }),
      leaf("On Card"),
      1_700_000_000_000,
    );
    expect(built.row.features?.signedBy).toBe("Ken Griffey Jr., Ken Griffey Sr.");
  });

  test("a card WITHOUT AU under a formatted leaf stays None, no signer", () => {
    const built = buildCardRowForInsert(
      baseCard({ attributes: ["RC"] }),
      leaf("On Card"),
      1_700_000_000_000,
    );
    expect(built.row.features?.autographed).toBe("None");
    expect(built.row.features?.signedBy).toBeUndefined();
  });

  test("the leaf's format never lands on the card's own features", () => {
    for (const attributes of [["AU"], []]) {
      const built = buildCardRowForInsert(
        baseCard({ attributes }),
        leaf("Sticker/Label"),
        1_700_000_000_000,
      );
      expect(built.row.features).not.toHaveProperty("autographFormat");
    }
  });

  test("fill-empty: a parallel copy's own autographed (its base features) is kept", () => {
    const built = buildCardRowForInsert(
      baseCard({
        attributes: ["AU"],
        baseFeatures: { autographed: "On Card", signedBy: "Ken Griffey Jr." },
      }),
      leaf("Sticker/Label"),
      1_700_000_000_000,
    );
    expect(built.row.features?.autographed).toBe("On Card");
    expect(built.row.features?.signedBy).toBe("Ken Griffey Jr.");
  });

  test("an operator's existing Signed By on the snapshot is not overwritten", () => {
    const built = buildCardRowForInsert(
      baseCard({ attributes: ["AU"], playerNames: ["Ken Griffey Jr."] }),
      leaf("On Card", { signedBy: "Someone Else" }),
      1_700_000_000_000,
    );
    expect(built.row.features?.autographed).toBe("On Card");
    expect(built.row.features?.signedBy).toBe("Someone Else");
  });

  test("the listing title says AUTO whenever AU is on, format or not (NEO-693 D4)", () => {
    const formatted = buildCardRowForInsert(
      baseCard({ attributes: ["AU"] }),
      leaf("On Card"),
      1_700_000_000_000,
    );
    const unformatted = buildCardRowForInsert(
      baseCard({ attributes: ["AU"] }),
      baseSet({ inheritedFeatures: { autographed: "None" } }),
      1_700_000_000_000,
    );
    expect(formatted.row.listingTitle).toMatch(/\bAUTO\b/);
    expect(unformatted.row.listingTitle).toMatch(/\bAUTO\b/);
    // The format is the leaf's: only the formatted card stores one.
    expect(formatted.row.features?.autographed).toBe("On Card");
    expect(unformatted.row.features?.autographed).toBe("None");
  });
});

describe("buildCardRowForInsert — features precedence (NEO-71-74)", () => {
  test("a card-observed fact beats the inherited set-level feature", () => {
    const built = buildCardRowForInsert(
      baseCard({ cardVariation: "Gold Refractor" }),
      baseSet({ inheritedFeatures: { parallelName: "Base" } }),
      1_700_000_000_000,
    );
    expect(built.row.features?.parallelName).toBe("Gold Refractor");
  });

  test("with no observed fact, the inherited feature survives unchanged", () => {
    const built = buildCardRowForInsert(
      baseCard(),
      baseSet({ inheritedFeatures: { parallelName: "Gold Foil" } }),
      1_700_000_000_000,
    );
    expect(built.row.features?.parallelName).toBe("Gold Foil");
  });
});

// NEO-693: a card's traits are its chips and nothing else.
describe("buildCardRowForInsert — traits are chips (NEO-693)", () => {
  const NOW = 1_700_000_000_000;
  const TRAIT_KEYS = ["shortPrint", "isRookie", "isRelic", "isReprint", "isCaseHit", "isProspect"];

  test("the isRookie / isRelic columns are never written, and no trait key reaches features", () => {
    const built = buildCardRowForInsert(
      baseCard({ attributes: ["RC", "RELIC", "SP"], isRookie: true, isRelic: true, isProspect: true }),
      baseSet({
        inheritedFeatures: {
          shortPrint: "SP",
          isRookie: "true",
          isReprint: "true",
          isCaseHit: "true",
          isProspect: "true",
          isRelic: "true",
          cardSize: "Standard",
        },
      }),
      NOW,
    );
    expect(built.row).not.toHaveProperty("isRookie");
    expect(built.row).not.toHaveProperty("isRelic");
    for (const key of TRAIT_KEYS) expect(built.row.features ?? {}).not.toHaveProperty(key);
    expect(built.row.features?.cardSize).toBe("Standard");
  });

  test("typed flags are folded into chips after the card's own", () => {
    const built = buildCardRowForInsert(
      baseCard({ attributes: ["AU"], isRookie: true, isRelic: true, isProspect: true }),
      baseSet(),
      NOW,
    );
    expect(built.row.attributes).toEqual(["AU", "RC", "RELIC", "PROSPECT"]);
  });

  test("the leaf's trait defaults are born as chips: attributes union node defaults", () => {
    const built = buildCardRowForInsert(
      baseCard({ attributes: ["RC"] }),
      baseSet({
        inheritedFeatures: { shortPrint: "SSP", isReprint: "true", isCaseHit: "true", isRookie: "true" },
      }),
      NOW,
    );
    expect(built.row.attributes).toEqual(["RC", "SSP", "REPRINT", "CASEHIT"]);
  });

  test("a card with nothing to record keeps the attributes it came with", () => {
    expect(buildCardRowForInsert(baseCard({ attributes: [] }), baseSet(), NOW).row.attributes).toEqual([]);
    expect(
      buildCardRowForInsert(baseCard({ attributes: undefined }), baseSet(), NOW).row.attributes,
    ).toBeUndefined();
  });

  test("a checklist variation row is born with VAR whether or not it has a name", () => {
    const named = buildCardRowForInsert(
      baseCard({ isVariation: true, cardVariation: "Sliding" }),
      baseSet(),
      NOW,
    );
    const nameless = buildCardRowForInsert(baseCard({ isVariation: true }), baseSet(), NOW);
    expect(named.row.attributes).toEqual(["VAR"]);
    expect(named.row.cardVariation).toBe("Sliding");
    expect(nameless.row.attributes).toEqual(["VAR"]);
    expect(nameless.row.cardVariation).toBeUndefined();
    // A BSC "VAR" token already on the card is the chip: never doubled.
    expect(
      buildCardRowForInsert(baseCard({ attributes: ["VAR"], isVariation: true }), baseSet(), NOW).row
        .attributes,
    ).toEqual(["VAR"]);
  });

  test("a parallel copy keeps its source's chips only: the leaf's defaults are not applied again", () => {
    const built = buildCardRowForInsert(
      baseCard({
        attributes: ["AU", "SP"],
        baseFeatures: { cardType: "Parallel", shortPrint: "SP", isRookie: "true", signedBy: "Ken" },
      }),
      baseSet({ inheritedFeatures: { shortPrint: "SSP", isReprint: "true" } }),
      NOW,
    );
    expect(built.row.attributes).toEqual(["AU", "SP"]);
    // An older source that still carries trait keys does not hand them on.
    for (const key of TRAIT_KEYS) expect(built.row.features ?? {}).not.toHaveProperty(key);
    expect(built.row.features?.signedBy).toBe("Ken");
  });

  test("cardError is written once at birth, trimmed; blank writes nothing", () => {
    const withNote = buildCardRowForInsert(
      baseCard({ attributes: ["UER"], cardError: "  Wrong birth year  " }),
      baseSet(),
      NOW,
    );
    expect(withNote.row.cardError).toBe("Wrong birth year");
    expect(buildCardRowForInsert(baseCard({ cardError: "   " }), baseSet(), NOW).row).not.toHaveProperty(
      "cardError",
    );
    expect(buildCardRowForInsert(baseCard(), baseSet(), NOW).row).not.toHaveProperty("cardError");
  });
});

describe("buildCardRowForInsert — listing text and sortOrder", () => {
  test("listingTitle and listingDescription are generated, not left blank", () => {
    const built = buildCardRowForInsert(baseCard(), baseSet(), 1_700_000_000_000);
    expect(built.row.listingTitle).toBeTruthy();
    expect(built.row.listingDescription).toBeTruthy();
  });

  test("NEO-363: the title is never blank, even for a card with nothing else to say", () => {
    const built = buildCardRowForInsert(
      baseCard({ cardNumber: "", cardName: "", playerNames: [] }),
      { sportValue: "" },
      1_700_000_000_000,
    );
    expect(built.row.listingTitle.trim().length).toBeGreaterThan(0);
  });

  test("NEO-363: a blank operator title falls back to the generated one", () => {
    const generated = buildCardRowForInsert(baseCard(), baseSet(), 1_700_000_000_000);
    const answered = buildCardRowForInsert(
      baseCard({ listingTitle: "   " }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(answered.row.listingTitle).toBe(generated.row.listingTitle);
  });

  test("sortOrder and lastUpdated come from the caller and the clock, respectively", () => {
    const built = buildCardRowForInsert(baseCard({ sortOrder: 42 }), baseSet(), 1_700_000_000_000);
    expect(built.row.sortOrder).toBe(42);
    expect(built.row.lastUpdated).toBe(1_700_000_000_000);
  });

  test("pendingPlayerNames/pendingTeamNames are omitted from the row when empty", () => {
    const built = buildCardRowForInsert(baseCard(), baseSet(), 1_700_000_000_000);
    expect(built.row).not.toHaveProperty("pendingPlayerNames");
    expect(built.row).not.toHaveProperty("pendingTeamNames");
  });

  test("a non-empty pendingPlayerNames is written through", () => {
    const built = buildCardRowForInsert(
      baseCard({ pendingPlayerNames: ["Unreviewed Name"] }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.pendingPlayerNames).toEqual(["Unreviewed Name"]);
  });
});

describe("buildCardRowForInsert — the cameos a card is born with (NEO-528)", () => {
  const cameo = (id: string, name: string) => ({ playerId: id as unknown as Id<"players">, name });
  const own = "player-own" as unknown as Id<"players">;

  test("a cameo is stored and named in the title and the description, after the card's player", () => {
    const built = buildCardRowForInsert(
      baseCard({ cameos: [cameo("p-ohtani", "Shohei Ohtani")] }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.secondaryPlayerIds).toEqual(["p-ohtani"]);
    expect(built.row.listingTitle).toContain("Ken Griffey Jr. & Shohei Ohtani");
    expect(built.row.listingDescription).toContain("Cameo: Shohei Ohtani.");
  });

  test("a cameo who is the card's own player (by id) is said once and not stored as a cameo", () => {
    const built = buildCardRowForInsert(
      baseCard({
        playerIds: [own],
        playerLinks: [{ playerId: own, nameOnCard: "Ken Griffey Jr." }],
        cameos: [cameo(own as string, "Ken Griffey Jr."), cameo("p-ohtani", "Shohei Ohtani")],
      }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.secondaryPlayerIds).toEqual(["p-ohtani"]);
    expect(built.row.listingTitle).not.toMatch(/Ken Griffey Jr\..*Ken Griffey Jr\./);
    expect(built.row.listingDescription).not.toContain("Cameo: Ken Griffey Jr.");
  });

  test("a repeated cameo is stored and named once; the list keeps its order", () => {
    const built = buildCardRowForInsert(
      baseCard({
        cameos: [cameo("p-a", "Al Bo"), cameo("p-b", "Cy Di"), cameo("p-a", "Al Bo")],
      }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row.secondaryPlayerIds).toEqual(["p-a", "p-b"]);
    expect(built.row.listingTitle).toContain("& Al Bo & Cy Di");
    expect((built.row.listingTitle.match(/Al Bo/g) ?? []).length).toBe(1);
  });

  test("a card with only its own player as a cameo is born with no cameo field at all", () => {
    const built = buildCardRowForInsert(
      baseCard({ playerIds: [own], cameos: [cameo(own as string, "Ken Griffey Jr.")] }),
      baseSet(),
      1_700_000_000_000,
    );
    expect(built.row).not.toHaveProperty("secondaryPlayerIds");
    expect(built.row.listingDescription).not.toContain("Cameo");
  });
});

describe("insertCardRow — keepSku (NEO-312 R2)", () => {
  test("a keepSku is written verbatim instead of generating a fresh SKU", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, indexing } = await seedSelectorOption(t);
    const cardId = await t.run(async (ctx) =>
      insertCardRow(
        ctx,
        baseCard({ selectorOptionId, keepSku: "NB-BB-OLD-SKU" }),
        baseSet({ sportSkuCode: "BB" }),
        indexing,
        createCardCountLedger(),
      ),
    );
    const row = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(row?.sku).toBe("NB-BB-OLD-SKU");
  });

  test("with no keepSku, a fresh SKU is generated for each insert", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, indexing } = await seedSelectorOption(t);
    const id1 = await t.run(async (ctx) =>
      insertCardRow(ctx, baseCard({ selectorOptionId, cardNumber: "1" }), baseSet({ sportSkuCode: "BB" }), indexing, createCardCountLedger()),
    );
    const id2 = await t.run(async (ctx) =>
      insertCardRow(ctx, baseCard({ selectorOptionId, cardNumber: "2" }), baseSet({ sportSkuCode: "BB" }), indexing, createCardCountLedger()),
    );
    const [row1, row2] = await t.run(async (ctx) => [
      await ctx.db.get(id1),
      await ctx.db.get(id2),
    ]);
    expect(row1?.sku).not.toBe(row2?.sku);
  });
});

describe("insertCardRow — the sticker caption reads the player's own short caption name (NEO-856)", () => {
  const pcaSet = baseSet({
    year: "2024",
    manufacturer: "Topps",
    setNameValue: "Chrome",
    // NEO-1056: too long for the number beside it, so the fallbacks run and the short name is tried.
    titleLevels: [{ name: "Rookie Variation Autographs" }],
  } as Partial<CardRowSetContext>);

  async function insertWith(
    t: ReturnType<typeof convexTest>,
    shortCaptionName: string | undefined,
    cache?: ReturnType<typeof newCaptionWordRowsCache>,
  ) {
    const { selectorOptionId, sportId, indexing } = await seedSelectorOption(t);
    const pca = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Pete Crow-Armstrong",
        nameNormalized: "armstrong crow pete",
        sportId,
        ...(shortCaptionName ? { shortCaptionName } : {}),
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const cardId = await t.run(async (ctx) =>
      insertCardRow(
        ctx,
        baseCard({
          selectorOptionId,
          cardNumber: "RVA-27",
          cardName: "Pete Crow-Armstrong",
          playerIds: [pca],
          playerLinks: [{ playerId: pca, nameOnCard: "Pete Crow-Armstrong" }],
          playerNames: ["Pete Crow-Armstrong"],
        }),
        pcaSet,
        { ...indexing, ...(cache ? { captionCache: cache } : {}) },
        createCardCountLedger(),
      ),
    );
    return (await t.run(async (ctx) => ctx.db.get(cardId)))!.stickerCaption;
  }

  test("a player with a short caption name is born with it, found by id", async () => {
    expect(await insertWith(convexTest(schema, modules), "PCA")).toBe("#RVA-27 PCA");
  });

  test("a player without one is born with the caption as before", async () => {
    // No short name, so the set comes back beside the number (NEO-1056).
    expect(await insertWith(convexTest(schema, modules), undefined)).toBe("Chrome #RVA-27");
  });

  test("a page's cache reads each player once for every card it inserts", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, sportId, indexing } = await seedSelectorOption(t);
    const pca = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Pete Crow-Armstrong",
        nameNormalized: "armstrong crow pete",
        sportId,
        shortCaptionName: "PCA",
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const cache = newCaptionWordRowsCache();
    const captions = await t.run(async (ctx) => {
      const out: Array<string | undefined> = [];
      for (const n of ["RVA-27", "RVA-28"]) {
        const id = await insertCardRow(
          ctx,
          baseCard({
            selectorOptionId,
            cardNumber: n,
            cardName: "Pete Crow-Armstrong",
            playerIds: [pca],
            playerLinks: [{ playerId: pca, nameOnCard: "Pete Crow-Armstrong" }],
            playerNames: ["Pete Crow-Armstrong"],
          }),
          pcaSet,
          { ...indexing, captionCache: cache },
          createCardCountLedger(),
        );
        out.push((await ctx.db.get(id))!.stickerCaption);
      }
      return out;
    });
    expect(captions).toEqual(["#RVA-27 PCA", "#RVA-28 PCA"]);
    expect([...cache.shortNames]).toEqual([[pca as string, "PCA"]]);
  });
});

describe("NEO-978 — a card born with a known autograph type is born signed", () => {
  const build = (card: Partial<NewCardRow>, features: Record<string, string>) =>
    buildCardRowForInsert(baseCard(card), baseSet({ inheritedFeatures: features }), 1_700_000_000_000, NO_CAPTION_WORDS).row;

  test("a row's Sticker/Label: AU, the type and AUTO once in the title", () => {
    const row = build({ attributes: ["RC"] }, { autographed: "Sticker/Label" });
    expect(row.attributes).toEqual(["RC", "AU"]);
    expect(row.features?.autographed).toBe("Sticker/Label");
    expect(row.listingTitle.match(/AUTO/gi)).toHaveLength(1);
  });

  test("a mixed row's Autograph format signs only the card that has AU", () => {
    const row = { autographed: "None", autographFormat: "On Card" };
    expect(build({ attributes: ["AU"] }, row).features?.autographed).toBe("On Card");
    const plain = build({ attributes: ["RC"] }, row);
    expect(plain.attributes).toEqual(["RC"]);
    expect(plain.features?.autographed).toBe("None");
    expect(plain.listingTitle).not.toMatch(/AUTO/i);
  });

  test("the title previewed before save is the one stored", () => {
    const set = baseSet({ inheritedFeatures: { autographed: "On Card" } });
    const { assessment } = assessNewCardListing(baseCard(), set, { playerNames: ["Ken Griffey Jr."], cardName: "Ken Griffey Jr." });
    expect(assessment.title).toBe(build({}, { autographed: "On Card" }).listingTitle);
  });
});

describe("copyFeaturesForParallel", () => {
  test("NEO-978: a source's known type survives a parallel that says None, inherited or not; the parallel's own type wins", () => {
    const copy = (insert: string, parallel: string) =>
      copyFeaturesForParallel({
        insertSnapshot: { autographed: insert },
        parallelSnapshot: { autographed: parallel },
        insertCardFeatures: { autographed: "Sticker/Label" },
      }).autographed;
    expect(copy("Sticker/Label", "None")).toBe("Sticker/Label");
    expect(copy("None", "None")).toBe("Sticker/Label");
    expect(copy("None", "On Card")).toBe("On Card");
  });

  test("the parallel's own snapshot is the base", () => {
    const out = copyFeaturesForParallel({
      insertSnapshot: { cardType: "Insert" },
      parallelSnapshot: { cardType: "Parallel", parallelName: "Gold Foil" },
      insertCardFeatures: undefined,
    });
    expect(out).toEqual({ cardType: "Parallel", parallelName: "Gold Foil" });
  });

  test("a card-level fact (differs from the insert's own snapshot) is carried onto the copy", () => {
    const out = copyFeaturesForParallel({
      insertSnapshot: { cardType: "Insert", autographed: "None" },
      parallelSnapshot: { cardType: "Parallel", parallelName: "Gold Foil" },
      insertCardFeatures: { cardType: "Insert", autographed: "Yes", signedBy: "Ken Griffey Jr." },
    });
    expect(out.autographed).toBe("Yes");
    expect(out.signedBy).toBe("Ken Griffey Jr.");
  });

  test("a fact merely inherited on the insert card (equal to its snapshot) is not carried", () => {
    const out = copyFeaturesForParallel({
      insertSnapshot: { cardType: "Insert", isRookie: "false" },
      parallelSnapshot: { cardType: "Parallel" },
      insertCardFeatures: { cardType: "Insert", isRookie: "false" },
    });
    expect(out.isRookie).toBeUndefined();
  });

  test("the parallel's snapshot wins on PARALLEL_FACT_KEYS even if the insert card disagrees", () => {
    const out = copyFeaturesForParallel({
      insertSnapshot: { cardType: "Insert" },
      parallelSnapshot: { cardType: "Parallel", parallelName: "Gold Foil" },
      insertCardFeatures: { cardType: "SomethingElse", parallelName: "Wrong Name" },
    });
    expect(out.cardType).toBe("Parallel");
    expect(out.parallelName).toBe("Gold Foil");
  });

  test("a non-parallel-fact key the parallel's own snapshot already set (an operator edit) wins over the insert card", () => {
    const out = copyFeaturesForParallel({
      insertSnapshot: { shortPrint: "false" },
      parallelSnapshot: { shortPrint: "true" },
      insertCardFeatures: { shortPrint: "not-true-not-false" },
    });
    expect(out.shortPrint).toBe("true");
  });
});

/**
 * An insert row under a sport, and the `CardRowIndexing` that answers with
 * that sport (what the commit chunk's `cardSport` would walk to).
 */
async function seedSelectorOption(t: ReturnType<typeof convexTest>): Promise<{
  selectorOptionId: Id<"selectorOptions">;
  sportId: Id<"selectorOptions">;
  indexing: { sport: () => Promise<Id<"selectorOptions">> };
}> {
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const selectorOptionId = await ctx.db.insert("selectorOptions", {
      level: "insert",
      value: "Refractor",
      parentId: sportId,
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    return { selectorOptionId, sportId };
  });
  // Built outside `t.run`, whose result must be plain data.
  return { ...ids, indexing: { sport: async () => ids.sportId } };
}

describe("insertCardRow — insert-then-patch, no imageUrls, no enrichment scheduled", () => {
  test("inserts a row with no imageUrls and then patches in a SKU", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, indexing } = await seedSelectorOption(t);
    const cardId = await t.run(async (ctx) =>
      insertCardRow(
        ctx,
        baseCard({ selectorOptionId }),
        baseSet({ sportSkuCode: "BB" }),
        indexing,
        createCardCountLedger(),
      ),
    );
    const row = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty("imageUrls");
    expect(row?.sku).toBeTruthy();
    expect(row?.sku).toMatch(/^NB-BB-/);
  });

  test("NEO-363: stamps the card's sport", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, sportId, indexing } = await seedSelectorOption(t);
    const cardId = await t.run(async (ctx) =>
      insertCardRow(ctx, baseCard({ selectorOptionId }), baseSet(), indexing, createCardCountLedger()),
    );
    const row = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(row?.sportId).toBe(sportId);
  });

  test("NEO-363: refuses a card with no sport above it and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId } = await seedSelectorOption(t);
    await expect(
      t.run(async (ctx) =>
        insertCardRow(ctx, baseCard({ selectorOptionId }), baseSet(), NO_SPORT, createCardCountLedger()),
      ),
    ).rejects.toThrow(NO_CARD_SPORT_REFUSAL);
    const cards = await t.run(async (ctx) => ctx.db.query("cardChecklist").collect());
    expect(cards).toEqual([]);
  });

  test("NEO-743: a card born with a defined tag chip reads the vocabulary for its title and description", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, indexing } = await seedSelectorOption(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("attributeTags", {
        token: "XYZ",
        meaning: { kind: "named", name: "Cross Zone" },
        lastUpdated: 1_700_000_000_000,
      });
    });
    const cardId = await t.run(async (ctx) =>
      insertCardRow(
        ctx,
        baseCard({ selectorOptionId, attributes: ["xyz", "Foo"] }),
        baseSet(),
        { ...indexing, tagCache: {} },
        createCardCountLedger(),
      ),
    );
    const row = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(row?.listingTitle).not.toContain("XYZ");
    expect(row?.listingTitle).toContain("Foo");
    expect(row?.listingDescription).toContain("Cross Zone (XYZ).");
    expect(row?.listingDescription).toContain("Attribute: Foo.");
  });

  test("queues no scheduled function (no team enrichment) for a plain insert", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, indexing } = await seedSelectorOption(t);
    await t.run(async (ctx) =>
      insertCardRow(ctx, baseCard({ selectorOptionId }), baseSet(), indexing, createCardCountLedger()),
    );
    const scheduled = await t.run(async (ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    expect(scheduled).toHaveLength(0);
  });
});

describe("buildCardRowForInsert — a parallel copy's parallelName (NEO-321)", () => {
  const NOW = 1_700_000_000_000;

  test("the parallel's NB name wins over the snapshot's inherited 'Base' and lands in the title", () => {
    const built = buildCardRowForInsert(
      baseCard({
        baseFeatures: { cardType: "Parallel", parallelName: "Base" },
        parallelName: "Gold Wave Refractors",
      }),
      baseSet(),
      NOW,
    );
    expect(built.row.features?.parallelName).toBe("Gold Wave Refractors");
    expect(built.row.listingTitle).toContain("Gold Wave Refractors");
  });

  test("it also wins over a copied variation's cardVariation, which keeps its own title token", () => {
    const built = buildCardRowForInsert(
      baseCard({
        cardVariation: "Image Variation",
        baseFeatures: { cardType: "Parallel", parallelName: "Base" },
        parallelName: "Gold Wave",
      }),
      baseSet(),
      NOW,
    );
    expect(built.row.features?.parallelName).toBe("Gold Wave");
    expect(built.row.cardVariation).toBe("Image Variation");
    expect(built.row.listingTitle).toContain("Gold Wave");
    expect(built.row.listingTitle).toContain("Image Variation");
  });

  test("without it (the commit path) nothing changes: 'Base' stays and no parallel token is titled", () => {
    const withNothing = buildCardRowForInsert(
      baseCard({ baseFeatures: { cardType: "Base", parallelName: "Base" } }),
      baseSet(),
      NOW,
    );
    expect(withNothing.row.features?.parallelName).toBe("Base");
    const blank = buildCardRowForInsert(
      baseCard({ baseFeatures: { cardType: "Base", parallelName: "Base" }, parallelName: "   " }),
      baseSet(),
      NOW,
    );
    expect(blank.row.features?.parallelName).toBe("Base");
    expect(blank.row.listingTitle).toBe(withNothing.row.listingTitle);
  });
});

describe("buildCardRowForInsert — the card's own name is in its born title (NEO-645)", () => {
  test("a card named for something that is not a player carries the name; a placeholder or the player's own name changes nothing", () => {
    const set = baseSet();
    const player = buildCardRowForInsert(baseCard(), set, 1).row.listingTitle;
    const named = buildCardRowForInsert(
      baseCard({ cardName: "Team Card", playerNames: [] }),
      set,
      1,
    ).row.listingTitle;
    expect(named).toContain("Team Card");
    const placeholder = buildCardRowForInsert(
      baseCard({ cardName: "Card #10", playerNames: [] }),
      set,
      1,
    ).row.listingTitle;
    expect(placeholder).not.toContain("Card #");
    // "Ken Griffey Jr." is the player's own name: the title says it once.
    expect(player.match(/Ken Griffey Jr\./g)).toHaveLength(1);
    // NEO-742: a name of its own stands where the player goes, and the player
    // is not named again.
    const own = buildCardRowForInsert(baseCard({ cardName: "It Takes Two CPC" }), set, 1).row
      .listingTitle;
    expect(own).toContain("It Takes Two CPC");
    expect(own).not.toContain("Griffey");
  });
});

describe("buildCardRowForInsert — a card committed on a parallel leaf names the leaf (NEO-535)", () => {
  // The leaf's snapshot inherited "Base" from a Parallel type; the chain says
  // the leaf IS a parallel (`parallelLeafValue`, set only on that role).
  const leafSet = baseSet({
    setNameValue: "Bowman",
    inheritedFeatures: { season: "2026", manufacturer: "Bowman", parallelName: "Base" },
    insertNameValue: "Anime",
    insertIsRole: true,
    parallelLeafValue: "Anime Red Refractors",
  });

  test("the commit (no parallelName passed) is born like a parallel copy", () => {
    const committed = buildCardRowForInsert(baseCard({ cardNumber: "BA-3", cardName: "Murakami", playerNames: ["Murakami"] }), leafSet, 1);
    const copied = buildCardRowForInsert(
      baseCard({ cardNumber: "BA-3", cardName: "Murakami", playerNames: ["Murakami"], parallelName: "Anime Red Refractors" }),
      leafSet,
      1,
    );
    expect(committed.row.features?.parallelName).toBe("Anime Red Refractors");
    expect(committed.row.listingTitle).toBe(copied.row.listingTitle);
    expect(committed.row.listingTitle).toContain("2026 Bowman Anime Red Refractors Parallel Murakami");
  });

  test("off a parallel leaf nothing changes: the snapshot's name stands", () => {
    const row = buildCardRowForInsert(
      baseCard(),
      baseSet({ inheritedFeatures: { season: "2026", parallelName: "Refractor" } }),
      1,
    );
    expect(row.row.features?.parallelName).toBe("Refractor");
  });
});

describe("buildCardRowForInsert — a team gives up its location first (NEO-606)", () => {
  // "<filler> Ken Griffey Jr. #10" is 70 characters with a 50-character set
  // name: no room for "New York Yankees" (87), not even with all six NEO-711
  // small trims ("#", the periods, "Jr": 82), room for "Yankees" (78) at step
  // 12. NEO-711 moved the set name from 46 to 50 characters: at 46 the trims
  // alone fit (pinned below).
  const set = (length = 50): CardRowSetContext => baseSet({ setNameValue: "Q".repeat(length) });
  const teamed = (teamSplits?: { location: string; name: string }[], length?: number) =>
    buildCardRowForInsert(
      baseCard({ teamNames: ["New York Yankees"], teamSplits }),
      set(length),
      1_700_000_000_000,
    ).row.listingTitle;

  test("a split team is stored under its nickname", () => {
    const title = teamed([{ location: "New York", name: "Yankees" }]);
    expect(title.endsWith("#10 Yankees")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(80);
  });

  test("the same card without the split drops the team whole", () => {
    const title = teamed(undefined);
    expect(title).not.toContain("Yankees");
    expect(title).not.toContain("New York");
  });

  // NEO-711 (Jason, 2026-12-01) — "Jr" moved from trim 5 to cut step 13, so
  // the trims no longer fit this card. It was "... Ken Griffey 10 New York
  // Yankees" both ways.
  test("NEO-711: with a 46-character set name the trims do not fit; the split team gives up its city (12), the unsplit one keeps it and \"Jr.\" goes (13)", () => {
    // 83 characters untrimmed; trims 1 ("#") and 2 (periods) free 2.
    expect(teamed([{ location: "New York", name: "Yankees" }], 46)).toBe(
      `${"Q".repeat(46)} Ken Griffey Jr. #10 Yankees`,
    );
    expect(teamed(undefined, 46)).toBe(`${"Q".repeat(46)} Ken Griffey #10 New York Yankees`);
  });
});

describe("buildCardRowForInsert — the row's default Print run (NEO-710)", () => {
  const NOW = 1_700_000_000_000;
  const withDefault = (run: string) =>
    baseSet({ inheritedFeatures: { manufacturer: "Topps", season: "2026", defaultPrintRun: run } });

  test("a card with no run is born with the row's: stored, titled and described", () => {
    const built = buildCardRowForInsert(baseCard(), withDefault("99"), NOW);
    expect(built.row.printRun).toBe(99);
    expect(built.row.listingTitle).toContain("/99");
    expect(built.row.listingDescription).toContain("99");
  });

  test("a card that brings its own run keeps it", () => {
    const built = buildCardRowForInsert(baseCard({ printRun: 50 }), withDefault("99"), NOW);
    expect(built.row.printRun).toBe(50);
    expect(built.row.listingTitle).toContain("/50");
    expect(built.row.listingTitle).not.toContain("/99");
  });

  test("a row with no default leaves the card without a run", () => {
    const built = buildCardRowForInsert(baseCard(), baseSet(), NOW);
    expect(built.row.printRun).toBeUndefined();
  });

  test("the key is never written to the card's features", () => {
    const built = buildCardRowForInsert(baseCard(), withDefault("99"), NOW);
    expect(built.row.features ?? {}).not.toHaveProperty("defaultPrintRun");
  });

  test("a parallel copy with no run of its own gets the PARALLEL row's default, never the insert's", () => {
    // The copy carries the source insert's features (`baseFeatures`), the set
    // context is the parallel's own leaf.
    const built = buildCardRowForInsert(
      baseCard({
        baseFeatures: { cardType: "Parallel", season: "2026", defaultPrintRun: "25" },
        parallelName: "Gold",
      }),
      withDefault("10"),
      NOW,
    );
    expect(built.row.printRun).toBe(10);
    expect(built.row.listingTitle).toContain("/10");
    expect(built.row.features ?? {}).not.toHaveProperty("defaultPrintRun");
  });

  test("a parallel copy keeps the run it brought (SportLots / checklist)", () => {
    const built = buildCardRowForInsert(
      baseCard({ baseFeatures: { cardType: "Parallel" }, parallelName: "Gold", printRun: 5 }),
      withDefault("10"),
      NOW,
    );
    expect(built.row.printRun).toBe(5);
  });

  test("a parallel row with no default gives the copy no run, whatever the insert's", () => {
    const built = buildCardRowForInsert(
      baseCard({
        baseFeatures: { cardType: "Parallel", defaultPrintRun: "25" },
        parallelName: "Gold",
      }),
      baseSet(),
      NOW,
    );
    expect(built.row.printRun).toBeUndefined();
  });
});

describe("buildCardRowForInsert — the unnumbered print run (NEO-714)", () => {
  const NOW = 1_700_000_000_000;
  const withDefault = (run: string) =>
    baseSet({ inheritedFeatures: { manufacturer: "Topps", season: "2026", defaultPrintRun: run } });

  test("a card is born with the value it carries: stored, titled and described", () => {
    const built = buildCardRowForInsert(baseCard({ unnumberedPrintRun: 25812 }), baseSet(), NOW);
    expect(built.row.unnumberedPrintRun).toBe(25812);
    expect(built.row.listingTitle).toContain("PR 25812");
    expect(built.row.listingDescription).toContain("Print run: 25,812 (not serial numbered).");
  });

  test("it is never /N: no printRun, no slash in the title, no 'Serial numbered' line", () => {
    const built = buildCardRowForInsert(baseCard({ unnumberedPrintRun: 25812 }), baseSet(), NOW);
    expect(built.row.printRun).toBeUndefined();
    expect(built.row.listingTitle).not.toMatch(/\/\d/);
    expect(built.row.listingDescription).not.toContain("Serial numbered");
  });

  test("the row's default Print run is not applied to it, and does not displace it", () => {
    const built = buildCardRowForInsert(baseCard({ unnumberedPrintRun: 25812 }), withDefault("99"), NOW);
    expect(built.row.unnumberedPrintRun).toBe(25812);
    expect(built.row.printRun).toBe(99);
    expect(built.row.listingTitle).toContain("/99 PR 25812");
  });

  test("a card without one is born without the key's value", () => {
    const built = buildCardRowForInsert(baseCard(), withDefault("99"), NOW);
    expect(built.row.unnumberedPrintRun).toBeUndefined();
    expect(built.row.listingTitle).not.toContain("PR ");
  });
});

describe("buildCardRowForInsert — printed player names (NEO-742)", () => {
  test("a card name made of the player's printed name hands the printed names to the title, and the stored row's Regenerate title agrees", async () => {
    const t = convexTest(schema, modules);
    const { selectorOptionId, sportId, indexing } = await seedSelectorOption(t);
    const gooden = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Dwight Gooden",
        nameNormalized: "dwight gooden",
        sportId,
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const card = baseCard({
      selectorOptionId,
      cardNumber: "5",
      cardName: "Doc Gooden",
      playerIds: [gooden],
      playerLinks: [{ playerId: gooden, nameOnCard: "Doc Gooden" }],
      playerNames: ["Dwight Gooden"],
    });

    // The set facts the stored row's chain resolves to (seedSelectorOption has
    // no set row, so the chain reads its one row, "Refractor", as the set).
    const set = baseSet({ setNameValue: "Refractor" });
    const built = buildCardRowForInsert(card, set, 1);

    const cardId = await t.run(async (ctx) =>
      insertCardRow(ctx, card, set, indexing, createCardCountLedger()),
    );
    const regenerated = await t.run(async (ctx) => {
      const row = await ctx.db.get(cardId);
      return titleForStoredCard(ctx, row!);
    });
    expect(regenerated.inputs.printedPlayerNames).toEqual(["Doc Gooden"]);
    expect(regenerated.inputs.subjectName).toBe("Doc Gooden");
    expect(built.row.listingTitle).toBe(regenerated.title);
    // The card name stands once, where the player goes.
    expect(built.row.listingTitle.match(/Doc Gooden/g)).toHaveLength(1);
  });
});
