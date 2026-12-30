/**
 * NEO-956 - the nightly soccer sync (ESPN's club rosters, men's and women's):
 * the cron entry, the lease, the plan, the safety stop and the apply. The port
 * of `hockeySync.ts`; the database half is `soccerSyncWrites.ts`, the pure rules
 * are `lib/soccerSync/`, the calls are `adapters/espnSoccer.ts`.
 *
 * ESPN is an input and a link, never NB's truth: a night adds the season to
 * each listed player's stint on his club, creates the players NB lacks,
 * attaches ESPN's athlete ids as links, and turns every disagreement into a
 * source-labelled suggestion. It never deletes or renames an NB row, never
 * creates a team, and closes nothing: a player who moves keeps the season at
 * both clubs. National teams and managers are not read.
 *
 * A person NB holds nobody for by the id, and finds by name alone, is asked
 * about rather than linked when the clubs differ (`lib/soccerSync/nameMatch.ts`).
 *
 * ## Shape of a night
 *
 *   one step per league (`ESPN_SOCCER_LEAGUES` order: men's domestic, men's
 *   continental, women's) -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler. The night runs
 * the chain TWICE: the PLAN phase counts and writes nothing, `checkSafetyStop`
 * reads the whole night's counts, then the APPLY phase visits only the clubs
 * the plan found work in, and writes.
 *
 * ## The season
 *
 * ESPN's leagues do not turn over together, so there is no run season. Each
 * roster answers with its own label, which is the start year and so NB's stint
 * year as it is. A club is written only while today is inside that season's
 * dates. A roster that says its squad is from another season than its label is
 * skipped.
 *
 * ## Two clubs at once
 *
 * A person ESPN lists on two clubs' rosters in one pass gets nothing written
 * that night, from either club: no player, link, stint, birth date or question.
 * The run detail names him and his clubs (`lib/soccerSync/twoClubs.ts`). Every
 * roster read with a current squad counts, in or out of its season dates and
 * whether or not NB can write that club; a failed, empty or other-season one
 * does not. He stays held until every club recorded for him has been read again
 * in one night, so a real run keeps the record (`soccerSyncState.heldPeople`)
 * when its plan ends; a dry run reads it and writes nothing.
 *
 * The plan finds these people by reading the rosters it then counts, so its
 * counts (and a dry run's) always include them, once per club for stints. The
 * safety stop is judged on those numbers. A real run's `counts.held` counts each
 * held person once; the plan's and a dry run's can be higher when NB also has a
 * question about that person.
 *
 * ## Failure rules
 *
 *  - A league whose club list or season dates cannot be read writes nothing;
 *    the other leagues run.
 *  - A domestic league whose club list cannot be read also skips its gender's
 *    continental league, which would otherwise read that league's clubs as its
 *    own.
 *  - One club's failed roster skips that club only. An empty roster is a note,
 *    counted in one line a league (as miscased names and clubs skipped for
 *    another season's squad are).
 *  - A club no NB team holds (or two era rows the season cannot pick between)
 *    waits, and its ESPN name and id are listed in `lastRun.detail`.
 *  - A 403 or 429 from ESPN stops the rest of the night's requests.
 *  - The last step throws when any pass failed, so Sentry hears of it; a dry
 *    run never throws.
 *
 * ## The flag
 *
 * `SOCCER_SYNC_ENABLED`. Off: the cron entry returns before any fetch, read or
 * write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  createEspnSoccerClient,
  ESPN_SOCCER_LEAGUES,
  ESPN_SOCCER_MAX_IN_FLIGHT,
  type EspnSoccerClient,
  type EspnSoccerClub,
  type EspnSoccerLeague,
  type EspnSoccerPlayer,
  type EspnSoccerRefusal,
  type EspnSoccerSeasonDates,
} from "./adapters/espnSoccer";
import { isInsideRegularSeason } from "./adapters/espnCoaches";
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
import { addCounts, emptyCounts, lastRunCounts, safetyCountsOf, type SyncCounts } from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, MLB_SYNC_ERROR_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { tiedIdsOf } from "./lib/newestId";
import { scopeKey } from "./lib/basketballSync/leagues";
import { SOCCER_PASS_FACTS, soccerPassOf } from "./lib/soccerSync/passes";
import {
  SOCCER_NIGHT_PASSES,
  type SoccerHeldPerson,
  type SoccerLeagueSeason,
  type SoccerSyncPass,
} from "./lib/soccerSync/state";
import { carryHeld, noteRosters, toStoredHeld, type SeenRoster, type TwoClubPerson } from "./lib/soccerSync/twoClubs";
import { chunk, mapLimit, messageOf } from "./mlbSync";
import { rosterNameIsUsable } from "./mlbSyncWrites";
import { deploymentName } from "./observability";
import { SOCCER_DETECT_CHUNK, SOCCER_LOOKUP_CHUNK, soccerFlagOn } from "./soccerSyncWrites";

/** A runaway guard on the sweep's paging loop (= hockey's). */
const MAX_SWEEP_PAGES = 500;

