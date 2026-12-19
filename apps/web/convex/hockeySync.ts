/**
 * NEO-907 (H6) - the nightly NHL sync (sportsdataverse's NHL game-roster files,
 * and the NHL's own records for birth dates, the draft and head coaches): the
 * cron entry, the lease, the plan, the safety stop and the apply. The port of
 * `basketballSync.ts` (itself `footballSync.ts`); the database half is
 * `hockeySyncWrites.ts`, the pure rules are `lib/hockeySync/`, the files and
 * calls are `adapters/nhlGameRosters.ts` and `adapters/nhl.ts`.
 *
 * The files and the NHL are an input and a link, never NB's truth (D1): a night
 * adds the season to each dressed player's stint on his team (D2), creates the
 * players and head coaches NB lacks, attaches the NHL ids as links, creates this
 * year's draftees without a stint (D6), and turns every disagreement into a
 * source-labelled suggestion. It never deletes or renames an NB row, never
 * creates a team, and closes nothing: the file lists only games played, so a
 * missing row is not a release.
 *
 * ## Shape of a night (BC1, as basketball's)
 *
 *   labels -> facts -> rosters -> draft -> coaches -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the
 * small running state in its arguments. The night runs the chain TWICE: the
 * PLAN phase counts and writes nothing, `checkSafetyStop` reads the counts,
 * then the APPLY phase runs the same chain and writes. The coach pass runs after
 * the roster pass, so the overlap check sees the season's playing stints.
 *
 * ## The season (the newest file)
 *
 * The newest `game_rosters_<label>.csv` is the season, found by one HEAD per
 * candidate (next year, this year, last year), as basketball does. The label is
 * the season's ENDING year and NB's stint year is the START year, so label 2027
 * is stint year 2026 (`seasonOfFileLabel`). In the weeks before the new season's
 * file exists (July to the first October games) the newest file is last
 * season's: the night reads it, and a finished season writes nothing new, so
 * nothing is wrong and nothing is blocked. When no file exists for any of the
 * three years, or a HEAD fails for any other reason, the read has failed, as it
 * does for every other release file: the roster and coach passes fail, and the
 * draft pass is untouched (it keys on the calendar year, not the file).
 *
 * ## Birth dates (D3)
 *
 * The file has none. For a player NB does not hold by his NHL id, or holds
 * without a birth date, the night reads his own page, 4 at a time (the `facts`
 * step, in the plan phase only: the apply reuses what the plan read, so a night
 * reads a player once and a dry run's counts equal a real run's). The number of
 * reads is bounded per action and per night (`HOCKEY_LIMITS`); the rest wait for
 * the next step of the chain or the next night. A player whose read failed, or
 * who has not been read yet, is not written tonight (his rows are counted as
 * `held` and the run detail says so); a page with no birth date is a read that
 * worked.
 *
 * ## Head coaches
 *
 * One call returns every coach of the season so far (`endSeason` = the season),
 * more than one for a club that fired its coach, so there is no off-season
 * guess. Each record's franchise is resolved to the NHL team id it played under
 * that season, then to the NB row for the season. The record's NHL player id is
 * the D4 bridge and the coach list gives the birth date a bridge question shows.
 * The list is only that: when it cannot be read the pass carries on without birth
 * dates and says so in its run detail.
 *
 * ## Failure rules (D12)
 *
 *  - A failed fetch writes nothing in its scope and clears nothing there.
 *  - A failed source fails its own pass and is recorded; the other passes run.
 *  - An NHL team id no NB team holds (or two era rows the season cannot pick
 *    between) waits: its rows are not written and the id is listed in the pass's
 *    `lastRun.detail`.
 *  - The last step throws when any pass failed, so Sentry hears of it; a dry run
 *    never throws.
 *
 * ## The flag
 *
 * `HOCKEY_SYNC_ENABLED`. Off: the cron entry returns before any fetch, read or
 * write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  getCoachFranchiseRecords,
  getCoaches,
  getDraft,
  getFranchiseTeams,
  getPlayerFacts,
} from "./adapters/nhl";
import { getNhlSeasonPlayers, newestRosterLabel } from "./adapters/nhlGameRosters";
import {
  HOCKEY_DETECT_CHUNK,
  HOCKEY_LOOKUP_CHUNK,
  HOCKEY_NIGHT_PASSES,
  hockeyFlagOn,
  type HockeyNightPass,
} from "./hockeySyncWrites";
import {
  freshNightCarry,
  makeTally,
  planCarryArgs,
  sharedTargetsOf,
  sumRun,
  writeChunks,
  type NightCarry,
  type Tally,
} from "./footballSync";
import { franchiseTeamIn } from "./lib/hockeySync/coachSeasons";
import { draftYearToRead, planDraftees } from "./lib/hockeySync/people";
import { seasonOfFileLabel } from "./lib/hockeySync/season";
import { tiedIdsOf } from "./lib/newestId";
import type { NhlSeasonPlayer } from "./lib/hockeySync/types";
import { addCounts, lastRunCounts, safetyCountsOf, type SyncCounts } from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { chunk, mapLimit, MAX_IN_FLIGHT, messageOf } from "./mlbSync";
import { rosterNameIsUsable } from "./mlbSyncWrites";
import { deploymentName } from "./observability";

/** A runaway guard on the sweep's paging loop (= basketball's). */
const MAX_SWEEP_PAGES = 500;

