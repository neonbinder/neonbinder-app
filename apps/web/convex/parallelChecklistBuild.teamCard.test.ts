/**
 * NEO-743 - the parallel build gives a COPY the TC chip when the copy, as it
 * is born, has a team and no player (`isTeamCardShape`, read off the copy's own
 * row), keeps the chips its source carries, and never touches a card that
 * already exists. Harness: `parallelChecklistBuild.noTeam.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { teamRowFields } from "./lib/teamRow";
import { captureBscTeamLane, type BscTeamLaneItem } from "../lib/testing/bsc-team-lane";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo743_parallel_team_card",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo743_parallel_team_card",
  role: "admin",
};

const NOW = 1_700_000_000_000;

type StubCard = {
  cardNumber: string;
  cardName: string;
  players?: string[];
  platformRef: string;
  sourceBscSetSlug?: string;
};

const bscState = vi.hoisted(() => ({
  cards: [] as StubCard[],
  /** Runs inside the build's BSC fetch: after the hold check, before any copy. */
  duringFetch: null as null | (() => Promise<void>),
}));
vi.mock("./adapters/buysportscards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./adapters/buysportscards")>();
  const { action } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    fetchBscChecklist: action({
      args: {
        parentFilters: v.record(v.string(), v.string()),
        platformFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        facetFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        sourceFacet: v.optional(v.string()),
      },
      returns: v.any(),
      handler: async () => {
        await bscState.duringFetch?.();
        return { success: true, cards: bscState.cards };
      },
    }),
  };
});

// NEO-915 — the build refuses while any source card is pink, and a source whose
// players are in dispute is pink. The copy's own TC guard is only reached when
// the dispute lands after that check (the build is an action: the check and the
// copy pages are separate transactions), so a test of it switches the check off.
const hold = vi.hoisted(() => ({ off: false }));
vi.mock("./features/cardAttention", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./features/cardAttention")>();
  return {
    ...actual,
    parallelBuildHold: (row: Parameters<typeof actual.parallelBuildHold>[0]) =>
      hold.off ? null : actual.parallelBuildHold(row),
  };
});

// The `bscTeamPool` component is not mounted under convex-test: every item
// the build's scheduled enqueue hands the lane lands in `lane` instead
// (lib/testing/bsc-team-lane.ts), and a test that wants the answer runs it.
let lane: BscTeamLaneItem[] = [];
// Insert cards (by number) that lose their team after the build's hold check.
let awaitingAtCopy: string[] = [];
beforeEach(() => {
  bscState.cards = [];
  bscState.duringFetch = null;
  hold.off = false;
  awaitingAtCopy = [];
  lane = captureBscTeamLane();
  // Only the lane's own BSC call may reach `fetch`; a test that runs the lane
  // stubs the answer.
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      throw new Error(`NEO-556: this test file must not reach the network: ${String(url)}`);
    }) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;

async function seed(t: T) {
  return t.run(async (ctx) => {
    const mk = (
      level: "sport" | "year" | "setName" | "variantType" | "insert" | "parallel",
      value: string,
      parentId: RowId | undefined,
      platformData: { bsc?: Record<string, string> },
      extra: { platformFacets?: { bsc: Record<string, "variant" | "variantName"> } } = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData,
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await mk("sport", "Baseball", undefined, { bsc: { b0: "baseball" } });
    const year = await mk("year", "2024", sport, { bsc: { b0: "2024" } });
    const setName = await mk("setName", "Bowman", year, { bsc: { b0: "bowman" } });
    const variantType = await mk("variantType", "Insert", setName, { bsc: { b0: "insert" } }, {
      platformFacets: { bsc: { b0: "variant" } },
    });
    const insert = await mk("insert", "Anime", variantType, { bsc: { b0: "anime" } });
    const parallel = await mk("parallel", "Anime Kanji", insert, { bsc: { b0: "anime-kanji" } }, {
      platformFacets: { bsc: { b0: "variantName" } },
    });
    const player = (name: string) =>
      ctx.db.insert("players", { name, nameNormalized: name.toLowerCase(), sportId: sport, lastUpdated: NOW });
    const team = (location: string, name: string) =>
      ctx.db.insert("teams", { ...teamRowFields({ location, name }), sportId: sport, lastUpdated: NOW });
    return {
      sport,
      setName,
      insert,
      parallel,
      ohtani: await player("Shohei Ohtani"),
      judge: await player("Aaron Judge"),
      soto: await player("Juan Soto"),
      skenes: await player("Paul Skenes"),
      dodgers: await team("Los Angeles", "Dodgers"),
      yankees: await team("New York", "Yankees"),
    };
  });
}
type Fx = Awaited<ReturnType<typeof seed>>;

/** An insert card; `players` are linked under their own names. */
async function insertCard(
  t: T,
  fx: Fx,
  n: string,
  opts: {
    players?: Array<[Id<"players">, string]>;
    teams?: Array<Id<"teams">>;
    extra?: Partial<Doc<"cardChecklist">>;
    /**
     * NEO-661: a source waiting on its team lookup holds the whole build, so
     * the only way a copy meets one is a source that loses its team after the
     * hold check. The card starts with a team (the hold lets it through) and
     * the BSC fetch, which runs between that check and the copy pages, takes
     * it off (`build` / `buildRaw`): a BSC ref, no team, no stamp, the state
     * a card has while its lookup is queued.
     */
    awaitingAtCopy?: boolean;
  } = {},
) {
  if (opts.awaitingAtCopy) awaitingAtCopy.push(n);
  return t.run((ctx) =>
    insertTestCard(ctx, {
      selectorOptionId: fx.insert,
      cardNumber: n,
      cardName: opts.players?.[0]?.[1] ?? `Card ${n}`,
      ...(opts.players
        ? {
            playerIds: opts.players.map(([id]) => id),
            playerLinks: opts.players.map(([playerId, nameOnCard]) => ({ playerId, nameOnCard })),
          }
        : {}),
      ...(opts.teams
        ? { teamOnCardIds: opts.teams }
        : opts.awaitingAtCopy
          ? { teamOnCardIds: [fx.yankees] }
          : {}),
      platformData: { bsc: { ref: `ins-${n}`, src: "b0" } },
      sortOrder: Number(n),
      lastUpdated: NOW,
      ...opts.extra,
    }),
  );
}

/** What BSC lists for the parallel: one card per insert card, same number and name. */
async function stubParallelListing(t: T, fx: Fx) {
  const cards = await t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", fx.insert))
      .collect(),
  );
  bscState.cards = cards.map((c) => ({
    cardNumber: c.cardNumber,
    cardName: c.cardName,
    players: (c.playerLinks ?? []).map((l) => l.nameOnCard),
    platformRef: `k-${c.cardNumber}`,
    sourceBscSetSlug: "anime-kanji",
  }));
}