/** Of the run detail's lines, the most the people on two clubs take, so failures still show. */
const HELD_LINES_MAX = 10;

/** The seam a test replaces: the time a season's dates are read against. */
export const soccerSyncIo: { now: () => number } = {
  now: () => Date.now(),
};

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
type Step = { kind: "league" | "sweep" | "end"; at?: number };

const ORDER: Step[] = [
  ...ESPN_SOCCER_LEAGUES.map((_league, at): Step => ({ kind: "league", at })),
  { kind: "sweep" },
  { kind: "end" },
];

export type SoccerRunCounts = Record<SoccerSyncPass, SyncCounts>;

type WaitingClub = { league: string; teamId: string; name: string };

/** A note a run counts per league instead of writing once per club or name; `ids` are ESPN's. */
type FoldedNote = {
  league: string;
  kind: "empty" | "miscased" | "otherSeason";
  /** `otherSeason` only: the season the skipped rosters hold. */
  season?: number;
  ids: string[];
};

export type SoccerCarry = NightCarry<SoccerSyncPass> & {
  /** Plan only: ESPN club ids a league has already listed, so each is read once. */
  seen: string[];
  /** The plan's finding: the clubs it had anything to do for, by league. The apply reads only those. */
  work: Array<{ league: string; clubs: string[] }>;
  /** Every ESPN club id a league list named tonight. */
  listed: string[];
  /** Plan only: every roster read with a current squad, and who it listed, to see a person on two clubs. */
  seenRosters?: SeenRoster[];
  /** People held for being on two clubs: the apply writes nothing for them. */
  twoClubs?: TwoClubPerson[];
  /** What each club was read under tonight, seasons that have started only. */
  leagueSeasons: SoccerLeagueSeason[];
  /** ESPN's refusal: nothing more is asked tonight. */
  refused?: EspnSoccerRefusal;
  /** Plan: the women's leagues' club lists, read once. */
  womensLists?: Array<{ league: string; clubs: EspnSoccerClub[] }>;
  /** The ESPN team ids of `womensLists`, for the women's name-match rule. */
  womensClubs?: string[];
  /** Rows the plan set aside before the writer saw them, so the apply's `held` reports them too. */
  screened?: Partial<Record<SoccerSyncPass, number>>;
  /** Plan only: the athlete id of each roster person set aside, so a held person is counted once. */
  screenedIds?: Partial<Record<SoccerSyncPass, string[]>>;
  /** Lines a pass's run detail lists beyond its failures. */
  notes?: Partial<Record<SoccerSyncPass, string[]>>;
  folded?: Partial<Record<SoccerSyncPass, FoldedNote[]>>;
  /** Clubs no single NB team holds, listed in the run detail. */
  waitingClubs?: Partial<Record<SoccerSyncPass, WaitingClub[]>>;
  /** Plan only: genders a domestic league's club list failed for. */
  domesticListFailed?: Array<EspnSoccerLeague["gender"]>;
};

export const freshSoccerCarry = (
  phase: Phase,
  planCounts?: SoccerRunCounts,
  nightShared?: Id<"players">[],
): SoccerCarry => ({
  ...freshNightCarry(SOCCER_NIGHT_PASSES, phase, planCounts, nightShared),
  seen: [],
  work: [],
  listed: [],
  leagueSeasons: [],
});

/**
 * The apply's carry: the plan's findings, its failures and its read-side counts,
 * so a real run reports the whole night (the apply reads only the clubs with
 * work).
 */