/**
 * The seam a test replaces: what time the night reads the clock at, for the
 * label search (which years to look for), the draft year and the read budget.
 * Production reads the clock.
 */
export const hockeySyncIo: { now: () => number } = {
  now: () => Date.now(),
};

/**
 * How much of the NHL's own page one action and one night may read (D3). A plain
 * object, not constants, so a test can lower a bound instead of building a night
 * of a thousand players. Nothing but a test writes it.
 *
 *  - `readsPerAction`: pages read by one `facts` step; the chain reschedules it
 *    until the night's pages are read. 100 pages at 4 in flight is 25 rounds,
 *    each far under the 15 s call timeout in practice.
 *  - `readsPerNight`: pages a night reads (10 steps of 100). Past it the rest
 *    wait for the next night; this also keeps the carried list under Convex's
 *    8,192-entry array limit.
 *  - `readBudgetMs`: no new page is started in an action after this long, so a
 *    slow night never nears the action's 10-minute limit; what was not started
 *    stays for the next step.
 */
export const HOCKEY_LIMITS = {
  readsPerAction: 100,
  readsPerNight: 1000,
  readBudgetMs: 3 * 60 * 1000,
};

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
type StepKind = "labels" | "facts" | "rosters" | "draft" | "coaches" | "sweep" | "end";
type Step = { kind: StepKind };

const ORDER: Step[] = [
  { kind: "labels" },
  { kind: "facts" },
  { kind: "rosters" },
  { kind: "draft" },
  { kind: "coaches" },
  { kind: "sweep" },
  { kind: "end" },
];

export type HockeyRunCounts = Record<HockeyNightPass, SyncCounts>;

/** What the plan's page reads cost and found, replayed into the apply's counts so a real run reports them. */
export type ReadStats = { fetched: number; failed: number; deferred: number; firstError?: string };

export type HockeyCarry = NightCarry<HockeyNightPass> & {
  /** The newest roster file's label (the season's ENDING year). `season` is NB's stint year. */
  label?: number;
  /** The plan could not read the roster file: the pass already failed once. */
  rosterFailed?: boolean;
  /** D3: [NHL player id, birth date or ""] for each page read. "" is a page that has no date. */
  facts?: Array<[string, string]>;
  /** Plan only: ids whose page is still to read. Absent until the first `facts` step has run. */
  pending?: string[];
  readStats?: ReadStats;
  /** The draft's calendar year, once its step ran (the `nhlDraft` pass's season). */
  draftYear?: number;
  /** Lines a pass's run detail lists beyond its failures. */
  notes?: Partial<Record<HockeyNightPass, string[]>>;
};

type Carried = Pick<HockeyCarry, "facts" | "readStats">;

export const freshHockeyCarry = (
  phase: Phase,
  planCounts?: HockeyRunCounts,
  nightShared?: Id<"players">[],
  carried?: Carried,
): HockeyCarry => ({
  ...freshNightCarry(HOCKEY_NIGHT_PASSES, phase, planCounts, nightShared),
  ...(carried?.facts ? { facts: carried.facts } : {}),
  ...(carried?.readStats ? { readStats: carried.readStats } : {}),
});

type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});

const stepValidator = v.object({ kind: v.string() });

const note = (carry: HockeyCarry, pass: HockeyNightPass, line: string): void => {
  const lines = ((carry.notes ??= {})[pass] ??= []);
  if (!lines.includes(line)) lines.push(line);
};

