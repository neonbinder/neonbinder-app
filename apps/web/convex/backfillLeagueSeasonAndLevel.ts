/**
 * NEO-1099 — the two league facts listing titles are built from, written onto
 * league rows that already exist:
 *
 *  - part `"splitSeason"`: the season spans two calendar years (the NBA and NHL
 *    rows). This is the only writer of `leagues.splitSeason` outside the
 *    testing seed (`testing.seedMyTestMlbFields`). `"value": false` takes the flag off again (default true). `value` with the other part is
 *    refused.
 *  - part `"highSchool"`: the league's level becomes `"highSchool"`. A league
 *    whose level is `"major"` is refused, dry run included, and nothing is
 *    written.
 *
 * Rows are chosen by league ID, never by name; the report names each row, its
 * sport and its current level so a person can check the list before arming.
 *
 * ## Operator command
 *
 *   # 1. dry run: reports each row and whether it would change, writes nothing
 *   npx convex run backfillLeagueSeasonAndLevel:run '{"part":"splitSeason","leagueIds":["<id>"]}'
 *
 *   # 2. look for sets on the wrong league BEFORE setting splitSeason. The dry
 *   #    run reports each row's sportId; page until isDone, passing back
 *   #    continueCursor as "cursor".
 *   npx convex run backfillLeagueSeasonAndLevel:listSportSets '{"sportIds":["<id>"]}'
 *
 *   # 3. arm the deployment, run for real, disarm
 *   npx convex env set ALLOW_LEAGUE_SEASON_BACKFILL 1
 *   npx convex run backfillLeagueSeasonAndLevel:run '{"part":"splitSeason","leagueIds":["<id>"],"confirm":"BACKFILL"}'
 *   npx convex env remove ALLOW_LEAGUE_SEASON_BACKFILL
 *
 *   # to take splitSeason off again, the same steps with "value": false
 *   npx convex run backfillLeagueSeasonAndLevel:run '{"part":"splitSeason","value":false,"leagueIds":["<id>"]}'
 *
 * Two independent arming steps: `confirm: "BACKFILL"` per invocation and
 * `ALLOW_LEAGUE_SEASON_BACKFILL` per deployment. An armed invocation on an
 * unarmed deployment is refused in the report, not thrown. An id with no row
 * throws before anything is written. Idempotent.
 *
 * Internal only: unreachable from any client, so no `requireAdmin`.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { leagueLevelValidator } from "./leagues";
import { effectiveSetLeagueIds, newSelectorLeagueCache } from "./lib/selectorLeagues";

const ENV_FLAG = "ALLOW_LEAGUE_SEASON_BACKFILL";
const CONFIRM_TOKEN = "BACKFILL";

/** Sets one `listSportSets` call reads by default, and at most. */
const DEFAULT_SET_PAGE = 200;
const MAX_SET_PAGE = 500;

