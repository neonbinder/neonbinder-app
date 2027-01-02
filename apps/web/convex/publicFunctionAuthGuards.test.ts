/**
 * NEO-202 — the identity guard on public Convex functions.
 *
 * ## The defect
 *
 * `selectorOptions.fetchCardChecklist` was a public `action` with no identity
 * check, in a file where 41 sibling functions call `requireAdmin`. Its handler
 * derived the candidate batch's owner as `(await getCurrentUserId(ctx)) ??
 * "unknown"` — a fallback whose only reason to exist is a caller that might be
 * anonymous, which is precisely the state that should have been impossible.
 *
 * Unauthenticated, the action was already a marketplace-credential abuse
 * primitive: it performs authenticated fetches against BuySportsCards and
 * SportLots with OUR stored session credentials, from OUR Cloud Run egress IP,
 * driven by one `selectorOptions` document id. That much predates this branch.
 *
 * What did NOT predate it is `checklistCandidates`, added on this branch, which
 * turned the same unauthenticated call into a ~900-row-per-call WRITE. That is
 * the escalation these tests pin.
 *
 * ## Why the tests are shaped this way
 *
 * A test that only asserts "it throws" would still pass if the guard moved
 * INSIDE the handler's `try`, where the catch converts every throw into
 * `{ success: false, message }` — the call would be refused, but so would a
 * marketplace outage, and the two would be indistinguishable. So the rejection
 * is asserted as a rejected promise, and separately the candidate table is
 * asserted empty, because "did not write" is the property that actually
 * matters and it holds independently of how the refusal is reported.
 *
 * The last block is a REGRESSION guard in the opposite direction: two queries
 * in `publicProfile.ts` are anonymous-callable by intent, and a future sweep
 * that blanket-applies a guard would silently break the only feature the
 * landing page markets. They are pinned as callable-while-anonymous so that
 * breakage is loud.
 *
 * ## NEO-212
 *
 * The same two shapes, applied to the ten public functions the entity review
 * wizard and the Player Management page added (the wizard's have since been
 * removed: NEO-645). This file is hand-maintained —
 * nothing enumerates the API, so a new public function is recorded here as
 * part of writing it, and the NEO-212 audit's INFO finding was that ten had
 * not been.
 *
 * `convex/publicFunctionAuth.test.ts` pins WHICH gate each of the ten carries.
 * This file pins the two properties that survive however the refusal is
 * reported: a refused write persisted nothing, and an admin-gated read still
 * does not ship an audit field to the client. Admin-gating is not a licence to
 * leak `createdByUserId` / `skippedByUserId` — the returns validator is what
 * enforces the omission, and the validator is public.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addCopy, cartId, SELLER, seedInPersonWorld, SELLER_USERNAME, stickerFor } from "../lib/testing/in-person-world";
import { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { syncPlayerAliases } from "./players";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { scheduledUsageEvents, usageEventEnvOff, usageEventEnvOn } from "../lib/testing/usage-events";

// NEO-315: the placeholder download mints sign with a storage client. A fake one
// records every probe and signature so "refused" can be asserted as "touched
// nothing". Same shape as adapters.placeholderUploads.test.ts.
const existingObjects = new Set<string>();
const signedUrlCalls: string[] = [];
const existsProbes: string[] = [];

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(
      private bucketName: string,
      private fileName: string,
    ) {}
    async exists() {
      existsProbes.push(this.fileName);
      return [existingObjects.has(this.fileName)];
    }
    async getSignedUrl() {
      signedUrlCalls.push(this.fileName);
      return [`https://storage.googleapis.com/${this.bucketName}/${this.fileName}?x-goog-signature=fake`];
    }
  }
  class FakeBucket {
    constructor(private name: string) {}
    file(fileName: string) {
      return new FakeFile(this.name, fileName);
    }
  }
  class FakeStorage {
    bucket(name: string) {
      return new FakeBucket(name);
    }
  }
  return { Storage: FakeStorage };
});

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

// convex-test v0.0.53 with Vitest uses import.meta.glob to discover modules.
const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo202",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo202",
  role: "admin",
};

// Signed in, but no admin role. The distinction matters: `fetchCardChecklist`
// drives the admin-only global taxonomy, so signed-in alone is NOT enough.
const MEMBER = {
  subject: "member_neo202",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|member_neo202",
  role: "member",
};

async function seedSport(
  t: ReturnType<typeof convexTest>,
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: {
        skuCode: "BB",
        league: "MLB",
        espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
        wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
      },
      platformData: {},
      // Custom so the handler's marketplace branch is never reached even if the
      // guard were absent — the test must not make real BSC/SportLots calls to
      // prove the guard works. An unguarded build still reaches the candidate
      // write, which is what the row-count assertion inspects.
      isCustom: true,
      children: [],
      lastUpdated: Date.now(),
    }),
  );
}

describe("NEO-202 — fetchCardChecklist requires an admin identity", () => {
  test("rejects an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    const selectorOptionId = await seedSport(t);

    await expect(
      t.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId }),
    ).rejects.toThrow(/not authenticated/i);
  });

  test("rejects a signed-in caller who is not an admin", async () => {
    const t = convexTest(schema, modules);
    const selectorOptionId = await seedSport(t);

    await expect(
      t
        .withIdentity(MEMBER)
        .action(api.selectorOptions.fetchCardChecklist, { selectorOptionId }),
    ).rejects.toThrow(/admin access required/i);
  });

  test("an anonymous call writes no checklistCandidates rows", async () => {
    // The NEO-195 escalation, stated directly. Before the guard this action was
    // an unauthenticated bulk-insert primitive; the refusal is only meaningful
    // if nothing was persisted on the way to it.
    const t = convexTest(schema, modules);
    const selectorOptionId = await seedSport(t);

    await expect(
      t.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId }),
    ).rejects.toThrow();

    const rows = await t.run(async (ctx) =>
      ctx.db.query("checklistCandidates").collect(),
    );
    expect(rows).toHaveLength(0);
  });

  test("no candidate batch is ever owned by the literal 'unknown' user", async () => {
    // The removed `?? "unknown"` fallback did not merely paper over the missing
    // guard — it was itself a bug. `startCandidateBatch` clears prior rows
    // scoped to (selectorOption, createdByUserId), so every anonymous run
    // shared one owner and deleted the previous one's work. Pinning the
    // sentinel out of the schema keeps a future defensive `?? "..."` from
    // quietly reintroducing a shared owner.
    const t = convexTest(schema, modules);
    const selectorOptionId = await seedSport(t);

    const result = await t
      .withIdentity(ADMIN)
      .action(api.selectorOptions.fetchCardChecklist, { selectorOptionId });
    expect(result.success).toBe(true);

    const owners = await t.run(async (ctx) =>
      (await ctx.db.query("checklistCandidates").collect()).map(
        (r) => r.createdByUserId,
      ),
    );
    expect(owners).not.toContain("unknown");
  });
});

describe("NEO-202 — players.getManyByIds requires a signed-in caller", () => {
  async function seedPlayer(t: ReturnType<typeof convexTest>) {
    const sportId = await seedSport(t);
    const playerId = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Ronald Acuna Jr",
        nameNormalized: "acuna jr ronald",
        sportId,
        createdByUserId: ADMIN.subject,
        lastUpdated: Date.now(),
      }),
    );
    return playerId;
  }

  test("rejects an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    const playerId = await seedPlayer(t);

    await expect(
      t.query(api.players.getManyByIds, { ids: [playerId] }),
    ).rejects.toThrow(/not authenticated/i);
  });

  test("still resolves rows for a signed-in non-admin, and omits createdByUserId", async () => {
    // Signed-in, not admin, on purpose: `players` is reference data and the
    // guard chosen was `requireSignedIn`. If someone later upgrades this to
    // `requireAdmin`, PlayerPicker breaks for every non-admin and this test is
    // what says so.
    const t = convexTest(schema, modules);
    const playerId = await seedPlayer(t);

    const rows = await t
      .withIdentity(MEMBER)
      .query(api.players.getManyByIds, { ids: [playerId] });

    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Ronald Acuna Jr");
    expect(rows[0]).not.toHaveProperty("createdByUserId");
  });
});

describe("NEO-220 — players.findOrCreate is admin-gated, and a refusal writes nothing", () => {
  /**
   * The "did not write" half, the property this file exists to pin. NEO-220
   * raised this mutation from signed-in to admin because its insert branch now
   * schedules pooled Wikidata enrichment; `publicFunctionAuth.test.ts` records
   * WHICH gate it carries, and this records that a refused call left the
   * globally-shared `players` table — and the scheduler — untouched.
   *
   * A signed-in non-admin is the interesting caller, not an anonymous one:
   * sign-up is open, so that is the identity an attacker actually has.
   */
  test("a signed-in non-admin is refused and creates no player row", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await expect(
      t
        .withIdentity(MEMBER)
        .mutation(api.players.findOrCreate, { name: "Shohei Ohtani", sportId }),
    ).rejects.toThrow(/Admin access required/);

    const rows = await t.run(async (ctx) => ctx.db.query("players").collect());
    expect(rows).toHaveLength(0);
  });

  test("an anonymous caller is refused and creates no player row", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await expect(
      t.mutation(api.players.findOrCreate, { name: "Shohei Ohtani", sportId }),
    ).rejects.toThrow(/not authenticated/i);

    const rows = await t.run(async (ctx) => ctx.db.query("players").collect());
    expect(rows).toHaveLength(0);
  });

  test("an admin still creates the row — the gate is not a wholesale break", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    const id = await t
      .withIdentity(ADMIN)
      .mutation(api.players.findOrCreate, { name: "Shohei Ohtani", sportId });

    expect(id).toBeDefined();
    const rows = await t.run(async (ctx) => ctx.db.query("players").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Shohei Ohtani");

    // The one test in this block that actually INSERTS, so the only one that
    // schedules the creation-time enrichment. The two refusals above throw in
    // `requireAdmin`, before the insert, and schedule nothing. See
    // drain-scheduled.ts for why leaving it running would fail the job.
    await drainScheduled(t);
  });
});

describe("NEO-235 — players.getByIdParam is guarded, and stays a throw", () => {
  /**
   * The registry entry for the deep-link read. `convex/players.management.test.ts`
   * covers what it RESOLVES; this pins the one property that is easy to lose
   * here, because this function's whole point is answering `null` instead of
   * throwing: `null` is its answer for "no such player", so a signed-out caller
   * must get the throw rather than be quietly told the row is not there. If the
   * guard ever moved below the `normalizeId`, the refusal and the miss would
   * become the same response and nothing else in the suite would notice.
   */
  test("refuses an anonymous caller rather than answering null", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const playerId = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Ronald Acuna Jr",
        nameNormalized: "acuna jr ronald",
        sportId,
        createdByUserId: "clerk_some_operator",
        lastUpdated: Date.now(),
      }),
    );

    await expect(
      t.query(api.players.getByIdParam, { id: playerId }),
    ).rejects.toThrow(/not authenticated/i);

    // Signed-in, not admin: `players` is reference data, and every screen that
    // deep-links a player sits behind ProtectedLayout. The row comes back
    // without the audit field — the returns validator enforces it, and the
    // validator is public.
    const doc = await t
      .withIdentity(MEMBER)
      .query(api.players.getByIdParam, { id: playerId });
    expect(doc?.name).toBe("Ronald Acuna Jr");
    expect(doc).not.toHaveProperty("createdByUserId");
  });
});

describe("NEO-202 — the deliberately anonymous queries stay anonymous", () => {
  // Not an oversight and not a finding: reviewed under NEO-154, re-confirmed
  // here. Guarding either one would break signup and the /u/<username> buyer
  // page respectively. Pinned so a future sweep has to argue with a red test
  // rather than a comment.
  async function seedProfile(t: ReturnType<typeof convexTest>) {
    await t.run(async (ctx) =>
      ctx.db.insert("publicProfiles", {
        userId: "some_other_user",
        username: "cardshark",
        displayName: "Card Shark",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
  }

  test("checkUsernameAvailable answers an anonymous signup form", async () => {
    const t = convexTest(schema, modules);
    await seedProfile(t);

    expect(
      await t.query(api.publicProfile.checkUsernameAvailable, {
        username: "cardshark",
      }),
    ).toBe(false);
    expect(
      await t.query(api.publicProfile.checkUsernameAvailable, {
        username: "unclaimed",
      }),
    ).toBe(true);
  });

  test("getPublicProfileByUsername serves an anonymous buyer without leaking userId", async () => {
    const t = convexTest(schema, modules);
    await seedProfile(t);

    const profile = await t.query(
      api.publicProfile.getPublicProfileByUsername,
      { username: "cardshark" },
    );

    expect(profile?.username).toBe("cardshark");
    // The omission of `userId` is what makes anonymous exposure safe. If it
    // ever reappears in the returns validator, this fails.
    expect(profile).not.toHaveProperty("userId");
  });
});

// ---------------------------------------------------------------------------
// NEO-212 — the review wizard + Player Management surface
// ---------------------------------------------------------------------------

describe("NEO-212 — a refused write to shared reference data persists nothing", () => {
  test("players.createByAdmin refuses a non-admin without inserting a player", async () => {
    // `players` is globally shared: a row created here is visible to, and
    // reused by, every commit on every set. An ungated create is a write
    // primitive against reference data, not a per-user record.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await expect(
      t
        .withIdentity(MEMBER)
        .mutation(api.players.createByAdmin, { name: "Ghost Player", sportId }),
    ).rejects.toThrow(/admin access required/i);

    expect(await t.run(async (ctx) => ctx.db.query("players").collect())).toEqual([]);
  });
});

describe("NEO-212 — admin-gated reads still omit their audit fields", () => {
  test("players.listForManagement and players.nearMatches answer an admin without shipping createdByUserId", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Ronald Acuna Jr",
        nameNormalized: "acuna jr ronald",
        sportId,
        createdByUserId: "clerk_some_operator",
        lastUpdated: Date.now(),
      }),
    );
    const asAdmin = t.withIdentity(ADMIN);

    const listed = await asAdmin.query(api.players.listForManagement, {});
    expect(listed.players).toHaveLength(1);
    expect(listed.players[0]).not.toHaveProperty("createdByUserId");

    const near = await asAdmin.query(api.players.nearMatches, {
      name: "Ronald Acuna Jr",
      sportId,
    });
    expect(near).toHaveLength(1);
    expect(near[0]).not.toHaveProperty("createdByUserId");
  });
});

/**
 * NEO-335 — `cardChecklist.teamSuggestionsForPreview` is an admin read over
 * players' careers. `publicFunctionAuth.test.ts` pins its gate; this pins the
 * other half: what an admin is answered carries the team, never the player
 * row's audit column or the raw player row. NEO-639 lets one derived copy of
 * the career through, `stints`: dated stints only, at teams already checked
 * to be in the sport, capped, each entry exactly `{ teamId, fromYear, toYear? }`.
 * The row's own `teamYears` (and any field a stint entry might grow) never
 * reaches the wire.
 */
describe("NEO-335 — the wizard's team suggestions are an admin read with no audit field", () => {
  test("teamSuggestionsForPreview answers an admin without shipping the player row's createdByUserId", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const { teamId, playerId } = await t.run(async (ctx) => {
      const teamId = await ctx.db.insert("teams", {
        name: "Cincinnati Reds",
        nameNormalized: "cincinnati reds",
        sportId,
        lastUpdated: Date.now(),
      });
      const playerId = await ctx.db.insert("players", {
        name: "Johnny Bench",
        nameNormalized: "bench johnny",
        sportId,
        teamYears: [{ teamId, fromYear: 1967, toYear: 1983 }],
        createdByUserId: "clerk_some_operator",
        lastUpdated: Date.now(),
      });
      return { teamId, playerId };
    });

    const result = await t
      .withIdentity(ADMIN)
      .query(api.cardChecklist.teamSuggestionsForPreview, {
        selectorOptionId: sportId,
        players: [{ playerId }],
      });

    // Not vacuous: the read really answered with the player's team. NEO-335
    // Phase 2 (C2): the query runs on the sport node, so there is no set year
    // and no window — the team comes back as a candidate, not a pre-fill.
    expect(result.players[0].candidates.map((x) => x.teamId)).toEqual([teamId]);
    const wire = JSON.stringify(result);
    expect(wire).not.toContain("createdByUserId");
    expect(wire).not.toContain("clerk_some_operator");
    expect(wire).not.toContain("teamYears");
    // NEO-639 — the dated copy is allowed, and it is only these three keys:
    // a field added to a stint later has to come through this pin first.
    const stints = result.players[0].stints ?? [];
    expect(stints.length).toBeGreaterThan(0);
    for (const stint of stints) {
      const extra = Object.keys(stint).filter((k) => !["teamId", "fromYear", "toYear"].includes(k));
      expect(extra).toEqual([]);
    }
    expect(stints).toEqual([{ teamId, fromYear: 1967, toYear: 1983 }]);
  });
});

// ---------------------------------------------------------------------------
// NEO-240 — the League Management surface
// ---------------------------------------------------------------------------

describe("NEO-240 — a refused write to a league persists nothing", () => {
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
        lastUpdated: Date.now(),
      }),
    );
  }

  test("leagues.createByAdmin refuses a non-admin without inserting a league", async () => {
    // `leagues` is globally shared: a row created here is the row every team
    // in that league points at, and `findOrCreateLeague` will hand it to every
    // future writer. An ungated create is a write primitive against reference
    // data, not a per-user record.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await expect(
      t
        .withIdentity(MEMBER)
        .mutation(api.leagues.createByAdmin, { name: "Ghost League", level: "other" as const, sportId }),
    ).rejects.toThrow(/admin access required/i);

    expect(await t.run(async (ctx) => ctx.db.query("leagues").collect())).toEqual([]);
  });

  test("leagues.saveLeagueFields refuses a non-admin without touching the row", async () => {
    // The refusal is only meaningful if nothing was written on the way to it —
    // and a rename here is the one edit that could make a league invisible to
    // every lookup that resolves a league name onto it.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const leagueId = await seedLeague(t, sportId);

    await expect(
      t.mutation(api.leagues.saveLeagueFields, { id: leagueId, name: "Nonsense League" }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity(MEMBER)
        .mutation(api.leagues.saveLeagueFields, { id: leagueId, name: "Nonsense League" }),
    ).rejects.toThrow(/admin access required/i);

    const doc = await t.run(async (ctx) => ctx.db.get(leagueId));
    expect(doc?.name).toBe("Major League Baseball");
    expect(doc?.nameNormalized).toBe("major league baseball");
  });

  test("leagues.getByIdParam refuses an anonymous caller rather than answering null", async () => {
    // Same property `players.getByIdParam` is pinned for above: `null` is this
    // function's answer for "no such league", so a signed-out caller must get
    // the throw instead. If the guard ever moved below the `normalizeId`, the
    // refusal and the miss would become the same response and nothing else in
    // the suite would notice.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const leagueId = await seedLeague(t, sportId);

    await expect(
      t.query(api.leagues.getByIdParam, { id: leagueId }),
    ).rejects.toThrow(/not authenticated/i);

    const doc = await t
      .withIdentity(ADMIN)
      .query(api.leagues.getByIdParam, { id: leagueId });
    expect(doc?.name).toBe("Major League Baseball");
  });
});

describe("NEO-224 — drillPath.resolveDrillPath is guarded, and stays a throw", () => {
  test("refuses an anonymous caller rather than answering []", async () => {
    // Same property `leagues.getByIdParam` is pinned for above. `[]` is this
    // query's answer for "nothing in that link is real", and the set builder
    // reads it as "open an empty cascade and say the link went cold". A
    // signed-out caller must get the throw instead: if the guard ever moved
    // below the `normalizeId` walk (or into a catch), a refusal and a dead
    // link would be the same response, and the address bar would become a
    // way to ask which selectorOptions ids exist.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await expect(
      t.query(api.drillPath.resolveDrillPath, { ids: [sportId] }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t.withIdentity(MEMBER).query(api.drillPath.resolveDrillPath, { ids: [sportId] }),
    ).rejects.toThrow(/admin access required/i);

    const path = await t
      .withIdentity(ADMIN)
      .query(api.drillPath.resolveDrillPath, { ids: [sportId] });
    expect(path).toEqual([{ _id: sportId, level: "sport" }]);
  });
});