const fail = (carry: HockeyCarry, pass: HockeyNightPass, message: string): void => {
  carry.failures.push({ pass, message });
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Reading the file and the teams
// ---------------------------------------------------------------------------

type Detected = ReadonlyArray<{ code: string; state: string; eraId?: Id<"teams"> }>;

/**
 * The NB era row each NHL team id means in the stint year: present ids map to
 * their row; the rest wait and are listed on the carry for the pass's run
 * detail (D8).
 */
export function settleTeams(
  carry: HockeyCarry,
  tally: Tally<HockeyNightPass>,
  pass: HockeyNightPass,
  detected: Detected,
): Map<string, Id<"teams">> {
  const eraOf = new Map<string, Id<"teams">>();
  const waiting: string[] = [];
  for (const d of detected) {
    if (d.state === "present" && d.eraId) eraOf.set(d.code, d.eraId);
    else waiting.push(d.code);
  }
  if (waiting.length > 0) {
    tally(pass, { teamsWaiting: waiting.length });
    const all = ((carry.waiting ??= {})[pass] ??= []);
    for (const code of waiting) if (!all.includes(code)) all.push(code);
  }
  return eraOf;
}

/** Which NB era row each NHL team id means in `season`, asked a chunk at a time. */
export async function detectTeamIds(ctx: ActionCtx, codes: ReadonlyArray<string>, season: number): Promise<Detected> {
  const out: Array<{ code: string; state: string; eraId?: Id<"teams"> }> = [];
  for (const part of chunk([...codes].sort(), HOCKEY_DETECT_CHUNK)) {
    out.push(...(await ctx.runQuery(internal.hockeySyncWrites.detectTeams, { codes: part, season })));
  }
  return out;
}

/** The roster file's rows by NHL team id; names the loader would refuse to bound are dropped and counted. */
export function rosterRowsByTeam(rows: ReadonlyArray<NhlSeasonPlayer>): {
  byTeam: Map<string, NhlSeasonPlayer[]>;
  held: number;
} {
  const byTeam = new Map<string, NhlSeasonPlayer[]>();
  let held = 0;
  for (const r of rows) {
    if (!rosterNameIsUsable(r.fullName)) {
      held += 1;
      continue;
    }
    const list = byTeam.get(r.nhlTeamId) ?? [];
    list.push(r);
    byTeam.set(r.nhlTeamId, list);
  }
  return { byTeam, held };
}

/**
 * NEO-817: every player id the season file gave each team, as the adapter
 * returned the rows (it drops unreadable ones first), before the unnameable-row
 * filter, the unread-birth-date filter and the draft: what a person's held id
 * is checked against when the newest id is taken (`lib/newestId.ts`).
 */
export function rawIdsByTeam(rows: ReadonlyArray<NhlSeasonPlayer>): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const ids = out.get(r.nhlTeamId) ?? new Set<string>();
    ids.add(r.nhlPlayerId);
    out.set(r.nhlTeamId, ids);
  }
  return new Map([...out].map(([team, ids]) => [team, [...ids]]));
}

/**
 * NEO-817: for each team, the ids of `rawIdsByTeam` that share a normalised name
 * with another id of the same team. Worked out on the whole team so a chunk
 * boundary cannot hide the pair; sent with every chunk.
 */
export function tiedIdsByTeam(rows: ReadonlyArray<NhlSeasonPlayer>): Map<string, string[]> {
  const out = new Map<string, Array<{ id: string; name: string }>>();
  for (const r of rows) {
    const list = out.get(r.nhlTeamId) ?? [];
    list.push({ id: r.nhlPlayerId, name: r.fullName });
    out.set(r.nhlTeamId, list);
  }
  return new Map([...out].map(([team, list]) => [team, tiedIdsOf(list)]));
}

/** The ids among `ids` NB needs a birth date for (D3), asked a chunk at a time. */
export async function needBirthDateIds(ctx: ActionCtx, ids: ReadonlyArray<string>): Promise<string[]> {
  const out: string[] = [];
  for (const part of chunk(ids, HOCKEY_LOOKUP_CHUNK)) {
    out.push(...(await ctx.runQuery(internal.hockeySyncWrites.needBirthDates, { playerIds: part })));
  }
  return out;
}