function applyCarryOf(plan: SoccerCarry, nightShared: Id<"players">[]): SoccerCarry {
  const carry = freshSoccerCarry("apply", plan.counts, nightShared);
  for (const pass of SOCCER_NIGHT_PASSES) {
    const c = plan.counts[pass];
    carry.counts[pass] = addCounts(emptyCounts(), {
      fetched: c.fetched,
      failedFetches: c.failedFetches,
      teamsWaiting: c.teamsWaiting,
      held: plan.screened?.[pass] ?? 0,
    });
  }
  carry.failures = plan.failures;
  carry.work = plan.work;
  carry.listed = plan.listed;
  carry.leagueSeasons = plan.leagueSeasons;
  if (plan.waitingClubs) carry.waitingClubs = plan.waitingClubs;
  if (plan.notes) carry.notes = plan.notes;
  if (plan.folded) carry.folded = plan.folded;
  if (plan.refused !== undefined) carry.refused = plan.refused;
  if (plan.womensClubs) carry.womensClubs = plan.womensClubs;
  if (plan.twoClubs) carry.twoClubs = plan.twoClubs;
  return carry;
}

type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});

const stepValidator = v.object({ kind: v.string(), at: v.optional(v.number()) });

const note = (carry: SoccerCarry, pass: SoccerSyncPass, line: string): void => {
  const lines = ((carry.notes ??= {})[pass] ??= []);
  if (!lines.includes(line)) lines.push(line);
};

/** Count one club or name into its league's folded note, once. */
const fold = (
  carry: SoccerCarry,
  pass: SoccerSyncPass,
  league: string,
  kind: FoldedNote["kind"],
  id: string,
  season?: number,
): void => {
  const all = ((carry.folded ??= {})[pass] ??= []);
  let at = all.find((f) => f.league === league && f.kind === kind && f.season === season);
  if (!at) all.push((at = { league, kind, ...(season !== undefined ? { season } : {}), ids: [] }));
  if (!at.ids.includes(id)) at.ids.push(id);
};

function foldedLine({ league, kind, season, ids }: FoldedNote): string {
  if (kind === "empty") return `${league}: ESPN lists nobody for ${ids.length} club(s); nothing was written for them.`;
  if (kind === "otherSeason") {
    return `${league}: ESPN's roster holds the ${season} squad for ${ids.length} club(s); they were skipped.`;
  }
  return `${league}: ESPN writes ${ids.length} name(s) with wrong capitals; nothing is created or renamed from them.`;
}

/** `entries` after `head`, on as many lines as keep each within the stored length. */
function packLines(head: string, entries: ReadonlyArray<string>, separator: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const entry of entries) {
    if (line && line.length + entry.length + separator.length <= MLB_SYNC_ERROR_MAX) {
      line += `${separator}${entry}`;
      continue;
    }
    if (line) lines.push(line);
    line = `${head}${entry}`;
  }
  if (line) lines.push(line);
  return lines;
}

/** A league's waiting clubs. */
function waitingLines(clubs: ReadonlyArray<WaitingClub>): string[] {
  return [...new Set(clubs.map((c) => c.league))].flatMap((league) =>
    packLines(
      `Waiting: ${league}: no single NB team holds these ESPN team(s) for the season; their rows were not written: `,
      clubs.filter((c) => c.league === league).map((c) => `${c.name} (${c.teamId})`),
      ", ",
    ),
  );
}

/** The people on two clubs at once, with the clubs, so each can be looked up. */
function twoClubLines(people: ReadonlyArray<TwoClubPerson>): string[] {
  const lines = packLines(
    `Held: ESPN lists ${people.length} person(s) on two or more clubs at once; nothing was written for them: `,
    people.map((p) => {
      const clubs = p.clubs.map((c) => `${c.name} (${c.teamId})`).join(", ");
      return `${p.name} (${p.athleteId}) at ${clubs}${p.kept ? " [held from an earlier night]" : ""}`;
    }),
    "; ",
  );
  if (lines.length <= HELD_LINES_MAX) return lines;
  const kept = HELD_LINES_MAX - 1;
  return [...lines.slice(0, kept), `Held: and ${lines.length - kept} more line(s) of people not named here.`];
}

const fail = (carry: SoccerCarry, pass: SoccerSyncPass, message: string): void => {
  if (carry.failures.some((f) => f.pass === pass && f.message === message)) return;
  carry.failures.push({ pass, message });
};

/** A request's count. */
const counted = (tally: Tally<SoccerSyncPass>, pass: SoccerSyncPass, ok: boolean): void =>
  tally(pass, ok ? { fetched: 1 } : { fetched: 1, failedFetches: 1 });

