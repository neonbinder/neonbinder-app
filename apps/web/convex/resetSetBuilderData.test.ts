/**
 * NEO-214 — the Set Builder reset, after the AdminTools panel was deleted.
 *
 * The reset used to have two entry points: a public `action` behind the
 * "Reset Set Builder Data" button, and `resetSetBuilderDataFromCli` for
 * `npx convex run`. The button is gone, and with it the public action — the
 * CLI entry point is now the only way in, and per Jason (2026-09-04) it picks
 * up the `ALLOW_RESET_SET_BUILDER_DATA` gate the button used to carry.
 *
 * That reversal is the thing worth pinning. The previous docblock argued at
 * length that the CLI path must NOT check the flag (so prod could be reset
 * from a terminal without arming a prod-wiping button). With no button to arm,
 * the flag's only remaining job is "arm before you fire", and a future reader
 * finding that old reasoning in git history should find this test too.
 *
 * ## WHY THE HAPPY PATH RUNS WITH NO IDENTITY
 *
 * This is the CLI's actual shape, and it was learned the hard way: NEO-214's
 * first CI seed job failed with "Could not find function" because the command
 * carried `--identity`, which routes `convex run` through the path that
 * resolves PUBLIC functions only. An internal function is invisible there.
 * Drop the flag and the call lands — but then there is no user identity at
 * all, so a `requireAdmin` anywhere under this entry point would throw
 * "Not authenticated" on every legitimate run. The batch mutations therefore
 * carry no identity check; the deployment's admin credential is the auth.
 * `t.action(...)` with no `withIdentity` is that shape.
 *
 * The drain case is the one that would otherwise rot silently: the reset
 * covers ELEVEN tables, and a table added to the schema but not to the loop
 * leaves rows behind that the next run reuses ids for. Each table is seeded
 * with a distinguishable number of rows so a mixed-up count is visible.
 *
 * NEO-294 added `checklistCandidates` (and the since-removed review queue) to the loop.
 * The reset never claimed either; only a cron did, and the queue's waits 24
 * hours, so six CI runs in fourteen hours stacked every abandoned review into
 * one preview (reset 15 s → 69 s → 246 s, PR #273). The page boundary
 * therefore has its own test at the bottom of this file: at 1,485 rows the
 * interesting case is the one a single `.take()` cannot finish.
 */

import { convexTest } from "convex-test";
import { describe, expect, test, vi, afterEach, beforeEach } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
// @ts-expect-error plain .mjs with no declaration file; test files are not typechecked anyway
import { SELECTOR_DEPENDANT_TABLES } from "../scripts/reference-seed/cli.mjs";
import { insertTestCard } from "../lib/testing/card-row";
import { bscTeamPool } from "./bscTeamPool";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const NOW = 1_700_000_000_000;

type Seeded = {
  sportId: Id<"selectorOptions">;
};

/**
 * Seed every table `runSetBuilderReset` drains, with a different row count per
 * table so the returned counts cannot be satisfied by the wrong table.
 *
 * Row shapes are minimal but schema-valid — this is about the delete loop, not
 * about the business meaning of any row.
 */
async function seedEveryDrainedTable(
  t: ReturnType<typeof convexTest>,
): Promise<Seeded> {
  return t.run(async (ctx) => {
    // selectorOptions: 3 (a sport + two variant rows under it)
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });
    const variantId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      parentId: sportId,
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });
    await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Insert",
      parentId: sportId,
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });

    // leagues: 1
    const leagueId = await ctx.db.insert("leagues", {
      level: "major" as const,
      name: "Major League Baseball",
      nameNormalized: "baseball league major",
      sportId,
      lastUpdated: NOW,
    });

    // franchises: 1 (NEO-254)
    const franchiseId = await ctx.db.insert("franchises", {
      name: "Yankees",
      nameNormalized: "yankees",
      sportId,
      lastUpdated: NOW,
    });

    // teams: 2
    const teamId = await ctx.db.insert("teams", {
      name: "New York Yankees",
      nameNormalized: "new york yankees",
      sportId,
      leagueId,
      franchiseId,
      lastUpdated: NOW,
    });
    await ctx.db.insert("teams", {
      name: "New York Mets",
      nameNormalized: "mets new york",
      sportId,
      leagueId,
      lastUpdated: NOW,
    });

    // players: 4
    const playerIds = [];
    for (const name of ["A One", "B Two", "C Three", "D Four"]) {
      playerIds.push(
        await ctx.db.insert("players", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          lastUpdated: NOW,
        }),
      );
    }

    // attributeTags: 2 (NEO-743) — the card-tag vocabulary. No ids, not in the
    // reference seed, so every scope drains it.
    await ctx.db.insert("attributeTags", {
      token: "XYZ",
      meaning: { kind: "named", name: "Cross Zone" },
      lastUpdated: NOW,
    });
    await ctx.db.insert("attributeTags", {
      token: "QQQ",
      meaning: { kind: "dropped" },
      lastUpdated: NOW,
    });

    // captionWords: 2 (NEO-856) — the sticker caption word table; not in the
    // reference seed, so every scope drains it.
    await ctx.db.insert("captionWords", {
      kind: "abbreviation",
      key: "diamond king",
      name: "Diamond King",
      short: "DK",
      lastUpdated: NOW,
    });
    await ctx.db.insert("captionWords", {
      kind: "droppable",
      key: "dual",
      name: "Dual",
      lastUpdated: NOW,
    });

    // mlbSyncSuggestions: 7 (NEO-677) — the nightly MLB sync's review rows.
    // They name a team or a player, so the reset drains them before both.
    for (let i = 0; i < 7; i += 1) {
      await ctx.db.insert(
        "mlbSyncSuggestions",
        i % 2 === 0
          ? {
              kind: "teamName" as const,
              targetId: teamId,
              season: 2026,
              updatedAt: NOW,
              mlbName: `Renamed ${i}`,
            }
          : {
              kind: "playerName" as const,
              targetId: playerIds[i % playerIds.length],
              season: 2026,
              updatedAt: NOW,
              mlbName: `Renamed ${i}`,
            },
      );
    }

    // cardChecklist: 5
    const cardIds: Id<"cardChecklist">[] = [];
    for (let i = 1; i <= 5; i += 1) {
      cardIds.push(
        await insertTestCard(ctx, {
          selectorOptionId: variantId,
          cardNumber: String(i),
          cardName: `Card ${i}`,
          teamOnCardIds: [teamId],
          platformData: {},
          sortOrder: i,
          lastUpdated: NOW,
        }),
      );
    }

    // cardCrossListings: 6 — the junction table. Deliberately more rows than
    // the cards they hang off, because NEO-21's failure mode was leaving these
    // behind pointing at cardChecklist ids the next run reuses.
    for (const cardId of cardIds) {
      await ctx.db.insert("cardCrossListings", {
        cardChecklistId: cardId,
        selectorOptionId: variantId,
        lastUpdated: NOW,
      });
    }
    await ctx.db.insert("cardCrossListings", {
      cardChecklistId: cardIds[0],
      selectorOptionId: sportId,
      lastUpdated: NOW,
    });

    // checklistCandidates: 8 (NEO-294) — the staged cards of the same
    // abandoned review.
    for (let i = 1; i <= 8; i += 1) {
      await ctx.db.insert("checklistCandidates", {
        selectorOptionId: variantId,
        batchId: "batch-abandoned",
        createdByUserId: "admin_who_closed_the_tab",
        cardNumber: String(i),
        cardName: `Candidate ${i}`,
        platformData: {},
        bucket: "matched",
        stem: String(i),
        status: "ready",
        lastUpdated: NOW,
      });
    }

    // checklistNameResolutions: 1 (NEO-402) — the same abandoned review's
    // stored player answers, naming a player the reset deletes.
    await ctx.db.insert("checklistNameResolutions", {
      selectorOptionId: variantId,
      createdByUserId: "admin_who_closed_the_tab",
      sportId,
      createdAt: NOW,
      players: [{ nameNormalized: "a one", playerId: playerIds[0] }],
    });

    // cardTeamLinks: 9 (NEO-358) — the derived team → cards index. Hand
    // inserted: the reset drains the table, it does not care how rows got there.
    for (let i = 0; i < 9; i += 1) {
      await ctx.db.insert("cardTeamLinks", {
        cardChecklistId: cardIds[i % cardIds.length],
        teamId,
      });
    }

    // collectionCopies: 10, collectionContainers: 1 and
    // collectionBuildingSets: 11 (NEO-358) — a collector's copies, the binder
    // they live in, and "Sets I'm building". The global reset drains all three.
    const homeId = await ctx.db.insert("collectionContainers", {
      ownerId: "collector_1",
      kind: "binder",
      system: "main",
      name: "Main",
      lastUpdated: NOW,
    });
    for (let i = 0; i < 10; i += 1) {
      await ctx.db.insert("collectionCopies", {
        ownerId: "collector_1",
        cardId: cardIds[i % cardIds.length],
        variantId,
        setId: sportId,
        homeId,
        quantity: 1,
        lastUpdated: NOW,
      });
    }
    // collectionBinderFits: 2 (+ its state row), NEO-401 — a smart binder's
    // stored fits name a card and a variant row; drained with the containers.
    for (let i = 0; i < 2; i += 1) {
      await ctx.db.insert("collectionBinderFits", {
        ownerId: "collector_1",
        binderId: homeId,
        cardId: cardIds[i % cardIds.length],
        variantId,
        order: i,
        generation: 1,
      });
    }
    await ctx.db.insert("collectionBinderFitsState", {
      ownerId: "collector_1",
      binderId: homeId,
      computedAt: NOW,
      supported: true,
      complete: true,
      count: 2,
    });
    for (let i = 0; i < 11; i += 1) {
      await ctx.db.insert("collectionBuildingSets", {
        ownerId: `collector_${i}`,
        setId: sportId,
        lastUpdated: NOW,
      });
    }
    // variantCommonPrices: 2 (NEO-378) — collectors' common prices, drained
    // before the variant rows they name.
    for (let i = 0; i < 2; i += 1) {
      await ctx.db.insert("variantCommonPrices", {
        ownerId: `collector_${i}`,
        variantId,
        priceCents: 25,
        lastUpdated: NOW,
      });
    }

    // selectorSyncStatus: 3 (NEO-358) — transient per-column sync notices: a
    // root (sport) column's failure, which is exactly the one that survived a
    // dev reset before this table was drained, and two under the sport.
    await ctx.db.insert("selectorSyncStatus", {
      level: "sport",
      status: "error",
      message: "SportLots could not be reached",
      updatedAt: NOW,
    });
    for (const level of ["year", "manufacturer"] as const) {
      await ctx.db.insert("selectorSyncStatus", {
        level,
        parentId: sportId,
        status: "done",
        updatedAt: NOW,
      });
    }

    // slSetReviews: 2 (NEO-306) — pending SportLots set reviews. The ids
    // only need to be selectorOptions ids for the delete loop.
    for (const label of ["Gold", "Blue"]) {
      await ctx.db.insert("slSetReviews", {
        yearId: sportId,
        manufacturerId: variantId,
        entries: [{ slId: `sl-${label}`, label }],
        classifiedAt: NOW,
      });
    }

    // NEO-496 — a set's publisher checklist: publishedChecklists 14 headers,
    // publishedChecklistSections 13 (under the first), publishedChecklistChunks
    // 25 (one more than the 24-chunk reset page, so the loop pages), and
    // publishedChecklistLinks 12. The ids only need to be the right tables'.
    const checklistIds: Id<"publishedChecklists">[] = [];
    for (let i = 0; i < 14; i += 1) {
      checklistIds.push(
        await ctx.db.insert("publishedChecklists", {
          setId: sportId,
          status: i === 0 ? "ready" : "retired",
          fileName: `checklist-${i}.csv`,
          format: "csv",
          createdByUserId: "admin",
          startedAt: NOW,
          lastActivityAt: NOW,
          sectionCount: 13,
          rowCount: 25,
          byteSize: 100,
        }),
      );
    }
    const sectionIds: Id<"publishedChecklistSections">[] = [];
    for (let i = 0; i < 13; i += 1) {
      sectionIds.push(
        await ctx.db.insert("publishedChecklistSections", {
          checklistId: checklistIds[0],
          ordinal: i,
          name: `Section ${i}`,
          sectionKey: `section ${i}`,
          rowCount: i === 0 ? 25 : 0,
          byteSize: 4,
          chunkCount: i === 0 ? 25 : 0,
        }),
      );
    }
    for (let i = 0; i < 25; i += 1) {
      await ctx.db.insert("publishedChecklistChunks", {
        checklistId: checklistIds[0],
        sectionId: sectionIds[0],
        seq: i,
        firstRow: i,
        rows: [{ number: String(i + 1), players: ["A One"], teams: [] }],
      });
    }
    for (let i = 0; i < 12; i += 1) {
      await ctx.db.insert("publishedChecklistLinks", {
        setId: sportId,
        selectorOptionId: variantId,
        sectionKey: `section ${i}`,
        createdAt: NOW,
        createdByUserId: "admin",
      });
    }

    // NEO-681 — the Set Up wizard's state, 15 rows summed into
    // setUpRowsDeleted: marketplaceFetchCache 2 headers, their
    // marketplaceFetchCacheChunks 9 (one more than the 8-chunk reset page, so
    // the loop pages), setUpRuns 1 and setUpJobs 3.
    const cacheIds: Id<"marketplaceFetchCache">[] = [];
    for (const side of ["bsc", "sportlots"] as const) {
      cacheIds.push(
        await ctx.db.insert("marketplaceFetchCache", {
          setId: sportId,
          side,
          kind: "checklist",
          requestKey: `{"side":"${side}"}`,
          domain: "deployment",
          variantTypeId: variantId,
          status: "ok",
          generation: 1,
          rowCount: 1,
          chunkCount: side === "bsc" ? 9 : 0,
          fetchedAt: NOW,
          createdByUserId: "admin",
        }),
      );
    }
    for (let i = 0; i < 9; i += 1) {
      await ctx.db.insert("marketplaceFetchCacheChunks", {
        cacheId: cacheIds[0],
        generation: 1,
        seq: i,
        json: "[]",
      });
    }
    const setUpRunId = await ctx.db.insert("setUpRuns", {
      setId: sportId,
      startedByUserId: "admin",
      startedAt: NOW,
      lastActivityAt: NOW,
    });
    for (const status of ["queued", "parked", "built"] as const) {
      await ctx.db.insert("setUpJobs", {
        runId: setUpRunId,
        setId: sportId,
        leafId: variantId,
        kind: "checklist",
        status,
        attempts: 0,
        updatedAt: NOW,
      });
    }

    return { sportId };
  });
}