const distinct = (rows: ReadonlyArray<NhlSeasonPlayer>): string[] => [...new Set(rows.map((r) => r.nhlPlayerId))];

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/** The season's file: its label and NB's stint year. A failed read fails the roster and coach passes only. */
async function labelsStep(carry: HockeyCarry, tally: Tally<HockeyNightPass>): Promise<void> {
  const res = await newestRosterLabel(hockeySyncIo.now());
  tally("nhlRosters", { fetched: 1 });
  if (!res.ok) {
    tally("nhlRosters", { failedFetches: 1 });
    fail(carry, "nhlRosters", res.error);
    return;
  }
  carry.label = res.label;
  carry.season = seasonOfFileLabel(res.label);
}

/** The aggregated line for pages that could not be read; one line however many failed. */
const readFailureLine = (s: ReadStats): string =>
  `${plural(s.failed, "player page", "player pages")} could not be read, so those players wait for the next run.${
    s.firstError ? ` First error: ${s.firstError}` : ""
  }`;

/** What the night's page reads left undone, said once in the run detail. */
function readNotes(carry: HockeyCarry, stats: ReadStats): void {
  if (stats.failed > 0) fail(carry, "nhlRosters", readFailureLine(stats));
  if (stats.deferred > 0) {
    note(
      carry,
      "nhlRosters",
      `${plural(stats.deferred, "player page", "player pages")} past the night's read limit wait for the next run.`,
    );
  }
}

/**
 * D3: read the pages of the players NB needs a birth date for, 4 at a time, a
 * bounded number per action and per night. The plan reads; the apply replays
 * what the plan read into its own counts. Reschedules itself (the chain's
 * caller) while pages are still pending.
 */
async function factsStep(ctx: ActionCtx, carry: HockeyCarry, tally: Tally<HockeyNightPass>): Promise<void> {
  const pass: HockeyNightPass = "nhlRosters";
  const stats = (carry.readStats ??= { fetched: 0, failed: 0, deferred: 0 });
  if (carry.phase === "apply") {
    // The plan read every page there is to read tonight; the apply reads none.
    if (stats.fetched > 0) tally(pass, { fetched: stats.fetched, failedFetches: stats.failed });
    readNotes(carry, stats);
    return;
  }
  const season = carry.season;
  if (season === undefined) {
    carry.pending = [];
    return;
  }

  if (carry.pending === undefined) {
    const res = await getNhlSeasonPlayers(season);
    tally(pass, { fetched: 1 });
    if (!res.ok) {
      tally(pass, { failedFetches: 1 });
      fail(carry, pass, res.error);
      carry.rosterFailed = true;
      carry.pending = [];
      return;
    }
    const { byTeam } = rosterRowsByTeam(res.data.rows);
    const detected = await detectTeamIds(ctx, [...byTeam.keys()], season);
    const present = new Set(detected.filter((d) => d.state === "present").map((d) => d.code));
    // Only a player on a team that will be written is worth a page.
    const ids = [...new Set([...byTeam.entries()].filter(([code]) => present.has(code)).flatMap(([, rows]) => distinct(rows)))].sort();
    const need = await needBirthDateIds(ctx, ids);
    carry.pending = need.slice(0, HOCKEY_LIMITS.readsPerNight);
    stats.deferred = Math.max(0, need.length - HOCKEY_LIMITS.readsPerNight);
  }

  const batch = carry.pending.slice(0, HOCKEY_LIMITS.readsPerAction);
  const startedAt = hockeySyncIo.now();
  const done = new Set<string>();
  await mapLimit(batch, MAX_IN_FLIGHT, async (id) => {
    // No new page is started once the action's budget is spent; it stays pending.
    if (hockeySyncIo.now() - startedAt > HOCKEY_LIMITS.readBudgetMs) return;
    done.add(id);
    const res = await getPlayerFacts(id);
    tally(pass, { fetched: 1 });
    stats.fetched += 1;
    if (!res.ok) {
      // This player is skipped tonight; nobody else is touched.
      tally(pass, { failedFetches: 1 });
      stats.failed += 1;
      stats.firstError ??= truncateSyncError(res.error);
      return;
    }
    (carry.facts ??= []).push([id, res.data.birthDate ?? ""]);
  });
  carry.pending = carry.pending.filter((id) => !done.has(id));
  if (done.size === 0 && carry.pending.length > 0) {
    // Nothing could start: leave the rest for the next night rather than loop.
    stats.deferred += carry.pending.length;
    carry.pending = [];
  }
  if (carry.pending.length === 0) readNotes(carry, stats);
}

