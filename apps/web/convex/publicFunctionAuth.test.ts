/**
 * NEO-154 — the public Convex surface, pinned.
 *
 * ## Why this file exists
 * A Convex function declared with `query` / `mutation` / `action` is callable
 * by anyone who can reach the deployment URL. The NEO-154 audit found 23 with
 * no identity check at all — an SSRF action, an unauthenticated write
 * primitive, and a set of taxonomy reads that were only ever *called* from
 * behind `ProtectedLayout`, which is not the same thing as being protected.
 *
 * Each of those 23 got a decision: deleted, made internal, guarded, or public
 * by intent. A decision recorded only in a ticket is a decision that quietly
 * comes undone the next time someone adds a function by copying its neighbour.
 * So the decisions live here as assertions.
 *
 * ## What this does NOT do
 * It does not enumerate the whole API and fail on anything unguarded. That
 * sounds stronger and is worse: `publicProfile` is legitimately anonymous, so
 * such a test needs an allowlist, and an allowlist is where a genuinely-new
 * hole gets parked to make CI green. This pins the specific decisions instead.
 *
 * ## Hand-maintained, on purpose
 *
 * A new public function does NOT fail this file by existing — there is no
 * enumeration to trip. Adding the entry is part of adding the function, and
 * the NEO-212 audit's INFO finding was exactly that: ten public functions
 * shipped on that branch without one. They are pinned in the NEO-212 block at
 * the bottom.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import type { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";

// NEO-810: `uploadProfilePhoto` talks to Vercel Blob. A recording fake makes
// "refused" assertable as "touched nothing", and shows which prefix is listed.
const blobCalls: { puts: string[]; lists: Array<string | undefined>; dels: string[][] } = {
  puts: [],
  lists: [],
  dels: [],
};
vi.mock("@vercel/blob", () => ({
  put: async (path: string) => {
    blobCalls.puts.push(path);
    return { url: `https://blob.test/${path}`, pathname: path };
  },
  list: async (options: { prefix?: string }) => {
    blobCalls.lists.push(options.prefix);
    return { blobs: [], hasMore: false, cursor: undefined };
  },
  del: async (urls: string[]) => {
    blobCalls.dels.push(urls);
  },
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const SIGNED_IN = { subject: "user" };
/** NEO-208: `teams.findOrCreate` is admin-only now — see its test below. */
const ADMIN = { subject: "admin", role: "admin" };

async function seedSport(t: ReturnType<typeof convexTest>): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

describe("NEO-154: deleted modules stay deleted", () => {
  // `resolveRedirect` fetched an attacker-supplied URL from our backend and
  // followed up to 10 redirects, unauthenticated — server-side request
  // forgery. It was deleted rather than fixed: it never fired for our own QRs
  // (/print/qr encodes `amt` directly in the URL, which the scanner parses
  // without a round trip) and existed only for foreign QRs hiding an amount
  // behind a redirect, which is not a case we ship.
  //
  // `myFunctions` was Convex template boilerplate that had grown real
  // `setSelections` writes. All of it was unauthenticated and none of it was
  // called from anywhere; `addNumber` was a live unauthenticated write
  // primitive against a real prod table.
  test.each(["resolveRedirect.ts", "myFunctions.ts"])(
    "%s is not back",
    (file) => {
      expect(existsSync(join(__dirname, file))).toBe(false);
    },
  );
});

describe("NEO-154: adapter actions are internal, not public", () => {
  // All seven were public actions with no identity check, and none had a UI
  // caller — they are reached only from other Convex functions. Made
  // `internalAction`, which is strictly better than adding a guard: there is
  // no check to get wrong. `testCredentials` mattered most (a
  // credential-probing oracle, reachable without a token); the search fan-outs
  // were cost amplifiers against paid marketplace APIs.
  //
  // ## Why this reads the source instead of attempting the call
  // The obvious test — call it and expect "not found" — does not work and,
  // worse, passes for the wrong reason. `convex-test` resolves a function by
  // its module path and does NOT enforce the public/internal boundary, so
  // `t.action(api.adapters.mycardpost.searchMyCardPost, {})` happily runs an
  // `internalAction` and fails on ARGUMENT VALIDATION instead. A regex loose
  // enough to accept that error accepts a genuinely-public function too.
  //
  // The boundary is enforced by the declaration keyword (Convex derives the
  // public `api` from it via `FilterApi`), so the declaration is the honest
  // thing to assert.
  test.each([
    ["adapters/index.ts", "searchAllCardPlatforms"],
    ["adapters/index.ts", "getAvailableSetParameters"],
    ["adapters/mycardpost.ts", "searchMyCardPost"],
    ["adapters/testBscSetParameters.ts", "testBscSetParameters"],
  ])("%s :: %s is declared internalAction", (file, fn) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = internalAction({`);
    expect(src).not.toContain(`export const ${fn} = action({`);
  });
});

describe("NEO-154: taxonomy reads and writes require a signed-in caller", () => {
  // Every UI caller of these sits inside ProtectedLayout, so requiring auth
  // costs nothing a real user notices. `teams.findOrCreate` is the one that
  // was an actual write primitive — its `players.findOrCreate` twin had the
  // guard all along, which is how the gap stayed invisible.

  test("teams.findOrCreate rejects an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t.mutation(api.teams.findOrCreate, { name: "Anon FC", sportId }),
    ).rejects.toThrow(/Not authenticated/);
  });

  /**
   * NEO-208 raised this one gate from signed-in to ADMIN, on this ticket's
   * security review, and the reason is a change in what the mutation costs
   * rather than a change of mind about taxonomy reads.
   *
   * Its insert branch now schedules a pooled Wikidata enrichment
   * (`wikidataPool.enqueueEnrichment`), and that pool caps CONCURRENCY, not
   * total queued work. Sign-up is open, so "signed in" is not a bound on who
   * may create globally-shared `teams` rows, let alone on how much outbound
   * lookup work they can enqueue. Every caller is admin tooling already
   * (`TeamPicker`, and so every screen under `components/SetSelector/`), so
   * nothing legitimate lost access.
   *
   * NEO-220 UPDATE: `players.findOrCreate` no longer stays at signed-in. It
   * gained the same enqueue on its own insert branch — a player created from
   * the picker was otherwise bare forever, since enrichment fires only at
   * creation — so it gained the same cost vector and takes the same gate. It
   * is listed in the `ADMIN_GATED` table below rather than getting its own
   * three tests here. The asymmetry this paragraph used to describe is gone.
   */
  test("teams.findOrCreate rejects a signed-in NON-ADMIN caller", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t
        .withIdentity(SIGNED_IN)
        .mutation(api.teams.findOrCreate, { name: "Real FC", sportId }),
    ).rejects.toThrow(/Admin access required/);
  });

  test("teams.findOrCreate works for an admin caller", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const id = await t
      .withIdentity(ADMIN)
      .mutation(api.teams.findOrCreate, { name: "Real FC", sportId });
    await drainScheduled(t);
    expect(id).toBeDefined();
  });

  test.each([
    ["players.list", (t: ReturnType<typeof convexTest>) => t.query(api.players.list, {})],
    ["teams.getManyByIds", (t: ReturnType<typeof convexTest>) => t.query(api.teams.getManyByIds, { ids: [] })],
    // NEO-235. Signed-in, like the `players.get` it wraps — it is a read of one
    // row of signed-in-readable reference data, by an id that came out of a URL.
    // Called with a string that is deliberately NOT an id: this function takes
    // `v.string()` precisely so a malformed id is a `null` rather than a throw,
    // so the throw asserted here can only be the identity gate.
    ["players.getByIdParam", (t: ReturnType<typeof convexTest>) => t.query(api.players.getByIdParam, { id: "not-an-id" })],
    // NEO-330. Its twin, for Team Management's `?team=` link: signed-in like the
    // `teams.get` it wraps, and called with a non-id for the same reason.
    ["teams.getByIdParam", (t: ReturnType<typeof convexTest>) => t.query(api.teams.getByIdParam, { id: "not-an-id" })],
  ])("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test("teams.list stays deleted", async () => {
    // NEO-331: a signed-in `take()` sized by whatever `limit` the caller sent,
    // over the whole table when no sport was given, with no client caller left
    // once the team picker moved to `teams.pickerCandidates`. Deleted rather than guarded; pinned so a later
    // copy-from-neighbour does not quietly bring the bulk read back.
    const teamsModule = await import("./teams");
    expect("list" in teamsModule).toBe(false);
  });

  test("players.findByNameAndSport rejects anonymously", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t.query(api.players.findByNameAndSport, { name: "Mike Trout", sportId }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("teams.findByNameAndSport is internal-only (NEO-602): no public caller is left", async () => {
    // The review gate and the commit prelude moved to `resolveCardTeamName`, so
    // the signed-in query had no client caller. It is an `internalQuery` now
    // and no longer part of the public surface.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t.query(internal.teams.findByNameAndSport, { name: "Yankees", sportId }),
    ).resolves.toBeNull();
    const src = readFileSync(join(__dirname, "teams.ts"), "utf8");
    expect(src).toMatch(/export const findByNameAndSport = internalQuery\(/);
    expect(src).not.toMatch(/export const findByNameAndSport = query\(/);
  });
});

describe("NEO-154: public by intent stays public", () => {
  // The other half of the decision. These two are anonymous ON PURPOSE and a
  // future sweep should not "fix" them: the buyer standing at a card-show
  // table who scanned a seller's QR will never sign in, and the signup form
  // has to check a username before an account exists to authenticate as.
  test("checkUsernameAvailable answers an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(api.publicProfile.checkUsernameAvailable, { username: "nobody" }),
    ).resolves.toBeDefined();
  });

  test("getPublicProfileByUsername answers an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(api.publicProfile.getPublicProfileByUsername, { username: "nobody" }),
    ).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// NEO-212 — the entity review wizard's public surface
// ---------------------------------------------------------------------------

describe("NEO-212: the entity review + player management surface is admin-gated", () => {
  /**
   * Ten public functions arrived with the review wizard and the Player
   * Management page, and none was recorded here. Every one of them reads or
   * writes GLOBALLY-SHARED reference data (players, teams, and the per-set
   * skip list that decides which names an operator is ever shown again), so
   * "admin" is the intended gate for all ten and signed-in is not enough.
   *
   * Called with arguments that are valid but inert — the gate runs before any
   * of them is used, so a refusal here cannot be argument validation wearing a
   * guard's clothes. The two that need a real id get a seeded row.
   *
   * `teams.search` is the deliberate exception and is pinned separately below:
   * it is signed-in, not admin, and it RETURNS EMPTY rather than throwing.
   */
  const ADMIN_GATED: Array<
    [string, (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) => Promise<unknown>]
  > = [
    ["players.nearMatches", (t, sportId) => t.query(api.players.nearMatches, { name: "Trout", sportId, allNamesakes: true })],
    ["players.listForManagement", (t) => t.query(api.players.listForManagement, {})],
    ["players.createByAdmin", (t, sportId) => t.mutation(api.players.createByAdmin, { name: "Nobody", sportId })],
    // NEO-220 raised this one from signed-in to admin — see the note under the
    // `teams.findOrCreate` block above, which now applies verbatim to both
    // twins: its insert branch schedules a pooled Wikidata enrichment, and
    // `wikidataPool` caps concurrency rather than total queued work.
    ["players.findOrCreate", (t, sportId) => t.mutation(api.players.findOrCreate, { name: "Nobody", sportId })],
    // NEO-463. The picker's and add form's pre-check for a one-word name: it
    // reads which fuller-named players the word belongs to, behind the same
    // admin-only editors that write players.
    ["players.nameFragmentCheck", (t, sportId) => t.query(api.players.nameFragmentCheck, { name: "Walker", sportId })],
    ["teams.resolveNames", (t, sportId) => t.query(api.teams.resolveNames, { names: [], sportId })],
    ["teams.nearMatches", (t, sportId) => t.query(api.teams.nearMatches, { name: "Yankees", sportId })],
    // NEO-284. Advisory as it is, it still reads which OTHER team a proposed
    // alias would collide with — reference data behind the same admin-only
    // editors (`findOrCreate`, `saveTeamFields`) that write aliases in the
    // first place.
    ["teams.aliasesInUse", (t, sportId) => t.query(api.teams.aliasesInUse, { sportId, aliases: ["Friars"] })],
    // NEO-307. The reverse-order twin of `aliasesInUse`: which OTHER team holds
    // a New Team step's name as an alias. Same editors, same gate.
    ["teams.nameHeldAsAliasBy", (t, sportId) => t.query(api.teams.nameHeldAsAliasBy, { sportId, name: "Brooklyn Dodgers" })],
    // NEO-330. Team Management's typed filter, answered from the whole table
    // instead of the capped list. It stands in for `teams.listForManagement`,
    // so it carries that list's gate.
    ["teams.searchForManagement", (t) => t.query(api.teams.searchForManagement, { query: "Yankees" })],
    // NEO-602. The editor that writes a team's name, years and aliases (and so
    // the alias-holder refusals). `requireAdmin` runs before the team lookup,
    // but the id validator runs before the handler, so a real row is seeded
    // for a well-formed id; the refusal is the gate, not a missing row.
    [
      "teams.saveTeamFields",
      async (t, sportId) => {
        const id = await t.run(async (ctx) =>
          ctx.db.insert("teams", {
            name: "Yankees",
            nameNormalized: "yankees",
            sportId,
            lastUpdated: 1,
          }),
        );
        return t.mutation(api.teams.saveTeamFields, { id, name: "Bombers" });
      },
    ],
    // NEO-495. The list it stands in for, now that it also answers the league
    // dropdown from the league's own rows. Admin-only since NEO-156; pinned
    // here when its arguments grew.
    ["teams.listForManagement", (t) => t.query(api.teams.listForManagement, { leagueId: "none" })],
    // NEO-677. Team Management's "Parent club" labels; admin-only, like the
    // list it sits beside. An empty id list is inert, so the refusal is the gate.
    ["teams.parentClubLabels", (t) => t.query(api.teams.parentClubLabels, { ids: [] })],
    // NEO-332. Pinned here because the action's return shape grew
    // (`ambiguousPlayers`); the gate runs before the cards are read, so an
    // empty list is inert and the refusal is the gate.
    [
      "selectorOptions.resolveChecklistEntities",
      (t, sportId) =>
        t.action(api.selectorOptions.resolveChecklistEntities, {
          selectorOptionId: sportId,
          sportId,
          cards: [],
        }),
    ],
    // NEO-313. Writes a player's additional sports — globally-shared
    // reference data, and it re-derives the alias index. Admin, like
    // `savePlayerFields` beside it.
    [
      "players.setAdditionalSports",
      async (t, sportId) => {
        const playerId = await t.run(async (ctx) =>
          ctx.db.insert("players", {
            name: "Bo Jackson",
            nameNormalized: "bo jackson",
            sportId,
            lastUpdated: 1_700_000_000_000,
          }),
        );
        return t.mutation(api.players.setAdditionalSports, { playerId, sportIds: [] });
      },
    ],
    // NEO-313. Every card a player is on, across sets and sports — an
    // operator screen that walks set ancestry per card.
    [
      "players.cardsForPlayer",
      async (t, sportId) => {
        const playerId = await t.run(async (ctx) =>
          ctx.db.insert("players", {
            name: "Bo Jackson",
            nameNormalized: "bo jackson",
            sportId,
            lastUpdated: 1_700_000_000_000,
          }),
        );
        return t.query(api.players.cardsForPlayer, { playerId });
      },
    ],
    // NEO-677. The MLB sync's review suggestions: Team and Player Management
    // read and settle them. Every one is admin-only; a row id for approve and
    // dismiss is seeded because the id validator runs before the handler.
    ["mlbSyncSuggestions.countPending", (t) => t.query(api.mlbSyncSuggestions.countPending, { screen: "teams" })],
    ["mlbSyncSuggestions.pendingTargets", (t) => t.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" })],
    ["mlbSyncSuggestions.listPending", (t) => t.query(api.mlbSyncSuggestions.listPending, { screen: "teams" })],
    [
      "mlbSyncSuggestions.forTarget",
      async (t, sportId) => {
        const targetId = await t.run(async (ctx) =>
          ctx.db.insert("teams", { name: "Padres", nameNormalized: "padres", sportId, lastUpdated: 1 }),
        );
        return t.query(api.mlbSyncSuggestions.forTarget, { targetId });
      },
    ],
    [
      "mlbSyncSuggestions.approve",
      async (t, sportId) => {
        const suggestionId = await t.run(async (ctx) => {
          const targetId = await ctx.db.insert("teams", {
            name: "Padres",
            nameNormalized: "padres",
            sportId,
            lastUpdated: 1,
          });
          return ctx.db.insert("mlbSyncSuggestions", {
            kind: "teamName",
            targetId,
            season: 2026,
            updatedAt: 1,
            mlbName: "Sailors",
          });
        });
        return t.mutation(api.mlbSyncSuggestions.approve, { suggestionId });
      },
    ],
    [
      "mlbSyncSuggestions.dismiss",
      async (t, sportId) => {
        const suggestionId = await t.run(async (ctx) => {
          const targetId = await ctx.db.insert("teams", {
            name: "Padres",
            nameNormalized: "padres",
            sportId,
            lastUpdated: 1,
          });
          return ctx.db.insert("mlbSyncSuggestions", {
            kind: "teamName",
            targetId,
            season: 2026,
            updatedAt: 1,
            mlbName: "Sailors",
          });
        });
        return t.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId });
      },
    ],
    // NEO-771 (Remove Sync Links): the preview and the removal, both admin-only.
    // A player row is seeded because the id validator runs before the handler.
    [
      "mlbSyncSuggestions.removeSyncLinksPreview",
      async (t, sportId) => {
        const playerId = await t.run(async (ctx) =>
          ctx.db.insert("players", {
            name: "Quill Ferrent",
            nameNormalized: "ferrent quill",
            sportId,
            externalIds: { mlbamId: 900901 },
            lastUpdated: 1,
          }),
        );
        return t.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId });
      },
    ],
    [
      "mlbSyncSuggestions.removeSyncLinks",
      async (t, sportId) => {
        const playerId = await t.run(async (ctx) =>
          ctx.db.insert("players", {
            name: "Quill Ferrent",
            nameNormalized: "ferrent quill",
            sportId,
            externalIds: { mlbamId: 900901 },
            lastUpdated: 1,
          }),
        );
        return t.mutation(api.mlbSyncSuggestions.removeSyncLinks, { playerId, expect: { stints: [] } });
      },
    ],
    // NEO-726 (Merge into…): the preview and the paged merge, both admin-only.
    // Two player rows are seeded because the id validators run before the handler.
    [
      "playerMerge.mergePreview",
      async (t, sportId) => {
        const ids = await t.run(async (ctx) => ({
          keepId: await ctx.db.insert("players", { name: "Quill Ferrent", nameNormalized: "ferrent quill", sportId, lastUpdated: 1 }),
          mergeId: await ctx.db.insert("players", { name: "Q Ferrent", nameNormalized: "ferrent q", sportId, lastUpdated: 1 }),
        }));
        return t.query(api.playerMerge.mergePreview, ids);
      },
    ],
    [
      "playerMerge.mergeStep",
      async (t, sportId) => {
        const ids = await t.run(async (ctx) => ({
          keepId: await ctx.db.insert("players", { name: "Quill Ferrent", nameNormalized: "ferrent quill", sportId, lastUpdated: 1 }),
          mergeId: await ctx.db.insert("players", { name: "Q Ferrent", nameNormalized: "ferrent q", sportId, lastUpdated: 1 }),
        }));
        return t.mutation(api.playerMerge.mergeStep, { ...ids, fingerprint: "none", phase: "cards", cursor: null });
      },
    ],
  ];

  test.each(ADMIN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t, sportId)).rejects.toThrow(/Not authenticated/);
  });

  test.each(ADMIN_GATED)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t.withIdentity(SIGNED_IN), sportId)).rejects.toThrow(
      /Admin access required/,
    );
  });

  // The two that need a real row of their own, kept out of the table above so
  // the table stays readable rather than growing a per-entry seed hook.
  test("players.savePlayerFields rejects anonymous and signed-in non-admin callers", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const playerId = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Mike Trout",
        nameNormalized: "mike trout",
        sportId,
        createdByUserId: "seed",
        lastUpdated: 1_700_000_000_000,
      }),
    );

    await expect(
      t.mutation(api.players.savePlayerFields, { id: playerId, isHallOfFame: true }),
    ).rejects.toThrow(/Not authenticated/);
    await expect(
      t
        .withIdentity(SIGNED_IN)
        .mutation(api.players.savePlayerFields, { id: playerId, isHallOfFame: true }),
    ).rejects.toThrow(/Admin access required/);

    // The refusal is only meaningful if nothing was written on the way to it.
    const doc = await t.run(async (ctx) => ctx.db.get(playerId));
    expect(doc?.isHallOfFame).toBeUndefined();
  });

  test("teams.search is signed-in, not admin, and answers empty rather than throwing", async () => {
    // Deliberately the softer gate, and recorded so a future sweep does not
    // "fix" it upward. `teams` are signed-in-readable reference data with no
    // per-user fields; the gate is about COST (search is the most expensive
    // query class Convex offers and a deployment URL ships in the client
    // bundle), not confidentiality — the same decision `players.search` made.
    // Returning [] rather than throwing keeps a signed-out render a quiet
    // no-op instead of unmounting the calling component.
    const t = convexTest(schema, modules);
    await seedSport(t);

    expect(await t.query(api.teams.search, { query: "Yankees" })).toEqual([]);
    expect(
      await t.withIdentity(SIGNED_IN).query(api.teams.search, { query: "Yankees" }),
    ).toEqual([]);
    expect(
      await t.withIdentity(ADMIN).query(api.teams.search, { query: "Yankees" }),
    ).toEqual([]);
  });

  test("players.search with allNamesakes answers empty signed out and the row signed in", async () => {
    // NEO-865: the namesake widening sits behind the same signed-in gate as
    // the plain search, so the extra reads are never offered to a signed-out
    // caller.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Mike Trout",
        nameNormalized: "mike trout",
        sportId,
        createdByUserId: "seed",
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const args = { query: "Mike Trout", sportId, allNamesakes: true as const };

    expect(await t.query(api.players.search, args)).toEqual([]);
    const rows = await t.withIdentity(SIGNED_IN).query(api.players.search, args);
    expect(rows.map((r) => r.name)).toEqual(["Mike Trout"]);
  });

  test("teams.pickerCandidates is signed-in, not admin, and answers empty rather than throwing", async () => {
    // NEO-331: the ranked twin of `teams.search`, behind the same softer gate
    // for the same reason. Both modes are pinned — search and browse ("") —
    // because browse reads by index rather than through the search index and
    // is the one that would hand a signed-out caller the table.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Yankees",
        nameNormalized: "yankees",
        sportId,
        lastUpdated: 1,
      }),
    );

    expect(await t.query(api.teams.pickerCandidates, { query: "Yankees" })).toEqual([]);
    expect(await t.query(api.teams.pickerCandidates, { query: "", sportId })).toEqual([]);
    expect(
      await t
        .withIdentity(SIGNED_IN)
        .query(api.teams.pickerCandidates, { query: "", sportId }),
    ).toHaveLength(1);
  });

  test("teams.pickerCandidates honours contextOptionId for an admin only", async () => {
    // NEO-331 security condition. The context is a `selectorOptions` row and
    // every read of that table is admin-gated, but this query is signed-in.
    // If a non-admin's context were honoured, the tier on each team and the
    // order they come back in would say which league the row names and which
    // year it sits under — an oracle on an admin-only row. So a non-admin's
    // context is IGNORED (every row tier 4, A–Z), never refused, and an admin
    // with the very same arguments gets the tiers.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const { setId, padresId, pilotsId, aardvarksId } = await t.run(async (ctx) => {
      const mlbId = await ctx.db.insert("leagues", {
        name: "Major League Baseball",
        nameNormalized: "major league baseball",
        sportId,
        level: "major",
        lastUpdated: 1,
      });
      const yearId = await ctx.db.insert("selectorOptions", {
        level: "year",
        value: "2024",
        parentId: sportId,
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Series One",
        parentId: yearId,
        platformData: {},
        children: [],
        // NEO-569 — the set names its league by id.
        leagueIds: [mlbId],
        lastUpdated: 1,
      });
      // Tier 1 for an admin: in the set's league, active in 2024.
      const padresId = await ctx.db.insert("teams", {
        name: "Padres",
        nameNormalized: "padres",
        sportId,
        leagueId: mlbId,
        yearsActive: { from: 1969 },
        lastUpdated: 1,
      });
      // Tier 3 for an admin: in the set's league, closed era.
      const pilotsId = await ctx.db.insert("teams", {
        name: "Pilots",
        nameNormalized: "pilots",
        sportId,
        leagueId: mlbId,
        yearsActive: { from: 1969, to: 1969 },
        lastUpdated: 1,
      });
      // Tier 4 for everyone: no league. A–Z first, so a context-free order
      // and the tiered order cannot coincide.
      const aardvarksId = await ctx.db.insert("teams", {
        name: "Aardvarks",
        nameNormalized: "aardvarks",
        sportId,
        lastUpdated: 1,
      });
      return { setId, padresId, pilotsId, aardvarksId };
    });

    const args = { query: "", sportId, contextOptionId: setId };
    const shape = (rows: { team: { _id: Id<"teams"> }; tier: number }[]) =>
      rows.map((r) => [r.team._id, r.tier]);

    const asUser = await t.withIdentity(SIGNED_IN).query(api.teams.pickerCandidates, args);
    expect(shape(asUser)).toEqual([
      [aardvarksId, 4],
      [padresId, 4],
      [pilotsId, 4],
    ]);
    // Search mode reads the same context, so it is gated the same way.
    const userSearch = await t
      .withIdentity(SIGNED_IN)
      .query(api.teams.pickerCandidates, { ...args, query: "Padres" });
    expect(shape(userSearch)).toEqual([[padresId, 4]]);

    const asAdmin = await t.withIdentity(ADMIN).query(api.teams.pickerCandidates, args);
    expect(shape(asAdmin)).toEqual([
      [padresId, 1],
      [pilotsId, 3],
      [aardvarksId, 4],
    ]);
    const adminSearch = await t
      .withIdentity(ADMIN)
      .query(api.teams.pickerCandidates, { ...args, query: "Padres" });
    expect(shape(adminSearch)).toEqual([[padresId, 1]]);
  });
});

// ---------------------------------------------------------------------------
// NEO-743 — the card-tag vocabulary's public surface
// ---------------------------------------------------------------------------

describe("NEO-743: the card-tag vocabulary is admin-gated", () => {
  /**
   * `attributeTags.list` and the three writers read and write GLOBAL
   * vocabulary every listing's title, description and eBay Features read, so
   * "admin" is the gate for all four. Called with valid but inert arguments:
   * the gate runs before any of them is used.
   */
  const TAG_ADMIN_GATED: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["attributeTags.list", (t) => t.query(api.attributeTags.list, {})],
    // NEO-915 — one writer for a tag's chip and name; it replaced define, drop and mapToChip.
    ["attributeTags.save", (t) => t.mutation(api.attributeTags.save, { token: "XYZ", chip: "XY", name: "Cross Zone" })],
    ["attributeTags.forget", (t) => t.mutation(api.attributeTags.forget, { token: "XYZ" })],
    // NEO-915 — staff codes are tags: a tag is added from the Tags page.
    ["attributeTags.add", (t) => t.mutation(api.attributeTags.add, { token: "XYZ" })],
  ];

  test.each(TAG_ADMIN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(TAG_ADMIN_GATED)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
  });

  test("the three writers NEO-915 replaced are gone, so nothing public is left unpinned", () => {
    const src = readFileSync(join(__dirname, "attributeTags.ts"), "utf8");
    for (const gone of ["define", "drop", "mapToChip"]) {
      expect(src).not.toMatch(new RegExp(`export const ${gone} = (mutation|query|action)\\(`));
    }
    // Every public export of the module is pinned in TAG_ADMIN_GATED above.
    const exported = [...src.matchAll(/export const (\w+) = (mutation|query|action)\(/g)].map((m) => m[1]).sort();
    expect(exported).toEqual(["add", "forget", "list", "save"]);
  });

  test("retitleTagPage is internal, not public", () => {
    const src = readFileSync(join(__dirname, "attributeTags.ts"), "utf8");
    expect(src).toContain("export const retitleTagPage = internalMutation(");
  });

  test("nameTagTokens, the read the actions use, is internal, not public (NEO-915)", () => {
    const src = readFileSync(join(__dirname, "attributeTags.ts"), "utf8");
    expect(src).toContain("export const nameTagTokens = internalQuery(");
    expect(src).not.toMatch(/export const nameTagTokens = query\(/);
  });
});

// ---------------------------------------------------------------------------
// NEO-856 — the sticker caption word table's public surface
// ---------------------------------------------------------------------------

describe("NEO-856: the caption word table is admin-gated", () => {
  /**
   * `captionWords.list` and the three writers read and write GLOBAL vocabulary
   * every card's sticker caption reads, so "admin" is the gate for all four.
   * Called with valid but inert arguments: the gate runs before any is used.
   */
  const WORD_ADMIN_GATED: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["captionWords.list", (t) => t.query(api.captionWords.list, {})],
    [
      "captionWords.saveAbbreviation",
      (t) => t.mutation(api.captionWords.saveAbbreviation, { name: "Diamond King", short: "DK" }),
    ],
    ["captionWords.saveDroppable", (t) => t.mutation(api.captionWords.saveDroppable, { name: "Dual" })],
    [
      "captionWords.remove",
      async (t) => {
        const id = await t.run((ctx) =>
          ctx.db.insert("captionWords", { kind: "droppable", key: "dual", name: "Dual", lastUpdated: 1 }),
        );
        return await t.mutation(api.captionWords.remove, { id });
      },
    ],
  ];

  test.each(WORD_ADMIN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(WORD_ADMIN_GATED)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
  });

  test("seedStartingRows is internal, not public", () => {
    const src = readFileSync(join(__dirname, "captionWords.ts"), "utf8");
    expect(src).toContain("export const seedStartingRows = internalMutation(");
  });
});

// ---------------------------------------------------------------------------
// NEO-240 — the League Management public surface
// ---------------------------------------------------------------------------

describe("NEO-240: the League Management surface is admin-gated", () => {
  /**
   * Seven public functions arrived with `/admin/leagues`. Every one of them
   * reads or writes GLOBALLY-SHARED reference data — a league row is the row
   * every team in it points at — so "admin" is the intended gate for all
   * seven and signed-in is not enough.
   *
   * `leagues.list` is NOT in this table and must not be added to it: it is
   * deliberately the softer SIGNED-IN read (the spine-label designer's league
   * filter is a collector screen) and is pinned as such below. (NEO-331
   * deleted `leagues.create`; `createByAdmin` is the one league writer.)
   *
   * Called with arguments that are valid but inert — the gate runs before any
   * of them is used, so a refusal here cannot be argument validation wearing a
   * guard's clothes.
   */
  const LEAGUE_ADMIN_GATED: Array<
    [
      string,
      (
        t: ReturnType<typeof convexTest>,
        sportId: Id<"selectorOptions">,
        leagueId: Id<"leagues">,
      ) => Promise<unknown>,
    ]
  > = [
    ["leagues.listForManagement", (t) => t.query(api.leagues.listForManagement, {})],
    // Called with a string that is deliberately NOT an id: this function takes
    // `v.string()` precisely so a malformed id is a `null` rather than a
    // throw, so the throw asserted here can only be the identity gate.
    ["leagues.getByIdParam", (t) => t.query(api.leagues.getByIdParam, { id: "not-an-id" })],
    [
      "leagues.nearMatches",
      (t, sportId) => t.query(api.leagues.nearMatches, { name: "MLB", sportId }),
    ],
    [
      "leagues.createByAdmin",
      (t, sportId) =>
        t.mutation(api.leagues.createByAdmin, { name: "Ghost League", level: "other" as const, sportId }),
    ],
    [
      "leagues.saveLeagueFields",
      (t, _sportId, leagueId) =>
        t.mutation(api.leagues.saveLeagueFields, { id: leagueId, level: "minor" as const }),
    ],
    ["leagues.teamsIn", (t, _sportId, leagueId) => t.query(api.leagues.teamsIn, { leagueId })],
  ];

  async function seedLeague(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
  ): Promise<Id<"leagues">> {
    return t.run(async (ctx) =>
      ctx.db.insert("leagues", {
        name: "Major League Baseball",
        abbreviation: "MLB",
        nameNormalized: "major league baseball",
        sportId,
        level: "major" as const,
        aliases: ["MLB"],
        lastUpdated: 1_700_000_000_000,
      }),
    );
  }

  test.each(LEAGUE_ADMIN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const leagueId = await seedLeague(t, sportId);
    await expect(call(t, sportId, leagueId)).rejects.toThrow(/Not authenticated/);
  });

  test.each(LEAGUE_ADMIN_GATED)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const leagueId = await seedLeague(t, sportId);
    await expect(call(t.withIdentity(SIGNED_IN), sportId, leagueId)).rejects.toThrow(
      /Admin access required/,
    );
  });

  test("leagues.list stays signed-in, not admin, and answers empty when signed out", async () => {
    // The deliberate exception, recorded so a future sweep does not "fix" it
    // upward: NEO-156 gave the spine-label designer a league filter and that is
    // a collector-facing screen. Leagues are globally-shared reference data
    // with no user content, so the only thing worth gating is cost. Returning
    // [] rather than throwing keeps a signed-out render a quiet no-op.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await seedLeague(t, sportId);

    expect(await t.query(api.leagues.list, {})).toEqual([]);
    expect(
      (await t.withIdentity(SIGNED_IN).query(api.leagues.list, {})).map((r) => r.name),
    ).toEqual(["Major League Baseball"]);
  });
});

// ---------------------------------------------------------------------------
// NEO-254 — the Franchise Management public surface
// ---------------------------------------------------------------------------

describe("NEO-254: the Franchise surface is gated as intended", () => {
  /**
   * Four public functions arrived with `/admin/franchises`, and they split two
   * ways on purpose:
   *
   *  - `findOrCreate` and `save` MINT AND RENAME a globally-shared row, so they
   *    are admin, the same gate `teams.findOrCreate` carries and for the same
   *    reason: sign-up is open, so "signed in" is no bound on who may create
   *    shared rows.
   *  - `get` is admin too, matching `leagues.getByIdParam`: the only screen
   *    that opens a franchise is an editor.
   *  - `list` is the softer SIGNED-IN read, matching `leagues.list` and
   *    `teams.listForPicker` — a franchise is a name and a sport with no user
   *    content on it, so the gate is about cost, and it returns EMPTY rather
   *    than throwing so a signed-out render is a quiet no-op.
   *
   * Called with arguments that are valid but inert: the gate runs before any of
   * them is used, so a refusal here cannot be argument validation wearing a
   * guard's clothes.
   */
  test.each([
    [
      "franchises.get",
      // A string that is deliberately NOT an id, for the reason
      // `leagues.getByIdParam` is called that way above.
      (t: ReturnType<typeof convexTest>) =>
        t.query(api.franchises.get, { id: "not-an-id" }),
    ],
    [
      "franchises.findOrCreate",
      (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
        t.mutation(api.franchises.findOrCreate, { name: "Titans", sportId }),
    ],
  ] as const)("%s refuses a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t.withIdentity(SIGNED_IN), sportId)).rejects.toThrow();
    await expect(call(t, sportId)).rejects.toThrow();
  });

  test("franchises.save refuses a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const franchiseId = await t.run(async (ctx) =>
      ctx.db.insert("franchises", {
        name: "Titans",
        nameNormalized: "titans",
        sportId,
        lastUpdated: 1,
      }),
    );
    await expect(
      t
        .withIdentity(SIGNED_IN)
        .mutation(api.franchises.save, { id: franchiseId, name: "Oilers" }),
    ).rejects.toThrow();
  });

  test("franchises.list is signed-in and returns empty when signed out", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await t.run(async (ctx) =>
      ctx.db.insert("franchises", {
        name: "Titans",
        nameNormalized: "titans",
        sportId,
        lastUpdated: 1,
      }),
    );

    expect((await t.query(api.franchises.list, {})).franchises).toEqual([]);
    expect(
      (await t.withIdentity(SIGNED_IN).query(api.franchises.list, {})).franchises.map(
        (r) => r.name,
      ),
    ).toEqual(["Titans"]);
  });
});

describe("NEO-214: the Set Builder admin panel and its client-callable functions are gone", () => {
  /**
   * Jason, 2026-09-03: "Those should just not be there in production. If we
   * want to do either of those it should be a scripted admin task, not
   * something in the UI that any admin can hit."
   *
   * `AdminTools` mounted three functions on the Set Builder page — a full
   * data reset, a legacy-migration wipe, and an E2E fixture seed — each one
   * click away for any admin on any deployment. The panel is deleted; the
   * reset survives only as an `internalAction` driven by `npx convex run`
   * (see `docs/operations/neo214-set-builder-admin-scripts.md`), and the
   * other two are deleted outright.
   *
   * Same reading-the-source approach as the NEO-154 block above, for the same
   * reason: `convex-test` does not enforce the public/internal boundary, so
   * calling the function proves nothing about which keyword declared it.
   */
  test("the AdminTools panel is not back", () => {
    expect(
      existsSync(join(__dirname, "..", "components", "SetSelector", "AdminTools.tsx")),
    ).toBe(false);
  });

  test("resetSetBuilderData (the public action behind the button) is gone", () => {
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    expect(src).not.toContain("export const resetSetBuilderData = action(");
  });

  test("resetSetBuilderDataFromCli is the single entry point, and internal", () => {
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    expect(src).toContain(
      "export const resetSetBuilderDataFromCli = internalAction({",
    );
    expect(src).not.toContain("export const resetSetBuilderDataFromCli = action(");
  });

  test.each([
    "resetSelectorOptionsBatch",
    // NEO-313 — the derived card → player index, drained before the cards.
    "resetCardPlayerLinksBatch",
    "resetCardChecklistBatch",
    "resetCardCrossListingsBatch",
    "resetChecklistCandidatesBatch",
    // NEO-677 — the MLB sync's review suggestions, drained before the players.
    "resetMlbSyncSuggestionsBatch",
    // NEO-313 — a player's additional sports, drained before the players.
    "resetPlayerSportsBatch",
    // NEO-771 — a player's outside-source ids, drained before the players.
    "resetPlayerSourceIdsBatch",
    "resetPlayersBatch",
    // These three were in the loop but missing from this list; a batch that
    // is not pinned here can be turned public without a test going red, which
    // is the whole point of the list.
    "resetPlayerAliasesBatch",
    "resetTeamsBatch",
    "resetTeamAliasesBatch",
    "resetFranchisesBatch",
    "resetLeaguesBatch",
    // NEO-743 — the card-tag vocabulary.
    "resetAttributeTagsBatch",
    // NEO-856 — the sticker caption word table.
    "resetCaptionWordsBatch",
    // NEO-306 / NEO-358 — in the loop, and pinned here so none can turn public
    // unnoticed: the pending SL set reviews, the sync notices, the derived
    // team index, and every collector's copies, binders and building sets.
    "resetSlSetReviewsBatch",
    "resetSelectorSyncStatusBatch",
    "resetCardTeamLinksBatch",
    "resetCollectionCopiesBatch",
    "resetCollectionWantsBatch",
    "resetCardRequestsBatch",
    "resetCollectionContainersBatch",
    "resetCollectionBuildingSetsBatch",
    "resetVariantCommonPricesBatch",
    // NEO-552 — the BSC call gate.
    "resetMarketplaceCallGatesBatch",
    // PR 451 (NEO-482) — the BSC wait rows.
    "resetMarketplaceWaitsBatch",
  ])("%s is declared internalMutation, not mutation", (fn) => {
    // These do the actual deleting, and they carry no identity check —
    // a CLI run has no identity, so one would refuse every legitimate call
    // (see resetSetBuilderData.test.ts). The arming flag guards them instead.
    // That trade is only sound while they stay unreachable from a client, so
    // the declaration keyword is load-bearing here in a way it is not
    // elsewhere: `mutation` would expose an unauthenticated table-wipe per
    // entry in this list.
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    expect(src).toContain(`export const ${fn} = internalMutation({`);
    expect(src).not.toContain(`export const ${fn} = mutation(`);
  });

  test.each([
    // NEO-725 — the armed age-rule resolver: a write and the action that
    // drives it, both identity-less (a scheduled run has no identity).
    ["applyIdentityAgeRuleOne", "internalMutation"],
    ["resolveIdentitiesRuledOutByAge", "internalAction"],
  ])("%s (mlbSyncSuggestions) is declared %s, not public", (fn, keyword) => {
    const src = readFileSync(join(__dirname, "mlbSyncSuggestions.ts"), "utf8");
    expect(src).toContain(`export const ${fn} = ${keyword}({`);
    const publicKeyword = keyword === "internalMutation" ? "mutation" : "action";
    expect(src).not.toContain(`export const ${fn} = ${publicKeyword}(`);
  });

  test("wipeLegacyBaseChildren is gone", () => {
    // A public `mutation` with `requireAdmin` and NO env gate that deleted
    // every insert/parallel under every "Base" variantType across the whole
    // database. It was the one-time "Base becomes terminal" migration, long
    // since run, and the panel was its only caller.
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    expect(src).not.toContain("export const wipeLegacyBaseChildren");
  });

  test("seedTestTeams is gone", () => {
    // Deleted rather than made internal (Jason, 2026-09-04): "we can use
    // admin/teams and admin/players to create teams and players", so the
    // fixture no longer needs a seeding function of its own.
    const src = readFileSync(join(__dirname, "teams.ts"), "utf8");
    expect(src).not.toContain("export const seedTestTeams");
    expect(existsSync(join(__dirname, "seedTestTeams.test.ts"))).toBe(false);
  });
});

describe("NEO-277: the set-level team surface is admin-gated, and its cascade is internal", () => {
  /**
   * Two public functions arrived with the set-level team: the preview the
   * confirm dialog reads and the mutation that writes and schedules the
   * cascade. Both are admin, the gate every other set-side edit in this file
   * carries (`setSelectorOptionFeature`, `updateCard`): a set's team is
   * shared reference data on a globally-shared row, and the mutation can fan
   * out to every card under a set.
   *
   * The cascade itself is `internalMutation`: its arguments name a subtree
   * and a "previous value" that only the mutation knows, and a client that
   * could call it directly could point a cascade at any set with any
   * previous value and rewrite every card beneath it.
   *
   * Called with arguments that are valid but inert, so the refusal is the
   * gate and not argument validation.
   */
  test.each([
    [
      "selectorOptions.getSelectorOptionTeamCascadePreview",
      (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
        t.query(api.selectorOptions.getSelectorOptionTeamCascadePreview, {
          selectorOptionId: sportId,
          teamIds: [],
        }),
    ],
    [
      "selectorOptions.setSelectorOptionTeams",
      (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
        t.mutation(api.selectorOptions.setSelectorOptionTeams, {
          selectorOptionId: sportId,
          teamIds: [],
        }),
    ],
  ] as const)("%s refuses a signed-in non-admin and a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t.withIdentity(SIGNED_IN), sportId)).rejects.toThrow();
    await expect(call(t, sportId)).rejects.toThrow();
    // Refused before any write: the row is exactly as seeded.
    const row = await t.run(async (ctx) => ctx.db.get(sportId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.teamIds).toBeUndefined();
  });

  test("cascadeSelectorOptionTeams is declared internalMutation, not mutation", () => {
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    expect(src).toContain("export const cascadeSelectorOptionTeams = internalMutation({");
    expect(src).not.toContain("export const cascadeSelectorOptionTeams = mutation(");
  });
});

describe("NEO-569: the set and card League surface is admin-gated, and its cascades are internal", () => {
  /**
   * Three public functions arrived with NB leagues on sets and cards: a set
   * row's League control (read and write) and a card's League options. All
   * admin, like every other set-side read and edit in this file: the write
   * changes shared reference data and schedules a cascade over the set's
   * teamless cards, and the reads expose admin-only rows. A card's league is
   * written through `updateCard`, already admin.
   *
   * The two cascades are `internalMutation`: their arguments carry a
   * "previous league" only the writer knows, and a client that could call
   * them could point one at any set or team and rewrite the cards beneath it.
   */
  test.each([
    [
      "selectorOptions.getSelectorOptionLeagues",
      (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
        t.query(api.selectorOptions.getSelectorOptionLeagues, { selectorOptionId: sportId }),
    ],
  ] as const)("%s refuses a signed-in non-admin and a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t.withIdentity(SIGNED_IN), sportId)).rejects.toThrow();
    await expect(call(t, sportId)).rejects.toThrow();
    const row = await t.run(async (ctx) => ctx.db.get(sportId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.leagueIds).toBeUndefined();
  });

  test("selectorOptions.setSelectorOptionLeagues refuses a non-admin and a signed-out caller on a row the handler would accept", async () => {
    const t = convexTest(schema, modules);
    // A setName row: the handler accepts it, so only the admin gate can refuse.
    const setId = await t.run(async (ctx) => {
      const row = (level: "sport" | "year" | "manufacturer" | "setName", value: string, parentId?: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", {
          level, value, ...(parentId ? { parentId } : {}), platformData: {}, children: [], lastUpdated: 1_700_000_000_000,
        });
      const sport = await row("sport", "Baseball");
      const year = await row("year", "2024", sport);
      const brand = await row("manufacturer", "Topps", year);
      return row("setName", "Chrome", brand);
    });
    const call = (c: ReturnType<typeof convexTest>) =>
      c.mutation(api.selectorOptions.setSelectorOptionLeagues, { selectorOptionId: setId, leagueIds: [] });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
    const row = await t.run(async (ctx) => ctx.db.get(setId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.leagueIds).toBeUndefined();
    // Positive control: the same call as an admin resolves, so the refusals above are the gate.
    await expect(call(t.withIdentity({ subject: "user_admin_569", role: "admin" }))).resolves.toBeNull();
  });

  test("cardLeague.cardLeagueOptions refuses a signed-in non-admin and a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const cardId = await t.run(async (ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "Card",
        sortOrder: 0,
        platformData: {},
        lastUpdated: 1,
      }),
    );
    const call = (c: ReturnType<typeof convexTest>) =>
      c.query(api.cardLeague.cardLeagueOptions, { cardId });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
  });

  test("the set-league and team-league cascades are declared internalMutation", () => {
    const src = readFileSync(join(__dirname, "cardLeague.ts"), "utf8");
    for (const name of ["cascadeSetLeagues", "recomputeTeamCards"]) {
      expect(src).toContain(`export const ${name} = internalMutation({`);
      expect(src).not.toContain(`export const ${name} = mutation(`);
    }
  });

  test("the league backfill is internal and armed", () => {
    const src = readFileSync(join(__dirname, "leagueBackfill.ts"), "utf8");
    expect(src).toContain("export const run = internalAction({");
    expect(src).toContain("export const page = internalMutation({");
    expect(src).not.toMatch(/export const \w+ = (query|mutation|action)\(/);
    expect(src).toContain("process.env[ENV_FLAG]");
  });
});

describe("NEO-287: the marketplace pause switch is readable by any signed-in user", () => {
  /**
   * `marketplacePause.getPausedPlatforms` is the one client-facing surface of
   * the operator switch that pauses all contact with a marketplace. It is
   * signed-in, not admin, on purpose: the Profile card, the Set Builder strip
   * and the marketplace pickers all render from it, and every user who could
   * otherwise press "Sign in" or "Test Credentials" has to be told why the
   * button is benched. It reveals nothing but the operator decision the UI is
   * about to announce anyway, and it reads no table — the value comes from
   * the deployment's environment.
   *
   * Signed-out is still refused: the deployment URL is public, and which
   * marketplaces we have stopped talking to is operational state, not landing
   * page content. `publicProfile` is the only anonymous-by-intent surface.
   */
  test("marketplacePause.getPausedPlatforms rejects an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(api.marketplacePause.getPausedPlatforms, {}),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("marketplacePause.getPausedPlatforms answers a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    expect(
      await t.withIdentity(SIGNED_IN).query(api.marketplacePause.getPausedPlatforms, {}),
    ).toEqual([]);
  });
});

describe("NEO-289: the enrichment-fixture capture is internal and armed, never public", () => {
  /**
   * `captureFromCli` runs the live Wikidata + ESPN lookups for every name the
   * deployment's runs looked up and `coverageReportFromCli` lists those names;
   * both are `npx convex run` tools in the `resetSetBuilderDataFromCli` /
   * `bulkLoad` mould — reached WITHOUT `--identity`, so they carry no
   * `requireAdmin` and the declaration keyword plus the arming flag are the
   * whole boundary. Same reading-the-source approach as the NEO-154 and
   * NEO-214 blocks, for the same reason.
   *
   * `runCaptureLookups` is the node half the V8 action calls into, and the
   * two queries are what list the deployment's rows; a public twin of any of
   * them would be an unauthenticated read of every player, team and league
   * name, or an unauthenticated Wikidata fan-out.
   */
  test.each([
    ["enrichmentFixtures.ts", "captureFromCli", "internalAction"],
    ["enrichmentFixtures.ts", "coverageReportFromCli", "internalAction"],
    ["enrichmentFixtures.ts", "resolveSportByQid", "internalQuery"],
    ["enrichmentFixtures.ts", "listLookedUpNames", "internalQuery"],
    ["adapters/wikidata.ts", "runCaptureLookups", "internalAction"],
  ])("%s :: %s is declared %s", (file, fn, keyword) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${keyword}({`);
    expect(src).not.toContain(`export const ${fn} = action(`);
    expect(src).not.toContain(`export const ${fn} = query(`);
  });

  test("capture is gated on the arming flag, not on an identity; coverage takes only the confirm literal", () => {
    // The env flag exists for the Wikidata/ESPN fan-out. The coverage report
    // reads the committed file and the deployment's names, writes nothing and
    // fetches nothing, and CI runs it on a preview whose env it cannot set —
    // so it is internal + confirm literal only (security audit, 2026-09-20).
    const src = readFileSync(join(__dirname, "enrichmentFixtures.ts"), "utf8");
    expect(src).toContain('process.env.ALLOW_ENRICHMENT_FIXTURE_CAPTURE !== "true"');
    const capture = src.slice(src.indexOf("export const captureFromCli"), src.indexOf("export const coverageReportFromCli"));
    const coverage = src.slice(src.indexOf("export const coverageReportFromCli"));
    expect(capture).toContain("assertCaptureArmed(args.confirm)");
    expect(coverage).toContain("assertConfirmed(args.confirm)");
    expect(coverage).not.toContain("assertCaptureArmed(");
    // The header mentions the guard by name to say why it is absent; a CALL
    // is what must not appear.
    expect(src).not.toContain("requireAdmin(");
  });
});

describe("NEO-291: the card-prefix write is admin-gated, and the whole-metadata door is gone", () => {
  /**
   * The Metadata box's `updateSelectorOptionMetadata` took the whole
   * `metadata` object from any admin client and spread-merged it, which made
   * `isBase` / `isInsert` / `isParallel` client-writable roles. It is deleted;
   * the one field an operator still edits by hand has its own narrow mutation,
   * gated like every other set-side edit here (`setSelectorOptionFeature`).
   * `setVariantTypePlatformData` lost its `metadata` arg in the same change —
   * asserted by the type of its args, not here.
   *
   * Called with a valid, inert value so the refusal is the gate and not
   * argument validation.
   */
  test("selectorOptions.setSelectorOptionCardNumberPrefix refuses a signed-in non-admin and a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.selectorOptions.setSelectorOptionCardNumberPrefix, {
        id: sportId,
        cardNumberPrefix: "DK-",
      });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
    // Refused before any write: the row is exactly as seeded.
    const row = await t.run(async (ctx) => ctx.db.get(sportId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.metadata).toBeUndefined();
  });

  /**
   * NEO-335 — the short name for listing titles is the second operator-typed
   * metadata key, with its own narrow mutation gated exactly like the prefix
   * above. Valid, inert value on a set-level row so the refusal is the gate,
   * not argument validation or the level check.
   */
  test("selectorOptions.setSelectorOptionListingShortName refuses a signed-in non-admin and a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    const setNameId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Collector's Choice",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.selectorOptions.setSelectorOptionListingShortName, {
        id: setNameId,
        listingShortName: "UD Choice",
      });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
    // Refused before any write: the row is exactly as seeded.
    const row = await t.run(async (ctx) => ctx.db.get(setNameId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.metadata).toBeUndefined();
    // And it is the admin gate that refused them: an admin's call lands.
    await call(t.withIdentity(ADMIN));
    expect((await t.run(async (ctx) => ctx.db.get(setNameId)))!.metadata).toEqual({
      listingShortName: "UD Choice",
    });
  });

  /**
   * NEO-619 — "Parallels name themselves" has its own narrow mutation, gated
   * like the short name above. The seeded row is a valid target (an insert
   * under an Insert type), so the refusal is the admin gate, not the role check.
   */
  test("selectorOptions.setSelectorOptionParallelsNameThemselves refuses a signed-in non-admin and a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    const insertId = await t.run(async (ctx) => {
      const typeId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Inserts",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      return ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Zorbo Special Purple",
        parentId: typeId,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
    });
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.selectorOptions.setSelectorOptionParallelsNameThemselves, {
        id: insertId,
        on: true,
      });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
    // Refused before any write: the row is exactly as seeded.
    const row = await t.run(async (ctx) => ctx.db.get(insertId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.metadata).toBeUndefined();
    // And it is the admin gate that refused them: an admin's call lands.
    await call(t.withIdentity(ADMIN));
    expect((await t.run(async (ctx) => ctx.db.get(insertId)))!.metadata).toEqual({
      parallelsNameThemselves: true,
    });
  });

  /**
   * NEO-816 — the Display Name is the third operator-typed metadata key, with
   * its own narrow mutation gated like the short name above. The seeded row is
   * a valid target (an insert), so the refusal is the admin gate, not the
   * level check.
   */
  test("selectorOptions.setSelectorOptionDisplayName refuses a signed-in non-admin and a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    const insertId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Anime",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.selectorOptions.setSelectorOptionDisplayName, {
        id: insertId,
        displayName: "Anime Kanji",
      });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
    // Refused before any write: the row is exactly as seeded.
    const row = await t.run(async (ctx) => ctx.db.get(insertId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.metadata).toBeUndefined();
    // And it is the admin gate that refused them: an admin's call lands.
    await call(t.withIdentity(ADMIN));
    expect((await t.run(async (ctx) => ctx.db.get(insertId)))!.metadata).toEqual({
      displayName: "Anime Kanji",
    });
  });

  /**
   * NEO-626 — `storeSelectorOptions` is the public write the sync stores through
   * (its batch twin `storeSetBuckets` is internal). It had no pin: a signed-in
   * non-admin must be refused before any row is written.
   */
  test("selectorOptions.storeSelectorOptions refuses a signed-in non-admin and a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.selectorOptions.storeSelectorOptions, {
        level: "sport",
        options: [{ value: "Baseball", platformData: {} }],
      });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();
    // Refused before any write.
    expect(await t.run(async (ctx) => ctx.db.query("selectorOptions").collect())).toEqual([]);
    // And it is the admin gate that refused them: an admin's call lands.
    await call(t.withIdentity(ADMIN));
    expect(await t.run(async (ctx) => ctx.db.query("selectorOptions").collect())).toHaveLength(1);
  });

  test("the whole-metadata mutation stays deleted", () => {
    // `api` is a proxy that resolves any name, so the source is the proof.
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    expect(src).not.toContain("export const updateSelectorOptionMetadata");
  });
});

describe("NEO-237/NEO-294: the All Brands view doors are admin-gated", () => {
  /**
   * Five public functions on the set builder. Two are reads — one enumerates
   * a year's sets, one enumerates a year's brands as move destinations — and
   * three are writes: a brand's set-name prefix, which MOVES sets between
   * manufacturers; a brand's link through SportLots' All Brands option, which
   * writes a marketplace slot; and NEO-294's operator move, which re-parents
   * a set and stamps it so no sync moves it back. Every one is
   * `requireAdmin`, like every other set-builder door, and every one refuses
   * before its first read or write.
   *
   * Called with valid, inert arguments so the refusal is the gate and not
   * argument validation.
   */
  async function seedYearBrand(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const yearId = await ctx.db.insert("selectorOptions", {
        level: "year",
        value: "1997",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const brandId = await ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Choice",
        platformData: {},
        parentId: yearId,
        children: [],
        metadata: { setNamePrefix: "Choice" },
        lastUpdated: 1_700_000_000_000,
      });
      // NEO-294 — a second, flagged brand with a set under it, so the move
      // door can be called with arguments it would actually accept.
      const unknownId = await ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Unknown",
        platformData: {},
        parentId: yearId,
        children: [],
        metadata: { isBrandUnknown: true },
        lastUpdated: 1_700_000_000_000,
      });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Choice Biloxi Shuckers",
        platformData: {},
        parentId: unknownId,
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      await ctx.db.patch(unknownId, { children: [setId] });
      return { yearId, brandId, unknownId, setId };
    });
  }

  test.each([
    [
      "brandView.getSetsUnderYear",
      (tt: ReturnType<typeof convexTest>, ids: { yearId: Id<"selectorOptions"> }) =>
        tt.query(api.brandView.getSetsUnderYear, { yearId: ids.yearId }),
    ],
    [
      "brandView.setSelectorOptionSetNamePrefix",
      (tt: ReturnType<typeof convexTest>, ids: { brandId: Id<"selectorOptions"> }) =>
        tt.mutation(api.brandView.setSelectorOptionSetNamePrefix, {
          id: ids.brandId,
          setNamePrefix: "Choice Biloxi",
        }),
    ],
    [
      "brandView.setManufacturerSlViaAllBrands (on)",
      (tt: ReturnType<typeof convexTest>, ids: { brandId: Id<"selectorOptions"> }) =>
        tt.mutation(api.brandView.setManufacturerSlViaAllBrands, {
          id: ids.brandId,
          enabled: true,
        }),
    ],
    [
      "brandView.setManufacturerSlViaAllBrands (off)",
      (tt: ReturnType<typeof convexTest>, ids: { brandId: Id<"selectorOptions"> }) =>
        tt.mutation(api.brandView.setManufacturerSlViaAllBrands, {
          id: ids.brandId,
          enabled: false,
        }),
    ],
    [
      // NEO-294 — the move picker's read. Admin-gated like every other
      // set-builder read: it enumerates a year's brand names.
      "brandView.getBrandsForYearOfSet",
      (tt: ReturnType<typeof convexTest>, ids: { setId: Id<"selectorOptions"> }) =>
        tt.query(api.brandView.getBrandsForYearOfSet, { setId: ids.setId }),
    ],
    [
      // NEO-294 — the operator move itself. Arguments that WOULD move the set
      // out of Unknown and under Choice, so the assertions below (the brand
      // still holds no set) are evidence the gate refused before the write.
      "brandView.moveSetToBrand",
      (
        tt: ReturnType<typeof convexTest>,
        ids: { setId: Id<"selectorOptions">; brandId: Id<"selectorOptions"> },
      ) =>
        tt.mutation(api.brandView.moveSetToBrand, {
          setId: ids.setId,
          brandId: ids.brandId,
        }),
    ],
  ])("%s refuses a signed-in non-admin and a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedYearBrand(t);
    await expect(call(t.withIdentity(SIGNED_IN), ids)).rejects.toThrow();
    await expect(call(t, ids)).rejects.toThrow();
    // Refused before any write: the brand is as seeded and holds no set.
    const { brand, setsUnderBrand } = await t.run(
      async (ctx) => ({
        brand: await ctx.db.get(ids.brandId),
        setsUnderBrand: await ctx.db
          .query("selectorOptions")
          .withIndex("by_level_and_parent", (q) =>
            q.eq("level", "setName").eq("parentId", ids.brandId),
          )
          .collect(),
      }),
    );
    expect(brand!.metadata).toEqual({ setNamePrefix: "Choice" });
    expect(brand!.platformData).toEqual({});
    expect(brand!.lastUpdated).toBe(1_700_000_000_000);
    expect(setsUnderBrand).toHaveLength(0);
  });
});