/** No identity, deliberately — see the header note. This is the CLI's shape. */
const runReset = (t: ReturnType<typeof convexTest>) =>
  t.action(internal.selectorOptions.resetSetBuilderDataFromCli, {
    confirm: "RESET" as const,
  });

async function tableCounts(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => ({
    slSetReviews: (await ctx.db.query("slSetReviews").collect()).length,
    selectorSyncStatus: (await ctx.db.query("selectorSyncStatus").collect())
      .length,
    collectionCopies: (await ctx.db.query("collectionCopies").collect()).length,
    collectionContainers: (await ctx.db.query("collectionContainers").collect())
      .length,
    collectionBuildingSets: (
      await ctx.db.query("collectionBuildingSets").collect()
    ).length,
    variantCommonPrices: (await ctx.db.query("variantCommonPrices").collect())
      .length,
    cardTeamLinks: (await ctx.db.query("cardTeamLinks").collect()).length,
    selectorOptions: (await ctx.db.query("selectorOptions").collect()).length,
    cardChecklist: (await ctx.db.query("cardChecklist").collect()).length,
    cardCrossListings: (await ctx.db.query("cardCrossListings").collect())
      .length,
    checklistCandidates: (await ctx.db.query("checklistCandidates").collect())
      .length,
    checklistNameResolutions: (
      await ctx.db.query("checklistNameResolutions").collect()
    ).length,
    mlbSyncSuggestions: (await ctx.db.query("mlbSyncSuggestions").collect())
      .length,
    attributeTags: (await ctx.db.query("attributeTags").collect()).length,
    captionWords: (await ctx.db.query("captionWords").collect()).length,
    players: (await ctx.db.query("players").collect()).length,
    teams: (await ctx.db.query("teams").collect()).length,
    franchises: (await ctx.db.query("franchises").collect()).length,
    leagues: (await ctx.db.query("leagues").collect()).length,
  }));
}