describe("NEO-287 — marketplacePause.getPausedPlatforms requires a signed-in caller", () => {
  test("rejects an anonymous caller", async () => {
    const t = convexTest(schema, modules);

    await expect(
      t.query(api.marketplacePause.getPausedPlatforms, {}),
    ).rejects.toThrow(/not authenticated/i);
  });

  test("still answers a signed-in non-admin", async () => {
    // Signed-in, not admin, on purpose: the Profile → Site Credentials card
    // renders "on pause" from this query for EVERY user, so a later sweep that
    // upgrades it to `requireAdmin` would silently hand non-admins a live
    // "Sign in" button against a marketplace we have stopped talking to. This
    // test is what says so.
    const t = convexTest(schema, modules);

    const paused = await t
      .withIdentity(MEMBER)
      .query(api.marketplacePause.getPausedPlatforms, {});
    expect(Array.isArray(paused)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// NEO-315 — the placeholder download mints
// ---------------------------------------------------------------------------

describe("NEO-315: placeholder download mints", () => {
  const JOB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const USER_A = { subject: "user_guardsAAAA0001", issuer: "https://clerk.example.com" };
  const USER_B = { subject: "user_guardsBBBB0002", issuer: "https://clerk.example.com" };
  const PAIR = api.adapters.placeholderUploads.createPlaceholderPairDownloadUrls;
  const SINGLE = api.adapters.placeholderUploads.createPlaceholderImageDownloadUrl;

  beforeEach(() => {
    existingObjects.clear();
    signedUrlCalls.length = 0;
    existsProbes.length = 0;
    process.env.GOOGLE_APPLICATION_CREDENTIALS_B64 = Buffer.from(
      JSON.stringify({ client_email: "fake@example.com", private_key: "fake" }),
    ).toString("base64");
    process.env.GCS_PLACEHOLDER_BUCKET = "guards-test-bucket";
  });

  afterEach(() => {
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS_B64;
    delete process.env.GCS_PLACEHOLDER_BUCKET;
  });

  async function seed(
    t: ReturnType<typeof convexTest>,
    images: Array<{ entryIndex: number; status: "done" | "processing" }>,
  ) {
    await t.run(async (ctx) => {
      await ctx.db.insert("placeholderJobs", {
        jobId: JOB,
        userId: USER_A.subject,
        objectPath: `placeholders/${USER_A.subject}/${JOB}/`,
        createdAt: 1_700_000_000_000,
        status: "succeeded",
      });
      for (const i of images) {
        await ctx.db.insert("placeholderImages", {
          jobId: JOB,
          userId: USER_A.subject,
          entryIndex: i.entryIndex,
          originalName: `${i.entryIndex}.jpg`,
          status: i.status,
          outputExtension: "jpg",
        });
      }
    });
  }

  const caught = (p: Promise<unknown>) =>
    p.then(
      (v) => ({ ok: true as const, v }),
      (e: Error) => ({ ok: false as const, message: e.message }),
    );

  test("user B with user A's done pair gets exactly 'Image not found' and touches storage 0 times", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { entryIndex: 0, status: "done" },
      { entryIndex: 1, status: "done" },
    ]);
    const pair = await caught(
      t.withIdentity(USER_B).action(PAIR, { jobId: JOB, frontIndex: 0, backIndex: 1 }),
    );
    const single = await caught(
      t.withIdentity(USER_B).action(SINGLE, { jobId: JOB, entryIndex: 0 }),
    );
    expect(pair).toEqual({ ok: false, message: expect.stringMatching(/Image not found$/) });
    expect(single).toEqual({ ok: false, message: expect.stringMatching(/Image not found$/) });
    expect(pair.ok === false && single.ok === false && pair.message === single.message).toBe(true);
    expect(signedUrlCalls).toHaveLength(0);
    expect(existsProbes).toHaveLength(0);
  });

  test("a mixed pair (one owned done, one owned not done) rejects and returns no url", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { entryIndex: 0, status: "done" },
      { entryIndex: 1, status: "processing" },
    ]);
    const result = await caught(
      t.withIdentity(USER_A).action(PAIR, { jobId: JOB, frontIndex: 0, backIndex: 1 }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/Image not found$/);
  });

  test("returns-shape pin: an owned pair and a single mint carry only url, entryIndex, expiresAt", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { entryIndex: 0, status: "done" },
      { entryIndex: 1, status: "done" },
    ]);
    const res = await t
      .withIdentity(USER_A)
      .action(PAIR, { jobId: JOB, frontIndex: 0, backIndex: 1 });
    expect(Object.keys(res).sort()).toEqual(["back", "front"]);
    expect(Object.keys(res.front).sort()).toEqual(["entryIndex", "expiresAt", "url"]);
    expect(Object.keys(res.back).sort()).toEqual(["entryIndex", "expiresAt", "url"]);

    const one = await t.withIdentity(USER_A).action(SINGLE, { jobId: JOB, entryIndex: 0 });
    expect(Object.keys(one).sort()).toEqual(["entryIndex", "expiresAt", "url"]);
  });
});

describe("NEO-312 — getParallelsForBuild and buildParallelChecklist require an admin identity", () => {
  async function seedInsertAndParallel(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const insertId = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Anime",
        platformData: { bsc: { b0: "anime" } },
        children: [],
        lastUpdated: Date.now(),
      });
      const parallelId = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Anime Kanji",
        parentId: insertId,
        platformData: { bsc: { b0: "anime-kanji" } },
        platformFacets: { bsc: { b0: "variantName" } },
        children: [],
        lastUpdated: Date.now(),
      });
      return { insertId, parallelId };
    });
  }

  test("getParallelsForBuild rejects an anonymous caller and a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    const { insertId } = await seedInsertAndParallel(t);

    await expect(
      t.query(api.parallelChecklistBuild.getParallelsForBuild, { insertId }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity(MEMBER)
        .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId }),
    ).rejects.toThrow(/admin access required/i);
  });

  test("getParallelBuildMode rejects an anonymous caller and a signed-in non-admin (NEO-752)", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await seedInsertAndParallel(t);

    await expect(
      t.query(api.parallelChecklistBuild.getParallelBuildMode, { parallelId }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity(MEMBER)
        .query(api.parallelChecklistBuild.getParallelBuildMode, { parallelId }),
    ).rejects.toThrow(/admin access required/i);
  });

  test("getParallelCountStart and countParallelCardsSince reject an anonymous caller and a signed-in non-admin (NEO-933)", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await seedInsertAndParallel(t);
    const member = t.withIdentity(MEMBER);
    const { getParallelCountStart, countParallelCardsSince } = api.parallelChecklistBuild;

    await expect(t.query(getParallelCountStart, { parallelId })).rejects.toThrow(
      /not authenticated/i,
    );
    await expect(member.query(getParallelCountStart, { parallelId })).rejects.toThrow(
      /admin access required/i,
    );
    await expect(
      t.query(countParallelCardsSince, { parallelId, after: 0 }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      member.query(countParallelCardsSince, { parallelId, after: 0 }),
    ).rejects.toThrow(/admin access required/i);
  });

  test("buildParallelChecklist rejects an anonymous caller and a signed-in non-admin, writing nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await seedInsertAndParallel(t);

    await expect(
      t.action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity(MEMBER)
        .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId }),
    ).rejects.toThrow(/admin access required/i);

    const cards = await t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", parallelId))
        .collect(),
    );
    expect(cards).toHaveLength(0);
  });

  // NEO-321 (security audit S3) — the base-parallel shape: the Parallel
  // variant type as `sourceId`, and an insert-level base parallel as the
  // build target.
  async function seedBaseAndParallelType(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      // NEO-363 — a card cannot exist without a sport above it.
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      const setName = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Topps Chrome",
        parentId: sportId,
        platformData: { bsc: { b0: "topps-chrome" } },
        children: [],
        lastUpdated: Date.now(),
      });
      const baseId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: setName,
        platformData: { bsc: { b0: "base" } },
        children: [],
        lastUpdated: Date.now(),
      });
      const parallelTypeId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Parallel",
        parentId: setName,
        platformData: { bsc: { b0: "parallel" } },
        platformFacets: { bsc: { b0: "variant" } },
        children: [],
        lastUpdated: Date.now(),
      });
      const baseParallelId = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Gold Wave",
        parentId: parallelTypeId,
        platformData: { bsc: { b0: "gold-wave" } },
        platformFacets: { bsc: { b0: "variantName" } },
        children: [],
        lastUpdated: Date.now(),
      });
      const baseCardId = await insertTestCard(ctx, {
        selectorOptionId: baseId,
        cardNumber: "1",
        cardName: "Aaron Judge",
        platformData: {},
        sortOrder: 0,
        lastUpdated: Date.now(),
      });
      // Stale review state the build would clear for an admin.
      const candidateId = await ctx.db.insert("checklistCandidates", {
        selectorOptionId: baseParallelId,
        batchId: "batch-1",
        createdByUserId: "user-1",
        cardNumber: "1",
        cardName: "Whoever",
        platformData: {},
        bucket: "matched",
        stem: "1",
        status: "ready",
        lastUpdated: Date.now(),
      });
      return { baseId, parallelTypeId, baseParallelId, baseCardId, candidateId };
    });
  }

  test("getParallelsForBuild({ sourceId: the Parallel variant type }) rejects an anonymous caller and a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    const { parallelTypeId } = await seedBaseAndParallelType(t);

    await expect(
      t.query(api.parallelChecklistBuild.getParallelsForBuild, { sourceId: parallelTypeId }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity(MEMBER)
        .query(api.parallelChecklistBuild.getParallelsForBuild, { sourceId: parallelTypeId }),
    ).rejects.toThrow(/admin access required/i);
  });

  test("buildParallelChecklist on an insert-level base parallel rejects an anonymous caller and a signed-in non-admin, writing nothing", async () => {
    const t = convexTest(schema, modules);
    const { baseId, baseParallelId, baseCardId, candidateId } =
      await seedBaseAndParallelType(t);
    const before = await t.run((ctx) => ctx.db.get(baseCardId));

    await expect(
      t.action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId: baseParallelId }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity(MEMBER)
        .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId: baseParallelId }),
    ).rejects.toThrow(/admin access required/i);

    const cardsOn = (id: Id<"selectorOptions">) =>
      t.run((ctx) =>
        ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", id))
          .collect(),
      );
    expect(await cardsOn(baseParallelId)).toHaveLength(0);
    expect(await cardsOn(baseId)).toEqual([before]);
    // Not even the stale review clear ran.
    expect(await t.run((ctx) => ctx.db.get(candidateId))).not.toBeNull();
  });
});

/**
 * NEO-335 — the short name for listing titles has two doors, and a refusal at
 * either persists nothing: the attributes panel's
 * `setSelectorOptionListingShortName`, and the batch-level `listingShortName`
 * on `commitCardChecklist`, which the prelude writes onto the leaf row. The
 * second is the one to watch: a refused commit must not have written the
 * leaf's metadata on its way to the refusal.
 */
describe("NEO-335 — a refused short-name write persists nothing", () => {
  async function seedSetChain(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const leafId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Collector's Choice",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      return { sportId, leafId };
    });
  }

  test("setSelectorOptionListingShortName refuses an anonymous caller and a non-admin without touching the row", async () => {
    const t = convexTest(schema, modules);
    const { leafId } = await seedSetChain(t);
    for (const tt of [t, t.withIdentity(MEMBER)]) {
      await expect(
        tt.mutation(api.selectorOptions.setSelectorOptionListingShortName, {
          id: leafId,
          listingShortName: "UD Choice",
        }),
      ).rejects.toThrow();
    }
    const row = await t.run(async (ctx) => ctx.db.get(leafId));
    expect(row!.metadata).toBeUndefined();
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
  });

  test("NEO-619: setSelectorOptionParallelsNameThemselves refuses an anonymous caller and a non-admin without touching the row", async () => {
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
    for (const tt of [t, t.withIdentity(MEMBER)]) {
      await expect(
        tt.mutation(api.selectorOptions.setSelectorOptionParallelsNameThemselves, {
          id: insertId,
          on: true,
        }),
      ).rejects.toThrow();
    }
    const row = await t.run(async (ctx) => ctx.db.get(insertId));
    expect(row!.metadata).toBeUndefined();
    expect(row!.lastUpdated).toBe(1_700_000_000_000);
  });

  test("commitCardChecklist with a short name refuses a non-admin without writing the leaf or a card", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedSetChain(t);
    for (const tt of [t, t.withIdentity(MEMBER)]) {
      await expect(
        tt.action(api.selectorOptions.commitCardChecklist, {
          selectorOptionId: leafId,
          sportId,
          cards: [],
          listingShortName: "UD Choice",
        }),
      ).rejects.toThrow();
    }
    const row = await t.run(async (ctx) => ctx.db.get(leafId));
    expect(row!.metadata).toBeUndefined();
    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
        .collect(),
    );
    expect(cards).toHaveLength(0);
  });
});

describe("NEO-370 — listing reads ship no lease, SKU, order id or marketplace card id", () => {
  // The returns validators are what keep these server-side; a validator that
  // re-admitted one would pass every listing test that only reads the fields
  // it expects. Mirrors listingSync.test.ts, with every hidden field planted.
  const OWNER = { subject: "lister_neo370", issuer: "https://clerk.example.com", tokenIdentifier: "clerk|lister_neo370" };

  test("the Sync status reads (the owner's and the admin's), listSales and the listing gate ship none of the hidden fields", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const cardId = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "Aaron Judge",
        platformData: {},
        sortOrder: 0,
        lastUpdated: Date.now(),
      }),
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: OWNER.subject,
        variantId: sportId,
        platform: "bsc",
        status: "running",
        leaseToken: "HIDDEN-lease",
        leaseExpiresAt: 1,
        problems: [{ cardId, platformCardId: "HIDDEN-card-id", reason: "notOnSheet" }],
        problemsTotal: 1,
        conditionsPushed: [],
        lastUpdated: 1,
      });
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OWNER.subject,
        platform: "bsc",
        listingStartedAt: 1,
        platformAccountId: "HIDDEN-seller-account",
        drainLeaseToken: "HIDDEN-drain-lease",
        drainLeaseExpiresAt: Date.now() + 60_000,
        lastUpdated: 1,
      });
      await ctx.db.insert("listingOutbox", {
        ownerId: OWNER.subject,
        platform: "bsc",
        cardId,
        variantId: sportId,
        seq: 1,
        changedAt: 1,
      });
      await ctx.db.insert("marketplaceSales", {
        ownerId: OWNER.subject,
        platform: "bsc",
        orderId: "HIDDEN-order-id",
        orderNo: "A-1",
        orderDate: 1,
        status: "SHIPPED",
        totals: { totalCents: 100 },
        items: [
          {
            platformCardId: "HIDDEN-sale-card-id",
            cardId,
            condition: "near_mint",
            quantity: 1,
            priceCents: 100,
            sellerSku: "HIDDEN-sku",
            applied: true,
            appliedAt: 1,
          },
        ],
        firstSeenAt: 1,
        lastUpdated: 1,
      });
      // NEO-903: two eBay orders on one tracking number read as one entry, and
      // the group key (a tracking number) is never part of it.
      for (const [n, orderDate] of [["E-1", 2], ["E-2", 3]] as const) {
        await ctx.db.insert("marketplaceSales", {
          ownerId: OWNER.subject,
          platform: "ebay",
          orderId: `HIDDEN-order-id-${n}`,
          orderNo: n,
          orderDate,
          status: "FULFILLED",
          totals: { totalCents: 200, refundedCents: 50 },
          items: [],
          shipments: [{ trackingNumber: "HIDDENSHIPKEY12" }],
          shipGroupKey: "HIDDEN-ship-key",
          firstSeenAt: 1,
          lastUpdated: 1,
        });
      }
    });
    const me = t.withIdentity(OWNER);
    const admin = t.withIdentity({ subject: "admin_neo370", role: "admin" });
    const status = await me.query(api.listingSync.syncStatus, {});
    const problems = await me.query(api.listingSync.syncSetProblems, { variantId: sportId, platform: "bsc" });
    const adminAll = await admin.query(api.listingSync.adminSyncStatus, {});
    const adminOne = await admin.query(api.listingSync.adminSyncStatus, { ownerId: OWNER.subject });
    const adminProblems = await admin.query(api.listingSync.adminSyncSetProblems, {
      ownerId: OWNER.subject,
      variantId: sportId,
      platform: "bsc",
    });
    const sales = await me.query(api.listingSync.listSales, { paginationOpts: { numItems: 5, cursor: null } });
    // The listing gate (NEO-370, NEO-844): plain answers, never the state row it reads.
    const boxId = await t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: OWNER.subject, kind: "box", name: "Box", lastUpdated: 0 }),
    );
    const gate = await me.query(api.listingGate.forHome, { homeId: boxId, variantId: sportId });
    expect(Object.keys(gate).sort()).toEqual(["applies", "commonPriceCents", "commonPriceRequired", "syncing", "variantHasCards"]);
    expect(status.platforms[0].sets).toHaveLength(1);
    expect(status.platforms[0].queued.cards).toHaveLength(1);
    expect(status.platforms[0].running).not.toBeNull();
    expect(problems.problems).toHaveLength(1);
    expect(adminAll.owners.map((o) => o.ownerId)).toEqual([OWNER.subject]);
    // The BSC order, and the two eBay orders combined into their head.
    expect(sales.page.map((o) => o.orderNo)).toEqual(["E-2", "A-1"]);
    expect(sales.page[0].combined?.orders.map((o) => o.orderNo)).toEqual(["E-2", "E-1"]);
    const shipped = JSON.stringify([status, problems, adminAll, adminOne, adminProblems, sales, gate]);
    expect(shipped).not.toContain("HIDDEN");
    for (const key of [
      "shipGroupKey",
      "leaseToken",
      "drainLeaseToken",
      "platformAccountId",
      "sellerSku",
      "orderId",
      "platformCardId",
      "appliedAt",
    ]) {
      expect(shipped).not.toContain(`"${key}"`);
    }
  });

  test("Sync and a box's listed setting refuse an anonymous caller and write nothing", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const boxId = await t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: OWNER.subject, kind: "box", name: "Box", lastUpdated: 0 }),
    );
    await expect(t.mutation(api.listingSync.syncVariant, { variantId: sportId })).rejects.toThrow();
    await expect(
      t.mutation(api.collectionContainers.setContainerListed, { containerId: boxId, listed: false }),
    ).rejects.toThrow();
    expect(await t.run((ctx) => ctx.db.query("marketplaceListingStates").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("listingOutbox").collect())).toEqual([]);
    await expect(
      t.mutation(api.collectionContainers.setBoxSort, { containerId: boxId, on: true }),
    ).rejects.toThrow();
    expect((await t.run((ctx) => ctx.db.get(boxId)))?.sortBySet).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(boxId)))?.listedOnMarketplaces).toBeUndefined();
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toEqual([]);
  });
});

/**
 * NEO-536 — `syncReports.review` is the admin's read of one collector's
 * report. A closed report carries `closedById` (which admin closed it); the
 * review answers with how it closed, never who. The collector
 * reads are pinned the same way in publicFunctionAuth.test.ts.
 */
describe("NEO-536 — the admin's sync report review never ships closedBy", () => {
  test("syncReports.review answers an admin about a closed report without closedBy", async () => {
    const t = convexTest(schema, modules);
    const variantId = await seedSport(t);
    const reportId = await t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: "collector_neo536",
        kind: "sync",
        state: "closed",
        resolution: "notABug",
        closedBy: "crew",
        closedById: "admin_neo536_HIDDEN",
        closedAt: 5,
        label: "1996 Playoff Contenders",
        openedAt: 1,
        activityAt: 5,
        messageCount: 1,
        crewMessageAt: 5,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: 5,
        subject: { variantId, platform: "bsc" },
        detail: { cards: [], heldBack: 1 },
      }),
    );
    const review = await t.withIdentity(ADMIN).query(api.syncReports.review, { id: reportId });
    // Not vacuous: the read really answered with the closed report.
    expect(review).toMatchObject({ state: "closed", resolution: "notABug", closedAt: 5 });
    expect(review).not.toHaveProperty("closedBy");
    expect(review).not.toHaveProperty("closedById");
    expect(JSON.stringify(review)).not.toContain("HIDDEN");
  });
});

// ---------------------------------------------------------------------------
// NEO-645 — One-card Tidy Up
// ---------------------------------------------------------------------------