describe("NEO-305: the set ⇄ parallel doors are admin-gated", () => {
  /**
   * Eight public functions on the set builder. Two WRITES — "Make parallel
   * of…" re-parents a set's SportLots links and cards onto a parallel and
   * deletes the emptied set; "Promote to set" mints a set from a parallel's
   * SportLots link and may delete the parallel — and six reads behind their
   * dialogs and the Parallels sync's brand-wide hold, each of which enumerates
   * a brand's sets, parallels or SportLots links. Every one is `requireAdmin`
   * like every other set-builder door, and refuses before its first read.
   *
   * Called with arguments the writes would ACCEPT, so the assertions below
   * (nothing moved, nothing deleted) are evidence the gate refused first.
   */
  async function seedConversion(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const insert = (doc: Record<string, unknown>) =>
        ctx.db.insert("selectorOptions", {
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
          ...doc,
        } as never);
      const sportId = await insert({ level: "sport", value: "Baseball" });
      const yearId = await insert({ level: "year", value: "2026", parentId: sportId });
      const brandId = await insert({
        level: "manufacturer",
        value: "Bowman",
        parentId: yearId,
        metadata: { setNamePrefix: "Bowman" },
      });
      const flagshipId = await insert({
        level: "setName",
        value: "Bowman",
        parentId: brandId,
        platformData: { bsc: { b0: "bowman" } },
      });
      const parallelTypeId = await insert({
        level: "variantType",
        value: "Parallel",
        parentId: flagshipId,
        platformData: { bsc: { b0: "parallel" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
      const parallelId = await insert({
        level: "insert",
        value: "Gold",
        parentId: parallelTypeId,
        platformData: { sportlots: { s0: "SL-GOLD" } },
        platformLabels: { sportlots: { s0: "Bowman Gold" } },
        platformSlotSeq: { sportlots: 1 },
      });
      await ctx.db.patch(parallelTypeId, { children: [parallelId] });
      await ctx.db.patch(flagshipId, { children: [parallelTypeId] });
      const setId = await insert({
        level: "setName",
        value: "Bowman Blue",
        parentId: brandId,
      });
      const baseId = await insert({
        level: "variantType",
        value: "Base",
        parentId: setId,
        platformData: { sportlots: { s0: "SL-BLUE" } },
        platformLabels: { sportlots: { s0: "Bowman Blue" } },
        platformSlotSeq: { sportlots: 1 },
      });
      await ctx.db.patch(setId, { children: [baseId] });
      await ctx.db.patch(brandId, { children: [flagshipId, setId] });
      return { brandId, flagshipId, parallelTypeId, parallelId, setId, baseId };
    });
  }

  type Ids = Awaited<ReturnType<typeof seedConversion>>;

  test.each([
    [
      "setParallelConversion.convertSetToParallel",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.mutation(api.setParallelConversion.convertSetToParallel, {
          setId: ids.setId,
          targetParallelTypeId: ids.parallelTypeId,
        }),
    ],
    [
      "setParallelConversion.promoteParallelToSet",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.mutation(api.setParallelConversion.promoteParallelToSet, {
          parallelId: ids.parallelId,
          slSlotKey: "s0",
        }),
    ],
    [
      "setParallelConversion.getSetToParallelEligibility",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setParallelConversion.getSetToParallelEligibility, { setId: ids.setId }),
    ],
    [
      "setParallelConversion.getSetToParallelTargets",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setParallelConversion.getSetToParallelTargets, { setId: ids.setId }),
    ],
    [
      "setParallelConversion.getSetToParallelTargetDetail",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setParallelConversion.getSetToParallelTargetDetail, {
          setId: ids.setId,
          targetSetId: ids.flagshipId,
        }),
    ],
    [
      "setParallelConversion.getParallelPromotionEligibility",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setParallelConversion.getParallelPromotionEligibility, {
          parallelId: ids.parallelId,
        }),
    ],
    [
      "setParallelConversion.getParallelPromotionPreview",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setParallelConversion.getParallelPromotionPreview, {
          parallelId: ids.parallelId,
          slSlotKey: "s0",
        }),
    ],
    [
      "setParallelConversion.getBrandSlHolders",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setParallelConversion.getBrandSlHolders, {
          variantTypeId: ids.parallelTypeId,
        }),
    ],
  ])("%s refuses a signed-in non-admin and a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedConversion(t);
    await expect(call(t.withIdentity(SIGNED_IN), ids)).rejects.toThrow();
    await expect(call(t, ids)).rejects.toThrow();
    // Refused before any write: both rows and both links are where seeded.
    const after = await t.run(async (ctx) => ({
      set: await ctx.db.get(ids.setId),
      base: await ctx.db.get(ids.baseId),
      parallel: await ctx.db.get(ids.parallelId),
      sets: await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "setName").eq("parentId", ids.brandId),
        )
        .collect(),
    }));
    expect(after.set).not.toBeNull();
    expect(after.base!.platformData).toEqual({ sportlots: { s0: "SL-BLUE" } });
    expect(after.parallel!.platformData).toEqual({ sportlots: { s0: "SL-GOLD" } });
    expect(after.sets).toHaveLength(2);
  });

  test("and an admin gets through (the gate is the refusal, not the arguments)", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedConversion(t);
    const result = await t
      .withIdentity(ADMIN)
      .mutation(api.setParallelConversion.convertSetToParallel, {
        setId: ids.setId,
        targetParallelTypeId: ids.parallelTypeId,
      });
    expect(result.parallelValue).toBe("Blue");
  });
});

describe("NEO-645 / NEO-656: the old review wizard has no surface at all", () => {
  /**
   * One-card Tidy Up replaced the wizard, and NEO-656 removed what was left of
   * it: the review queue, the skips, the name rows and the printed rows are
   * gone with their modules. Pinned the way the NEO-154 blocks are (convex-test
   * does not enforce the public/internal boundary): a module added back under
   * one of these names would be a door onto a table nothing reads any more.
   */
  test.each([
    "entityReviewQueue.ts",
    "entityReviewSkips.ts",
    "tidySkips.ts",
    "tidyMigrations.ts",
    "tidyTypedNames.ts",
    "cardPrintedNames.ts",
  ])("%s is gone", (file) => {
    expect(existsSync(join(__dirname, file))).toBe(false);
  });
});

describe("NEO-306: the Make insert of… door is admin-gated", () => {
  /**
   * Five queries and one mutation. The mutation moves marketplace links and
   * cards and deletes the emptied rows, so a refused call must write nothing:
   * the source row keeps its link and the Insert type gains no row.
   */
  async function seedInsertDoor(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const insert = (fields: Record<string, unknown>) =>
        ctx.db.insert("selectorOptions", {
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
          ...fields,
        } as never);
      const brandId = await insert({
        level: "manufacturer",
        value: "Bowman",
        metadata: { setNamePrefix: "Bowman" },
      });
      const setId = await insert({
        level: "setName",
        value: "Bowman",
        parentId: brandId,
        platformData: { bsc: { b0: "bowman" } },
      });
      const parallelTypeId = await insert({
        level: "variantType",
        value: "Parallel",
        parentId: setId,
      });
      const insertTypeId = await insert({
        level: "variantType",
        value: "Insert",
        parentId: setId,
      });
      const insertId = await insert({
        level: "insert",
        value: "Autos",
        parentId: insertTypeId,
      });
      const rowId = await insert({
        level: "insert",
        value: "Autos Red Ink",
        parentId: parallelTypeId,
        platformData: { sportlots: { s0: "SL-RED-INK" } },
        platformLabels: { sportlots: { s0: "Autos Red Ink" } },
        platformSlotSeq: { sportlots: 1 },
      });
      await ctx.db.patch(parallelTypeId, { children: [rowId] });
      await ctx.db.patch(insertTypeId, { children: [insertId] });
      await ctx.db.patch(setId, { children: [parallelTypeId, insertTypeId] });
      await ctx.db.patch(brandId, { children: [setId] });
      return { brandId, setId, parallelTypeId, insertTypeId, insertId, rowId };
    });
  }

  type Ids = Awaited<ReturnType<typeof seedInsertDoor>>;

  test.each([
    [
      "setInsertConversion.convertToInsert",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.mutation(api.setInsertConversion.convertToInsert, {
          rowId: ids.rowId,
          targetInsertTypeId: ids.insertTypeId,
          landing: { kind: "newInsert" },
        }),
    ],
    [
      "setInsertConversion.getMakeInsertEligibility",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setInsertConversion.getMakeInsertEligibility, { rowId: ids.rowId }),
    ],
    [
      "setInsertConversion.getMakeInsertTargets",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setInsertConversion.getMakeInsertTargets, { rowId: ids.rowId }),
    ],
    [
      "setInsertConversion.getMakeInsertTargetDetail",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setInsertConversion.getMakeInsertTargetDetail, {
          rowId: ids.rowId,
          targetSetId: ids.setId,
        }),
    ],
    [
      "setInsertConversion.getMakeInsertInsertDetail",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setInsertConversion.getMakeInsertInsertDetail, {
          rowId: ids.rowId,
          insertId: ids.insertId,
        }),
    ],
    [
      "setInsertConversion.getMakeInsertNamedPreview",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.setInsertConversion.getMakeInsertNamedPreview, {
          rowId: ids.rowId,
          targetSetId: ids.setId,
          name: "Autos",
        }),
    ],
  ])("%s refuses a signed-in non-admin and a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedInsertDoor(t);
    await expect(call(t.withIdentity(SIGNED_IN), ids)).rejects.toThrow();
    await expect(call(t, ids)).rejects.toThrow();
    const after = await t.run(async (ctx) => ({
      row: await ctx.db.get(ids.rowId),
      inserts: await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "insert").eq("parentId", ids.insertTypeId),
        )
        .collect(),
    }));
    expect(after.row!.platformData).toEqual({ sportlots: { s0: "SL-RED-INK" } });
    expect(after.inserts.map((r) => r._id)).toEqual([ids.insertId]);
  });

  test("and an admin gets through (the gate is the refusal, not the arguments)", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedInsertDoor(t);
    const result = await t
      .withIdentity(ADMIN)
      .mutation(api.setInsertConversion.convertToInsert, {
        rowId: ids.rowId,
        targetInsertTypeId: ids.insertTypeId,
        landing: { kind: "newParallel", insertId: ids.insertId },
      });
    expect(result.landedValue).toBe("Red Ink");
  });
});