async function rostersStep(
  ctx: ActionCtx,
  run: Run,
  carry: HockeyCarry,
  tally: Tally<HockeyNightPass>,
): Promise<void> {
  const pass: HockeyNightPass = "nhlRosters";
  const season = carry.season;
  if (season === undefined || carry.rosterFailed) return;
  const plan = carry.phase === "plan";
  const res = await getNhlSeasonPlayers(season);
  tally(pass, { fetched: 1 });
  if (!res.ok) {
    // Nothing is written; no status is read off a roster we could not see.
    tally(pass, { failedFetches: 1 });
    fail(carry, pass, res.error);
    return;
  }
  if (res.data.skipped > 0) tally(pass, { held: res.data.skipped });
  const { byTeam, held } = rosterRowsByTeam(res.data.rows);
  if (held > 0) tally(pass, { held });
  const rawIds = rawIdsByTeam(res.data.rows);
  const tiedIds = tiedIdsByTeam(res.data.rows);
  const detected = await detectTeamIds(ctx, [...byTeam.keys()], season);
  const eraOf = settleTeams(carry, tally, pass, detected);

  // D3: a player who still needs a birth date and has none read is not written tonight.
  const dates = new Map(carry.facts ?? []);
  const unread = new Set(
    await needBirthDateIds(
      ctx,
      [...new Set([...byTeam.entries()].filter(([code]) => eraOf.has(code)).flatMap(([, rows]) => distinct(rows)))]
        .filter((id) => !dates.has(id))
        .sort(),
    ),
  );
  if (unread.size > 0) {
    note(
      carry,
      pass,
      `${plural(unread.size, "player", "players")} not written: ${
        unread.size === 1 ? "his" : "their"
      } birth date was not read tonight (the page failed or is past the night's read limit); read again on the next run.`,
    );
  }

  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  for (const [code, rows] of [...byTeam.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    if (carry.halted) return;
    const teamId = eraOf.get(code);
    if (!teamId) continue;
    const written = rows.filter((r) => !unread.has(r.nhlPlayerId));
    if (written.length < rows.length) tally(pass, { held: rows.length - written.length });
    try {
      await writeChunks(carry, tally, plan, written, false, seenPairs, pass, (part) =>
        ctx.runMutation(internal.hockeySyncWrites.applyRoster, {
          plan,
          season,
          teamId,
          teamCode: code,
          loadStartedAt: run.startedAt,
          rows: part.map((r) => {
            const birthDate = dates.get(r.nhlPlayerId);
            return {
              nhlPlayerId: r.nhlPlayerId,
              fullName: r.fullName,
              ...(birthDate ? { birthDate } : {}),
            };
          }),
          // NEO-817: the team's whole player list, with every chunk.
          fetchedIds: rawIds.get(code) ?? [],
          tiedIds: tiedIds.get(code) ?? [],
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      fail(carry, pass, messageOf(e));
    }
  }
}

/**
 * D6 (MLB's `draftStep`): everyone the NHL's draft of the current calendar year
 * lists becomes an NB player on draft day, with NO stint (his first stint comes
 * from a roster). No season file is needed. A pick with no id yet is skipped (a
 * later night reads the list again), an empty list is one fetch and no write,
 * and only ids no NB player holds go on.
 */
async function draftStep(
  ctx: ActionCtx,
  run: Run,
  carry: HockeyCarry,
  tally: Tally<HockeyNightPass>,
): Promise<void> {
  const pass: HockeyNightPass = "nhlDraft";
  const year = draftYearToRead(new Date(hockeySyncIo.now()));
  carry.draftYear = year;
  const plan = carry.phase === "plan";
  const res = await getDraft(year);
  tally(pass, { fetched: 1 });
  if (!res.ok) {
    // Idempotent: tomorrow reads the same draft.
    tally(pass, { failedFetches: 1 });
    fail(carry, pass, res.error);
    return;
  }
  const picks = planDraftees(res.data.picks, year);
  const refused = res.data.skipped + picks.held;
  if (refused > 0) tally(pass, { held: refused });
  if (picks.noId > 0) {
    note(carry, pass, `${plural(picks.noId, "pick has", "picks have")} no NHL id yet; read again tomorrow.`);
  }
  if (picks.rows.length === 0) return;
  const unheld = new Set<string>();
  for (const part of chunk(picks.rows.map((r) => r.nhlPlayerId), HOCKEY_LOOKUP_CHUNK)) {
    for (const id of await ctx.runQuery(internal.hockeySyncWrites.unheldPlayerIds, { playerIds: part })) unheld.add(id);
  }
  const rows = picks.rows.filter((r) => unheld.has(r.nhlPlayerId));
  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  try {
    await writeChunks(carry, tally, plan, rows, false, seenPairs, pass, (part) =>
      ctx.runMutation(internal.hockeySyncWrites.applyDraft, {
        plan,
        season: year,
        loadStartedAt: run.startedAt,
        rows: part.map((r) => ({
          nhlPlayerId: r.nhlPlayerId,
          fullName: r.fullName,
          ...(r.birthDate ? { birthDate: r.birthDate } : {}),
        })),
        ...planCarryArgs(carry, plan),
      }),
    );
  } catch (e) {
    fail(carry, pass, messageOf(e));
  }
}

/** The line a failed coach-list read leaves: the pass went on without birth dates. */
export const coachListNote = (error: string): string =>
  `The NHL coach list could not be read, so coach questions show no birth date. ${truncateSyncError(error)}`;

/**
 * The head coaches of the season so far: one call per source (the season's
 * records, which franchise each team id belongs to, and the coach list for birth
 * dates), the writes one team at a time (so a plan sees every earlier chunk's
 * creates). A failed read fails the pass and writes nothing.
 */
async function coachesStep(
  ctx: ActionCtx,
  run: Run,
  carry: HockeyCarry,
  tally: Tally<HockeyNightPass>,
): Promise<void> {
  const pass: HockeyNightPass = "nhlCoaches";
  const season = carry.season;
  if (season === undefined) {
    // The label read failed, so this pass cannot run. An empty answer and a
    // failed one differ: report the failure, as the roster pass does for its own.
    tally(pass, { fetched: 1, failedFetches: 1 });
    fail(carry, pass, "The NHL season read failed, so no coach was read.");
    return;
  }
  const plan = carry.phase === "plan";

  const records = await getCoachFranchiseRecords({ endSeason: season });
  tally(pass, { fetched: 1 });
  if (!records.ok) {
    tally(pass, { failedFetches: 1 });
    fail(carry, pass, records.error);
    return;
  }
  if (records.data.skipped > 0) tally(pass, { held: records.data.skipped });
  // A record that does not end in the season is not this night's (the filter says so).
  const ofSeason = records.data.records.filter((r) => r.endSeason === season);
  if (ofSeason.length < records.data.records.length) tally(pass, { held: records.data.records.length - ofSeason.length });
  if (ofSeason.length === 0) return;

  const teams = await getFranchiseTeams();
  tally(pass, { fetched: 1 });
  if (!teams.ok) {
    tally(pass, { failedFetches: 1 });
    fail(carry, pass, teams.error);
    return;
  }
  // The coach list only supplies a birth date shown on a question: without it the pass carries on.
  const list = await getCoaches();
  tally(pass, { fetched: 1 });
  if (!list.ok) {
    tally(pass, { failedFetches: 1 });
    note(carry, pass, coachListNote(list.error));
  }
  const birthDateOf = new Map(list.ok ? list.data.coaches.map((c) => [c.nhlCoachId, c.birthDate] as const) : []);

  const byTeam = new Map<string, Map<string, { coachId: string; name: string; bridgeId: string | null; birthDate: string | null }>>();
  const noTeam = new Set<string>();
  for (const r of ofSeason) {
    const nhlTeamId = franchiseTeamIn(teams.data.teams, r.franchiseId, season);
    if (nhlTeamId === null) {
      noTeam.add(r.franchiseId);
      continue;
    }
    const entries = byTeam.get(nhlTeamId) ?? new Map();
    if (!entries.has(r.nhlCoachId)) {
      entries.set(r.nhlCoachId, {
        coachId: r.nhlCoachId,
        name: r.coachName,
        bridgeId: r.nhlPlayerId,
        birthDate: birthDateOf.get(r.nhlCoachId) ?? null,
      });
    }
    byTeam.set(nhlTeamId, entries);
  }
  if (noTeam.size > 0) {
    tally(pass, { teamsWaiting: noTeam.size });
    note(
      carry,
      pass,
      `Waiting: no single NHL team id for franchise(s) ${[...noTeam].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join(", ")} in ${season}; their coaches were not written.`,
    );
  }
  const eraOf = settleTeams(carry, tally, pass, await detectTeamIds(ctx, [...byTeam.keys()], season));

  const seenPairs = new Set<string>();
  for (const [code, entries] of [...byTeam.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    if (carry.halted) return;
    const teamId = eraOf.get(code);
    if (!teamId) continue;
    const rows = [...entries.values()].sort((a, b) => a.coachId.localeCompare(b.coachId, "en", { numeric: true }));
    try {
      await writeChunks(carry, tally, plan, rows, false, seenPairs, pass, (part) =>
        ctx.runMutation(internal.hockeySyncWrites.applyCoaches, {
          plan,
          season,
          teamId,
          teamCode: code,
          loadStartedAt: run.startedAt,
          entries: part,
          // NEO-817: the team's whole coach list (coach ids only), with every chunk.
          fetchedIds: rows.map((r) => r.coachId),
          tiedIds: tiedIdsOf(rows.map((r) => ({ id: r.coachId, name: r.name }))),
          ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
        }),
      );
    } catch (e) {
      fail(carry, pass, messageOf(e));
    }
  }
}

/**
 * The re-verify sweep, once for the NHL source key. It reads NB rows only (no
 * fetch), so it runs whatever failed. A key's cleared count and any failure
 * belong to the pass that raised the question: `nhlRosters`.
 */
async function sweepStep(ctx: ActionCtx, carry: HockeyCarry, tally: Tally<HockeyNightPass>): Promise<void> {
  const pass: HockeyNightPass = "nhlRosters";
  let cursor: string | null = null;
  let done = false;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
      internal.mlbSyncSuggestions.sweepResolved,
      { cursor, syncSource: "nhl" },
    );
    tally(pass, { suggestionsCleared: res.cleared });
    if (res.isDone) {
      done = true;
      break;
    }
    cursor = res.continueCursor;
  }
  if (!done) fail(carry, pass, "The suggestion sweep did not finish.");
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

/** `basketballSync.finish` over the hockey passes. Every exit of a run comes here. */
async function finish(ctx: ActionCtx, run: Run, carry: HockeyCarry, stop?: { reason: string }): Promise<void> {
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = HOCKEY_NIGHT_PASSES.filter((p) => carry.failures.some((f) => f.pass === p));
  const passes = {} as Record<
    HockeyNightPass,
    {
      outcome: Outcome;
      counts: Record<string, number>;
      error?: string;
      season?: number;
      sourceSeason?: number;
      detail: {
        counts: Record<string, number>;
        failures: string[];
        dryRun?: boolean;
        planCounts?: Record<string, number>;
      };
    }
  >;
  for (const pass of HOCKEY_NIGHT_PASSES) {
    const mine = carry.failures.filter((f) => f.pass === pass).map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0) outcome = counts[pass].fetched > counts[pass].failedFetches ? "partial" : "failed";
    const notes: string[] = [];
    if (stop) notes.push(stop.reason);
    if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    // D8: the ids whose rows waited, listed for the operator.
    const waiting = carry.waiting?.[pass] ?? [];
    const lines = [
      ...(waiting.length > 0
        ? [`Waiting: no single NB team holds NHL team id(s) ${waiting.join(", ")} for the season; their rows were not written.`]
        : []),
      ...(carry.notes?.[pass] ?? []),
      ...mine,
    ];
    const season = pass === "nhlDraft" ? carry.draftYear : carry.season;
    const sourceSeason = pass === "nhlDraft" ? undefined : carry.label;
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
      ...(season !== undefined ? { season } : {}),
      ...(sourceSeason !== undefined ? { sourceSeason } : {}),
      detail: {
        counts: { ...counts[pass] },
        failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[pass] } } : {}),
      },
    };
  }

  await ctx.runMutation(internal.hockeySyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    passes,
  });

  const failed = stop !== undefined || failedPasses.length > 0;
  const event = {
    dryRun: run.dryRun,
    stopped: stop !== undefined,
    outcome: failed ? "failed" : "ok",
    failedPasses: failedPasses.length,
    durationMs: now - run.startedAt,
    ...total,
    lastRun: lastRunCounts(total),
  };
  const line = JSON.stringify({ msg: "hockey_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "hockey-sync",
      event: "hockey_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop ? stop.reason : `The hockey sync failed in: ${failedPasses.join(", ")}. See hockeySyncState.lastRun.`,
    );
  }
}