/**
 * One-card Tidy Up added public writes to SHARED reference data (players,
 * teams, name answers) and to a set's own metadata. Pinned here the way the
 * NEO-212 block pins the wizard's: a refused caller (signed out, or signed in
 * without the admin role) leaves `players`, `teams`, the cards and
 * the leaf's metadata exactly as they were. `publicFunctionAuth.test.ts` pins
 * which gate each one carries; this pins what the refusal did NOT do.
 */
describe("NEO-645 — a refused Tidy Up write persists nothing", () => {
  async function world() {
    const t = convexTest(schema, modules);
    const seeded = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const cardId = await printCard(ctx, w, {
        number: "1",
        printed: [
          { kind: "player", name: "Rookie Newguy" },
          { kind: "team", name: "Pads" },
        ],
      });
      const playerId = await addPlayer(ctx, w, "Sam Veteran");
      // A team answers to a name another card waits on: an admin settle links it,
      // so a refusal that wrote nothing is not vacuous.
      const angels = await addTeam(ctx, w, "Los Angeles", "Angels");
      await ctx.db.insert("teamAliases", {
        aliasNormalized: normalizeEntityName("LA Angels"),
        sportId: w.sport,
        teamId: angels,
      });
      const waitingCardId = await printCard(ctx, w, {
        number: "2",
        printed: [{ kind: "team", name: "LA Angels" }],
      });
      // The one player the card's waiting name answers to (by an alias), so
      // `tidyCards.linkOnOpen` has something an admin call would link.
      const aliasHolderId = await addPlayer(ctx, w, "Newguy Rookie Jr", undefined, {
        aliases: ["Rookie Newguy"],
      });
      await syncPlayerAliases(ctx, { playerId: aliasHolderId });
      // Two players answer to "Max Muncy"; one has a stint on the card's linked
      // team (the Padres) covering the set's year. An admin settle or open links
      // that one, so the refusals of both are not vacuous for the player leg.
      const muncyOnPadres = await addPlayer(ctx, w, "Max Muncy", [
        { teamId: w.padres, fromYear: 2020, toYear: 2026 },
      ]);
      await addPlayer(ctx, w, "Max Muncy", [{ teamId: angels, fromYear: 2020, toYear: 2026 }]);
      const teamCardId = await printCard(ctx, w, {
        number: "3",
        pendingPlayerNames: ["Max Muncy"],
        extra: { teamOnCardIds: [w.padres] },
      });
      // NEO-862: the set already linked "Set Pick Sam" to one of two namesakes on a committed card,
      // so an admin `linkSetPicks` carries that pick to the card still waiting on the name.
      const sam = await addPlayer(ctx, w, "Set Pick Sam");
      await addPlayer(ctx, w, "Set Pick Sam");
      await printCard(ctx, w, {
        number: "4",
        extra: { playerIds: [sam], playerLinks: [{ playerId: sam, nameOnCard: "Set Pick Sam" }] },
      });
      const pickCardId = await printCard(ctx, w, { number: "5", pendingPlayerNames: ["Set Pick Sam"] });
      return {
        w,
        cardId,
        playerId,
        angels,
        waitingCardId,
        aliasHolderId,
        muncyOnPadres,
        teamCardId,
        samId: sam,
        pickCardId,
      };
    });
    return { t, ...seeded };
  }

  /** Everything a refused call could have touched. */
  const snapshot = (t: ReturnType<typeof convexTest>, leafId: Id<"selectorOptions">) =>
    t.run(async (ctx) => ({
      players: await ctx.db.query("players").collect(),
      teams: await ctx.db.query("teams").collect(),
      cards: await ctx.db.query("cardChecklist").collect(),
      leafMetadata: (await ctx.db.get(leafId))?.metadata,
    }));

  type Call = (
    c: Awaited<ReturnType<typeof world>>,
    as: (id?: typeof MEMBER) => ReturnType<ReturnType<typeof convexTest>["withIdentity"]> | ReturnType<typeof convexTest>,
  ) => Promise<unknown>;

  const calls: Array<[string, Call]> = [
    [
      "tidyNames.createPlayer",
      (c, as) =>
        as().mutation(api.tidyNames.createPlayer, {
          cardId: c.cardId,
          name: "Rookie Newguy",
          sportId: c.w.sport,
        }),
    ],
    [
      "players.addStint",
      (c, as) =>
        as().mutation(api.players.addStint, {
          playerId: c.playerId,
          teamId: c.w.padres,
          fromYear: 2020,
          toYear: 2022,
          cardId: c.cardId,
        }),
    ],
    [
      "tidyNames.answerName (linkTeam with saveAsAlias)",
      (c, as) =>
        as().mutation(api.tidyNames.answerName, {
          cardId: c.cardId,
          kind: "team",
          name: "Pads",
          sportId: c.w.sport,
          answer: { kind: "linkTeam", teamId: c.w.padres, saveAsAlias: true },
        }),
    ],
    [
      "tidyNames.answerName (linkPlayer with saveAsAlias)",
      (c, as) =>
        as().mutation(api.tidyNames.answerName, {
          cardId: c.cardId,
          kind: "player",
          name: "Rookie Newguy",
          sportId: c.w.sport,
          answer: { kind: "linkPlayer", playerId: c.playerId, saveAsAlias: true },
        }),
    ],
    [
      "tidyCards.applySetNameToTitles",
      (c, as) =>
        as().mutation(api.tidyCards.applySetNameToTitles, {
          leafId: c.w.base,
          cardId: c.cardId,
          listingShortName: "Short Chrome",
        }),
    ],
    [
      // NEO-711 — the Title tile's Drop Team / Drop Number, on the leaf's metadata.
      "titleDrops.setTitleDrop",
      (c, as) => as().mutation(api.titleDrops.setTitleDrop, { id: c.w.base, which: "team", on: true }),
    ],
    [
      "tidyCameo.pickSourceAsCameo",
      (c, as) => as().mutation(api.tidyCameo.pickSourceAsCameo, { cardId: c.cardId }),
    ],
    [
      "tidyCards.saveCard",
      (c, as) => as().mutation(api.tidyCards.saveCard, { cardId: c.cardId, gaps: [] }),
    ],
    [
      "tidyCards.usePrintRun",
      (c, as) => as().mutation(api.tidyCards.usePrintRun, { cardId: c.cardId }),
    ],
    [
      "tidyCards.linkOnOpen",
      (c, as) => as().mutation(api.tidyCards.linkOnOpen, { cardId: c.cardId }),
    ],
    [
      "tidyCards.linkOnOpen (a name the card's team settles)",
      (c, as) => as().mutation(api.tidyCards.linkOnOpen, { cardId: c.teamCardId }),
    ],
    [
      "tidyCards.linkOnOpenCards",
      (c, as) =>
        as().mutation(api.tidyCards.linkOnOpenCards, {
          cards: [{ cardId: c.cardId }, { cardId: c.teamCardId }],
        }),
    ],
    [
      "tidyCards.linkSetPicks",
      (c, as) =>
        as().action(api.tidyCards.linkSetPicks, {
          leafId: c.w.base,
          cards: [
            { cardId: c.cardId, names: ["Rookie Newguy"] },
            { cardId: c.teamCardId, names: ["Max Muncy"] },
            { cardId: c.pickCardId, names: ["Set Pick Sam"] },
          ],
        }),
    ],
    [
      "tidyEditNames.editCardNames",
      (c, as) =>
        as().mutation(api.tidyEditNames.editCardNames, { cardId: c.cardId, text: "Newguy Rookie" }),
    ],
    [
      "tidyNames.answerOfferedName",
      (c, as) =>
        as().action(api.tidyNames.answerOfferedName, {
          cardId: c.cardId,
          kind: "player",
          name: "Rookie Newguy",
          sportId: c.w.sport,
          answer: { kind: "linkPlayer", playerId: c.playerId, saveAsAlias: true },
          offered: true,
        }),
    ],
    [
      "tidySettleTeamNames.settleTeamNames",
      (c, as) => as().action(api.tidySettleTeamNames.settleTeamNames, { leafId: c.w.base }),
    ],
    [
      "tidyNames.applyNameToAll",
      (c, as) =>
        as().action(api.tidyNames.applyNameToAll, {
          cardId: c.cardId,
          kind: "player",
          name: "Rookie Newguy",
          answer: { kind: "notEntity" },
        }),
    ],
  ];

  test.each(calls)("%s refuses a signed-out caller and writes nothing", async (_name, call) => {
    const c = await world();
    const before = await snapshot(c.t, c.w.base);
    // Not vacuous: the fixture holds rows for the call to have changed.
    expect(before.players.length).toBeGreaterThan(0);
    expect(before.teams.length).toBeGreaterThan(0);
    expect(before.cards.some((c) => (c.pendingPlayerNames ?? []).length > 0)).toBe(true);

    await expect(call(c, () => c.t)).rejects.toThrow(/not authenticated/i);

    expect(await snapshot(c.t, c.w.base)).toEqual(before);
    expect(await scheduledCount(c.t)).toBe(0);
  });

  test("the linkOnOpen row is not vacuous: an admin call links the waiting name", async () => {
    const c = await world();
    const before = await snapshot(c.t, c.w.base);

    const linked = await c.t.withIdentity(ADMIN).mutation(api.tidyCards.linkOnOpen, { cardId: c.cardId });

    expect(linked).toEqual([{ printed: "Rookie Newguy", player: "Newguy Rookie Jr" }]);
    expect(await snapshot(c.t, c.w.base)).not.toEqual(before);
    const card = await c.t.run((ctx) => ctx.db.get(c.cardId));
    expect(card?.playerIds).toEqual([c.aliasHolderId]);
  });

  test("the linkSetPicks row is not vacuous: an admin call carries the set's pick and reports that it wrote", async () => {
    const c = await world();
    const before = await snapshot(c.t, c.w.base);

    const out = await c.t.withIdentity(ADMIN).action(api.tidyCards.linkSetPicks, {
      leafId: c.w.base,
      cards: [
        { cardId: c.cardId, names: ["Rookie Newguy"] },
        { cardId: c.teamCardId, names: ["Max Muncy"] },
        { cardId: c.pickCardId, names: ["Set Pick Sam"] },
      ],
    });

    expect(out.wrote).toBe(true);
    expect(await snapshot(c.t, c.w.base)).not.toEqual(before);
    expect((await c.t.run((ctx) => ctx.db.get(c.pickCardId)))?.playerIds).toEqual([c.samId]);
  });

  test("the linkOnOpenCards row is not vacuous: an admin call links the waiting name and says so", async () => {
    const c = await world();
    const before = await snapshot(c.t, c.w.base);

    const out = await c.t
      .withIdentity(ADMIN)
      .mutation(api.tidyCards.linkOnOpenCards, { cards: [{ cardId: c.cardId }, { cardId: c.teamCardId }] });

    expect(out).toEqual({
      linked: [{ cardId: c.cardId, printed: "Rookie Newguy", player: "Newguy Rookie Jr" }],
      unvisited: [],
    });
    expect(await snapshot(c.t, c.w.base)).not.toEqual(before);
    expect((await c.t.run((ctx) => ctx.db.get(c.teamCardId)))?.playerIds).toEqual([c.muncyOnPadres]);
  });

    test("the settle and linkOnOpen rows are not vacuous: an admin links the Muncy on the card's team", async () => {
    const c = await world();
    const asAdmin = c.t.withIdentity(ADMIN);
    const before = await c.t.run((ctx) => ctx.db.get(c.teamCardId));
    expect(before?.pendingPlayerNames).toEqual(["Max Muncy"]);

    // The settle links the card's team name AND the card-team player.
    await asAdmin.action(api.tidySettleTeamNames.settleTeamNames, { leafId: c.w.base });
    const settled = await c.t.run((ctx) => ctx.db.get(c.teamCardId));
    expect(settled?.playerIds).toEqual([c.muncyOnPadres]);
    expect(settled?.pendingPlayerNames).toBeUndefined();
  });

  test("linkOnOpen links the Muncy on the card's team for an admin, with no note", async () => {
    const c = await world();
    const noted = await c.t
      .withIdentity(ADMIN)
      .mutation(api.tidyCards.linkOnOpen, { cardId: c.teamCardId });
    expect(noted).toBeNull();
    const card = await c.t.run((ctx) => ctx.db.get(c.teamCardId));
    expect(card?.playerIds).toEqual([c.muncyOnPadres]);
    expect(card?.pendingPlayerNames).toBeUndefined();
  });

  test("the setTitleDrop row is not vacuous: an admin call writes the leaf's metadata", async () => {
    const c = await world();
    const before = await snapshot(c.t, c.w.base);
    await c.t
      .withIdentity(ADMIN)
      .mutation(api.titleDrops.setTitleDrop, { id: c.w.base, which: "team", on: true });
    expect(await snapshot(c.t, c.w.base)).not.toEqual(before);
  });

  test.each(calls)("%s refuses a non-admin and writes nothing", async (_name, call) => {
    const c = await world();
    const before = await snapshot(c.t, c.w.base);

    await expect(call(c, () => c.t.withIdentity(MEMBER))).rejects.toThrow(
      /admin access required/i,
    );

    expect(await snapshot(c.t, c.w.base)).toEqual(before);
    expect(await scheduledCount(c.t)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// NEO-677 — the MLB suggestion functions
// ---------------------------------------------------------------------------

describe("NEO-677 — a refused MLB suggestion write persists nothing; the admin reads never ship an MLB id", () => {
  afterEach(() => vi.unstubAllEnvs());

  // Synthetic ids only (>= 900000). Each carries a distinct value so a leak of
  // any one of them is found by a plain substring search of the answer.
  const SEEDED = {
    targetTeam: 900611,
    parentTeam: 900612,
    rosterTeam: 900613,
    targetPlayer: 900621,
    candidate: 900622,
    identity: 900777,
  } as const;
  // NEO-771: synthetic gsis ids (00-009…), the link and the question's person.
  const FOOTBALL_SEEDED = { link: "00-0090001", identity: "00-0090009" } as const;
  // NEO-772: a CFBD athlete link in the fixture range (9000000 and up), so the college undo path has a row.
  const COLLEGE_LINK = "9000011";
  /** Nothing an admin read may carry: the server-only key, any slot, any value. */
  const FOOTBALL_SECRETS = [
    "sourceId",
    "gsisId",
    "espnAthleteId",
    "nflverseCoach",
    FOOTBALL_SEEDED.link,
    FOOTBALL_SEEDED.identity,
    "cfbdAthleteId",
    COLLEGE_LINK,
  ];

  async function world() {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ids = await t.run(async (ctx) => {
      const team = (name: string, location: string, mlbamId: number, extra: object = {}) =>
        ctx.db.insert("teams", {
          name,
          location,
          nameNormalized: `${location} ${name}`.toLowerCase(),
          sportId,
          externalIds: { mlbamId },
          lastUpdated: 1_700_000_000_000,
          ...extra,
        });
      const parentTeamId = await team("Elders", "Oakland", SEEDED.parentTeam);
      const targetTeamId = await team("Athletics", "Oakland", SEEDED.targetTeam, {
        aliases: ["Oakland Elephants"],
        yearsActive: { from: 1968 },
        parentClubs: [{ parentTeamId, fromYear: 1990 }],
      });
      const rosterTeamId = await team("Hounds", "Lakeside", SEEDED.rosterTeam);
      const player = (name: string, mlbamId: number, extra: object = {}) =>
        ctx.db.insert("players", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          externalIds: { mlbamId },
          lastUpdated: 1_700_000_000_000,
          ...extra,
        });
      const targetPlayerId = await player("Quill Ferrent", SEEDED.targetPlayer, {
        aliases: ["Q Ferrent"],
        birthYear: 1991,
        teamYears: [{ teamId: rosterTeamId, fromYear: 2024, toYear: 2024 }],
      });
      const candidateId = await player("Quill Ferrant", SEEDED.candidate);
      const suggest = (row: object) =>
        ctx.db.insert("mlbSyncSuggestions", { season: 2026, updatedAt: 1_700_000_000_000, ...row } as never);
      const teamNameId = await suggest({
        kind: "teamName",
        targetId: targetTeamId,
        mlbLocation: "Las Vegas",
        mlbName: "Athletics",
      });
      await suggest({ kind: "teamParentClub", targetId: targetTeamId, mlbParentTeamId: parentTeamId });
      const playerNameId = await suggest({ kind: "playerName", targetId: targetPlayerId, mlbName: "Quill Ferrant" });
      const identityId = await suggest({
        kind: "playerIdentity",
        targetId: targetPlayerId,
        reason: "nameTie",
        mlbamId: SEEDED.identity,
        mlbName: "Quill Ferrant",
        otherPlayerIds: [candidateId],
        rosterTeamId,
      });
      // NEO-771: the football link the undo would take off, and an nflverse
      // identity question, each carrying a synthetic gsis id.
      await ctx.db.insert("playerSourceIds", {
        playerId: targetPlayerId,
        slot: "gsisId",
        value: FOOTBALL_SEEDED.link,
      });
      await ctx.db.insert("playerSourceIds", {
        playerId: targetPlayerId,
        slot: "cfbdAthleteId",
        value: COLLEGE_LINK,
      });
      const nflverseIdentityId = await suggest({
        kind: "playerIdentity",
        targetId: candidateId,
        syncSource: "nflverse",
        reason: "nameTie",
        sourceId: { slot: "gsisId", value: FOOTBALL_SEEDED.identity },
        mlbName: "Quill Ferrant",
        otherPlayerIds: [targetPlayerId],
        rosterTeamId,
      });
      return {
        parentTeamId,
        targetTeamId,
        rosterTeamId,
        targetPlayerId,
        candidateId,
        teamNameId,
        playerNameId,
        identityId,
        nflverseIdentityId,
      };
    });
    return { t, sportId, ...ids };
  }

  type World = Awaited<ReturnType<typeof world>>;

  /** Every row the calls below could touch, whole. */
  const snapshotOf = (w: World) =>
    w.t.run(async (ctx) => ({
      teams: await ctx.db.query("teams").collect(),
      players: await ctx.db.query("players").collect(),
      suggestions: await ctx.db.query("mlbSyncSuggestions").collect(),
      teamAliases: await ctx.db.query("teamAliases").collect(),
      playerAliases: await ctx.db.query("playerAliases").collect(),
      playerSourceIds: await ctx.db.query("playerSourceIds").collect(),
    }));

  const writes: Array<[string, (w: World, t: World["t"]) => Promise<unknown>]> = [
    [
      "approve (a team rename)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.approve, { suggestionId: w.teamNameId }),
    ],
    [
      "approve (an identity, same as a candidate)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.approve, { suggestionId: w.identityId, choice: w.candidateId }),
    ],
    [
      "approve (an identity, a new player)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.approve, { suggestionId: w.identityId, choice: "new" }),
    ],
    [
      "approve (an nflverse identity, a new player) (NEO-771)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.approve, { suggestionId: w.nflverseIdentityId, choice: "new" }),
    ],
    [
      "dismiss (a player name)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: w.playerNameId }),
    ],
    [
      "dismiss (a team rename)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: w.teamNameId }),
    ],
    [
      "removeSyncLinks (NEO-701, NEO-771)",
      (w, t) => t.mutation(api.mlbSyncSuggestions.removeSyncLinks, {
        playerId: w.targetPlayerId,
        expect: { stints: [] },
      }),
    ],
    [
      "seedMyTestFootballSuggestion (NEO-771)",
      (_w, t) =>
        t.mutation(api.testing.seedMyTestFootballSuggestion, {
          kind: "playerName",
          targetName: "Quill Ferrent",
          season: 2026,
          sourceName: "Someone Else",
        }),
    ],
    [
      "seedMyTestFootballLinks (NEO-771)",
      (_w, t) =>
        t.mutation(api.testing.seedMyTestFootballLinks, {
          player: { name: "Quill Ferrent", espnAthleteId: "9000001" },
          team: { name: "Lakeside Hounds", nflverseTeam: "ZZH" },
        }),
    ],
    [
      "seedMyTestMlbSuggestion",
      (_w, t) =>
        t.mutation(api.testing.seedMyTestMlbSuggestion, {
          kind: "playerName",
          targetName: "Quill Ferrent",
          season: 2026,
          mlbName: "Someone Else",
        }),
    ],
    [
      "seedMyTestMlbFields",
      (_w, t) =>
        t.mutation(api.testing.seedMyTestMlbFields, {
          player: { name: "Quill Ferrent", birthDate: "1991-03-04" },
        }),
    ],
  ];

  test("the fixture is not vacuous: an admin approve changes the rows", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const w = await world();
    const before = await snapshotOf(w);
    expect(before.suggestions).toHaveLength(5);
    await w.t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: w.playerNameId });
    expect(await snapshotOf(w)).not.toEqual(before);
  });

  for (const [who, identity] of [
    ["an anonymous caller", undefined],
    ["a signed-in non-admin", MEMBER],
  ] as const) {
    test.each(writes)(`%s refuses ${who} and leaves every row and schedule alone`, async (_name, call) => {
      vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
      const w = await world();
      const before = await snapshotOf(w);
      // Not vacuous: the seeded row and its targets exist, each carrying an MLB id.
      expect(before.suggestions).toHaveLength(5);
      // NEO-771: the gsis link the football undo would take off, and the
      // nflverse question the approve would settle.
      expect(before.playerSourceIds).toEqual([
        expect.objectContaining({ playerId: w.targetPlayerId, slot: "gsisId", value: FOOTBALL_SEEDED.link }),
        expect.objectContaining({ playerId: w.targetPlayerId, slot: "cfbdAthleteId", value: COLLEGE_LINK }),
      ]);
      expect(before.suggestions.filter((s) => s.syncSource === "nflverse")).toHaveLength(1);
      expect(before.teams.every((x) => x.externalIds?.mlbamId !== undefined)).toBe(true);

      const caller = (identity ? w.t.withIdentity(identity) : w.t) as World["t"];
      await expect(call(w, caller)).rejects.toThrow(
        identity ? /admin access required/i : /not authenticated/i,
      );

      // Target team and player: name, aliases, external ids, team years, parent clubs.
      expect(await snapshotOf(w)).toEqual(before);
      expect(await scheduledCount(w.t)).toBe(0);
    });
  }

  test("an admin's reads carry neither the MLB id key nor any seeded id value", async () => {
    const w = await world();
    const admin = w.t.withIdentity(ADMIN);
    const answers = [
      await admin.query(api.mlbSyncSuggestions.listPending, { screen: "teams" }),
      await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" }),
      await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.targetTeamId }),
      await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.targetPlayerId }),
      await admin.query(api.teams.parentClubLabels, { ids: [w.parentTeamId] }),
    ];
    // Not vacuous: every answer holds something the carrying rows could leak.
    expect(answers.every((a) => (Array.isArray(a) ? a.length > 0 : a.rows.length > 0))).toBe(true);
    const everything = JSON.stringify(answers);
    expect(everything).not.toContain("mlbamId");
    expect(everything).not.toContain("externalIds");
    for (const value of Object.values(SEEDED)) expect(everything).not.toContain(String(value));
  });

  test("NEO-771: an admin's football reads carry no source id key, slot or value", async () => {
    const w = await world();
    const admin = w.t.withIdentity(ADMIN);
    const preview = await admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, {
      playerId: w.targetPlayerId,
    });
    const pending = await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" });
    const forTarget = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.candidateId });
    // Not vacuous: the player holds a link, so the preview answers (it says
    // nothing of which one), and both reads show the nflverse question.
    expect(preview).not.toBeNull();
    expect(pending.rows.some((r) => r.targetId === w.candidateId)).toBe(true);
    expect(forTarget.length).toBeGreaterThan(0);
    const everything = [JSON.stringify(preview), JSON.stringify(pending), JSON.stringify(forTarget)].join("\n");
    for (const secret of FOOTBALL_SECRETS) expect(everything).not.toContain(secret);
  });

  test("NEO-701: the removal preview and the candidate careers carry no MLB id either, and the preview is not vacuous", async () => {
    const w = await world();
    const season = new Date().getUTCFullYear();
    await w.t.run(async (ctx) => {
      // The link's own additions, so the preview has something to list.
      await ctx.db.patch(w.targetPlayerId, {
        birthDate: "1991-03-04",
        teamYears: [{ teamId: w.rosterTeamId, fromYear: season, toYear: season }],
      });
      await ctx.db.patch(w.candidateId, { teamYears: [{ teamId: w.rosterTeamId, fromYear: 2020, toYear: 2021 }] });
    });
    const admin = w.t.withIdentity(ADMIN);
    const preview = await admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.targetPlayerId });
    expect(preview).toMatchObject({ birthDate: "1991-03-04", stints: [{ team: { name: "Hounds" } }] });
    const careers = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.targetPlayerId });
    // Not vacuous: the identity view carries the stints the pin must cover.
    expect(JSON.stringify(careers)).toContain("Hounds");
    expect(JSON.stringify(careers)).toContain("targetStints");
    const everything = JSON.stringify([preview, careers]);
    expect(everything).not.toContain("mlbamId");
    expect(everything).not.toContain("externalIds");
    for (const value of Object.values(SEEDED)) expect(everything).not.toContain(String(value));
  });
});