/** Arms the BSC fetch to take the team off every `awaitingAtCopy` card. */
function armTeamDrop(t: T, fx: Fx) {
  bscState.duringFetch = () =>
    t.run(async (ctx) => {
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", fx.insert))
        .collect();
      for (const c of cards) {
        if (awaitingAtCopy.includes(c.cardNumber)) await ctx.db.patch(c._id, { teamOnCardIds: undefined });
      }
    });
}

async function build(t: T, fx: Fx) {
  armTeamDrop(t, fx);
  await stubParallelListing(t, fx);
  const result = await t
    .withIdentity(ADMIN)
    .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId: fx.parallel });
  expect(result.status).toBe("built");
  // The page's lookup enqueue is a `runAfter(0)`: settle it into `lane`.
  await drainScheduled(t);
  return result;
}

/** `build` without the "built" assertion, for the refusals. */
async function buildRaw(t: T, fx: Fx) {
  armTeamDrop(t, fx);
  await stubParallelListing(t, fx);
  return t
    .withIdentity(ADMIN)
    .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId: fx.parallel });
}

async function copies(t: T, fx: Fx) {
  // `t.run` cannot hand back a Map; the entries cross, the Map is built here.
  const entries = await t.run(async (ctx) => {
    const cards = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", fx.parallel))
      .collect();
    const out: Array<
      [string, Doc<"cardChecklist"> & { playerIndex: string[]; cameoIndex: string[]; teamIndex: string[] }]
    > = [];
    for (const c of cards) {
      const playerIndex = (await ctx.db.query("cardPlayerLinks").collect())
        .filter((l) => l.cardChecklistId === c._id)
        .map((l) => l.playerId as string);
      const cameoIndex = (
        await ctx.db
          .query("cardSecondaryPlayerLinks")
          .withIndex("by_card", (q) => q.eq("cardChecklistId", c._id))
          .collect()
      ).map((l) => l.playerId as string);
      const teamIndex = (await ctx.db.query("cardTeamLinks").collect())
        .filter((l) => l.cardChecklistId === c._id)
        .map((l) => l.teamId as string);
      out.push([c.cardNumber, { ...c, playerIndex, cameoIndex, teamIndex }]);
    }
    return out;
  });
  return new Map(entries);
}

const store = (t: T, id: RowId, values: Partial<Doc<"selectorOptions">>) =>
  t.run(async (ctx) => ctx.db.patch(id, values));

const SETTER = "user_neo556_parallel_setter";
const NO_TEAM = { setAt: NOW, setByUserId: SETTER };
/** A lookup that has been and gone (BSC answered with no team). */
const ANSWERED = { teamCheckDoneAt: NOW, teamCheckOutcome: "answered" as const };