/** Rows set aside before the writer: counted by the plan, replayed into the apply. */
function screen(carry: SoccerCarry, tally: Tally<SoccerSyncPass>, pass: SoccerSyncPass, rows: number): void {
  if (carry.phase !== "plan" || rows === 0) return;
  tally(pass, { held: rows });
  const screened = (carry.screened ??= {});
  screened[pass] = (screened[pass] ?? 0) + rows;
}

/** `screen` for roster people, whose ids are kept so a held person is counted once. */
function screenPeople(carry: SoccerCarry, tally: Tally<SoccerSyncPass>, pass: SoccerSyncPass, ids: string[]): void {
  if (carry.phase !== "plan" || ids.length === 0) return;
  ((carry.screenedIds ??= {})[pass] ??= []).push(...ids);
  screen(carry, tally, pass, ids.length);
}

/**
 * The end of the plan: tonight's people on two clubs, with those an earlier
 * night held whose clubs were not all read tonight. A row already screened is
 * not added to `held` again, so the real run's `counts.held` counts each person
 * once; the plan's and a dry run's can be higher when NB also has a question
 * about him.
 */
async function settleHeld(ctx: ActionCtx, carry: SoccerCarry): Promise<void> {
  const state: Array<{ pass: SoccerSyncPass; heldPeople?: SoccerHeldPerson[] }> = await ctx.runQuery(
    internal.soccerSyncWrites.readState,
    {},
  );
  const all: TwoClubPerson[] = [];
  for (const pass of SOCCER_NIGHT_PASSES) {
    const stored = state.find((row) => row.pass === pass)?.heldPeople ?? [];
    const held = carryHeld(pass, stored, carry.twoClubs ?? [], carry.seenRosters ?? []);
    all.push(...held);
    const ids = new Set(held.map((p) => p.athleteId));
    const counted = (carry.screenedIds?.[pass] ?? []).filter((id) => ids.has(id)).length;
    const more = held.length - counted;
    carry.counts = { ...carry.counts, [pass]: addCounts(carry.counts[pass], { held: more }) };
    (carry.screened ??= {})[pass] = (carry.screened[pass] ?? 0) + more;
  }
  carry.twoClubs = all;
}

/** A club is recorded under one league and season. */
function recordSeason(carry: SoccerCarry, league: string, season: number, club: string): void {
  for (const entry of carry.leagueSeasons) entry.clubs = entry.clubs.filter((c) => c !== club);
  const at = carry.leagueSeasons.find((e) => e.league === league && e.season === season);
  if (at) at.clubs.push(club);
  else carry.leagueSeasons.push({ league, season, clubs: [club] });
  carry.leagueSeasons = carry.leagueSeasons.filter((e) => e.clubs.length > 0);
}

// ---------------------------------------------------------------------------
// Reading the leagues
// ---------------------------------------------------------------------------

/**
 * The women's leagues' club lists, read once a night: a woman's match by name is
 * trusted only when the player already played at one of these clubs, or at the
 * row's own (`lib/soccerSync/nameMatch.ts`). A list that cannot be read here is
 * read again by its own league's step, which records it.
 */
async function womensClubsStep(client: EspnSoccerClient, carry: SoccerCarry, tally: Tally<SoccerSyncPass>): Promise<void> {
  const lists: NonNullable<SoccerCarry["womensLists"]> = [];
  for (const league of ESPN_SOCCER_LEAGUES) {
    if (league.gender !== "women") continue;
    const res = await client.listClubs(league.slug);
    if (!res.ok) continue;
    counted(tally, "womensClubs", true);
    screen(carry, tally, "womensClubs", res.data.skipped);
    lists.push({ league: league.slug, clubs: res.data.clubs });
  }
  carry.womensLists = lists;
  carry.womensClubs = [...new Set(lists.flatMap((l) => l.clubs.map((c) => c.teamId)))].sort();
}

type Detected = { code: string; state: string; eraId?: Id<"teams"> };

/** Which NB era row each ESPN team id means in `season`, asked a chunk at a time. */
async function detectClubIds(ctx: ActionCtx, codes: ReadonlyArray<string>, season: number): Promise<Detected[]> {
  const out: Detected[] = [];
  for (const part of chunk([...codes].sort(), SOCCER_DETECT_CHUNK)) {
    out.push(...(await ctx.runQuery(internal.soccerSyncWrites.detectTeams, { codes: part, season })));
  }
  return out;
}

