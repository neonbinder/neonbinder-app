/**
 * NEO-848 — the checks of a player split that need no database.
 *
 * `convex/playerSplit.ts` reads the player, asks this for the reasons the plan
 * must be refused, adds the ones that need a read (teams, cards, a name
 * taken), and writes. Pure: no ctx, no clock.
 *
 * A split takes named CFBD athlete ids, with the stints and aliases that go
 * with them, off one player and gives them to up to three new players. The
 * plan names the original's end state (`keep`) and each new person; this
 * refuses when the plan was built from a player that is no longer the one in
 * the database, when an id or a year would be lost or invented, and when a
 * moved id is the player's own ESPN id.
 *
 * Years are compared per team. A player-role stint covers the years
 * `fromYear..toYear` (open when `toYear` is absent); an undated stint covers
 * no year and is compared as "undated at that team". A year may go to more
 * than one person. A manager stint is not a year of play: it stays on the
 * original exactly as it is.
 */
import { normalizePlayerAliasList, normalizePlayerName } from "../players";
import type { StintRole } from "../../lib/players/stint-role";

export type SplitStint = {
  teamId: string;
  fromYear?: number;
  toYear?: number;
  role?: StintRole;
};

export type SplitPlanInput = {
  /** What the database holds now. */
  current: {
    name: string;
    aliases: string[];
    cfbdIds: string[];
    teamYears: SplitStint[];
    /** The player's own `espnAthleteId` value, when he has one. */
    espnAthleteId?: string;
    gsisId?: string;
    birthDate?: string;
    birthYear?: number;
    /** Source slots he holds besides the CFBD, gsis and ESPN ones. */
    otherSlots: string[];
    /** True when `externalIds` holds any value. */
    hasExternalIds: boolean;
    /** Facts set on the original that a pro move cannot split: "hall of fame", "country", "league", "career years". */
    factsSet: string[];
  };
  /** What the plan was built from. An absent id or birth field means "he has none". */
  expect: {
    name: string;
    aliases: string[];
    cfbdIds: string[];
    teamYears: SplitStint[];
    gsisId?: string;
    espnAthleteId?: string;
    birthDate?: string;
    birthYear?: number;
  };
  /** The original's end state (his CFBD ids are what is left after the moves). */
  keep: { name: string; aliases: string[]; teamYears: SplitStint[] };
  people: Array<{
    name: string;
    aliases: string[];
    cfbdIds: string[];
    teamYears: SplitStint[];
    /** The NFL man: takes the original's gsis and ESPN ids and birth fields with his CFBD ids. */
    pro?: boolean;
  }>;
  limits: { maxPeople: number; maxStints: number; minYear: number; maxYear: number };
};

const stintKey = (s: SplitStint): string =>
  `${s.teamId}|${s.fromYear ?? ""}|${s.toYear ?? ""}|${s.role ?? ""}`;

/** The identity `savePlayerFields` refuses a repeat of: team, start year (or undated), role. */
const stintIdentity = (s: SplitStint): string =>
  `${s.teamId}:${s.fromYear ?? "undated"}${s.role ? `:${s.role}` : ""}`;