test("NEO-681: the settle call links a waiting name for an admin (the refusals above are not vacuous)", async () => {
  const t = convexTest(schema, modules);
  const seeded = await t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const angels = await addTeam(ctx, w, "Los Angeles", "Angels");
    await ctx.db.insert("teamAliases", {
      aliasNormalized: normalizeEntityName("LA Angels"),
      sportId: w.sport,
      teamId: angels,
    });
    const cardId = await printCard(ctx, w, { number: "1", printed: [{ kind: "team", name: "LA Angels" }] });
    // Two Max Muncys, one with a stint on the card's linked team in the set's year.
    const muncy = await addPlayer(ctx, w, "Max Muncy", [{ teamId: w.padres, fromYear: 2020, toYear: 2026 }]);
    await addPlayer(ctx, w, "Max Muncy", [{ teamId: w.mets, fromYear: 2020, toYear: 2026 }]);
    const muncyCardId = await printCard(ctx, w, {
      number: "2",
      pendingPlayerNames: ["Max Muncy"],
      extra: { teamOnCardIds: [w.padres] },
    });
    return { w, angels, cardId, muncy, muncyCardId };
  });
  await t.withIdentity(ADMIN).action(api.tidySettleTeamNames.settleTeamNames, { leafId: seeded.w.base });
  const card = await t.run((ctx) => ctx.db.get(seeded.cardId));
  expect(card?.teamOnCardIds).toEqual([seeded.angels]);
  expect(card?.pendingTeamNames).toBeUndefined();
  // The player leg links too: the Muncy on the card's team, and only him.
  const muncyCard = await t.run((ctx) => ctx.db.get(seeded.muncyCardId));
  expect(muncyCard?.playerIds).toEqual([seeded.muncy]);
  expect(muncyCard?.pendingPlayerNames).toBeUndefined();
});

async function scheduledCount(t: ReturnType<typeof convexTest>): Promise<number> {
  return (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).length;
}

// NEO-681 — the Set Up build queue. `setUp.test.ts` proves each call refuses a
// signed-out caller and a member; this pins WHICH functions are public, so a
// seventh added by copying a neighbour cannot ship without an entry here and a
// gate of its own.
describe("NEO-681: setUp's public surface is the ten admin-gated calls (NEO-940 adds kick, NEO-1115 retryAll)", () => {
  const src = readFileSync(join(__dirname, "setUp.ts"), "utf8");
  const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);

  test("exactly eligibility, go, claim, renew, report, retry, retryAll, skip, jobs and kick", () => {
    expect(publicFns.sort()).toEqual([
      "claim",
      "eligibility",
      "go",
      "jobs",
      "kick",
      "renew",
      "report",
      "retry",
      "retryAll",
      "skip",
    ]);
  });

  test.each(["eligibility", "go", "claim", "renew", "report", "retry", "retryAll", "skip", "jobs", "kick"])(
    "%s calls requireAdmin first",
    (name) => {
      const at = src.indexOf(`export const ${name} = `);
      const handler = src.indexOf("handler: async (ctx", at);
      const body = src.slice(handler, handler + 200);
      expect(body).toMatch(/await requireAdmin\(ctx\)/);
    },
  );

  test("continueGo is internal", () => {
    expect(src).toContain("export const continueGo = internalMutation({");
    expect(src).toContain("export const continueRetryAll = internalMutation({");
  });
});

// NEO-940 — the Set Up status read and the Total Cards fill: each file's public surface is the one
// admin-gated call, so a function added by copying a neighbour cannot ship without an entry here.
// NEO-942 — Match Cards over the MCP: the module's public surface is the two actions and the three mutations
// the browser's Confirm takes, extends and lets go of its lease with, each calls requireAdmin first, the three
// lease mutations answer only to the row's own actor, and the commit tail is internal (never a public function).
describe("NEO-942: matchCards exposes admin-gated calls only; the commit tail is internal", () => {
  const src = readFileSync(join(__dirname, "matchCards.ts"), "utf8");
  test("exactly questions, confirm and the browser's claim, renew and release are public", () => {
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns.sort()).toEqual(["claimBrowserConfirm", "confirm", "questions", "releaseBrowserConfirm", "renewBrowserConfirm"]);
  });
  test.each([
    ["questions", "action"],
    ["confirm", "action"],
    ["claimBrowserConfirm", "mutation"],
    ["renewBrowserConfirm", "mutation"],
    ["releaseBrowserConfirm", "mutation"],
  ])("%s calls requireAdmin first", (name, kind) => {
    const at = src.indexOf(`export const ${name} = ${kind}(`);
    const handler = src.indexOf("handler: async (ctx", at);
    expect(src.slice(handler, handler + 200)).toMatch(/await requireAdmin\(ctx\)/);
  });
  test.each(["claimBrowserConfirm", "renewBrowserConfirm", "releaseBrowserConfirm"])(
    "%s checks the row's actor is the caller before it reads or writes the lease",
    (name) => {
      const at = src.indexOf(`export const ${name} = mutation(`);
      const handler = src.slice(src.indexOf("handler: async (ctx", at), src.indexOf("\n});", at));
      const owner = handler.indexOf("isRunActor(ctx, args.jobId, userId)");
      expect(owner).toBeGreaterThan(-1);
      // The caller's identity is the one `requireAdmin` returned, and the check runs before any lease call.
      expect(handler).toMatch(/const userId = await requireAdmin\(ctx\)/);
      for (const call of ["takeConfirmLease(", "dropConfirmLease(", "ctx.db.patch("]) {
        const first = handler.indexOf(call);
        if (first !== -1) expect(first, call).toBeGreaterThan(owner);
      }
    },
  );
  test("the actor check reads the run through effectiveActorOf, as the MCP's gate does", () => {
    // The check lives in lib/setUp/confirmLease.ts so `setUp.report` shares it.
    const lib = readFileSync(join(__dirname, "lib/setUp/confirmLease.ts"), "utf8");
    const at = lib.indexOf("export async function isRunActor(");
    const body = lib.slice(at, lib.indexOf("\n}", at));
    expect(body).toMatch(/effectiveActorOf\(run\)/);
    // A run with no actor answers any admin; one with an actor answers only that admin.
    expect(body).toMatch(/actor === null \|\| actor === userId/);
    expect(src).toContain('import { isRunActor } from "./lib/setUp/confirmLease"');
  });
  test("setUp.report answers a parked row with a live lease only to the row's actor, before the lease compare", () => {
    const setUp = readFileSync(join(__dirname, "setUp.ts"), "utf8");
    const at = setUp.indexOf("export const report = mutation(");
    const handler = setUp.slice(setUp.indexOf("handler: async (ctx, args)", at), setUp.indexOf("\n});", at));
    expect(handler).toMatch(/const userId = await requireAdmin\(ctx\)/);
    const gate = handler.indexOf("isRunActor(ctx, job._id, userId)");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(handler.indexOf("reportJob("));
  });
  test("the commit's prelude answers a presented lease only to the row's actor, after requireAdmin", () => {
    const sel = readFileSync(join(__dirname, "selectorOptions.ts"), "utf8");
    const at = sel.indexOf("export const commitCardChecklistPrelude = internalMutation(");
    const handler = sel.slice(sel.indexOf("handler: async (ctx, args)", at), at + 40_000);
    const admin = handler.indexOf("await requireAdmin(ctx)");
    const owner = handler.indexOf("args.confirmLease && !(await isRunActor(ctx, args.confirmLease.jobId, userId))");
    expect(admin).toBeGreaterThan(-1);
    expect(owner).toBeGreaterThan(admin);
    expect(owner).toBeLessThan(handler.indexOf("commitSportRow"));
  });
  test("the browser's claim, renew and release carry no identity in their args", () => {
    for (const name of ["claimBrowserConfirm", "renewBrowserConfirm", "releaseBrowserConfirm"]) {
      const at = src.indexOf(`export const ${name} = mutation(`);
      const args = src.slice(at, src.indexOf("returns:", at));
      expect(args).not.toMatch(/user|session|token|actor/i);
    }
  });
  test("the parked-row read and the commit tail are internal", () => {
    expect(src).toContain("export const parkedJob = internalQuery({");
    const exec = readFileSync(join(__dirname, "setUpExecutor.ts"), "utf8");
    expect(exec).toContain("export const confirmTail = internalAction({");
  });
});

describe("NEO-940: setUpStatus and setUpTotals each expose one admin-gated call", () => {
  test.each([
    ["setUpStatus.ts", "forSet", "query"],
    ["setUpTotals.ts", "fillOfferedTotals", "mutation"],
  ])("%s's public surface is exactly %s, and it calls requireAdmin first", (file, name, kind) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns).toEqual([name]);
    const at = src.indexOf(`export const ${name} = ${kind}(`);
    const handler = src.indexOf("handler: async (ctx", at);
    expect(src.slice(handler, handler + 200)).toMatch(/await requireAdmin\(ctx\)/);
  });
});

// NEO-941 — the MCP's Map Base, Group Parallels and Attributes: each file's public surface is exactly
// the listed calls, and each calls requireAdmin first, so a function added by copying a neighbour
// cannot ship without an entry here.
describe("NEO-941: setUpBase, setUpGroup, setUpReconcile and setUpAttributes expose only their admin-gated calls", () => {
  test.each([
    ["setUpBase.ts", [["options", "action"], ["map", "action"]]],
    ["setUpGroup.ts", [["options", "query"], ["save", "action"]]],
    ["setUpReconcile.ts", [["options", "action"], ["save", "action"]]],
    ["setUpAttributes.ts", [["grid", "query"], ["save", "action"]]],
  ] as const)("%s", (file, fns) => {
    const src = readFileSync(join(__dirname, file), "utf8");
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns.sort()).toEqual(fns.map(([name]) => name).sort());
    for (const [name, kind] of fns) {
      const at = src.indexOf(`export const ${name} = ${kind}(`);
      expect(at).toBeGreaterThan(-1);
      const handler = src.indexOf("handler: async (ctx", at);
      expect(src.slice(handler, handler + 200)).toMatch(/await requireAdmin\(ctx\)/);
    }
  });
});

// NEO-681 — a refused Set Up write persists nothing. The gate sits first in each
// handler (pinned above); this pins the property that survives however the
// refusal is reported: the queue, the run, the fetch cache, the staged candidates
// and the schedule are exactly as they were.
describe("NEO-681: a refused Set Up call writes nothing and schedules nothing", () => {
  type T = ReturnType<typeof convexTest>;

  async function world(t: T) {
    return t.run(async (ctx) => {
      const row = (level: "setName" | "variantType", value: string, parentId?: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
          ...(level === "setName" ? { subtreeCardCount: 0 } : {}),
        });
      const setId = await row("setName", "Chrome");
      const base = await row("variantType", "Base", setId);
      const runId = await ctx.db.insert("setUpRuns", {
        setId,
        startedByUserId: "admin_neo202",
        startedAt: 1,
        lastActivityAt: 1,
      });
      const queued = await ctx.db.insert("setUpJobs", {
        runId,
        setId,
        leafId: base,
        kind: "checklist",
        status: "queued",
        attempts: 0,
        updatedAt: 1,
      });
      const failed = await ctx.db.insert("setUpJobs", {
        runId,
        setId,
        leafId: setId,
        kind: "checklist",
        status: "failed",
        failure: "x",
        attempts: 1,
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
        createdByUserId: "admin_neo202",
      });
      return { setId, queued, failed, cacheId };
    });
  }

  const snapshot = (t: T) =>
    t.run(async (ctx) => ({
      runs: await ctx.db.query("setUpRuns").collect(),
      jobs: await ctx.db.query("setUpJobs").collect(),
      headers: await ctx.db.query("marketplaceFetchCache").collect(),
      chunks: await ctx.db.query("marketplaceFetchCacheChunks").collect(),
      candidates: await ctx.db.query("checklistCandidates").collect(),
      options: await ctx.db.query("selectorOptions").collect(),
    }));

  type W = Awaited<ReturnType<typeof world>>;
  const calls: Array<[string, (t: T, w: W) => Promise<unknown>]> = [
    ["setUp.go", (t, w) => t.mutation(api.setUp.go, { setId: w.setId })],
    ["setUp.claim", (t, w) => t.mutation(api.setUp.claim, { jobId: w.queued })],
    ["setUp.renew", (t, w) => t.mutation(api.setUp.renew, { jobId: w.queued, attempt: 1 })],
    [
      "setUp.report (built)",
      (t, w) => t.mutation(api.setUp.report, { jobId: w.queued, outcome: { kind: "built" } }),
    ],
    [
      "setUp.report (parked)",
      (t, w) =>
        t.mutation(api.setUp.report, {
          jobId: w.queued,
          outcome: { kind: "parked", batchId: "b1", sources: ["bsc"] },
        }),
    ],
    ["setUp.retry", (t, w) => t.mutation(api.setUp.retry, { jobId: w.failed })],
    ["setUp.retryAll", (t, w) => t.mutation(api.setUp.retryAll, { setId: w.setId })],
    ["setUp.skip", (t, w) => t.mutation(api.setUp.skip, { jobId: w.failed })],
    ["setUp.kick", (t, w) => t.mutation(api.setUp.kick, { setId: w.setId })],
    ["setUpTotals.fillOfferedTotals", (t, w) => t.mutation(api.setUpTotals.fillOfferedTotals, { setId: w.setId })],
    ["setUpBase.map", (t, w) => t.action(api.setUpBase.map, { setId: w.setId, sportlots: "h_000000000000" })],
    ["setUpGroup.save", (t, w) => t.action(api.setUpGroup.save, { setId: w.setId, acceptSuggested: true })],
    [
      "setUpReconcile.save",
      (t, w) => t.action(api.setUpReconcile.save, { setId: w.setId, which: "inserts", accept: true }),
    ],
    [
      "setUpAttributes.save",
      (t, w) =>
        t.action(api.setUpAttributes.save, {
          setId: w.setId,
          changes: [{ rowId: w.setId, field: "shortName", value: "x" }],
        }),
    ],
    ["setUpFetch.fetchOptions", (t, w) => t.action(api.setUpFetch.fetchOptions, { setId: w.setId })],
    ["setUpFetch.start", (t, w) => t.mutation(api.setUpFetch.start, { setId: w.setId })],
  ];

  test.each(calls)("%s refuses a signed-out caller and writes nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const before = await snapshot(t);
    await expect(call(t, w)).rejects.toThrow(/Not authenticated/);
    expect(await snapshot(t)).toEqual(before);
    expect(await scheduledCount(t)).toBe(0);
  });

  test.each(calls)("%s refuses a member and writes nothing", async (_name, call) => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const before = await snapshot(t);
    await expect(call(t.withIdentity(MEMBER), w)).rejects.toThrow(/admin access required/i);
    expect(await snapshot(t)).toEqual(before);
    expect(await scheduledCount(t)).toBe(0);
  });
});