/**
 * PR 451 (NEO-482) — every armed reset schedules
 * `bscTeamPool.cancelAllBscTeamChecks`, which reaches the `bscTeamPool`
 * workpool component, and no test here registers it. convex-test fires a
 * scheduled job on `setTimeout`, so faking only the timers keeps that job
 * pending (no "Component is not registered" noise mid-reset) without touching
 * `Date`, which the budget tests read. The one test that runs the job advances
 * the fake timers itself, with the pool's `cancelAll` stubbed.
 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("NEO-214: resetSetBuilderDataFromCli", () => {
  test("refuses when ALLOW_RESET_SET_BUILDER_DATA is unset, and deletes nothing", async () => {
    // The NEO-214 reversal: the CLI path used to skip this check on purpose.
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    await expect(runReset(t)).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);

    // A refusal that had already drained a table or two would be worse than no
    // guard at all, so assert the data is still there rather than just the throw.
    expect(await tableCounts(t)).toEqual({
      slSetReviews: 2,
      selectorSyncStatus: 3,
      collectionCopies: 10,
      collectionContainers: 1,
      collectionBuildingSets: 11,
      variantCommonPrices: 2,
      cardTeamLinks: 9,
      selectorOptions: 3,
      cardChecklist: 5,
      cardCrossListings: 6,
      checklistCandidates: 8,
      checklistNameResolutions: 1,
      mlbSyncSuggestions: 7,
      attributeTags: 2,
      captionWords: 2,
      players: 4,
      teams: 2,
      franchises: 1,
      leagues: 1,
    });
  });

  test("refuses when the flag is any value other than \"true\"", async () => {
    // The check is `!== "true"`, so a deployment carrying a truthy-looking
    // "1" or "TRUE" is NOT armed. Worth pinning: arming is a deliberate act
    // and a near-miss value silently failing open would be the worst outcome.
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "1");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    await expect(runReset(t)).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);

    expect(await tableCounts(t)).toEqual({
      slSetReviews: 2,
      selectorSyncStatus: 3,
      collectionCopies: 10,
      collectionContainers: 1,
      collectionBuildingSets: 11,
      variantCommonPrices: 2,
      cardTeamLinks: 9,
      selectorOptions: 3,
      cardChecklist: 5,
      cardCrossListings: 6,
      checklistCandidates: 8,
      checklistNameResolutions: 1,
      mlbSyncSuggestions: 7,
      attributeTags: 2,
      captionWords: 2,
      players: 4,
      teams: 2,
      franchises: 1,
      leagues: 1,
    });
  });

  test("armed, with NO caller identity: drains every table and returns the counts", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    const result = await runReset(t);

    expect(result).toEqual({
      marketplaceCallGatesDeleted: 0,
      marketplaceWaitsDeleted: 0,
      slSetReviewsDeleted: 2,
      selectorSyncStatusDeleted: 3,
      matchReferencesDeleted: 0,
      collectionCopiesDeleted: 10,
      collectionWantsDeleted: 0,
      catalogCardPhotosDeleted: 0,
      cardRequestsDeleted: 0,
      // NEO-401: the container, its 2 stored fits and their state row.
      collectionContainersDeleted: 4,
      collectionBuildingSetsDeleted: 11,
      variantCommonPricesDeleted: 2,
      intakeRunsDeleted: 0,
      placeholderJobsDeleted: 0,
      marketplaceListingDeleted: 0,
      publishedChecklistLinksDeleted: 12,
      publishedChecklistChunksDeleted: 25,
      publishedChecklistSectionsDeleted: 13,
      publishedChecklistsDeleted: 14,
      setUpRowsDeleted: 15,
      selectorOptionsDeleted: 3,
      cardPlayerLinksDeleted: 0,
      cardTeamLinksDeleted: 9,
      cardMatchKeysDeleted: 0,
      cardSecondaryPlayerLinksDeleted: 0,
      cardChecklistDeleted: 5,
      crossListingsDeleted: 6,
      checklistCandidatesDeleted: 8,
      checklistNameResolutionsDeleted: 1,
      playerSportsDeleted: 0,
      playerSourceIdsDeleted: 0,
      mlbSyncSuggestionsDeleted: 7,
      attributeTagsDeleted: 2,
      captionWordsDeleted: 2,
      playersDeleted: 4,
      playerAliasesDeleted: 0,
      teamsDeleted: 2,
      teamAliasesDeleted: 0,
      franchisesDeleted: 1,
      leaguesDeleted: 1,
      complete: true,
    });

    expect(await tableCounts(t)).toEqual({
      slSetReviews: 0,
      selectorSyncStatus: 0,
      collectionCopies: 0,
      collectionContainers: 0,
      collectionBuildingSets: 0,
      variantCommonPrices: 0,
      cardTeamLinks: 0,
      selectorOptions: 0,
      cardChecklist: 0,
      cardCrossListings: 0,
      checklistCandidates: 0,
      checklistNameResolutions: 0,
      mlbSyncSuggestions: 0,
      attributeTags: 0,
      captionWords: 0,
      players: 0,
      teams: 0,
      franchises: 0,
      leagues: 0,
    });
  });

  /**
   * NEO-214 security review, finding 7. The entry point is not the only door:
   * anything already inside Convex can call a batch mutation directly. With no
   * identity check anywhere on this path, the arming flag is the only thing
   * standing between such a caller and an emptied table — so each batch
   * asserts it independently rather than trusting the entry point to have.
   */
  test.each([
    ["resetSlSetReviewsBatch", "slSetReviews"],
    ["resetSelectorSyncStatusBatch", "selectorSyncStatus"],
    ["resetCollectionCopiesBatch", "collectionCopies"],
    ["resetCollectionWantsBatch", "collectionWants"],
    ["resetCardRequestsBatch", "requests"],
    ["resetCollectionContainersBatch", "collectionContainers"],
    ["resetCollectionBuildingSetsBatch", "collectionBuildingSets"],
    ["resetVariantCommonPricesBatch", "variantCommonPrices"],
    ["resetCardTeamLinksBatch", "cardTeamLinks"],
    // NEO-496 — the publisher-checklist tables.
    ["resetPublishedChecklistLinksBatch", "publishedChecklistLinks"],
    ["resetPublishedChecklistChunksBatch", "publishedChecklistChunks"],
    ["resetPublishedChecklistSectionsBatch", "publishedChecklistSections"],
    ["resetPublishedChecklistsBatch", "publishedChecklists"],
    // NEO-681 — the Set Up wizard's cache and build queue, one batch.
    ["resetSetUpStateBatch", "setUpRuns"],
    ["resetCardSecondaryPlayerLinksBatch", "cardSecondaryPlayerLinks"],
    ["resetSelectorOptionsBatch", "selectorOptions"],
    ["resetCardChecklistBatch", "cardChecklist"],
    ["resetCardCrossListingsBatch", "cardCrossListings"],
    ["resetChecklistCandidatesBatch", "checklistCandidates"],
    ["resetChecklistNameResolutionsBatch", "checklistNameResolutions"],
    ["resetPlayersBatch", "players"],
    ["resetTeamsBatch", "teams"],
    ["resetFranchisesBatch", "franchises"],
    ["resetLeaguesBatch", "leagues"],
    ["resetAttributeTagsBatch", "attributeTags"],
    ["resetCaptionWordsBatch", "captionWords"],
  ] as const)(
    "%s refuses when unarmed, even called directly, and deletes nothing",
    async (fn) => {
      const t = convexTest(schema, modules);
      await seedEveryDrainedTable(t);

      await expect(
        t.mutation(
          internal.selectorOptions[
            fn as keyof typeof internal.selectorOptions
          ] as never,
          {},
        ),
      ).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);

      expect(await tableCounts(t)).toEqual({
        slSetReviews: 2,
        selectorSyncStatus: 3,
        collectionCopies: 10,
        collectionContainers: 1,
        collectionBuildingSets: 11,
        variantCommonPrices: 2,
        cardTeamLinks: 9,
        selectorOptions: 3,
        cardChecklist: 5,
        cardCrossListings: 6,
        checklistCandidates: 8,
        checklistNameResolutions: 1,
        mlbSyncSuggestions: 7,
        attributeTags: 2,
        captionWords: 2,
        players: 4,
        teams: 2,
        franchises: 1,
        leagues: 1,
      });
    },
  );

  test("is a no-op on an already-empty deployment", async () => {
    // The runbook tells operators to re-run after a partial failure, so a
    // second run has to be safe rather than throwing on empty tables.
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);

    expect(await runReset(t)).toEqual({
      marketplaceCallGatesDeleted: 0,
      marketplaceWaitsDeleted: 0,
      slSetReviewsDeleted: 0,
      selectorSyncStatusDeleted: 0,
      matchReferencesDeleted: 0,
      collectionCopiesDeleted: 0,
      collectionWantsDeleted: 0,
      catalogCardPhotosDeleted: 0,
      cardRequestsDeleted: 0,
      collectionContainersDeleted: 0,
      collectionBuildingSetsDeleted: 0,
      variantCommonPricesDeleted: 0,
      intakeRunsDeleted: 0,
      placeholderJobsDeleted: 0,
      marketplaceListingDeleted: 0,
      publishedChecklistLinksDeleted: 0,
      publishedChecklistChunksDeleted: 0,
      publishedChecklistSectionsDeleted: 0,
      publishedChecklistsDeleted: 0,
      setUpRowsDeleted: 0,
      selectorOptionsDeleted: 0,
      cardPlayerLinksDeleted: 0,
      cardTeamLinksDeleted: 0,
      cardMatchKeysDeleted: 0,
      cardSecondaryPlayerLinksDeleted: 0,
      cardChecklistDeleted: 0,
      crossListingsDeleted: 0,
      checklistCandidatesDeleted: 0,
      checklistNameResolutionsDeleted: 0,
      playerSportsDeleted: 0,
      playerSourceIdsDeleted: 0,
      mlbSyncSuggestionsDeleted: 0,
      attributeTagsDeleted: 0,
      captionWordsDeleted: 0,
      playersDeleted: 0,
      playerAliasesDeleted: 0,
      teamsDeleted: 0,
      teamAliasesDeleted: 0,
      franchisesDeleted: 0,
      leaguesDeleted: 0,
      complete: true,
    });
  });
});

/**
 * NEO-254 — the reset is resumable under a wall-clock budget.
 *
 * `npx convex run` waits roughly five minutes for an action and then prints a
 * bare `Error` and exits 1, even though the action keeps running. A preview
 * bulk-loaded with 110k players tripped that (CI run 34390342992, 2026-09-09).
 * So one call works for `RESET_TIME_BUDGET_MS` and returns `complete: false`
 * with rows still to delete; `e2e-baseline.sh reset` calls again until it
 * sees `complete: true`. A zero budget is the deterministic way to exercise
 * that: every call yields after the first batch that did any work.
 */
