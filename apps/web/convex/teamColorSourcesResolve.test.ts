/**
 * NEO-147: wiring tests for the colour source an operator picks
 * (`chooseColorSource`), the manual provenance `saveTeamFields` stamps, and the
 * Team Management worklist.
 *
 * NEO-771: the live sitemap search these tests used to drive
 * (`resolveTeamColors`) was removed with Team Management's "Discover" button
 * (Jason, 2026-12-09), so only the picker side is left here.
 *
 * Lives at the convex/ ROOT rather than beside the adapter because
 * convex-test's `import.meta.glob(...)` registry breaks when invoked from
 * inside convex/adapters/, and everything here needs the real action harness.
 * The adapter's pure parsing functions are tested separately, without a Convex
 * runtime, in convex/adapters/teamColorCodes.test.ts.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { MANUAL_COLOR_SOURCE_URL } from "./teamColorSources";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const COLOR_PAGE = `<html><body><article><div class="entry-content">
  <h2>Saitama Seibu Lions&#8217; Primary Colors</h2>
  <div class="colorblock" style="background-color: #ab0008; color: #fff;">Red</div>
  <div class="colorblock" style="background-color: #01214b; color: #fff;">Navy</div>
  <h2>Saitama Seibu Lions Pantone Color Codes</h2>
</div></article></body></html>`;

/** Stand up the team page `chooseColorSource` fetches, or take the site down. */
function stubSite(opts: {
  /** Body served for a team page; null makes the page 404. */
  page?: string | null;
}): ReturnType<typeof vi.fn> {
  const { page = COLOR_PAGE } = opts;
  const mock = vi.fn(async () => {
    if (page === null) {
      return { ok: false, status: 404, text: async () => "" } as unknown as Response;
    }
    return { ok: true, status: 200, text: async () => page } as unknown as Response;
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

async function seed(
  t: ReturnType<typeof convexTest>,
  teamName: string,
): Promise<Id<"teams">> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    return ctx.db.insert("teams", {
      name: teamName,
      nameNormalized: normalizeTeamName(teamName),
      sportId,
      lastUpdated: 1_700_000_000_000,
    });
  });
}

const getTeam = (t: ReturnType<typeof convexTest>, id: Id<"teams">) =>
  t.run(async (ctx) => ctx.db.get(id));

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// saveTeamFields — hand-entered colours carry manual provenance
// ---------------------------------------------------------------------------

describe("saveTeamFields colours", () => {
  test("NEO-203: colors an operator hand-entered in Team Management carry manual provenance", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seed(t, "Saitama Seibu Lions");

    await t
      .withIdentity({ subject: "admin", role: "admin" })
      .mutation(api.teams.saveTeamFields, {
        id: teamId,
        colors: { primary: "#112233", secondary: "#445566" },
      });

    const team = await getTeam(t, teamId);
    expect(team!.colors).toEqual({ primary: "#112233", secondary: "#445566" });
    expect(team!.colorSource!.url).toBe(MANUAL_COLOR_SOURCE_URL);
  });
});

// ---------------------------------------------------------------------------
// chooseColorSource — takes an index, never a URL
// ---------------------------------------------------------------------------