// ---------------------------------------------------------------------------
// NEO-694 — Tidy Up's lookup queue. The writes (`enqueue`, `retry`,
// `forgetLeaf`) refuse before they touch a row or schedule a pool item.
// ---------------------------------------------------------------------------
describe("NEO-694 — a refused tidyLookups write persists and schedules nothing", () => {
  async function lookupsWorld() {
    const t = convexTest(schema, modules);
    const w = await t.run((ctx) => seedTidyWorld(ctx));
    const rowId = await t.run((ctx) =>
      ctx.db.insert("tidyLookups", {
        leafId: w.base,
        kind: "player",
        nameKey: "rookie newguy",
        name: "Rookie Newguy",
        sportId: w.sport,
        status: "error",
        gen: 1,
        expiresAt: 4_000_000_000_000,
      }),
    );
    return { t, w, rowId };
  }
  type LookupsWorld = Awaited<ReturnType<typeof lookupsWorld>>;
  const snapshot = (c: LookupsWorld) => c.t.run((ctx) => ctx.db.query("tidyLookups").collect());

  const calls: Array<[string, (c: LookupsWorld, t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    [
      "tidyLookups.enqueue",
      (c, t) =>
        t.mutation(api.tidyLookups.enqueue, {
          leafId: c.w.base,
          items: [{ kind: "player", name: "Brand New", sportId: c.w.sport }],
        }),
    ],
    ["tidyLookups.retry", (c, t) => t.mutation(api.tidyLookups.retry, { rowId: c.rowId })],
    ["tidyLookups.forgetLeaf", (c, t) => t.mutation(api.tidyLookups.forgetLeaf, { leafId: c.w.base })],
  ];

  test.each(calls)("%s refuses a signed-out caller and writes nothing", async (_name, call) => {
    const c = await lookupsWorld();
    const before = await snapshot(c);
    await expect(call(c, c.t)).rejects.toThrow(/not authenticated/i);
    expect(await snapshot(c)).toEqual(before);
    expect(await scheduledCount(c.t)).toBe(0);
  });

  test.each(calls)("%s refuses a non-admin and writes nothing", async (_name, call) => {
    const c = await lookupsWorld();
    const before = await snapshot(c);
    await expect(call(c, c.t.withIdentity(MEMBER))).rejects.toThrow(/admin access required/i);
    expect(await snapshot(c)).toEqual(before);
    expect(await scheduledCount(c.t)).toBe(0);
  });
});

// NEO-726 — merging a duplicate player into the one to keep. Both calls are
// admin-only; a refused call moves no card and deletes no player, and an
// admin's preview says THAT a player is linked to MLB, never which MLB player.
describe("NEO-726 — a refused player-merge call persists nothing; the preview ships no MLB id", () => {
  const SEEDED_MLB = 900726;

  async function mergeWorld() {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ids = await t.run(async (ctx) => {
      const keep = await ctx.db.insert("players", {
        name: "Quill Ferrent",
        nameNormalized: "ferrent quill",
        sportId,
        birthYear: 2001,
        lastUpdated: 1,
      });
      const merge = await ctx.db.insert("players", {
        name: "Quill Ferrent Jr.",
        nameNormalized: "ferrent jr quill",
        sportId,
        birthYear: 2002,
        externalIds: { mlbamId: SEEDED_MLB },
        lastUpdated: 1,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: sportId,
        cardNumber: "1",
        cardName: "Quill Ferrent",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 1,
        playerIds: [merge],
        playerLinks: [{ playerId: merge, nameOnCard: "Quill Ferrent" }],
      });
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: cardId, playerId: merge, sportId });
      return { keep, merge, cardId };
    });
    return { t, sportId, ...ids };
  }
  type MergeWorld = Awaited<ReturnType<typeof mergeWorld>>;

  const snapshot = (w: MergeWorld) =>
    w.t.run(async (ctx) => ({
      players: await ctx.db.query("players").collect(),
      cards: await ctx.db.query("cardChecklist").collect(),
      links: await ctx.db.query("cardPlayerLinks").collect(),
    }));

  const calls: Array<[string, (w: MergeWorld, t: MergeWorld["t"]) => Promise<unknown>]> = [
    [
      "playerMerge.mergePreview",
      (w, t) => t.query(api.playerMerge.mergePreview, { keepId: w.keep, mergeId: w.merge }),
    ],
    [
      "playerMerge.mergeStep (cards)",
      (w, t) =>
        t.mutation(api.playerMerge.mergeStep, {
          keepId: w.keep,
          mergeId: w.merge,
          fingerprint: "any",
          phase: "cards",
          cursor: null,
        }),
    ],
    [
      "playerMerge.mergeStep (finish)",
      (w, t) =>
        t.mutation(api.playerMerge.mergeStep, {
          keepId: w.keep,
          mergeId: w.merge,
          fingerprint: "any",
          phase: "finish",
          cursor: null,
        }),
    ],
  ];

  test("the fixture is not vacuous: an admin's preview reads both rows and a step moves the card", async () => {
    const w = await mergeWorld();
    const admin = w.t.withIdentity(ADMIN);
    const preview = await admin.query(api.playerMerge.mergePreview, { keepId: w.keep, mergeId: w.merge });
    expect(preview).toMatchObject({
      keep: { name: "Quill Ferrent", cardCount: 0 },
      merge: { name: "Quill Ferrent Jr.", cardCount: 1, linkedToMlb: true },
    });
    const before = await snapshot(w);
    await admin.mutation(api.playerMerge.mergeStep, {
      keepId: w.keep,
      mergeId: w.merge,
      fingerprint: preview!.fingerprint,
      phase: "cards",
      cursor: null,
    });
    expect(await snapshot(w)).not.toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.get(w.cardId)))?.playerIds).toEqual([w.keep]);
  });

  for (const [who, identity] of [
    ["an anonymous caller", undefined],
    ["a signed-in non-admin", MEMBER],
  ] as const) {
    test.each(calls)(`%s refuses ${who} and changes nothing`, async (_name, call) => {
      const w = await mergeWorld();
      const before = await snapshot(w);
      const caller = (identity ? w.t.withIdentity(identity) : w.t) as MergeWorld["t"];
      await expect(call(w, caller)).rejects.toThrow(identity ? /admin access required/i : /not authenticated/i);
      expect(await snapshot(w)).toEqual(before);
      expect(await scheduledCount(w.t)).toBe(0);
    });
  }

  test("an admin's preview carries neither the MLB id key nor its value", async () => {
    const w = await mergeWorld();
    const preview = await w.t
      .withIdentity(ADMIN)
      .query(api.playerMerge.mergePreview, { keepId: w.keep, mergeId: w.merge });
    // Not vacuous: the merged-away row carries the link the pin must cover.
    expect(preview?.merge.linkedToMlb).toBe(true);
    const everything = JSON.stringify(preview);
    expect(everything).not.toContain("mlbamId");
    expect(everything).not.toContain("externalIds");
    expect(everything).not.toContain(String(SEEDED_MLB));
  });

  test("playerMerge's public surface is exactly the preview and the step, each calling requireAdmin first", () => {
    const src = readFileSync(join(__dirname, "playerMerge.ts"), "utf8");
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns.sort()).toEqual(["mergePreview", "mergeStep"]);
    for (const name of publicFns) {
      const at = src.indexOf(`export const ${name} = `);
      const handler = src.indexOf("handler: async (ctx", at);
      expect(src.slice(handler, handler + 200)).toMatch(/await requireAdmin\(ctx\)/);
    }
  });
});

// NEO-743 — the card-tag vocabulary's writers (NEO-915: save, add, forget) are admin-only. A refused
// call leaves the vocabulary row, the open card's title and description and
// the scheduler exactly as they were.
describe("NEO-743 — a refused attributeTags write persists and schedules nothing", () => {
  async function tagWorld() {
    const t = convexTest(schema, modules);
    const seeded = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const cardId = await printCard(ctx, w, {
        number: "1",
        extra: { attributes: ["XYZ"] },
      });
      await ctx.db.patch(cardId, {
        listingTitle: "2024 Topps #1 XYZ",
        listingDescription: "Card #1.\nAttribute: XYZ.",
      });
      await ctx.db.insert("attributeTags", {
        token: "XYZ",
        meaning: { kind: "named", name: "Cross Zone" },
        lastUpdated: 1_000,
      });
      return { cardId };
    });
    return { t, ...seeded };
  }
  type TagWorld = Awaited<ReturnType<typeof tagWorld>>;
  const snapshot = (w: TagWorld) =>
    w.t.run(async (ctx) => ({
      tags: await ctx.db.query("attributeTags").collect(),
      card: await ctx.db.get(w.cardId),
    }));

  const calls: Array<[string, (w: TagWorld, t: TagWorld["t"]) => Promise<unknown>]> = [
    [
      "attributeTags.save",
      (w, t) =>
        t.mutation(api.attributeTags.save, { token: "XYZ", chip: "XY", name: "Renamed", cardId: w.cardId }),
    ],
    ["attributeTags.forget", (w, t) => t.mutation(api.attributeTags.forget, { token: "XYZ" })],
    // NEO-915 — staff codes are tags.
    ["attributeTags.add", (w, t) => t.mutation(api.attributeTags.add, { token: "NEWTAG" })],
  ];

  test("the fixture is not vacuous: an admin's save moves the row and the card's text", async () => {
    const w = await tagWorld();
    const before = await snapshot(w);
    await w.t
      .withIdentity(ADMIN)
      .mutation(api.attributeTags.save, { token: "XYZ", name: "Renamed", cardId: w.cardId });
    const after = await snapshot(w);
    expect(after.tags).not.toEqual(before.tags);
    expect(after.card?.listingDescription).not.toEqual(before.card?.listingDescription);
    expect(await scheduledCount(w.t)).toBeGreaterThan(0);
  });

  for (const [who, identity] of [
    ["a signed-out caller", undefined],
    ["a signed-in non-admin", MEMBER],
  ] as const) {
    test.each(calls)(`%s refuses ${who} and changes nothing`, async (_name, call) => {
      const w = await tagWorld();
      const before = await snapshot(w);
      const caller = (identity ? w.t.withIdentity(identity) : w.t) as TagWorld["t"];
      await expect(call(w, caller)).rejects.toThrow(identity ? /admin access required/i : /not authenticated/i);
      const after = await snapshot(w);
      expect(after).toEqual(before);
      expect(after.card?.listingTitle).toBe("2024 Topps #1 XYZ");
      expect(after.card?.listingDescription).toBe("Card #1.\nAttribute: XYZ.");
      expect(await scheduledCount(w.t)).toBe(0);
    });
  }
});

// NEO-856 — the caption word table's three writers are admin-only. A refused
// call, the edit form (with an id) included, leaves the whole table and the
// players exactly as they were and schedules nothing.
describe("NEO-856 — a refused captionWords write persists and schedules nothing", () => {
  async function wordWorld() {
    const t = convexTest(schema, modules);
    const seeded = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const abbreviationId = await ctx.db.insert("captionWords", {
        kind: "abbreviation",
        key: "diamond king",
        name: "Diamond King",
        short: "DK",
        lastUpdated: 1_000,
      });
      const droppableId = await ctx.db.insert("captionWords", {
        kind: "droppable",
        key: "dual",
        name: "Dual",
        lastUpdated: 1_000,
      });
      return { abbreviationId, droppableId };
    });
    return { t, ...seeded };
  }
  type WordWorld = Awaited<ReturnType<typeof wordWorld>>;
  const snapshot = (w: WordWorld) =>
    w.t.run(async (ctx) => ({
      words: await ctx.db.query("captionWords").collect(),
      players: await ctx.db.query("players").collect(),
    }));

  const calls: Array<[string, (w: WordWorld, t: WordWorld["t"]) => Promise<unknown>]> = [
    [
      "captionWords.saveAbbreviation (new)",
      (_w, t) => t.mutation(api.captionWords.saveAbbreviation, { name: "Refractor Gold", short: "RG" }),
    ],
    [
      "captionWords.saveAbbreviation (edit, with an id)",
      (w, t) =>
        t.mutation(api.captionWords.saveAbbreviation, { id: w.abbreviationId, name: "Diamond Kings", short: "DKS" }),
    ],
    ["captionWords.saveDroppable (new)", (_w, t) => t.mutation(api.captionWords.saveDroppable, { name: "Refractor" })],
    [
      "captionWords.saveDroppable (edit, with an id)",
      (w, t) => t.mutation(api.captionWords.saveDroppable, { id: w.droppableId, name: "Duals" }),
    ],
    ["captionWords.remove", (w, t) => t.mutation(api.captionWords.remove, { id: w.abbreviationId })],
  ];

  test("the fixture is not vacuous: an admin's writes move the table", async () => {
    for (const [, call] of calls) {
      const w = await wordWorld();
      const before = await snapshot(w);
      await call(w, w.t.withIdentity(ADMIN));
      expect((await snapshot(w)).words).not.toEqual(before.words);
    }
  });

  for (const [who, identity] of [
    ["a signed-out caller", undefined],
    ["a signed-in non-admin", MEMBER],
  ] as const) {
    test.each(calls)(`%s refuses ${who} and changes nothing`, async (_name, call) => {
      const w = await wordWorld();
      const before = await snapshot(w);
      const caller = (identity ? w.t.withIdentity(identity) : w.t) as WordWorld["t"];
      await expect(call(w, caller)).rejects.toThrow(identity ? /admin access required/i : /not authenticated/i);
      expect(await snapshot(w)).toEqual(before);
      expect(await scheduledCount(w.t)).toBe(0);
    });
  }
});

// NEO-381 — a catalog card's stock photos. The admin writes refuse a signed-out
// caller and a signed-in member and leave every row as it was; the collector's
// calls are owner-scoped; a `submitted` token reaches nobody but its submitter
// and admins; and the redirect serves live and submitted tokens only.
describe("NEO-381 — catalog stock photos: refusals write nothing, tokens stay scoped", () => {
  type T = ReturnType<typeof convexTest>;
  const OTHER = { ...MEMBER, subject: "other_neo381", tokenIdentifier: "clerk|other_neo381" };
  const R2_ENV = {
    R2_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
    R2_BUCKET: "photos",
    R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
    R2_SECRET_ACCESS_KEY: "secret",
  };
  const tok = (c: string) => c.repeat(32);
  let worlds: T[] = [];

  beforeEach(() => {
    // The renders and file deletes a write schedules stay queued.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(async () => {
    for (const t of worlds) {
      await t.run(async (ctx) => {
        for (const f of await ctx.db.system.query("_scheduled_functions").collect()) {
          if (f.state.kind === "pending") await ctx.scheduler.cancel(f._id);
        }
      });
    }
    worlds = [];
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /**
   * A catalog card with a live front, a replaced, a pending and a failed row,
   * a member's copy of it with a live photo, the member's open photo request
   * with a submitted back, and a member's copy of a private card.
   */
  async function world() {
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    const t = convexTest(schema, modules);
    worlds.push(t);
    const ids = await t.run(async (ctx) => {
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
      const homeId = await ctx.db.insert("collectionContainers", {
        ownerId: MEMBER.subject,
        kind: "box",
        name: "B",
        lastUpdated: 0,
      });
      const copy = (card: string) =>
        ctx.db.insert("collectionCopies", {
          ownerId: MEMBER.subject,
          cardId: card,
          variantId: sportId,
          setId: sportId,
          homeId,
          quantity: 1,
          hasPhotos: true,
          lastUpdated: 0,
        } as never);
      const copyId = await copy(cardId);
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: MEMBER.subject,
        copyId,
        side: "front",
        token: tok("c"),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 0,
      });
      const cardRequestId = await ctx.db.insert("requests", {
        ownerId: MEMBER.subject,
        state: "open",
        label: "Nobody",
        openedAt: 1,
        activityAt: 1,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: 1,
        kind: "card",
        subject: {},
        detail: {},
      } as never);
      const privateCardId = await ctx.db.insert("privateCards", {
        ownerId: MEMBER.subject,
        requestId: cardRequestId,
        setId: sportId,
        cardNumber: "9",
        player: "Nobody",
        lastUpdated: 0,
      });
      const privateCopyId = await copy(privateCardId);
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: MEMBER.subject,
        copyId: privateCopyId,
        side: "front",
        token: tok("d"),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 0,
      });
      const requestId = await ctx.db.insert("requests", {
        ownerId: MEMBER.subject,
        state: "open",
        label: "A",
        openedAt: 1,
        activityAt: 1,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: 1,
        kind: "photo",
        subject: { cardId },
        detail: { sides: ["back"] },
      } as never);
      const stock = (status: "live" | "replaced" | "pending" | "failed" | "submitted", token: string, side: "front" | "back" = "front") =>
        ctx.db.insert("catalogCardPhotos", {
          cardId,
          side,
          token,
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status,
          since: Date.now(),
          source: status === "submitted" ? "suggestion" : "upload",
          addedBy: status === "submitted" ? MEMBER.subject : ADMIN.subject,
          ...(status === "submitted" ? { requestId } : {}),
        });
      const live = await stock("live", tok("1"));
      const replaced = await stock("replaced", tok("2"));
      const pending = await stock("pending", tok("3"));
      const failed = await stock("failed", tok("4"));
      const submitted = await stock("submitted", tok("5"), "back");
      return { cardId, copyId, privateCopyId, privateCardId, requestId, live, replaced, pending, failed, submitted };
    });
    return { t, ...ids };
  }
  type W = Awaited<ReturnType<typeof world>>;

  async function snapshot(w: W) {
    return w.t.run(async (ctx) => ({
      stock: await ctx.db.query("catalogCardPhotos").collect(),
      requests: await ctx.db.query("requests").collect(),
      messages: await ctx.db.query("requestMessages").collect(),
      tickets: await ctx.db.query("photoEditTickets").collect(),
      scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
    }));
  }

  const edit = { turns: 1 as const, crop: null };
  const adminCalls: Array<[string, (w: W, c: ReturnType<T["withIdentity"]>) => Promise<unknown>]> = [
    ["startUpload", (w, c) => c.action(api.catalogPhotos.startUpload, { cardId: w.cardId, side: "front", contentType: "image/jpeg", imageBytes: 1, thumbBytes: 1 })],
    ["finishUpload", (w, c) => c.action(api.catalogPhotos.finishUpload, { photoId: w.pending })],
    ["remove", (w, c) => c.mutation(api.catalogPhotos.remove, { cardId: w.cardId, side: "front" })],
    ["undoRemove", (w, c) => c.mutation(api.catalogPhotos.undoRemove, { photoId: w.replaced })],
    ["undoReplace", (w, c) => c.mutation(api.catalogPhotos.undoReplace, { photoId: w.live })],
    ["swap", (w, c) => c.mutation(api.catalogPhotos.swap, { cardId: w.cardId })],
    ["forCards", (w, c) => c.query(api.catalogPhotos.forCards, { cardIds: [w.cardId] })],
    ["review", (w, c) => c.query(api.catalogPhotos.review, { requestId: w.requestId })],
    ["approve", (w, c) => c.mutation(api.catalogPhotos.approve, { requestId: w.requestId })],
    ["decline", (w, c) => c.mutation(api.catalogPhotos.decline, { requestId: w.requestId })],
    ["photoEdits.saveCatalogPhotoEdit", (w, c) => c.action(api.photoEdits.saveCatalogPhotoEdit, { cardId: w.cardId, side: "front", edit, expectToken: tok("1") })],
    ["photoEdits.photoEditSource (catalog)", (w, c) => c.action(api.photoEdits.photoEditSource, { ref: { kind: "catalog", cardId: w.cardId, side: "front" } })],
    ["photoEdits.dismissPhotoEditFailure (catalog)", (w, c) => c.action(api.photoEdits.dismissPhotoEditFailure, { ref: { kind: "catalog", cardId: w.cardId, side: "front" } })],
  ];

  for (const [who, identity] of [
    ["an anonymous caller", undefined],
    ["a signed-in non-admin", MEMBER],
  ] as const) {
    test.each(adminCalls)(`%s refuses ${who} and changes nothing`, async (_name, call) => {
      const w = await world();
      const before = await snapshot(w);
      const caller = (identity ? w.t.withIdentity(identity) : w.t) as ReturnType<T["withIdentity"]>;
      await expect(call(w, caller)).rejects.toThrow(identity ? /admin access required/i : /not authenticated/i);
      expect(await snapshot(w)).toEqual(before);
    });
  }

  test("the fixture is not vacuous: an admin's swap and remove do change the rows", async () => {
    const w = await world();
    const before = await snapshot(w);
    await w.t.withIdentity(ADMIN).mutation(api.catalogPhotos.remove, { cardId: w.cardId, side: "front" });
    expect(await snapshot(w)).not.toEqual(before);
  });

  test("submit and withdraw refuse a signed-out caller", async () => {
    const w = await world();
    const before = await snapshot(w);
    await expect(w.t.mutation(api.catalogPhotos.submit, { copyId: w.copyId })).rejects.toThrow(/not authenticated/i);
    await expect(w.t.mutation(api.catalogPhotos.withdraw, { requestId: w.requestId })).rejects.toThrow(/not authenticated/i);
    expect(await snapshot(w)).toEqual(before);
  });

  test("submit refuses another user's copy, and a private card's copy, and writes nothing", async () => {
    const w = await world();
    const before = await snapshot(w);
    await expect(w.t.withIdentity(OTHER).mutation(api.catalogPhotos.submit, { copyId: w.copyId })).rejects.toThrow(
      /isn't in your collection/,
    );
    await expect(w.t.withIdentity(MEMBER).mutation(api.catalogPhotos.submit, { copyId: w.privateCopyId })).rejects.toThrow(
      /Only cards in the catalog/,
    );
    expect(await snapshot(w)).toEqual(before);
  });

  test("withdraw refuses another user's request and writes nothing", async () => {
    const w = await world();
    const before = await snapshot(w);
    await expect(w.t.withIdentity(OTHER).mutation(api.catalogPhotos.withdraw, { requestId: w.requestId })).rejects.toThrow(
      /isn't one of yours/,
    );
    expect(await snapshot(w)).toEqual(before);
  });

  test("suggestion and mySuggestion read null for another user; the owner reads their own", async () => {
    const w = await world();
    const other = w.t.withIdentity(OTHER);
    expect(await other.query(api.catalogPhotos.suggestion, { requestId: w.requestId })).toBeNull();
    expect(await other.query(api.catalogPhotos.mySuggestion, { cardId: w.cardId })).toBeNull();
    // Not vacuous: the owner does get both.
    const mine = w.t.withIdentity(MEMBER);
    expect(await mine.query(api.catalogPhotos.mySuggestion, { cardId: w.cardId })).toEqual({ requestId: w.requestId });
    expect((await mine.query(api.catalogPhotos.suggestion, { requestId: w.requestId }))?.sides[0].imageUrl).toContain(tok("5"));
  });

  test("signed out, cardPhotos answers only the live stock photo, marked catalog: never a collector's own, never a submitted row", async () => {
    const w = await world();
    const out = await w.t.query(api.copyPhotos.cardPhotos, { cardIds: [w.cardId, w.privateCardId] });
    expect(out).toEqual([
      {
        cardId: w.cardId,
        source: "catalog",
        front: {
          imageUrl: `https://example.convex.site/catalog-photo/${tok("1")}/image`,
          thumbUrl: `https://example.convex.site/catalog-photo/${tok("1")}/thumb`,
        },
      },
    ]);
    const json = JSON.stringify(out);
    for (const hidden of [tok("c"), tok("d"), tok("2"), tok("3"), tok("4"), tok("5")]) expect(json).not.toContain(hidden);
    // Another signed-in collector reads the same, never the member's own photo.
    expect(await w.t.withIdentity(OTHER).query(api.copyPhotos.cardPhotos, { cardIds: [w.cardId] })).toEqual(out);
  });

  // The public pages' signed-out fallback (live stock only, never a submitted
  // row, never over the copy's own photo) is pinned in publicCollection.test.ts
  // ("NEO-381: a catalog card's stock photo on public pages"), which has the
  // set-filed catalog a public binder needs.

  test("the /catalog-photo/ route serves live and submitted tokens; 404 for pending, replaced, failed and malformed paths", async () => {
    for (const [k, val] of Object.entries(R2_ENV)) vi.stubEnv(k, val);
    const w = await world();
    for (const token of [tok("1"), tok("5")]) {
      expect((await w.t.fetch(`/catalog-photo/${token}/image`, { method: "GET" })).status).toBe(302);
    }
    for (const path of [
      `/catalog-photo/${tok("2")}/image`,
      `/catalog-photo/${tok("3")}/thumb`,
      `/catalog-photo/${tok("4")}/image`,
      `/catalog-photo/${tok("c")}/image`,
      `/catalog-photo/${tok("1")}/original`,
      `/catalog-photo/${tok("1").slice(1)}/image`,
      `/catalog-photo/${tok("1")}/image/x`,
      "/catalog-photo/..%2F..%2Fcopy-photos/image",
    ]) {
      expect((await w.t.fetch(path, { method: "GET" })).status, path).toBe(404);
    }
  });
});