describe("NEO-254: the reset yields at RESET_TIME_BUDGET_MS and resumes", () => {
  test("a zero budget returns complete: false after draining the first table", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    const result = await runReset(t);

    expect(result.complete).toBe(false);
    // The first table in the order holding rows is slSetReviews (NEO-306:
    // it points at selectorOptions, so it drains first; the BSC call-gate and
    // wait tables come before it but are empty here, and an empty batch never
    // spends the budget); that batch ran and finished before the budget check
    // could stop anything.
    expect(result.slSetReviewsDeleted).toBe(2);
    const counts = await tableCounts(t);
    expect(counts.slSetReviews).toBe(0);
    // Not everything: at least one later table still has its rows. Which ones
    // is not pinned — only that a single zero-budget pass is partial.
    expect(counts.leagues).toBe(1);
  });

  test("repeated zero-budget runs eventually return complete: true with every table empty", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    // Mirrors the shell loop's cap: every seeded table needs at most one pass
    // per batch under a zero budget (~22 since NEO-496 added four checklist
    // tables, chunks taking two), and a loop that needs more than 30 is stuck.
    const MAX_PASSES = 30;
    let passes = 0;
    let complete = false;
    const totals = {
      marketplaceCallGatesDeleted: 0,
      marketplaceWaitsDeleted: 0,
      slSetReviewsDeleted: 0,
      selectorSyncStatusDeleted: 0,
      matchReferencesDeleted: 0,
      collectionCopiesDeleted: 0,
      collectionWantsDeleted: 0,
      catalogCardPhotosDeleted: 0,
      cardRequestsDeleted: 0,
      collectionContainersDeleted: 0,
      collectionBuildingSetsDeleted: 0,
      variantCommonPricesDeleted: 0,
      intakeRunsDeleted: 0,
      placeholderJobsDeleted: 0,
      marketplaceListingDeleted: 0,
      publishedChecklistLinksDeleted: 0,
      publishedChecklistChunksDeleted: 0,
      publishedChecklistSectionsDeleted: 0,
      publishedChecklistsDeleted: 0,
      setUpRowsDeleted: 0,
      selectorOptionsDeleted: 0,
      cardPlayerLinksDeleted: 0,
      cardTeamLinksDeleted: 0,
      cardMatchKeysDeleted: 0,
      cardSecondaryPlayerLinksDeleted: 0,
      cardChecklistDeleted: 0,
      crossListingsDeleted: 0,
      checklistCandidatesDeleted: 0,
      checklistNameResolutionsDeleted: 0,
      playerSportsDeleted: 0,
      playerSourceIdsDeleted: 0,
      mlbSyncSuggestionsDeleted: 0,
      attributeTagsDeleted: 0,
      captionWordsDeleted: 0,
      playersDeleted: 0,
      playerAliasesDeleted: 0,
      teamsDeleted: 0,
      teamAliasesDeleted: 0,
      franchisesDeleted: 0,
      leaguesDeleted: 0,
    };
    while (!complete && passes < MAX_PASSES) {
      passes += 1;
      const result = await runReset(t);
      complete = result.complete;
      for (const key of Object.keys(totals) as Array<keyof typeof totals>) {
        totals[key] += result[key];
      }
    }

    expect(complete).toBe(true);
    expect(passes).toBeGreaterThan(1);
    expect(passes).toBeLessThanOrEqual(MAX_PASSES);
    // Every row was deleted exactly once across the passes — resuming never
    // double-counts or skips a table.
    expect(totals).toEqual({
      marketplaceCallGatesDeleted: 0,
      marketplaceWaitsDeleted: 0,
      slSetReviewsDeleted: 2,
      selectorSyncStatusDeleted: 3,
      matchReferencesDeleted: 0,
      collectionCopiesDeleted: 10,
      collectionWantsDeleted: 0,
      catalogCardPhotosDeleted: 0,
      cardRequestsDeleted: 0,
      // NEO-401: the container, its 2 stored fits and their state row.
      collectionContainersDeleted: 4,
      collectionBuildingSetsDeleted: 11,
      variantCommonPricesDeleted: 2,
      intakeRunsDeleted: 0,
      placeholderJobsDeleted: 0,
      marketplaceListingDeleted: 0,
      publishedChecklistLinksDeleted: 12,
      publishedChecklistChunksDeleted: 25,
      publishedChecklistSectionsDeleted: 13,
      publishedChecklistsDeleted: 14,
      setUpRowsDeleted: 15,
      selectorOptionsDeleted: 3,
      cardPlayerLinksDeleted: 0,
      cardTeamLinksDeleted: 9,
      cardMatchKeysDeleted: 0,
      cardSecondaryPlayerLinksDeleted: 0,
      cardChecklistDeleted: 5,
      crossListingsDeleted: 6,
      checklistCandidatesDeleted: 8,
      checklistNameResolutionsDeleted: 1,
      playerSportsDeleted: 0,
      playerSourceIdsDeleted: 0,
      mlbSyncSuggestionsDeleted: 7,
      attributeTagsDeleted: 2,
      captionWordsDeleted: 2,
      playersDeleted: 4,
      playerAliasesDeleted: 0,
      teamsDeleted: 2,
      teamAliasesDeleted: 0,
      franchisesDeleted: 1,
      leaguesDeleted: 1,
    });
    expect(await tableCounts(t)).toEqual({
      slSetReviews: 0,
      selectorSyncStatus: 0,
      collectionCopies: 0,
      collectionContainers: 0,
      collectionBuildingSets: 0,
      variantCommonPrices: 0,
      cardTeamLinks: 0,
      selectorOptions: 0,
      cardChecklist: 0,
      cardCrossListings: 0,
      checklistCandidates: 0,
      checklistNameResolutions: 0,
      mlbSyncSuggestions: 0,
      attributeTags: 0,
      captionWords: 0,
      players: 0,
      teams: 0,
      franchises: 0,
      leagues: 0,
    });
  });

  test("the budget never pre-empts the arming check: unarmed + zero budget still refuses and deletes nothing", async () => {
    // The budget check lives AFTER a batch; a batch asserts arming first. So
    // a zero budget must not turn an unarmed run into "stopped early, deleted
    // a little" — it has to be the same hard refusal as before.
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    await expect(runReset(t)).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);

    expect(await tableCounts(t)).toEqual({
      slSetReviews: 2,
      selectorSyncStatus: 3,
      collectionCopies: 10,
      collectionContainers: 1,
      collectionBuildingSets: 11,
      variantCommonPrices: 2,
      cardTeamLinks: 9,
      selectorOptions: 3,
      cardChecklist: 5,
      cardCrossListings: 6,
      checklistCandidates: 8,
      checklistNameResolutions: 1,
      mlbSyncSuggestions: 7,
      attributeTags: 2,
      captionWords: 2,
      players: 4,
      teams: 2,
      franchises: 1,
      leagues: 1,
    });
  });
});

describe("NEO-254: the alias index is drained with the players it describes", () => {
  test("playerAliases rows do not outlive their players", async () => {
    /*
     * `playerAliases` is one flat row per (player, alias), and it is what
     * `by_alias_normalized_and_sport_id` answers from. A reset that wiped
     * players and left it standing would leave rows pointing at nothing — and
     * because `sameNamePlayers` drops a hit whose player is gone, the damage
     * is quiet rather than loud: the table just grows on every reset until it
     * is bigger than the one it indexes.
     */
    const t = convexTest(schema, modules);
    process.env.ALLOW_RESET_SET_BUILDER_DATA = "true";
    try {
      const sportId = await t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value: "Basketball",
          platformData: {},
          children: [],
          lastUpdated: Date.now(),
        }),
      );
      await t.run(async (ctx) => {
        const playerId = await ctx.db.insert("players", {
          name: "Metta World Peace",
          nameNormalized: "metta peace world",
          sportId,
          aliases: ["Ron Artest"],
          lastUpdated: Date.now(),
        });
        await ctx.db.insert("playerAliases", {
          playerId,
          sportId,
          aliasNormalized: "artest ron",
        });
      });

      const result = await runReset(t);

      expect(result.playersDeleted).toBe(1);
      expect(result.playerAliasesDeleted).toBe(1);
      expect(await t.run(async (ctx) => ctx.db.query("playerAliases").collect())).toEqual(
        [],
      );
    } finally {
      delete process.env.ALLOW_RESET_SET_BUILDER_DATA;
    }
  });

  test("NEO-284: teamAliases rows do not outlive their teams", async () => {
    /*
     * The team twin of the playerAliases test above. `teamAliases` is one
     * flat row per (team, alias), answering `by_alias_normalized_and_sport_id`
     * for `findTeamsByAlias`. A reset that wiped teams and left this standing
     * would leave rows pointing at nothing, growing quietly on every reset.
     */
    const t = convexTest(schema, modules);
    process.env.ALLOW_RESET_SET_BUILDER_DATA = "true";
    try {
      const sportId = await t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value: "Baseball",
          platformData: {},
          children: [],
          lastUpdated: Date.now(),
        }),
      );
      await t.run(async (ctx) => {
        const teamId = await ctx.db.insert("teams", {
          name: "Padres",
          location: "San Diego",
          nameNormalized: "diego padres san",
          sportId,
          aliases: ["Friars"],
          lastUpdated: Date.now(),
        });
        await ctx.db.insert("teamAliases", {
          teamId,
          sportId,
          aliasNormalized: "friars",
        });
      });

      const result = await runReset(t);

      expect(result.teamsDeleted).toBe(1);
      expect(result.teamAliasesDeleted).toBe(1);
      expect(await t.run(async (ctx) => ctx.db.query("teamAliases").collect())).toEqual(
        [],
      );
    } finally {
      delete process.env.ALLOW_RESET_SET_BUILDER_DATA;
    }
  });
});

/**
 * NEO-294 — the staged-candidate table, and the page boundary that matters.
 *
 * `runSetBuilderReset` drained `selectorOptions`, `cardChecklist`,
 * `cardCrossListings`, the players/teams/leagues triple and their alias
 * indexes — but never `checklistCandidates` (or the review queue NEO-656
 * removed). The only
 * thing that removed those was a cron, and for the queue that cron waits 24
 * hours: right for a real operator's session, unreachable in CI, where six
 * runs in fourteen hours all land inside the window and every run inherited
 * the last one's abandoned reviews. Measured on PR #273: reset 15 s → 69 s →
 * 246 s across successive runs, the seed job +37%, and a hierarchy dump
 * reading "1485 checklist reviews are in progress here — finish or cancel
 * them first" — a count `collectSelectorOptionHoldings` takes from both
 * tables at once.
 *
 * 1,485 is the number these tests are calibrated against. One batch takes
 * RESET_BATCH_SIZE (500) rows, so the real shape is a drain the first page
 * cannot finish — which is exactly the case a small fixture would miss.
 */
