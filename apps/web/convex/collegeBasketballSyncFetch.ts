"use node";
/**
 * NEO-835 (U6) - the college basketball night's one fetch step. A Node action,
 * so the 5 MB roster files and the player_core files are parsed in Node's memory
 * and never in a 64 MB default-runtime action. It reads everything the night
 * needs ONCE: both genders' newest roster file and D1 list, and, inside a
 * gender's regular season, each school's head coach. It decides who each athlete
 * id NB does not hold is, keeps only the rows of NB-linked schools, and stores
 * the result as one JSON blob recorded on the lease row. Every later step reads
 * the blob (`parseStagedNight`); the run's end deletes it.
 *
 * The two genders are read apart: one failing leaves the other's rows staged,
 * and its own failure is in the blob. Nothing is written to NB here.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  getCollegeD1Teams,
  getCollegeHeadCoach,
  getCollegeRegularSeasonWindow,
  isInsideRegularSeason,
} from "./adapters/espnCoaches";
import {
  getCollegePlayerCore,
  getCollegeRoster,
  getLatestCollegeRosterLabel,
  type CollegePlayerCoreRow,
  type CollegeRosterRow,
} from "./adapters/sportsdataverse";
import {
  decideNewIds,
  COLLEGE_LEAGUE_PASSES,
  needsOlderBios,
  stagedNightText,
  type NamesakeFacts,
  type NamesakeFactsRead,
  type StagedLeague,
  type StagedPassReport,
} from "./lib/basketballSync/college";
import { otherCollegeLeague, type CollegeBasketballLeague } from "./lib/basketballSync/collegeRosterSource";
import { routeTeamRows } from "./lib/collegeSync/rows";
import { COLLEGE_IDS_PER_QUERY, COLLEGE_NAMES_PER_QUERY } from "./collegeBasketballSyncWrites";
import { chunk, mapLimit, MAX_IN_FLIGHT, messageOf } from "./mlbSync";
import { bump, rosterNameIsUsable } from "./mlbSyncWrites";

/** How many labels back an id that could still be the same person may reach: two ids together span 7 seasons at most. */
const OLDER_LABELS = 7;

/**
 * The seams a test replaces. Production reads the clock.
 *  - `now`: the time the night is, for the label search and the regular season;
 *  - `coachBudgetMs`: no coach read starts this long after the action did. 728
 *    reads take a few minutes, but with ESPN hanging they would outlive the
 *    action, and a killed action records nothing. The schools left are a failure.
 */
export const collegeBasketballFetchIo: { now: () => number; coachBudgetMs: number } = {
  now: () => Date.now(),
  coachBudgetMs: 6 * 60 * 1000,
};

const emptyReport = (): StagedPassReport => ({ counts: { fetched: 0, failedFetches: 0 }, failures: [], notes: [] });

/** Count a read, and its failure; the answer's data, or nothing. */
function settle<T>(report: StagedPassReport, res: { ok: true; data: T } | { ok: false; error: string }): T | undefined {
  bump(report.counts, "fetched");
  if (res.ok) return res.data;
  bump(report.counts, "failedFetches");
  report.failures.push(res.error);
  return undefined;
}

/** One league's head coaches: only inside its regular season, one call per linked D1 school, a few at a time. */
async function readCoaches(
  league: CollegeBasketballLeague,
  out: StagedLeague & { label: number },
  schools: ReadonlyArray<{ code: string; teamId: Id<"teams"> }> | undefined,
  startedAt: number,
): Promise<void> {
  const report = out.coachReport;
  const label = `${COLLEGE_LEAGUE_PASSES[league].label} ${out.label}`;
  const window = settle(report, await getCollegeRegularSeasonWindow(league, out.label));
  if (!window) return;
  if (!isInsideRegularSeason(window, collegeBasketballFetchIo.now())) {
    report.notes.push(
      `Off season: the ${label} regular season runs ${window.startDate} to ${window.endDate}, so no coach was read.`,
    );
    return;
  }
  if (!schools) {
    settle(report, { ok: false, error: `The ${label} D1 list failed, so no coach was read.` });
    return;
  }
  let late = 0;
  await mapLimit(schools, MAX_IN_FLIGHT, async ({ code, teamId }) => {
    if (Date.now() - startedAt > collegeBasketballFetchIo.coachBudgetMs) {
      late += 1;
      return;
    }
    const head = settle(report, await getCollegeHeadCoach(league, code));
    if (!head) return;
    if (head.coach) out.coaches.push({ code, teamId, coachId: head.coach.id, name: head.coach.fullName });
    else bump(report.counts, head.skip);
  });
  if (late > 0) report.failures.push(`${late} school(s) were not asked for a coach: the reads ran out of time.`);
  out.coaches.sort((a, b) => a.code.localeCompare(b.code));
}