// NEO-749 audit: the MySlabs settings and connect functions act on the CALLER's
// own rows only, and a refused call persists nothing for anyone. The refusals
// here are the ones the functions make themselves (an amount that is not whole
// cents, an argument of the wrong type, a paste that is not a key, a
// deployment MySlabs is not hooked up on), made by a signed-in collector who is
// not the connected owner; the owner's rows are checked alongside.
describe("NEO-749 — a refused MySlabs setting or connect by another signed-in collector writes nothing", () => {
  const OWNER = { subject: "myslabs_owner_749", issuer: "https://clerk.example.com", tokenIdentifier: "clerk|myslabs_owner_749" };
  const OTHER = { subject: "myslabs_other_749", issuer: "https://clerk.example.com", tokenIdentifier: "clerk|myslabs_other_749" };

  let fetched: string[];
  beforeEach(() => {
    fetched = [];
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
    vi.stubGlobal("fetch", (async (url: string | URL | Request) => {
      fetched.push(String(url));
      throw new Error("no network in this test");
    }) as typeof fetch);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** Every table a MySlabs function could touch, as plain rows. */
  async function everything(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => ({
      profiles: await ctx.db.query("userProfiles").collect(),
      settings: await ctx.db.query("myslabsSellerSettings").collect(),
      links: await ctx.db.query("myslabsListingLinks").collect(),
      states: await ctx.db.query("marketplaceListingStates").collect(),
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));
  }

  test("setMinimum, setOffers, setShipping, setMinimumOffer and saveKey refused for the other collector change no table, schedule nothing and send nothing", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: OWNER.subject,
        marketplaceAccountIds: { myslabsAccountKey: "a".repeat(64) },
        siteCredentials: [{ site: "myslabs", hasCredentials: true }],
      } as never);
      await ctx.db.insert("myslabsSellerSettings", {
        ownerId: OWNER.subject,
        minimumCents: 2500,
        allowOffers: false,
        shippingCents: 400,
        webhookToken: "w".repeat(43),
        connectedAt: 1,
        lastUpdated: 1,
      });
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OWNER.subject,
        platform: "myslabs",
        listingStartedAt: 1,
        lastUpdated: 1,
      } as never);
    });
    const before = await everything(t);
    expect(before.scheduled).toEqual([]);

    const other = t.withIdentity(OTHER);
    await expect(other.mutation(api.myslabsConnect.setMinimum, { cents: -1 })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setMinimum, { cents: 12.5 })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setShipping, { cents: -100 })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setShipping, { cents: Number.NaN })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setOffers, { on: "yes" as never })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setMinimumOffer, { percent: 0 })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setMinimumOffer, { percent: 101 })).rejects.toThrow();
    await expect(other.mutation(api.myslabsConnect.setMinimumOffer, { percent: 70.5 })).rejects.toThrow();
    // MySlabs is not hooked up on this deployment, and then a paste that is no key at all.
    expect(await other.action(api.myslabsConnect.saveKey, { key: "cGFzdGVk" })).toMatchObject({ ok: false });
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    expect(await other.action(api.myslabsConnect.saveKey, { key: "   " })).toMatchObject({ ok: false });
    expect(await other.action(api.myslabsConnect.saveKey, { key: "x".repeat(1025) })).toMatchObject({ ok: false });
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    expect(await other.action(api.myslabsConnect.saveKey, { key: "cGFzdGVk" })).toMatchObject({ ok: false });

    await drainScheduled(t);
    expect(await everything(t)).toEqual(before);
    expect(fetched).toEqual([]);
  });
});

// NEO-774 — "Not on MySlabs? List it" acts on the CALLER's own held card. An
// anonymous call and another signed-in collector's call each leave the link
// `posting`, the hold in place, and the outbox empty.
describe("NEO-774 — a refused MySlabs release leaves the link posting, the hold in place and the outbox empty", () => {
  const OWNER_ID = "myslabs_owner_774";
  const OTHER = { subject: "myslabs_other_774", issuer: "https://clerk.example.com", tokenIdentifier: "clerk|myslabs_other_774" };

  test("anonymous and another collector are refused, and nothing changes", async () => {
    const t = convexTest(schema, modules);
    const { cardId } = await t.run(async (ctx) => {
      const sport = await ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, children: [], lastUpdated: 1 });
      const variant = await ctx.db.insert("selectorOptions", { level: "variantType", value: "Base", platformData: {}, children: [], lastUpdated: 1 });
      const cardId = await ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: "1",
        cardName: "Player 1",
        listingTitle: "2021 Topps #1",
        features: { season: "2021" },
        sportId: sport,
        platformData: {},
        isCustom: false,
        sortOrder: 0,
        lastUpdated: 1,
      } as never);
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER_ID,
        cardId,
        listingKey: "R-A",
        target: { kind: "raw", condition: "A" },
        sku: "NB3-owner-card-R-A",
        status: "posting",
        lastUpdated: 1,
      } as never);
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: OWNER_ID,
        variantId: variant,
        platform: "myslabs",
        status: "idle",
        conditionsPushed: [],
        problems: [{ cardId, reason: "mayBeListed" }],
        problemsTotal: 1,
        counts: { listed: 0, pushed: 0, zeroed: 0, skipped: 1 },
        lastUpdated: 1,
      } as never);
      return { cardId };
    });
    const snapshot = () =>
      t.run(async (ctx) => ({
        links: await ctx.db.query("myslabsListingLinks").collect(),
        syncs: await ctx.db.query("marketplaceListingSyncs").collect(),
        outbox: await ctx.db.query("listingOutbox").collect(),
        scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
      }));
    const before = await snapshot();
    expect(before.links[0].status).toBe("posting");

    expect(await t.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId })).toMatchObject({ ok: false });
    expect(await t.withIdentity(OTHER).mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId })).toMatchObject({ ok: false });

    await drainScheduled(t);
    const after = await snapshot();
    expect(after).toEqual(before);
    expect(after.outbox).toEqual([]);
    expect(after.links[0].status).toBe("posting");
    expect(after.syncs[0].problems).toEqual([{ cardId, reason: "mayBeListed" }]);
  });
});

// NEO-982 — `markFixed` writes only the caller's own stuck link. An anonymous
// call and another signed-in collector's call, for either site, leave the link,
// the sync record, the outbox and the scheduler as they were.
describe("NEO-982 — a refused markFixed writes nothing", () => {
  const OWNER_ID = "stuck_owner_982";
  const OTHER = { subject: "stuck_other_982", issuer: "https://clerk.example.com", tokenIdentifier: "clerk|stuck_other_982" };

  test("anonymous and another collector are refused on eBay and MySlabs, and nothing changes", async () => {
    const t = convexTest(schema, modules);
    const linkIds = await t.run(async (ctx) => {
      const sport = await ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, children: [], lastUpdated: 1 });
      const variant = await ctx.db.insert("selectorOptions", { level: "variantType", value: "Base", platformData: {}, children: [], lastUpdated: 1 });
      const cardId = await ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: "1",
        cardName: "Player 1",
        listingTitle: "2021 Topps #1",
        features: { season: "2021" },
        sportId: sport,
        platformData: {},
        isCustom: false,
        sortOrder: 0,
        lastUpdated: 1,
      } as never);
      const stuck = { kind: "up" as const, at: 1 };
      const ebay = await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER_ID,
        platform: "ebay",
        cardId,
        conditionCode: "NM",
        sku: "NB2-card-NM",
        offerId: "O1",
        listingId: "110123456789",
        status: "live",
        stuck,
        lastUpdated: 1,
      } as never);
      const myslabs = await ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER_ID,
        cardId,
        listingKey: "R-A",
        target: { kind: "raw", condition: "A" },
        sku: "NB3-owner-card-R-A",
        slabId: "8675309",
        status: "live",
        stuck,
        lastUpdated: 1,
      } as never);
      for (const platform of ["ebay", "myslabs"] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER_ID, platform, listingStartedAt: 1, lastUpdated: 1 });
        await ctx.db.insert("marketplaceListingSyncs", {
          ownerId: OWNER_ID,
          variantId: variant,
          platform,
          status: "idle",
          conditionsPushed: [],
          problems: [{ cardId, reason: "rejected", detail: "no", stillUp: true }],
          problemsTotal: 1,
          counts: { listed: 1, pushed: 0, zeroed: 0, skipped: 1 },
          lastUpdated: 1,
        } as never);
      }
      return { ebay, myslabs };
    });
    const snapshot = () =>
      t.run(async (ctx) => ({
        ebayLinks: await ctx.db.query("marketplaceListingLinks").collect(),
        myslabsLinks: await ctx.db.query("myslabsListingLinks").collect(),
        syncs: await ctx.db.query("marketplaceListingSyncs").collect(),
        outbox: await ctx.db.query("listingOutbox").collect(),
        scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
      }));
    const before = await snapshot();
    expect(before.ebayLinks[0].stuck).toBeDefined();
    expect(before.myslabsLinks[0].stuck).toBeDefined();

    for (const platform of ["ebay", "myslabs"] as const) {
      const args = { platform, linkId: linkIds[platform] };
      expect(await t.mutation(api.stuckListings.markFixed, args)).toMatchObject({ ok: false });
      expect(await t.withIdentity(OTHER).mutation(api.stuckListings.markFixed, args)).toMatchObject({ ok: false });
    }

    await drainScheduled(t);
    expect(await snapshot()).toEqual(before);
  });
});

// NEO-819 — the fake MySlabs vacation control acts on the CALLER's own namespace
// only. An anonymous call, a deployment with the testing gate unset, a
// deployment whose MySlabs is not the fake and a non-boolean `on` are each
// refused before any request leaves for the fake.
describe("NEO-819 — a refused fake MySlabs vacation control sends nothing to the fake", () => {
  const CALLER = { subject: "myslabs_vacation_819", issuer: "https://clerk.example.com", tokenIdentifier: "clerk|myslabs_vacation_819" };

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test("anonymous, ungated, not-the-fake and a bad `on` are all refused with no fetch", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      fetched.push(String(input));
      return new Response("{}", { status: 200 });
    });
    const t = convexTest(schema, modules);
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("MYSLABS_ENVIRONMENT", "fake");
    await expect(t.action(api.testing.setMyMyslabsVacation, { on: true })).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(CALLER).action(api.testing.setMyMyslabsVacation, { on: "yes" as never })).rejects.toThrow();
    await expect(
      t.withIdentity(CALLER).action(api.testing.setMyMyslabsVacation, { on: true, ns: "someone-else" } as never),
    ).rejects.toThrow();
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    await expect(t.withIdentity(CALLER).action(api.testing.setMyMyslabsVacation, { on: true })).rejects.toThrow(/does not talk to the fake MySlabs/);
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(t.withIdentity(CALLER).action(api.testing.setMyMyslabsVacation, { on: true })).rejects.toThrow(/not enabled/);
    expect(fetched).toEqual([]);
  });
});

/**
 * NEO-771 — `teamColorSources.chooseColorSource` is the only public action in
 * its module and it spends our egress on a stored URL. Pinned beside
 * `fetchCardChecklist`: refused with no identity and for a signed-in non-admin,
 * and the refusal persists nothing. The admin control proves the pin is not
 * vacuous (the same call, passing the gate, is the thing being refused).
 */
describe("NEO-771 — chooseColorSource requires an admin identity", () => {
  async function seedTeam(t: ReturnType<typeof convexTest>) {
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
        colorCandidates: [{ name: "huskies", url: "https://teamcolorcodes.com/huskies-colors/" }],
        lastUpdated: 1_700_000_000_000,
      });
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("rejects a caller with no identity, before any fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const t = convexTest(schema, modules);
    const teamId = await seedTeam(t);

    await expect(
      t.action(api.teamColorSources.chooseColorSource, { teamId, candidateIndex: 0 }),
    ).rejects.toThrow(/not authenticated/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await t.run(async (ctx) => ctx.db.get(teamId)))!.colors).toBeUndefined();
  });

  test("rejects a signed-in caller who is not an admin, before any fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const t = convexTest(schema, modules);
    const teamId = await seedTeam(t);

    await expect(
      t
        .withIdentity(MEMBER)
        .action(api.teamColorSources.chooseColorSource, { teamId, candidateIndex: 0 }),
    ).rejects.toThrow(/admin access required/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await t.run(async (ctx) => ctx.db.get(teamId)))!.colors).toBeUndefined();
  });

  test("an admin passes the gate and reaches the fetch", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404, text: async () => "" }) as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);
    const t = convexTest(schema, modules);
    const teamId = await seedTeam(t);

    await expect(
      t.withIdentity(ADMIN).action(api.teamColorSources.chooseColorSource, { teamId, candidateIndex: 0 }),
    ).resolves.toBe("unreadable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// NEO-764 — the buyer's scan page: an anonymous holder of a token reads one
// label's scans and nothing else about it.
// ---------------------------------------------------------------------------

describe("NEO-764 — publicTracking.scanPage never ships a label's private fields", () => {
  const SCAN_TOKEN = "Qw3_-Er5Ty7Ui9Op1As2Df";
  const NOW = 1_700_000_000_000;

  test("every forbidden field is seeded with a distinctive value and none of its key or value comes back", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("labelPurchases", {
        userId: "user_guard_seller_7f3a",
        easypostShipmentId: "shp_guard_7f3a9c",
        trackingCode: "9400guard7f3a9c000000000000",
        costCents: 73917,
        weightOz: 48211,
        toAddress: {
          name: "Guardname Recipient",
          company: "Guardco Holdings",
          line1: "7391 Guardline Boulevard",
          line2: "Guardsuite 4821",
          city: "Guardcity",
          state: "ZX",
          postalCode: "73917",
          country: "ZZ",
        },
        labelUrl: "https://guard-labels.invalid/7f3a9c.png",
        purchasedAt: NOW,
        trackerId: "trk_guard_7f3a9c",
        trackingStatus: "in_transit",
        trackingStatusDetail: "guard_status_detail_7f3a",
        trackerUpdatedAt: 1_711_111_111_111,
        lastScanAt: 1_722_222_222_222,
        estDeliveryAt: 1_777_777_777_777,
        publicTrackingUrl: "https://guard-tracking.invalid/7f3a9c",
        lastRefreshAt: 1_733_333_333_333,
        scans: [
          {
            at: NOW,
            status: "in_transit",
            message: "Arrived at USPS Regional Facility",
            city: "TACOMA",
            state: "WA",
            zip: "98409-guardzip",
            country: "GUARDCOUNTRY",
          },
        ],
        scanPageToken: SCAN_TOKEN,
      });
      // The seller's public profile: only its name (and logo) may come back.
      await ctx.db.insert("publicProfiles", {
        userId: "user_guard_seller_7f3a",
        username: "guard-handle-7f3a",
        displayName: "Guard Store Name",
        photoUrl: "https://guard-photos.invalid/logo.png",
        tagline: "guardtagline7f3a",
        brandColor1: "#7f3a9c",
        brandColor2: "#9c3a7f",
        ebayUrl: "https://guard-ebay.invalid/7f3a",
        buySportsCardsUrl: "https://guard-bsc.invalid/7f3a",
        sportlotsUrl: "https://guard-sl.invalid/7f3a",
        mySlabsUrl: "https://guard-slabs.invalid/7f3a",
        myCardPostUrl: "https://guard-post.invalid/7f3a",
        paypalUsername: "guardpaypal7f3a",
        paypalEmail: "guardpaypal7f3a@guard.invalid",
        venmoUsername: "guardvenmo7f3a",
        cashAppUsername: "guardcashapp7f3a",
        twitterUrl: "https://guard-twitter.invalid/7f3a",
        instagramUrl: "https://guard-insta.invalid/7f3a",
        tiktokUrl: "https://guard-tiktok.invalid/7f3a",
        youtubeUrl: "https://guard-youtube.invalid/7f3a",
        facebookUrl: "https://guard-fb.invalid/7f3a",
        threadsUrl: "https://guard-threads.invalid/7f3a",
        createdAt: NOW,
        updatedAt: NOW,
      });
    });

    const result = await t.query(api.publicTracking.scanPage, { token: SCAN_TOKEN });
    expect(result).not.toBeNull();
    const text = JSON.stringify(result);

    // The answer is the allowlist and nothing more: exactly these keys.
    expect(Object.keys(result!).sort()).toEqual(["purchasedAt", "scans", "seller", "status"]);
    expect(Object.keys(result!.seller!).sort()).toEqual(["name", "photoUrl"]);
    expect(text).toContain("Arrived at USPS Regional Facility");
    // ...plus the seller's store name and logo, and the purchase date.
    expect(text).toContain("Guard Store Name");
    expect(text).toContain("guard-photos.invalid/logo.png");

    for (const key of [
      "zip",
      "country",
      "trackingCode",
      "toAddress",
      "company",
      "line1",
      "line2",
      "postalCode",
      "userId",
      "easypostShipmentId",
      "trackerId",
      "costCents",
      "weightOz",
      "labelUrl",
      "publicTrackingUrl",
      "estDeliveryAt",
      "trackingStatusDetail",
      "scanPageToken",
      "username",
      "displayName",
      "tagline",
      "brandColor1",
      "brandColor2",
      "paypalUsername",
      "paypalEmail",
      "twitterUrl",
      "ebayUrl",
      "trackerUpdatedAt",
      "lastScanAt",
      "lastRefreshAt",
    ]) {
      expect(text, `key ${key}`).not.toContain(`"${key}"`);
    }

    for (const value of [
      "user_guard_seller_7f3a",
      "shp_guard_7f3a9c",
      "9400guard7f3a9c000000000000",
      "73917",
      "48211",
      "Guardname Recipient",
      "Guardco Holdings",
      "7391 Guardline Boulevard",
      "Guardsuite 4821",
      "Guardcity",
      "ZX",
      "ZZ",
      "guard-labels.invalid",
      "trk_guard_7f3a9c",
      "guard_status_detail_7f3a",
      "1777777777777",
      "1711111111111",
      "1722222222222",
      "1733333333333",
      "guard-tracking.invalid",
      "guard-handle-7f3a",
      "guardtagline7f3a",
      "#7f3a9c",
      "#9c3a7f",
      "guard-ebay.invalid",
      "guard-bsc.invalid",
      "guard-sl.invalid",
      "guard-slabs.invalid",
      "guard-post.invalid",
      "guardpaypal7f3a",
      "guardvenmo7f3a",
      "guardcashapp7f3a",
      "guard-twitter.invalid",
      "guard-insta.invalid",
      "guard-tiktok.invalid",
      "guard-youtube.invalid",
      "guard-fb.invalid",
      "guard-threads.invalid",
      "98409-guardzip",
      "GUARDCOUNTRY",
      SCAN_TOKEN,
    ]) {
      expect(text, `value ${value}`).not.toContain(value);
    }
  });
});