/** Depth guard against a `parentId` cycle: set → brand → year → sport. */
const MAX_WALK = 8;

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed. Set ${ENV_FLAG}=1 on it ` +
  `(npx convex env set ${ENV_FLAG} 1), re-run, and remove the flag afterwards. ` +
  `Nothing was written; the report below is what an armed run would have done.`;

const DRY_RUN_MESSAGE =
  `Dry run: nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to apply.`;

const APPLIED_MESSAGE = "Applied. Re-run to confirm the steady state.";
const UNCHANGED_MESSAGE = "Nothing to change.";

export const run = internalMutation({
  args: {
    part: v.union(v.literal("splitSeason"), v.literal("highSchool")),
    leagueIds: v.array(v.id("leagues")),
    /** Part `"splitSeason"` only: false takes the flag off. Default true. */
    value: v.optional(v.boolean()),
    /** `"BACKFILL"` states the intent to write; anything else is a dry run. */
    confirm: v.optional(v.string()),
  },
  returns: v.object({
    /** True only when both arms were present and the writes applied. */
    armed: v.boolean(),
    message: v.string(),
    part: v.union(v.literal("splitSeason"), v.literal("highSchool")),
    /** Rows that change (or, dry, would change). */
    changed: v.number(),
    /** Each row as it stood BEFORE this run. */
    rows: v.array(
      v.object({
        leagueId: v.id("leagues"),
        name: v.string(),
        sportId: v.id("selectorOptions"),
        sport: v.union(v.string(), v.null()),
        level: leagueLevelValidator,
        splitSeason: v.boolean(),
        changes: v.boolean(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    if (args.part === "highSchool" && args.value !== undefined) {
      throw new ConvexError(
        `"value" belongs to part "splitSeason": part "highSchool" takes none. Nothing was written.`,
      );
    }
    // Every id is read before the first write.
    const leagues: Array<Doc<"leagues">> = [];
    for (const id of new Set(args.leagueIds)) {
      const league = await ctx.db.get(id);
      if (!league) throw new ConvexError(`No league has the id ${id}.`);
      if (args.part === "highSchool" && league.level === "major") {
        throw new ConvexError(
          `"${league.name}" (${id}) is a major league: it cannot be made a high school league. ` +
            `Nothing was written.`,
        );
      }
      leagues.push(league);
    }

    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const armed = intendsToWrite && !refusedForFlag;
    const splitSeason = args.value ?? true;

    const sports = new Map<Id<"selectorOptions">, string | null>();
    const rows = [];
    let changed = 0;
    for (const league of leagues) {
      if (!sports.has(league.sportId)) {
        sports.set(league.sportId, (await ctx.db.get(league.sportId))?.value ?? null);
      }
      const changes =
        args.part === "splitSeason"
          ? (league.splitSeason === true) !== splitSeason
          : league.level !== "highSchool";
      if (changes) changed += 1;
      if (armed && changes) {
        await ctx.db.patch(league._id, {
          ...(args.part === "splitSeason"
            ? // Off is the field absent, as on a row that never had it.
              { splitSeason: splitSeason ? true : undefined }
            : {
                level: "highSchool" as const,
                // As `saveLeagueFields`: classes belong to a minor league only.
                ...(league.minorLeagueClasses !== undefined
                  ? { minorLeagueClasses: undefined }
                  : {}),
              }),
          lastUpdated: Date.now(),
        });
      }
      rows.push({
        leagueId: league._id,
        name: league.name,
        sportId: league.sportId,
        sport: sports.get(league.sportId) ?? null,
        level: league.level,
        splitSeason: league.splitSeason === true,
        changes,
      });
    }

    // One audit line: the arms and the counts, no row content.
    console.log(
      JSON.stringify({
        msg: "league_season_and_level",
        part: args.part,
        ...(args.part === "splitSeason" ? { value: splitSeason } : {}),
        armed,
        refusedForFlag,
        changed,
      }),
    );

    return {
      armed,
      message: refusedForFlag
        ? NOT_ARMED_MESSAGE
        : !armed
          ? DRY_RUN_MESSAGE
          : changed > 0
            ? APPLIED_MESSAGE
            : UNCHANGED_MESSAGE,
      part: args.part,
      changed,
      rows,
    };
  },
});

/**
 * The sets of the given sports, each with its EFFECTIVE leagues, for a person to
 * spot a set on the wrong league before `splitSeason` is turned on. Read-only.
 *
 * One page of ALL sets per call, filtered to the sports asked for, so a page can
 * come back short or empty before `isDone`. A variant type, insert or parallel
 * carrying a league list of its own is not listed.
 */
export const listSportSets = internalQuery({
  args: {
    sportIds: v.array(v.id("selectorOptions")),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    sets: v.array(
      v.object({
        setId: v.id("selectorOptions"),
        sport: v.string(),
        year: v.union(v.string(), v.null()),
        brand: v.union(v.string(), v.null()),
        set: v.string(),
        leagues: v.array(
          v.object({
            leagueId: v.id("leagues"),
            name: v.string(),
            level: leagueLevelValidator,
            splitSeason: v.boolean(),
          }),
        ),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const wanted = new Set<Id<"selectorOptions">>(args.sportIds);
    for (const sportId of wanted) {
      if ((await ctx.db.get(sportId))?.level !== "sport") {
        throw new ConvexError(`${sportId} is not a sport row.`);
      }
    }

    const numItems = Math.min(
      Math.max(Math.floor(args.pageSize ?? DEFAULT_SET_PAGE), 1),
      MAX_SET_PAGE,
    );
    const page = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level", (q) => q.eq("level", "setName"))
      .paginate({ numItems, cursor: args.cursor ?? null });

    const rowCache = new Map<Id<"selectorOptions">, Doc<"selectorOptions"> | null>();
    const readRow = async (id: Id<"selectorOptions">) => {
      if (!rowCache.has(id)) rowCache.set(id, await ctx.db.get(id));
      return rowCache.get(id) ?? null;
    };
    const leagueCache = new Map<Id<"leagues">, Doc<"leagues"> | null>();
    const readLeague = async (id: Id<"leagues">) => {
      if (!leagueCache.has(id)) leagueCache.set(id, await ctx.db.get(id));
      return leagueCache.get(id) ?? null;
    };
    const effective = newSelectorLeagueCache();

    const sets = [];
    for (const set of page.page) {
      let sport: Doc<"selectorOptions"> | null = null;
      let year: string | null = null;
      let brand: string | null = null;
      let cursor = set.parentId;
      for (let depth = 0; cursor && depth < MAX_WALK; depth++) {
        const row = await readRow(cursor);
        if (!row) break;
        if (row.level === "manufacturer") brand = row.value;
        if (row.level === "year") year = row.value;
        if (row.level === "sport") {
          sport = row;
          break;
        }
        cursor = row.parentId;
      }
      if (!sport || !wanted.has(sport._id)) continue;

      const leagues = [];
      for (const leagueId of await effectiveSetLeagueIds(ctx, set._id, effective)) {
        const league = await readLeague(leagueId);
        if (!league) continue;
        leagues.push({
          leagueId,
          name: league.name,
          level: league.level,
          splitSeason: league.splitSeason === true,
        });
      }
      sets.push({ setId: set._id, sport: sport.value, year, brand, set: set.value, leagues });
    }

    return { sets, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