/** `basketballSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(
  ctx: ActionCtx,
  run: Run,
  pass: HockeyNightPass,
  next: Step,
  carry: HockeyCarry,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.hockeySync.step, { run, step: next, carry });
  } catch (e) {
    fail(carry, pass, `The next step could not be scheduled: ${messageOf(e)}`);
    await finish(ctx, run, carry, {
      reason: "The hockey sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: HockeyCarry): Promise<void> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = {
    ...carry.counts,
    nhlRosters: addCounts(carry.counts.nhlRosters, { suggestionsRaised: shared.people }),
  };
  if (run.dryRun) {
    await finish(ctx, run, carry);
    return;
  }
  const verdict = checkSafetyStop(safetyCountsOf(sumRun(carry.counts)), DEFAULT_SAFETY_THRESHOLDS, run.override);
  if (!verdict.ok) {
    await finish(ctx, run, carry, { reason: verdict.reason });
    return;
  }
  await scheduleNext(
    ctx,
    run,
    "nhlRosters",
    ORDER[0],
    freshHockeyCarry("apply", carry.counts, shared.ids, { facts: carry.facts, readStats: carry.readStats }),
  );
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

const startResultValidator = v.object({
  started: v.boolean(),
  runId: v.optional(v.string()),
  reason: v.optional(v.string()),
});

async function begin(
  ctx: ActionCtx,
  opts: { dryRun: boolean; override: boolean },
): Promise<{ started: boolean; runId?: string; reason?: string }> {
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const lease = await ctx.runMutation(internal.hockeySyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another hockey sync run holds the lease." };
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.hockeySync.step, {
    run,
    step: ORDER[0],
    carry: freshHockeyCarry("plan"),
  });
  return { started: true, runId };
}

/**
 * The cron entry. With the flag off it returns at once: no fetch, no read, no
 * write. Production sets the flag only after the dry run has been read.
 */