// ---------------------------------------------------------------------------
// NEO-810 — the buyer's order page: the holder of an order's own token reads
// that order's ship state, its tracking and its cards, and nothing about the
// order's money, ids or marketplace, nor about the label it sits on.
// ---------------------------------------------------------------------------

describe("NEO-810 — publicTracking.scanPage on an order's token never ships an order's or a label's private fields", () => {
  const ORDER_TOKEN = "Of3_-Er5Ty7Ui9Op1As2Df";
  const LABEL_TOKEN = "Lg3_-Er5Ty7Ui9Op1As2Df";
  const OTHER_ORDER_TOKEN = "Ob3_-Er5Ty7Ui9Op1As2Df";
  const OWNER = "user_guard_order_seller_6c2d";
  const NOW = 1_700_000_000_000;

  test("the answer is the allowlist, and every forbidden key and value is absent", async () => {
    const t = convexTest(schema, modules);
    const { labelId, saleId, otherSaleId } = await t.run(async (ctx) => {
      const labelId = await ctx.db.insert("labelPurchases", {
        userId: OWNER,
        easypostShipmentId: "shp_guard_order_6c2d",
        trackingCode: "9400guardorder6c2d00000000",
        costCents: 62911,
        weightOz: 62917,
        toAddress: {
          name: "Orderguard Recipient",
          company: "Orderguardco",
          line1: "6291 Orderguard Boulevard",
          line2: "Orderguardsuite 6293",
          city: "Orderguardcity",
          state: "ZX",
          postalCode: "62921",
          country: "ZZ",
        },
        labelUrl: "https://guard-order-labels.invalid/6c2d.png",
        purchasedAt: NOW,
        trackerId: "trk_guard_order_6c2d",
        trackingStatus: "in_transit",
        publicTrackingUrl: "https://guard-order-tracking.invalid/6c2d",
        scans: [{ at: NOW, status: "in_transit", message: "Arrived at USPS Regional Facility", city: "TACOMA", state: "WA" }],
        scanPageToken: LABEL_TOKEN,
      });
      const saleId = await ctx.db.insert("marketplaceSales", {
        ownerId: OWNER,
        platform: "bsc",
        orderId: "guard-order-id-6c2d",
        orderNo: "GO-6291",
        orderDate: 1_744_444_444_444,
        status: "GUARD_ORDER_STATUS",
        totals: { subtotalCents: 62939, shippingCents: 62941, feesCents: 62947, netCents: 62951, totalCents: 62957 },
        items: [
          {
            platformCardId: "guard-order-platform-card-6c2d",
            condition: "guard_order_condition",
            quantity: 1,
            priceCents: 62963,
            sellerSku: "guard-order-sku-6c2d",
            applied: false,
            listed: { year: "2024", setName: "Guard Order Set", players: "Guard Order Player", cardNo: "GO7" },
          },
        ],
        firstSeenAt: 1_777_777_777_777,
        lastUpdated: 1_788_888_888_888,
        labelPurchaseId: labelId,
        trackPageToken: ORDER_TOKEN,
      });
      // A second order on the same label: nothing of it may reach the first one's page.
      const otherSaleId = await ctx.db.insert("marketplaceSales", {
        ownerId: OWNER,
        platform: "bsc",
        orderId: "guard-other-order-id-6c2d",
        orderNo: "GO-OTHER-6293",
        orderDate: 1_755_555_555_555,
        status: "GUARD_OTHER_STATUS",
        totals: { totalCents: 62971 },
        items: [
          {
            platformCardId: "guard-other-platform-card-6c2d",
            condition: "guard_other_condition",
            quantity: 1,
            priceCents: 62977,
            applied: false,
            listed: { year: "2023", setName: "Guard Other Set", players: "Guard Other Player", cardNo: "GX9" },
          },
        ],
        firstSeenAt: 1_766_666_666_666,
        lastUpdated: 1_799_999_999_999,
        labelPurchaseId: labelId,
        trackPageToken: OTHER_ORDER_TOKEN,
      });
      await ctx.db.insert("publicProfiles", {
        userId: OWNER,
        username: "guard-order-handle-6c2d",
        displayName: "Guard Order Store",
        createdAt: NOW,
        updatedAt: NOW,
      });
      return { labelId, saleId, otherSaleId };
    });

    const result = await t.query(api.publicTracking.scanPage, { token: ORDER_TOKEN });
    expect(result).not.toBeNull();
    const text = JSON.stringify(result);

    // The words the page is for.
    expect(text).toContain("GO-6291");
    expect(text).toContain("Guard Order Player");
    expect(text).toContain("Guard Order Store");
    expect(text).toContain("Arrived at USPS Regional Facility");
    expect(result!.order!.orderDate).toBe(1_744_444_444_444);

    // Exactly the allowlist: no platform among the order's keys. (The top-level
    // `status` is the label's public tracking status, so it is not a forbidden key.)
    expect(Object.keys(result!.order!).sort()).toEqual(["lines", "more", "orderDate", "orderNo", "shipState"]);

    for (const key of [
      "_id",
      "_creationTime",
      "ownerId",
      "userId",
      "platform",
      "orderId",
      "totals",
      "priceCents",
      "platformCardId",
      "sellerSku",
      "condition",
      "applied",
      "labelPurchaseId",
      "trackPageToken",
      "scanPageToken",
      "toAddress",
      "line1",
      "line2",
      "postalCode",
      "company",
      "trackingCode",
      "publicTrackingUrl",
      "labelUrl",
      "easypostShipmentId",
      "trackerId",
      "costCents",
      "weightOz",
      "username",
      "displayName",
    ]) {
      expect(text, `key ${key}`).not.toContain(`"${key}"`);
    }
    for (const value of [
      OWNER,
      ORDER_TOKEN,
      LABEL_TOKEN,
      OTHER_ORDER_TOKEN,
      saleId as string,
      otherSaleId as string,
      labelId as string,
      "guard-order-id-6c2d",
      "GUARD_ORDER_STATUS",
      "guard_order_condition",
      "guard-order-platform-card-6c2d",
      "guard-order-sku-6c2d",
      "62939",
      "62941",
      "62947",
      "62951",
      "62957",
      "62963",
      "1777777777777",
      "1788888888888",
      "Orderguard Recipient",
      "Orderguardco",
      "6291 Orderguard Boulevard",
      "Orderguardsuite 6293",
      "Orderguardcity",
      "62921",
      "62911",
      "62917",
      "9400guardorder6c2d",
      "shp_guard_order_6c2d",
      "trk_guard_order_6c2d",
      "guard-order-labels.invalid",
      "guard-order-tracking.invalid",
      "guard-order-handle-6c2d",
      // The second order on the label: none of it.
      "GO-OTHER-6293",
      "Guard Other Player",
      "Guard Other Set",
      "guard-other-order-id-6c2d",
      "GUARD_OTHER_STATUS",
      "guard-other-platform-card-6c2d",
      "62971",
      "62977",
      "1755555555555",
    ]) {
      expect(text, `value ${value}`).not.toContain(value);
    }
  });
});

// ---------------------------------------------------------------------------
// NEO-800 — the buyer's packing list: a holder of the token AND an order number
// reads the cards in that order and nothing else about it.
// ---------------------------------------------------------------------------

describe("NEO-800 — publicTracking.packingList never ships an order's or a label's private fields", () => {
  const PACK_TOKEN = "Pg3_-Er5Ty7Ui9Op1As2Df";
  const PACK_OWNER = "user_guard_packing_seller_5b8e";
  const NOW = 1_700_000_000_000;

  test("the answer is the allowlist, key by key, and every forbidden value is absent", async () => {
    const t = convexTest(schema, modules);
    const fx = await seedCollectionCatalog(t);
    const { labelId, saleId } = await t.run(async (ctx) => {
      const labelId = await ctx.db.insert("labelPurchases", {
        userId: PACK_OWNER,
        easypostShipmentId: "shp_guard_pack_5b8e",
        trackingCode: "9400guardpack5b8e0000000000",
        costCents: 51733,
        weightOz: 61211,
        toAddress: {
          name: "Packguard Recipient",
          line1: "5173 Packguard Boulevard",
          city: "Packguardcity",
          state: "ZX",
          postalCode: "51733",
          country: "ZZ",
        },
        labelUrl: "https://guard-pack-labels.invalid/5b8e.png",
        purchasedAt: NOW,
        scanPageToken: PACK_TOKEN,
      });
      const saleId = await ctx.db.insert("marketplaceSales", {
        ownerId: PACK_OWNER,
        platform: "bsc",
        orderId: "guard-pack-order-id-5b8e",
        orderNo: "GP-5173",
        orderDate: 1_744_444_444_444,
        status: "GUARD_PACK_STATUS",
        totals: { subtotalCents: 61739, shippingCents: 61741, feesCents: 61747, netCents: 61751, totalCents: 61757 },
        items: [
          {
            platformCardId: "guard-pack-platform-card-5b8e",
            cardId: fx.gooden1,
            condition: "guard_pack_condition",
            quantity: 3,
            priceCents: 61763,
            sellerSku: "guard-pack-sku-5b8e",
            applied: true,
            appliedAt: 1_755_555_555_555,
            pulledAt: 1_766_666_666_666,
            lastOnes: true,
            shortBy: 61769,
          },
          {
            platformCardId: "guard-pack-listed-card-5b8e",
            condition: "guard_pack_condition",
            quantity: 1,
            priceCents: 61781,
            applied: false,
            problem: "unmatched",
            listed: {
              sport: "Guardpacksport",
              sportId: fx.sportId,
              year: "2021",
              setName: "Guard Pack Set",
              players: "Guard Pack Player",
              cardNo: "GP7",
              variant: "Base",
              variantName: "Guard Pack Variant",
              title: "Guard Pack Title",
            },
          },
        ],
        pullOpen: true,
        firstSeenAt: 1_777_777_777_777,
        lastUpdated: 1_788_888_888_888,
        labelPurchaseId: labelId,
      });
      await ctx.db.insert("publicProfiles", {
        userId: PACK_OWNER,
        username: "guard-pack-handle-5b8e",
        displayName: "Guard Pack Store",
        createdAt: NOW,
        updatedAt: NOW,
      });
      return { labelId, saleId };
    });

    const result = await t.query(api.publicTracking.packingList, { token: PACK_TOKEN, order: "#gp-5173" });
    expect(result).not.toBeNull();
    const text = JSON.stringify(result);

    // Exactly the allowlist.
    expect(Object.keys(result!).sort()).toEqual(["lines", "more", "orderNo"]);
    expect(Object.keys(result!.lines[0]).sort()).toEqual(["card", "quantity"]);
    expect(Object.keys(result!.lines[0].card!).sort()).toEqual([
      "cardName",
      "cardNumber",
      "players",
      "season",
      "setName",
      "variant",
    ]);
    expect(Object.keys(result!.lines[1]).sort()).toEqual(["listed", "quantity"]);
    expect(Object.keys(result!.lines[1].listed!).sort()).toEqual([
      "cardNo",
      "players",
      "setName",
      "title",
      "variant",
      "variantName",
      "year",
    ]);
    // The words it is for.
    expect(text).toContain("GP-5173");
    expect(text).toContain("Guard Pack Player");

    for (const key of [
      "_id",
      "_creationTime",
      "ownerId",
      "userId",
      "platform",
      "orderId",
      "status",
      "totals",
      "priceCents",
      "platformCardId",
      "sellerSku",
      "condition",
      "applied",
      "appliedAt",
      "pulledAt",
      "lastOnes",
      "shortBy",
      "problem",
      "pullOpen",
      "firstSeenAt",
      "lastUpdated",
      "labelPurchaseId",
      "orderDate",
      "sport",
      "sportId",
      "cardId",
      "from",
      "scanPageToken",
      "toAddress",
      "trackingCode",
      "username",
      "displayName",
      "teams",
      "features",
      "printRun",
      "listingTitle",
    ]) {
      expect(text, `key ${key}`).not.toContain(`"${key}"`);
    }
    for (const value of [
      PACK_OWNER,
      PACK_TOKEN,
      saleId as string,
      labelId as string,
      fx.gooden1 as string,
      fx.sportId as string,
      "guard-pack-order-id-5b8e",
      "GUARD_PACK_STATUS",
      "guard_pack_condition",
      "guard-pack-platform-card-5b8e",
      "guard-pack-listed-card-5b8e",
      "guard-pack-sku-5b8e",
      "Guardpacksport",
      "61739",
      "61741",
      "61747",
      "61751",
      "61757",
      "61763",
      "61769",
      "61781",
      "1744444444444",
      "1755555555555",
      "1766666666666",
      "1777777777777",
      "1788888888888",
      "Packguard Recipient",
      "5173 Packguard Boulevard",
      "Packguardcity",
      "51733",
      "9400guardpack5b8e",
      "shp_guard_pack_5b8e",
      "guard-pack-labels.invalid",
      "guard-pack-handle-5b8e",
      "Guard Pack Store",
      "bsc-ref-1",
      "SKU-1",
      "BSC Team",
      "Pending Team",
      "platform-attr",
    ]) {
      expect(text, `value ${value}`).not.toContain(value);
    }
  });

  test("a wrong order, a wrong token and another owner's linked order are the same null", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const labelId = await ctx.db.insert("labelPurchases", {
        userId: PACK_OWNER,
        easypostShipmentId: "shp_guard_pack_miss",
        trackingCode: "miss",
        costCents: 1,
        weightOz: 1,
        toAddress: { name: "N", line1: "1", city: "C", state: "ZX", postalCode: "1", country: "ZZ" },
        labelUrl: "https://guard-pack-labels.invalid/miss.png",
        purchasedAt: NOW,
        scanPageToken: PACK_TOKEN,
      });
      await ctx.db.insert("marketplaceSales", {
        ownerId: "someone_else_entirely",
        platform: "bsc",
        orderId: "x",
        orderNo: "THEIRS-1",
        orderDate: NOW,
        status: "SHIPPED",
        totals: {},
        items: [],
        firstSeenAt: NOW,
        lastUpdated: NOW,
        labelPurchaseId: labelId,
      });
    });

    const misses = [
      await t.query(api.publicTracking.packingList, { token: PACK_TOKEN, order: "THEIRS-1" }),
      await t.query(api.publicTracking.packingList, { token: PACK_TOKEN, order: "NOPE" }),
      await t.query(api.publicTracking.packingList, { token: "Qq3_-Er5Ty7Ui9Op1As2Df", order: "THEIRS-1" }),
      await t.query(api.publicTracking.packingList, { token: "", order: "THEIRS-1" }),
      await t.query(api.publicTracking.packingList, { token: PACK_TOKEN, order: "" }),
    ];
    for (const miss of misses) expect(miss).toBeNull();
  });
});

/**
 * NEO-779 (S5) — Set Up's link-mode inputs do not move an admin gate. A
 * `fromNbCards` fetch, a `linkExisting` parallel build and a commit that claims
 * an NB card (`nbCardId`) are refused for no identity and for a signed-in
 * non-admin, and nothing is written, scheduled or attached.
 */
describe("NEO-779 — the link-mode inputs are admin-only; a refused call writes nothing", () => {
  async function seedLinkWorld(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Link Set",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      await ctx.db.insert("setUpRuns", {
        setId,
        startedByUserId: "someone",
        startedAt: 1_700_000_000_000,
        lastActivityAt: 1_700_000_000_000,
        linking: true,
      });
      const insertId = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Anime",
        parentId: setId,
        platformData: { bsc: { b0: "anime" } },
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const parallelId = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Anime Kanji",
        parentId: insertId,
        platformData: { bsc: { b0: "anime-kanji" } },
        platformFacets: { bsc: { b0: "variantName" } },
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: setId,
        cardNumber: "1",
        cardName: "Elly De La Cruz",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 1_700_000_000_000,
      });
      const parallelCardId = await insertTestCard(ctx, {
        selectorOptionId: parallelId,
        cardNumber: "1",
        cardName: "Elly De La Cruz",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 1_700_000_000_000,
      });
      return { sportId, setId, parallelId, cardId, parallelCardId };
    });
  }

  const identities = (t: ReturnType<typeof convexTest>) =>
    [
      [t, /not authenticated/i],
      [t.withIdentity(MEMBER), /admin access required/i],
    ] as const;

  test("fetchCardChecklist with fromNbCards writes no candidate", async () => {
    const t = convexTest(schema, modules);
    const { setId } = await seedLinkWorld(t);
    for (const [caller, message] of identities(t)) {
      await expect(
        caller.action(api.selectorOptions.fetchCardChecklist, {
          selectorOptionId: setId,
          fromNbCards: true,
        }),
      ).rejects.toThrow(message);
    }
    expect(await t.run((ctx) => ctx.db.query("checklistCandidates").collect())).toHaveLength(0);
  });

  test("buildParallelChecklist with linkExisting deletes, adds and attaches nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, parallelCardId } = await seedLinkWorld(t);
    for (const [caller, message] of identities(t)) {
      await expect(
        caller.action(api.parallelChecklistBuild.buildParallelChecklist, {
          parallelId,
          linkExisting: true,
        }),
      ).rejects.toThrow(message);
    }
    const cards = await t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", parallelId))
        .collect(),
    );
    expect(cards.map((c) => c._id)).toEqual([parallelCardId]);
    expect(cards[0].platformData).toEqual({});
  });

  test("commitCardChecklist with an nbCardId card links, renames and inserts nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, setId, cardId } = await seedLinkWorld(t);
    const before = await t.run((ctx) => ctx.db.get(cardId));
    for (const [caller, message] of identities(t)) {
      await expect(
        caller.action(api.selectorOptions.commitCardChecklist, {
          selectorOptionId: setId,
          sportId,
          cards: [
            {
              cardNumber: "1",
              cardName: "Renamed By Attacker",
              teams: [],
              players: [],
              attributes: [],
              platformData: { bsc: { ref: "bsc-1", setId: "s" } },
              nbCardId: cardId,
              applyFields: ["cardName"],
              baseVersion: before!.lastUpdated,
            },
          ],
        }),
      ).rejects.toThrow(message);
    }
    const rows = await t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", setId))
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(before);
  });
});