describe("parallel build - team cards (NEO-743)", () => {
  test("a team-only source's copy is born with TC; a card with a player is not", async () => {
    const t = convexTest(schema, modules);
    const fx = await seed(t);
    await insertCard(t, fx, "1", { teams: [fx.yankees], extra: ANSWERED });
    await insertCard(t, fx, "2", {
      players: [[fx.judge, "Aaron Judge"]],
      teams: [fx.yankees],
      extra: ANSWERED,
    });
    await build(t, fx);

    const got = await copies(t, fx);
    expect(got.get("1")!.attributes).toEqual(["TC"]);
    expect(got.get("2")!.attributes ?? []).toEqual([]);
  });

  test("the copy keeps its source's chips, TC once, and the title carries each as its chip (NEO-915)", async () => {
    const t = convexTest(schema, modules);
    const fx = await seed(t);
    await insertCard(t, fx, "1", { teams: [fx.yankees], extra: { ...ANSWERED, attributes: ["TC", "LL"] } });
    await insertCard(t, fx, "2", { teams: [fx.dodgers], extra: { ...ANSWERED, attributes: ["CL"] } });
    await build(t, fx);

    const got = await copies(t, fx);
    expect(got.get("1")!.attributes).toEqual(["TC", "LL"]);
    expect(got.get("2")!.attributes).toEqual(["CL", "TC"]);
    // Every chip is in the title, each once, in stored order.
    expect(got.get("1")!.listingTitle).toMatch(/\bTC LL$/);
    expect(got.get("2")!.listingTitle).toMatch(/\bCL TC$/);
  });

  test("the source card is never given TC by building its copy", async () => {
    const t = convexTest(schema, modules);
    const fx = await seed(t);
    await insertCard(t, fx, "1", { teams: [fx.yankees], extra: ANSWERED });
    await build(t, fx);

    const source = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", fx.insert))
        .collect(),
    );
    expect(source[0].attributes ?? []).toEqual([]);
  });

  test("a copy of a source whose players are in dispute is not born TC; a team-only source's copy still is (NEO-915)", async () => {
    const t = convexTest(schema, modules);
    const fx = await seed(t);
    await insertCard(t, fx, "1", {
      teams: [fx.yankees],
      extra: {
        ...ANSWERED,
        sourceDisagreements: [
          {
            field: "players",
            values: [
              { value: ["Aaron Judge"], sources: ["bsc"] },
              { value: ["Juan Soto"], sources: ["sportlots"] },
            ],
          },
        ],
      },
    });
    await insertCard(t, fx, "2", { teams: [fx.yankees], extra: ANSWERED });
    hold.off = true;
    await build(t, fx);

    const got = await copies(t, fx);
    expect(got.get("1")!.attributes ?? []).not.toContain("TC");
    expect(got.get("1")!.listingTitle).not.toMatch(/\bTC\b/);
    // The review state is the source card's own and does not travel.
    expect(got.get("1")!.sourceDisagreements).toBeUndefined();
    expect(got.get("2")!.attributes).toEqual(["TC"]);
  });
});

describe("parallel build - the chips a copy's name earns (NEO-923)", () => {
  test("a copy named after its team is TC even when the team was typed as its player; a stadium copy is STAD", async () => {
    const t = convexTest(schema, modules);
    const fx = await seed(t);
    await insertCard(t, fx, "1", {
      teams: [fx.yankees],
      extra: { ...ANSWERED, cardName: "New York Yankees", pendingPlayerNames: ["New York Yankees"] },
    });
    await insertCard(t, fx, "2", { teams: [fx.yankees], extra: { ...ANSWERED, cardName: "Yankee Stadium" } });
    await insertCard(t, fx, "3", {
      teams: [fx.yankees],
      extra: { ...ANSWERED, cardName: "New York Yankees", pendingPlayerNames: ["Aaron Judge"] },
    });
    // A pending player name holds the build as not tidy; the copy rule is what is under test.
    hold.off = true;
    await build(t, fx);

    const got = await copies(t, fx);
    // Shape says "a player is on it" for card 1 (a pending name), the name says it is the team.
    expect(got.get("1")!.attributes).toEqual(["TC"]);
    // A team and no player is still TC by shape (NEO-743); the name adds STAD.
    expect(got.get("2")!.attributes).toEqual(["TC", "STAD"]);
    // A pending player who is not the team: not a team card, whatever its name says.
    expect(got.get("3")!.attributes ?? []).toEqual([]);
  });

  test("a copy of a source whose players are in dispute earns neither chip", async () => {
    const t = convexTest(schema, modules);
    const fx = await seed(t);
    await insertCard(t, fx, "1", {
      teams: [fx.yankees],
      extra: {
        ...ANSWERED,
        cardName: "Yankee Stadium",
        sourceDisagreements: [
          {
            field: "players",
            values: [
              { value: ["Aaron Judge"], sources: ["bsc"] },
              { value: ["Juan Soto"], sources: ["sportlots"] },
            ],
          },
        ],
      },
    });
    hold.off = true;
    await build(t, fx);
    expect((await copies(t, fx)).get("1")!.attributes ?? []).toEqual([]);
  });
});