export const nightly = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx) => {
    if (!hockeyFlagOn()) return { started: false, reason: "HOCKEY_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `hockeySyncState`. A real run needs the flag. `override` lets
 * a night past the safety stop (the first production night, after the dry run's
 * numbers were read). Read the result with `hockeySyncWrites:readState`.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !hockeyFlagOn()) return { started: false, reason: "HOCKEY_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun, override: args.override === true });
  },
});

/** The pass a step's failure is recorded under. */
const passOfStep = (s: Step): HockeyNightPass => {
  switch (s.kind) {
    case "draft":
      return "nhlDraft";
    case "coaches":
      return "nhlCoaches";
    default:
      return "nhlRosters";
  }
};

/** One link of the chain. Not for callers: `nightly` and `runNow` start it. */
export const step = internalAction({
  args: { run: runValidator, step: stepValidator, carry: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as Run;
    const current = args.step as Step;
    const carry = args.carry as HockeyCarry;

    const stillMine = await ctx.runMutation(internal.hockeySyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "hockey_sync_lease_lost", runId: run.runId }));
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeTally<HockeyNightPass>(carry, run.override);
    try {
      if (!carry.halted)
        switch (current.kind) {
          case "labels":
            await labelsStep(carry, tally);
            break;
          case "facts":
            await factsStep(ctx, carry, tally);
            break;
          case "rosters":
            await rostersStep(ctx, run, carry, tally);
            break;
          case "draft":
            await draftStep(ctx, run, carry, tally);
            break;
          case "coaches":
            await coachesStep(ctx, run, carry, tally);
            break;
          case "sweep":
            if (carry.phase === "apply") await sweepStep(ctx, carry, tally);
            break;
        }
    } catch (e) {
      fail(carry, passOfStep(current), messageOf(e));
      // A step that threw leaves nothing pending: the rest of the pages wait for tomorrow.
      if (current.kind === "facts") carry.pending = [];
    }
    // The page reads go on, one bounded step at a time, until none is pending.
    const again = current.kind === "facts" && carry.phase === "plan" && (carry.pending?.length ?? 0) > 0;
    const at = ORDER.findIndex((s) => s.kind === current.kind);
    await scheduleNext(ctx, run, passOfStep(current), again ? current : ORDER[at + 1], carry);
    return null;
  },
});