const sortedUnique = (xs: readonly string[]): string[] => [...new Set(xs)].sort();

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const x = sortedUnique(a);
  const y = sortedUnique(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

const sameStints = (a: readonly SplitStint[], b: readonly SplitStint[]): boolean => {
  const x = a.map(stintKey).sort();
  const y = b.map(stintKey).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

type Range = [number, number];

/** Merge ranges that overlap or touch (whole years: 2019-2020 and 2021-2022 are one run). */
function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** `a` minus `b`, both already merged. */
function subtractRanges(a: Range[], b: Range[]): Range[] {
  const out: Range[] = [];
  for (const [from, to] of a) {
    let start = from;
    let done = false;
    for (const [bFrom, bTo] of b) {
      if (bTo < start || bFrom > to) continue;
      if (bFrom > start) out.push([start, bFrom - 1]);
      if (bTo >= to) {
        done = true;
        break;
      }
      start = bTo + 1;
    }
    if (!done) out.push([start, to]);
  }
  return out;
}

const rangeText = ([from, to]: Range): string =>
  to === Infinity ? `${from} on` : from === to ? `${from}` : `${from}-${to}`;

type Coverage = Map<string, { undated: boolean; ranges: Range[] }>;

/** Per team, the years and the undated mark of the player-role stints. */
function coverageOf(stints: readonly SplitStint[]): Coverage {
  const raw = new Map<string, { undated: boolean; ranges: Range[] }>();
  for (const s of stints) {
    if (s.role !== undefined) continue;
    const entry = raw.get(s.teamId) ?? { undated: false, ranges: [] };
    if (s.fromYear === undefined) entry.undated = true;
    else entry.ranges.push([s.fromYear, s.toYear ?? Infinity]);
    raw.set(s.teamId, entry);
  }
  for (const entry of raw.values()) entry.ranges = mergeRanges(entry.ranges);
  return raw;
}

/** What `from` covers that `by` does not, as one line per team. */
function uncovered(from: Coverage, by: Coverage): string[] {
  const lines: string[] = [];
  for (const [teamId, entry] of from) {
    const other = by.get(teamId);
    const parts: string[] = [];
    if (entry.undated && !other?.undated) parts.push("undated");
    const missing = subtractRanges(entry.ranges, other?.ranges ?? []);
    if (missing.length > 0) parts.push(missing.map(rangeText).join(", "));
    if (parts.length > 0) lines.push(`team ${teamId}: ${parts.join(", ")}`);
  }
  return lines;
}

/** The shape of one stint list, in the words `savePlayerFields` uses. */
function stintListReasons(
  who: string,
  stints: readonly SplitStint[],
  limits: SplitPlanInput["limits"],
): string[] {
  const reasons: string[] = [];
  if (stints.length > limits.maxStints) {
    reasons.push(`${who} has ${stints.length} stints; the limit is ${limits.maxStints}.`);
  }
  const seen = new Set<string>();
  for (const s of stints) {
    const id = stintIdentity(s);
    if (seen.has(id)) reasons.push(`${who} lists a stint twice (team ${s.teamId}, ${s.fromYear ?? "undated"}).`);
    seen.add(id);
    if (s.fromYear === undefined) {
      if (s.toYear !== undefined) reasons.push(`${who} has a stint with an end year and no start year.`);
      continue;
    }
    const wholeIn = (y: number) => Number.isInteger(y) && y >= limits.minYear && y <= limits.maxYear;
    if (!wholeIn(s.fromYear) || (s.toYear !== undefined && !wholeIn(s.toYear))) {
      reasons.push(
        `${who} has a stint outside whole years ${limits.minYear}-${limits.maxYear} (team ${s.teamId}).`,
      );
    } else if (s.toYear !== undefined && s.toYear < s.fromYear) {
      reasons.push(`${who} has a stint that ends before it starts (team ${s.teamId}).`);
    }
  }
  return reasons;
}

/**
 * Every reason the plan must be refused for, none of which needs a read beyond
 * the player. Empty when the plan is sound. Messages go to the operator's
 * terminal and name ids, and the aliases that would be lost or added.
 */
export function planPlayerSplit(input: SplitPlanInput): string[] {
  const { current, expect, keep, people, limits } = input;
  const reasons: string[] = [];

  // ---- the plan was built from this player ----------------------------------
  if (current.name !== expect.name) reasons.push("The player's name is not what the plan expects.");
  if (!sameSet(current.cfbdIds, expect.cfbdIds)) {
    reasons.push("The player's CFBD ids are not what the plan expects.");
  }
  if (!sameStints(current.teamYears, expect.teamYears)) {
    reasons.push("The player's stints are not what the plan expects.");
  }
  if (!sameSet(current.aliases, expect.aliases)) {
    reasons.push("The player's aliases are not what the plan expects.");
  }

  if (expect.gsisId !== current.gsisId || expect.espnAthleteId !== current.espnAthleteId) {
    reasons.push("The player's NFL ids are not what the plan expects.");
  }
  if (expect.birthDate !== current.birthDate || expect.birthYear !== current.birthYear) {
    reasons.push("The player's birth date or birth year is not what the plan expects.");
  }
  // The plan has no player holding anything else, so one that does is not the player it was made for.
  if (current.otherSlots.length > 0) {
    reasons.push(`The original also holds ${current.otherSlots.join(", ")}; a split is refused.`);
  }
  if (current.hasExternalIds) reasons.push("The original holds external ids; a split is refused.");

  // ---- who is being split ---------------------------------------------------
  if (people.length < 1 || people.length > limits.maxPeople) {
    reasons.push(`A split needs 1 to ${limits.maxPeople} new people; the plan has ${people.length}.`);
  }
  const movedSeen = new Set<string>();
  people.forEach((person, i) => {
    const label = `Person ${i + 1}`;
    if (person.name.trim().length === 0) reasons.push(`${label} has no name.`);
    if (person.cfbdIds.length === 0) reasons.push(`${label} has no CFBD id.`);
    for (const id of person.cfbdIds) {
      if (movedSeen.has(id)) reasons.push(`CFBD id ${id} is listed more than once.`);
      movedSeen.add(id);
      if (!current.cfbdIds.includes(id)) reasons.push(`CFBD id ${id} is not held by this player.`);
      if (current.espnAthleteId !== undefined && id === current.espnAthleteId && person.pro !== true) {
        reasons.push(`CFBD id ${id} is the player's own ESPN id; it stays with him.`);
      }
    }
  });

  if (current.cfbdIds.every((id) => movedSeen.has(id))) {
    reasons.push("The original would be left with no CFBD id.");
  }

  // ---- the NFL man leaving: one entry, and only when he is all there ---------
  const pros = people.filter((p) => p.pro === true);
  if (pros.length > 1) reasons.push("Only one person can take the NFL ids.");
  for (const pro of pros) {
    if (current.gsisId === undefined || current.espnAthleteId === undefined) {
      reasons.push("A pro move needs the original to hold both an NFL id and an ESPN id.");
    } else if (!pro.cfbdIds.includes(current.espnAthleteId)) {
      reasons.push("A pro move must carry the CFBD id that is the original's ESPN id.");
    }
    if (current.factsSet.length > 0) {
      reasons.push(`A pro move is refused: the original has ${current.factsSet.join(", ")} set.`);
    }
  }

  // ---- aliases are lists the writers accept ---------------------------------
  const aliasReason = (who: string, aliases: string[], name: string) => {
    try {
      normalizePlayerAliasList(aliases, name);
    } catch {
      reasons.push(`${who}'s aliases are more than a player can hold.`);
    }
  };
  aliasReason("The original", keep.aliases, keep.name);
  people.forEach((p, i) => aliasReason(`Person ${i + 1}`, p.aliases, p.name));

  // ---- no alias vanishes and none is invented (compared by name key) -------------
  const key = normalizePlayerName;
  const covered = new Set(
    [keep.name, ...keep.aliases, ...people.flatMap((p) => [p.name, ...p.aliases])].map(key),
  );
  const lostAliases = current.aliases.filter((a) => key(a) !== "" && !covered.has(key(a)));
  if (lostAliases.length > 0) reasons.push(`Aliases would be lost: ${lostAliases.join(", ")}.`);
  const known = new Set(
    [current.name, ...current.aliases, keep.name, ...people.map((p) => p.name)].map(key),
  );
  const addedAliases = [...keep.aliases, ...people.flatMap((p) => p.aliases)].filter(
    (a) => key(a) !== "" && !known.has(key(a)),
  );
  if (addedAliases.length > 0) reasons.push(`Aliases would be added: ${[...new Set(addedAliases)].join(", ")}.`);

  // ---- stints: shape, managers, years ---------------------------------------
  reasons.push(...stintListReasons("The original", keep.teamYears, limits));
  people.forEach((p, i) => reasons.push(...stintListReasons(`Person ${i + 1}`, p.teamYears, limits)));

  // NEO-858: a coach stint stays with the original exactly as a manager stint does.
  const managers = (list: readonly SplitStint[]) => list.filter((s) => s.role !== undefined);
  if (!sameStints(managers(current.teamYears), managers(keep.teamYears))) {
    reasons.push("The manager and coach stints must stay on the original exactly as they are.");
  }

  const today = coverageOf(current.teamYears);
  const endState = coverageOf([...keep.teamYears, ...people.flatMap((p) => p.teamYears)]);
  const lost = uncovered(today, endState);
  if (lost.length > 0) reasons.push(`Years would be lost: ${lost.join("; ")}.`);
  const invented = uncovered(endState, today);
  if (invented.length > 0) reasons.push(`Years would be invented: ${invented.join("; ")}.`);

  return reasons;
}
