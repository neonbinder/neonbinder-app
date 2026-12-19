/**
 * NEO-835 (D9) — fold a duplicate team row into its school's row, then delete
 * the empty row. Admin-run, armed and one-time; there is no screen and no cron.
 *
 * Jason, 2026-12-18: "Fold in, delete the 4": the women's-only basketball rows
 * for Iowa, UConn, LSU and Maryland move onto the school's own row (one row per
 * school). "It refuses if anything still points at a row. You'd see a dry run
 * before it touches production."
 *
 * ## Operator commands
 *
 *   # 1. dry run (the default): writes nothing, needs no arming
 *   npx convex run collegeBasketballTeamFold:run \
 *     '{"pairs":[{"fromTeamId":"<women row>","toTeamId":"<school row>"}]}'
 *
 *   # 2. arm, fold, disarm (production adds --prod to each)
 *   npx convex env set ALLOW_BULK_LOAD true
 *   npx convex run collegeBasketballTeamFold:run \
 *     '{"pairs":[...],"dryRun":false,"confirm":"BULK_LOAD","confirmProd":"BASKETBALL_TEAM_FOLD_PROD"}'
 *   npx convex env remove ALLOW_BULK_LOAD
 *
 * Pairs are ids, never a name match.
 *
 * ## Everything in schema.ts that stores a team id
 *
 *   players.teamYears[].teamId              moved (`foldStints`)
 *   cardChecklist.teamOnCardIds             moved, through `syncCardTeamLinks`
 *   cardTeamLinks.teamId                    derived; follows the card
 *   teamAliases.teamId                      derived from `teams.aliases`; rebuilt by `syncTeamAliases`
 *   selectorOptions.teamIds                 refused
 *   collectionContainers.rule               refused (`team` and `playedFor` lines)
 *   mlbSyncSuggestions                      refused (`targetId`, `mlbParentTeamId`, `rosterTeamId`, `teamId`)
 *   teams.parentClubs[].parentTeamId        refused (another row's)
 *
 * Everything else with "team" in its name holds a printed name or an outside
 * source's id. Cards are found by `cardTeamLinks.by_team`; the other tables have
 * no index for this and are walked in pages.
 *
 * ## What the old row holds that does not move
 *
 * The school row's own values stay as they are, and each differing value on the
 * old row is listed as `dropped`. A player merge would carry over an id the kept
 * row lacks; here the old row's ids name the women's team, so none is copied.
 *
 * ## Late references
 *
 * The walks are too large to share a transaction with the delete. So: every
 * table is walked after the last move, the delete's own transaction re-reads the
 * card index and the players just moved, and every table is walked once more
 * after the delete. A stint or card written in between is moved then; anything
 * else is reported as `leftover`.
 *
 * A run that dies between the delete and that last walk is finished by the same
 * rerun as any other: with the old row gone, stints and cards on exactly that id
 * go to the pair's school, and the pair is "nothing-to-do" once nothing names it.
 * The old row's sport and league can't be compared any more, so the dry run,
 * which lists every such stint and counts the cards, is the check on the pair. No
 * other code deletes a team, and an id no row ever had is named by nothing.
 *
 * ## Not beside a college run
 *
 * The nightly's and the histories' stored files name teams by id. A real run
 * refuses while the college lease is held or an unfinished history has its file
 * on record, and the delete checks again in its own transaction.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertBulkLoadArmed, stintAlreadyPresent } from "./bulkLoad";
import { HISTORY_PASS_OF } from "./collegeBasketballHistoryWrites";
import { refreshedListingDescription } from "./cardDescriptionRefresh";
import { newCardLeagueCache } from "./cardLeague";
import { cardTeamLinkPage, syncCardTeamLinks, teamHasCardTeamLinks } from "./cardTeamLinks";
import { COLLEGE_LEAGUE_PASSES } from "./lib/basketballSync/college";
import { COLLEGE_BASKETBALL_LEAGUES } from "./lib/basketballSync/collegeRosterSource";
import { findBasketballSportId } from "./lib/basketballSync/sportRow";
import { COLLEGE_BASKETBALL_LEASE_PASS, type BasketballSyncPass } from "./lib/basketballSync/state";
import { stintRoleValidator } from "./lib/stintRole";
import type { StoredStint } from "./lib/mlbSync/stints";
import { isProductionDeployment } from "./mlbHistory";
import { pageSuggestionTeamIds } from "./mlbSyncSuggestions";
import { newStoredCardReadCache } from "./storedCardTitle";
import {
  findAliasPrimaryNameOwners,
  normalizeTeamAliasList,
  normalizeTeamName,
  syncTeamAliases,
} from "./teams";
import { sortTeamYears } from "../lib/players/team-tenure";
import { teamFullName } from "../lib/teams/team-name";

/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const BASKETBALL_TEAM_FOLD_PROD_PHRASE = "BASKETBALL_TEAM_FOLD_PROD";
/** The most pairs one run takes. */
export const TEAM_FOLD_PAIRS_MAX = 20;
/** Cards one transaction moves (`BULK_PAGE`'s size, for the same reads). */
export const TEAM_FOLD_CARD_PAGE = 50;
/** Players one transaction moves, and the most the delete re-reads. */
const PLAYER_BATCH = 100;
/** Times a pair is moved and walked again before the run gives up on it. */
const MAX_ROUNDS = 3;
/** Ids listed per blocking reference; the count is never capped. */
const SAMPLE_IDS = 10;
/** Bytes one walk page reads at most (a transaction may read 16 MB). */
const SCAN_PAGE_BYTES = 4_000_000;