describe("chooseColorSource", () => {
  const HUSKIES_CANDIDATES = [
    { name: "connecticut huskies", url: "https://teamcolorcodes.com/connecticut-huskies-colors/" },
    { name: "washington huskies", url: "https://teamcolorcodes.com/washington-huskies-color-codes/" },
  ];

  async function seedAmbiguous(t: ReturnType<typeof convexTest>) {
    const teamId = await seed(t, "Huskies");
    await t.run(async (ctx) => {
      await ctx.db.patch(teamId, { colorCandidates: HUSKIES_CANDIDATES });
    });
    return teamId;
  }

  test("resolves the candidate at the given index", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seedAmbiguous(t);
    stubSite({});

    const outcome = await t
      .withIdentity({ subject: "admin", role: "admin" })
      .action(api.teamColorSources.chooseColorSource, {
        teamId,
        candidateIndex: 1,
      });

    expect(outcome).toBe("resolved");
    const team = await getTeam(t, teamId);
    expect(team!.colorSource?.url).toBe(HUSKIES_CANDIDATES[1].url);
    // Provenance comes from the stored candidate, so a human resolution is
    // indistinguishable from an automatic one on the next backfill pass.
    expect(team!.colorSource?.matchedName).toBe("washington huskies");
    expect(team!.colorCandidates).toBeUndefined();
  });

  test("accepts no URL at all — the SSRF surface is gone by construction", async () => {
    // A Convex action's fetch runs inside Convex's network, so accepting a
    // caller-supplied URL here would let an admin session aim the backend at
    // an arbitrary host. The argument validator is the guarantee: passing a
    // URL is not a rejected request, it is not a representable one.
    const t = convexTest(schema, modules);
    const teamId = await seedAmbiguous(t);
    const fetchMock = stubSite({});

    await expect(
      t.withIdentity({ subject: "admin", role: "admin" }).action(
        api.teamColorSources.chooseColorSource,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- deliberately malformed
        { teamId, url: "http://169.254.169.254/latest/meta-data/" } as any,
      ),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("refuses an index the server never offered", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seedAmbiguous(t);
    const fetchMock = stubSite({});

    await expect(
      t.withIdentity({ subject: "admin", role: "admin" }).action(
        api.teamColorSources.chooseColorSource,
        { teamId, candidateIndex: 7 },
      ),
    ).rejects.toThrow(/no such color source/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("refuses when the team has no parked candidates", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seed(t, "Huskies");
    const fetchMock = stubSite({});

    await expect(
      t.withIdentity({ subject: "admin", role: "admin" }).action(
        api.teamColorSources.chooseColorSource,
        { teamId, candidateIndex: 0 },
      ),
    ).rejects.toThrow(/no such color source/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("requires admin", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seedAmbiguous(t);

    await expect(
      t.withIdentity({ subject: "someone", role: "user" }).action(
        api.teamColorSources.chooseColorSource,
        { teamId, candidateIndex: 0 },
      ),
    ).rejects.toThrow(/admin/i);
  });
});

// ---------------------------------------------------------------------------
// The admin worklist
// ---------------------------------------------------------------------------

describe("teams.listForManagement", () => {
  async function seedReviewFixture(t: ReturnType<typeof convexTest>) {
    await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
      const base = { sportId, lastUpdated: 1_700_000_000_000 };
      await ctx.db.insert("teams", {
        ...base,
        name: "Resolved Team",
        nameNormalized: "resolved team",
        colors: { primary: "#ab0008" },
      });
      await ctx.db.insert("teams", {
        ...base,
        name: "Huskies",
        nameNormalized: "huskies",
        colorCandidates: [
          { name: "a huskies", url: "https://teamcolorcodes.com/a-colors/" },
          { name: "b huskies", url: "https://teamcolorcodes.com/b-colors/" },
        ],
      });
      await ctx.db.insert("teams", {
        ...base,
        name: "Estrellas Orientales",
        nameNormalized: "estrellas orientales",
      });
    });
  }

  test("returns every team, name-sorted, for the master list", async () => {
    // NEO-156 replaced NEO-147's two pre-computed buckets with the rows
    // themselves: the screen is master-detail over all teams and derives
    // "needs a pick" / "needs colors" from colorCandidates and colors.
    const t = convexTest(schema, modules);
    await seedReviewFixture(t);

    const result = await t
      .withIdentity({ subject: "admin", role: "admin" })
      .query(api.teams.listForManagement, {});

    expect(result.teams.map((r) => r.name)).toEqual([
      "Estrellas Orientales",
      "Huskies",
      "Resolved Team",
    ]);
    expect(result.totalCount).toBe(3);
    expect(result.truncated).toBe(false);
  });

  test("carries the facts the screen derives its attention states from", async () => {
    const t = convexTest(schema, modules);
    await seedReviewFixture(t);

    const result = await t
      .withIdentity({ subject: "admin", role: "admin" })
      .query(api.teams.listForManagement, {});

    const byName = new Map(result.teams.map((r) => [r.name, r]));
    // Needs a pick: several sources matched, so nothing was applied.
    expect(byName.get("Huskies")!.colorCandidates).toHaveLength(2);
    expect(byName.get("Huskies")!.colors).toBeUndefined();
    // Needs colors: no candidates and nothing resolved.
    expect(byName.get("Estrellas Orientales")!.colorCandidates).toBeUndefined();
    expect(byName.get("Estrellas Orientales")!.colors).toBeUndefined();
    // Done.
    expect(byName.get("Resolved Team")!.colors?.primary).toBe("#ab0008");
  });

  test("requires admin", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t
        .withIdentity({ subject: "someone", role: "user" })
        .query(api.teams.listForManagement, {}),
    ).rejects.toThrow(/admin/i);
  });
});