describe("NEO-294: the staged candidates are drained, across pages", () => {
  /** One row past RESET_BATCH_SIZE: the smallest fixture that needs a 2nd page. */
  const OVER_ONE_PAGE = 501;

  async function seedAbandonedReview(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Topps Chrome",
        parentId: sportId,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      for (let i = 0; i < OVER_ONE_PAGE; i += 1) {
        await ctx.db.insert("checklistCandidates", {
          selectorOptionId: setId,
          batchId: i % 2 === 0 ? "batch-a" : "batch-b",
          createdByUserId: "admin_who_closed_the_tab",
          cardNumber: String(i),
          cardName: `Candidate ${i}`,
          platformData: {},
          bucket: "matched",
          stem: String(i),
          status: "ready",
          lastUpdated: NOW,
        });
      }
    });
  }

  const reviewCounts = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => ({
      checklistCandidates: (
        await ctx.db.query("checklistCandidates").collect()
      ).length,
    }));

  test("one batch stops at the page and says so; the reset's loop finishes it", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAbandonedReview(t);

    // The page boundary itself: a single batch mutation can only take
    // RESET_BATCH_SIZE rows, and it has to report that more remain — that
    // `hasMore` is what `runSetBuilderReset`'s while-loop runs on.
    expect(
      await t.mutation(internal.selectorOptions.resetChecklistCandidatesBatch, {}),
    ).toEqual({ deleted: 500, hasMore: true });

    // The full reset below finishes what the first page left.
    const result = await runReset(t);

    expect(result.checklistCandidatesDeleted).toBe(OVER_ONE_PAGE - 500);
    expect(result.complete).toBe(true);
    expect(await reviewCounts(t)).toEqual({
      checklistCandidates: 0,
    });
  });

  test("a single armed run empties the table however many pages it takes", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAbandonedReview(t);

    const result = await runReset(t);

    expect(result.checklistCandidatesDeleted).toBe(OVER_ONE_PAGE);
    expect(result.complete).toBe(true);
    // The thing the CI log needed and did not have: residue is now a number an
    // operator can read, not a 246-second reset nobody could explain.
    expect(await reviewCounts(t)).toEqual({
      checklistCandidates: 0,
    });
  });

  test("the staged candidates go before the players, teams and leagues", async () => {
    // A reset interrupted at its budget must never have drained those tables
    // while a staged review still stands. A zero budget yields after each
    // table that did work, which makes the order observable: by the pass that
    // first deletes a player, the candidates are already empty.
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);

    let sawPlayersDeleted = false;
    let candidatesWhenPlayersWent = -1;
    for (let pass = 0; pass < 30 && !sawPlayersDeleted; pass += 1) {
      const result = await runReset(t);
      if (result.playersDeleted > 0) {
        sawPlayersDeleted = true;
        const counts = await reviewCounts(t);
        candidatesWhenPlayersWent = counts.checklistCandidates;
      }
    }

    expect(sawPlayersDeleted).toBe(true);
    expect(candidatesWhenPlayersWent).toBe(0);
  });
});

/**
 * NEO-313 — `cardPlayerLinks` and `playerSports` are the two tables this
 * ticket added to the schema. `seedEveryDrainedTable` above predates both and
 * seeds neither, which is why every existing assertion in this file reads
 * `cardPlayerLinksDeleted: 0` / `playerSportsDeleted: 0` — a passing zero that
 * would stay green even if the reset had never been wired to either batch at
 * all. This is the nonzero half: both tables seeded, both asserted drained.
 */
describe("NEO-313: the reset also drains cardPlayerLinks and playerSports", () => {
  test("both tables are seeded with rows and both come back empty", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    const { sportId } = await seedEveryDrainedTable(t);

    await t.run(async (ctx) => {
      const variantId = (await ctx.db
        .query("selectorOptions")
        .withIndex("by_parent", (q) => q.eq("parentId", sportId))
        .first())!._id;
      const otherSport = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Basketball",
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const playerId = await ctx.db.insert("players", {
        name: "Multi Sport Player",
        nameNormalized: "multi player sport",
        sportId,
        lastUpdated: NOW,
      });
      // playerSports: 1 — a multi-sport membership.
      await ctx.db.insert("playerSports", {
        playerId,
        sportId: otherSport,
        nameNormalized: "multi player sport",
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "99",
        cardName: "Multi Sport Card",
        playerIds: [playerId],
        platformData: {},
        sortOrder: 99,
        lastUpdated: NOW,
      });
      // cardPlayerLinks: 1 — the derived index row for that card.
      await ctx.db.insert("cardPlayerLinks", {
        cardChecklistId: cardId,
        playerId,
        sportId,
      });
    });

    const before = await t.run(async (ctx) => ({
      cardPlayerLinks: (await ctx.db.query("cardPlayerLinks").collect()).length,
      playerSports: (await ctx.db.query("playerSports").collect()).length,
    }));
    expect(before).toEqual({ cardPlayerLinks: 1, playerSports: 1 });

    let totalCardPlayerLinksDeleted = 0;
    let totalPlayerSportsDeleted = 0;
    for (let pass = 0; pass < 20; pass += 1) {
      const result = await runReset(t);
      totalCardPlayerLinksDeleted += result.cardPlayerLinksDeleted;
      totalPlayerSportsDeleted += result.playerSportsDeleted;
      if (result.complete) break;
    }

    expect(totalCardPlayerLinksDeleted).toBe(1);
    expect(totalPlayerSportsDeleted).toBe(1);
    const after = await t.run(async (ctx) => ({
      cardPlayerLinks: (await ctx.db.query("cardPlayerLinks").collect()).length,
      playerSports: (await ctx.db.query("playerSports").collect()).length,
    }));
    expect(after).toEqual({ cardPlayerLinks: 0, playerSports: 0 });
  });
});

/**
 * NEO-771 — `playerSourceIds` (a player's outside-source ids) drains before
 * the players it points at, in both scopes: the reference-seed bundle does not
 * carry it, so the scoped reset must empty it before the import replaces the
 * players.
 */
describe("NEO-771: the reset drains playerSourceIds before the players", () => {
  async function seedSourceIds(t: ReturnType<typeof convexTest>) {
    const { sportId } = await seedEveryDrainedTable(t);
    await t.run(async (ctx) => {
      const playerId = await ctx.db.insert("players", {
        name: "Linked Player",
        nameNormalized: "linked player",
        sportId,
        lastUpdated: NOW,
      });
      await ctx.db.insert("playerSourceIds", { playerId, slot: "gsisId", value: "00-0091234" });
      await ctx.db.insert("playerSourceIds", { playerId, slot: "nflverseCoach", value: "Coach Name" });
    });
  }
  const sideRows = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("playerSourceIds").collect()).length);

  test("the unscoped reset deletes every row and reports the count", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedSourceIds(t);
    expect(await sideRows(t)).toBe(2);

    const result = await runReset(t);

    expect(result.complete).toBe(true);
    expect(result.playerSourceIdsDeleted).toBe(2);
    expect(await sideRows(t)).toBe(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(0);
  });

  test("the scoped reset drains it too, leaving the players for the import", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedSourceIds(t);

    const result = await t.action(internal.selectorOptions.resetSetBuilderDataFromCli, {
      confirm: "RESET" as const,
      scope: "exceptReferenceSeed",
    });

    expect(result.complete).toBe(true);
    expect(result.playerSourceIdsDeleted).toBe(2);
    expect(result.playersDeleted).toBe(0);
    expect(await sideRows(t)).toBe(0);
  });
});

/**
 * NEO-330 — `scope: "exceptReferenceSeed"`.
 *
 * The E2E seed follows this reset with a `convex import --replace` of the
 * eight reference tables (selectorOptions, leagues, franchises, teams,
 * teamAliases, players, playerAliases, playerSports), which IS their clear.
 * So the scoped reset must leave those eight alone and still drain every table
 * that points INTO them; a dependant left behind would hold ids of rows the
 * import is about to replace.
 */