const pairValidator = v.object({ fromTeamId: v.id("teams"), toTeamId: v.id("teams") });
type Pair = Infer<typeof pairValidator>;

const armingArgs = { confirm: v.string(), confirmProd: v.optional(v.string()) };

/** Both arms, re-checked by every write: a mutation here is reachable on its own. */
function assertFoldArmed(args: { confirm?: string; confirmProd?: string }): void {
  assertBulkLoadArmed(args.confirm ?? "");
  if (isProductionDeployment() && args.confirmProd !== BASKETBALL_TEAM_FOLD_PROD_PHRASE) {
    throw new ConvexError(
      `This is a production deployment: the team fold also needs confirmProd: "${BASKETBALL_TEAM_FOLD_PROD_PHRASE}".`,
    );
  }
}

/**
 * Why a real run can't go now, and what to do about it; `null` when it can. A
 * college run in flight, or a history to be resumed, holds team ids it read
 * earlier and would write onto a row this fold deletes.
 */
async function collegeRunInTheWay(ctx: Pick<QueryCtx, "db">, now: number): Promise<string | null> {
  const read = (pass: BasketballSyncPass) =>
    ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", pass))
      .first();
  const anchor = await read(COLLEGE_BASKETBALL_LEASE_PASS);
  if (anchor?.lease && anchor.lease.expiresAt > now) {
    return `A college basketball run holds the lease until ${new Date(anchor.lease.expiresAt).toISOString()}. Wait for it to finish, then run the team fold again.`;
  }
  const staged = anchor?.stagedBlob;
  if (!staged) return null;
  for (const league of COLLEGE_BASKETBALL_LEAGUES) {
    const history = (await read(HISTORY_PASS_OF[league]))?.collegeRosterHistory;
    if (!history || history.done || history.runId !== staged.runId) continue;
    return (
      `The ${COLLEGE_LEAGUE_PASSES[league].label} basketball history stopped before it finished, and its stored file names teams by id. ` +
      `Finish it (collegeBasketballHistory:start with the same arguments), or drop the file ` +
      `(collegeBasketballStagedBlob:clearStagedBlob '{}') and load that history from the start after the fold. Then run the team fold again.`
    );
  }
  return null;
}

/** `collegeRunInTheWay`, for the run's start. */
export const readCollegeRunInTheWay = internalQuery({
  args: { now: v.number() },
  returns: v.union(v.null(), v.string()),
  handler: (ctx, { now }) => collegeRunInTheWay(ctx, now),
});

// ---------------------------------------------------------------------------
// The stint rule (pure)
// ---------------------------------------------------------------------------

/**
 * `career` with every stint on `from` put on `to`, or `null` when it has none.
 *
 * A moved stint that production reads as already present on the school
 * (`stintAlreadyPresent`: same team and role, the years overlapping or one side
 * undated) is joined: the earliest start, the latest end, an open end staying
 * open. College seasons share a year (2021 is 2020-2021, 2022 is 2021-2022), so
 * seasons that touch overlap; stints a year apart have a season missing between
 * them and stay two, as in `classifySeasonSpan`. An undated stint gives way to a
 * dated one. Other teams' stints are untouched.
 */
export function foldStints(
  career: ReadonlyArray<StoredStint>,
  from: Id<"teams">,
  to: Id<"teams">,
): { teamYears: StoredStint[]; moved: number; joined: number } | null {
  const moving = sortTeamYears(career.filter((s) => s.teamId === from));
  if (moving.length === 0) return null;
  let next = career.filter((s) => s.teamId !== from).map((s) => ({ ...s }));
  let joined = 0;
  for (const old of moving) {
    let stint: StoredStint = { ...old, teamId: to };
    if (stint.fromYear === undefined) {
      if (stintAlreadyPresent(next, stint)) joined += 1;
      else next.push(stint);
      continue;
    }
    // A joined stint is longer, so it may now reach another one: until none is left.
    let joinedThis = false;
    for (;;) {
      const at = next.findIndex((s) => stintAlreadyPresent([s], stint));
      if (at < 0) break;
      stint = joinStints(next[at], stint);
      next = next.filter((_, i) => i !== at);
      joinedThis = true;
    }
    if (joinedThis) joined += 1;
    next.push(stint);
  }
  return { teamYears: sortTeamYears(next), moved: moving.length, joined };
}