describe("NEO-306: the SportLots-only review is admin-gated", () => {
  /**
   * Three reads and one write. The reads enumerate a brand's pending
   * SportLots names, its BSC-linked sets and a set's variant types; the save
   * mints sets and rows carrying SportLots links. Every one is `requireAdmin`
   * like every other set-builder door, and a refused save writes nothing: the
   * review keeps its entry and no set appears.
   */
  async function seedReview(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const insert = (fields: Record<string, unknown>) =>
        ctx.db.insert("selectorOptions", {
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
          ...fields,
        } as never);
      const sportId = await insert({ level: "sport", value: "Baseball" });
      const yearId = await insert({ level: "year", value: "2026", parentId: sportId });
      const brandId = await insert({
        level: "manufacturer",
        value: "Bowman",
        parentId: yearId,
        metadata: { setNamePrefix: "Bowman" },
      });
      const setId = await insert({
        level: "setName",
        value: "Bowman",
        parentId: brandId,
        platformData: { bsc: { b0: "bowman" } },
      });
      const parallelTypeId = await insert({
        level: "variantType",
        value: "Parallel",
        parentId: setId,
      });
      await ctx.db.patch(setId, { children: [parallelTypeId] });
      await ctx.db.patch(brandId, { children: [setId] });
      await ctx.db.insert("slSetReviews", {
        yearId,
        manufacturerId: brandId,
        entries: [{ slId: "SL-GOLD", label: "Gold" }],
        classifiedAt: 1_700_000_000_000,
      });
      return { brandId, setId, parallelTypeId };
    });
  }

  type Ids = Awaited<ReturnType<typeof seedReview>>;

  test.each([
    [
      "slSetReview.applySlSetReview",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.action(api.slSetReview.applySlSetReview, {
          manufacturerId: ids.brandId,
          decisions: [{ slId: "SL-GOLD", variantTypeId: ids.parallelTypeId }],
        }),
    ],
    [
      "slSetReview.getSlSetReview",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.slSetReview.getSlSetReview, { manufacturerId: ids.brandId }),
    ],
    [
      "slSetReview.getSlSetReviewSummary",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.slSetReview.getSlSetReviewSummary, { manufacturerId: ids.brandId }),
    ],
    [
      "slSetReview.getVariantTypesOfSet",
      (tt: ReturnType<typeof convexTest>, ids: Ids) =>
        tt.query(api.slSetReview.getVariantTypesOfSet, { setId: ids.setId }),
    ],
  ])("%s refuses a signed-in non-admin and a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedReview(t);
    await expect(call(t.withIdentity(SIGNED_IN), ids)).rejects.toThrow();
    await expect(call(t, ids)).rejects.toThrow();
    const after = await t.run(async (ctx) => ({
      reviews: await ctx.db.query("slSetReviews").collect(),
      underType: await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "insert").eq("parentId", ids.parallelTypeId),
        )
        .collect(),
    }));
    expect(after.reviews.map((r) => r.entries)).toEqual([
      [{ slId: "SL-GOLD", label: "Gold" }],
    ]);
    expect(after.underType).toEqual([]);
  });

  test("and an admin gets through (the gate is the refusal, not the arguments)", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedReview(t);
    const result = await t.withIdentity(ADMIN).action(api.slSetReview.applySlSetReview, {
      manufacturerId: ids.brandId,
      decisions: [{ slId: "SL-GOLD", variantTypeId: ids.parallelTypeId }],
    });
    expect(result.underType.parallel).toBe(1);
  });

  test.each([
    ["replaceScope", "internalMutation"],
    ["saveSetsChunk", "internalMutation"],
    ["createSlRowsUnderVariantType", "internalMutation"],
    ["removeReviewEntries", "internalMutation"],
    ["markSaveStarted", "internalMutation"],
    ["markSaveFinished", "internalMutation"],
    ["readReviewForSave", "internalQuery"],
    ["validateReviewTypes", "internalQuery"],
  ])("slSetReview.ts :: %s is declared %s (they trust their arguments)", (fn, keyword) => {
    const src = readFileSync(join(__dirname, "slSetReview.ts"), "utf8");
    expect(src).toContain(`export const ${fn} = ${keyword}({`);
  });
});

/**
 * NEO-325 (security re-audit) — two internal queries that trust their
 * arguments. `heldIdsForTwinNotice` reads rows by caller-supplied ids and
 * `baseSlIdsBesideVariantType` reads a variant type's Base ids; neither runs
 * `requireAdmin`, so either exported as a public `query` would leak slot ids.
 */
describe("NEO-325 internal queries stay internal", () => {
  test.each([
    ["selectorOptions.ts", "heldIdsForTwinNotice"],
    ["setReconciliation.ts", "baseSlIdsBesideVariantType"],
    // NEO-335 — reads caller-supplied team ids and answers each team's name
    // with no `requireAdmin`; only `commitCardChecklist`, behind its own
    // gate, may call it.
    ["selectorOptions.ts", "validateOperatorTeamIds"],
    // NEO-335 — the "Card titles" context. `titleSetFacts` reads a set's
    // features and set-level teams for a caller-supplied node, and
    // `playerNamesByIds` answers names for caller-supplied ids; neither runs
    // `requireAdmin`. Only `resolveChecklistEntities`, behind its own gate,
    // may call them.
    ["listingTitleContext.ts", "titleSetFacts"],
    ["listingTitleContext.ts", "playerNamesByIds"],
  ])("%s :: %s is declared internalQuery (it trusts its arguments)", (file, fn) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = internalQuery({`);
  });
});

/**
 * NEO-308 — security audit finding: `applyParallelGroupings` (the Group
 * Parallels save, now chunked client-side by `chunkGroupingPlan`) had no
 * entry here. Same shape as NEO-291's `setSelectorOptionCardNumberPrefix`
 * test: refused before any write, for a signed-in non-admin and for a
 * signed-out caller. A valid, inert one-entry plan so the refusal is the
 * gate itself, not argument validation.
 */
describe("NEO-308: applyParallelGroupings (the Group Parallels save) is admin-gated", () => {
  async function seedOneInsertUnderVariantType(t: ReturnType<typeof convexTest>) {
    const variantTypeId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Inserts",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const insertId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Refractor",
        parentId: variantTypeId,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      await ctx.db.patch(variantTypeId, { children: [id] });
      return id;
    });
    const targetId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Base Refractor",
        parentId: variantTypeId,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    return { variantTypeId, insertId, targetId };
  }

  test("refuses a signed-in non-admin and a signed-out caller, writing nothing", async () => {
    const t = convexTest(schema, modules);
    const { variantTypeId, insertId, targetId } = await seedOneInsertUnderVariantType(t);
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.selectorOptions.applyParallelGroupings, {
        variantTypeId,
        promotions: [{ insertId, targetInsertId: targetId }],
        demotions: [],
      });
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    await expect(call(t)).rejects.toThrow();

    // Refused before any patch: the source row never moved.
    const row = await t.run(async (ctx) => ctx.db.get(insertId));
    expect(row?.level).toBe("insert");
    expect(row?.parentId).toBe(variantTypeId);
  });

  test("and an admin gets through (the gate is the refusal, not the arguments)", async () => {
    const t = convexTest(schema, modules);
    const { variantTypeId, insertId, targetId } = await seedOneInsertUnderVariantType(t);
    const result = await t.withIdentity(ADMIN).mutation(api.selectorOptions.applyParallelGroupings, {
      variantTypeId,
      promotions: [{ insertId, targetInsertId: targetId }],
      demotions: [],
    });
    expect(result).toEqual({ success: true, promoted: 1, demoted: 0, reparented: 0, skipped: [] });
  });
});

describe("NEO-315: the placeholder download mints refuse a signed-out caller", () => {
  // `createPlaceholderPairDownloadUrls` is a public action added on this branch.
  // Pinned here because nothing enumerates the API: the entry is part of adding
  // the function. The refusal is a rejected promise, before any storage client
  // is built (no GCS credentials exist in this environment, so reaching one
  // would fail with a different message).
  test("createPlaceholderPairDownloadUrls", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.action(api.adapters.placeholderUploads.createPlaceholderPairDownloadUrls, {
        jobId: "job-any",
        frontIndex: 0,
        backIndex: 1,
      }),
    ).rejects.toThrow(/not authenticated/i);
  });

  test("createPlaceholderImageDownloadUrl (the single mint it shares its checks with)", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.action(api.adapters.placeholderUploads.createPlaceholderImageDownloadUrl, {
        jobId: "job-any",
        entryIndex: 0,
      }),
    ).rejects.toThrow(/not authenticated/i);
  });

  // SIGNED_IN's subject ("user") is not a Clerk id, so it can never become a
  // path segment: refused before a bucket or a storage client is consulted.
  test("createPlaceholderPairDownloadUrls refuses a signed-in identity with a malformed subject", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(SIGNED_IN).action(
        api.adapters.placeholderUploads.createPlaceholderPairDownloadUrls,
        { jobId: "job-any", frontIndex: 0, backIndex: 1 },
      ),
    ).rejects.toThrow(/Unexpected user id shape/);
  });

  test("createPlaceholderImageDownloadUrl refuses a signed-in identity with a malformed subject", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(SIGNED_IN).action(
        api.adapters.placeholderUploads.createPlaceholderImageDownloadUrl,
        { jobId: "job-any", entryIndex: 0 },
      ),
    ).rejects.toThrow(/Unexpected user id shape/);
  });
});

describe("NEO-322: the entity-name re-key is internal and armed, never public", () => {
  /**
   * `run` is reached by `npx convex run` WITHOUT `--identity`, so it carries no
   * `requireAdmin`: the declaration keyword plus the confirm phrase and the
   * `ALLOW_REKEY_ENTITY_NAMES` flag are the whole boundary. `applyPage` is the
   * write half and `scanPage` reads every player, team and league key; a public
   * twin of either would be an unauthenticated rewrite or read of the entity
   * tables. Same reading-the-source approach as the NEO-214 and NEO-289
   * blocks, for the same reason (convex-test does not enforce the boundary).
   */
  test.each([
    ["rekeyEntityNames.ts", "run", "internalAction"],
    ["rekeyEntityNames.ts", "scanPage", "internalQuery"],
    ["rekeyEntityNames.ts", "applyPage", "internalMutation"],
  ])("%s :: %s is declared %s", (file, fn, keyword) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${keyword}({`);
    expect(src).not.toContain(`export const ${fn} = action(`);
    expect(src).not.toContain(`export const ${fn} = query(`);
    expect(src).not.toContain(`export const ${fn} = mutation(`);
  });
});

describe("NEO-224: the set builder's deep-link resolver is admin-gated", () => {
  /**
   * `drillPath.resolveDrillPath` is public (the SPA calls it on a pasted link)
   * and reads up to seven selectorOptions rows by caller-supplied id, so it is
   * `requireAdmin` like every other set-builder read. A refusal must be the
   * gate, not argument validation: the ids are valid and the path is real.
   */
  test("refuses a signed-in non-admin and a signed-out caller, and answers an admin", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await expect(
      t.withIdentity(SIGNED_IN).query(api.drillPath.resolveDrillPath, { ids: [sportId] }),
    ).rejects.toThrow();
    await expect(
      t.query(api.drillPath.resolveDrillPath, { ids: [sportId] }),
    ).rejects.toThrow();
    // The same call as an admin is the control: it proves the refusals above
    // were the gate and not a bad argument.
    const path = await t
      .withIdentity(ADMIN)
      .query(api.drillPath.resolveDrillPath, { ids: [sportId] });
    expect(path).toEqual([{ _id: sportId, level: "sport" }]);
  });

  test("resolveDrillPath calls requireAdmin before its first read", () => {
    const src = readFileSync(join(__dirname, "drillPath.ts"), "utf8");
    const handler = src.slice(src.indexOf("handler:"));
    expect(handler.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(handler.indexOf("await requireAdmin(ctx)")).toBeLessThan(
      handler.indexOf("ctx.db"),
    );
  });
});

/**
 * NEO-325 — the Base match probe (the PARALLEL Reconcile dialog's check of an
 * unmatched marketplace set against NB's saved Base). One query and three
 * actions, all public because the dialog calls them, all `requireAdmin`: the
 * query reads a Base's whole checklist and the actions spend the caller's
 * marketplace session. The control for each refusal is an admin call that
 * passes the gate and contacts nothing (an empty id list, a non-parallel row).
 *
 * The two adapter halves the actions call trust their ids after the public
 * action checked them, so they stay `internalAction`.
 */