describe("NEO-330: scope exceptReferenceSeed", () => {
  const REFERENCE = [
    "selectorOptions",
    "leagues",
    "franchises",
    "teams",
    "teamAliases",
    "players",
    "playerAliases",
    "playerSports",
  ] as const;
  const DEPENDANTS = [
    "slSetReviews",
    // NEO-358 — sync notices name a selector row (parentId).
    "selectorSyncStatus",
    // NEO-358 — a collector's copies and building sets hold selectorOptions ids.
    "collectionCopies",
    "collectionBuildingSets",
    // NEO-815 — a box's per-row section counts hold set and variant ids.
    "collectionBoxSections",
    // NEO-359 — a smart binder's rule holds selectorOptions ids.
    "collectionContainers",
    // NEO-401 — a smart binder's stored fits name a variant row.
    "collectionBinderFits",
    // NEO-361 — card requests and the private cards and sets they made.
    "privateCards",
    "privateSets",
    // NEO-720 — the unified requests (subject.variantId, detail.addedSetId).
    "requests",
    // NEO-1098 — a seller's saved sale values name a checklist and its cards.
    "priceGuideValues",
    "priceGuideChecklists",
    // NEO-378 — a collector's common price names a variant row.
    "variantCommonPrices",
    // NEO-379 — an intake run names the variant it matches in; NEO-939 — a
    // wide run, or one pair looking wider, names a row (scope.rowId).
    "intakeRuns",
    "intakeMatches",
    "intakePairChecks",
    // NEO-939 — an admin's stop names a checklist row.
    "matchReferenceStops",
    // NEO-976 — a stock photo reference and a shared photo awaiting review name a checklist row.
    "stockReferences",
    "catalogCardPhotos",
    // NEO-370 — the listing outbox and per-variant sync records name a variant.
    "listingOutbox",
    "marketplaceListingSyncs",
    // NEO-759 — a listed total's recount cursor names a variant (recount.afterVariantId).
    "marketplaceListedTotals",
    // NEO-509 — a sale line's description names a sport row (listed.sportId).
    "marketplaceSales",
    "cardPlayerLinks",
    // NEO-939 — the player-and-number index (checklistId, setId, sportId).
    "cardMatchKeys",
    // NEO-528 — the also-pictured player index (sportId, the card's sport).
    "cardSecondaryPlayerLinks",
    "cardChecklist",
    "cardCrossListings",
    "checklistCandidates",
    "checklistNameResolutions",
    // NEO-496 — a set's publisher checklist (setId) and the rows' section links.
    "publishedChecklists",
    "publishedChecklistLinks",
    // NEO-681 — the Set Up wizard's fetch cache (setId, variantTypeId) and
    // build queue (setId; jobs also leafId).
    "marketplaceFetchCache",
    "setUpRuns",
    "setUpJobs",
    // NEO-694 — Tidy Up's name-lookup rows (leafId, sportId).
    "tidyLookups",
  ] as const;

  const runScoped = (
    t: ReturnType<typeof convexTest>,
    scope: "all" | "exceptReferenceSeed",
  ) =>
    t.action(internal.selectorOptions.resetSetBuilderDataFromCli, {
      confirm: "RESET" as const,
      scope,
    });

  /** Existing seed, plus the reference tables it leaves empty and cardPlayerLinks. */
  async function seedAll(t: ReturnType<typeof convexTest>) {
    const { sportId } = await seedEveryDrainedTable(t);
    // NEO-361 — one request with the private set and card it made.
    await t.run(async (ctx) => {
      const requestId = await ctx.db.insert("requests", {
        ownerId: "user",
        kind: "set",
        state: "open",
        label: "1986 Topps Traded",
        openedAt: 0,
        activityAt: 0,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        subject: {},
        detail: {},
        lastUpdated: 0,
      });
      const privateSetId = await ctx.db.insert("privateSets", {
        ownerId: "user",
        requestId,
        sportId,
        year: "1986",
        brand: "Topps",
        name: "Traded",
        lastUpdated: 0,
      });
      await ctx.db.insert("privateCards", {
        ownerId: "user",
        requestId,
        privateSetId,
        variantName: "Base",
        cardNumber: "11T",
        player: "Barry Bonds",
        lastUpdated: 0,
      });
      // NEO-720 — one unified request (it names a selector row) and one message on its thread.
      const unifiedId = await ctx.db.insert("requests", {
        ownerId: "user",
        kind: "set",
        state: "closed",
        resolution: "added",
        closedBy: "crew",
        closedAt: 0,
        label: "1986 Topps Traded",
        openedAt: 0,
        activityAt: 0,
        messageCount: 1,
        collectorUnread: false,
        crewUnread: false,
        subject: {},
        detail: { addedSetId: sportId },
        lastUpdated: 0,
      });
      await ctx.db.insert("requestMessages", {
        requestId: unifiedId,
        ownerId: "user",
        from: "crew",
        event: "closed",
        resolution: "added",
        at: 0,
      });
    });
    await t.run(async (ctx) => {
      const team = (await ctx.db.query("teams").first())!;
      const player = (await ctx.db.query("players").first())!;
      const card = (await ctx.db.query("cardChecklist").first())!;
      await ctx.db.insert("teamAliases", {
        teamId: team._id,
        sportId,
        aliasNormalized: "bombers",
      });
      await ctx.db.insert("playerAliases", {
        playerId: player._id,
        sportId,
        aliasNormalized: "a",
      });
      await ctx.db.insert("playerSports", {
        playerId: player._id,
        sportId,
        nameNormalized: player.nameNormalized,
      });
      await ctx.db.insert("cardPlayerLinks", {
        cardChecklistId: card._id,
        playerId: player._id,
        sportId,
      });
      // NEO-528 — one also-pictured index row for that card.
      await ctx.db.insert("cardSecondaryPlayerLinks", {
        cardChecklistId: card._id,
        playerId: player._id,
        sportId,
      });
      // NEO-694 — one Tidy Up name-lookup row on that card's leaf.
      await ctx.db.insert("tidyLookups", {
        leafId: card.selectorOptionId,
        kind: "player",
        nameKey: "a",
        name: "A",
        sportId,
        status: "ready",
        gen: 0,
        expiresAt: 4_000_000_000_000,
      });
      // NEO-379 — one intake run in the card's variant, with one match.
      const home = (await ctx.db.query("collectionContainers").first())!;
      // NEO-815 — one section row of a box, in the card's set and variant.
      await ctx.db.insert("collectionBoxSections", {
        ownerId: "user",
        homeId: home._id,
        slot: 0,
        setId: card.selectorOptionId,
        variantId: card.selectorOptionId,
        lines: 1,
        copies: 1,
        lastUpdated: 0,
      });
      const runId = await ctx.db.insert("intakeRuns", {
        userId: "user",
        jobId: "job-reset",
        homeId: home._id,
        variantId: card.selectorOptionId,
        createdAt: 0,
        lastActivityAt: 0,
      });
      const pairId = await ctx.db.insert("placeholderPairs", {
        jobId: "job-reset",
        userId: "user",
        frontIndex: 0,
        backIndex: 1,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      });
      const matchId = await ctx.db.insert("intakeMatches", {
        runId,
        userId: "user",
        pairId,
        frontIndex: 0,
        backIndex: 1,
        readKey: "",
        cardId: card._id,
        confidence: 97,
        band: "matched",
        reason: "numberAndPlayer",
        candidates: [card._id],
        variations: [],
      });
      // NEO-939 — what that pair's check weighed, the card's find row, and a
      // reference scan and stop on its checklist (the photo row itself is not
      // needed: only its id is stored).
      await ctx.db.insert("intakePairChecks", { matchId, versions: [card._id] });
      await ctx.db.insert("cardMatchKeys", {
        cardId: card._id,
        playerId: player._id,
        numberKey: "BCP121",
        numberTail: "121",
        numberPrefix: "BCP",
        checklistId: card.selectorOptionId,
        setId: card.selectorOptionId,
        sportId,
      });
      const copy = (await ctx.db.query("collectionCopies").first())!;
      const photoId = await ctx.db.insert("collectionCopyPhotos", {
        ownerId: "user",
        copyId: copy._id,
        side: "front",
        token: "reference",
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 0,
      });
      await ctx.db.delete(photoId);
      // NEO-976 — a shared photo nobody has reviewed, and the reference it makes.
      const stockPhotoId = await ctx.db.insert("catalogCardPhotos", {
        cardId: card._id,
        side: "front",
        token: "shared",
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 0,
        source: "scan",
        addedBy: "user",
        copyId: copy._id,
        copyPhotoId: photoId,
        needsReview: true,
        checklistId: card.selectorOptionId,
      });
      await ctx.db.insert("stockReferences", {
        checklistId: card.selectorOptionId,
        cardId: card._id,
        photoId: stockPhotoId,
        rank: 1,
      });
      await ctx.db.insert("matchReferenceStops", {
        checklistId: card.selectorOptionId,
        stoppedBy: "admin",
        stoppedAt: 0,
      });
      // NEO-427 — a photo job left collecting, with an image and a pair.
      await ctx.db.insert("placeholderJobs", {
        jobId: "job-1",
        userId: "user",
        objectPath: "placeholder/user/job-1",
        createdAt: 1,
        mode: "stream",
        status: "collecting",
        startedAt: 1,
        totalImages: 2,
        processedImages: 0,
        failedImages: 0,
        rejectedEntries: 0,
        nextEntryIndex: 2,
        lastActivityAt: 1,
      });
      await ctx.db.insert("placeholderImages", {
        jobId: "job-1",
        userId: "user",
        entryIndex: 0,
        originalName: "front.jpg",
        status: "queued",
        queuedAt: 1,
      });
      await ctx.db.insert("placeholderPairs", {
        jobId: "job-1",
        userId: "user",
        frontIndex: 0,
        backIndex: 1,
        confidence: "exact",
        mechanism: "adjacency",
        score: 1,
      });
      // NEO-370 — one row in each listing table: the card queued for BSC,
      // its variant's sync record, the owner's BSC state and one sale.
      await ctx.db.insert("listingOutbox", {
        ownerId: "user",
        platform: "bsc",
        cardId: card._id,
        variantId: card.selectorOptionId,
        seq: 1,
        changedAt: 0,
      });
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: "user",
        variantId: card.selectorOptionId,
        platform: "bsc",
        status: "idle",
        problems: [{ cardId: card._id, reason: "noPrice" }],
        conditionsPushed: [],
        lastUpdated: 0,
      });
      await ctx.db.insert("marketplaceListedTotals", {
        ownerId: "user",
        platform: "bsc",
        recount: { token: "t", afterVariantId: card.selectorOptionId, sum: 0, startedAt: 0 },
        lastUpdated: 0,
      });
      // NEO-1098 — one saved sale value and its checklist row.
      await ctx.db.insert("priceGuideValues", {
        ownerId: "user",
        source: "bsc",
        checklistId: card.selectorOptionId,
        conditionKey: "near_mint",
        cardId: card._id,
        lastSoldCents: 25,
      });
      await ctx.db.insert("priceGuideChecklists", {
        ownerId: "user",
        source: "bsc",
        checklistId: card.selectorOptionId,
        conditionKey: "near_mint",
      });
      // NEO-536 / NEO-720 — a collector's report of that variant, naming the
      // card: a sync request, drained with the other requests.
      await ctx.db.insert("requests", {
        ownerId: "user",
        kind: "sync",
        state: "open",
        label: "Reset set",
        openedAt: 0,
        activityAt: 0,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        subject: { variantId: card.selectorOptionId, platform: "bsc" },
        detail: { cards: [{ cardId: card._id, reason: "noLink" }], heldBack: 1 },
        lastUpdated: 0,
      });
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: "user",
        platform: "bsc",
        lastUpdated: 0,
      });
      // NEO-415 — one eBay link row naming the card (NB's linkage to a
      // listing it made). It names a card, never a selector row.
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: "user",
        platform: "ebay",
        cardId: card._id,
        conditionCode: "NM",
        sku: `NB2-${card._id}-NM`,
        offerId: "O1",
        listingId: "L1",
        status: "live",
        lastUpdated: 0,
      });
      await ctx.db.insert("marketplaceSales", {
        ownerId: "user",
        platform: "bsc",
        orderId: "order-reset",
        orderNo: "1001",
        orderDate: 0,
        status: "SHIPPED",
        totals: {},
        items: [
          {
            platformCardId: "bsc-card-1",
            cardId: card._id,
            condition: "near_mint",
            quantity: 1,
            priceCents: 25,
            applied: true,
          },
        ],
        firstSeenAt: 0,
        lastUpdated: 0,
      });
    });
  }

  /** Every row id per table, so "untouched" means the same documents, not the same count. */
  const idsOf = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => {
      const out: Record<string, string[]> = {};
      for (const table of [...REFERENCE, ...DEPENDANTS]) {
        out[table] = (await ctx.db.query(table).collect())
          .map((r) => r._id as string)
          .sort();
      }
      return out;
    });

  test("DEPENDANTS is the reference-seed loader's drained-dependant list", () => {
    // cli.mjs refuses an import-mode load while any of these hold rows; the
    // drain tests below prove the scoped reset empties every one of them.
    expect([...DEPENDANTS].sort()).toEqual([...SELECTOR_DEPENDANT_TABLES].sort());
  });

  test("NEO-415: the scoped reset also drains the eBay link rows, which name cards but are not in the loader's selector-dependant list", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);
    expect(await t.run(async (ctx) => (await ctx.db.query("marketplaceListingLinks").collect()).length)).toBe(1);
    expect(SELECTOR_DEPENDANT_TABLES).not.toContain("marketplaceListingLinks");

    const result = await runScoped(t, "exceptReferenceSeed");

    expect(result.complete).toBe(true);
    expect(await t.run(async (ctx) => await ctx.db.query("marketplaceListingLinks").collect())).toEqual([]);
  });

  test("NEO-831: the scoped reset also drains the sale stickers, which name cards but are not in the loader's selector-dependant list", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);
    await t.run(async (ctx) => {
      const card = await ctx.db.query("cardChecklist").first();
      if (!card) throw new Error("seedAll made no card");
      await ctx.db.insert("saleStickers", { ownerId: "user", token: "AbCdEfGhIjKl", cardId: card._id });
    });
    expect(await t.run(async (ctx) => (await ctx.db.query("saleStickers").collect()).length)).toBe(1);
    expect(SELECTOR_DEPENDANT_TABLES).not.toContain("saleStickers");

    const result = await runScoped(t, "exceptReferenceSeed");

    expect(result.complete).toBe(true);
    expect(await t.run(async (ctx) => await ctx.db.query("saleStickers").collect())).toEqual([]);
  });

  test("NEO-749: the scoped reset also drains the MySlabs slab links, which name cards but are not in the loader's selector-dependant list", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);
    await t.run(async (ctx) => {
      const card = await ctx.db.query("cardChecklist").first();
      if (!card) throw new Error("seedAll made no card");
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: "user",
        cardId: card._id,
        listingKey: "R-B",
        target: { kind: "raw", condition: "B" },
        sku: `NB3-${card._id}-R-B`,
        slabId: "12345",
        status: "live",
        lastUpdated: 0,
      });
    });
    expect(await t.run(async (ctx) => (await ctx.db.query("myslabsListingLinks").collect()).length)).toBe(1);
    expect(SELECTOR_DEPENDANT_TABLES).not.toContain("myslabsListingLinks");

    const result = await runScoped(t, "exceptReferenceSeed");

    expect(result.complete).toBe(true);
    expect(await t.run(async (ctx) => await ctx.db.query("myslabsListingLinks").collect())).toEqual([]);
  });

  test("NEO-427: every scope drains the photo pipeline, so a collecting job from an earlier run holds no slot", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);

    const result = await runScoped(t, "exceptReferenceSeed");

    expect(result.complete).toBe(true);
    for (const table of ["placeholderJobs", "placeholderImages", "placeholderPairs"] as const) {
      expect(await t.run(async (ctx) => await ctx.db.query(table).collect())).toEqual([]);
    }
  });

  test("leaves all eight reference tables' rows untouched and drains every dependant", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);
    const before = await idsOf(t);
    for (const table of REFERENCE) expect(before[table].length).toBeGreaterThan(0);
    for (const table of DEPENDANTS) expect(before[table].length).toBeGreaterThan(0);

    const result = await runScoped(t, "exceptReferenceSeed");

    expect(result.complete).toBe(true);
    const after = await idsOf(t);
    for (const table of REFERENCE) expect(after[table]).toEqual(before[table]);
    for (const table of DEPENDANTS) expect(after[table]).toEqual([]);
  });

  test("reports 0 for each skipped table and the real count for each drained one", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);

    expect(await runScoped(t, "exceptReferenceSeed")).toEqual({
      marketplaceCallGatesDeleted: 0,
      marketplaceWaitsDeleted: 0,
      slSetReviewsDeleted: 2,
      selectorSyncStatusDeleted: 3,
      matchReferencesDeleted: 2, // NEO-939: an admin's stop; NEO-976: a stock photo reference
      collectionCopiesDeleted: 10,
      collectionWantsDeleted: 0,
      catalogCardPhotosDeleted: 1, // NEO-976: the shared photo
      // NEO-720: the private card and set, three requests (set, set, sync) and the one message.
      cardRequestsDeleted: 6,
      // NEO-401: the container, its 2 stored fits and their state row; NEO-815: its box section row.
      collectionContainersDeleted: 5,
      collectionBuildingSetsDeleted: 11,
      variantCommonPricesDeleted: 2,
      intakeRunsDeleted: 3, // NEO-939: the run, its match and the match's check
      // NEO-427: the job, its image, its pair, and the pair the intake match names.
      placeholderJobsDeleted: 4,
      // NEO-370: outbox, sync record, state, sale; NEO-415: the eBay link row; NEO-759: the listed total;
      // NEO-1098: the price value and its checklist row.
      marketplaceListingDeleted: 8,
      publishedChecklistLinksDeleted: 12,
      publishedChecklistChunksDeleted: 25,
      publishedChecklistSectionsDeleted: 13,
      publishedChecklistsDeleted: 14,
      setUpRowsDeleted: 16, // NEO-694: + one tidyLookups row
      selectorOptionsDeleted: 0,
      cardPlayerLinksDeleted: 1,
      cardTeamLinksDeleted: 9,
      cardMatchKeysDeleted: 1,
      cardSecondaryPlayerLinksDeleted: 1,
      cardChecklistDeleted: 5,
      crossListingsDeleted: 6,
      checklistCandidatesDeleted: 8,
      checklistNameResolutionsDeleted: 1,
      playerSportsDeleted: 0,
      playerSourceIdsDeleted: 0,
      mlbSyncSuggestionsDeleted: 7,
      attributeTagsDeleted: 2,
      captionWordsDeleted: 2,
      playersDeleted: 0,
      playerAliasesDeleted: 0,
      teamsDeleted: 0,
      teamAliasesDeleted: 0,
      franchisesDeleted: 0,
      leaguesDeleted: 0,
      complete: true,
    });
  });

  test("NEO-677: the scoped run also drains mlbSyncSuggestions (not a reference-seed table, no selector id)", async () => {
    // The suggestions hold team and player ids, and the reference import does
    // not carry them, so the scoped reset must empty them itself. They are
    // not in DEPENDANTS: that list is the selector-id holders, and a
    // suggestion holds none.
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);
    const count = () =>
      t.run(async (ctx) => (await ctx.db.query("mlbSyncSuggestions").collect()).length);
    expect(await count()).toBe(7);

    const result = await runScoped(t, "exceptReferenceSeed");

    expect(result.complete).toBe(true);
    expect(result.mlbSyncSuggestionsDeleted).toBe(7);
    expect(await count()).toBe(0);
  });

  test("a second scoped run is a no-op that still completes", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);
    await runScoped(t, "exceptReferenceSeed");
    const afterFirst = await idsOf(t);

    const second = await runScoped(t, "exceptReferenceSeed");

    expect(second.complete).toBe(true);
    expect(second.cardChecklistDeleted).toBe(0);
    expect(await idsOf(t)).toEqual(afterFirst);
  });

  test("under a zero budget it still resumes to complete without touching the reference tables", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedAll(t);
    const before = await idsOf(t);

    let complete = false;
    let passes = 0;
    // A zero budget drains one page a pass: this seed takes 31 with NEO-939's
    // reference scan, stop and find-index rows, so the cap is 40, not 30.
    while (!complete && passes < 40) {
      passes += 1;
      complete = (await runScoped(t, "exceptReferenceSeed")).complete;
    }

    expect(complete).toBe(true);
    const after = await idsOf(t);
    for (const table of REFERENCE) expect(after[table]).toEqual(before[table]);
    for (const table of DEPENDANTS) expect(after[table]).toEqual([]);
  });

  test("the scoped run reports complete once the dependants are gone, not after visiting skipped tables", async () => {
    // moreWork is measured over the filtered steps: with a zero budget the
    // pass that empties the last drained dependant must return complete:true.
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedAll(t);

    const results = [];
    for (let i = 0; i < 40; i += 1) {
      const r = await runScoped(t, "exceptReferenceSeed");
      results.push(r);
      if (r.complete) break;
    }

    expect(results.at(-1)!.complete).toBe(true);
    // Every dependant holds rows, plus `cardTeamLinks` and
    // `collectionContainers` (NEO-358: drained in both scopes, but neither
    // holds a selectorOptions id, so neither is a dependant), plus NEO-496's
    // checklist sections (one pass) and chunks (two: 25 rows over a 24-chunk
    // page), which hold no selectorOptions id either. So it takes at most that
    // many passes, never the ~22 the unscoped reset needs; a loop still
    // counting skipped tables would not finish early here.
    expect(results.length).toBeLessThanOrEqual(DEPENDANTS.length + 5);
  });

  test("scope \"all\" drains every table, exactly like omitting scope", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedAll(t);

    const result = await runScoped(t, "all");

    expect(result.complete).toBe(true);
    expect(result.selectorOptionsDeleted).toBe(3);
    expect(result.teamAliasesDeleted).toBe(1);
    expect(result.playerAliasesDeleted).toBe(1);
    expect(result.playerSportsDeleted).toBe(1);
    const after = await idsOf(t);
    for (const table of [...REFERENCE, ...DEPENDANTS]) expect(after[table]).toEqual([]);
  });

  test("an unarmed deployment still refuses the scoped reset and deletes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedAll(t);
    const before = await idsOf(t);

    await expect(runScoped(t, "exceptReferenceSeed")).rejects.toThrow(
      /ALLOW_RESET_SET_BUILDER_DATA/,
    );

    expect(await idsOf(t)).toEqual(before);
  });
});