/** One stint covering both; `b` is dated. */
function joinStints(a: StoredStint, b: StoredStint): StoredStint {
  if (a.fromYear === undefined || b.fromYear === undefined) return b;
  const { toYear: _open, ...rest } = a;
  void _open;
  return {
    ...rest,
    fromYear: Math.min(a.fromYear, b.fromYear),
    ...(a.toYear !== undefined && b.toYear !== undefined
      ? { toYear: Math.max(a.toYear, b.toYear) }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Reading a pair
// ---------------------------------------------------------------------------

const droppedValidator = v.object({
  field: v.string(),
  /** The old row's value, as JSON. */
  dropped: v.string(),
  /** The school row's own value, which stays; null when it has none. */
  kept: v.union(v.string(), v.null()),
});

const aliasSkippedValidator = v.object({ alias: v.string(), reason: v.string() });

const pairFactsValidator = v.object({
  fromName: v.union(v.string(), v.null()),
  toName: v.union(v.string(), v.null()),
  /** Why this pair cannot fold; empty when it can. */
  reasons: v.array(v.string()),
  aliasesToAdd: v.array(v.string()),
  aliasesSkipped: v.array(aliasSkippedValidator),
  dropped: v.array(droppedValidator),
});
type PairFacts = Infer<typeof pairFactsValidator>;

type ReadCtx = Pick<QueryCtx, "db">;

/** Why two live rows are not one team, or nothing. */
function mismatchReasons(from: Doc<"teams">, to: Doc<"teams">): string[] {
  const reasons: string[] = [];
  if (from.sportId !== to.sportId) reasons.push("The two teams are in different sports.");
  if (from.leagueId === undefined || from.leagueId !== to.leagueId) {
    reasons.push("The two teams are not in the same league.");
  }
  return reasons;
}

/**
 * The school row's alias list after the fold: its own, then the old row's full
 * name and aliases it does not already answer to. One that is a third team's own
 * name is left out (`findAliasPrimaryNameOwners`, the rule every alias writer
 * follows). `normalizeTeamAliasList` throws past the cap, which refuses the pair.
 */
async function planAliases(
  ctx: ReadCtx,
  from: Doc<"teams">,
  to: Doc<"teams">,
): Promise<{ aliases: string[]; added: string[]; skipped: PairFacts["aliasesSkipped"] }> {
  const schoolName = teamFullName(to);
  const held = to.aliases ?? [];
  const seen = new Set([schoolName, ...held].map((name) => normalizeTeamName(name)));
  const wanted: string[] = [];
  for (const name of [teamFullName(from), ...(from.aliases ?? [])]) {
    const key = normalizeTeamName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    wanted.push(name);
  }
  const owners = (
    await findAliasPrimaryNameOwners(ctx as QueryCtx, {
      sportId: to.sportId,
      aliases: wanted,
      selfId: to._id,
      ...(to.yearsActive ? { selfYears: to.yearsActive } : {}),
    })
  ).filter(({ owner }) => owner._id !== from._id);
  const taken = new Set(owners.map((o) => o.alias));
  const added = wanted.filter((alias) => !taken.has(alias));
  return {
    aliases: added.length > 0 ? normalizeTeamAliasList([...held, ...added], schoolName) : held,
    added,
    skipped: owners.map(({ alias, owner }) => ({
      alias,
      reason: `It is another team's own name (${teamFullName(owner)}).`,
    })),
  };
}

/** The old row's facts the school row does not share. Nothing here is written. */
function droppedFacts(from: Doc<"teams">, to: Doc<"teams">): PairFacts["dropped"] {
  const out: PairFacts["dropped"] = [];
  const compare = (field: string, old: unknown, kept: unknown) => {
    if (old === undefined || JSON.stringify(old) === JSON.stringify(kept)) return;
    out.push({
      field,
      dropped: JSON.stringify(old),
      kept: kept === undefined ? null : JSON.stringify(kept),
    });
  };
  const keptIds: Record<string, unknown> = { ...(to.externalIds ?? {}) };
  for (const [slot, value] of Object.entries(from.externalIds ?? {})) {
    compare(`externalIds.${slot}`, value, keptIds[slot]);
  }
  for (const field of [
    "yearsActive",
    "franchiseId",
    "parentClubs",
    "titleShortNames",
    "colors",
  ] as const) {
    compare(field, from[field], to[field]);
  }
  return out;
}

export const readPair = internalQuery({
  args: { pair: pairValidator },
  returns: pairFactsValidator,
  handler: async (ctx, { pair }): Promise<PairFacts> => {
    const from = await ctx.db.get(pair.fromTeamId);
    const to = await ctx.db.get(pair.toTeamId);
    const facts: PairFacts = {
      fromName: from ? teamFullName(from) : null,
      toName: to ? teamFullName(to) : null,
      reasons: [],
      aliasesToAdd: [],
      aliasesSkipped: [],
      dropped: [],
    };
    if (!to) {
      facts.reasons.push("The school's row is gone.");
      return facts;
    }
    facts.reasons.push(...(await targetReasons(ctx, from, to)));
    if (!from) return facts;
    facts.dropped = droppedFacts(from, to);
    if (facts.reasons.length > 0) return facts;
    try {
      const plan = await planAliases(ctx, from, to);
      facts.aliasesToAdd = plan.added;
      facts.aliasesSkipped = plan.skipped;
    } catch (error) {
      if (!(error instanceof ConvexError) || typeof error.data !== "string") throw error;
      facts.reasons.push(error.data);
    }
    return facts;
  },
});

/**
 * The pair as a write must find it. The old row may already be gone: the walk
 * after the delete, or a rerun's, moves a late stint or card onto the school row.
 */
async function requirePair(
  ctx: ReadCtx,
  pair: Pair,
): Promise<{ from: Doc<"teams"> | null; to: Doc<"teams"> }> {
  if (pair.fromTeamId === pair.toTeamId) throw new ConvexError("A pair names one team twice.");
  const from = await ctx.db.get(pair.fromTeamId);
  const to = await ctx.db.get(pair.toTeamId);
  if (!to) throw new ConvexError("The school's row is gone.");
  const [reason] = await targetReasons(ctx, from, to);
  if (reason) throw new ConvexError(reason);
  return { from, to };
}

/**
 * Why `from` may not fold into `to`, or nothing. The school row always answers
 * for itself too: a pair that match each other can both be outside college
 * basketball, and once the old row is gone nothing else says they were a pair.
 */
async function targetReasons(ctx: ReadCtx, from: Doc<"teams"> | null, to: Doc<"teams">): Promise<string[]> {
  return [...(from ? mismatchReasons(from, to) : []), ...(await schoolReasons(ctx, to))];
}

/** Why a row is not a college basketball school, or nothing. */
async function schoolReasons(ctx: ReadCtx, to: Doc<"teams">): Promise<string[]> {
  const reasons: string[] = [];
  if (to.sportId !== (await findBasketballSportId(ctx as QueryCtx))) {
    reasons.push("The school's row is not in basketball.");
  }
  const league = to.leagueId === undefined ? null : await ctx.db.get(to.leagueId);
  if (league?.level !== "college") reasons.push("The school's row is not in a college league.");
  return reasons;
}

// ---------------------------------------------------------------------------
// Finding the references
// ---------------------------------------------------------------------------

const SCAN_SOURCES = [
  "players",
  "selectorOptions",
  "collectionContainers",
  "mlbSyncSuggestions",
  "teams",
] as const;
type ScanSource = (typeof SCAN_SOURCES)[number];

/** Rows per page, by table (bytes are capped as well). */
const SCAN_PAGE: Record<ScanSource, number> = {
  players: 1000,
  selectorOptions: 500,
  collectionContainers: 100,
  mlbSyncSuggestions: 500,
  teams: 500,
};

/** How a reference the fold does not move is named in a refusal. */
const BLOCKED_WORDS = {
  selectorOptions: "a set or checklist row's team (selectorOptions.teamIds)",
  collectionContainers: "a smart binder's rule (collectionContainers.rule)",
  mlbSyncSuggestions: "an open sync question (mlbSyncSuggestions)",
  teams: "another team's parent club (teams.parentClubs)",
  cardTeamLinks: "a card index row whose card is gone (cardTeamLinks)",
} as const;
type BlockedKind = keyof typeof BLOCKED_WORDS;

const stintViewValidator = v.object({
  fromYear: v.optional(v.number()),
  toYear: v.optional(v.number()),
  role: v.optional(stintRoleValidator),
});

const playerMoveValidator = v.object({
  playerId: v.id("players"),
  name: v.string(),
  /** The stints on the old row. */
  stints: v.array(stintViewValidator),
  /** Every stint on the school row afterwards. */
  schoolStints: v.array(stintViewValidator),
  joined: v.number(),
});
type PlayerMove = Infer<typeof playerMoveValidator>;

const scanPageValidator = v.object({
  players: v.array(v.object({ fromTeamId: v.id("teams"), move: playerMoveValidator })),
  blocked: v.array(v.object({ fromTeamId: v.id("teams"), id: v.string() })),
  isDone: v.boolean(),
  continueCursor: v.string(),
});
type ScanPage = Infer<typeof scanPageValidator>;

const viewOf = ({ teamId: _teamId, ...years }: StoredStint): Infer<typeof stintViewValidator> => {
  void _teamId;
  return years;
};

/** One page of one table: every reference to any pair's old row. Reads only. */
export const scanPage = internalQuery({
  args: {
    source: v.union(
      v.literal("players"),
      v.literal("selectorOptions"),
      v.literal("collectionContainers"),
      v.literal("mlbSyncSuggestions"),
      v.literal("teams"),
    ),
    pairs: v.array(pairValidator),
    cursor: v.union(v.string(), v.null()),
  },
  returns: scanPageValidator,
  handler: async (ctx, { source, pairs, cursor }): Promise<ScanPage> => {
    const players: ScanPage["players"] = [];
    const blocked: ScanPage["blocked"] = [];
    const block = (id: string, teamIds: ReadonlyArray<Id<"teams">>) => {
      for (const { fromTeamId } of pairs) {
        if (teamIds.includes(fromTeamId)) blocked.push({ fromTeamId, id });
      }
    };
    const opts = { cursor, numItems: SCAN_PAGE[source], maximumBytesRead: SCAN_PAGE_BYTES };
    const done = (page: { isDone: boolean; continueCursor: string }): ScanPage => ({
      players,
      blocked,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    });
    switch (source) {
      case "players": {
        const page = await ctx.db.query("players").paginate(opts);
        for (const player of page.page) {
          const career = player.teamYears ?? [];
          for (const { fromTeamId, toTeamId } of pairs) {
            const fold = foldStints(career, fromTeamId, toTeamId);
            if (!fold) continue;
            players.push({
              fromTeamId,
              move: {
                playerId: player._id,
                name: player.name,
                stints: career.filter((s) => s.teamId === fromTeamId).map(viewOf),
                schoolStints: fold.teamYears.filter((s) => s.teamId === toTeamId).map(viewOf),
                joined: fold.joined,
              },
            });
          }
        }
        return done(page);
      }
      case "selectorOptions": {
        const page = await ctx.db.query("selectorOptions").paginate(opts);
        for (const row of page.page) block(row._id, row.teamIds ?? []);
        return done(page);
      }
      case "collectionContainers": {
        const page = await ctx.db.query("collectionContainers").paginate(opts);
        for (const row of page.page) {
          block(
            row._id,
            (row.rule?.terms ?? []).flatMap(({ test }) =>
              test.kind === "team" || test.kind === "playedFor" ? test.teamIds : [],
            ),
          );
        }
        return done(page);
      }
      case "mlbSyncSuggestions": {
        const page = await pageSuggestionTeamIds(ctx, cursor, SCAN_PAGE[source]);
        for (const row of page.rows) block(row.id, row.teamIds);
        return done(page);
      }
      case "teams": {
        const page = await ctx.db.query("teams").paginate(opts);
        for (const row of page.page) {
          // A row's own entry naming itself goes with it.
          block(
            row._id,
            (row.parentClubs ?? []).map((c) => c.parentTeamId).filter((id) => id !== row._id),
          );
        }
        return done(page);
      }
    }
  },
});

const cardPageValidator = v.object({
  cards: v.number(),
  /** Index rows whose card is gone. */
  orphans: v.array(v.id("cardTeamLinks")),
  /** The next page's cursor; null when there is none. */
  next: v.union(v.number(), v.null()),
});
type CardPage = Infer<typeof cardPageValidator>;

/** One page of the cards showing a team, counted. Reads only. */
export const countCardsPage = internalQuery({
  args: { teamId: v.id("teams"), after: v.union(v.number(), v.null()) },
  returns: cardPageValidator,
  handler: async (ctx, { teamId, after }): Promise<CardPage> => {
    const links = await cardTeamLinkPage(ctx, teamId, after, TEAM_FOLD_CARD_PAGE);
    const orphans: Array<Id<"cardTeamLinks">> = [];
    for (const link of links) {
      if (!(await ctx.db.get(link.cardChecklistId))) orphans.push(link._id);
    }
    return { cards: links.length - orphans.length, orphans, next: nextCursor(links) };
  },
});

const nextCursor = (links: ReadonlyArray<Doc<"cardTeamLinks">>): number | null =>
  links.length < TEAM_FOLD_CARD_PAGE ? null : links[links.length - 1]._creationTime;

// ---------------------------------------------------------------------------
// The writes
// ---------------------------------------------------------------------------

/** Move one pair's stints on up to `PLAYER_BATCH` players, each re-read here. */
export const moveStints = internalMutation({
  args: { pair: pairValidator, playerIds: v.array(v.id("players")), ...armingArgs },
  returns: v.object({ players: v.number(), stints: v.number(), joined: v.number() }),
  handler: async (ctx, args) => {
    assertFoldArmed(args);
    await requirePair(ctx, args.pair);
    const out = { players: 0, stints: 0, joined: 0 };
    for (const playerId of args.playerIds) {
      const player = await ctx.db.get(playerId);
      const fold = foldStints(player?.teamYears ?? [], args.pair.fromTeamId, args.pair.toTeamId);
      if (!fold) continue;
      await ctx.db.patch(playerId, { teamYears: fold.teamYears, lastUpdated: Date.now() });
      out.players += 1;
      out.stints += fold.moved;
      out.joined += fold.joined;
    }
    return out;
  },
});

/**
 * Move one page of cards: the id swapped in place (a card showing both rows
 * keeps the school once), the description following only when it is still the
 * builder's and the title left as it is, as a player merge does
 * (`playerMerge.moveCardPlayer`). `syncCardTeamLinks` moves the index row and
 * settles the card's league.
 */
export const moveCards = internalMutation({
  args: { pair: pairValidator, after: v.union(v.number(), v.null()), ...armingArgs },
  returns: v.object({ cards: v.number(), next: v.union(v.number(), v.null()) }),
  handler: async (ctx, args) => {
    assertFoldArmed(args);
    const { fromTeamId, toTeamId } = args.pair;
    await requirePair(ctx, args.pair);
    const links = await cardTeamLinkPage(ctx, fromTeamId, args.after, TEAM_FOLD_CARD_PAGE);
    const leagueCache = newCardLeagueCache();
    const descriptions = newStoredCardReadCache();
    let cards = 0;
    for (const link of links) {
      const card = await ctx.db.get(link.cardChecklistId);
      // An index row whose card is gone: the walk names it and the fold stops.
      if (!card) continue;
      const teamOnCardIds = [
        ...new Set((card.teamOnCardIds ?? []).map((id) => (id === fromTeamId ? toTeamId : id))),
      ];
      if ((card.teamOnCardIds ?? []).includes(fromTeamId)) {
        const listingDescription = await refreshedListingDescription(
          ctx,
          card,
          { teamOnCardIds },
          descriptions,
        );
        await ctx.db.patch(card._id, {
          teamOnCardIds,
          ...(listingDescription !== undefined ? { listingDescription } : {}),
          lastUpdated: Date.now(),
        });
        cards += 1;
      }
      // Also clears an index row the card no longer backs.
      await syncCardTeamLinks(ctx, card, teamOnCardIds, { leagueCache });
    }
    return { cards, next: nextCursor(links) };
  },
});

/**
 * Delete the old row and give the school its names, in one transaction. Answers
 * `deleted: false` when a card or one of `playerIds` (the players this run
 * moved) names the old row again.
 */
export const deleteFoldedTeam = internalMutation({
  args: { pair: pairValidator, playerIds: v.array(v.id("players")), ...armingArgs },
  returns: v.object({ deleted: v.boolean(), aliasesAdded: v.array(v.string()) }),
  handler: async (ctx, args) => {
    assertFoldArmed(args);
    const inTheWay = await collegeRunInTheWay(ctx, Date.now());
    if (inTheWay) throw new ConvexError(inTheWay);
    const { from, to } = await requirePair(ctx, args.pair);
    if (!from) return { deleted: true, aliasesAdded: [] };
    const held = { deleted: false, aliasesAdded: [] };
    if (await teamHasCardTeamLinks(ctx, from._id)) return held;
    for (const playerId of args.playerIds) {
      const player = await ctx.db.get(playerId);
      if ((player?.teamYears ?? []).some((s) => s.teamId === from._id)) return held;
    }

    const plan = await planAliases(ctx, from, to);
    await syncTeamAliases(ctx, { teamId: from._id, sportId: from.sportId, aliases: [] });
    await ctx.db.delete(from._id);
    if (plan.added.length > 0) {
      await ctx.db.patch(to._id, { aliases: plan.aliases, lastUpdated: Date.now() });
      await syncTeamAliases(ctx, { teamId: to._id, sportId: to.sportId, aliases: plan.aliases });
    }
    // Ids and counts only.
    console.log(
      JSON.stringify({
        msg: "team_fold_deleted",
        fromTeamId: from._id,
        toTeamId: to._id,
        aliasesAdded: plan.added.length,
      }),
    );
    return { deleted: true, aliasesAdded: plan.added };
  },
});

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

const pairReportValidator = v.object({
  fromTeamId: v.id("teams"),
  toTeamId: v.id("teams"),
  fromName: v.union(v.string(), v.null()),
  toName: v.union(v.string(), v.null()),
  /**
   * `would-fold` (dry run) / `folded`; `nothing-to-do`: the old row is gone and
   * nothing names it; `refused`: see `reasons`, nothing is moved or deleted; `leftover`:
   * the old row is gone and something still names it (in a dry run, also the
   * stints and cards a real run would move).
   */
  status: v.union(
    v.literal("would-fold"),
    v.literal("folded"),
    v.literal("nothing-to-do"),
    v.literal("refused"),
    v.literal("leftover"),
  ),
  reasons: v.array(v.string()),
  /** Found by the first walk (a dry run: what a real run would move). */
  found: v.object({ players: v.number(), stints: v.number(), joined: v.number(), cards: v.number() }),
  /** Written by this run; all 0 in a dry run. */
  moved: v.object({ players: v.number(), stints: v.number(), joined: v.number(), cards: v.number() }),
  players: v.array(playerMoveValidator),
  aliasesToAdd: v.array(v.string()),
  aliasesSkipped: v.array(aliasSkippedValidator),
  dropped: v.array(droppedValidator),
  otherReferences: v.array(
    v.object({ kind: v.string(), count: v.number(), sampleIds: v.array(v.string()) }),
  ),
});
type PairReport = Infer<typeof pairReportValidator>;

const runResultValidator = v.object({ dryRun: v.boolean(), pairs: v.array(pairReportValidator) });

/** Every reference to one old row, as one set of walks found them. */
type Refs = { players: PlayerMove[]; cards: number; blocked: Map<BlockedKind, string[]> };

const isMovable = (refs: Refs) => refs.players.length > 0 || refs.cards > 0;

function blockedReferences(refs: Refs): PairReport["otherReferences"] {
  return [...refs.blocked].map(([kind, ids]) => ({
    kind: BLOCKED_WORDS[kind],
    count: ids.length,
    sampleIds: ids.slice(0, SAMPLE_IDS),
  }));
}

const blockedReasons = (references: PairReport["otherReferences"]): string[] =>
  references.map((r) => `Still named by ${r.kind}: ${r.count}.`);

/** Walk every table once for all `pairs`, keyed by the old row's id. */
async function gatherReferences(
  ctx: ActionCtx,
  pairs: ReadonlyArray<Pair>,
): Promise<Map<Id<"teams">, Refs>> {
  const out = new Map<Id<"teams">, Refs>(
    pairs.map((p) => [p.fromTeamId, { players: [], cards: 0, blocked: new Map() }]),
  );
  if (pairs.length === 0) return out;
  const block = (teamId: Id<"teams">, kind: BlockedKind, id: string) => {
    const { blocked } = out.get(teamId)!;
    blocked.set(kind, [...(blocked.get(kind) ?? []), id]);
  };
  const walkTable = async (source: ScanSource) => {
    let cursor: string | null = null;
    for (;;) {
      const page: ScanPage = await ctx.runQuery(internal.collegeBasketballTeamFold.scanPage, {
        source,
        pairs: [...pairs],
        cursor,
      });
      for (const { fromTeamId, move } of page.players) out.get(fromTeamId)!.players.push(move);
      if (source !== "players") {
        for (const { fromTeamId, id } of page.blocked) block(fromTeamId, source, id);
      }
      if (page.isDone) return;
      cursor = page.continueCursor;
    }
  };
  const walkCards = async (teamId: Id<"teams">) => {
    let after: number | null = null;
    do {
      const page: CardPage = await ctx.runQuery(internal.collegeBasketballTeamFold.countCardsPage, {
        teamId,
        after,
      });
      out.get(teamId)!.cards += page.cards;
      for (const id of page.orphans) block(teamId, "cardTeamLinks", id);
      after = page.next;
    } while (after !== null);
  };
  await Promise.all([
    ...SCAN_SOURCES.map(walkTable),
    (async () => {
      for (const pair of pairs) await walkCards(pair.fromTeamId);
    })(),
  ]);
  return out;
}

/** Each row in one pair only, so no row is both folded away and folded into. */
function assertDistinctPairs(pairs: ReadonlyArray<Pair>): void {
  if (pairs.length === 0 || pairs.length > TEAM_FOLD_PAIRS_MAX) {
    throw new ConvexError(`Send between 1 and ${TEAM_FOLD_PAIRS_MAX} pairs.`);
  }
  const from = new Set(pairs.map((p) => p.fromTeamId));
  if (from.size !== pairs.length) throw new ConvexError("One team is folded away twice.");
  if (pairs.some((p) => from.has(p.toTeamId))) {
    throw new ConvexError("A team is both folded away and folded into.");
  }
}

/**
 * Ops entry. A dry run unless `dryRun: false`, which also needs
 * `confirm: "BULK_LOAD"`, `ALLOW_BULK_LOAD=true` and, on production,
 * `confirmProd: "BASKETBALL_TEAM_FOLD_PROD"`. One refused pair does not stop the
 * others. A run that stops part way is finished by running it again.
 */
export const run = internalAction({
  args: {
    pairs: v.array(pairValidator),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    confirmProd: v.optional(v.string()),
  },
  returns: runResultValidator,
  handler: async (ctx, args): Promise<Infer<typeof runResultValidator>> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun) assertFoldArmed(args);
    assertDistinctPairs(args.pairs);
    if (!dryRun) {
      const inTheWay: string | null = await ctx.runQuery(
        internal.collegeBasketballTeamFold.readCollegeRunInTheWay,
        { now: Date.now() },
      );
      if (inTheWay) throw new ConvexError(inTheWay);
    }
    const arming = {
      confirm: args.confirm ?? "",
      ...(args.confirmProd !== undefined ? { confirmProd: args.confirmProd } : {}),
    };

    let refs = await gatherReferences(ctx, args.pairs);
    const refsOf = (pair: Pair) => refs.get(pair.fromTeamId)!;
    const reports = new Map<Id<"teams">, PairReport>();
    for (const pair of args.pairs) {
      const { reasons, ...facts }: PairFacts = await ctx.runQuery(
        internal.collegeBasketballTeamFold.readPair,
        { pair },
      );
      const found = refsOf(pair);
      const otherReferences = blockedReferences(found);
      const report: PairReport = {
        ...pair,
        ...facts,
        status: "would-fold",
        reasons: [...reasons, ...blockedReasons(otherReferences)],
        found: {
          players: found.players.length,
          stints: found.players.reduce((n, p) => n + p.stints.length, 0),
          joined: found.players.reduce((n, p) => n + p.joined, 0),
          cards: found.cards,
        },
        moved: { players: 0, stints: 0, joined: 0, cards: 0 },
        players: found.players,
        otherReferences,
      };
      if (facts.fromName === null && reasons.length === 0) {
        if (isMovable(found)) {
          report.reasons.push(
            "The old team is gone, but players or cards still name it. A real run moves them to the school.",
          );
        }
        report.status = report.reasons.length > 0 ? "leftover" : "nothing-to-do";
      } else if (report.reasons.length > 0) {
        report.status = "refused";
      }
      reports.set(pair.fromTeamId, report);
    }
    const result = () => ({ dryRun, pairs: args.pairs.map((p) => reports.get(p.fromTeamId)!) });
    if (dryRun) return result();

    const movedPlayers = new Map<Id<"teams">, Set<Id<"players">>>();
    const movePair = async (pair: Pair) => {
      const { moved } = reports.get(pair.fromTeamId)!;
      const ids = refsOf(pair).players.map((p) => p.playerId);
      const seen = movedPlayers.get(pair.fromTeamId) ?? new Set();
      ids.forEach((id) => seen.add(id));
      movedPlayers.set(pair.fromTeamId, seen);
      for (let at = 0; at < ids.length; at += PLAYER_BATCH) {
        const wrote: { players: number; stints: number; joined: number } = await ctx.runMutation(
          internal.collegeBasketballTeamFold.moveStints,
          { pair, playerIds: ids.slice(at, at + PLAYER_BATCH), ...arming },
        );
        moved.players += wrote.players;
        moved.stints += wrote.stints;
        moved.joined += wrote.joined;
      }
      let after: number | null = null;
      do {
        const wrote: { cards: number; next: number | null } = await ctx.runMutation(
          internal.collegeBasketballTeamFold.moveCards,
          { pair, after, ...arming },
        );
        moved.cards += wrote.cards;
        after = wrote.next;
      } while (after !== null);
    };
    const settle = (pair: Pair, status: PairReport["status"], reasons: string[]) => {
      const report = reports.get(pair.fromTeamId)!;
      report.status = status;
      report.reasons = reasons;
      report.otherReferences = blockedReferences(refsOf(pair));
    };

    // Move, walk again, and delete a row only after a walk that found nothing.
    let open = args.pairs.filter((p) => reports.get(p.fromTeamId)!.status === "would-fold");
    // A row an earlier run deleted before its last walk: only that walk is left to do.
    const deleted = args.pairs.filter((p) => {
      const { fromName, toName } = reports.get(p.fromTeamId)!;
      return fromName === null && toName !== null && isMovable(refsOf(p));
    });
    for (let round = 0; open.length > 0; round++) {
      const next: Pair[] = [];
      for (const pair of open) {
        const found = refsOf(pair);
        if (found.blocked.size > 0) {
          settle(pair, "refused", blockedReasons(blockedReferences(found)));
          continue;
        }
        if (!isMovable(found)) {
          const outcome: { deleted: boolean; aliasesAdded: string[] } = await ctx.runMutation(
            internal.collegeBasketballTeamFold.deleteFoldedTeam,
            {
              pair,
              playerIds: [...(movedPlayers.get(pair.fromTeamId) ?? [])].slice(0, PLAYER_BATCH),
              ...arming,
            },
          );
          if (outcome.deleted) {
            deleted.push(pair);
            continue;
          }
        }
        if (round >= MAX_ROUNDS) {
          settle(pair, "refused", [
            "Something keeps naming the old team while it is being folded. Run it again.",
          ]);
          continue;
        }
        await movePair(pair);
        next.push(pair);
      }
      open = next;
      if (open.length > 0) refs = await gatherReferences(ctx, open);
    }

    // What was written while the rows were being deleted, by this run or the one that died.
    refs = await gatherReferences(ctx, deleted);
    for (const pair of deleted) {
      if (isMovable(refsOf(pair))) await movePair(pair);
      const reasons = blockedReasons(blockedReferences(refsOf(pair)));
      settle(pair, reasons.length > 0 ? "leftover" : "folded", reasons);
    }
    return result();
  },
});