/** List clubs no NB team holds as waiting. The plan counts them; the apply carries the plan's. */
function waitFor(
  carry: SoccerCarry,
  tally: Tally<SoccerSyncPass>,
  pass: SoccerSyncPass,
  league: string,
  clubs: ReadonlyArray<EspnSoccerClub>,
): void {
  if (clubs.length === 0 || carry.phase !== "plan") return;
  tally(pass, { teamsWaiting: clubs.length });
  const all = ((carry.waitingClubs ??= {})[pass] ??= []);
  for (const { teamId, name } of clubs) {
    if (!all.some((c) => c.teamId === teamId)) all.push({ league, teamId, name });
  }
}

/** Which of one club's people there is anything to do for, asked a chunk at a time. */
async function peopleToSend(
  ctx: ActionCtx,
  pass: SoccerSyncPass,
  season: number,
  teamId: Id<"teams">,
  players: ReadonlyArray<EspnSoccerPlayer>,
  tiedIds: ReadonlyArray<string>,
): Promise<{ needed: Set<string>; heldBack: Set<string> }> {
  const needed = new Set<string>();
  const heldBack = new Set<string>();
  for (const part of chunk(players, SOCCER_LOOKUP_CHUNK)) {
    const res: { needed: string[]; heldBack: string[] } = await ctx.runQuery(
      internal.soccerSyncWrites.peopleNeedingWork,
      { pass, season, teamId, rows: part.map(rowOf), tiedIds: [...tiedIds] },
    );
    for (const id of res.needed) needed.add(id);
    for (const id of res.heldBack) heldBack.add(id);
  }
  return { needed, heldBack };
}

const rowOf = (p: EspnSoccerPlayer) => ({
  athleteId: p.athleteId,
  fullName: p.fullName,
  ...(p.birthDate ? { birthDate: p.birthDate } : {}),
  ...(p.miscased ? { miscased: true as const } : {}),
});

const byTeamId = (a: EspnSoccerClub, b: EspnSoccerClub): number =>
  a.teamId.localeCompare(b.teamId, "en", { numeric: true });

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/**
 * One league. Everything it needs from ESPN (the club list, the rosters, the
 * season dates) is read before the first write.
 */