/**
 * PR 451 (NEO-482) / NEO-552 — the global reset clears the BSC call gate and
 * the BSC lane.
 *
 * Both are deployment-wide. A breaker the previous run opened, or team checks
 * it left queued on the one-slot lane (pushed back for up to 30 minutes),
 * would otherwise stand in front of the next seed's cards. The wait rows go
 * too, so no "Waiting on BuySportsCards…" figure outlives its run. None of the three is a reference-seed table, so every
 * scope clears them. (The per-user `/testing/reset` must not: eight shards
 * run it at once.)
 */
describe("PR 451 / NEO-552: the reset clears the BSC call gate, the wait rows and the team lane", () => {
  async function seedBscLaneState(t: ReturnType<typeof convexTest>) {
    await t.run(async (ctx) => {
      // NEO-552 — one call-gate row with its breaker open and a probe lease.
      await ctx.db.insert("marketplaceCallGates", {
        platform: "bsc",
        scope: "deployment",
        tokens: -3,
        refilledAt: Date.now(),
        openUntil: Date.now() + 10 * 60_000,
        openCause: "429",
        streak: 3,
        lastOpenedAt: Date.now(),
        consecutiveFailures: 0,
        lastFailureAt: 0,
        probeLeaseUntil: Date.now() + 30_000,
        updatedAt: Date.now(),
      });
      // Two wait rows, so the gate and wait counts cannot be swapped.
      for (const runKey of ["run-a", "run-b"]) {
        await ctx.db.insert("marketplaceWaits", {
          ownerId: "user",
          runKey,
          platform: "bsc",
          waitingSince: Date.now(),
          accumulatedMs: 1_500,
          updatedAt: Date.now(),
        });
      }
    });
  }

  const laneTableCounts = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => ({
      marketplaceCallGates: (await ctx.db.query("marketplaceCallGates").collect()).length,
      marketplaceWaits: (await ctx.db.query("marketplaceWaits").collect()).length,
    }));

  const cancelJobs = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name === "bscTeamPool:cancelAllBscTeamChecks",
      ),
    );

  test.each(["all", "exceptReferenceSeed"] as const)(
    "scope %s deletes the call gate and wait rows, reports the counts, and schedules the lane cancel",
    async (scope) => {
      vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
      const t = convexTest(schema, modules);
      await seedEveryDrainedTable(t);
      await seedBscLaneState(t);

      const result = await t.action(
        internal.selectorOptions.resetSetBuilderDataFromCli,
        { confirm: "RESET" as const, scope },
      );

      expect(result.complete).toBe(true);
      expect(result.marketplaceCallGatesDeleted).toBe(1);
      expect(result.marketplaceWaitsDeleted).toBe(2);
      expect(await laneTableCounts(t)).toEqual({
        marketplaceCallGates: 0,
        marketplaceWaits: 0,
      });
      const jobs = await cancelJobs(t);
      expect(jobs).toHaveLength(1);
      expect(jobs[0].state.kind).toBe("pending");
      expect(jobs[0].args).toEqual([{}]);
    },
  );

  test("the scheduled cancel empties the lane through the pool", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const cancelAll = vi
      .spyOn(bscTeamPool, "cancelAll")
      .mockResolvedValue(undefined);
    const t = convexTest(schema, modules);

    await runReset(t);
    expect(cancelAll).not.toHaveBeenCalled();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(cancelAll).toHaveBeenCalledTimes(1);
    const jobs = await cancelJobs(t);
    expect(jobs.map((job) => job.state.kind)).toEqual(["success"]);
  });

  test("an unarmed deployment refuses, keeps both tables, and schedules no cancel", async () => {
    const t = convexTest(schema, modules);
    await seedBscLaneState(t);

    await expect(runReset(t)).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);

    expect(await laneTableCounts(t)).toEqual({
      marketplaceCallGates: 1,
      marketplaceWaits: 2,
    });
    expect(await cancelJobs(t)).toEqual([]);
  });

  test.each([
    "resetMarketplaceCallGatesBatch",
    "resetMarketplaceWaitsBatch",
  ] as const)(
    "%s refuses when unarmed, even called directly, and deletes nothing",
    async (fn) => {
      const t = convexTest(schema, modules);
      await seedBscLaneState(t);

      await expect(
        t.mutation(internal.selectorOptions[fn], {}),
      ).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);

      expect(await laneTableCounts(t)).toEqual({
        marketplaceCallGates: 1,
        marketplaceWaits: 2,
      });
    },
  );
});