/** The older player_core files, newest first. `undefined` when any failed: half the evidence is no evidence. */
async function readOlderBios(
  league: CollegeBasketballLeague,
  label: number,
  ids: ReadonlySet<string>,
  report: StagedPassReport,
): Promise<CollegePlayerCoreRow[] | undefined> {
  const labels = Array.from({ length: OLDER_LABELS }, (_, i) => label - 1 - i);
  const files = await mapLimit(labels, MAX_IN_FLIGHT, async (at) => {
    const file = settle(report, await getCollegePlayerCore(league, at));
    return file?.rows.filter((r) => ids.has(r.athleteId));
  });
  return files.some((f) => f === undefined) ? undefined : files.flatMap((f) => f ?? []);
}

/** One league's newest label and roster file, read once and needed by both: the other league's says who is in both files. */
async function readRosterFile(league: CollegeBasketballLeague) {
  const label = await getLatestCollegeRosterLabel(league, { now: collegeBasketballFetchIo.now });
  return label.ok ? { label, roster: await getCollegeRoster(league, label.data) } : { label };
}
type RosterFile = Awaited<ReturnType<typeof readRosterFile>>;

/** One row per athlete id, the first; a name the loader would refuse is dropped and counted. */
function usableRows(rows: ReadonlyArray<CollegeRosterRow>): { file: Map<string, CollegeRosterRow>; refused: number } {
  const file = new Map<string, CollegeRosterRow>();
  const refused = new Set<string>();
  for (const r of rows) {
    if (file.has(r.athleteId)) continue;
    if (rosterNameIsUsable(r.fullName)) file.set(r.athleteId, r);
    else refused.add(r.athleteId);
  }
  return { file, refused: refused.size };
}

/** One league's rosters: the linked schools' rows, each new id with its decision. */
async function readRosters(
  ctx: ActionCtx,
  league: CollegeBasketballLeague,
  out: StagedLeague & { label: number },
  rows: ReadonlyArray<CollegeRosterRow>,
  linked: ReadonlyMap<string, Id<"teams">>,
  d1: ReadonlySet<string>,
  otherFile: ReadonlyMap<string, CollegeRosterRow>,
): Promise<void> {
  const { label, rosterReport: report } = out;
  const { file, refused } = usableRows(rows);
  bump(report.counts, "held", refused);
  const routed = routeTeamRows([...file.values()], (r) => r.teamId, (r) => d1.has(r.teamId), linked);
  bump(report.counts, "skippedNotD1", routed.skipped.reduce((n, s) => n + s.rows, 0));

  const ids = routed.teams.flatMap((t) => t.rows.map((r) => r.athleteId));
  const fresh: string[] = [];
  for (const part of chunk(ids, COLLEGE_IDS_PER_QUERY)) {
    fresh.push(...(await ctx.runQuery(internal.collegeBasketballSyncWrites.newAthleteIds, { league, athleteIds: part })));
  }
  const nameOf = (id: string) => (file.get(id) as CollegeRosterRow).fullName;
  const sameIdPlayers = new Map<string, NamesakeFacts[]>();
  for (const part of chunk(fresh, COLLEGE_IDS_PER_QUERY)) {
    const people = part.map((athleteId) => ({ athleteId, name: nameOf(athleteId) }));
    const found = await ctx.runQuery(internal.collegeBasketballSyncWrites.sameIdPlayers, { league, people });
    for (const f of found) sameIdPlayers.set(f.athleteId, f.players);
  }
  const namesakes = new Map<string, NamesakeFactsRead>();
  for (const part of chunk([...new Set(fresh.map(nameOf))], COLLEGE_NAMES_PER_QUERY)) {
    const found = await ctx.runQuery(internal.collegeBasketballSyncWrites.namesakeFacts, { league, names: part });
    for (const f of found) namesakes.set(f.name, f);
  }

  // City is not stored in NB, so a namesake with a college id is compared on the older files.
  const needy = fresh.filter((id) => needsOlderBios(namesakes.get(nameOf(id)) as NamesakeFactsRead));
  let olderBios: CollegePlayerCoreRow[] | undefined = [];
  if (needy.length > 0) {
    const wanted = new Set([
      ...needy,
      ...needy.flatMap((id) => namesakes.get(nameOf(id))?.namesakes.flatMap((n) => n.collegeIds) ?? []),
    ]);
    olderBios = await readOlderBios(league, label, wanted, report);
  }
  // Without those files nothing is decided of the people who needed them: they are read again the next night.
  const left = new Set(olderBios ? [] : needy);
  bump(report.counts, "held", left.size);
  const decided = decideNewIds({
    league,
    label,
    file,
    newIds: fresh.filter((id) => !left.has(id)),
    namesakes,
    olderBios: olderBios ?? [],
    // Only a school NB has linked counts, as in this league's own rows.
    otherFile: new Map([...otherFile].filter(([, r]) => linked.has(r.teamId))),
    sameIdPlayers,
  });
  bump(report.counts, "straySeasons", decided.stray.length);
  bump(report.counts, "leftOutOtherFile", decided.leftOut.length);
  for (const { athleteId, by } of decided.leftOut) {
    const other = COLLEGE_LEAGUE_PASSES[otherCollegeLeague(league)].label;
    report.notes.push(`Left out, ${by}: ${nameOf(athleteId)}, ${athleteId}; the same id and name is in the ${other} file or slot.`);
  }

  const isNew = new Set(fresh);
  out.teams = routed.teams
    .map(({ code, teamId, route, rows: mine }) => ({
      code,
      teamId,
      creates: route === "full",
      rows: mine.flatMap((r) => {
        const decision = decided.rows.get(r.athleteId);
        // A new id with no decision is left out: a stray season, files that failed, another row's second id, or
        // a row that can't be the person NB or the other file has under its id.
        if (isNew.has(r.athleteId) && !decision) return [];
        return [{ athleteId: r.athleteId, name: r.fullName, ...decision }];
      }),
    }))
    .filter((t) => t.rows.length > 0)
    .sort((a, b) => a.code.localeCompare(b.code));
}