async function leagueStep(
  ctx: ActionCtx,
  run: Run,
  carry: SoccerCarry,
  tally: Tally<SoccerSyncPass>,
  client: EspnSoccerClient,
  league: EspnSoccerLeague,
): Promise<void> {
  const pass = soccerPassOf(league.gender);
  const plan = carry.phase === "plan";
  const workHere = new Set(plan ? [] : (carry.work.find((w) => w.league === league.slug)?.clubs ?? []));
  if (!plan && workHere.size === 0) return;
  const failLeague = (message: string) => fail(carry, pass, `${league.slug}: ${message}`);
  if (carry.refused !== undefined) {
    failLeague(`not read, ESPN refused an earlier request (HTTP ${carry.refused}).`);
    return;
  }
  // A domestic list nobody read left its clubs out of `seen`; the continental list would read them as its own.
  if (plan && league.kind === "continental" && carry.domesticListFailed?.includes(league.gender)) {
    note(
      carry,
      pass,
      `${league.slug}: not read tonight, because a ${league.gender}'s domestic league's club list could not be read.`,
    );
    return;
  }
  if (plan && league.gender === "women" && carry.womensLists === undefined) {
    await womensClubsStep(client, carry, tally);
  }

  let listed = plan ? carry.womensLists?.find((l) => l.league === league.slug)?.clubs : undefined;
  if (!listed) {
    const res = await client.listClubs(league.slug);
    counted(tally, pass, res.ok);
    if (!res.ok) {
      failLeague(res.error);
      if (league.kind === "domestic") (carry.domesticListFailed ??= []).push(league.gender);
      return;
    }
    screen(carry, tally, pass, res.data.skipped);
    listed = res.data.clubs;
  }

  let clubs: EspnSoccerClub[];
  if (plan) {
    for (const c of listed) if (!carry.listed.includes(c.teamId)) carry.listed.push(c.teamId);
    // A continental competition covers only the clubs no domestic list has.
    const seen = new Set(carry.seen);
    clubs = league.kind === "continental" ? listed.filter((c) => !seen.has(c.teamId)) : listed;
    carry.seen.push(...clubs.map((c) => c.teamId).filter((id) => !seen.has(id)));
  } else {
    clubs = listed.filter((c) => workHere.has(c.teamId));
  }
  clubs = [...clubs].sort(byTeamId);
  if (clubs.length === 0) return;

  // A club no NB team holds is not worth its roster. The year only picks an era, so any year says "held".
  const now = soccerSyncIo.now();
  const held = await detectClubIds(ctx, clubs.map((c) => c.teamId), new Date(now).getUTCFullYear());
  const unknown = new Set(held.filter((d) => d.state === "unknown").map((d) => d.code));
  waitFor(carry, tally, pass, league.slug, clubs.filter((c) => unknown.has(c.teamId)));
  const linked = clubs.filter((c) => !unknown.has(c.teamId));

  const answers = await mapLimit(linked, ESPN_SOCCER_MAX_IN_FLIGHT, async (club) => ({
    club,
    res: await client.getRoster(league.slug, club.teamId),
  }));
  const rosters: Array<{ club: EspnSoccerClub; season: number; players: EspnSoccerPlayer[] }> = [];
  for (const { club, res } of answers) {
    counted(tally, pass, res.ok);
    if (!res.ok) {
      // This club waits for the next run; nobody else is touched.
      fail(carry, pass, `${league.slug} ${club.name}: ${res.error}`);
      continue;
    }
    if (res.data.empty) {
      fold(carry, pass, league.slug, "empty", club.teamId);
      continue;
    }
    const from = res.data.dataFromSeason;
    if (from !== undefined && from !== res.data.seasonYear) {
      fold(carry, pass, league.slug, "otherSeason", club.teamId, from);
      continue;
    }
    screen(carry, tally, pass, res.data.skipped);
    rosters.push({ club, season: res.data.seasonYear, players: res.data.players });
  }
  // Every current roster counts toward two clubs, whatever the season's dates or NB's rows say next:
  // the plan reads them all before the night writes.
  if (plan) noteRosters((carry.seenRosters ??= []), (carry.twoClubs ??= []), pass, rosters);

  const dates = new Map<number, EspnSoccerSeasonDates>();
  for (const season of [...new Set(rosters.map((r) => r.season))].sort((a, b) => a - b)) {
    const res = await client.getSeasonDates(league.slug, season);
    counted(tally, pass, res.ok);
    if (!res.ok) {
      // Without the dates nothing says these seasons are on: the whole league waits.
      failLeague(res.error);
      return;
    }
    dates.set(season, res.data);
  }

  const eraOf = new Map<string, Id<"teams">>();
  for (const season of dates.keys()) {
    const codes = rosters.filter((r) => r.season === season).map((r) => r.club.teamId);
    const detected = await detectClubIds(ctx, codes, season);
    for (const d of detected) if (d.state === "present" && d.eraId) eraOf.set(d.code, d.eraId);
    const absent = new Set(detected.filter((d) => d.state !== "present").map((d) => d.code));
    waitFor(carry, tally, pass, league.slug, rosters.map((r) => r.club).filter((c) => absent.has(c.teamId)));
  }

  // Empty in the plan: it processes every row, so who else aims at one NB player is found as before.
  const onTwoClubs = new Set(
    plan ? [] : (carry.twoClubs ?? []).filter((p) => p.pass === pass).map((p) => p.athleteId),
  );

  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  const workClubs: string[] = [];
  for (const { club, season, players } of rosters) {
    if (carry.halted) break;
    const window = dates.get(season) as EspnSoccerSeasonDates;
    if (window.startsAt <= now) recordSeason(carry, league.slug, season, club.teamId);
    if (!isInsideRegularSeason(window, now)) {
      note(carry, pass, `${league.slug}: today is outside the ${season} season's dates; nothing was written for it.`);
      continue;
    }
    const teamId = eraOf.get(club.teamId);
    if (!teamId) continue;

    // NEO-817: every id and every shared name the roster listed, before any row is screened out.
    // A person on two clubs counts as listed here too, so his held id is never replaced (rule 7).
    const fetchedIds = [...new Set([...players.map((p) => p.athleteId), ...onTwoClubs])];
    const tiedIds = tiedIdsOf(players.map((p) => ({ id: p.athleteId, name: p.fullName })));
    const usable = players.filter((p) => rosterNameIsUsable(p.fullName));
    screenPeople(carry, tally, pass, players.filter((p) => !rosterNameIsUsable(p.fullName)).map((p) => p.athleteId));
    for (const p of usable) {
      if (p.miscased) fold(carry, pass, league.slug, "miscased", p.athleteId);
    }
    const sendable = usable.filter((p) => !onTwoClubs.has(p.athleteId));
    const { needed, heldBack } = await peopleToSend(ctx, pass, season, teamId, sendable, tiedIds);
    screenPeople(carry, tally, pass, [...heldBack]);
    const rows = sendable
      .filter((p) => needed.has(p.athleteId))
      .sort((a, b) => a.athleteId.localeCompare(b.athleteId, "en", { numeric: true }));
    if (rows.length === 0) continue;
    workClubs.push(club.teamId);

    try {
      await writeChunks(carry, tally, plan, rows, false, seenPairs, pass, (part) =>
        ctx.runMutation(internal.soccerSyncWrites.applyRoster, {
          plan,
          pass,
          season,
          teamId,
          teamCode: club.teamId,
          loadStartedAt: run.startedAt,
          rows: part.map(rowOf),
          fetchedIds,
          tiedIds,
          ...(pass === "womensClubs" ? { womensClubTeamIds: carry.womensClubs ?? [] } : {}),
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      fail(carry, pass, `${league.slug} ${club.name}: ${messageOf(e)}`);
    }
  }
  if (plan && workClubs.length > 0) carry.work.push({ league: league.slug, clubs: workClubs });
}

/**
 * The re-verify sweep, once for the ESPN soccer source key. It reads NB rows
 * only (no fetch), so it runs whatever failed. Its count and any failure sit on
 * `mensClubs`, the pass that holds the run.
 */
async function sweepStep(ctx: ActionCtx, carry: SoccerCarry, tally: Tally<SoccerSyncPass>): Promise<void> {
  const pass: SoccerSyncPass = "mensClubs";
  let cursor: string | null = null;
  let done = false;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
      internal.mlbSyncSuggestions.sweepResolved,
      { cursor, syncSource: "espnSoccer" },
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

const passOfLeague = new Map<string, SoccerSyncPass>(
  ESPN_SOCCER_LEAGUES.map((l) => [l.slug, soccerPassOf(l.gender)]),
);

/** The lines the run detail stores: all of them, or as many as fit under one that counts the rest. */
function detailLines(lines: string[]): string[] {
  if (lines.length <= MLB_SYNC_DETAIL_FAILURES_MAX) return lines;
  const kept = MLB_SYNC_DETAIL_FAILURES_MAX - 1;
  return [...lines.slice(0, kept), `and ${lines.length - kept} more line(s)`];
}

/** `hockeySync.finish` over the soccer passes. Every exit of a run comes here. */
async function finish(ctx: ActionCtx, run: Run, carry: SoccerCarry, stop?: { reason: string }): Promise<void> {
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = SOCCER_NIGHT_PASSES.filter((p) => carry.failures.some((f) => f.pass === p));
  const passes = {} as Record<
    SoccerSyncPass,
    {
      outcome: Outcome;
      counts: Record<string, number>;
      error?: string;
      detail: {
        counts: Record<string, number>;
        failures: string[];
        dryRun?: boolean;
        planCounts?: Record<string, number>;
      };
      leagueSeasons: SoccerLeagueSeason[];
    }
  >;
  for (const pass of SOCCER_NIGHT_PASSES) {
    const mine = carry.failures.filter((f) => f.pass === pass).map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0) outcome = counts[pass].fetched > counts[pass].failedFetches ? "partial" : "failed";
    const notes: string[] = [];
    if (stop) notes.push(stop.reason);
    if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    // The people on two clubs, bounded, then failures, then notes: the cut below drops from the end.
    const lines = [
      ...twoClubLines((carry.twoClubs ?? []).filter((p) => p.pass === pass)),
      ...mine,
      ...(carry.notes?.[pass] ?? []),
      ...waitingLines(carry.waitingClubs?.[pass] ?? []),
      ...(carry.folded?.[pass] ?? []).map(foldedLine),
    ];
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
      detail: {
        counts: { ...counts[pass] },
        failures: detailLines(lines).map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[pass] } } : {}),
      },
      leagueSeasons: carry.leagueSeasons.filter((e) => passOfLeague.get(e.league) === pass),
    };
  }

  await ctx.runMutation(internal.soccerSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    passes,
    listed: carry.listed,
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
  const line = JSON.stringify({ msg: "soccer_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "soccer-sync",
      event: "soccer_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop ? stop.reason : `The soccer sync failed in: ${failedPasses.join(", ")}. See soccerSyncState.lastRun.`,
    );
  }
}