describe("NEO-325: the Base match probe is admin-gated, its adapter halves internal", () => {
  async function seedNonParallelType(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Inserts",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
  }

  test.each([
    [
      "baseMatchProbe.getBaseSignatureForVariantType",
      (tt: ReturnType<typeof convexTest>, id: Id<"selectorOptions">) =>
        tt.query(api.baseMatchProbe.getBaseSignatureForVariantType, { variantTypeId: id }),
    ],
    [
      "baseMatchProbe.probeSlFirstPage",
      (tt: ReturnType<typeof convexTest>) =>
        tt.action(api.baseMatchProbe.probeSlFirstPage, { setIds: [] }),
    ],
    [
      "baseMatchProbe.probeSlCount",
      (tt: ReturnType<typeof convexTest>) =>
        tt.action(api.baseMatchProbe.probeSlCount, { setIds: [] }),
    ],
    [
      "baseMatchProbe.probeBscSets",
      (tt: ReturnType<typeof convexTest>, id: Id<"selectorOptions">) =>
        tt.action(api.baseMatchProbe.probeBscSets, { variantTypeId: id, variantNameIds: [] }),
    ],
  ])("%s refuses a signed-in non-admin and a signed-out caller, and answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const id = await seedNonParallelType(t);
    await expect(call(t.withIdentity(SIGNED_IN), id)).rejects.toThrow();
    await expect(call(t, id)).rejects.toThrow();
    await expect(call(t.withIdentity(ADMIN), id)).resolves.toBeDefined();
  });

  test.each([
    ["adapters/sportlots.ts", "probeSlListcardsBatch"],
    ["adapters/buysportscards.ts", "probeBscChecklistBatch"],
  ])("%s :: %s is declared internalAction", (file, fn) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = internalAction({`);
    expect(src).not.toContain(`export const ${fn} = action({`);
  });
});

/**
 * NEO-335 — the entity review wizard's pre-save team suggestions. Public
 * because the wizard calls it; admin-only because it reads players' cards
 * and careers across a set. Its own file covers the answers; this pins the
 * gate beside every other decision.
 */
describe("NEO-335: the wizard's team suggestions are admin-gated", () => {
  test("cardChecklist.teamSuggestionsForPreview refuses a signed-out caller and a non-admin, and answers an admin", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const args = { selectorOptionId: sportId, players: [] };
    await expect(t.query(api.cardChecklist.teamSuggestionsForPreview, args)).rejects.toThrow();
    await expect(
      t.withIdentity(SIGNED_IN).query(api.cardChecklist.teamSuggestionsForPreview, args),
    ).rejects.toThrow();
    await expect(
      t.withIdentity(ADMIN).query(api.cardChecklist.teamSuggestionsForPreview, args),
    ).resolves.toBeDefined();
  });
});

/**
 * NEO-345 — the leaf's autograph format. Public because the checklist header
 * prompt and the set attributes panel call it; admin-only like every other
 * set-side edit, and it schedules a cascade over the leaf's cards, so the
 * refusal must land before the leaf is read or the walk is scheduled.
 */
describe("NEO-345: the autograph format door is admin-gated", () => {
  test("autographFormat.setAutographFormat refuses a signed-out caller and a non-admin without touching the row", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const leafId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Autographs",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const call = (tt: ReturnType<typeof convexTest>) =>
      tt.mutation(api.autographFormat.setAutographFormat, {
        selectorOptionId: leafId,
        value: "On Card",
      });
    await expect(call(t)).rejects.toThrow();
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow();
    const row = await t.run(async (ctx) => ctx.db.get(leafId));
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
    expect(row!.features).toBeUndefined();
    // And it is the admin gate that refused them: an admin's call lands.
    await call(t.withIdentity(ADMIN));
    expect((await t.run(async (ctx) => ctx.db.get(leafId)))!.features).toEqual({
      autographFormat: "On Card",
    });
    await drainScheduled(t);
  });

  test.each([
    ["autographFormat.ts", "cascadeAutographFormat", "internalAction"],
    ["autographFormat.ts", "cascadeAutographFormatPage", "internalMutation"],
    ["backfillBscAttributeFeatures.ts", "run", "internalMutation"],
    ["backfillAutographChips.ts", "run", "internalAction"],
    ["backfillAutographChips.ts", "backfillAutographChipsPage", "internalMutation"],
    ["backfillNoNumberTitles.ts", "run", "internalAction"],
    ["backfillNoNumberTitles.ts", "backfillNoNumberTitlesPage", "internalMutation"],
    ["backfillNoNumberTitles.ts", "applyApproved", "internalAction"],
    ["backfillNoNumberTitles.ts", "applyApprovedRows", "internalMutation"],
    ["backfillLeagueSeasonAndLevel.ts", "run", "internalMutation"],
    ["backfillLeagueSeasonAndLevel.ts", "listSportSets", "internalQuery"],
    ["listingTitleRequeue.ts", "queueRetitledCard", "internalMutation"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });
});

/**
 * NEO-356 — the Profile → Settings theme write. Public because the Settings
 * page calls it; signed-in only, because it writes the caller's own
 * `userProfiles` row and there is no anonymous row to write. Signed-out
 * visitors keep their choice in localStorage and never reach this. Its own
 * file covers the merge semantics; this pins the gate beside the others.
 */
describe("NEO-356: the theme preference write requires a signed-in caller, and the read answers only the caller", () => {
  test("userProfile.setThemePreference refuses a signed-out caller and lands for a signed-in one", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.userProfile.setThemePreference, { theme: "light" }),
    ).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("userProfiles").collect())).toEqual([]);

    await t.withIdentity(SIGNED_IN).mutation(api.userProfile.setThemePreference, { theme: "light" });
    const rows = await t.run(async (ctx) => ctx.db.query("userProfiles").collect());
    expect(rows.map((r) => [r.userId, r.preferences])).toEqual([
      [SIGNED_IN.subject, { theme: "light" }],
    ]);
  });

  // The narrow read ProfileThemeSync subscribes to app-wide. Signed out it
  // answers null (there is no anonymous row), and signed in it answers the
  // caller's OWN theme only, never another collector's.
  test("userProfile.getThemePreference answers null signed out and only the caller's own theme signed in", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", { userId: "someone-else", preferences: { theme: "dark" } });
    });
    expect(await t.query(api.userProfile.getThemePreference, {})).toBeNull();
    expect(await t.withIdentity(SIGNED_IN).query(api.userProfile.getThemePreference, {})).toBeNull();

    await t.withIdentity(SIGNED_IN).mutation(api.userProfile.setThemePreference, { theme: "light" });
    expect(await t.withIdentity(SIGNED_IN).query(api.userProfile.getThemePreference, {})).toBe("light");
    expect(await t.query(api.userProfile.getThemePreference, {})).toBeNull();
  });
});

/**
 * NEO-358 — the real collection. Every catalog read and every collection
 * function is public (the signed-in `/collection` calls them) and SIGNED-IN,
 * never admin: the catalog is shared reference data every collector browses,
 * and a collector's copies are their own (`collection.ts` scopes every read
 * and write to the caller; `collection.test.ts` covers the ownership
 * refusals). This pins the gate both ways: an anonymous caller is refused,
 * and a signed-in NON-admin gets through.
 */
describe("NEO-358: the collection and its catalog reads require a signed-in caller, not an admin", () => {
  const NOT_AN_ID = "not-an-id";
  const SIGNED_IN_GATED: Array<
    [string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]
  > = [
    ["collectionCatalog.drill", (t) => t.query(api.collectionCatalog.drill, {})],
    ["collectionCatalog.setPath", (t) => t.query(api.collectionCatalog.setPath, { setId: NOT_AN_ID })],
    ["collectionCatalog.setSummary", (t) => t.query(api.collectionCatalog.setSummary, { setId: NOT_AN_ID })],
    ["collectionCatalog.variantCards", (t) => t.query(api.collectionCatalog.variantCards, { variantId: NOT_AN_ID })],
    ["collectionCatalog.card", (t) => t.query(api.collectionCatalog.card, { cardId: NOT_AN_ID })],
    ["collectionCatalog.cards", (t) => t.query(api.collectionCatalog.cards, { cardIds: [] })],
    ["collectionCatalog.suggest", (t) => t.query(api.collectionCatalog.suggest, { q: "Gooden" })],
    ["collectionCatalog.search", (t) => t.query(api.collectionCatalog.search, { q: "Gooden" })],
    [
      "collectionOwnedSearch.ownedMatches",
      (t) => t.query(api.collectionOwnedSearch.ownedMatches, { q: "Gooden", side: "any", paginationOpts: { numItems: 10, cursor: null } }),
    ],
    ["collectionCatalog.cardsByPlayer", (t) => t.query(api.collectionCatalog.cardsByPlayer, { playerId: NOT_AN_ID })],
    ["collectionCatalog.cardsByTeam", (t) => t.query(api.collectionCatalog.cardsByTeam, { teamId: NOT_AN_ID })],
    ["collectionCatalog.team", (t) => t.query(api.collectionCatalog.team, { teamId: NOT_AN_ID })],
    ["collection.summary", (t) => t.query(api.collection.summary, {})],
    [
      "collection.ownedCards",
      (t) => t.query(api.collection.ownedCards, { paginationOpts: { numItems: 10, cursor: null } }),
    ],
    ["collection.copiesOf", (t) => t.query(api.collection.copiesOf, { cardId: NOT_AN_ID })],
    ["collection.copiesInVariant", (t) => t.query(api.collection.copiesInVariant, { variantId: NOT_AN_ID, side: "collection" })],
    ["collection.variantCompletion", (t) => t.query(api.collection.variantCompletion, { variantId: NOT_AN_ID, side: "collection" })],
    ["collection.setCompletion", (t) => t.query(api.collection.setCompletion, { setId: NOT_AN_ID, side: "collection" })],
    // NEO-364 — the same three reads on the inventory side, and the inventory list.
    ["collection.copiesInVariant (inventory)", (t) => t.query(api.collection.copiesInVariant, { variantId: NOT_AN_ID, side: "inventory" })],
    ["collection.variantCompletion (inventory)", (t) => t.query(api.collection.variantCompletion, { variantId: NOT_AN_ID, side: "inventory" })],
    ["collection.setCompletion (inventory)", (t) => t.query(api.collection.setCompletion, { setId: NOT_AN_ID, side: "inventory" })],
    // NEO-364 — `side` omitted (a tab on the pre-NEO-364 bundle): still signed-in gated.
    ["collection.copiesInVariant (no side)", (t) => t.query(api.collection.copiesInVariant, { variantId: NOT_AN_ID })],
    ["collection.variantCompletion (no side)", (t) => t.query(api.collection.variantCompletion, { variantId: NOT_AN_ID })],
    ["collection.setCompletion (no side)", (t) => t.query(api.collection.setCompletion, { setId: NOT_AN_ID })],
    ["collectionInventory.inventoryCards", (t) => t.query(api.collectionInventory.inventoryCards, {})],
    ["collection.buildingSets", (t) => t.query(api.collection.buildingSets, {})],
    ["collection.addHaves", (t) => t.mutation(api.collection.addHaves, { cardIds: [] })],
    ["collection.removeCopies", (t) => t.mutation(api.collection.removeCopies, { copyIds: [] })],
    // NEO-359 — binders and boxes, Up for Trade, the Want List, whole-set browse.
    [
      "collection.copiesInContainer",
      (t) =>
        t.query(api.collection.copiesInContainer, {
          containerId: NOT_AN_ID,
          paginationOpts: { numItems: 10, cursor: null },
        }),
    ],
    // NEO-815 — the whole-box desk's read of one of the caller's boxes.
    [
      "collection.boxLines",
      (t) =>
        t.query(api.collection.boxLines, {
          containerId: NOT_AN_ID,
          paginationOpts: { numItems: 10, cursor: null },
        }),
    ],
    // NEO-815 — the big-box desk's readers and the build's entry point: the caller's own boxes only.
    ["boxPages.boxSectionsState", (t) => t.query(api.boxPages.boxSectionsState, { containerId: NOT_AN_ID })],
    ["boxPages.boxSectionList", (t) => t.query(api.boxPages.boxSectionList, { containerId: NOT_AN_ID, cursor: null })],
    [
      "boxPages.boxSectionPage",
      (t) =>
        t.query(api.boxPages.boxSectionPage, {
          containerId: NOT_AN_ID,
          pile: { kind: "row", slot: 0 },
          cursor: null,
          numItems: 10,
        }),
    ],
    ["collectionCatalog.boxSectionLabels", (t) => t.query(api.collectionCatalog.boxSectionLabels, { variantIds: [] })],
    [
      "collection.tradeCopies",
      (t) => t.query(api.collection.tradeCopies, { paginationOpts: { numItems: 10, cursor: null } }),
    ],
    ["collection.copiesOfMany", (t) => t.query(api.collection.copiesOfMany, { cardIds: [] })],
    [
      "collection.cardsInSet",
      (t) =>
        t.query(api.collection.cardsInSet, {
          setId: NOT_AN_ID,
          paginationOpts: { numItems: 10, cursor: null },
        }),
    ],
    ["collectionContainers.list", (t) => t.query(api.collectionContainers.list, {})],
    ["collectionContainers.ensureSystem", (t) => t.mutation(api.collectionContainers.ensureSystem, {})],
    [
      "collectionContainers.create",
      (t) => t.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" }),
    ],
    ["collectionWants.list", (t) => t.query(api.collectionWants.list, {})],
    // NEO-378
    ["commonPrices.forVariants", (t) => t.query(api.commonPrices.forVariants, { variantIds: [] })],
    // NEO-1098 — the caller's own saved price guidance.
    ["priceGuide.forCards", (t) => t.query(api.priceGuide.forCards, { cards: [{ cardId: NOT_AN_ID }] })],
    ["priceGuide.forChecklists", (t) => t.query(api.priceGuide.forChecklists, { checklistIds: [NOT_AN_ID] })],
    // NEO-370 — the listing gate's read: the caller's own state rows, home and common price only.
    ["listingGate.forHome", (t) => t.query(api.listingGate.forHome, {})],
    // NEO-464 — the signed-in dashboard's own reads and its visit stamp.
    ["dashboard.justCompleted", (t) => t.query(api.dashboard.justCompleted, { sinceMs: 0 })],
    ["dashboard.setBoard", (t) => t.query(api.dashboard.setBoard, { setId: NOT_AN_ID })],
    ["dashboard.smartChecklist", (t) => t.query(api.dashboard.smartChecklist, { containerId: NOT_AN_ID })],
    ["dashboard.newSince", (t) => t.query(api.dashboard.newSince, { sinceMs: 0 })],
    ["dashboard.freshPulls", (t) => t.query(api.dashboard.freshPulls, { sinceMs: 0 })],
    ["dashboard.markVisit", (t) => t.mutation(api.dashboard.markVisit, {})],
    ["dashboard.couldFit", (t) => t.query(api.dashboard.couldFit, { containerId: NOT_AN_ID })],
    ["dashboard.intake", (t) => t.query(api.dashboard.intake, {})],
    ["dashboard.sales", (t) => t.query(api.dashboard.sales, {})],
    // NEO-853 — today's and the week's sold totals: numbers only, the caller's own orders.
    ["dashboard.salesTotals", (t) => t.query(api.dashboard.salesTotals, {})],
    ["dashboard.newSets", (t) => t.query(api.dashboard.newSets, {})],
    ["dashboard.newListings", (t) => t.query(api.dashboard.newListings, { sinceMs: 0 })],
    ["dashboard.syncAlerts", (t) => t.query(api.dashboard.syncAlerts, {})],
  ];

  test.each(SIGNED_IN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(SIGNED_IN_GATED)("%s answers a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).resolves.not.toThrow();
  });

  // The writes that need a real row to get past their argument validators are
  // pinned anonymously here against seeded ids; their signed-in behaviour,
  // including every ownership refusal, is collection.test.ts's.
  test("the id-taking collection writes reject an anonymous caller and write nothing", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      // NEO-363 — a card cannot exist without a sport above it.
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        lastUpdated: 0,
      });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Topps Chrome",
        parentId: sportId,
        platformData: {},
        lastUpdated: 0,
      });
      const variantId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: setId,
        platformData: {},
        lastUpdated: 0,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "1",
        cardName: "Card",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 0,
      });
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "binder",
        system: "main",
        name: "Main",
        lastUpdated: 0,
      });
      const copyId = await ctx.db.insert("collectionCopies", {
        ownerId: "someone",
        cardId,
        variantId,
        setId,
        homeId,
        quantity: 1,
        lastUpdated: 0,
      });
      const boxId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "box",
        system: "unsorted",
        name: "Unsorted",
        count: { copies: 0, lines: 0 },
        lastUpdated: 0,
      });
      // NEO-377 — a photo row on that copy, for the photo writes below.
      const photoId = await ctx.db.insert("collectionCopyPhotos", {
        ownerId: "someone",
        copyId,
        side: "front",
        token: "0".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "pending",
        since: 0,
      });
      return { setId, variantId, cardId, copyId, homeId, boxId, photoId };
    });
    const calls = [
      () => t.mutation(api.collection.addHave, { cardId: ids.cardId }),
      () => t.mutation(api.collection.addLineItem, { cardId: ids.cardId, details: { quantity: 1 } }),
      () => t.mutation(api.collection.updateCopy, { copyId: ids.copyId, details: { quantity: 2 } }),
      () => t.mutation(api.collection.removeCopy, { copyId: ids.copyId }),
      () => t.mutation(api.collection.restoreCopy, { cardId: ids.cardId, details: { quantity: 1 } }),
      () => t.mutation(api.collection.setBuilding, { setId: ids.setId, building: true }),
      // NEO-359
      () => t.mutation(api.collection.moveCopy, { copyId: ids.copyId, toHomeId: ids.homeId }),
      () => t.mutation(api.collection.placeCopy, { copyId: ids.copyId, slot: 0 }),
      () => t.mutation(api.collection.setTrade, { copyId: ids.copyId, on: true }),
      () => t.mutation(api.collectionContainers.update, { containerId: ids.homeId, label: null }),
      () => t.mutation(api.collectionContainers.empty, { containerId: ids.homeId }),
      () => t.mutation(api.collectionContainers.remove, { containerId: ids.homeId }),
      // NEO-410 — "Try again" on a smart binder's empty slots.
      () => t.mutation(api.binderRules.retryFits, { containerId: ids.homeId }),
      () => t.mutation(api.collectionWants.set, { cardId: ids.cardId, on: true }),
      // NEO-378
      () => t.mutation(api.commonPrices.set, { variantId: ids.variantId, priceCents: 25 }),
      // NEO-815 — the big-box build's entry point: the owner's own box, signed in.
      () => t.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: ids.boxId }),
      () => t.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: ids.boxId, rebuild: true }),
      // NEO-364
      () => t.mutation(api.collectionInventory.setBoxQuantity, { cardId: ids.cardId, boxId: ids.boxId, quantity: 2 }),
      () =>
        t.mutation(api.collectionInventory.undoBoxQuantity, {
          inverse: { cardId: ids.cardId, boxId: ids.boxId, steps: [] },
        }),
      // NEO-377 — a copy line's photos.
      () =>
        t.action(api.copyPhotos.startUpload, {
          copyId: ids.copyId,
          side: "front",
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
        }),
      () => t.action(api.copyPhotos.finishUpload, { photoId: ids.photoId }),
      () => t.mutation(api.copyPhotos.remove, { copyId: ids.copyId, side: "front" }),
      () => t.mutation(api.copyPhotos.swap, { copyId: ids.copyId }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Not authenticated/);
    const after = await t.run(async (ctx) => ({
      copies: await ctx.db.query("collectionCopies").collect(),
      building: await ctx.db.query("collectionBuildingSets").collect(),
      prices: await ctx.db.query("variantCommonPrices").collect(),
    }));
    expect(after.copies.map((c) => c.quantity)).toEqual([1]);
    expect(after.building).toEqual([]);
    expect(after.prices).toEqual([]);
    // NEO-377 — signed out, photosOf answers nothing rather than another collector's photos.
    expect(await t.query(api.copyPhotos.photosOf, { copyIds: [ids.copyId] })).toEqual([]);
    // (the seeded photo is only pending; copyPhotos.test.ts covers signed-out against a live one)
    expect(await t.query(api.copyPhotos.cardPhotos, { cardIds: [ids.cardId] })).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(ids.photoId)))?.status).toBe("pending");
    // (the single seeded copy also proves the anonymous setBoxQuantity wrote no box line)
  });

  // NEO-359 — the deleted-card want sweep's continuation is never callable by a client.
  test.each([
    ["collectionWants.ts", "sweepWantsOfDeletedCard", "internalMutation"],
    // NEO-377 — the upload bookkeeping takes an ownerId argument, so it must never be public.
    ["copyPhotos.ts", "reserveUpload", "internalMutation"],
    // NEO-973 — the drains' re-check before a withdrawal takes an ownerId argument.
    ["listingDrain.ts", "withdrawalRecheckInput", "internalQuery"],
    ["copyPhotos.ts", "pendingUpload", "internalQuery"],
    ["copyPhotos.ts", "commitUpload", "internalMutation"],
    ["copyPhotos.ts", "liveByToken", "internalQuery"],
    ["copyPhotos.ts", "deleteObjects", "internalAction"],
    ["copyPhotos.ts", "sweepCopyPhotos", "internalMutation"],
    // NEO-427 — a save's photos: these take a match or an ownerId argument.
    ["intakeRuns.ts", "intakePhotoWork", "internalQuery"],
    ["intakeRuns.ts", "recordIntakePhotos", "internalMutation"],
    ["intakeRuns.ts", "expireIntakePhotoAttach", "internalMutation"],
    ["intakeRuns.ts", "beginIntakePhotoRetry", "internalMutation"],
    ["intakeRuns.ts", "intakeRunSavedMatches", "internalQuery"],
    ["intakeRuns.ts", "recordIntakePhotoSide", "internalMutation"],
    // NEO-939 — queues a run's card checks: it takes only a run id.
    ["intakeRuns.ts", "queueRunIntakeChecks", "internalMutation"],
    ["intakePhotos.ts", "attachIntakePhotos", "internalAction"],
    ["intakePhotos.ts", "reattachIntakeRunPhotos", "internalAction"],
    // NEO-925 — the owned-parallel upkeep takes an ownerId argument.
    ["binderRules.ts", "fitOwnedCards", "internalAction"],
    ["binderRules.ts", "pickOwnedFits", "internalQuery"],
    ["binderRules.ts", "insertOwnedFit", "internalMutation"],
    // NEO-481 — hand photo edits: every row function takes a userId/ownerId
    // argument, and the renders take keys' parts, so none may ever be public.
    ["photoEditRows.ts", "scanSourceFacts", "internalQuery"],
    ["photoEditRows.ts", "copySourceFacts", "internalQuery"],
    ["photoEditRows.ts", "reserveScanEdit", "internalMutation"],
    ["photoEditRows.ts", "commitScanEdit", "internalMutation"],
    ["photoEditRows.ts", "failScanEdit", "internalMutation"],
    ["photoEditRows.ts", "reserveCopyEdit", "internalMutation"],
    ["photoEditRows.ts", "commitCopyEdit", "internalMutation"],
    ["photoEditRows.ts", "failCopyEdit", "internalMutation"],
    ["photoEditRows.ts", "undoCopyEdit", "internalMutation"],
    ["photoEditRows.ts", "dismissFailure", "internalMutation"],
    ["photoEditRows.ts", "sweepPhotoEditTickets", "internalMutation"],
    ["photoEditRows.ts", "claimEditWarmup", "internalMutation"],
    // NEO-988 — Auto crop: the rows take a userId/ownerId, the renders a key token.
    ["photoEditRows.ts", "reserveAutoCrop", "internalMutation"],
    ["photoEditRows.ts", "autoCropWanted", "internalMutation"],
    ["photoEditRows.ts", "enqueueHeavyAutoCrop", "internalMutation"],
    ["photoEditRows.ts", "expireAutoCrop", "internalMutation"],
    ["photoEdits.ts", "autoCropCopyFast", "internalAction"],
    ["photoEdits.ts", "autoCropCopyHeavy", "internalAction"],
    ["photoEdits.ts", "autoCropCopyPhotos", "action"],
    ["photoEdits.ts", "renderScanEdit", "internalAction"],
    ["photoEdits.ts", "renderCopyEdit", "internalAction"],
    ["photoEdits.ts", "warmEditRenderer", "internalAction"],
    // NEO-481 — the public edit entry points are actions that sign in first.
    ["photoEdits.ts", "photoEditSource", "action"],
    ["photoEdits.ts", "saveScanEdit", "action"],
    ["photoEdits.ts", "saveCopyPhotoEdit", "action"],
    ["photoEdits.ts", "undoCopyPhotoEdit", "action"],
    ["photoEdits.ts", "dismissPhotoEditFailure", "action"],
  ])(
    "%s :: %s is declared %s",
    (file, fn, kind) => {
      const src = readFileSync(join(__dirname, file), "utf8");
      expect(src).toContain(`export const ${fn} = ${kind}({`);
    },
  );
});

describe("NEO-361: card requests are the caller's own, and their review is admin-gated", () => {
  /**
   * A collector's requests, private cards and private sets are theirs alone
   * (every read and write scopes to the caller; `collectionRequests.test.ts`
   * covers the ownership refusals). Reviewing them reads every collector's
   * requests and writes the shared catalog link, so that half is admin.
   */
  const NOT_AN_ID = "not-an-id";
  const SIGNED_IN_GATED: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["collectionRequests.generateUploadUrl", (t) => t.mutation(api.collectionRequests.generateUploadUrl, {})],
    ["collectionRequests.mine", (t) => t.query(api.collectionRequests.mine, {})],
    ["collectionRequests.mySets", (t) => t.query(api.collectionRequests.mySets, {})],
    ["collectionRequests.privateCards", (t) => t.query(api.collectionRequests.privateCards, { ids: [] })],
    [
      "collectionRequests.privateSetCards",
      (t) => t.query(api.collectionRequests.privateSetCards, { privateSetId: NOT_AN_ID }),
    ],
    [
      "collectionRequests.fileCandidates",
      (t) => t.query(api.collectionRequests.fileCandidates, { privateCardId: NOT_AN_ID }),
    ],
  ];

  test.each(SIGNED_IN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(SIGNED_IN_GATED)("%s answers a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).resolves.not.toThrow();
  });

  const ADMIN_READS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["collectionRequests.review", (t) => t.query(api.collectionRequests.review, { requestId: NOT_AN_ID })],
  ];

  test.each(ADMIN_READS)("%s rejects anonymous and signed-in non-admin callers, and answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
    await expect(call(t.withIdentity(ADMIN))).resolves.not.toThrow();
  });

  /** A request of "user"'s with its private card, in a real set, beside a catalog card. */
  async function seed(t: ReturnType<typeof convexTest>) {
    return await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        lastUpdated: 0,
      });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Contenders",
        parentId: sportId,
        platformData: {},
        lastUpdated: 0,
      });
      const variantId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: setId,
        platformData: {},
        lastUpdated: 0,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "41",
        cardName: "Reggie White",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 0,
      });
      const requestId = await ctx.db.insert("requests", {
        ownerId: "user",
        kind: "card",
        state: "open",
        label: "Contenders #77 Rookie Nobody",
        openedAt: 0,
        activityAt: 0,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        subject: {},
        detail: {},
        lastUpdated: 0,
      });
      const privateCardId = await ctx.db.insert("privateCards", {
        ownerId: "user",
        requestId,
        setId,
        variantId,
        cardNumber: "77",
        player: "Rookie Nobody",
        lastUpdated: 0,
      });
      await ctx.db.patch(requestId, { subject: { privateCardId } });
      const setRequestId = await ctx.db.insert("requests", {
        ownerId: "user",
        kind: "set",
        state: "open",
        label: "1996 Playoff Contenders",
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
        requestId: setRequestId,
        sportId,
        year: "1996",
        brand: "Playoff",
        name: "Contenders",
        lastUpdated: 0,
      });
      await ctx.db.patch(setRequestId, { subject: { privateSetId } });
      return { sportId, setId, variantId, cardId, requestId, privateCardId, setRequestId, privateSetId };
    });
  }

  test("the id-taking collector writes reject an anonymous caller and write nothing", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const writes: Array<() => Promise<unknown>> = [
      () => t.mutation(api.collectionRequests.requestCard, { setId: ids.setId, variantId: ids.variantId, cardNumber: "9", player: "X" }),
      () => t.mutation(api.collectionRequests.requestSet, { sportId: ids.sportId, year: "1996", brand: "Playoff", name: "Contenders" }),
      () =>
        t.mutation(api.collectionRequests.addPrivateCard, {
          privateSetId: ids.privateSetId,
          variantName: "Base",
          cardNumber: "9",
          player: "X",
        }),
      () => t.mutation(api.collectionRequests.withdraw, { requestId: ids.requestId }),
      () => t.mutation(api.collectionRequests.fileAs, { privateCardId: ids.privateCardId, cardId: ids.cardId }),
    ];
    for (const write of writes) await expect(write()).rejects.toThrow(/Not authenticated/);
    const counts = await t.run(async (ctx) => ({
      requests: (await ctx.db.query("requests").collect()).length,
      cards: (await ctx.db.query("privateCards").collect()).length,
    }));
    expect(counts).toEqual({ requests: 2, cards: 1 });
  });

  test("approve and decline reject anonymous and signed-in non-admin callers, and leave the request waiting", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const decisions: Array<(c: ReturnType<typeof convexTest>) => Promise<unknown>> = [
      (c) => c.mutation(api.collectionRequests.approveCard, { requestId: ids.requestId, cardId: ids.cardId }),
      (c) => c.mutation(api.collectionRequests.approveSet, { requestId: ids.setRequestId, setId: ids.setId }),
      (c) => c.mutation(api.collectionRequests.decline, { requestId: ids.requestId }),
    ];
    for (const decide of decisions) {
      await expect(decide(t)).rejects.toThrow(/Not authenticated/);
      // The collector who asked can't decide their own request either.
      await expect(decide(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
    }
    const rows = await t.run(async (ctx) =>
      (await ctx.db.query("requests").collect()).map((r) => ({ state: r.state, resolution: r.resolution })),
    );
    expect(rows).toEqual([
      { state: "open", resolution: undefined },
      { state: "open", resolution: undefined },
    ]);
  });
});

describe("NEO-946: Change version is signed-in, on the caller's own copies", () => {
  /**
   * Every one is scoped to the caller's own copy (`copyVersion.test.ts` covers
   * another collector's). The reads answer a bad id as null.
   */
  const NOT_AN_ID = "not-an-id";
  const READS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["copyVersion.versions", (t) => t.query(api.copyVersion.versions, { copyId: NOT_AN_ID })],
    ["copyVersion.targetCard", (t) => t.query(api.copyVersion.targetCard, { copyId: NOT_AN_ID, variantId: NOT_AN_ID })],
    ["copyVersion.searchCards", (t) => t.query(api.copyVersion.searchCards, { copyId: NOT_AN_ID, variantId: NOT_AN_ID, q: "" })],
  ];

  test.each(READS)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(READS)("%s answers a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).resolves.toBeNull();
  });

  test("copyVersion.changeVersion rejects an anonymous caller and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ids = await t.run(async (ctx) => {
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "X",
        sortOrder: 0,
        platformData: {},
        lastUpdated: 0,
      });
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "user",
        kind: "binder",
        name: "Main",
        lastUpdated: 0,
      });
      const copyId = await ctx.db.insert("collectionCopies", {
        ownerId: "user",
        cardId,
        homeId,
        quantity: 1,
        lastUpdated: 0,
      });
      return { cardId, copyId };
    });
    await expect(t.mutation(api.copyVersion.changeVersion, ids)).rejects.toThrow(/Not authenticated/);
    expect(await t.run((ctx) => ctx.db.get(ids.copyId))).toMatchObject({ lastUpdated: 0 });
  });
});

describe("NEO-360: the public share-link reads are public by intent; the switches are signed-in", () => {
  // Anonymous ON PURPOSE: the caller is someone opening a link a collector
  // posted, who will never sign in. Each answers a stranger with the same
  // not-found it gives a private or missing page (publicCollection.test.ts
  // proves what they can and cannot return).
  const PUBLIC_BY_INTENT: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["publicCollection.binder", (t) => t.query(api.publicCollection.binder, { username: "nobody", path: "x-abcdef" })],
    [
      "publicCollection.binderCopies",
      (t) =>
        t.query(api.publicCollection.binderCopies, {
          username: "nobody",
          path: "x-abcdef",
          paginationOpts: { numItems: 10, cursor: null },
        }),
    ],
    ["publicCollection.box", (t) => t.query(api.publicCollection.box, { username: "nobody", path: "x-abcdef" })],
    [
      "publicCollection.boxCopies",
      (t) =>
        t.query(api.publicCollection.boxCopies, {
          username: "nobody",
          path: "x-abcdef",
          paginationOpts: { numItems: 10, cursor: null },
        }),
    ],
    // NEO-815 — a big public box: counts, pages of lines, labels, one line by its key.
    ["publicCollection.boxSectionsState", (t) => t.query(api.publicCollection.boxSectionsState, { username: "nobody", path: "x-abcdef" })],
    [
      "publicCollection.boxSectionList",
      (t) => t.query(api.publicCollection.boxSectionList, { username: "nobody", path: "x-abcdef", cursor: null }),
    ],
    [
      "publicCollection.boxSectionPage",
      (t) =>
        t.query(api.publicCollection.boxSectionPage, {
          username: "nobody",
          path: "x-abcdef",
          pile: { kind: "row", slot: 0 },
          cursor: null,
          numItems: 10,
        }),
    ],
    [
      "publicCollection.boxSectionLabels",
      (t) => t.query(api.publicCollection.boxSectionLabels, { username: "nobody", path: "x-abcdef", variantIds: [] }),
    ],
    [
      "publicCollection.boxCopy",
      (t) => t.query(api.publicCollection.boxCopy, { username: "nobody", path: "x-abcdef", cardId: "x", key: "y" }),
    ],
    ["publicCollection.startBoxSort", (t) => t.mutation(api.publicCollection.startBoxSort, { username: "nobody", path: "x-abcdef" })],
    ["publicCollection.shelf", (t) => t.query(api.publicCollection.shelf, { username: "nobody", shelf: "trade" })],
    ["publicCollection.shelves", (t) => t.query(api.publicCollection.shelves, { username: "nobody" })],
    [
      "publicCollection.wantList",
      (t) => t.query(api.publicCollection.wantList, { username: "nobody", paginationOpts: { numItems: 10, cursor: null } }),
    ],
    [
      "publicCollection.trade",
      (t) => t.query(api.publicCollection.trade, { username: "nobody", paginationOpts: { numItems: 10, cursor: null } }),
    ],
    [
      "publicCollection.forSale",
      (t) => t.query(api.publicCollection.forSale, { username: "nobody", paginationOpts: { numItems: 10, cursor: null } }),
    ],
  ];

  test.each(PUBLIC_BY_INTENT)("%s answers an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).resolves.toBeDefined();
  });

  test("publicCollection.ts holds no action and one mutation: startBoxSort, which only schedules a build", () => {
    const src = readFileSync(join(__dirname, "publicCollection.ts"), "utf8");
    expect(src).not.toMatch(/\b(action|internalMutation|internalAction)\(\{/);
    // NEO-815 — the one public write: idempotent, a public box only, and it starts nothing else.
    const mutations = [...src.matchAll(/export const (\w+) = mutation\(\{/g)].map((m) => m[1]);
    expect(mutations).toEqual(["startBoxSort"]);
  });

  test("startBoxSort starts nothing for a stranger, a private box or a box that is not big", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity({ subject: "collector_startsort_me" });
    await me.mutation(api.publicProfile.upsertPublicProfile, { username: "sorter" });
    const { containerId } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Quiet" });
    const path = (await t.run(async (ctx) => (await ctx.db.get(containerId))!.slug))!;
    await t.run(async (ctx) => ctx.db.patch(containerId, { sections: undefined, count: { lines: 5000, copies: 5000 } }));
    // Private: nothing starts, whoever asks.
    await t.mutation(api.publicCollection.startBoxSort, { username: "sorter", path });
    expect(await t.run(async (ctx) => (await ctx.db.get(containerId))!.sections)).toBeFalsy();
    // Public but not big: nothing starts.
    await me.mutation(api.collectionContainers.setVisibility, { containerId, visibility: "public" });
    await t.run(async (ctx) => ctx.db.patch(containerId, { count: { lines: 2000, copies: 2000 } }));
    await t.mutation(api.publicCollection.startBoxSort, { username: "sorter", path });
    expect(await t.run(async (ctx) => (await ctx.db.get(containerId))!.sections)).toBeFalsy();
  });

  test("the share switches reject an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    const containerId = await t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: "someone", kind: "binder", name: "B", lastUpdated: 0 }),
    );
    const calls = [
      () => t.mutation(api.collectionContainers.setVisibility, { containerId, visibility: "public" }),
      () => t.mutation(api.collectionContainers.setSlug, { containerId, slug: "my-binder" }),
      () => t.mutation(api.collectionContainers.ensureLink, { containerId }),
      () => t.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Not authenticated/);
    const row = await t.run(async (ctx) => ctx.db.get(containerId));
    expect(row?.visibility).toBeUndefined();
  });
});

describe("NEO-764: the buyer scan page read is public by intent, and answers a stranger with nothing", () => {
  test("publicTracking.scanPage answers an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(api.publicTracking.scanPage, { token: "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt" }),
    ).resolves.toBeNull();
  });

  test("publicTracking.scanPage reads a malformed token as the same null", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.publicTracking.scanPage, { token: "" })).resolves.toBeNull();
  });

  test("publicTracking.ts holds no mutation or action", () => {
    const src = readFileSync(join(__dirname, "publicTracking.ts"), "utf8");
    expect(src).not.toMatch(/\b(mutation|action|internalMutation|internalAction)\(\{/);
  });
});

describe("NEO-800: the packing list read is public by intent; the label-order functions are the signed-in seller's own", () => {
  test("publicTracking.packingList answers an anonymous caller, and a malformed token or order as the same null", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(api.publicTracking.packingList, { token: "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt", order: "1234" }),
    ).resolves.toBeNull();
    await expect(t.query(api.publicTracking.packingList, { token: "", order: "1234" })).resolves.toBeNull();
    await expect(
      t.query(api.publicTracking.packingList, { token: "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt", order: "" }),
    ).resolves.toBeNull();
  });

  test("the seller's reads answer an anonymous caller with nothing", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.shipping.recentOrdersForLabels, {})).resolves.toEqual([]);
    await expect(t.query(api.shipping.listMyLabelOrders, {})).resolves.toEqual([]);
  });

  test("shipping.setLabelOrders rejects an anonymous caller and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { purchaseId, saleId } = await t.run(async (ctx) => ({
      purchaseId: await ctx.db.insert("labelPurchases", {
        userId: "someone",
        easypostShipmentId: "shp_anon_800",
        trackingCode: "t",
        costCents: 1,
        weightOz: 1,
        toAddress: { name: "N", line1: "1", city: "C", state: "TX", postalCode: "1", country: "US" },
        labelUrl: "https://easypost-files.invalid/a.png",
        purchasedAt: 1,
      }),
      saleId: await ctx.db.insert("marketplaceSales", {
        ownerId: "someone",
        platform: "bsc",
        orderId: "o",
        orderNo: "1",
        orderDate: 1,
        status: "READY_TO_SHIP",
        totals: {},
        items: [],
        firstSeenAt: 1,
        lastUpdated: 1,
      }),
    }));
    await expect(t.mutation(api.shipping.setLabelOrders, { purchaseId, saleIds: [saleId] })).rejects.toThrow(
      /Not authenticated/,
    );
    expect((await t.run(async (ctx) => ctx.db.get(saleId)))?.labelPurchaseId).toBeUndefined();
  });

  describe("testing.seedMyTestPackingOrder is locked like the other testing seeds", () => {
    const args = { orderNo: "PK1", cards: [{ cardNumber: "2", quantity: 1 }] };
    const written = (t: ReturnType<typeof convexTest>) =>
      t.run(async (ctx) => (await ctx.db.query("marketplaceSales").collect()).length);

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    test("refuses an anonymous caller", async () => {
      vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
      const t = convexTest(schema, modules);
      await expect(t.mutation(api.testing.seedMyTestPackingOrder, args)).rejects.toThrow(/Not authenticated/);
      expect(await written(t)).toBe(0);
    });

    test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
      vi.stubEnv("TESTING_RESET_SECRET", "");
      const t = convexTest(schema, modules);
      await expect(t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestPackingOrder, args)).rejects.toThrow(
        /not enabled on this deployment/,
      );
      expect(await written(t)).toBe(0);
    });
  });

  test("linkOrdersAtPurchase and recordLabelPurchase are not public functions", () => {
    const src = readFileSync(join(__dirname, "shipping.ts"), "utf8");
    expect(src).toMatch(/export const linkOrdersAtPurchase = internalMutation\(/);
    expect(src).toMatch(/export const recordLabelPurchase = internalMutation\(/);
  });
});

describe("NEO-379: the intake run functions are signed-in, and the reads answer a stranger with nothing", () => {
  test("the writes reject an anonymous caller; the reads return null or empty", async () => {
    const t = convexTest(schema, modules);
    const { homeId, runId, pairId, cardId, matchId, sportId, copyId } = await t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "box",
        name: "B",
        lastUpdated: 0,
      });
      const runId = await ctx.db.insert("intakeRuns", {
        userId: "someone",
        jobId: "job-x",
        homeId,
        createdAt: 0,
        lastActivityAt: 0,
      });
      const pairId = await ctx.db.insert("placeholderPairs", {
        jobId: "job-x",
        userId: "someone",
        frontIndex: 0,
        backIndex: 1,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      });
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 0,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "A",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 0,
      } as never);
      const matchId = await ctx.db.insert("intakeMatches", {
        runId,
        userId: "someone",
        pairId,
        frontIndex: 0,
        backIndex: 1,
        readKey: "1",
        cardId,
        band: "matched",
        reason: "numberAndPlayer",
        confidence: 97,
        candidates: [],
        variations: [],
        photos: "failed",
        photoFailure: "error",
      } as never);
      const copyId = await ctx.db.insert("collectionCopies", {
        ownerId: "someone",
        cardId,
        homeId,
        quantity: 1,
        lastUpdated: 0,
      } as never);
      return { homeId, runId, pairId, cardId, matchId, sportId, copyId };
    });
    const writes = [
      () => t.mutation(api.intakeRuns.createIntakeRun, { jobId: "job-x", homeId }),
      () => t.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId, cardId }),
      () => t.mutation(api.intakeRuns.setIntakeRunDefaults, { runId, defaults: {} }),
      () => t.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId }),
      // NEO-382: the collector's answers.
      () => t.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 }),
      () => t.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId }),
      () => t.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId, setAside: true }),
      // NEO-446: a loose photo set aside.
      () => t.mutation(api.intakeRuns.setIntakePhotoAside, { runId, entryIndex: 0, setAside: true }),
      // NEO-427: the Saved tile's Try again.
      () => t.action(api.intakePhotos.retryIntakePhotos, { matchId }),
      // NEO-481: a box tile's own price.
      () => t.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 100 }),
      // NEO-795: the run's set changed, with the "match them again" answer.
      () =>
        t.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId: sportId, matched: "again" }),
      // NEO-939: the wider pick's writes.
      () => t.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId, serialNumber: "1/1" }),
      () => t.mutation(api.intakeRuns.retryIntakeMatchCheck, { runId, pairId }),
      () => t.mutation(api.intakeRuns.lookInAllForIntakeMatch, { runId, pairId }),
      () =>
        t.mutation(api.intakeRuns.answerIntakeVersionGroup, { runId, groupKey: "g", versionId: sportId }),
      // NEO-1102: what a run's sticker print is recorded with.
      () =>
        t.mutation(api.intakeRuns.recordIntakeStickerPrint, { runId, lines: [{ copyId, printed: 1 }] }),
    ];
    for (const call of writes) await expect(call()).rejects.toThrow(/Not authenticated/);
    expect((await t.run((ctx) => ctx.db.get(matchId)))?.photos).toBe("failed");
    expect((await t.run((ctx) => ctx.db.get(matchId)))?.readKey).toBe("1");
    expect(await t.query(api.intakeRuns.getIntakeRun, { runId })).toBeNull();
    expect(await t.query(api.intakeRuns.listIntakeMatches, { runId })).toEqual([]);
    // NEO-939: the same list read as rows and then cards.
    expect(await t.query(api.intakeRuns.listIntakeMatchRows, { runId })).toEqual([]);
    // NEO-1102: what of the run still needs a sticker.
    expect(await t.query(api.intakeRuns.listIntakeStickersToPrint, { runId })).toEqual({ anyPrinted: false, lines: [] });
    expect(await t.query(api.intakeRuns.intakeMatchCards, { homeId, cardIds: [cardId] })).toEqual([]);
    expect(await t.query(api.intakeRuns.listMyIntakeRuns, {})).toEqual([]);
    expect(await t.query(api.intakeRuns.searchIntakeCards, { runId, q: "1" })).toEqual([]);
    expect(await t.query(api.intakeRuns.intakeVersionChoices, { runId, pairId })).toBeNull();
    // NEO-939: another collector is refused the same way, and reads nothing.
    const them = t.withIdentity({ subject: "somebody-else" });
    for (const call of [
      () => them.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId, serialNumber: "1/1" }),
      () => them.mutation(api.intakeRuns.retryIntakeMatchCheck, { runId, pairId }),
      () => them.mutation(api.intakeRuns.lookInAllForIntakeMatch, { runId, pairId }),
      () =>
        them.mutation(api.intakeRuns.answerIntakeVersionGroup, { runId, groupKey: "g", versionId: sportId }),
      () =>
        them.mutation(api.intakeRuns.recordIntakeStickerPrint, { runId, lines: [{ copyId, printed: 1 }] }),
    ]) {
      await expect(call()).rejects.toThrow(/Intake run not found/);
    }
    expect(await them.query(api.intakeRuns.intakeVersionChoices, { runId, pairId })).toBeNull();
    expect(await them.query(api.intakeRuns.listIntakeStickersToPrint, { runId })).toEqual({ anyPrinted: false, lines: [] });
    const copies = await t.run(async (ctx) => ctx.db.query("collectionCopies").collect());
    expect(copies.map((copy) => copy._id)).toEqual([copyId]);
  });
});

describe("NEO-481: the hand photo edit functions are signed-in", () => {
  test("every public edit function rejects an anonymous caller and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { copyId, photoId } = await t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "box",
        name: "B",
        lastUpdated: 0,
      });
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 0,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "A",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 0,
      } as never);
      const copyId = await ctx.db.insert("collectionCopies", {
        ownerId: "someone",
        cardId,
        variantId: sportId,
        setId: sportId,
        homeId,
        quantity: 1,
        lastUpdated: 0,
      });
      const photoId = await ctx.db.insert("collectionCopyPhotos", {
        ownerId: "someone",
        copyId,
        side: "front",
        token: "a".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 0,
      });
      return { copyId, photoId };
    });
    const jobId = "00000000-0000-4000-8000-000000000000";
    const edit = { turns: 1 as const, crop: null };
    const calls = [
      () => t.action(api.photoEdits.photoEditSource, { ref: { kind: "scan", jobId, entryIndex: 0 } }),
      () => t.action(api.photoEdits.photoEditSource, { ref: { kind: "copy", copyId, side: "front" } }),
      () => t.action(api.photoEdits.saveScanEdit, { jobId, entryIndex: 0, edit, expectVersion: 0 }),
      () =>
        t.action(api.photoEdits.saveCopyPhotoEdit, {
          copyId,
          side: "front",
          edit,
          expectToken: "a".repeat(32),
          mode: "stored",
        }),
      () => t.action(api.photoEdits.undoCopyPhotoEdit, { copyId, photoId }),
      () => t.action(api.photoEdits.autoCropCopyPhotos, { copyId }),
      () => t.action(api.photoEdits.dismissPhotoEditFailure, { ref: { kind: "copy", copyId, side: "front" } }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Not authenticated/);
    const photos = await t.run(async (ctx) => ctx.db.query("collectionCopyPhotos").collect());
    expect(photos.map((p) => [p._id, p.status])).toEqual([[photoId, "live"]]);
  });
});

describe("NEO-386: the scanner code functions are signed-in", () => {
  test("both reject an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "box",
        name: "B",
        lastUpdated: 0,
      });
      return await ctx.db.insert("intakeRuns", {
        userId: "someone",
        jobId: "job-x",
        homeId,
        createdAt: 0,
        lastActivityAt: 0,
      });
    });
    await expect(t.mutation(api.intakeScanner.scannerCodeForIntakeRun, { runId })).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      t.query(api.intakeScanner.joinIntakeRunByScannerCode, { code: "ABCDEF" }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("another signed-in collector gets no code and no run", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "box",
        name: "B",
        lastUpdated: 0,
      });
      return await ctx.db.insert("intakeRuns", {
        userId: "someone",
        jobId: "job-x",
        homeId,
        createdAt: 0,
        lastActivityAt: 0,
        scannerCode: "ABCDEF",
      });
    });
    const other = t.withIdentity(SIGNED_IN);
    await expect(other.mutation(api.intakeScanner.scannerCodeForIntakeRun, { runId })).rejects.toThrow(
      /Intake run not found/,
    );
    expect(await other.query(api.intakeScanner.joinIntakeRunByScannerCode, { code: "ABCDEF" })).toBeNull();
  });
});

/**
 * NEO-407 — `latencyProbe.ping` / `pingMutation` / `pingWrite`: public and ANONYMOUS by
 * intent (the E2E latency probe calls them with no session). Pinned: anonymous
 * calls answer null and write nothing (pingWrite: its own single row, off
 * prod only); with `TESTING_RESET_SECRET` unset
 * (production) they return before any read; an oversized nonce is refused.
 */
describe("NEO-407 latencyProbe — anonymous by intent, fails closed in prod", () => {
  test("anonymous calls answer null and write nothing, with or without the testing secret", async () => {
    const saved = process.env.TESTING_RESET_SECRET;
    try {
      for (const secret of [undefined, "x"]) {
        if (secret === undefined) delete process.env.TESTING_RESET_SECRET;
        else process.env.TESTING_RESET_SECRET = secret;
        const t = convexTest(schema, modules);
        await seedSport(t);
        expect(await t.query(api.latencyProbe.ping, { nonce: "n" })).toBeNull();
        expect(await t.mutation(api.latencyProbe.pingMutation, { nonce: "n" })).toBeNull();
        const rows = await t.run(async (ctx) => ctx.db.query("selectorOptions").collect());
        expect(rows).toHaveLength(1);
        // pingWrite touches only its own one-row table, and only off prod.
        expect(await t.mutation(api.latencyProbe.pingWrite, { nonce: "n" })).toBeNull();
        expect(await t.mutation(api.latencyProbe.pingWrite, { nonce: "m" })).toBeNull();
        const beats = await t.run(async (ctx) => ctx.db.query("latencyProbeBeats").collect());
        expect(beats).toHaveLength(secret === undefined ? 0 : 1);
      }
    } finally {
      if (saved === undefined) delete process.env.TESTING_RESET_SECRET;
      else process.env.TESTING_RESET_SECRET = saved;
    }
  });

  test("the production gate and the nonce cap stay in the source", () => {
    const src = readFileSync(join(__dirname, "latencyProbe.ts"), "utf8");
    expect(src).toContain("Boolean(process.env.TESTING_RESET_SECRET)");
    expect(src.match(/if \(!probeEnabled\(args\.nonce\)\) return null;/g)).toHaveLength(3);
  });

  test("an oversized nonce is refused", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.latencyProbe.ping, { nonce: "x".repeat(65) })).rejects.toThrow(/nonce too long/);
  });
});

/**
 * NEO-370 — marketplace listing (`listingSync.ts`): the settings, Start, Sync,
 * the Sync status tab and the Sales screen, plus a box's "Listed on
 * marketplaces" setting (`collectionContainers.setContainerListed`). Every one
 * is the signed-in caller's own (a collector, not an admin); the owner is
 * never an argument. The admin's read-only Sync status takes an `ownerId`, so
 * it is admin-only. The walks that queue and clear a collector's changes take
 * an `ownerId`, so they are internal.
 */
describe("NEO-370: listing is the signed-in collector's own", () => {
  async function seedVariant(t: ReturnType<typeof convexTest>): Promise<Id<"selectorOptions">> {
    const sportId = await seedSport(t);
    return t.run(async (ctx) => {
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Topps",
        parentId: sportId,
        platformData: {},
        lastUpdated: 0,
      });
      return ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: setId,
        platformData: {},
        lastUpdated: 0,
      });
    });
  }
  const CALLS: Array<
    [string, (t: ReturnType<typeof convexTest>, variantId: Id<"selectorOptions">) => Promise<unknown>]
  > = [
    ["listingSync.listingSettings", (t) => t.query(api.listingSync.listingSettings, {})],
    ["listingSync.syncStatus", (t) => t.query(api.listingSync.syncStatus, {})],
    [
      "listingSync.syncSetProblems",
      (t, variantId) => t.query(api.listingSync.syncSetProblems, { variantId, platform: "bsc" }),
    ],
    [
      "listingSync.listSales",
      (t) => t.query(api.listingSync.listSales, { paginationOpts: { numItems: 10, cursor: null } }),
    ],
    ["listingSync.syncVariant", (t, variantId) => t.mutation(api.listingSync.syncVariant, { variantId })],
  ];
  const ADMIN_CALLS: Array<
    [string, (t: ReturnType<typeof convexTest>, variantId: Id<"selectorOptions">) => Promise<unknown>]
  > = [
    ["listingSync.adminSyncOwners", (t) => t.query(api.listingSync.adminSyncOwners, {})],
    ["listingSync.adminSyncStatus (every collector)", (t) => t.query(api.listingSync.adminSyncStatus, {})],
    [
      "listingSync.adminSyncStatus (one collector)",
      (t) => t.query(api.listingSync.adminSyncStatus, { ownerId: "someone" }),
    ],
    [
      "listingSync.adminSyncSetProblems",
      (t, variantId) =>
        t.query(api.listingSync.adminSyncSetProblems, { ownerId: "someone", variantId, platform: "bsc" }),
    ],
  ];

  test.each(CALLS)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t, await seedVariant(t))).rejects.toThrow(/Not authenticated/);
  });

  test.each(CALLS)("%s answers a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN), await seedVariant(t))).resolves.not.toThrow();
  });

  test.each(ADMIN_CALLS)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t, await seedVariant(t))).rejects.toThrow(/Not authenticated/);
  });

  test.each(ADMIN_CALLS)("%s rejects a signed-in NON-ADMIN caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN), await seedVariant(t))).rejects.toThrow(/Admin access required/);
  });

  test.each(ADMIN_CALLS)("%s answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(ADMIN), await seedVariant(t))).resolves.toBeDefined();
  });

  // Revision 5 ("If you have credentials you are syncing"): there is no
  // Start. Listing starts from a saved sign-in, server-side, so nothing a
  // client can call makes or wakes a listing state row by itself.
  test("startListing is gone: no public way to start listing but saving a sign-in", () => {
    const src = readFileSync(join(__dirname, "listingSync.ts"), "utf8");
    expect(src).not.toMatch(/export const startListing\s*=/);
    expect(src).toContain("export async function setUpListing(");
    expect(src).not.toContain("export const setUpListing");
  });

  test.each([
    ["listingSync.ts", "startListingWalk", "internalMutation"],
    ["listingSync.ts", "setUpSavedSignInsPage", "internalMutation"],
    ["listingSync.ts", "queueBoxesPage", "internalMutation"],
    ["credentials.ts", "storeTestCredentials", "internalAction"],
    ["userProfile.ts", "updateSiteCredentialStatus", "internalMutation"],
  ])("%s %s stays %s (it starts listing, or writes the E2E test marker)", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });

  test("the E2E test marker is written only by the testing seed's path, and refused off testing deployments", () => {
    // `testListingOff` may be written only through `holdTestListingOff`
    // (gated on TESTING_RESET_SECRET), reached only from
    // `updateSiteCredentialStatus` with `listing: "testOff"`, which only the
    // testing seed and its internal store pass.
    const sync = readFileSync(join(__dirname, "listingSync.ts"), "utf8");
    const hold = sync.slice(sync.indexOf("export async function holdTestListingOff("));
    expect(hold.slice(0, hold.indexOf("\n}\n"))).toContain("if (!process.env.TESTING_RESET_SECRET)");
    const store = readFileSync(join(__dirname, "credentials.ts"), "utf8");
    const seedStore = store.slice(store.indexOf("export const storeTestCredentials"));
    expect(seedStore.slice(0, seedStore.indexOf("\n});\n"))).toContain("if (!process.env.TESTING_RESET_SECRET)");
    // The collector's own save always passes "save", never "testOff".
    const save = store.slice(store.indexOf("export const saveCredentials"));
    expect(save.slice(0, save.indexOf("\n});\n"))).toContain('connectAndStore(ctx, userId, args.site, username, password, "save")');
    expect(save.slice(0, save.indexOf("\n});\n"))).not.toContain('"testOff"');
  });

  test("an anonymous Sync is refused and writes no state row", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.listingSync.syncVariant, { variantId: await seedVariant(t) })).rejects.toThrow(
      /Not authenticated/,
    );
    expect(await t.run(async (ctx) => ctx.db.query("marketplaceListingStates").collect())).toEqual([]);
  });

  test("a box's listed setting: anonymous refused; another collector's box not found; the owner's own answers", async () => {
    const t = convexTest(schema, modules);
    const boxId = await t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: SIGNED_IN.subject, kind: "box", name: "Box", lastUpdated: 0 }),
    );
    await expect(
      t.mutation(api.collectionContainers.setContainerListed, { containerId: boxId, listed: false }),
    ).rejects.toThrow(/Not authenticated/);
    await expect(
      t
        .withIdentity({ subject: "someone_else_370" })
        .mutation(api.collectionContainers.setContainerListed, { containerId: boxId, listed: false }),
    ).rejects.toThrow();
    expect((await t.run((ctx) => ctx.db.get(boxId)))?.listedOnMarketplaces).toBeUndefined();
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.collectionContainers.setContainerListed, { containerId: boxId, listed: false }),
    ).resolves.toBeNull();
  });

  test("NEO-765: a box's sort setting: anonymous refused; another collector's box refused; the owner's own answers", async () => {
    const t = convexTest(schema, modules);
    const boxId = await t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: SIGNED_IN.subject, kind: "box", name: "Box", lastUpdated: 0 }),
    );
    await expect(t.mutation(api.collectionContainers.setBoxSort, { containerId: boxId, on: true })).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      t.withIdentity({ subject: "someone_else_765" }).mutation(api.collectionContainers.setBoxSort, { containerId: boxId, on: true }),
    ).rejects.toThrow();
    expect((await t.run((ctx) => ctx.db.get(boxId)))?.sortBySet).toBeUndefined();
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.collectionContainers.setBoxSort, { containerId: boxId, on: true }),
    ).resolves.toEqual({ previous: false });
  });

  test.each([
    ["listingSync.ts", "queueBoxesPage", "internalMutation"],
    ["listingSync.ts", "queueListedBoxPage", "internalMutation"],
    ["listingSync.ts", "clearOutboxPage", "internalMutation"],
    ["listingSync.ts", "queueVariantPage", "internalMutation"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });
});

describe("NEO-415: eBay connection surface", () => {
  test("the connection query and the mutations refuse an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.ebayConnect.connectionState, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.ebayConnect.beginConnect, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.ebayConnect.setBestOffer, { on: false })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.ebayConnect.setCardWeight, { ounces: 2 })).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("ebaySellerSettings").collect())).toEqual([]);
  });

  test.each([
    "completeConnect",
    "disconnect",
    "readPolicies",
    "createStandardPolicies",
    "savePolicies",
    "saveLocation",
  ])("ebayConnect :: %s is a public action that starts with requireSignedIn", (fn) => {
    const src = readFileSync(join(__dirname, "ebayConnect.ts"), "utf8");
    const start = src.indexOf(`export const ${fn} = action({`);
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n});\n", start));
    expect(body).toContain("await requireSignedIn(ctx)");
  });

  test.each([
    ["ebayConnect.ts", "recordEbayConnection", "internalMutation"],
    ["ebayConnect.ts", "connectGuard", "internalQuery"],
    ["ebayConnect.ts", "forgetEbayConnection", "internalMutation"],
    ["ebayConnect.ts", "markEbayLinksEnded", "internalMutation"],
    ["ebayConnect.ts", "purgeEbayHistoryPage", "internalMutation"],
    ["ebayConnect.ts", "consumeConnectNonce", "internalMutation"],
    ["ebayConnect.ts", "writePolicySettings", "internalMutation"],
    ["ebayConnect.ts", "writeLocationSettings", "internalMutation"],
    ["ebayConnect.ts", "fillEmptyPolicySlots", "internalMutation"],
    ["ebayConnect.ts", "writeSetupProgress", "internalMutation"],
    ["ebayConnect.ts", "purgeEbayLinksPage", "internalMutation"],
    ["ebayConnect.ts", "processAccountDeletion", "internalAction"],
    ["credentials.ts", "connectEbay", "internalAction"],
    ["credentials.ts", "disconnectEbay", "internalAction"],
    ["credentials.ts", "disconnectEbayAndWithdraw", "internalAction"],
    ["credentials.ts", "verifyEbayNotification", "internalAction"],
    ["ebayOrderNotices.ts", "ownersForOrderNotice", "internalQuery"],
    ["ebayOrderNotices.ts", "ownersForShippedOrder", "internalQuery"],
    ["ebayOrderNotices.ts", "ensureOrderNotices", "internalAction"],
    ["ebayOrderNotices.ts", "ensureAllOrderNotices", "internalMutation"],
    ["listingDrainEbay.ts", "recordEbayLinks", "internalMutation"],
    ["listingDrainEbay.ts", "claimEbayLinkCopies", "internalMutation"],
    ["listingDrainEbay.ts", "refileEbayLinks", "internalMutation"],
    ["listingDrainEbay.ts", "ebayLinksForSkus", "internalQuery"],
    ["listingDrainEbay.ts", "ebayCopyListingsToKeep", "internalQuery"],
    ["listingDrainEbay.ts", "ebayPhotoOwners", "internalQuery"],
    ["listingDrainEbay.ts", "recheckOverListings", "internalMutation"],
    ["listingDrainMyslabs.ts", "claimMyslabsLinkCopies", "internalMutation"],
    ["listingDrain.ts", "recordConditionsPushed", "internalMutation"],
    // NEO-1118: the order notice's nudged poll. None is callable by a client.
    ["listingSales.ts", "ebayNudgeAllowed", "internalQuery"],
    ["listingSales.ts", "ebayNudgePending", "internalQuery"],
    ["listingSales.ts", "requestEbayNudge", "internalMutation"],
    ["listingSales.ts", "deferEbayNudge", "internalMutation"],
    ["listingSales.ts", "runEbayNudge", "internalAction"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });

  test("an eBay session is seeded from a refresh token only on a testing deployment", () => {
    const src = readFileSync(join(__dirname, "credentials.ts"), "utf8");
    const connect = src.slice(src.indexOf("export const connectEbay"));
    expect(connect.slice(0, connect.indexOf("\n});\n"))).toContain(
      "if (args.refreshToken !== undefined && !process.env.TESTING_RESET_SECRET)",
    );
    expect(connect.slice(0, connect.indexOf("\n});\n"))).toContain(
      'if (args.refreshToken !== undefined && ebayConfig()?.environment !== "sandbox")',
    );
  });

  test("the eBay account-deletion POST verifies the signature before it schedules anything", () => {
    const src = readFileSync(join(__dirname, "ebayConnect.ts"), "utf8");
    const start = src.indexOf("export const ebayDeletionNotice = httpAction(");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n});\n", start));
    const verify = body.indexOf("internal.credentials.verifyEbayNotification");
    const schedule = body.indexOf("ctx.scheduler.runAfter");
    expect(verify).toBeGreaterThan(0);
    expect(schedule).toBeGreaterThan(verify);
    expect(body.indexOf("ctx.scheduler")).toBe(schedule);
  });
});

describe("NEO-774: listingDrainMyslabs' one public function", () => {
  const src = readFileSync(join(__dirname, "listingDrainMyslabs.ts"), "utf8");

  test.each([["listingDrainMyslabs.ts", "releaseMyslabsPosting", "mutation"]])(
    "%s :: %s is declared %s",
    (file, fn, kind) => {
      expect(readFileSync(join(__dirname, file), "utf8")).toContain(`export const ${fn} = ${kind}({`);
    },
  );

  test("the public surface of listingDrainMyslabs.ts is exactly releaseMyslabsPosting", () => {
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns).toEqual(["releaseMyslabsPosting"]);
  });

  test("releaseMyslabsPosting resolves the caller before any read, write or schedule", () => {
    const at = src.indexOf("export const releaseMyslabsPosting = ");
    const handler = src.indexOf("handler: async (ctx", at);
    const body = src.slice(handler, src.indexOf("\n});\n", handler));
    const gateAt = body.indexOf("await getCurrentUserId(ctx)");
    expect(gateAt).toBeGreaterThan(-1);
    expect(body.slice(0, gateAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    // A refusal for no caller comes before anything else touches the context.
    const refusalAt = body.indexOf("if (!ownerId) return");
    expect(refusalAt).toBeGreaterThan(gateAt);
    expect(body.slice(gateAt, refusalAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
  });
});

describe("NEO-982: the stuck listings are the signed-in seller's own", () => {
  const src = readFileSync(join(__dirname, "stuckListings.ts"), "utf8");

  test("the public surface of stuckListings.ts is exactly mine, forCard and markFixed", () => {
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => [m[1], m[2]]);
    expect(publicFns).toEqual([
      ["mine", "query"],
      ["forCard", "query"],
      ["markFixed", "mutation"],
    ]);
    expect(src).toContain("export const record = internalMutation({");
  });

  test("markFixed resolves the caller before any read, write or schedule", () => {
    const at = src.indexOf("export const markFixed = ");
    const handler = src.indexOf("handler: async (ctx", at);
    const body = src.slice(handler, src.indexOf("\n});\n", handler));
    const gateAt = body.indexOf("await getCurrentUserId(ctx)");
    expect(gateAt).toBeGreaterThan(-1);
    expect(body.slice(0, gateAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    const refusalAt = body.indexOf("if (!ownerId) return");
    expect(refusalAt).toBeGreaterThan(gateAt);
    expect(body.slice(gateAt, refusalAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
  });

  test("an anonymous caller reads nothing and fixes nothing", async () => {
    const t = convexTest(schema, modules);
    const { cardId, linkId } = await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, lastUpdated: 0 });
      const cardId = await ctx.db.insert("cardChecklist", {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "Player 1",
        listingTitle: "2021 Topps #1",
        sportId,
        platformData: {},
        sortOrder: 0,
        lastUpdated: 0,
      } as never);
      const linkId = await ctx.db.insert("myslabsListingLinks", {
        ownerId: "someone",
        cardId,
        listingKey: "R-A",
        target: { kind: "raw", condition: "A" },
        sku: "NB3-x",
        status: "live",
        stuck: { kind: "up", at: 1 },
        lastUpdated: 0,
      });
      return { cardId, linkId };
    });
    await expect(t.query(api.stuckListings.mine, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.query(api.stuckListings.forCard, { cardId })).rejects.toThrow(/Not authenticated/);
    expect(await t.mutation(api.stuckListings.markFixed, { platform: "myslabs", linkId })).toEqual({
      ok: false,
      error: "Sign in to do that.",
    });
    expect((await t.run((ctx) => ctx.db.get(linkId)))?.status).toBe("live");
  });
});

describe("NEO-749: MySlabs connection surface", () => {
  test("the connection query, the settings mutations and both actions refuse an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.myslabsConnect.connectionState, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.myslabsConnect.setMinimum, { cents: 2000 })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.myslabsConnect.setOffers, { on: false })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.myslabsConnect.setShipping, { cents: 100 })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.myslabsConnect.setMinimumOffer, { percent: 70 })).rejects.toThrow(/Not authenticated/);
    await expect(t.action(api.myslabsConnect.saveKey, { key: "x" })).rejects.toThrow(/Not authenticated/);
    await expect(t.action(api.myslabsConnect.disconnect, {})).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("myslabsSellerSettings").collect())).toEqual([]);
  });

  test.each(["saveKey", "disconnect"])("myslabsConnect :: %s is a public action that starts with requireSignedIn", (fn) => {
    const src = readFileSync(join(__dirname, "myslabsConnect.ts"), "utf8");
    const start = src.indexOf(`export const ${fn} = action({`);
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n});\n", start));
    expect(body).toContain("await requireSignedIn(ctx)");
  });

  test.each(["connectionState", "setMinimum", "setOffers", "setShipping", "setMinimumOffer"])(
    "myslabsConnect :: %s is a public function that starts with requireSignedIn",
    (fn) => {
      const src = readFileSync(join(__dirname, "myslabsConnect.ts"), "utf8");
      const start = src.search(new RegExp(`export const ${fn} = (query|mutation)\\(\\{`));
      expect(start).toBeGreaterThanOrEqual(0);
      const body = src.slice(start, src.indexOf("\n});\n", start));
      expect(body).toContain("await requireSignedIn(ctx)");
    },
  );

  test.each([
    ["myslabsConnect.ts", "recordMyslabsConnection", "internalMutation"],
    ["myslabsConnect.ts", "connectGuard", "internalQuery"],
    ["myslabsConnect.ts", "kickMyslabsDrain", "internalMutation"],
    ["myslabsConnect.ts", "liveMyslabsLinksPage", "internalQuery"],
    ["myslabsConnect.ts", "stopMyslabsListing", "internalMutation"],
    ["myslabsConnect.ts", "myslabsDrainRunning", "internalQuery"],
    ["myslabsConnect.ts", "markMyslabsLinksEnded", "internalMutation"],
    ["myslabsConnect.ts", "purgeMyslabsLinksPage", "internalMutation"],
    ["myslabsConnect.ts", "forgetMyslabsConnection", "internalMutation"],
    ["credentials.ts", "connectMyslabs", "internalAction"],
    ["credentials.ts", "disconnectMyslabsAndWithdraw", "internalAction"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });

  test("Disconnect withdraws every slab before it deletes the stored session", () => {
    const src = readFileSync(join(__dirname, "credentials.ts"), "utf8");
    const start = src.indexOf("export const disconnectMyslabsAndWithdraw");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n});\n", start));
    const withdraw = body.indexOf("withdrawLiveMyslabsSlabs(");
    const deleteSession = body.indexOf('method: "DELETE"');
    const forget = body.indexOf("internal.myslabsConnect.forgetMyslabsConnection");
    expect(withdraw).toBeGreaterThan(0);
    expect(deleteSession).toBeGreaterThan(withdraw);
    expect(forget).toBeGreaterThan(deleteSession);
  });

  test("the webhook URL is built in one place, the owner's own connectionState", () => {
    const src = readFileSync(join(__dirname, "myslabsConnect.ts"), "utf8");
    expect(src.match(/webhookToken/g)?.length).toBeGreaterThan(0);
    // No other public function in the module returns the token.
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns.sort()).toEqual([
      "connectionState",
      "disconnect",
      "saveKey",
      "setMinimum",
      "setMinimumOffer",
      "setOffers",
      "setShipping",
    ]);
    const urlUses = [...src.matchAll(/myslabsWebhookUrl\(/g)].length;
    expect(urlUses).toBe(1);
  });
});

describe("NEO-475: the BSC call telemetry store is internal, never public", () => {
  /**
   * `record` is scheduled by the BSC adapters off the hot path and writes a
   * `bscCallSummaries` row that is kept forever; `exportRange` reads every row
   * and is reached only by `npx convex run` from the bsc-health scripts. A
   * public twin of `record` would be an unauthenticated write into a table
   * nothing prunes; a public twin of `exportRange` would be an unauthenticated
   * read of every BSC call's failure samples. Same reading-the-source approach
   * as the NEO-289 and NEO-322 blocks, for the same reason (convex-test does
   * not enforce the public/internal boundary).
   */
  test.each([
    ["bscCallStats.ts", "record", "internalMutation"],
    ["bscCallStats.ts", "exportRange", "internalQuery"],
  ])("%s :: %s is declared %s", (file, fn, keyword) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${keyword}({`);
    expect(src).not.toContain(`export const ${fn} = action(`);
    expect(src).not.toContain(`export const ${fn} = query(`);
    expect(src).not.toContain(`export const ${fn} = mutation(`);
  });

  test("the module imports no public function builder", () => {
    // A third export added later inherits the module's imports; with only the
    // internal builders imported, a public one cannot be declared by copying
    // a neighbour.
    const src = readFileSync(join(__dirname, "bscCallStats.ts"), "utf8");
    const serverImport = src.match(/import \{([^}]*)\} from "\.\/_generated\/server";/);
    expect(serverImport).not.toBeNull();
    const names = serverImport![1].split(",").map((s) => s.trim()).filter(Boolean);
    expect(names.sort()).toEqual(["internalMutation", "internalQuery"]);
  });
});

/**
 * NEO-464 — `testing.backdateMyDashboardVisit`: public so the E2E test page can
 * call it, and closed everywhere else. Pinned: refused off a testing deployment
 * (`TESTING_RESET_SECRET` unset, i.e. production) even for a signed-in caller,
 * and refused to an anonymous caller where it is enabled. Its caller scoping is
 * testing.test.ts's.
 */
describe("NEO-464 testing.backdateMyDashboardVisit — testing deployments only, signed in", () => {
  test("refused in production and to an anonymous caller", async () => {
    const saved = process.env.TESTING_RESET_SECRET;
    try {
      delete process.env.TESTING_RESET_SECRET;
      const prod = convexTest(schema, modules);
      await expect(
        prod.withIdentity(SIGNED_IN).mutation(api.testing.backdateMyDashboardVisit, {}),
      ).rejects.toThrow(/not enabled/);
      process.env.TESTING_RESET_SECRET = "x";
      const dev = convexTest(schema, modules);
      await expect(dev.mutation(api.testing.backdateMyDashboardVisit, {})).rejects.toThrow(/Not authenticated/);
    } finally {
      if (saved === undefined) delete process.env.TESTING_RESET_SECRET;
      else process.env.TESTING_RESET_SECRET = saved;
    }
  });
});

/**
 * NEO-464 — the dashboard's test seeds (`testing.seedMyTestSale`,
 * `seedMyTestSync`, `clearMyTestDashboardSeeds`): public so the E2E test page
 * can call them, and closed everywhere else. Pinned like
 * `backdateMyDashboardVisit`: refused in production even for a signed-in
 * caller, and refused to an anonymous caller where they are enabled. Their
 * caller scoping is testing.test.ts's.
 */
describe("NEO-464 testing dashboard seeds — testing deployments only, signed in", () => {
  const CALLS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["testing.seedMyTestSale", (t) => t.mutation(api.testing.seedMyTestSale, {})],
    ["testing.seedMyTestSync", (t) => t.mutation(api.testing.seedMyTestSync, { pending: true, error: true })],
    ["testing.clearMyTestDashboardSeeds", (t) => t.mutation(api.testing.clearMyTestDashboardSeeds, {})],
    ["testing.seedMyTestSyncFinish", (t) => t.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean" })],
    // NEO-815: fills the caller's own box with lines for the whole-box specs.
    ["testing.seedMyTestBoxLines", (t) => t.mutation(api.testing.seedMyTestBoxLines, { containerId: "nope", cardIds: [] })],
    // NEO-815: and empties it again, the whole-box specs' clean-up.
    ["testing.clearMyTestBoxLines", (t) => t.mutation(api.testing.clearMyTestBoxLines, { containerId: "nope" })],
    // NEO-787: the usage counts' fixed row (an admin's, refused to an anonymous caller too).
    ["testing.seedMyTestUsageSnapshot", (t) => t.mutation(api.testing.seedMyTestUsageSnapshot, { present: true })],
  ];
  test.each(CALLS)("%s is refused in production and to an anonymous caller", async (_name, call) => {
    const saved = process.env.TESTING_RESET_SECRET;
    try {
      delete process.env.TESTING_RESET_SECRET;
      const prod = convexTest(schema, modules);
      await expect(call(prod.withIdentity(SIGNED_IN) as unknown as ReturnType<typeof convexTest>)).rejects.toThrow(/not enabled/);
      process.env.TESTING_RESET_SECRET = "x";
      const dev = convexTest(schema, modules);
      await expect(call(dev)).rejects.toThrow(/Not authenticated/);
    } finally {
      if (saved === undefined) delete process.env.TESTING_RESET_SECRET;
      else process.env.TESTING_RESET_SECRET = saved;
    }
  });
});

describe("PR 451 (NEO-487, NEO-478): the BSC wait, cooldown and team lane", () => {
  /**
   * Everything that writes is internal: the wait rows are opened and patched
   * by the BSC adapters (the owner is the identity the action runs as, never
   * an argument), the cooldown is written only on a BSC 429, and the team
   * lane is fed by the commit and backfill. A public twin of any of them is
   * an unauthenticated write (a forged cooldown would stop every BSC team
   * lookup on the deployment). Reading-the-source, as the NEO-475 block.
   */
  test.each([
    ["marketplaceWaits.ts", "open", "internalMutation"],
    ["marketplaceWaits.ts", "edge", "internalMutation"],
    ["marketplaceWaits.ts", "expire", "internalMutation"],
    // NEO-552 — the call gate replaced the cooldown: a public twin would let
    // anyone open (or close) the breaker on every BSC call of the deployment.
    ["bscCallGate.ts", "acquire", "internalMutation"],
    ["bscCallGate.ts", "recordOutcome", "internalMutation"],
    ["bscCallGate.ts", "state", "internalQuery"],
    ["bscCallGate.ts", "releaseProbe", "internalMutation"],
    ["bscCallGate.ts", "clearForTesting", "internalMutation"],
    // NEO-552 — the fake BSC's controls and its ID token.
    ["fakeBsc.ts", "idToken", "internalAction"],
    ["fakeBsc.ts", "resetNamespace", "internalAction"],
    ["fakeBsc.ts", "resetPrefix", "internalAction"],
    ["fakeBsc.ts", "setFaults", "internalAction"],
    ["fakeBsc.ts", "addOrder", "internalAction"],
    ["fakeBsc.ts", "misses", "internalAction"],
    ["fakeBsc.ts", "reportMisses", "internalAction"],
    ["fakeBsc.ts", "writeCaptureStatus", "internalAction"],
    // NEO-1118 — makes the fake eBay's signed order notice.
    ["fakeBsc.ts", "ebayOrderNotice", "internalAction"],
    ["bscTeamPool.ts", "enqueueBscTeamChecks", "internalMutation"],
    ["bscTeamPool.ts", "cancelAllBscTeamChecks", "internalMutation"],
    ["checklistCandidates.ts", "resolveChecklistTeamTexts", "internalQuery"],
    ["checklistCandidates.ts", "resolveChecklistPlaceTeams", "internalQuery"],
    ["checklistCandidates.ts", "resolveChecklistPlaceTeamIds", "internalQuery"],
    // NEO-591 — the career check's helpers: the commit action calls them, a
    // public twin would mint players or read the tables with no admin gate.
    ["players.ts", "createCareerNewPlayers", "internalMutation"],
    ["selectorOptions.ts", "validateCareerNewPlayers", "internalQuery"],
    ["selectorOptions.ts", "commitCardChecklistPrelude", "internalMutation"],
    // NEO-645 — lands the card counts the commit's parallel chunks deferred; a
    // public twin would let anyone inflate a row's counts.
    ["selectorOptions.ts", "commitCardChecklistLandCounts", "internalMutation"],
    ["selectorOptions.ts", "resolveGateTeamNames", "internalQuery"],
    ["checklistCandidates.ts", "resolveTeamIdentities", "internalQuery"],
    ["adapters/buysportscards.ts", "runBscTeamCheckItem", "internalAction"],
    ["adapters/buysportscards.ts", "processBscTeamEnrichmentQueue", "internalAction"],
    ["adapters/buysportscards.ts", "probeBscChecklistBatch", "internalAction"],
    ["adapters/buysportscards.ts", "fetchBscCardTeamNames", "internalAction"],
  ])("%s :: %s is declared %s", (file, fn, keyword) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${keyword}({`);
    expect(src).not.toContain(`export const ${fn} = action(`);
    expect(src).not.toContain(`export const ${fn} = query(`);
    expect(src).not.toContain(`export const ${fn} = mutation(`);
  });

  test("the team lane's completion handler is the pool's own onComplete", () => {
    const src = readFileSync(join(__dirname, "bscTeamPool.ts"), "utf8");
    expect(src).toContain("export const onBscTeamCheckComplete = bscTeamPool.defineOnComplete({");
    const serverImport = src.match(/import \{([^}]*)\} from "\.\/_generated\/server";/);
    expect(serverImport).not.toBeNull();
    const names = serverImport![1].split(",").map((s) => s.trim()).filter(Boolean);
    expect(names).not.toContain("query");
    expect(names).not.toContain("mutation");
    expect(names).not.toContain("action");
  });

  test("marketplaceWaits.forRun is the one public function and reads only the caller's own rows", () => {
    const src = readFileSync(join(__dirname, "marketplaceWaits.ts"), "utf8");
    const start = src.indexOf("export const forRun = query({");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n});\n", start));
    expect(body).toContain("await getCurrentUserIdentity(ctx)");
    expect(body).toContain('q.eq("ownerId", identity.userId)');
    // The owner is never an argument.
    expect(body).toContain("args: { runKey: v.string() }");
    const publics = src.match(/export const \w+ = (query|mutation|action)\(/g) ?? [];
    expect(publics).toEqual(["export const forRun = query("]);
  });

  test("the wait row's owner comes from the identity, never an argument", () => {
    const src = readFileSync(join(__dirname, "marketplaceWaits.ts"), "utf8");
    const start = src.indexOf("export const open = internalMutation({");
    const body = src.slice(start, src.indexOf("\n});\n", start));
    expect(body).toContain("ownerId: identity.userId");
    expect(body).not.toMatch(/ownerId:\s*v\./);
  });

  test("forRun answers nothing to a caller with no identity", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceWaits", {
        ownerId: "someone-else",
        runKey: "run_1",
        platform: "bsc",
        waitingSince: 1_000,
        accumulatedMs: 500,
        updatedAt: 1_000,
      });
    });
    expect(await t.query(api.marketplaceWaits.forRun, { runKey: "run_1" })).toEqual({ accumulatedMs: 0 });
    expect(
      await t.withIdentity(SIGNED_IN).query(api.marketplaceWaits.forRun, { runKey: "run_1" }),
    ).toEqual({ accumulatedMs: 0 });
  });
});

describe("NEO-490: the operator's checklist links are admin-gated", () => {
  /**
   * `applyPublishedChecklistPairs` is a public action (the Match Cards dialog
   * calls it) that reads team names from the set tree: `requireAdmin` before
   * anything else, like `fetchCardChecklist`. It writes nothing.
   */
  test("applyPublishedChecklistPairs is a public action that calls requireAdmin first", () => {
    const src = readFileSync(join(__dirname, "publishedChecklistPairs.ts"), "utf8");
    expect(src).toContain("export const applyPublishedChecklistPairs = action({");
    const start = src.indexOf("handler: async (ctx, args) => {");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("args.pairs.length"));
  });

  test("applyPublishedChecklistPairs writes nothing: no mutation or db write in the module", () => {
    const src = readFileSync(join(__dirname, "publishedChecklistPairs.ts"), "utf8");
    expect(src).not.toContain("ctx.runMutation");
    expect(src).not.toContain("ctx.db");
  });

  test("an anonymous call is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.action(api.publishedChecklistPairs.applyPublishedChecklistPairs, {
        selectorOptionId: id,
        pairs: [],
      }),
    ).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.withIdentity({ subject: "member", role: "member" }).action(
        api.publishedChecklistPairs.applyPublishedChecklistPairs,
        { selectorOptionId: id, pairs: [] },
      ),
    ).rejects.toThrow(/admin access required/i);
  });
});


describe("NEO-496: the set's publisher checklist surface is admin-gated", () => {
  /**
   * Four writes (start, addSections, finish, remove) and three subscribed or
   * on-demand reads (getForSet, listSections, leafChecklistSummary). Every
   * one calls `requireAdmin`; the reads answer a signed-out caller with
   * nothing (a sign-out mid-session must not crash the screen) and refuse a
   * signed-in member. The clean-up and the fetch's reads are internal.
   */
  async function seedSet(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Set",
        platformData: {},
        children: [],
        lastUpdated: 0,
      });
      const checklistId = await ctx.db.insert("publishedChecklists", {
        setId,
        status: "ready",
        fileName: "c.csv",
        format: "csv",
        createdByUserId: "admin",
        startedAt: 0,
        lastActivityAt: 0,
        finishedAt: 0,
        sectionCount: 0,
        rowCount: 0,
        byteSize: 0,
      });
      return { setId, checklistId };
    });
  }

  test("every write refuses an anonymous caller and a member, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { setId, checklistId } = await seedSet(t);
    const calls = (who: typeof t) => [
      () => who.mutation(api.publishedChecklists.start, { setId, fileName: "x.csv", format: "csv" }),
      () =>
        who.mutation(api.publishedChecklists.addSections, {
          checklistId,
          firstOrdinal: 0,
          sections: [{ name: "A", rows: [{ number: "1", players: ["P"], teams: [] }] }],
        }),
      () => who.mutation(api.publishedChecklists.finish, { checklistId, sectionCount: 0, rowCount: 0 }),
      () => who.mutation(api.publishedChecklists.remove, { setId }),
    ];
    for (const call of calls(t)) await expect(call()).rejects.toThrow(/not authenticated/i);
    const member = t.withIdentity({ subject: "member", role: "member" }) as unknown as typeof t;
    for (const call of calls(member)) await expect(call()).rejects.toThrow(/admin access required/i);
    const rows = await t.run(async (ctx) => ({
      headers: (await ctx.db.query("publishedChecklists").collect()).map((h) => h.status),
      sections: (await ctx.db.query("publishedChecklistSections").collect()).length,
    }));
    expect(rows).toEqual({ headers: ["ready"], sections: 0 });
  });

  test("the reads answer a signed-out caller with nothing and refuse a member", async () => {
    const t = convexTest(schema, modules);
    const { setId, checklistId } = await seedSet(t);
    expect(await t.query(api.publishedChecklists.getForSet, { setId })).toBeNull();
    expect(
      await t.query(api.publishedChecklists.listSections, {
        checklistId,
        paginationOpts: { numItems: 10, cursor: null },
      }),
    ).toEqual({ page: [], isDone: true, continueCursor: "" });
    expect(
      await t.query(api.publishedChecklists.leafChecklistSummary, { selectorOptionId: setId }),
    ).toBeNull();
    const member = t.withIdentity({ subject: "member", role: "member" });
    await expect(member.query(api.publishedChecklists.getForSet, { setId })).rejects.toThrow(
      /admin access required/i,
    );
    await expect(
      member.query(api.publishedChecklists.listSections, {
        checklistId,
        paginationOpts: { numItems: 10, cursor: null },
      }),
    ).rejects.toThrow(/admin access required/i);
    await expect(
      member.query(api.publishedChecklists.leafChecklistSummary, { selectorOptionId: setId }),
    ).rejects.toThrow(/admin access required/i);
  });

  test("clean-up and the fetch's reads are internal, never public", () => {
    const src = readFileSync(join(__dirname, "publishedChecklists.ts"), "utf8");
    for (const name of ["expireUpload", "purge", "forgetUploader"]) {
      expect(src).toContain(`export const ${name} = internalMutation({`);
    }
    for (const name of ["sectionsForSet", "linksForSet", "rowsForLeaf"]) {
      expect(src).toContain(`export const ${name} = internalQuery({`);
    }
    // Every public function's handler calls requireAdmin (directly, or
    // through adminOrSignedOut for the reads) before it touches the database.
    for (const name of ["start", "addSections", "finish", "remove"]) {
      const begin = src.indexOf(`export const ${name} = mutation({`);
      expect(begin, name).toBeGreaterThan(-1);
      const body = src.slice(src.indexOf("handler: async", begin));
      expect(body.indexOf("await requireAdmin(ctx)"), name).toBeGreaterThan(-1);
      expect(body.indexOf("await requireAdmin(ctx)"), name).toBeLessThan(body.indexOf("ctx.db"));
    }
    for (const name of ["getForSet", "listSections", "leafChecklistSummary"]) {
      const begin = src.indexOf(`export const ${name} = query({`);
      expect(begin, name).toBeGreaterThan(-1);
      const body = src.slice(src.indexOf("handler: async", begin));
      expect(body.indexOf("await adminOrSignedOut(ctx)"), name).toBeGreaterThan(-1);
      expect(body.indexOf("await adminOrSignedOut(ctx)"), name).toBeLessThan(body.indexOf("ctx.db"));
    }
  });
});

describe("NEO-941: the server's checklist import is admin-gated", () => {
  /**
   * `publishedChecklistImport.preview` and `.import` are public actions the
   * MCP calls: they fetch a link and write a set's checklist, so
   * `requireAdmin` runs before anything else (before the read limiter, the
   * set read and the fetch). Neither writes a row for a refused caller.
   */
  async function seedSet(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Set",
        platformData: {},
        children: [],
        lastUpdated: 0,
      }),
    );
  }

  test("an anonymous caller and a member are refused by both, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const setId = await seedSet(t);
    const text = "BASE\n1\tA B\tC D";
    const calls = (who: typeof t) => [
      () => who.action(api.publishedChecklistImport.preview, { setId, text }),
      () => who.action(api.publishedChecklistImport.import, { setId, text }),
      () => who.action(api.publishedChecklistImport.import, { setId, url: "https://x.test/a.csv" }),
      // NEO-941: a checklist sent in pieces goes through the same gate, whichever piece it is.
      () => who.action(api.publishedChecklistImport.preview, { setId, text, piece: "next" }),
      () => who.action(api.publishedChecklistImport.import, { setId, text, piece: "next" }),
    ];
    for (const call of calls(t)) await expect(call()).rejects.toThrow(/not authenticated/i);
    for (const call of calls(t.withIdentity({ subject: "member", role: "member" }))) {
      await expect(call()).rejects.toThrow(/admin access required/i);
    }
    expect(await t.run(async (ctx) => (await ctx.db.query("publishedChecklists").collect()).length)).toBe(0);
  });

  test("both are public actions whose handler calls requireAdmin first", () => {
    const src = readFileSync(join(__dirname, "publishedChecklistImport.ts"), "utf8");
    expect(src).toContain("export const preview = action({");
    expect(src).toContain("const importAction = action({");
    expect(src).toContain("export { importAction as import };");
    for (const head of ["export const preview = action({", "const importAction = action({"]) {
      const body = src.slice(src.indexOf("handler: async", src.indexOf(head)));
      expect(body.indexOf("await requireAdmin(ctx)"), head).toBeGreaterThan(-1);
      expect(body.indexOf("await requireAdmin(ctx)"), head).toBeLessThan(body.indexOf("takeChecklistRead"));
      expect(body.indexOf("await requireAdmin(ctx)"), head).toBeLessThan(body.indexOf("ctx.run"));
    }
  });
});

/**
 * NEO-500 — the Pick List (`pickList.ts`). Every function is the signed-in
 * caller's own; the owner is never an argument. `open`, `soldPhotos` and
 * `setPulled` read or write only the caller's sales and photos (pinned in
 * `pickList.test.ts`); `cards` and `sports` (NEO-509) are catalog data,
 * signed in like `collectionCatalog.cards`.
 */
describe("NEO-500: the Pick List is the signed-in seller's own", () => {
  const CALLS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["pickList.open", (t) => t.query(api.pickList.open, {})],
    ["pickList.cards", (t) => t.query(api.pickList.cards, { cardIds: [] })],
    ["pickList.sports", (t) => t.query(api.pickList.sports, { sportIds: [] })],
    ["pickList.titleSports", (t) => t.query(api.pickList.titleSports, { titles: [] })],
    ["pickList.soldPhotos", (t) => t.query(api.pickList.soldPhotos, { copyIds: [] })],
    ["pickList.setPulled", (t) => t.mutation(api.pickList.setPulled, { ids: [], pulled: true })],
  ];

  test.each(CALLS)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(CALLS)("%s answers a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).resolves.not.toThrow();
  });
});

/**
 * NEO-500 — `testing.seedMyTestPickOrder`, the Pick List spec's seed hop. A
 * public mutation by necessity (the page calls it as the signed-in suite
 * account), so it carries the testing seeds' two locks: it refuses an
 * anonymous caller, and it throws (writing nothing) on a deployment without
 * `TESTING_RESET_SECRET`, which is every production deployment. Its
 * behaviour is pinned in `testing.pickOrder.test.ts`.
 */
describe("NEO-500: the pick-order seed is locked like the other testing seeds", () => {
  const args = { orderNo: "P1", boxName: "Box", cards: [{ cardNumber: "1", quantity: 1 }] };
  const written = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("marketplaceSales").collect()).length);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestPickOrder, args)).rejects.toThrow(/Not authenticated/);
    expect(await written(t)).toBe(0);
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await expect(t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestPickOrder, args)).rejects.toThrow(
      /not enabled on this deployment/,
    );
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestPickOrder, { orderNo: "P1", ship: true }),
    ).rejects.toThrow(/not enabled on this deployment/);
    expect(await written(t)).toBe(0);
  });
});

/**
 * NEO-528 — "Also pictured" players on a card. Editing them is operator
 * tooling (`requireAdmin`): one card's list, the "Player on every card" adds
 * over a checklist and its parallels (as the card's player or as a cameo),
 * that run's target list, and (round 3) the stored per-row defaults with the
 * panel's read of them. A collector
 * only ever READS them, through the signed-in smart binder read `ruleFits`
 * (which answers only for the caller's own binder).
 */
describe("NEO-528: the also-pictured surface is admin-gated; ruleFits is signed-in", () => {
  async function seedIds(t: ReturnType<typeof convexTest>) {
    const sportId = await seedSport(t);
    return t.run(async (ctx) => {
      const variantId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: sportId,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const playerId = await ctx.db.insert("players", {
        name: "Dan Marino",
        nameNormalized: "dan marino",
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "1",
        cardName: "Card",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 1_700_000_000_000,
      });
      return { variantId, playerId, cardId };
    });
  }
  /** What a refused call must not have written on the card. */
  const cardWrites = (t: ReturnType<typeof convexTest>, ids: Awaited<ReturnType<typeof seedIds>>) =>
    t.run(async (ctx) => {
      const card = await ctx.db.get(ids.cardId);
      const row = await ctx.db.get(ids.variantId);
      return {
        secondaryPlayerIds: card?.secondaryPlayerIds ?? null,
        playerIds: card?.playerIds ?? null,
        // NEO-528 round 3: the stored "Player on every card" values.
        defaults: [row?.defaultPlayerIds ?? null, row?.defaultCameoIds ?? null],
      };
    });
  const ADMIN_GATED: Array<
    [string, (t: ReturnType<typeof convexTest>, ids: Awaited<ReturnType<typeof seedIds>>) => Promise<unknown>]
  > = [
    [
      "cardSecondaryPlayers.setSecondaryPlayers",
      (t, ids) => t.mutation(api.cardSecondaryPlayers.setSecondaryPlayers, { cardId: ids.cardId, playerIds: [ids.playerId] }),
    ],
    [
      "cardPlayersBulk.addPlayerToVariant",
      (t, ids) =>
        t.mutation(api.cardPlayersBulk.addPlayerToVariant, {
          variantId: ids.variantId,
          playerId: ids.playerId,
          cursor: null,
        }),
    ],
    [
      "cardPlayersBulk.addCameoToVariant",
      (t, ids) =>
        t.mutation(api.cardPlayersBulk.addCameoToVariant, {
          variantId: ids.variantId,
          playerId: ids.playerId,
          cursor: null,
        }),
    ],
    [
      "cardPlayersBulk.everyCardTargets",
      (t, ids) => t.query(api.cardPlayersBulk.everyCardTargets, { variantId: ids.variantId, kind: "player" }),
    ],
    [
      "cardPlayersBulk.setCardPlayerDefault",
      (t, ids) =>
        t.mutation(api.cardPlayersBulk.setCardPlayerDefault, {
          selectorOptionId: ids.variantId,
          kind: "player",
          playerId: ids.playerId,
        }),
    ],
    [
      "cardPlayersBulk.clearCardPlayerDefault",
      (t, ids) =>
        t.mutation(api.cardPlayersBulk.clearCardPlayerDefault, {
          selectorOptionId: ids.variantId,
          kind: "cameo",
          playerId: ids.playerId,
        }),
    ],
    [
      "cardPlayersBulk.cardPlayerDefaults",
      (t, ids) => t.query(api.cardPlayersBulk.cardPlayerDefaults, { selectorOptionId: ids.variantId }),
    ],
  ];

  test.each(ADMIN_GATED)("%s rejects an anonymous caller and writes nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedIds(t);
    await expect(call(t, ids)).rejects.toThrow(/not authenticated/i);
    expect(await cardWrites(t, ids)).toEqual({ secondaryPlayerIds: null, playerIds: null, defaults: [null, null] });
  });

  test.each(ADMIN_GATED)("%s rejects a signed-in non-admin and writes nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedIds(t);
    await expect(call(t.withIdentity({ subject: "member", role: "member" }) as never, ids)).rejects.toThrow(
      /admin access required/i,
    );
    expect(await cardWrites(t, ids)).toEqual({ secondaryPlayerIds: null, playerIds: null, defaults: [null, null] });
  });

  test.each(ADMIN_GATED)("%s answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedIds(t);
    await expect(call(t.withIdentity(ADMIN) as never, ids)).resolves.toBeDefined();
  });

  test("binderRules.ruleFits rejects an anonymous caller and answers a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.binderRules.ruleFits, { containerId: "not-an-id", cardIds: [] })).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      t.withIdentity(SIGNED_IN).query(api.binderRules.ruleFits, { containerId: "not-an-id", cardIds: [] }),
    ).resolves.toEqual([]);
  });

  // NEO-925 — Add cards' "Fits" suggestions: signed-in only, and only ever
  // the caller's own binders (`binderRules.test.ts` pins another collector's).
  test("binderRules.smartBindersFor rejects an anonymous caller and answers a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.binderRules.smartBindersFor, { cardIds: [] })).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(SIGNED_IN).query(api.binderRules.smartBindersFor, { cardIds: [] })).resolves.toEqual([]);
  });
});

/**
 * NEO-556 — "Mark the teamless cards No Team" is operator tooling
 * (`requireAdmin`): the run's target list and counts, and the page that
 * stamps. A refused page must not have stamped a card.
 */
describe("NEO-556: the No Team run is admin-gated", () => {
  async function seedIds(t: ReturnType<typeof convexTest>) {
    const sportId = await seedSport(t);
    return t.run(async (ctx) => {
      const variantId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: sportId,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
        noTeamDefault: { setAt: 1_700_000_000_000, setByUserId: "admin" },
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "1",
        cardName: "Card",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 1_700_000_000_000,
      });
      return { variantId, cardId };
    });
  }
  const stamped = (t: ReturnType<typeof convexTest>, ids: Awaited<ReturnType<typeof seedIds>>) =>
    t.run(async (ctx) => (await ctx.db.get(ids.cardId))?.teamNoneConfirmedAt ?? null);
  const ADMIN_GATED: Array<
    [string, (t: ReturnType<typeof convexTest>, ids: Awaited<ReturnType<typeof seedIds>>) => Promise<unknown>]
  > = [
    [
      "cardNoTeamBulk.noTeamTargets",
      (t, ids) => t.query(api.cardNoTeamBulk.noTeamTargets, { selectorOptionId: ids.variantId }),
    ],
    [
      "cardNoTeamBulk.applyNoTeamPage",
      (t, ids) => t.mutation(api.cardNoTeamBulk.applyNoTeamPage, { selectorOptionId: ids.variantId, cursor: null }),
    ],
  ];

  test.each(ADMIN_GATED)("%s rejects an anonymous caller and stamps nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedIds(t);
    await expect(call(t, ids)).rejects.toThrow(/not authenticated/i);
    expect(await stamped(t, ids)).toBeNull();
  });

  test.each(ADMIN_GATED)("%s rejects a signed-in non-admin and stamps nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedIds(t);
    await expect(call(t.withIdentity({ subject: "member", role: "member" }) as never, ids)).rejects.toThrow(
      /admin access required/i,
    );
    expect(await stamped(t, ids)).toBeNull();
  });

  test.each(ADMIN_GATED)("%s answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedIds(t);
    await expect(call(t.withIdentity(ADMIN) as never, ids)).resolves.toBeDefined();
  });
});

/**
 * NEO-426 — the "No teams in this sport" switch and its list are operator
 * tooling (`requireAdmin`). A refused call must not have flagged the sport.
 * `playersWithTeamlessHomeSport` is internal (no client path).
 */
describe("NEO-426: the teamless-sport switch is admin-gated", () => {
  const flagged = (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
    t.run(async (ctx) => (await ctx.db.get(sportId))?.teamlessSport ?? null);
  const ADMIN_GATED: Array<
    [string, (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) => Promise<unknown>]
  > = [
    [
      "sportTeamless.setTeamlessSport",
      (t, sportId) => t.mutation(api.sportTeamless.setTeamlessSport, { sportId, teamless: true }),
    ],
    ["sportTeamless.listTeamlessSportIds", (t) => t.query(api.sportTeamless.listTeamlessSportIds, {})],
  ];

  test.each(ADMIN_GATED)("%s rejects an anonymous caller and flags nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t, sportId)).rejects.toThrow(/not authenticated/i);
    expect(await flagged(t, sportId)).toBeNull();
  });

  test.each(ADMIN_GATED)("%s rejects a signed-in non-admin and flags nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t.withIdentity({ subject: "member", role: "member" }) as never, sportId)).rejects.toThrow(
      /admin access required/i,
    );
    expect(await flagged(t, sportId)).toBeNull();
  });

  test.each(ADMIN_GATED)("%s answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(call(t.withIdentity(ADMIN) as never, sportId)).resolves.toBeDefined();
  });

  test("playersWithTeamlessHomeSport is declared internalQuery, not query", () => {
    const src = readFileSync(join(__dirname, "sportTeamless.ts"), "utf8");
    expect(src).toContain("export const playersWithTeamlessHomeSport = internalQuery({");
    expect(src).not.toContain("export const playersWithTeamlessHomeSport = query(");
  });
});

/**
 * NEO-520 — `testing.seedMyTestEbayOrder`, the unmatched-eBay-sale spec's seed
 * hop, by the same two locks as `seedMyTestPickOrder`: an anonymous caller is
 * refused, and a deployment without `TESTING_RESET_SECRET` (every production
 * deployment) throws having written nothing. Its behaviour is pinned in
 * `testing.ebayOrder.test.ts`.
 */
describe("NEO-520: the eBay order seed is locked like the other testing seeds", () => {
  const args = { orderNo: "E1", lines: [{ title: "A lot", quantity: 1 }] };
  const written = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("marketplaceSales").collect()).length);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestEbayOrder, args)).rejects.toThrow(/Not authenticated/);
    expect(await written(t)).toBe(0);
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await expect(t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestEbayOrder, args)).rejects.toThrow(
      /not enabled on this deployment/,
    );
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestEbayOrder, { orderNo: "E1", ship: true }),
    ).rejects.toThrow(/not enabled on this deployment/);
    expect(await written(t)).toBe(0);
  });
});

/**
 * NEO-536 — a collector's report of a held-back set, and the dashboard's
 * "with the crew" reads. The collector half reads and writes only the
 * caller's own reports (`syncReports.test.ts` covers the ownership
 * refusals); the queue, the review and the close read or settle every
 * collector's, so they are admin. `crewDesk.waiting` is every collector's
 * open asks, so it is admin too.
 */
describe("NEO-536: sync reports are the caller's own, and closing them is admin-gated", () => {
  const NOT_AN_ID = "not-an-id";
  /**
   * A write that passes its identity gate on a malformed id refuses as "not
   * found" (a ConvexError); that is the signed-in answer, not a gate failure.
   * Anything else (Not authenticated, Admin access required) rethrows.
   */
  const refusedAsNotFound = (e: unknown) => {
    if (e instanceof Error && /Not authenticated|Admin access required/.test(e.message)) throw e;
    return null;
  };
  const SIGNED_IN_GATED: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["syncReports.myStatus", (t) => t.query(api.syncReports.myStatus, { id: NOT_AN_ID })],
    ["crewDesk.mine", (t) => t.query(api.crewDesk.mine, {})],
    // NEO-720: the request engine's collector half, owner-scoped (requests.test.ts).
    ["requests.mine", (t) => t.query(api.requests.mine, { show: "open" })],
    ["requests.thread", (t) => t.query(api.requests.thread, { id: NOT_AN_ID })],
    ["requests.counts", (t) => t.query(api.requests.counts, {})],
    ["requests.reply", (t) => t.mutation(api.requests.reply, { id: NOT_AN_ID, body: "x" }).catch(refusedAsNotFound)],
    ["requests.close", (t) => t.mutation(api.requests.close, { id: NOT_AN_ID }).catch(refusedAsNotFound)],
    ["requests.markRead", (t) => t.mutation(api.requests.markRead, { id: NOT_AN_ID })],
  ];

  test.each(SIGNED_IN_GATED)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
  });

  test.each(SIGNED_IN_GATED)("%s answers a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t.withIdentity(SIGNED_IN))).resolves.not.toThrow();
  });

  const ADMIN_READS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["syncReports.queue", (t) => t.query(api.syncReports.queue, {})],
    ["syncReports.review", (t) => t.query(api.syncReports.review, { id: NOT_AN_ID })],
    ["crewDesk.waiting", (t) => t.query(api.crewDesk.waiting, {})],
    // NEO-720: the request engine's crew half.
    ["requests.queue", (t) => t.query(api.requests.queue, { view: "open" })],
    ["requests.crewThread", (t) => t.query(api.requests.crewThread, { id: NOT_AN_ID })],
    ["requests.crewCounts", (t) => t.query(api.requests.crewCounts, {})],
    // NEO-916: the admin nav's open-request count.
    ["requests.crewOpenCounts", (t) => t.query(api.requests.crewOpenCounts, {})],
    // NEO-976: the admin nav's photos-to-review count.
    ["catalogPhotos.reviewCount", (t) => t.query(api.catalogPhotos.reviewCount, {})],
    ["requests.crewMarkRead", (t) => t.mutation(api.requests.crewMarkRead, { id: NOT_AN_ID })],
    ["requests.crewReply", (t) => t.mutation(api.requests.crewReply, { id: NOT_AN_ID, body: "x" }).catch(refusedAsNotFound)],
    [
      "requests.crewClose",
      (t) => t.mutation(api.requests.crewClose, { id: NOT_AN_ID, resolution: "fixed" }).catch(refusedAsNotFound),
    ],
  ];

  test.each(ADMIN_READS)("%s rejects anonymous and signed-in non-admin callers, and answers an admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
    await expect(call(t.withIdentity(ADMIN))).resolves.not.toThrow();
  });

  /** An open report of "user"'s on a real variant, with the sync record it came from. */
  async function seed(t: ReturnType<typeof convexTest>) {
    return await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", { level: "sport", value: "Football", platformData: {}, lastUpdated: 0 });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Contenders",
        parentId: sportId,
        platformData: {},
        lastUpdated: 0,
      });
      const variantId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: setId,
        platformData: {},
        lastUpdated: 0,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "41",
        cardName: "Reggie White",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 0,
      });
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: "user",
        variantId,
        platform: "bsc",
        status: "idle",
        problems: [{ cardId, reason: "noLink" }],
        conditionsPushed: [],
        lastUpdated: 0,
      });
      const reportId = await ctx.db.insert("requests", {
        ownerId: "user",
        kind: "sync",
        state: "open",
        label: "1996 Playoff Contenders",
        openedAt: 1,
        activityAt: 1,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: 0,
        subject: { variantId, platform: "bsc" },
        detail: { cards: [{ cardId, reason: "noLink" }], heldBack: 1 },
      });
      return { variantId, reportId };
    });
  }

  test("report and withdraw reject an anonymous caller and write nothing", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await expect(t.mutation(api.syncReports.report, { variantId: ids.variantId, platform: "bsc" })).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(t.mutation(api.syncReports.withdraw, { id: ids.reportId })).rejects.toThrow(/Not authenticated/);
    const rows = await t.run((ctx) => ctx.db.query("requests").collect());
    expect(rows.map((r) => [r._id, r.state])).toEqual([[ids.reportId, "open"]]);
  });

  test("close rejects anonymous and signed-in non-admin callers (the reporter included) and leaves the report open", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const close = (c: ReturnType<typeof convexTest>) =>
      c.mutation(api.requests.crewClose, { id: ids.reportId, resolution: "notABug", body: "no" });
    await expect(close(t)).rejects.toThrow(/Not authenticated/);
    await expect(close(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
    const rows = await t.run((ctx) => ctx.db.query("requests").collect());
    expect(rows.map((r) => r.state)).toEqual(["open"]);
  });

  test("the collector-facing returns never carry who closed a report", () => {
    const src = readFileSync(join(__dirname, "syncReports.ts"), "utf8");
    const statusValidator = src.slice(src.indexOf("export const syncStatusViewValidator"), src.indexOf("export type SyncStatusView"));
    expect(statusValidator).toContain("lastRunFailed");
    expect(statusValidator).not.toContain("closedBy");
    expect(statusValidator).not.toContain("ownerId");
    const crewDesk = readFileSync(join(__dirname, "crewDesk.ts"), "utf8");
    expect(crewDesk).not.toContain("closedBy");
    expect(crewDesk).not.toContain("ownerId: v.");
  });
});

/**
 * NEO-535 — the Card titles dialog for a parallel's cards
 * (`parallelCopyTitles.ts`). Both public functions are operator tooling:
 * `requireAdmin` first, then the row must resolve as a buildable parallel.
 * The box continuation is internal. Behaviour is pinned in
 * `parallelCopyTitles.test.ts`.
 */
describe("NEO-535: the parallel Card titles functions are admin-gated", () => {
  test("failingTitles and saveTitleFixes call requireAdmin before reading the row; the rewrite is internal", () => {
    const src = readFileSync(join(__dirname, "parallelCopyTitles.ts"), "utf8");
    expect(src).toContain("export const failingTitles = query({");
    expect(src).toContain("export const saveTitleFixes = mutation({");
    expect(src).toContain("export const rewriteFailingTitlesPage = internalMutation({");
    for (const name of ["failingTitles", "saveTitleFixes"]) {
      const body = src.slice(src.indexOf(`export const ${name} =`));
      const guard = body.indexOf("await requireAdmin(ctx)");
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(body.indexOf("requireBuildableParallel(ctx"));
    }
  });

  test("an anonymous call is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.query(api.parallelCopyTitles.failingTitles, { parallelId: id }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t.mutation(api.parallelCopyTitles.saveTitleFixes, { parallelId: id, cards: [] }),
    ).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.withIdentity(SIGNED_IN).query(api.parallelCopyTitles.failingTitles, { parallelId: id }),
    ).rejects.toThrow(/admin access required/i);
    await expect(
      t
        .withIdentity(SIGNED_IN)
        .mutation(api.parallelCopyTitles.saveTitleFixes, { parallelId: id, cards: [] }),
    ).rejects.toThrow(/admin access required/i);
  });
});

/**
 * NEO-673 — `parallelTypeSource.setParallelTypeSource` writes the pick that a
 * set with no Base builds its parallels from. Operator tooling: `requireAdmin`
 * first, before either row is read. Behaviour is pinned in
 * `parallelChecklistBuild.chosenSource.test.ts`.
 */
describe("NEO-673: setParallelTypeSource is admin-gated", () => {
  test("requireAdmin runs before any row is read", () => {
    const src = readFileSync(join(__dirname, "parallelTypeSource.ts"), "utf8");
    expect(src).toContain("export const setParallelTypeSource = mutation({");
    const body = src.slice(src.indexOf("export const setParallelTypeSource ="));
    const guard = body.indexOf("await requireAdmin(ctx)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf("ctx.db.get("));
  });

  test("an anonymous call and a signed-in non-admin are refused, writing nothing", async () => {
    const t = convexTest(schema, modules);
    const { typeId, insertId } = await t.run(async (ctx) => {
      const setName = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Pulse Premier",
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      const typeId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Parallel",
        parentId: setName,
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      const insertId = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Silver",
        parentId: typeId,
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      return { typeId, insertId };
    });
    const args = { parallelTypeId: typeId, sourceId: insertId };
    await expect(t.mutation(api.parallelTypeSource.setParallelTypeSource, args)).rejects.toThrow(
      /not authenticated/i,
    );
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.parallelTypeSource.setParallelTypeSource, args),
    ).rejects.toThrow(/admin access required/i);
    const row = await t.run((ctx) => ctx.db.get(typeId));
    expect(row?.parallelSourceId).toBeUndefined();
  });
});

/**
 * NEO-552 — the fake BuySportsCards test controls (`testing.setMyBscFaults`,
 * `testing.addMyBscOrder`, and their teardowns `testing.clearMyBscFaults`,
 * `testing.clearBscCallGate`) and `testing.resetMyTestState`, now an action so
 * the caller's fake namespace is cleared before it returns. Public because the
 * E2E pages call them as the signed-in suite account, so they carry the
 * testing seeds' locks: refused to an anonymous caller, refused where
 * `TESTING_RESET_SECRET` is unset (every production deployment), and the fault
 * and order controls also refuse a deployment that talks to the real BSC. They
 * reach only the caller's own namespace, derived from the Clerk subject; that
 * scoping is pinned in `testing.fakeBsc.test.ts`.
 */
describe("NEO-552: the fake BSC test controls are locked like the other testing seeds", () => {
  const rules = [{ match: { method: "GET" as const, pathTemplate: "marketplace/user/profile" }, kind: "503" as const }];
  const order = { items: [{ cardId: "abc123", condition: "nm", quantity: 1 }] };
  const cases: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["testing.setMyBscFaults", (t) => t.action(api.testing.setMyBscFaults, { rules })],
    ["testing.addMyBscOrder", (t) => t.action(api.testing.addMyBscOrder, { order })],
    // NEO-1098: the fake's seller sheet prices for the caller's namespace.
    ["testing.setMyBscSheetPrices", (t) => t.action(api.testing.setMyBscSheetPrices, { prices: [] })],
    // NEO-555 (G1): the same locks hold for the "name the card by its number" shape, which reads the caller's listings.
    [
      "testing.addMyBscOrder (listedCardNumber)",
      (t) => t.action(api.testing.addMyBscOrder, { order: { items: [{ listedCardNumber: "1", quantity: 1 }] } }),
    ],
    ["testing.clearMyBscFaults", (t) => t.action(api.testing.clearMyBscFaults, {})],
    ["testing.clearBscCallGate", (t) => t.action(api.testing.clearBscCallGate, {})],
    // NEO-644 — the lane teardown: cancels the caller's own queued BSC team lookups.
    ["testing.cancelMyBscTeamChecks", (t) => t.mutation(api.testing.cancelMyBscTeamChecks, {})],
    ["testing.resetMyTestState", (t) => t.action(api.testing.resetMyTestState, {})],
    // NEO-810: ship one of the caller's fake orders with a tracking number.
    [
      "testing.shipMyBscOrder",
      (t) => t.action(api.testing.shipMyBscOrder, { orderNo: "100245", trackingNumber: "9400111899223197428490" }),
    ],
  ];

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each(cases)("%s refuses an anonymous caller", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    await expect(call(convexTest(schema, modules))).rejects.toThrow(/Not authenticated/);
  });

  test.each(cases)("%s throws where TESTING_RESET_SECRET is unset", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(call(convexTest(schema, modules).withIdentity(SIGNED_IN))).rejects.toThrow(/not enabled/);
  });

  test.each([...cases.slice(0, 6), cases[cases.length - 1]])(
    "%s refuses a deployment on the real BuySportsCards",
    async (_name, call) => {
      vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
      vi.stubEnv("NEONBINDER_BSC_API_BASE", "");
      await expect(call(convexTest(schema, modules).withIdentity(SIGNED_IN))).rejects.toThrow(/real BuySportsCards/);
    },
  );
});

/**
 * NEO-574 — the wizard's career check. `careerCoverage.coverageForPreview`
 * and `relinkCandidates` are operator reads (`requireAdmin` first); the gate's
 * `coverageForPairs` and the commit's `players.appendCareerStints` are
 * internal. Behaviour is pinned in `careerCoverage.test.ts` and
 * `commitCardChecklist.careerCheck.test.ts`.
 */
describe("NEO-574: the career check reads are admin-gated; the writer is internal", () => {
  test("both public reads call requireAdmin before any read; the others are internal", () => {
    const src = readFileSync(join(__dirname, "careerCoverage.ts"), "utf8");
    expect(src).toContain("export const coverageForPreview = query({");
    expect(src).toContain("export const relinkCandidates = query({");
    expect(src).toContain("export const careerGaps = query({");
    expect(src).toContain("export const coverageForPairs = internalQuery({");
    for (const name of ["coverageForPreview", "relinkCandidates", "careerGaps"]) {
      const body = src.slice(src.indexOf(`export const ${name} =`));
      const guard = body.indexOf("await requireAdmin(ctx)");
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(body.indexOf("findSportForSelectorOption(ctx"));
    }
    const players = readFileSync(join(__dirname, "players.ts"), "utf8");
    expect(players).toContain("export const appendCareerStints = internalMutation({");
  });

  test("an anonymous call is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.query(api.careerCoverage.coverageForPreview, { selectorOptionId: id, pairs: [] }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t.query(api.careerCoverage.relinkCandidates, { selectorOptionId: id, printedName: "Bob Allen" }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(t.query(api.careerCoverage.careerGaps, { pairs: [] })).rejects.toThrow(
      /not authenticated/i,
    );
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.withIdentity(SIGNED_IN).query(api.careerCoverage.coverageForPreview, { selectorOptionId: id, pairs: [] }),
    ).rejects.toThrow(/admin access required/i);
    await expect(
      t
        .withIdentity(SIGNED_IN)
        .query(api.careerCoverage.relinkCandidates, { selectorOptionId: id, printedName: "Bob Allen" }),
    ).rejects.toThrow(/admin access required/i);
    await expect(
      t.withIdentity(SIGNED_IN).query(api.careerCoverage.careerGaps, { pairs: [] }),
    ).rejects.toThrow(/admin access required/i);
  });
});

/**
 * NEO-555 — the fake eBay test controls (`testing.fakeEbayConsent`,
 * `testing.setMyEbaySeller`, `testing.addMyEbayOrder`), the read of a listed
 * item (`testing.readMyEbayItem`, NEO-773) and the poll-now
 * control (`testing.pollMySalesNow`). Public because the stand-in consent page
 * and the E2E hops call them as the signed-in suite account, so they carry the
 * testing seeds' locks: refused to an anonymous caller, refused where
 * `TESTING_RESET_SECRET` is unset (every production deployment), and refused on
 * a deployment whose eBay is not the fake. None takes a namespace or an owner;
 * both are derived from the verified Clerk subject (pinned in
 * `testing.fakeEbay.test.ts`).
 */
describe("NEO-555: the fake eBay test controls are locked like the other testing seeds", () => {
  const order = { lines: [{ quantity: 1 }] };
  const cases: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["testing.fakeEbayConsent", (t) => t.action(api.testing.fakeEbayConsent, {})],
    // NEO-1124: the consent page's own scope, and the put-back to before shipped notices.
    ["testing.fakeEbayConsent (scope)", (t) => t.action(api.testing.fakeEbayConsent, { scope: "sell.inventory" })],
    ["testing.putMyEbayOnOldConsent", (t) => t.action(api.testing.putMyEbayOnOldConsent, {})],
    ["testing.setMyEbaySeller", (t) => t.action(api.testing.setMyEbaySeller, { optedIn: true })],
    ["testing.addMyEbayOrder", (t) => t.action(api.testing.addMyEbayOrder, { order })],
    // NEO-555 (G1): the same locks hold for the "name the card by its number" shape, which reads the caller's listings.
    [
      "testing.addMyEbayOrder (listedCardNumber)",
      (t) => t.action(api.testing.addMyEbayOrder, { order: { lines: [{ listedCardNumber: "1", quantity: 1 }] } }),
    ],
    ["testing.pollMySalesNow", (t) => t.action(api.testing.pollMySalesNow, { platform: "ebay" })],
    // NEO-773: the read-only look at what NB sent eBay for one of the caller's listed cards.
    ["testing.readMyEbayItem", (t) => t.action(api.testing.readMyEbayItem, { cardNumber: "1" })],
    // NEO-810: add a shipping fulfilment to one of the caller's fake orders.
    [
      "testing.fulfilMyEbayOrder",
      (t) =>
        t.action(api.testing.fulfilMyEbayOrder, {
          orderId: "order-1",
          trackingNumber: "9400111899223197428490",
          carrierCode: "USPS",
        }),
    ],
    // NEO-1118: deliver the fake eBay's order notice for one of the caller's fake orders.
    ["testing.sendMyEbayOrderNotice", (t) => t.action(api.testing.sendMyEbayOrderNotice, { orderId: "order-1" })],
    [
      "testing.sendMyEbayOrderNotice (topic)",
      (t) => t.action(api.testing.sendMyEbayOrderNotice, { orderId: "order-1", topic: "ITEM_MARKED_SHIPPED" }),
    ],
  ];

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each(cases)("%s refuses an anonymous caller", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    await expect(call(convexTest(schema, modules))).rejects.toThrow(/Not authenticated/);
  });

  test.each(cases)("%s throws where TESTING_RESET_SECRET is unset", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(call(convexTest(schema, modules).withIdentity(SIGNED_IN))).rejects.toThrow(/not enabled/);
  });

  test.each(cases)("%s refuses a deployment whose eBay is not the fake", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("EBAY_ENVIRONMENT", "");
    await expect(call(convexTest(schema, modules).withIdentity(SIGNED_IN))).rejects.toThrow(/does not talk to the fake eBay/);
  });
});

/**
 * NEO-749 — the fake MySlabs test controls (`testing.getMyFakeMyslabsKey`,
 * `testing.connectMyFakeMyslabsSeller`, `testing.markMyMyslabsSlab`,
 * `testing.listMyMyslabsSlabs`, `testing.endMyMyslabsSlab`, `testing.setMyMyslabsVacation`) and `testing.pollMySalesNow` for MySlabs.
 * Public because the E2E hop (`/testing/myslabs-fake`) calls them as the
 * signed-in suite account, so they carry the same locks as the fake eBay's:
 * refused to an anonymous caller, refused where `TESTING_RESET_SECRET` is unset
 * (every production deployment), and refused on a deployment whose MySlabs is
 * not the fake. None takes a namespace or an owner; both come from the
 * verified Clerk subject (pinned in `testing.fakeMyslabs.test.ts`).
 */
describe("NEO-749: the fake MySlabs test controls are locked like the other testing seeds", () => {
  const cases: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["testing.getMyFakeMyslabsKey", (t) => t.action(api.testing.getMyFakeMyslabsKey, {})],
    ["testing.connectMyFakeMyslabsSeller", (t) => t.action(api.testing.connectMyFakeMyslabsSeller, {})],
    ["testing.markMyMyslabsSlab", (t) => t.action(api.testing.markMyMyslabsSlab, { slabId: "1", event: "PAYMENT_COMPLETE" })],
    ["testing.listMyMyslabsSlabs", (t) => t.action(api.testing.listMyMyslabsSlabs, {})],
    ["testing.endMyMyslabsSlab", (t) => t.action(api.testing.endMyMyslabsSlab, { slabId: "1" })],
    // NEO-810: set the tracking number on one of the caller's paid fake slabs.
    [
      "testing.setMyMyslabsTracking",
      (t) => t.action(api.testing.setMyMyslabsTracking, { slabId: "1", trackingNumber: "9400111899223197428490" }),
    ],
    ["testing.setMyMyslabsVacation", (t) => t.action(api.testing.setMyMyslabsVacation, { on: true })],
    ["testing.pollMySalesNow (myslabs)", (t) => t.action(api.testing.pollMySalesNow, { platform: "myslabs" })],
  ];

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each(cases)("%s refuses an anonymous caller", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    await expect(call(convexTest(schema, modules))).rejects.toThrow(/Not authenticated/);
  });

  test.each(cases)("%s throws where TESTING_RESET_SECRET is unset", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(call(convexTest(schema, modules).withIdentity(SIGNED_IN))).rejects.toThrow(/not enabled/);
  });

  test.each(cases)("%s refuses a deployment whose MySlabs is not the fake", async (_name, call) => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    await expect(call(convexTest(schema, modules).withIdentity(SIGNED_IN))).rejects.toThrow(/does not talk to the fake MySlabs/);
  });
});

/**
 * NEO-645 — the One-card Tidy Up surface. Every function is admin-only
 * (`requireAdmin`): the tiles run on the set builder, which sits behind the
 * same gate as `updateCard` and `entityReviewQueue`. The mutations are
 * real since W1b: they refuse a signed-out caller and a non-admin BEFORE anything
 * else, and an admin reaches the body.
 */
describe("NEO-645: the Tidy Up surface is admin-gated", () => {
  async function seedTidy(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const leafId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: sportId,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: leafId,
        cardNumber: "1",
        cardName: "One",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 1_700_000_000_000,
      });
      const playerId = await ctx.db.insert("players", {
        name: "Doc Gooden",
        nameNormalized: "doc gooden",
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
      const teamId = await ctx.db.insert("teams", {
        name: "Mets",
        nameNormalized: "mets",
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
      // NEO-694: a row id that is already gone, so `retry` and `runNow` reach
      // their body (a refusal about the row, not an auth error) and schedule nothing.
      const lookupId = await ctx.db.insert("tidyLookups", {
        leafId,
        kind: "player",
        nameKey: "doc gooden",
        name: "Doc Gooden",
        sportId,
        status: "queued",
        gen: 0,
        expiresAt: 1_700_000_000_000,
      });
      await ctx.db.delete(lookupId);
      return { sportId, leafId, cardId, playerId, teamId, lookupId };
    });
  }

  type Seed = Awaited<ReturnType<typeof seedTidy>>;
  const calls: Array<[string, (t: ReturnType<typeof convexTest>, s: Seed) => Promise<unknown>]> = [
    [
      "tidyNames.answerName",
      (t, s) =>
        t.mutation(api.tidyNames.answerName, {
          cardId: s.cardId,
          kind: "player",
          name: "Doc Gooden",
          sportId: s.sportId,
          answer: { kind: "linkPlayer", playerId: s.playerId },
        }),
    ],
    [
      "tidyNames.createPlayer",
      (t, s) =>
        t.mutation(api.tidyNames.createPlayer, {
          cardId: s.cardId,
          name: "Doc Gooden",
          sportId: s.sportId,
        }),
    ],
    [
      "tidyNames.answerOfferedName",
      (t, s) =>
        t.action(api.tidyNames.answerOfferedName, {
          cardId: s.cardId,
          kind: "player",
          name: "Doc Gooden",
          sportId: s.sportId,
          answer: { kind: "linkPlayer", playerId: s.playerId },
          offered: true,
        }),
    ],
    [
      "tidyNames.applyNameToAll",
      (t, s) =>
        t.action(api.tidyNames.applyNameToAll, {
          cardId: s.cardId,
          kind: "player",
          name: "Doc Gooden",
          answer: { kind: "notEntity" },
        }),
    ],
    [
      "tidySettleTeamNames.settleTeamNames",
      (t, s) => t.action(api.tidySettleTeamNames.settleTeamNames, { leafId: s.leafId }),
    ],
    [
      "adapters/wikidata.lookupTidyName",
      (t, s) =>
        t.action(api.adapters.wikidata.lookupTidyName, {
          cardId: s.cardId,
          kind: "player",
          name: "Doc Gooden",
          sportId: s.sportId,
        }),
    ],
    [
      "careerCoverage.careerGaps",
      (t, s) =>
        t.query(api.careerCoverage.careerGaps, {
          pairs: [{ selectorOptionId: s.leafId, playerId: s.playerId, teamId: s.teamId }],
        }),
    ],
    [
      "selectorOptions.tidyLeafFacts",
      (t, s) => t.action(api.selectorOptions.tidyLeafFacts, { selectorOptionId: s.leafId }),
    ],
    ["tidyCards.cardContext", (t, s) => t.query(api.tidyCards.cardContext, { cardId: s.cardId })],
    // NEO-711: a checklist row's "Drop Team / Drop Number when necessary".
    [
      "titleDrops.setTitleDrop",
      (t, s) => t.mutation(api.titleDrops.setTitleDrop, { id: s.leafId, which: "team", on: true }),
    ],
    // NEO-694: Tidy Up's lookup queue.
    [
      "tidyLookups.enqueue",
      (t, s) => t.mutation(api.tidyLookups.enqueue, { leafId: s.leafId, items: [] }),
    ],
    ["tidyLookups.retry", (t, s) => t.mutation(api.tidyLookups.retry, { rowId: s.lookupId })],
    ["tidyLookups.runNow", (t, s) => t.action(api.tidyLookups.runNow, { rowId: s.lookupId })],
    [
      "tidyLookups.nameLookup",
      (t, s) =>
        t.query(api.tidyLookups.nameLookup, {
          cardId: s.cardId,
          kind: "player",
          name: "Doc Gooden",
          sportId: s.sportId,
        }),
    ],
    ["tidyLookups.forgetLeaf", (t, s) => t.mutation(api.tidyLookups.forgetLeaf, { leafId: s.leafId })],
    [
      "tidyCards.saveCard",
      (t, s) => t.mutation(api.tidyCards.saveCard, { cardId: s.cardId, gaps: [] }),
    ],
    [
      "tidyCards.usePrintRun",
      (t, s) => t.mutation(api.tidyCards.usePrintRun, { cardId: s.cardId }),
    ],
    [
      "tidyCards.pickSourceValue",
      (t, s) =>
        t.mutation(api.tidyCards.pickSourceValue, {
          cardId: s.cardId,
          field: "players",
          value: ["Doc Gooden"],
        }),
    ],
    [
      "tidyCards.linkOnOpen",
      (t, s) => t.mutation(api.tidyCards.linkOnOpen, { cardId: s.cardId }),
    ],
    [
      "tidyCards.linkOnOpenCards",
      (t, s) => t.mutation(api.tidyCards.linkOnOpenCards, { cards: [{ cardId: s.cardId }] }),
    ],
    [
      "tidyCards.linkSetPicks",
      (t, s) =>
        t.action(api.tidyCards.linkSetPicks, {
          leafId: s.leafId,
          cards: [{ cardId: s.cardId, names: [] }],
        }),
    ],
    [
      "tidyEditNames.editCardNames",
      (t, s) => t.mutation(api.tidyEditNames.editCardNames, { cardId: s.cardId, text: "Doc Gooden" }),
    ],
    [
      "tidyCameo.pickSourceAsCameo",
      (t, s) => t.mutation(api.tidyCameo.pickSourceAsCameo, { cardId: s.cardId }),
    ],
    [
      "tidyCards.applyTeamToPlayerCards",
      (t, s) =>
        t.mutation(api.tidyCards.applyTeamToPlayerCards, {
          sourceCardId: s.cardId,
          teamIds: [s.teamId],
          cardIds: [s.cardId],
        }),
    ],
    [
      "tidyCards.applyVariation",
      (t, s) =>
        t.mutation(api.tidyCards.applyVariation, { cardIds: [s.cardId], from: "A", to: "B" }),
    ],
    [
      "tidyCards.applySetNameToTitles",
      (t, s) =>
        t.mutation(api.tidyCards.applySetNameToTitles, {
          leafId: s.leafId,
          cardId: s.cardId,
          listingShortName: "Chrome",
        }),
    ],
    [
      "players.addStint",
      (t, s) =>
        t.mutation(api.players.addStint, {
          playerId: s.playerId,
          teamId: s.teamId,
          fromYear: 1985,
          cardId: s.cardId,
        }),
    ],
  ];

  test.each(calls)("%s refuses a signed-out caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const s = await seedTidy(t);
    await expect(call(t, s)).rejects.toThrow(/Not authenticated/);
  });

  test.each(calls)("%s refuses a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const s = await seedTidy(t);
    await expect(call(t.withIdentity(SIGNED_IN), s)).rejects.toThrow(/admin access required/i);
  });

  // W1b made every body real. This pins only the gate: an admin gets past
  // `requireAdmin` (the body then answers on its own terms: a result, or a
  // refusal about the seeded card, never an auth error). What each body does is
  // pinned in its own test file.
  test.each(calls)("%s lets an admin past the gate", async (_name, call) => {
    const t = convexTest(schema, modules);
    const s = await seedTidy(t);
    let message = "";
    try {
      await call(t.withIdentity(ADMIN), s);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toMatch(/Not authenticated|admin access required/i);
  });
});

/**
 * NEO-677 — `testing.seedMyTestMlbSuggestion`, the MLB review specs' seed hop.
 * Public by necessity, so it carries the testing seeds' locks and one more: it
 * refuses an anonymous caller and a signed-in non-admin, and it throws,
 * writing nothing, on a deployment without `TESTING_RESET_SECRET` (every
 * production deployment). Its behaviour is pinned in `mlbSyncSuggestions.test.ts`.
 */
describe("NEO-677: the MLB suggestion seed is locked like the other testing seeds", () => {
  const args = { kind: "playerName" as const, targetName: "Nobody Atall", season: 2026, mlbName: "Someone" };
  const written = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("mlbSyncSuggestions").collect()).length);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller and a signed-in non-admin", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestMlbSuggestion, args)).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestMlbSuggestion, args)).rejects.toThrow(
      /Admin access required/,
    );
    expect(await written(t)).toBe(0);
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await expect(t.withIdentity(ADMIN).mutation(api.testing.seedMyTestMlbSuggestion, args)).rejects.toThrow(
      /not enabled on this deployment/,
    );
    expect(await written(t)).toBe(0);
  });
});

/**
 * NEO-771 — `testing.seedMyTestFootballSuggestion`, the football review specs'
 * seed hop, locked exactly like `seedMyTestMlbSuggestion`.
 */
describe("NEO-771: the football suggestion seed is locked like the other testing seeds", () => {
  const args = { kind: "playerName" as const, targetName: "Nobody Atall", season: 2026, sourceName: "Someone" };
  const written = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("mlbSyncSuggestions").collect()).length);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller and a signed-in non-admin", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestFootballSuggestion, args)).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestFootballSuggestion, args),
    ).rejects.toThrow(/Admin access required/);
    expect(await written(t)).toBe(0);
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, args),
    ).rejects.toThrow(/not enabled on this deployment/);
    expect(await written(t)).toBe(0);
  });
});

/**
 * NEO-771 — `testing.seedMyTestFootballStintLabel`, the specs' hop for the
 * football row's managing-stint label, locked like the other testing seeds.
 */
describe("NEO-771: the football stint label seed is locked like the other testing seeds", () => {
  const args = { label: "Head coach" };
  const seedFootball = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        children: [],
        lastUpdated: 1,
      }),
    );
  const labelOf = (t: ReturnType<typeof convexTest>, id: Id<"selectorOptions">) =>
    t.run(async (ctx) => (await ctx.db.get(id))?.sportConfig?.managingStintLabel ?? null);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller and a signed-in non-admin", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedFootball(t);
    await expect(t.mutation(api.testing.seedMyTestFootballStintLabel, args)).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestFootballStintLabel, args),
    ).rejects.toThrow(/Admin access required/);
    expect(await labelOf(t, sportId)).toBeNull();
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    const sportId = await seedFootball(t);
    await expect(
      t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballStintLabel, args),
    ).rejects.toThrow(/not enabled on this deployment/);
    expect(await labelOf(t, sportId)).toBeNull();
  });
});

/**
 * NEO-771 — `testing.seedMyTestFootballLinks`, the specs' hop for a hand-made
 * player's fixture football links and a hand-made team's fixture team code,
 * locked like the other testing seeds.
 */
describe("NEO-771: the football links seed is locked like the other testing seeds", () => {
  const args = { team: { name: "Nowhere Nobodies", nflverseTeam: "ZZN" } };
  const planted = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => ({
      teams: (await ctx.db.query("teams").collect()).filter((row) => row.externalIds !== undefined).length,
      links: (await ctx.db.query("playerSourceIds").collect()).length,
    }));

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller and a signed-in non-admin", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestFootballLinks, args)).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestFootballLinks, args),
    ).rejects.toThrow(/Admin access required/);
    expect(await planted(t)).toEqual({ teams: 0, links: 0 });
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballLinks, args),
    ).rejects.toThrow(/not enabled on this deployment/);
    expect(await planted(t)).toEqual({ teams: 0, links: 0 });
  });
});

/**
 * NEO-677 — `testing.seedMyTestMlbFields`, the same hop's second seed (the
 * NEO-676 fields). Locked exactly like `seedMyTestMlbSuggestion`; behaviour is
 * pinned in `mlbSyncSuggestions.test.ts`.
 */
describe("NEO-677: the MLB fields seed is locked like the other testing seeds", () => {
  const args = { player: { name: "Nobody Atall", birthDate: "1991-03-04" } };
  const planted = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("players").collect()).length);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("refuses an anonymous caller and a signed-in non-admin", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestMlbFields, args)).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(SIGNED_IN).mutation(api.testing.seedMyTestMlbFields, args)).rejects.toThrow(
      /Admin access required/,
    );
    expect(await planted(t)).toBe(0);
  });

  test("throws and writes nothing when TESTING_RESET_SECRET is unset", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await expect(t.withIdentity(ADMIN).mutation(api.testing.seedMyTestMlbFields, args)).rejects.toThrow(
      /not enabled on this deployment/,
    );
    expect(await planted(t)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// NEO-681 — the Set Up wizard's public surface. Each call refuses a signed-out
// caller and a signed-in non-admin by name, the same two rows as every other
// admin gate in this file. The actions (`fetchOptions`, `fetchLine`,
// `baseSignatureFromCache`) refuse before they read a token or reach out, so a
// rejection here is also "no marketplace was asked".
// ---------------------------------------------------------------------------
describe("NEO-681: the Set Up wizard's public functions are admin-gated", () => {
  type SetUpWorld = {
    setId: Id<"selectorOptions">;
    variantTypeId: Id<"selectorOptions">;
    jobId: Id<"setUpJobs">;
    cacheId: Id<"marketplaceFetchCache">;
  };

  async function seedSetUp(t: ReturnType<typeof convexTest>): Promise<SetUpWorld> {
    return t.run(async (ctx) => {
      const row = (level: "setName" | "variantType", value: string, parentId?: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
        });
      const setId = await row("setName", "Chrome");
      const variantTypeId = await row("variantType", "Base", setId);
      const runId = await ctx.db.insert("setUpRuns", {
        setId,
        startedByUserId: "admin",
        startedAt: 1,
        lastActivityAt: 1,
      });
      const jobId = await ctx.db.insert("setUpJobs", {
        runId,
        setId,
        leafId: variantTypeId,
        kind: "checklist",
        status: "queued",
        attempts: 0,
        updatedAt: 1,
      });
      const cacheId = await ctx.db.insert("marketplaceFetchCache", {
        setId,
        side: "bsc",
        kind: "checklist",
        requestKey: "{}",
        domain: "deployment",
        status: "waiting",
        generation: 0,
        createdByUserId: "admin",
      });
      return { setId, variantTypeId, jobId, cacheId };
    });
  }

  type Caller = ReturnType<typeof convexTest>;
  const calls: Array<[string, (t: Caller, s: SetUpWorld) => Promise<unknown>]> = [
    ["marketplaceFetchCache.statusForSet", (t, s) => t.query(api.marketplaceFetchCache.statusForSet, { setId: s.setId })],
    ["setUpFetch.fetchOptions", (t, s) => t.action(api.setUpFetch.fetchOptions, { setId: s.setId })],
    ["setUpFetch.start", (t, s) => t.mutation(api.setUpFetch.start, { setId: s.setId })],
    ["setUpFetch.driverState", (t, s) => t.query(api.setUpFetch.driverState, { setId: s.setId })],
    [
      "setUpFetch.fetchLine",
      (t, s) => t.action(api.setUpFetch.fetchLine, { setId: s.setId, cacheId: s.cacheId }),
    ],
    [
      "baseMatchProbe.baseSignatureFromCache",
      (t, s) => t.action(api.baseMatchProbe.baseSignatureFromCache, { variantTypeId: s.variantTypeId }),
    ],
    ["setUp.eligibility", (t, s) => t.query(api.setUp.eligibility, { setId: s.setId })],
    ["setUp.go", (t, s) => t.mutation(api.setUp.go, { setId: s.setId })],
    ["setUp.claim", (t, s) => t.mutation(api.setUp.claim, { jobId: s.jobId })],
    ["setUp.renew", (t, s) => t.mutation(api.setUp.renew, { jobId: s.jobId, attempt: 1 })],
    [
      "setUp.report",
      (t, s) => t.mutation(api.setUp.report, { jobId: s.jobId, outcome: { kind: "built" } }),
    ],
    ["setUp.retry", (t, s) => t.mutation(api.setUp.retry, { jobId: s.jobId })],
    ["setUp.retryAll", (t, s) => t.mutation(api.setUp.retryAll, { setId: s.setId })],
    ["setUp.skip", (t, s) => t.mutation(api.setUp.skip, { jobId: s.jobId })],
    ["setUp.kick", (t, s) => t.mutation(api.setUp.kick, { setId: s.setId })],
    ["setUp.jobs", (t, s) => t.query(api.setUp.jobs, { setId: s.setId })],
    // NEO-942 — Match Cards over the MCP: both refuse before any row, batch or Clerk call.
    ["matchCards.questions", (t, s) => t.action(api.matchCards.questions, { setId: s.setId, jobId: s.jobId })],
    [
      "matchCards.confirm",
      (t, s) =>
        t.action(api.matchCards.confirm, { setId: s.setId, jobId: s.jobId, attempt: 1, batchId: "b", actions: [] }),
    ],
    // The browser's Confirm takes (renews, and lets go of) the same lease: a lease and a row id, no identity.
    [
      "matchCards.claimBrowserConfirm",
      (t, s) => t.mutation(api.matchCards.claimBrowserConfirm, { jobId: s.jobId, attempt: 1, batchId: "b" }),
    ],
    ["matchCards.renewBrowserConfirm", (t, s) => t.mutation(api.matchCards.renewBrowserConfirm, { jobId: s.jobId, lease: 1 })],
    ["matchCards.releaseBrowserConfirm", (t, s) => t.mutation(api.matchCards.releaseBrowserConfirm, { jobId: s.jobId, lease: 1 })],
    ["setUpStatus.forSet", (t, s) => t.query(api.setUpStatus.forSet, { setId: s.setId })],
    ["setUpTotals.fillOfferedTotals", (t, s) => t.mutation(api.setUpTotals.fillOfferedTotals, { setId: s.setId })],
    ["setUpBase.options", (t, s) => t.action(api.setUpBase.options, { setId: s.setId })],
    ["setUpBase.map", (t, s) => t.action(api.setUpBase.map, { setId: s.setId })],
    ["setUpReconcile.options", (t, s) => t.action(api.setUpReconcile.options, { setId: s.setId, which: "inserts" })],
    [
      "setUpReconcile.save",
      (t, s) => t.action(api.setUpReconcile.save, { setId: s.setId, which: "inserts", accept: true }),
    ],
    ["setUpGroup.options", (t, s) => t.query(api.setUpGroup.options, { setId: s.setId })],
    ["setUpGroup.save", (t, s) => t.action(api.setUpGroup.save, { setId: s.setId, acceptSuggested: true })],
    ["setUpAttributes.grid", (t, s) => t.query(api.setUpAttributes.grid, { setId: s.setId })],
    [
      "setUpAttributes.save",
      (t, s) =>
        t.action(api.setUpAttributes.save, {
          setId: s.setId,
          changes: [{ rowId: s.setId, field: "shortName", value: "x" }],
        }),
    ],
    ["setReconciliation.reconcilePending", (t, s) => t.query(api.setReconciliation.reconcilePending, { setId: s.setId })],
    // NEO-997 — add a variant type the set lacks.
    ["setUpVariantType.add", (t, s) => t.mutation(api.setUpVariantType.add, { setId: s.setId, type: "base" })],
  ];

  test.each(calls)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    const s = await seedSetUp(t);
    await expect(call(t, s)).rejects.toThrow(/Not authenticated/);
  });

  test.each(calls)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const s = await seedSetUp(t);
    await expect(call(t.withIdentity(SIGNED_IN), s)).rejects.toThrow(/admin access required/i);
  });
});

describe("NEO-381: catalog stock photos", () => {
  // The bookkeeping takes an adminId/ownerId or a photo id the caller could
  // forge, and the renders take keys' parts, so none of these may be public.
  test.each([
    ["catalogPhotos.ts", "reserveUpload", "internalMutation"],
    ["catalogPhotos.ts", "pendingUpload", "internalQuery"],
    ["catalogPhotos.ts", "commitUpload", "internalMutation"],
    ["catalogPhotos.ts", "commitRender", "internalMutation"],
    ["catalogPhotos.ts", "failRender", "internalMutation"],
    ["catalogPhotos.ts", "servedByToken", "internalQuery"],
    ["catalogPhotos.ts", "sweepCatalogPhotos", "internalMutation"],
    ["photoEditRows.ts", "catalogSourceFacts", "internalQuery"],
    ["photoEditRows.ts", "reserveCatalogEdit", "internalMutation"],
    ["photoEditRows.ts", "commitCatalogEdit", "internalMutation"],
    ["photoEditRows.ts", "failCatalogEdit", "internalMutation"],
    ["photoEdits.ts", "renderCatalogPhoto", "internalAction"],
    // NEO-976: the shared-photo renders and the background review pass.
    ["photoEdits.ts", "renderSharedPhoto", "internalAction"],
    ["catalogPhotos.ts", "beginSharedRender", "internalMutation"],
    ["catalogPhotos.ts", "continueChecklistReview", "internalMutation"],
    // NEO-976: the operator's load of one owner's photos, run from the CLI.
    ["stockPhotoLoadActions.ts", "loadOwnerStockPhotos", "internalAction"],
    ["stockPhotoLoadActions.ts", "verifyOwnerStockLoad", "internalAction"],
    ["stockPhotoLoad.ts", "loadConsent", "internalQuery"],
    ["stockPhotoLoad.ts", "loadPhotosPage", "internalQuery"],
    ["stockPhotoLoad.ts", "loadHeldCopies", "internalQuery"],
    ["stockPhotoLoad.ts", "loadSalesPage", "internalQuery"],
    ["stockPhotoLoad.ts", "loadPairs", "internalQuery"],
    ["stockPhotoLoad.ts", "loadCards", "internalQuery"],
    ["stockPhotoLoad.ts", "loadFrontTiers", "internalQuery"],
    ["stockPhotoLoad.ts", "loadStockRowsPage", "internalQuery"],
    ["stockPhotoLoad.ts", "loadDropReason", "internalQuery"],
    // NEO-976: the operator's consent setter and account deletion.
    ["stockPhotoConsent.ts", "setForOwner", "internalMutation"],
    ["stockPhotoConsent.ts", "forgetSharer", "internalMutation"],
    // The public entry points.
    ["catalogPhotos.ts", "reviewCount", "query"],
    ["catalogPhotos.ts", "reviewChecklists", "query"],
    ["catalogPhotos.ts", "reviewChecklist", "query"],
    ["catalogPhotos.ts", "reviewPhotos", "query"],
    ["catalogPhotos.ts", "approvePhotos", "mutation"],
    ["catalogPhotos.ts", "rejectPhotos", "mutation"],
    ["catalogPhotos.ts", "undoRejectPhotos", "mutation"],
    ["catalogPhotos.ts", "approveChecklist", "mutation"],
    ["catalogPhotos.ts", "rejectChecklist", "mutation"],
    ["catalogPhotos.ts", "undoRejectChecklist", "mutation"],
    ["catalogPhotos.ts", "startUpload", "action"],
    ["catalogPhotos.ts", "finishUpload", "action"],
    ["catalogPhotos.ts", "remove", "mutation"],
    ["catalogPhotos.ts", "undoRemove", "mutation"],
    ["catalogPhotos.ts", "undoReplace", "mutation"],
    ["catalogPhotos.ts", "swap", "mutation"],
    ["catalogPhotos.ts", "forCards", "query"],
    ["catalogPhotos.ts", "submit", "mutation"],
    ["catalogPhotos.ts", "withdraw", "mutation"],
    ["catalogPhotos.ts", "mySuggestion", "query"],
    ["catalogPhotos.ts", "suggestion", "query"],
    ["catalogPhotos.ts", "review", "query"],
    ["catalogPhotos.ts", "approve", "mutation"],
    ["catalogPhotos.ts", "decline", "mutation"],
    ["photoEdits.ts", "saveCatalogPhotoEdit", "action"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });

  test("serveCatalogPhoto is the only httpAction, and the route is GET-only under /catalog-photo/", () => {
    const src = readFileSync(join(__dirname, "catalogPhotos.ts"), "utf8");
    expect([...src.matchAll(/export const (\w+) = httpAction\(/g)].map((m) => m[1])).toEqual(["serveCatalogPhoto"]);
    const http = readFileSync(join(__dirname, "http.ts"), "utf8");
    const at = http.indexOf('pathPrefix: "/catalog-photo/"');
    expect(at).toBeGreaterThan(-1);
    expect(http.slice(at, at + 120)).toMatch(/method: "GET",\s*handler: serveCatalogPhoto/);
  });

  const src = readFileSync(join(__dirname, "catalogPhotos.ts"), "utf8");
  const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
  const ADMIN_FNS = [
    "startUpload", "finishUpload", "remove", "undoRemove", "undoReplace", "swap", "forCards", "review", "approve", "decline",
    "reviewChecklists", "reviewChecklist", "reviewPhotos", "approvePhotos", "rejectPhotos", "undoRejectPhotos",
    "approveChecklist", "rejectChecklist", "undoRejectChecklist", "reviewCount",
  ];
  const COLLECTOR_FNS = ["submit", "withdraw", "mySuggestion", "suggestion"];

  test("catalogPhotos' public surface is exactly the twenty admin calls and the four collector calls", () => {
    expect(publicFns.sort()).toEqual([...ADMIN_FNS, ...COLLECTOR_FNS].sort());
  });

  /** The handler's text up to its first gate call: nothing may touch ctx before it. */
  function beforeGate(name: string, gate: string): string {
    const at = src.indexOf(`export const ${name} = `);
    const handler = src.indexOf("handler: async (", at);
    const body = src.slice(handler, handler + 800);
    const gateAt = body.indexOf(`await ${gate}(ctx)`);
    expect(gateAt, `${name} calls ${gate}`).toBeGreaterThan(-1);
    return body.slice(0, gateAt);
  }

  test.each(ADMIN_FNS)("%s calls requireAdmin before any read or write", (name) => {
    expect(beforeGate(name, "requireAdmin")).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)|r2Config/);
  });

  test.each(COLLECTOR_FNS)("%s calls requireSignedIn before any read or write", (name) => {
    expect(beforeGate(name, "requireSignedIn")).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
  });

  test("the catalog branch of the photo-edit entry points is admin-gated", () => {
    const edits = readFileSync(join(__dirname, "photoEdits.ts"), "utf8");
    const gate = /args\.ref\.kind === "catalog" \? await requireAdmin\(ctx\) : await requireSignedIn\(ctx\)/;
    for (const name of ["photoEditSource", "dismissPhotoEditFailure"]) {
      const at = edits.indexOf(`export const ${name} = `);
      const handler = edits.indexOf("handler: async (ctx", at);
      expect(edits.slice(handler, handler + 250), name).toMatch(gate);
    }
    const save = edits.indexOf("export const saveCatalogPhotoEdit = ");
    const handler = edits.indexOf("handler: async (ctx", save);
    expect(edits.slice(handler, handler + 200)).toMatch(/const adminId = await requireAdmin\(ctx\);/);
  });
});

/**
 * NEO-773 — "Update Cards" is operator tooling (`requireAdmin`): it rewrites
 * the attributes of every card under a row. A refused call must not have
 * written a card or a row. The pressed row is the set; the insert beneath it
 * holds the value, so an admin's page really changes the card (the refusals are
 * not vacuous).
 */
describe("NEO-773: Update Cards is admin-gated", () => {
  async function seedTree(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const mk = (level: "sport" | "year" | "setName" | "insert", value: string, parentId?: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
          ...(level === "insert" ? { features: { cardThickness: "35" } } : {}),
        });
      const sport = await mk("sport", "Baseball");
      const year = await mk("year", "2024", sport);
      const setId = await mk("setName", "Topps", year);
      const insertId = await mk("insert", "Chrome", setId);
      await ctx.db.patch(setId, { children: [insertId] });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: insertId,
        cardNumber: "1",
        cardName: "Card",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 1_700_000_000_000,
        features: { cardThickness: "20" },
      });
      return { setId, insertId, cardId };
    });
  }
  const thickness = (t: ReturnType<typeof convexTest>, cardId: Id<"cardChecklist">) =>
    t.run(async (ctx) => (await ctx.db.get(cardId))?.features?.cardThickness ?? null);
  const CALLS: Array<
    [string, (t: ReturnType<typeof convexTest>, rowId: Id<"selectorOptions">) => Promise<unknown>]
  > = [
    ["cardFeaturesResolve.updateCardsPlan", (t, rowId) => t.query(api.cardFeaturesResolve.updateCardsPlan, { selectorOptionId: rowId })],
    [
      "cardFeaturesResolve.updateCardsPage",
      (t, rowId) => t.mutation(api.cardFeaturesResolve.updateCardsPage, { selectorOptionId: rowId, cursor: null }),
    ],
    [
      "cardFeaturesResolve.updateCards",
      (t, rowId) => t.action(api.cardFeaturesResolve.updateCards, { setId: rowId, rowIds: [rowId], apply: true }),
    ],
  ];

  test.each(CALLS)("%s rejects an anonymous caller and updates nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await expect(call(t, ids.setId)).rejects.toThrow(/not authenticated/i);
    expect(await thickness(t, ids.cardId)).toBe("20");
  });

  test.each(CALLS)("%s rejects a signed-in non-admin and updates nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await expect(call(t.withIdentity({ subject: "member", role: "member" }) as never, ids.setId)).rejects.toThrow(
      /admin access required/i,
    );
    expect(await thickness(t, ids.cardId)).toBe("20");
  });

  test("an admin's page updates the card from its own row", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const page = await t
      .withIdentity(ADMIN)
      .mutation(api.cardFeaturesResolve.updateCardsPage, { selectorOptionId: ids.setId, cursor: null });
    expect(page.updated).toBe(1);
    expect(page.cursor).toBeNull();
    expect(await thickness(t, ids.cardId)).toBe("35");
  });

  test("an admin's plan counts it without writing", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const plan = await t
      .withIdentity(ADMIN)
      .query(api.cardFeaturesResolve.updateCardsPlan, { selectorOptionId: ids.setId });
    expect(plan.cardsToChange).toBe(1);
    expect(await thickness(t, ids.cardId)).toBe("20");
  });

  test("each calls the admin gate before any read or write", () => {
    const src = readFileSync(join(__dirname, "cardFeaturesResolve.ts"), "utf8");
    for (const name of ["updateCardsPlan", "updateCardsPage", "updateCards"]) {
      const at = src.indexOf(`export const ${name} = `);
      const handler = src.indexOf("handler: async (ctx", at);
      const body = src.slice(handler, handler + 300);
      const gateAt = body.indexOf("await requireAdmin(ctx)");
      expect(gateAt, name).toBeGreaterThan(-1);
      expect(body.slice(0, gateAt), name).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    }
  });
});

/**
 * NEO-773 — `selectorOptions.setSelectorOptionFeature` follows an edit down the
 * set (`followFeatureEditDown` patches the rows beneath that hold the old
 * value). It stays `requireAdmin`; a refused call must write neither the row
 * pressed nor the one beneath it. The admin call proves the follow really runs,
 * so the refusals are not vacuous.
 */
describe("NEO-773: setSelectorOptionFeature follow-down is admin-gated", () => {
  async function seedSet(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const mk = (level: "setName" | "variantType", value: string, parentId?: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
          features: { cardThickness: "20" },
        });
      const setId = await mk("setName", "Topps");
      const typeId = await mk("variantType", "Insert", setId);
      await ctx.db.patch(setId, { children: [typeId] });
      return { setId, typeId };
    });
  }
  const thicknesses = (t: ReturnType<typeof convexTest>, ids: { setId: Id<"selectorOptions">; typeId: Id<"selectorOptions"> }) =>
    t.run(async (ctx) => [
      (await ctx.db.get(ids.setId))?.features?.cardThickness ?? null,
      (await ctx.db.get(ids.typeId))?.features?.cardThickness ?? null,
    ]);
  const args = (setId: Id<"selectorOptions">) => ({
    selectorOptionId: setId,
    key: "cardThickness",
    value: "35",
  });

  test("rejects an anonymous caller and writes neither row", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSet(t);
    await expect(t.mutation(api.selectorOptions.setSelectorOptionFeature, args(ids.setId))).rejects.toThrow(
      /not authenticated/i,
    );
    expect(await thicknesses(t, ids)).toEqual(["20", "20"]);
  });

  test("rejects a signed-in non-admin and writes neither row", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSet(t);
    await expect(
      t
        .withIdentity({ subject: "member", role: "member" })
        .mutation(api.selectorOptions.setSelectorOptionFeature, args(ids.setId)),
    ).rejects.toThrow(/admin access required/i);
    expect(await thicknesses(t, ids)).toEqual(["20", "20"]);
  });

  test("an admin's edit reaches the set and the type beneath it", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSet(t);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.setSelectorOptionFeature, args(ids.setId));
    expect(await thicknesses(t, ids)).toEqual(["35", "35"]);
  });

  test("the handler gates on admin before the follow-down", () => {
    const src = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    const at = src.indexOf("export const setSelectorOptionFeature = ");
    const handler = src.indexOf("handler: async (ctx", at);
    const body = src.slice(handler, handler + 3000);
    const gateAt = body.indexOf("await requireAdmin(ctx)");
    // NEO-940: the handler gates, then calls the helper that does the write and the follow-down.
    const helperAt = body.indexOf("setSelectorOptionFeatureOf(ctx");
    expect(gateAt).toBeGreaterThan(-1);
    expect(helperAt).toBeGreaterThan(gateAt);
    expect(body.slice(0, gateAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    // The helper is exported for exactly one other caller (setUpTotals.fillOfferedTotals, which gates
    // on admin itself), and the follow-down lives only in it.
    const helper = src.indexOf("export async function setSelectorOptionFeatureOf(");
    const helperBody = src.slice(helper, src.indexOf("export const setSelectorOptionFeature = "));
    expect(helperBody).toContain("followFeatureEditDown(");
    expect(helperBody).not.toContain("requireAdmin(");
    const callers = ["setUpTotals.ts"].filter((f) =>
      readFileSync(join(__dirname, f), "utf8").includes("setSelectorOptionFeatureOf("),
    );
    expect(callers).toEqual(["setUpTotals.ts"]);
    const totals = readFileSync(join(__dirname, "setUpTotals.ts"), "utf8");
    const fillAt = totals.indexOf("export const fillOfferedTotals = ");
    const totalsHandler = totals.indexOf("handler: async (ctx", fillAt);
    expect(totals.slice(totalsHandler, totalsHandler + 200)).toMatch(/await requireAdmin\(ctx\)/);
  });
});

/**
 * NEO-771 — `teamColorSources.chooseColorSource`, the one public action left
 * in teamColorSources.ts after the Discover button went. Public because Team
 * Management's colour picker calls it; admin-only because it fetches a stored
 * candidate URL from our backend and writes team colours. Refused for a caller
 * with no identity and for a signed-in non-admin, and a refusal fetches nothing
 * and writes nothing. (Its behaviour is covered in teamColorSourcesResolve.test.ts.)
 */
describe("NEO-771: chooseColorSource (the Team Management colour pick) is admin-gated", () => {
  const CANDIDATE = { name: "huskies", url: "https://teamcolorcodes.com/huskies-colors/" };

  async function seedTeamWithCandidate(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      return ctx.db.insert("teams", {
        name: "Huskies",
        nameNormalized: "huskies",
        sportId,
        colorCandidates: [CANDIDATE],
        lastUpdated: 1_700_000_000_000,
      });
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test.each([
    ["no identity", undefined, /Not authenticated/],
    ["a signed-in non-admin", SIGNED_IN, /Admin access required/],
  ])("refuses %s, fetches nothing and writes nothing", async (_who, identity, message) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const t = convexTest(schema, modules);
    const teamId = await seedTeamWithCandidate(t);
    const caller = identity ? t.withIdentity(identity) : t;

    await expect(
      caller.action(api.teamColorSources.chooseColorSource, { teamId, candidateIndex: 0 }),
    ).rejects.toThrow(message);

    expect(fetchMock).not.toHaveBeenCalled();
    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.colors).toBeUndefined();
    expect(team!.colorSource).toBeUndefined();
  });

  test("the gate is requireAdmin ahead of any read or fetch", () => {
    const src = readFileSync(join(__dirname, "teamColorSources.ts"), "utf8");
    const body = src.slice(src.indexOf("export const chooseColorSource = action("));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("ctx.runQuery"));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("fetchTeamColors("));
  });
});

/**
 * NEO-780 — `setsToBuild.setsToBuild`, the admin screens' "Sets to build" list,
 * and `setsToBuild.setsToBuildDoor`, one row's door.
 * The list is a public `action` over internal queries (NEO-1159), the door a
 * public `query`; both read the catalogue tree and a Base's cards; admin only.
 * (Its behaviour and the refusal for no identity / a non-admin are covered in
 * setsToBuild.test.ts.)
 */
describe("NEO-780: setsToBuild is admin-gated", () => {
  test("the gate is requireAdmin ahead of any read", () => {
    const src = readFileSync(join(__dirname, "setsToBuild.ts"), "utf8");
    const body = src.slice(src.indexOf("export const setsToBuild = action("));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("ctx.runQuery"));
  });

  test("the list's reads stay internal, so only the gated action reaches them", () => {
    const src = readFileSync(join(__dirname, "setsToBuild.ts"), "utf8");
    for (const fn of ["listPlan", "setsInYear"]) {
      expect(src).toContain(`export const ${fn} = internalQuery({`);
    }
  });

  // NEO-1159: the admin's oldest year. Behaviour and refusals: setsToBuild.test.ts.
  test("setOldestYear gates with requireAdmin ahead of any read or write", () => {
    const src = readFileSync(join(__dirname, "setsToBuild.ts"), "utf8");
    const body = src.slice(src.indexOf("export const setOldestYear = mutation("));
    const gate = body.indexOf("await requireAdmin(ctx)");
    expect(gate).toBeGreaterThan(-1);
    for (const read of ["ctx.db", "readYearRange(", "readBscSportYears("]) {
      expect(gate).toBeLessThan(body.indexOf(read));
    }
  });

  test("the nightly check's range read stays internal", () => {
    const src = readFileSync(join(__dirname, "setsToBuild.ts"), "utf8");
    expect(src).toContain("export const yearRange = internalQuery({");
  });

  // NEO-1142: the set search by name. Behaviour and refusals: setsToBuild.test.ts.
  test("search gates with requireAdmin ahead of any read", () => {
    const src = readFileSync(join(__dirname, "setsToBuild.ts"), "utf8");
    const body = src.slice(src.indexOf("export const search = query("));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("ctx.db"));
  });

  const CALLS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["setsToBuild.search", (t) => t.query(api.setsToBuild.search, { query: "Topps" })],
  ];

  test.each(CALLS)("%s rejects an anonymous caller", async (_name, call) => {
    await expect(call(convexTest(schema, modules))).rejects.toThrow(/Not authenticated/);
  });

  test.each(CALLS)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules).withIdentity(SIGNED_IN);
    await expect(call(t as never)).rejects.toThrow(/admin access required/i);
  });

  test("setsToBuildDoor gates with requireAdmin ahead of any read", () => {
    const src = readFileSync(join(__dirname, "setsToBuild.ts"), "utf8");
    const body = src.slice(src.indexOf("export const setsToBuildDoor = query("));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("ctx.db"));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("setUpStateOf("));
  });
});

/**
 * NEO-787 — `adminUsage.latest`, the admin dashboard's nightly usage counts.
 * A public `query` over one document; admin only (`admin` or `superadmin`),
 * and only a superadmin is sent the `withoutAdmins` view. `compute` and the
 * reads under it stay internal: nothing public reaches Clerk.
 * (Behaviour and the refusals are covered in adminUsage.test.ts.)
 */
describe("NEO-787: adminUsage is admin-gated, and its counting is internal", () => {
  test("latest gates with requireAdmin ahead of any read", () => {
    const src = readFileSync(join(__dirname, "adminUsage.ts"), "utf8");
    const body = src.slice(src.indexOf("export const latest = query("));
    expect(body.indexOf("await requireAdmin(ctx)")).toBeGreaterThan(-1);
    expect(body.indexOf("await requireAdmin(ctx)")).toBeLessThan(body.indexOf("ctx.db"));
  });

  test.each([
    ["compute", "internalAction"],
    ["containerCountsPage", "internalQuery"],
    ["newSinceForOwners", "internalQuery"],
    ["saveSnapshot", "internalMutation"],
  ])("%s stays %s", (fn, kind) => {
    const src = readFileSync(join(__dirname, "adminUsage.ts"), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });
});

/**
 * NEO-787 — `usageEvents.record`, the browser's door to the three events only
 * it can see (sign up, spine printed, label printed). A public `mutation`
 * for any signed-in caller: the identity check and its throw come before the
 * event is built or sent. (Behaviour is covered in usageEvents.test.ts and
 * publicFunctionAuthGuards.test.ts.)
 */
describe("NEO-787: usageEvents.record refuses an anonymous caller before it records", () => {
  test("record checks the identity and throws ahead of recordUsageEvent", () => {
    const src = readFileSync(join(__dirname, "usageEvents.ts"), "utf8");
    const body = src.slice(src.indexOf("export const record = mutation("));
    const identity = body.indexOf("await getCurrentUserIdentity(ctx)");
    const refusal = body.indexOf('if (!identity) throw new ConvexError("Not authenticated")');
    expect(identity).toBeGreaterThan(-1);
    expect(refusal).toBeGreaterThan(identity);
    expect(refusal).toBeLessThan(body.indexOf("recordUsageEvent("));
  });
});

describe("NEO-793: cardListedOn is signed-in, the caller's own rows or NB's catalog, state and title facts only", () => {
  const src = readFileSync(join(__dirname, "cardListedOn.ts"), "utf8");

  async function seedCard(t: ReturnType<typeof convexTest>): Promise<Id<"cardChecklist">> {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 0,
      });
      return insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "Card",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 0,
      });
    });
  }

  test("an anonymous caller is refused; a signed-in non-admin gets the three states", async () => {
    const t = convexTest(schema, modules);
    const cardId = await seedCard(t);
    await expect(t.query(api.cardListedOn.forCard, { cardId })).rejects.toThrow(/Not authenticated/);
    expect(await t.withIdentity(SIGNED_IN).query(api.cardListedOn.forCard, { cardId })).toEqual({
      bsc: "off",
      ebay: "off",
      myslabs: "off",
    });
  });

  test("NEO-979: titleFacts refuses an anonymous caller; a signed-in one gets the three catalog values only", async () => {
    const t = convexTest(schema, modules);
    const cardId = await seedCard(t);
    await expect(t.query(api.cardListedOn.titleFacts, { cardId })).rejects.toThrow(/Not authenticated/);
    const facts = await t.withIdentity(SIGNED_IN).query(api.cardListedOn.titleFacts, { cardId });
    expect(Object.keys(facts!).sort()).toEqual(["listingTitle", "sport"]);
    expect(facts!.sport).toBe("Baseball");
  });

  test("NEO-979: sharedTitleCopy refuses an anonymous caller and reads only the caller's own sync record", async () => {
    const t = convexTest(schema, modules);
    const cardId = await seedCard(t);
    const args = { cardId, platform: "ebay" as const };
    const copyId = await t.run(async (ctx) => {
      const variantId = (await ctx.db.get(cardId))!.selectorOptionId;
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: SIGNED_IN.subject,
        kind: "box",
        name: "Box",
        lastUpdated: 1,
      } as never);
      const held = await ctx.db.insert("collectionCopies", {
        ownerId: SIGNED_IN.subject,
        cardId,
        homeId,
        quantity: 1,
        lastUpdated: 1,
      } as never);
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: SIGNED_IN.subject,
        variantId,
        platform: "ebay",
        status: "idle",
        problems: [{ cardId, reason: "sharedTitle", copyId: held }],
        conditionsPushed: [],
        lastUpdated: 1,
      } as never);
      return held;
    });
    await expect(t.query(api.cardListedOn.sharedTitleCopy, args)).rejects.toThrow(/Not authenticated/);
    expect(await t.withIdentity(SIGNED_IN).query(api.cardListedOn.sharedTitleCopy, args)).toBe(copyId);
    expect(await t.withIdentity({ subject: "someone_else" }).query(api.cardListedOn.sharedTitleCopy, args)).toBeNull();
  });

  test("its public surface is exactly these three, and each resolves the caller before any read", () => {
    expect([...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1])).toEqual([
      "forCard",
      "titleFacts",
      "sharedTitleCopy",
    ]);
    for (const name of ["forCard", "titleFacts", "sharedTitleCopy"]) {
      const handler = src.indexOf("handler: async (ctx", src.indexOf(`export const ${name} = `));
      const body = src.slice(handler);
      const gateAt = body.indexOf("await requireSignedIn(ctx)");
      expect(gateAt).toBeGreaterThan(-1);
      expect(body.slice(0, gateAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    }
  });
});

describe("NEO-810: an order's sticker is the signed-in owner's, and the buyer's read of its token stays public", () => {
  async function seedSale(t: ReturnType<typeof convexTest>, ownerId: string) {
    return t.run(async (ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId,
        platform: "bsc",
        orderId: "o-810",
        orderNo: "810",
        orderDate: 1,
        status: "PAID",
        totals: {},
        items: [],
        firstSeenAt: 1,
        lastUpdated: 1,
      }),
    );
  }

  test("orderSticker.forSale rejects an anonymous caller and mints nothing", async () => {
    const t = convexTest(schema, modules);
    const saleId = await seedSale(t, "someone");
    await expect(t.mutation(api.orderSticker.forSale, { saleId })).rejects.toThrow(/Not authenticated/);
    const row = await t.run(async (ctx) => ctx.db.get(saleId));
    expect(row!.trackPageToken).toBeUndefined();
  });

  test("orderSticker.forSale refuses another user's order with the same error as a missing one", async () => {
    const t = convexTest(schema, modules);
    const saleId = await seedSale(t, "someone");
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.orderSticker.forSale, { saleId }),
    ).rejects.toThrow(/Order not found/);
    const row = await t.run(async (ctx) => ctx.db.get(saleId));
    expect(row!.trackPageToken).toBeUndefined();
  });

  test("orderSticker.ts exports exactly forSale, and resolves the caller before any read", () => {
    const src = readFileSync(join(__dirname, "orderSticker.ts"), "utf8");
    expect([...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1])).toEqual(["forSale"]);
    const handler = src.indexOf("handler: async (ctx", src.indexOf("export const forSale = "));
    const body = src.slice(handler);
    const gateAt = body.indexOf("await getCurrentUserId(ctx)");
    expect(gateAt).toBeGreaterThan(-1);
    expect(body.slice(0, gateAt)).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
  });

  test("publicTracking.scanPage answers an anonymous caller a malformed or unknown order token as the same null", async () => {
    const t = convexTest(schema, modules);
    await seedSale(t, "someone");
    await expect(t.query(api.publicTracking.scanPage, { token: "" })).resolves.toBeNull();
    await expect(t.query(api.publicTracking.scanPage, { token: "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt" })).resolves.toBeNull();
  });
});

describe("NEO-810: uploadProfilePhoto is signed-in only and cleans only the caller's own prefix", () => {
  const imageBase64 = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;

  beforeEach(() => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "token");
    blobCalls.puts.length = 0;
    blobCalls.lists.length = 0;
    blobCalls.dels.length = 0;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("an anonymous caller is refused and nothing is put, listed or deleted", async () => {
    const t = convexTest(schema, modules);
    const result = await t.action(api.adapters.gcs.uploadProfilePhoto, { imageBase64 });
    expect(result.success).toBe(false);
    expect(blobCalls).toEqual({ puts: [], lists: [], dels: [] });
  });

  test("a signed-in caller lists only their own profile-photos prefix", async () => {
    const t = convexTest(schema, modules);
    const result = await t
      .withIdentity({ subject: "user_neo810" })
      .action(api.adapters.gcs.uploadProfilePhoto, { imageBase64 });
    expect(result.success).toBe(true);
    expect(blobCalls.puts).toEqual(["profile-photos/user_neo810/profile-photo.png"]);
    expect(blobCalls.lists.length).toBeGreaterThan(0);
    expect(blobCalls.lists.every((p) => p === "profile-photos/user_neo810/")).toBe(true);
  });

  test("an anonymous QR-logo upload is refused and nothing is put, listed or deleted", async () => {
    const t = convexTest(schema, modules);
    const result = await t.action(api.adapters.gcs.uploadProfilePhoto, { imageBase64, kind: "qrLogo" });
    expect(result.success).toBe(false);
    expect(blobCalls).toEqual({ puts: [], lists: [], dels: [] });
  });

  test("a signed-in QR-logo upload lists only their own qr-logos prefix, never profile-photos", async () => {
    const t = convexTest(schema, modules);
    const result = await t
      .withIdentity({ subject: "user_neo810" })
      .action(api.adapters.gcs.uploadProfilePhoto, { imageBase64, kind: "qrLogo" });
    expect(result.success).toBe(true);
    expect(blobCalls.puts).toEqual(["qr-logos/user_neo810/qr-logo.png"]);
    expect(blobCalls.lists.length).toBeGreaterThan(0);
    expect(blobCalls.lists.every((p) => p === "qr-logos/user_neo810/")).toBe(true);
  });

  test("a photo upload never lists qr-logos", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity({ subject: "user_neo810" }).action(api.adapters.gcs.uploadProfilePhoto, { imageBase64, kind: "photo" });
    expect(blobCalls.lists.some((p) => p?.startsWith("qr-logos/"))).toBe(false);
  });
});

describe("NEO-831: the buyer's side of an in-person sale is public by intent; the seller's side and the stickers are the signed-in owner's", () => {
  const TOKEN = "Zz9_-Yy8Xx7W";
  const CART = "cart0000000000000000aa";

  test("stickerOwner, stack, cartStatus and record answer an anonymous caller, and every miss is the same answer", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.inPersonSales.stickerOwner, { token: TOKEN })).resolves.toBeNull();
    await expect(t.query(api.inPersonSales.stack, { username: "nobody", tokens: [TOKEN] })).resolves.toEqual([
      { token: TOKEN, state: "gone" },
    ]);
    await expect(t.query(api.inPersonSales.cartStatus, { username: "nobody", cartId: CART })).resolves.toBe("gone");
    await expect(
      t.mutation(api.inPersonSales.record, {
        username: "nobody",
        cartId: CART,
        lines: [{ token: TOKEN, quantity: 1 }],
        method: "cash",
        expectedListCents: 100,
      }),
    ).resolves.toEqual({ state: "refused", reason: "gone" });
    expect(await t.run((ctx) => ctx.db.query("marketplaceSales").collect())).toEqual([]);
  });

  test("pending, confirm, cancel and saleStickers.mint reject an anonymous caller and write nothing", async () => {
    const t = convexTest(schema, modules);
    const saleId = await t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: "someone",
        platform: "inPerson",
        orderId: CART,
        orderNo: "CART00",
        orderDate: 1,
        status: "PENDING",
        totals: {},
        items: [],
        inPerson: { method: "cash", listCents: 100, expiresAt: Date.now() + 60_000 },
        firstSeenAt: 1,
        lastUpdated: 1,
      }),
    );
    await expect(t.query(api.inPersonSales.pending, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.query(api.inPersonSales.pending, { withGone: true })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.inPersonSales.confirm, { saleId, expectedLastUpdated: 1 })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.inPersonSales.cancel, { saleId })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.saleStickers.mint, { copyIds: [] })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.saleStickers.mint, { copyIds: [], applyMinimum: true })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.userProfile.setMinStickerPrice, { cents: 100 })).rejects.toThrow(/Not authenticated/);
    expect(await t.query(api.userProfile.getMinStickerPrice, {})).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(saleId)))?.status).toBe("PENDING");
    expect(await t.run((ctx) => ctx.db.query("saleStickers").collect())).toEqual([]);
  });

  test("a signed-in stranger cannot confirm or cancel another seller's sale", async () => {
    const t = convexTest(schema, modules);
    const saleId = await t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: "someone",
        platform: "inPerson",
        orderId: CART,
        orderNo: "CART00",
        orderDate: 1,
        status: "PENDING",
        totals: {},
        items: [],
        inPerson: { method: "cash", listCents: 100, expiresAt: Date.now() + 60_000 },
        firstSeenAt: 1,
        lastUpdated: 1,
      }),
    );
    const me = t.withIdentity(SIGNED_IN);
    await expect(me.mutation(api.inPersonSales.confirm, { saleId, expectedLastUpdated: 1 })).resolves.toMatchObject({ result: "gone" });
    await expect(me.mutation(api.inPersonSales.cancel, { saleId })).resolves.toEqual({ result: "gone" });
    expect((await t.run((ctx) => ctx.db.get(saleId)))?.status).toBe("PENDING");
  });

  test("inPersonSales.ts exports exactly the pinned functions; the owner's resolve the caller before any read; expire is internal", () => {
    const src = readFileSync(join(__dirname, "inPersonSales.ts"), "utf8");
    const exported = [...src.matchAll(/export const (\w+) = (query|mutation|action|internalQuery|internalMutation|internalAction)\(/g)].map(
      (m) => `${m[1]}:${m[2]}`,
    );
    expect(exported.sort()).toEqual(
      [
        "stickerOwner:query",
        "stack:query",
        "cartStatus:query",
        "record:mutation",
        "pending:query",
        "confirm:mutation",
        "cancel:mutation",
        "expire:internalMutation",
      ].sort(),
    );
    for (const fn of ["pending", "confirm", "cancel"]) {
      const handler = src.indexOf("handler: async (ctx", src.indexOf(`export const ${fn} = `));
      const body = src.slice(handler);
      const gateAt = body.indexOf("await requireSignedIn(ctx)");
      expect(gateAt, fn).toBeGreaterThan(-1);
      expect(body.slice(0, gateAt), fn).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    }
    const mint = readFileSync(join(__dirname, "saleStickers.ts"), "utf8");
    const mintBody = mint.slice(mint.indexOf("handler: async (ctx", mint.indexOf("export const mint = ")));
    expect(mintBody.slice(0, mintBody.indexOf("await requireSignedIn(ctx)"))).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
  });
});

/**
 * NEO-862 — `tidyCards.linkSetPicks` is the one public door. Its two helpers take
 * the set and its picks as arguments (the action's own scan proves them), so a
 * public export would let a caller write any pick: they must stay internal.
 */
describe("NEO-862: the set-pick helpers are internal, never public", () => {
  const src = () => readFileSync(join(__dirname, "tidyCards.ts"), "utf8");

  test.each([
    ["linkSetPicksPage", "internalMutation"],
    ["setPickWaitingNames", "internalQuery"],
  ])("%s is declared %s (it trusts its arguments)", (fn, keyword) => {
    expect(src()).toContain(`export const ${fn} = ${keyword}({`);
  });

  test.each([
    ["linkSetPicksPage", "mutation"],
    ["setPickWaitingNames", "query"],
  ])("%s is not also exported as a public %s", (fn, keyword) => {
    expect(src()).not.toMatch(new RegExp(`export const ${fn} = ${keyword}\\(`));
  });

  test("linkSetPicks itself is a public action", () => {
    expect(src()).toContain("export const linkSetPicks = action({");
  });
});

/**
 * NEO-906 — `tidyAttention.leafAttention` is an operator read (`requireAdmin`
 * before any read), subscribed by the Set Up rows and callable by the native
 * clients. Behaviour is pinned in `tidyAttention.test.ts`.
 */
describe("NEO-906: tidyAttention.leafAttention is admin-gated", () => {
  test("it is a public query and calls requireAdmin before any read", () => {
    const src = readFileSync(join(__dirname, "tidyAttention.ts"), "utf8");
    expect(src).toContain("export const leafAttention = query({");
    const body = src.slice(src.indexOf("export const leafAttention ="));
    const guard = body.indexOf("await requireAdmin(ctx)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf("leafAttentionOf(ctx"));
  });

  test("an anonymous call is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.query(api.tidyAttention.leafAttention, { leafId: id })).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(
      t.withIdentity(SIGNED_IN).query(api.tidyAttention.leafAttention, { leafId: id, live: true, cards: true }),
    ).rejects.toThrow(/admin access required/i);
  });
});

/**
 * NEO-906 (1b) — the open pass on the server. `runLeaf` and `runSet` are operator
 * actions (`requireAdmin` before any read or write); the `*As` functions and the
 * wrappers the pass calls take a user id from the server, so they are internal.
 * Behaviour is pinned in `tidyOpenPass.server.test.ts`.
 */
describe("NEO-906: tidyOpenPass.runLeaf and runSet are admin-gated", () => {
  const src = () => readFileSync(join(__dirname, "tidyOpenPass.ts"), "utf8");

  test.each([
    ["runLeaf", "runLeafPass(ctx"],
    ["runSet", "runSetPass(ctx"],
  ])("%s is a public action and calls requireAdmin before any work", (fn, work) => {
    expect(src()).toContain(`export const ${fn} = action({`);
    const body = src().slice(src().indexOf(`export const ${fn} = action(`));
    const guard = body.indexOf("await requireAdmin(ctx)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf(work));
  });

  test.each(["runLeafAs", "runSetAs", "passStart", "passRows", "setLeaves"])(
    "%s trusts its arguments, so it is internal",
    (fn) => {
      expect(src()).toMatch(new RegExp(`export const ${fn} = internal(Action|Query)\\({`));
      expect(src()).not.toMatch(new RegExp(`export const ${fn} = (action|query|mutation)\\(`));
    },
  );

  test.each([
    ["tidyCards.ts", "linkOnOpenCardsAs"],
    ["tidyLookups.ts", "enqueueAs"],
  ])("%s: %s is internal", (file, fn) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = internalMutation({`);
    expect(src).not.toMatch(new RegExp(`export const ${fn} = mutation\\(`));
  });

  test("an anonymous call to either action is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.action(api.tidyOpenPass.runLeaf, { leafId: id })).rejects.toThrow(/not authenticated/i);
    await expect(t.action(api.tidyOpenPass.runSet, { setId: id })).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.withIdentity(SIGNED_IN).action(api.tidyOpenPass.runLeaf, { leafId: id })).rejects.toThrow(
      /admin access required/i,
    );
    await expect(t.withIdentity(SIGNED_IN).action(api.tidyOpenPass.runSet, { setId: id })).rejects.toThrow(
      /admin access required/i,
    );
  });

  test("the extracted bodies keep their gate in the public wrappers", () => {
    for (const [file, fn] of [
      ["tidyCards.ts", "linkSetPicks"],
      ["tidyCards.ts", "linkOnOpenCards"],
      ["tidyLookups.ts", "enqueue"],
      ["tidyLookups.ts", "nameLookup"],
      ["tidySettleTeamNames.ts", "settleTeamNames"],
      ["selectorOptions.ts", "tidyLeafFacts"],
    ]) {
      const source = readFileSync(join(__dirname, file), "utf8");
      const body = source.slice(source.indexOf(`export const ${fn} = `));
      const guard = body.indexOf("await requireAdmin(ctx)");
      expect(guard, `${file} ${fn}`).toBeGreaterThan(-1);
      // Within the wrapper's own handler: before the next top-level declaration.
      expect(guard, `${file} ${fn}`).toBeLessThan(body.indexOf("\n});"));
    }
  });
});

/**
 * NEO-906 (1c) — `tidyWorklist.setWorklist` is an operator action (`requireAdmin`
 * before any read), and everything it calls is internal. The two public queries
 * whose bodies it shares keep their own gates. Behaviour is pinned in
 * `tidyWorklist.test.ts`.
 */
describe("NEO-906: tidyWorklist.setWorklist is admin-gated", () => {
  const src = () => readFileSync(join(__dirname, "tidyWorklist.ts"), "utf8");

  test("setWorklist is a public action and calls requireAdmin before any work", () => {
    expect(src()).toContain("export const setWorklist = action({");
    const body = src().slice(src().indexOf("export const setWorklist = action("));
    const guard = body.indexOf("await requireAdmin(ctx)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf("setWorklistPass(ctx"));
  });

  test.each([
    ["setWorklistAs", "internalAction"],
    ["worklistLeafPage", "internalQuery"],
    ["worklistGapCards", "internalQuery"],
    ["worklistLeafCounts", "internalQuery"],
    ["worklistLabels", "internalQuery"],
    ["worklistBuild", "internalQuery"],
    ["worklistNames", "internalQuery"],
    ["worklistNameEvidence", "internalQuery"],
    ["worklistTeamEvidence", "internalQuery"],
  ])("%s trusts its arguments, so it is internal", (fn, kind) => {
    expect(src()).toContain(`export const ${fn} = ${kind}({`);
    expect(src()).not.toMatch(new RegExp(`export const ${fn} = (action|query|mutation)\\(`));
  });

  test("the public queries whose bodies the worklist shares keep their gates", () => {
    for (const [file, fn, gate] of [
      ["cardChecklist.ts", "teamSuggestionsForPreview", "await requireAdmin(ctx)"],
      ["teams.ts", "erasByNameAndSport", "await getCurrentUserId(ctx)"],
    ]) {
      const source = readFileSync(join(__dirname, file), "utf8");
      const body = source.slice(source.indexOf(`export const ${fn} = query(`));
      const guard = body.indexOf(gate);
      expect(guard, `${file} ${fn}`).toBeGreaterThan(-1);
      expect(guard, `${file} ${fn}`).toBeLessThan(body.indexOf("Impl(ctx"));
    }
  });

  test("an anonymous call is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.action(api.tidyWorklist.setWorklist, { setId: id })).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.withIdentity(SIGNED_IN).action(api.tidyWorklist.setWorklist, { setId: id })).rejects.toThrow(
      /admin access required/i,
    );
  });
});

/**
 * NEO-924 — `tidyAnswers.answer` is an operator action (`requireAdmin` before any
 * work), and everything it calls is internal. Behaviour is pinned in
 * `tidyAnswers*.test.ts`.
 */
describe("NEO-924: tidyAnswers.answer is admin-gated", () => {
  const src = () => readFileSync(join(__dirname, "tidyAnswers.ts"), "utf8");

  test("answer is a public action and calls requireAdmin before any work", () => {
    expect(src()).toContain("export const answer = action({");
    const body = src().slice(src().indexOf("export const answer = action("));
    const guard = body.indexOf("await requireAdmin(ctx)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf("answerPass(ctx"));
  });

  test.each([
    ["answerAs", "internalAction"],
    ["applyAnswerPage", "internalMutation"],
    ["answerNameLookup", "internalQuery"],
    ["answerCardLeaf", "internalQuery"],
  ])("%s trusts its arguments, so it is internal", (fn, kind) => {
    expect(src()).toContain(`export const ${fn} = ${kind}({`);
    expect(src()).not.toMatch(new RegExp(`export const ${fn} = (action|query|mutation)\\(`));
  });

  test("an anonymous call is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.action(api.tidyAnswers.answer, { setId: id, answers: [] })).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(t.withIdentity(SIGNED_IN).action(api.tidyAnswers.answer, { setId: id, answers: [] })).rejects.toThrow(
      /admin access required/i,
    );
  });
});

/**
 * NEO-928 — `mcpAccess.whoami`, the one public query the MCP server calls on
 * `tools/list` to hide its tools from a signed-in non-admin. It decides nothing:
 * it reads no table, answers only the caller's own role, and every tool still
 * calls `requireAdmin` in the function it runs. Open to anyone, so a signed-out
 * or non-admin call answers `false` rather than throwing.
 */
describe("NEO-928: mcpAccess.whoami answers only the caller's own role", () => {
  test("it reads no table and calls no other function", () => {
    const src = readFileSync(join(__dirname, "mcpAccess.ts"), "utf8");
    expect(src).toContain("export const whoami = query({");
    const body = src.slice(src.indexOf("export const whoami = query("));
    expect(body).not.toContain("ctx.db");
    expect(body).not.toContain("ctx.run");
  });

  test("signed out and signed in without a role are not admins; an admin is", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(api.mcpAccess.whoami, {})).toEqual({ isAdmin: false });
    expect(await t.withIdentity(SIGNED_IN).query(api.mcpAccess.whoami, {})).toEqual({ isAdmin: false });
    expect(await t.withIdentity(ADMIN).query(api.mcpAccess.whoami, {})).toEqual({ isAdmin: true });
    expect(
      await t.withIdentity({ subject: "root", role: "superadmin" }).query(api.mcpAccess.whoami, {}),
    ).toEqual({ isAdmin: true });
  });
});

/**
 * NEO-972 — the two reads behind "Build sets with AI": the connector's address and
 * the set-builder skill. Admins only, both of them; neither reads a table.
 */
describe("NEO-972: mcpAccess.connectorAddress and setBuilderSkill are admin only", () => {
  const CALLS: Array<[string, (t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["connectorAddress", (t) => t.query(api.mcpAccess.connectorAddress, {})],
    ["setBuilderSkill", (t) => t.query(api.mcpAccess.setBuilderSkill, {})],
    [
      "setBuilderSkill with a file",
      (t) => t.query(api.mcpAccess.setBuilderSkill, { file: "references/titles-and-captions.md" }),
    ],
  ];

  test.each(CALLS)("%s", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t)).rejects.toThrow(/Not authenticated/);
    await expect(call(t.withIdentity(SIGNED_IN))).rejects.toThrow(/Admin access required/);
    await call(t.withIdentity(ADMIN));
  });
});

/**
 * NEO-928 — the MCP's six set-building tools call these public functions as the
 * signed-in admin; the gate is theirs, not the MCP layer's. `search`, `list` and
 * `leagues.list` are signed-in reads (empty when signed out); the three actions
 * are `requireAdmin` (pinned in the NEO-906 and NEO-924 blocks above). Nothing in
 * `convex/mcp/` may call a `*As` internal function.
 *
 * NEO-1185 adds `session.ts`'s four writes to its own session table
 * (`mcpSessions`): plumbing for the session a tool runs under, not a tool's read
 * or write, and the user id they take is the verified caller's.
 */
describe("NEO-928: the MCP layer calls only public functions", () => {
  test("no file under convex/mcp/ reaches an internal or *As function", () => {
    for (const file of [
      "registry.ts",
      "server.ts",
      "session.ts",
      "auth.ts",
      "limits.ts",
      "reporting.ts",
    ]) {
      const src = readFileSync(join(__dirname, "mcp", file), "utf8");
      // The two internal hand-offs the MCP schedules: usage (PostHog) and the
      // activity reports to Clerk (no caller data, no secret in their arguments).
      // And session.ts alone may keep the caller's session (NEO-1185).
      const sessionStore = file === "session.ts" ? "|mcpSessions\\.(?:claim|store|release|forget)" : "";
      expect(src, file).not.toMatch(
        new RegExp(`internal\\.(?!(?:posthog\\.captureEvent|mcpReport\\.send${sessionStore})\\b)`),
      );
      expect(src, file).not.toMatch(/\b\w+As\b\s*[,)]/);
    }
  });

  test("the tools' own public functions keep their gates", () => {
    const gate = (file: string, decl: string, check: string) => {
      const src = readFileSync(join(__dirname, file), "utf8");
      const body = src.slice(src.indexOf(decl));
      expect(body.indexOf(check), `${file} ${decl}`).toBeGreaterThan(-1);
    };
    gate("players.ts", "export const search = query(", "getCurrentUserId(ctx)");
    gate("teams.ts", "export const search = query(", "getCurrentUserId(ctx)");
    gate("leagues.ts", "export const list = query(", "getCurrentUserId(ctx)");
  });
});

describe("NEO-939: reference scans are the admins' to see and stop; the rest is internal", () => {
  const firstPage = { numItems: 1, cursor: null };
  const CALLS: Array<[string, (t: ReturnType<typeof convexTest>, id: Id<"selectorOptions">) => Promise<unknown>]> = [
    [
      "matchReferences.listChecklistReferences",
      (t, id) => t.query(api.matchReferences.listChecklistReferences, { checklistId: id, paginationOpts: firstPage }),
    ],
    [
      "matchReferences.checklistReferenceSummary",
      (t, id) => t.query(api.matchReferences.checklistReferenceSummary, { checklistId: id }),
    ],
    [
      "matchReferences.stopChecklistReferences",
      (t, id) => t.mutation(api.matchReferences.stopChecklistReferences, { checklistId: id }),
    ],
    [
      "matchReferences.resumeChecklistReferences",
      (t, id) => t.mutation(api.matchReferences.resumeChecklistReferences, { checklistId: id }),
    ],
  ];

  test.each(CALLS)("%s is admin only", async (_name, call) => {
    const t = convexTest(schema, modules);
    const id = await seedSport(t);
    await expect(call(t, id)).rejects.toThrow(/Not authenticated/);
    await expect(call(t.withIdentity(SIGNED_IN), id)).rejects.toThrow(/Admin access required/);
    await call(t.withIdentity(ADMIN), id);
  });

  // The writer's tails, the byte readers and the operator walks take ids or storage keys: never a client's.
  test.each([
    ["stockReferences.ts", "topUpBaseSample", "internalMutation"],
    ["stockReferences.ts", "followStockPhotoMoves", "internalMutation"],
    ["stockReferences.ts", "stockBorderTarget", "internalQuery"],
    ["stockReferences.ts", "saveStockBorder", "internalMutation"],
    ["matchReferences.ts", "backfillStockReferencesPage", "internalMutation"],
    ["matchReferences.ts", "verifyStockReferencesPage", "internalQuery"],
    ["matchReferences.ts", "verifyStockReferences", "internalAction"],
    ["matchReferenceReads.ts", "referencesForCheck", "internalQuery"],
    ["matchReferenceReads.ts", "baseBorders", "internalQuery"],
    ["matchReferenceActions.ts", "computeStockReferenceBorders", "internalAction"],
    ["matchReferenceActions.ts", "backfillStockReferences", "internalAction"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });
});

describe("NEO-939: a scanned pair's check is internal; the wide-pick switch tells a stranger nothing", () => {
  test("widePicksAvailable answers an anonymous caller false, whatever the deployment", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("INTAKE_WIDE_PICKS_ENABLED", "true");
    expect(await t.query(api.intakeIdentify.widePicksAvailable, {})).toBe(false);
    expect(await t.withIdentity(SIGNED_IN).query(api.intakeIdentify.widePicksAvailable, {})).toBe(true);
    vi.unstubAllEnvs();
  });

  // Scheduled work has no caller, so none of it may be a client's to call.
  test.each([
    ["intakeIdentify.ts", "saveRead", "internalMutation"],
    ["intakeIdentify.ts", "startVersionCheck", "internalMutation"],
    ["intakeIdentify.ts", "passToSonnet", "internalMutation"],
    ["intakeIdentify.ts", "commitVerdict", "internalMutation"],
    ["intakeIdentify.ts", "failStep", "internalMutation"],
    ["intakeIdentify.ts", "expireIntakeChecks", "internalMutation"],
    ["intakeIdentifyReads.ts", "checkContext", "internalQuery"],
    ["intakeIdentifyReads.ts", "findForCheck", "internalQuery"],
    ["intakeIdentifyReads.ts", "versionCheckInputs", "internalQuery"],
    ["intakeIdentifyActions.ts", "readPair", "internalAction"],
    ["intakeIdentifyActions.ts", "checkHaiku", "internalAction"],
    ["intakeIdentifyActions.ts", "checkSonnet", "internalAction"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });
});

describe("NEO-939: the wide run's panels are signed-in, and answer a stranger with nothing", () => {
  test("every panel read gives an anonymous caller an empty page", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: "someone",
        kind: "box",
        name: "B",
        lastUpdated: 0,
      });
      return await ctx.db.insert("intakeRuns", {
        userId: "someone",
        jobId: "job-y",
        homeId,
        scope: { kind: "any" },
        createdAt: 0,
        lastActivityAt: 0,
      });
    });
    const paginationOpts = { numItems: 10, cursor: null };
    const gone = { page: [], isDone: true, continueCursor: "", state: "gone" };
    expect(await t.query(api.intakeChecklistPanel.stockChecklists, { runId, paginationOpts })).toEqual(gone);
    expect(
      await t.query(api.intakeChecklistPanel.stockSectionCards, { runId, variantId: "x", paginationOpts }),
    ).toEqual(gone);
    expect(await t.query(api.intakeChecklistPanel.savedRunCards, { runId, paginationOpts })).toEqual(gone);
    expect(await t.query(api.intakeChecklistPanel.runCommonPrices, { runId, paginationOpts })).toEqual(gone);
    // A later page skips the home read, never the caller's own run.
    const later = { numItems: 10, cursor: "x" };
    expect(await t.query(api.intakeChecklistPanel.runCommonPrices, { runId, paginationOpts: later })).toEqual(gone);
    // NEO-1098: one checklist's line, whatever id is asked for.
    expect(await t.query(api.intakeChecklistPanel.checklistCommonPrice, { variantId: "x" })).toBeNull();
    // The one-item refreshes.
    expect(await t.query(api.intakeChecklistPanel.stockChecklist, { runId, variantId: "x" })).toEqual({
      state: "gone",
      entry: null,
    });
    expect(await t.query(api.intakeChecklistPanel.stockCard, { runId, cardId: "x" })).toEqual({
      state: "gone",
      row: null,
    });
    const pairId = await t.run((ctx) =>
      ctx.db.insert("placeholderPairs", {
        jobId: "job-y",
        userId: "someone",
        frontIndex: 0,
        backIndex: 1,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      }),
    );
    expect(await t.query(api.intakeChecklistPanel.savedRunCard, { runId, pairId })).toEqual({
      state: "gone",
      row: null,
    });
  });
});

describe("NEO-939: the card find index and the test recordings", () => {
  // The index's upkeep, backfill and verify take ids and cursors: never a client's.
  test.each([
    ["cardMatchKeys.ts", "resyncCardMatchKeys", "internalMutation"],
    ["cardMatchKeys.ts", "backfillCardMatchKeysPage", "internalMutation"],
    ["cardMatchKeys.ts", "backfillCardMatchKeys", "internalAction"],
    ["cardMatchKeys.ts", "verifyCardMatchKeyCardsPage", "internalQuery"],
    ["cardMatchKeys.ts", "verifyCardMatchKeyRowsPage", "internalQuery"],
    ["cardMatchKeys.ts", "verifyCardMatchKeys", "internalAction"],
    ["testing.ts", "intakeRecordingIdFor", "internalQuery"],
  ])("%s :: %s is declared %s", (file, fn, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    expect(src).toContain(`export const ${fn} = ${kind}({`);
  });

  describe("testing.storeMyTestIntakeRecording is locked like the other testing seeds", () => {
    const recording = { read: { names: [], border: [] } };
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    test("refuses an anonymous caller", async () => {
      vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
      const t = convexTest(schema, modules);
      await expect(t.action(api.testing.storeMyTestIntakeRecording, { recording })).rejects.toThrow(
        /Not authenticated/,
      );
    });

    test("throws when TESTING_RESET_SECRET is unset", async () => {
      vi.stubEnv("TESTING_RESET_SECRET", "");
      const t = convexTest(schema, modules);
      await expect(
        t.withIdentity(SIGNED_IN).action(api.testing.storeMyTestIntakeRecording, { recording }),
      ).rejects.toThrow(/not enabled on this deployment/);
    });
  });
});

/**
 * NEO-976 — sharing photos. Reads answer only the caller (signed out: null and
 * false), the write needs a signed-in caller, the operator's setter is
 * internal, and the testing helper is closed off a testing deployment.
 */
describe("NEO-976: the sharing choice is the signed-in collector's own", () => {
  test("signed out reads nothing and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", { ownerId: "user", kind: "box", name: "Box", lastUpdated: 0 });
      return await ctx.db.insert("intakeRuns", { userId: "user", jobId: "j", homeId, createdAt: 0, lastActivityAt: 0 });
    });
    expect(await t.query(api.stockPhotoConsent.get, {})).toBeNull();
    expect(await t.query(api.stockPhotoConsent.askForRun, { runId })).toBe(false);
    await expect(t.mutation(api.stockPhotoConsent.set, { allowed: true })).rejects.toThrow(/Not authenticated/);
    expect(await t.run((ctx) => ctx.db.query("userProfiles").collect())).toEqual([]);
  });

  test("the operator's setter and the offers are internal", () => {
    const consent = readFileSync(join(__dirname, "stockPhotoConsent.ts"), "utf8");
    expect(consent).toContain("export const setForOwner = internalMutation({");
    expect(consent).toContain("export const continueDropShares = internalMutation({");
    const offers = readFileSync(join(__dirname, "stockPhotoOffers.ts"), "utf8");
    expect(offers).not.toMatch(/export const \w+ = (query|mutation|action)\(/);
  });

  test("testing.clearMyTestStockPhotoConsent: testing deployments only, signed in", async () => {
    const saved = process.env.TESTING_RESET_SECRET;
    try {
      delete process.env.TESTING_RESET_SECRET;
      const prod = convexTest(schema, modules);
      await expect(
        prod.withIdentity(SIGNED_IN).mutation(api.testing.clearMyTestStockPhotoConsent, {}),
      ).rejects.toThrow(/not enabled/);
      process.env.TESTING_RESET_SECRET = "x";
      const dev = convexTest(schema, modules);
      await expect(dev.mutation(api.testing.clearMyTestStockPhotoConsent, {})).rejects.toThrow(/Not authenticated/);
    } finally {
      if (saved === undefined) delete process.env.TESTING_RESET_SECRET;
      else process.env.TESTING_RESET_SECRET = saved;
    }
  });
});

// NEO-1002 / NEO-1054 — reading back and correcting built cards. Behaviour:
// cardEdits.test.ts.
describe("NEO-1002: cardEdits is admin-gated", () => {
  const CALLS: Array<[string, (t: ReturnType<typeof convexTest>, setId: Id<"selectorOptions">) => Promise<unknown>]> = [
    ["cardEdits.list", (t, setId) => t.action(api.cardEdits.list, { setId })],
    [
      "cardEdits.edit",
      (t, setId) => t.action(api.cardEdits.edit, { setId, dryRun: false, edits: [{ cardIds: [], set: { rookie: true } }] }),
    ],
  ];
  const seedSet = (t: ReturnType<typeof convexTest>) =>
    t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Topps",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );

  test.each(CALLS)("%s rejects an anonymous caller", async (_name, call) => {
    const t = convexTest(schema, modules);
    await expect(call(t, await seedSet(t))).rejects.toThrow(/not authenticated/i);
  });

  test.each(CALLS)("%s rejects a signed-in non-admin", async (_name, call) => {
    const t = convexTest(schema, modules);
    const setId = await seedSet(t);
    await expect(call(t.withIdentity({ subject: "member", role: "member" }) as never, setId)).rejects.toThrow(
      /admin access required/i,
    );
  });

  test("each calls the admin gate before any read or write", () => {
    const src = readFileSync(join(__dirname, "cardEdits.ts"), "utf8");
    for (const name of ["list", "edit"]) {
      const body = src.slice(src.indexOf(`export const ${name} = action(`));
      const handler = body.slice(body.indexOf("handler: async (ctx"));
      const gateAt = handler.indexOf("await requireAdmin(ctx)");
      expect(gateAt, name).toBeGreaterThan(-1);
      expect(handler.slice(0, gateAt), name).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    }
    for (const name of ["listPage", "editPlan", "carryCandidates", "carryPage", "swapPage", "unitLabel"]) {
      expect(src).toContain(`export const ${name} = internalQuery({`);
    }
    expect(src).toContain("export const editPage = internalMutation({");
  });
});