async function readLeague(
  ctx: ActionCtx,
  league: CollegeBasketballLeague,
  files: Record<CollegeBasketballLeague, Promise<RosterFile>>,
  startedAt: number,
): Promise<StagedLeague> {
  const read: StagedLeague = {
    teams: [],
    coaches: [],
    waiting: [],
    rosterReport: emptyReport(),
    coachReport: emptyReport(),
  };
  const mine = await files[league];
  const label = settle(read.rosterReport, mine.label);
  if (label === undefined) {
    const error = `The ${COLLEGE_LEAGUE_PASSES[league].label} season read failed, so no coach was read.`;
    settle(read.coachReport, { ok: false, error });
    return read;
  }
  const out = Object.assign(read, { label });
  const [d1Read, linkedRows] = await Promise.all([
    getCollegeD1Teams(league),
    ctx.runQuery(internal.collegeBasketballSyncWrites.linkedSchools, { season: label }),
  ]);
  const linked = new Map(linkedRows.map((s) => [s.code, s.teamId]));
  const roster = mine.roster && settle(out.rosterReport, mine.roster);
  // D8: no list, so nothing says who is D1 and nobody is created.
  const d1 = settle(out.rosterReport, d1Read);
  if (d1) {
    out.waiting = d1.teams.filter((t) => !linked.has(t.teamId)).map((t) => t.displayName);
    if (d1.skipped > 0) out.rosterReport.notes.push(`${d1.skipped} entries of the D1 list could not be read.`);
  }
  const d1Ids = new Set(d1?.teams.map((t) => t.teamId));
  if (roster) {
    bump(out.rosterReport.counts, "held", roster.skipped);
    try {
      const theirs = (await files[otherCollegeLeague(league)]).roster;
      const otherFile = usableRows(theirs?.ok ? theirs.data.rows : []).file;
      await readRosters(ctx, league, out, roster.rows, linked, d1Ids, otherFile);
    } catch (e) {
      out.rosterReport.failures.push(messageOf(e));
    }
  }
  const schools = d1 && linkedRows.filter((s) => d1Ids.has(s.code));
  await readCoaches(league, out, schools, startedAt);
  return out;
}

/** Read, decide and stage one night. `runId` names the blob on the lease row. */
export const fetchNight = internalAction({
  args: { runId: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true), storageId: v.id("_storage") }),
    v.object({ ok: v.literal(false), error: v.string() }),
  ),
  handler: async (ctx, args): Promise<{ ok: true; storageId: Id<"_storage"> } | { ok: false; error: string }> => {
    const startedAt = Date.now();
    const files = { mcbb: readRosterFile("mcbb"), wcbb: readRosterFile("wcbb") };
    const [mcbb, wcbb] = await Promise.all([
      readLeague(ctx, "mcbb", files, startedAt),
      readLeague(ctx, "wcbb", files, startedAt),
    ]);
    const text = stagedNightText({ mcbb, wcbb });
    let storageId: Id<"_storage">;
    try {
      storageId = await ctx.storage.store(new Blob([text], { type: "application/json" }));
    } catch {
      return { ok: false, error: "The college basketball blob could not be stored" };
    }
    try {
      const staged = await ctx.runMutation(internal.collegeBasketballStagedBlob.recordStagedBlob, {
        runId: args.runId,
        storageId,
      });
      // This run no longer holds the lease: the mutation already deleted its file.
      if (!staged.recorded) {
        return { ok: false, error: "The college basketball blob was not recorded: this run lost the lease" };
      }
    } catch {
      await ctx.storage.delete(storageId).catch(() => undefined);
      return { ok: false, error: "The college basketball blob could not be recorded on the state row" };
    }
    const sizes = [mcbb, wcbb].map((l) => `${l.label ?? "failed"}: ${l.teams.length} teams, ${l.coaches.length} coaches`);
    console.log(`college basketball fetchNight ok (${sizes.join("; ")}) ${text.length} chars in ${Date.now() - startedAt} ms`);
    return { ok: true, storageId };
  },
});