/** `hockeySync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(
  ctx: ActionCtx,
  run: Run,
  pass: SoccerSyncPass,
  next: Step,
  carry: SoccerCarry,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.soccerSync.step, { run, step: next, carry });
  } catch (e) {
    fail(carry, pass, `The next step could not be scheduled: ${messageOf(e)}`);
    await finish(ctx, run, carry, {
      reason: "The soccer sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: SoccerCarry): Promise<void> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  await settleHeld(ctx, carry);
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  const womensSlot = scopeKey(SOCCER_PASS_FACTS.womensClubs.rosterSlot, "");
  const women = sharedTargetsOf((carry.targets ?? []).filter(([, key]) => key.startsWith(womensSlot))).people;
  carry.counts = {
    mensClubs: addCounts(carry.counts.mensClubs, { suggestionsRaised: shared.people - women }),
    womensClubs: addCounts(carry.counts.womensClubs, { suggestionsRaised: women }),
  };
  if (run.dryRun) {
    await finish(ctx, run, carry);
    return;
  }
  // Before the apply writes anything, and also on a stopped night: it is what ESPN listed, not what was written.
  await ctx.runMutation(internal.soccerSyncWrites.recordHeldPeople, {
    mensClubs: toStoredHeld("mensClubs", carry.twoClubs ?? []),
    womensClubs: toStoredHeld("womensClubs", carry.twoClubs ?? []),
  });
  // Judged once, on the whole night's plan.
  const verdict = checkSafetyStop(safetyCountsOf(sumRun(carry.counts)), DEFAULT_SAFETY_THRESHOLDS, run.override);
  if (!verdict.ok) {
    await finish(ctx, run, carry, { reason: verdict.reason });
    return;
  }
  await scheduleNext(ctx, run, "mensClubs", ORDER[0], applyCarryOf(carry, shared.ids));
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
  const lease = await ctx.runMutation(internal.soccerSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another soccer sync run holds the lease." };
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.soccerSync.step, {
    run,
    step: ORDER[0],
    carry: freshSoccerCarry("plan"),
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
    if (!soccerFlagOn()) return { started: false, reason: "SOCCER_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `soccerSyncState`. A real run needs the flag. `override` lets
 * a night past the safety stop (the first production night, after the dry run's
 * numbers were read). Read the result with `soccerSyncWrites:readState`.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !soccerFlagOn()) return { started: false, reason: "SOCCER_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun, override: args.override === true });
  },
});

/** The pass a step's failure is recorded under. */
const passOfStep = (s: Step): SoccerSyncPass =>
  s.kind === "league" ? soccerPassOf(ESPN_SOCCER_LEAGUES[s.at as number].gender) : "mensClubs";

/** One link of the chain. Not for callers: `nightly` and `runNow` start it. */
export const step = internalAction({
  args: { run: runValidator, step: stepValidator, carry: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as Run;
    const current = args.step as Step;
    const carry = args.carry as SoccerCarry;

    const stillMine = await ctx.runMutation(internal.soccerSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "soccer_sync_lease_lost", runId: run.runId }));
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeTally<SoccerSyncPass>(carry, run.override);
    try {
      if (!carry.halted) {
        if (current.kind === "sweep") {
          if (carry.phase === "apply") await sweepStep(ctx, carry, tally);
        } else {
          // One client per action; a refusal is carried to the next.
          const client = createEspnSoccerClient();
          try {
            await leagueStep(ctx, run, carry, tally, client, ESPN_SOCCER_LEAGUES[current.at as number]);
          } finally {
            const refused = client.refusal();
            if (refused !== undefined) carry.refused = refused;
          }
        }
      }
    } catch (e) {
      fail(carry, passOfStep(current), messageOf(e));
    }
    const at = ORDER.findIndex((s) => s.kind === current.kind && s.at === current.at);
    await scheduleNext(ctx, run, passOfStep(current), ORDER[at + 1], carry);
    return null;
  },
});