describe("NEO-496: the reset drains the publisher-checklist tables", () => {
  const checklistCounts = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => ({
      publishedChecklistLinks: (await ctx.db.query("publishedChecklistLinks").collect()).length,
      publishedChecklistChunks: (await ctx.db.query("publishedChecklistChunks").collect()).length,
      publishedChecklistSections: (await ctx.db.query("publishedChecklistSections").collect())
        .length,
      publishedChecklists: (await ctx.db.query("publishedChecklists").collect()).length,
    }));

  test("an armed run empties all four", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);
    expect(await checklistCounts(t)).toEqual({
      publishedChecklistLinks: 12,
      publishedChecklistChunks: 25,
      publishedChecklistSections: 13,
      publishedChecklists: 14,
    });

    expect((await runReset(t)).complete).toBe(true);

    expect(await checklistCounts(t)).toEqual({
      publishedChecklistLinks: 0,
      publishedChecklistChunks: 0,
      publishedChecklistSections: 0,
      publishedChecklists: 0,
    });
  });

  test("the chunk batch takes 24, not the 500-row page (a chunk is up to 256 KiB)", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);
    const first = await t.mutation(
      internal.selectorOptions.resetPublishedChecklistChunksBatch,
      {},
    );
    expect(first).toEqual({ deleted: 24, hasMore: true });
    const second = await t.mutation(
      internal.selectorOptions.resetPublishedChecklistChunksBatch,
      {},
    );
    expect(second).toEqual({ deleted: 1, hasMore: false });
  });

  test("an interrupted run never leaves a chunk whose section, or a section whose header, is gone", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    vi.stubEnv("RESET_TIME_BUDGET_MS", "0");
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);
    for (let pass = 0; pass < 30; pass += 1) {
      const result = await runReset(t);
      const dangling = await t.run(async (ctx) => {
        const bad: string[] = [];
        for (const chunk of await ctx.db.query("publishedChecklistChunks").collect()) {
          if (!(await ctx.db.get(chunk.sectionId))) bad.push(`chunk ${chunk._id}`);
        }
        for (const section of await ctx.db.query("publishedChecklistSections").collect()) {
          if (!(await ctx.db.get(section.checklistId))) bad.push(`section ${section._id}`);
        }
        return bad;
      });
      expect(dangling).toEqual([]);
      if (result.complete) break;
    }
    expect(await checklistCounts(t)).toEqual({
      publishedChecklistLinks: 0,
      publishedChecklistChunks: 0,
      publishedChecklistSections: 0,
      publishedChecklists: 0,
    });
  });

  test("unarmed, the four batches refuse and every checklist row stays", async () => {
    const t = convexTest(schema, modules);
    await seedEveryDrainedTable(t);
    for (const fn of [
      internal.selectorOptions.resetPublishedChecklistLinksBatch,
      internal.selectorOptions.resetPublishedChecklistChunksBatch,
      internal.selectorOptions.resetPublishedChecklistSectionsBatch,
      internal.selectorOptions.resetPublishedChecklistsBatch,
    ]) {
      await expect(t.mutation(fn, {})).rejects.toThrow(/ALLOW_RESET_SET_BUILDER_DATA/);
    }
    expect(await checklistCounts(t)).toEqual({
      publishedChecklistLinks: 12,
      publishedChecklistChunks: 25,
      publishedChecklistSections: 13,
      publishedChecklists: 14,
    });
  });
});