/**
 * NEO-787 — `usageEvents.record` is the one public door to a PostHog event.
 * An anonymous caller is refused and nothing is scheduled: no `captureEvent`
 * is queued for a forged event, even on a deployment that sends them.
 */
describe("NEO-787 — an anonymous usageEvents.record is refused and schedules no capture", () => {
  beforeEach(() => {
    usageEventEnvOn();
  });
  afterEach(() => {
    usageEventEnvOff();
  });

  test.each([
    ["sign_up", { event: "sign_up" as const }],
    ["spine_printed", { event: "spine_printed" as const, labels: 5 }],
    ["label_printed", { event: "label_printed" as const, kind: "address" as const }],
  ])("%s", async (_name, args) => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.usageEvents.record, args)).rejects.toThrow(/not authenticated/i);
    expect(await scheduledUsageEvents(t)).toEqual([]);
  });
});

/**
 * NEO-815 — the big box's two doors a stranger can knock on. `startBoxSort` is
 * the one anonymous mutation that can start work (a build of a box's section
 * rows), and `ensureBoxSections({ rebuild: true })` can throw a box's rows away.
 * What these pin is the property that survives however a refusal is reported:
 * the box's `sections`, its section rows and the scheduler are exactly as they
 * were. The fixture holds real section rows (lines added through the writer), so
 * "unchanged" cannot mean "there was nothing to change".
 */
describe("NEO-815 — startBoxSort and ensureBoxSections({ rebuild }) touch nothing they must not", () => {
  type T = ReturnType<typeof convexTest>;
  const ME = { subject: "collector_neo815_me" };
  const THEM = { subject: "collector_neo815_them" };
  const BIG = { lines: 2001, copies: 2001 };
  const zero = { lines: 0, copies: 0 };
  const buildingState = (token: string, lastTime: number) => ({
    state: "building" as const,
    token,
    phase: "walk" as const,
    slot: 0,
    time: 0,
    lastTime,
    rows: [zero, zero, zero, zero, zero],
    unplaced: zero,
    version: 3,
  });

  async function world() {
    const t = convexTest(schema, modules);
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
    const me = t.withIdentity(ME);
    await me.mutation(api.collectionContainers.ensureSystem, {});
    await me.mutation(api.publicProfile.upsertPublicProfile, { username: "ace815" });
    const makeBox = async (name: string, visibility: "public" | "private") => {
      const { containerId } = await me.mutation(api.collectionContainers.create, { kind: "box", name });
      // Lines through the writer: the box's section rows are real and non-empty.
      await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: containerId, slot: 1 } as never });
      await me.mutation(api.collection.addLineItem, { cardId: fx.strawberry2, details: { quantity: 2, homeId: containerId, slot: 2 } as never });
      await me.mutation(api.collectionContainers.setVisibility, { containerId, visibility });
      const row = await t.run(async (ctx) => (await ctx.db.get(containerId))!);
      return { id: containerId, path: row.slug! };
    };
    return { t, me, makeBox };
  }

  /** The box's `sections`, every section row and the scheduler: what a refused call must leave as it was. */
  const snapshot = (t: T) =>
    t.run(async (ctx) => ({
      boxes: (await ctx.db.query("collectionContainers").collect()).map((c) => ({ id: c._id, sections: c.sections, count: c.count })),
      rows: await ctx.db.query("collectionBoxSections").collect(),
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));

  test("anonymous startBoxSort on a private box, a small box, a built box and an unknown user changes nothing", async () => {
    const { t, makeBox } = await world();
    const priv = await makeBox("Private", "private");
    const small = await makeBox("Small", "public");
    const built = await makeBox("Built", "public");
    const open = await makeBox("Open", "public");
    await t.run(async (ctx) => {
      // The private and the open box are big with no sections (stale rows stay, as a drift leaves them); the small one is
      // under the line; the built one is big and built.
      await ctx.db.patch(priv.id, { sections: undefined, count: BIG });
      await ctx.db.patch(small.id, { sections: undefined, count: { lines: 5, copies: 5 } });
      await ctx.db.patch(built.id, { count: BIG });
      await ctx.db.patch(open.id, { sections: undefined, count: BIG });
    });
    const before = await snapshot(t);
    expect(before.rows.length).toBeGreaterThanOrEqual(8);
    expect(before.scheduled).toEqual([]);

    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: priv.path });
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: small.path });
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: built.path });
    await t.mutation(api.publicCollection.startBoxSort, { username: "nobody815", path: open.path });
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: "no-such-box-815" });
    expect(await snapshot(t)).toEqual(before);

    // Not vacuous: the same call on the open, public, big, unbuilt box does start a build.
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: open.path });
    const after = await snapshot(t);
    expect(after.boxes.find((b) => b.id === open.id)?.sections).not.toBeUndefined();
    expect(after).not.toEqual(before);
  });

  test("startBoxSort on a box whose build is alive leaves its token and the scheduler alone", async () => {
    const { t, makeBox } = await world();
    const box = await makeBox("Sorting", "public");
    await t.run(async (ctx) => {
      await ctx.db.patch(box.id, { count: BIG, sections: buildingState("live-token", Date.now()) });
    });
    const before = await snapshot(t);
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: box.path });
    const after = await snapshot(t);
    expect(after.boxes.find((b) => b.id === box.id)?.sections).toMatchObject({ state: "building", token: "live-token" });
    expect(after).toEqual(before);
    expect(after.scheduled).toEqual([]);

    // A build that has gone quiet is the one a stranger may restart: the control that the call is not inert.
    await t.run(async (ctx) => {
      await ctx.db.patch(box.id, { sections: buildingState("dead-token", Date.now() - 3 * 60 * 1000) });
    });
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace815", path: box.path });
    const restarted = (await snapshot(t)).boxes.find((b) => b.id === box.id)?.sections;
    expect(restarted).not.toMatchObject({ token: "dead-token" });
  });

  test("ensureBoxSections({ rebuild: true }) from an anonymous caller or a foreign collector is refused and moves nothing", async () => {
    const { t, makeBox } = await world();
    const box = await makeBox("Mine", "public");
    await t.run(async (ctx) => {
      await ctx.db.patch(box.id, { sections: buildingState("live-token", Date.now()) });
    });
    const before = await snapshot(t);
    expect(before.rows.length).toBeGreaterThan(0);

    await expect(t.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: box.id, rebuild: true })).rejects.toThrow(/not authenticated/i);
    await expect(
      t.withIdentity(THEM).mutation(api.collectionBoxSections.ensureBoxSections, { containerId: box.id, rebuild: true }),
    ).rejects.toThrow(/isn't in your collection/);
    const after = await snapshot(t);
    expect(after.boxes.find((b) => b.id === box.id)?.sections).toMatchObject({ token: "live-token" });
    expect(after).toEqual(before);
    expect(after.scheduled).toEqual([]);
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

// NEO-831 — the buyer is anonymous and nothing identifies them; a scan shows
// only a card and its whole-dollar price. These pin the two ends of that: what
// `record` stores, and what `stack` ships.
describe("NEO-831 — in-person sales store no buyer and ship no private seller data", () => {
  test("the stored sale holds only the cart, the lines, the method and the totals", async () => {
    const w = await seedInPersonWorld(convexTest(schema, modules));
    const token = await stickerFor(w, await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 500 }));
    await w.t.mutation(api.inPersonSales.record, {
      username: SELLER_USERNAME,
      cartId: cartId(1),
      lines: [{ token, quantity: 2 }],
      method: "paypal_ff",
      expectedListCents: 1000,
      agreedCents: 900,
    });
    const [row] = await w.t.run((ctx) => ctx.db.query("marketplaceSales").collect());
    expect(Object.keys(row).sort()).toEqual(
      ["_creationTime", "_id", "firstSeenAt", "inPerson", "items", "lastUpdated", "orderDate", "orderId", "orderNo", "ownerId", "platform", "status", "totals"],
    );
    expect(Object.keys(row.inPerson!).sort()).toEqual(["expiresAt", "listCents", "method"]);
    for (const item of row.items) {
      expect(Object.keys(item).sort()).toEqual(["applied", "cardId", "condition", "platformCardId", "priceCents", "quantity"]);
    }
  });

  test("a scan ships the card's display fields, a whole-dollar price and a count: never cents, cost, a box, a copy or an id", async () => {
    const w = await seedInPersonWorld(convexTest(schema, modules));
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 499, costCents: 12345 });
    const token = await stickerFor(w, copy);
    const [row] = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] });
    if (row.state !== "card") throw new Error("expected a card");
    expect(Object.keys(row).sort()).toEqual(["available", "card", "dollars", "state", "token"]);
    expect(Object.keys(row.card).sort()).toEqual(["cardNumber", "cardVariation", "features", "players", "printRun", "set", "variant"]);
    expect(row.dollars).toBe(5);
    const text = JSON.stringify(row);
    for (const secret of [w.box, w.cardA, copy, "12345", "499"]) expect(text).not.toContain(String(secret));
  });

  test("a scan of a card with a photo adds only the thumbnail url to that key set (Jason: \"show the actual cards in the cart\")", async () => {
    const w = await seedInPersonWorld(convexTest(schema, modules));
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 499, costCents: 12345 });
    const token = await stickerFor(w, copy);
    await w.t.run(async (ctx) => {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: SELLER,
        copyId: copy,
        side: "front",
        token: "photoneo831",
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 1_700_000_000_000,
      });
      await ctx.db.patch(copy, { hasPhotos: true });
    });
    const [row] = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] });
    if (row.state !== "card") throw new Error("expected a card");
    expect(Object.keys(row).sort()).toEqual(["available", "card", "dollars", "state", "thumbUrl", "token"]);
    const text = JSON.stringify(row);
    for (const secret of [w.box, w.cardA, copy, "12345", "499"]) expect(text).not.toContain(String(secret));
  });
});

// NEO-831 — a dealer's sticker caption is their own: `forCard` and `set` need a
// signed-in caller before any read, a refused write persists nothing, and one
// dealer's override is never read by, or written through, another.
describe("NEO-831 — stickerCaptions is signed-in only and acts only on the caller's own override", () => {
  test("an anonymous forCard and set are refused, and nothing is written", async () => {
    const w = await seedInPersonWorld(convexTest(schema, modules));
    await expect(w.t.query(api.stickerCaptions.forCard, { cardId: w.cardA })).rejects.toThrow(/Not authenticated/);
    await expect(w.t.mutation(api.stickerCaptions.set, { cardId: w.cardA, caption: "Gold /50" })).rejects.toThrow(
      /Not authenticated/,
    );
    expect(await w.t.run((ctx) => ctx.db.query("stickerCaptions").collect())).toEqual([]);
  });

  test("a signed-in dealer with no copy of the card writes nothing; with one, writes only under their own id", async () => {
    const w = await seedInPersonWorld(convexTest(schema, modules));
    await expect(w.me.mutation(api.stickerCaptions.set, { cardId: w.cardA, caption: "Gold /50" })).rejects.toThrow(
      /Add this card to a box/,
    );
    expect(await w.t.run((ctx) => ctx.db.query("stickerCaptions").collect())).toEqual([]);

    await addCopy(w, w.cardA, { homeId: w.box, minPriceCents: 500 });
    await w.me.mutation(api.stickerCaptions.set, { cardId: w.cardA, caption: "Gold /50" });
    const rows = await w.t.run((ctx) => ctx.db.query("stickerCaptions").collect());
    expect(rows.map((r) => ({ ownerId: r.ownerId, caption: r.caption }))).toEqual([
      { ownerId: "seller_inperson_001", caption: "Gold /50" },
    ]);
    // The other dealer neither sees it nor can clear it.
    expect(await w.them.query(api.stickerCaptions.forCard, { cardId: w.cardA })).toMatchObject({ override: false });
    await expect(w.them.mutation(api.stickerCaptions.set, { cardId: w.cardA, caption: "" })).rejects.toThrow(
      /Add this card to a box/,
    );
    expect(await w.t.run((ctx) => ctx.db.query("stickerCaptions").collect())).toHaveLength(1);
  });

  test("stickerCaptions.ts exports exactly the pinned functions, and each resolves the caller before any read", () => {
    const src = readFileSync(join(__dirname, "stickerCaptions.ts"), "utf8");
    const exported = [...src.matchAll(/export const (\w+) = (query|mutation|action|internalQuery|internalMutation|internalAction)\(/g)].map(
      (m) => `${m[1]}:${m[2]}`,
    );
    expect(exported.sort()).toEqual(["forCard:query", "set:mutation"].sort());
    for (const fn of ["forCard", "set"]) {
      const handler = src.indexOf("handler: async (ctx", src.indexOf(`export const ${fn} = `));
      const body = src.slice(handler);
      const gateAt = body.indexOf("await requireSignedIn(ctx)");
      expect(gateAt, fn).toBeGreaterThan(-1);
      expect(body.slice(0, gateAt), fn).not.toMatch(/ctx\.(db|run\w*|scheduler|storage)/);
    }
  });
});

// NEO-906 — the open pass on the server (`runLeaf`, `runSet`) and the whole-set
// worklist. A refused call must link no player, queue no lookup and schedule
// nothing; and the worklist an admin reads never ships who did what.
describe("NEO-906 — a refused open pass touches nothing; the worklist ships no audit field", () => {
  async function passWorld() {
    const t = convexTest(schema, modules);
    const seeded = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
      // One player answers to the name a card waits on, so an admin pass has a link to write.
      const holder = await addPlayer(ctx, w, "Newguy Rookie Jr", undefined, { aliases: ["Rookie Newguy"] });
      await syncPlayerAliases(ctx, { playerId: holder });
      const baseCard = await printCard(ctx, w, { number: "1", printed: [{ kind: "player", name: "Rookie Newguy" }] });
      const insertCard = await printCard(ctx, w, {
        leaf: w.insert,
        number: "2",
        printed: [{ kind: "player", name: "Other Prospect" }, { kind: "team", name: "Pads" }],
      });
      return { w, holder, baseCard, insertCard };
    });
    return { t, ...seeded };
  }
  type PassWorld = Awaited<ReturnType<typeof passWorld>>;

  const snapshot = (c: PassWorld) =>
    c.t.run(async (ctx) => ({
      cards: await ctx.db.query("cardChecklist").collect(),
      lookups: await ctx.db.query("tidyLookups").collect(),
      players: await ctx.db.query("players").collect(),
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));

  const calls: Array<[string, (c: PassWorld, t: ReturnType<typeof convexTest>) => Promise<unknown>]> = [
    ["tidyOpenPass.runLeaf", (c, t) => t.action(api.tidyOpenPass.runLeaf, { leafId: c.w.base })],
    ["tidyOpenPass.runSet", (c, t) => t.action(api.tidyOpenPass.runSet, { setId: c.w.set })],
  ];

  test.each(calls)("%s refuses a signed-out caller and changes nothing", async (_name, call) => {
    const c = await passWorld();
    const before = await snapshot(c);
    expect(before.cards.length).toBeGreaterThan(0);
    expect(before.cards.some((card) => (card.pendingPlayerNames?.length ?? 0) > 0)).toBe(true);
    await expect(call(c, c.t)).rejects.toThrow(/not authenticated/i);
    expect(await snapshot(c)).toEqual(before);
    expect(before.scheduled).toHaveLength(0);
  });

  test.each(calls)("%s refuses a non-admin and changes nothing", async (_name, call) => {
    const c = await passWorld();
    const before = await snapshot(c);
    await expect(call(c, c.t.withIdentity(MEMBER))).rejects.toThrow(/admin access required/i);
    expect(await snapshot(c)).toEqual(before);
  });

  test("control: an admin's runLeaf does change this fixture, so the refusals above are not vacuous", async () => {
    const c = await passWorld();
    const before = await snapshot(c);
    await c.t.withIdentity(ADMIN).action(api.tidyOpenPass.runLeaf, { leafId: c.w.base });
    await cancelScheduled(c.t);
    expect(await snapshot(c)).not.toEqual(before);
  });

  test("setWorklist's result carries no audit field, though the rows it reads do", async () => {
    const c = await passWorld();
    await c.t.run(async (ctx) => {
      const AUDIT = "user_audit_marker_906";
      await ctx.db.patch(c.baseCard, { teamNoneConfirmedAt: 1, teamNoneConfirmedByUserId: AUDIT });
      await ctx.db.patch(c.w.set, { noTeamDefault: { setAt: 1, setByUserId: AUDIT } });
      await ctx.db.patch(c.w.sport, { teamlessSport: { setAt: 1, setByUserId: AUDIT } });
      await ctx.db.patch(c.holder, { createdByUserId: AUDIT });
      const runId = await ctx.db.insert("setUpRuns", {
        setId: c.w.set,
        startedByUserId: AUDIT,
        startedAt: 1,
        lastActivityAt: 1,
      });
      await ctx.db.insert("setUpJobs", {
        runId,
        setId: c.w.set,
        leafId: c.w.insert,
        kind: "checklist",
        status: "queued",
        attempts: 0,
        updatedAt: 1,
      });
    });
    const out = await c.t.withIdentity(ADMIN).action(api.tidyWorklist.setWorklist, { setId: c.w.set });
    await cancelScheduled(c.t);
    // Not vacuous: the worklist has questions and a build entry to carry them.
    expect(out.questions.length).toBeGreaterThan(0);
    expect(out.leaves.some((l) => l.build !== undefined)).toBe(true);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/UserId/);
    expect(text).not.toMatch(/startedBy/i);
    expect(text).not.toContain("user_audit_marker_906");
  });
});

// NEO-924 — `tidyAnswers.answer` writes with Tidy Up's own writes, so a refused
// caller must reach none of them: no card linked, no player made, no tag saved.
describe("NEO-924 — a refused tidyAnswers.answer call links nothing, makes no player and saves no tag", () => {
  async function answerWorld() {
    const t = convexTest(schema, modules);
    const seeded = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
      const player = await addPlayer(ctx, w, "Ana Test");
      const card = await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Ana Test"], extra: { attributes: ["ZZ"] } });
      return { w, player, card };
    });
    const answers = (c: typeof seeded) => [
      { kind: "linkPlayer" as const, key: "player|ana test|s", printed: "Ana Test", sportId: c.w.sport, playerId: c.player, cardIds: [c.card] },
      { kind: "createPlayer" as const, key: "player|new|s", printed: "Zed Newname", sportId: c.w.sport, cardIds: [c.card] },
      { kind: "tag" as const, key: "unknownTag|zz", token: "ZZ", chip: "ZZ", name: "Zig Zag", cardId: c.card, cardIds: [c.card] },
    ];
    return { t, ...seeded, answers: answers(seeded) };
  }
  const snapshot = (c: Awaited<ReturnType<typeof answerWorld>>) =>
    c.t.run(async (ctx) => ({
      card: await ctx.db.get(c.card),
      players: await ctx.db.query("players").collect(),
      tags: await ctx.db.query("attributeTags").collect(),
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));

  test("an anonymous caller and a non-admin are refused, and nothing is written or scheduled", async () => {
    const c = await answerWorld();
    const before = await snapshot(c);
    expect(before.card?.playerIds).toBeUndefined();
    await expect(c.t.action(api.tidyAnswers.answer, { setId: c.w.set, answers: c.answers })).rejects.toThrow(/not authenticated/i);
    await expect(
      c.t.withIdentity(MEMBER).action(api.tidyAnswers.answer, { setId: c.w.set, answers: c.answers, dryRun: false }),
    ).rejects.toThrow(/admin access required/i);
    expect(await snapshot(c)).toEqual(before);
    expect(before.players).toHaveLength(1);
    expect(before.tags).toHaveLength(0);
  });

  test("control: an admin's same call links the card and saves the tag, so the refusals above are not vacuous", async () => {
    const c = await answerWorld();
    const out = await c.t.withIdentity(ADMIN).action(api.tidyAnswers.answer, { setId: c.w.set, answers: c.answers });
    await cancelScheduled(c.t);
    expect(out.results[0]).toMatchObject({ status: "applied" });
    const after = await snapshot(c);
    expect(after.card?.playerIds).toEqual([c.player]);
    expect(after.tags).toHaveLength(1);
  });
});
