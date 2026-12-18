/**
 * NEO-726 — what merging one player row into another does to the KEPT row.
 *
 * Pure: no database, no clock. `convex/playerMerge.ts` reads the two rows and
 * their extra sports, asks this for the plan, then shows it (the preview) or
 * writes it (the last step). Jason, 2026-12-03: the kept row's value wins where
 * both rows have one; everything else on the merged-away row moves to the kept
 * row; the merged-away row's NAME becomes an alias of the kept player.
 *
 * What moves, field by field (D1-D4 of the plan):
 *   - birthYear, birthDate, isHallOfFame, wikidataId, mlbamId (and, NEO-792,
 *     country, careerYears, leagueId; NEO-856, shortCaptionName): the kept value wins; a value only the merged-away row has moves. Two different MLB ids,
 *     or two different Wikidata ids, are two people: the plan refuses (Jason,
 *     2026-12-03; the MLB id itself is never put in a line).
 *   - stints: the union, one per `(teamId, fromYear ?? "undated", role ??
 *     "player")` as `savePlayerFields` keys them. A match keeps the kept
 *     row's stint whole (its `toYear` included).
 *   - extra sports: the kept row's, plus the merged-away row's home sport and
 *     extras, minus the kept home sport.
 *   - aliases: the kept row's, the merged-away row's, and the merged-away
 *     row's name, through `normalizePlayerAliasList` against the kept name.
 *   - outside-source ids (NEO-771, `playerSourceIds`): the caller moves the
 *     merged-away row's onto the kept row; two different values in one slot
 *     are two people, refused like two MLB ids. Values never reach the plan's
 *     lines, only the slot names.
 *
 * Limits the writers enforce (stints, extra sports, aliases) are checked here
 * so a merge that would overflow one is refused in the preview, before any
 * card moves.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import {
  MAX_PLAYER_ALIASES,
  MAX_PLAYER_EXTRA_SPORTS,
  MAX_PLAYER_TEAM_YEARS,
  careerYearsText,
  normalizePlayerAliasList,
  normalizePlayerName,
} from "../players";
import { sortTeamYears } from "../../lib/players/team-tenure";
import {
  PLAYER_SOURCE_SLOTS,
  SOURCE_SLOT_WORDS,
  playerSlotHoldsMany,
  type PlayerSourceIdMap,
  type PlayerSourceSlot,
} from "./sourceSlots";
import type { StintRole } from "../../lib/players/stint-role";

/** One player's outside-source ids, slot → value (`sourceIdsOfPlayer`); a many-value slot lists its values. SERVER-ONLY. */
export type MergeSourceIds = PlayerSourceIdMap;

/** The fields of a player row the plan reads. */
export type MergePlayer = Pick<
  Doc<"players">,
  | "_id"
  | "name"
  | "sportId"
  | "birthYear"
  | "birthDate"
  | "country"
  | "shortCaptionName"
  | "careerYears"
  | "leagueId"
  | "isHallOfFame"
  | "externalIds"
  | "aliases"
  | "teamYears"
>;

export type MergeStint = {
  teamId: Id<"teams">;
  fromYear?: number;
  toYear?: number;
  role?: StintRole;
};

/** One field both rows hold a value for, and the two values as text. */
export type MergeConflict = { field: string; kept: string; dropped: string };

export type PlayerMergePlan = {
  /** The kept row's facts once the merge lands. */
  result: {
    birthYear: number | undefined;
    birthDate: string | undefined;
    country: string | undefined;
    shortCaptionName: string | undefined;
    careerYears: { from?: number; to?: number } | undefined;
    leagueId: Id<"leagues"> | undefined;
    isHallOfFame: boolean | undefined;
    wikidataId: string | undefined;
    /** SERVER-ONLY. Never put in a return, a line or a log. */
    mlbamId: number | undefined;
    teamYears: MergeStint[];
    aliases: string[];
    extraSportIds: Array<Id<"selectorOptions">>;
  };
  /** Which kept-row facts the merged-away row supplied (the rest were already the kept row's). */
  moved: {
    birthYear: boolean;
    birthDate: boolean;
    country: boolean;
    shortCaptionName: boolean;
    careerYears: boolean;
    leagueId: boolean;
    isHallOfFame: boolean;
    wikidataId: boolean;
    mlbamId: boolean;
  };
  addedStints: MergeStint[];
  addedAliases: string[];
  addedSportIds: Array<Id<"selectorOptions">>;
  conflicts: MergeConflict[];
  /**
   * Whether the two rows read as different players: names by the normalized
   * player-name key, sports by home sport. Only warns; it never refuses.
   */
  differs: { names: boolean; sports: boolean };
  /** Words for the operator when the merge cannot run; absent when it can. */
  refusal?: string;
  /** Changes whenever either row's mergeable facts do. No MLB id value in it. */
  fingerprint: string;
};

/** The merged-away name and sport copy are worded for an operator who just picked both rows. */
export const MERGE_DIFFERENT_MLB =
  "These two are linked to different MLB players, so they're two people. If one link is wrong, Remove Sync Links on that player first, then merge.";
export const MERGE_DIFFERENT_WIKIDATA =
  "These two have different Wikidata ids, so they're two people. If one link is wrong, Remove Sync Links on that player first, then merge.";

/** NEO-771 — the refusal when both rows hold a different value in one source slot. */
export const mergeDifferentSourceId = (slot: PlayerSourceSlot): string =>
  `These two have different ${SOURCE_SLOT_WORDS[slot]}s, so they're two people. If one link is wrong, Remove Sync Links on that player first, then merge.`;

export const MERGE_PLAYER_CHANGED = "That player changed since you opened this. Close and try again.";

const stintOf = (s: MergeStint): MergeStint => ({
  teamId: s.teamId,
  ...(s.fromYear !== undefined ? { fromYear: s.fromYear } : {}),
  ...(s.toYear !== undefined ? { toYear: s.toYear } : {}),
  ...(s.role !== undefined ? { role: s.role } : {}),
});

/** The stint identity `savePlayerFields` keeps unique. */
export const mergeStintKey = (s: MergeStint): string =>
  `${s.teamId}|${s.fromYear ?? "undated"}|${s.role ?? "player"}`;

function pick<T>(kept: T | undefined, dropped: T | undefined): { value: T | undefined; moved: boolean } {
  if (kept !== undefined) return { value: kept, moved: false };
  return { value: dropped, moved: dropped !== undefined };
}

/** A stable text of one row's mergeable facts (the MLB link as a yes/no, source slots by name). */
function factsOf(
  row: MergePlayer,
  extraSportIds: ReadonlyArray<Id<"selectorOptions">>,
  sourceIds: MergeSourceIds,
) {
  return {
    id: row._id as string,
    name: row.name,
    sportId: row.sportId as string,
    birthYear: row.birthYear ?? null,
    birthDate: row.birthDate ?? null,
    country: row.country ?? null,
    shortCaptionName: row.shortCaptionName ?? null,
    careerYears: row.careerYears ? [row.careerYears.from ?? null, row.careerYears.to ?? null] : null,
    leagueId: (row.leagueId as string | undefined) ?? null,
    isHallOfFame: row.isHallOfFame ?? null,
    wikidataId: row.externalIds?.wikidataId ?? null,
    linkedToMlb: row.externalIds?.mlbamId !== undefined,
    // NEO-771: slot names only, never values.
    linkedSlots: (Object.keys(sourceIds) as PlayerSourceSlot[])
      .filter((slot) => sourceIds[slot] !== undefined)
      .sort(),
    aliases: row.aliases ?? [],
    teamYears: (row.teamYears ?? []).map((s) => [
      s.teamId as string,
      s.fromYear ?? null,
      s.toYear ?? null,
      s.role ?? null,
    ]),
    extraSports: [...extraSportIds].map((id) => id as string).sort(),
  };
}

/**
 * The aliases the kept row holds after the merge: its own, the merged-away
 * row's, and the merged-away name (Jason, Q1, 2026-12-03), cleaned by
 * `normalizePlayerAliasList` against the kept name. Each list is cleaned on
 * its own first (a stored list already fits the cap), then joined and
 * de-duplicated on the same key `normalizePlayerAliasList` de-duplicates on,
 * so a long list of repeats is not refused for its repeats.
 */
function mergedAliases(keep: MergePlayer, merge: MergePlayer): string[] {
  const own = normalizePlayerAliasList(keep.aliases ?? [], keep.name);
  // The cap counts distinct names, so dedupe before normalising (which refuses
  // on raw length).
  const theirSeen = new Set<string>();
  const theirRaw: string[] = [];
  for (const alias of [...(merge.aliases ?? []), merge.name]) {
    const key = normalizePlayerName(alias);
    if (theirSeen.has(key)) continue;
    theirSeen.add(key);
    theirRaw.push(alias);
  }
  const theirs = normalizePlayerAliasList(theirRaw, keep.name);
  const seen = new Set<string>();
  const joined: string[] = [];
  for (const alias of [...own, ...theirs]) {
    const key = normalizePlayerName(alias);
    if (seen.has(key)) continue;
    seen.add(key);
    joined.push(alias);
  }
  if (joined.length > MAX_PLAYER_ALIASES) {
    throw new ConvexError(
      `Together they'd have ${joined.length} aliases; a player can hold at most ${MAX_PLAYER_ALIASES}. Remove a few from either player first.`,
    );
  }
  return normalizePlayerAliasList(joined, keep.name);
}

export function planPlayerMerge(
  keep: MergePlayer,
  merge: MergePlayer,
  keepExtraSports: ReadonlyArray<Id<"selectorOptions">>,
  mergeExtraSports: ReadonlyArray<Id<"selectorOptions">>,
  sourceIds: { keep: MergeSourceIds; merge: MergeSourceIds } = { keep: {}, merge: {} },
  /** NEO-792 — league names by id, for the conflict line (an id is never shown). */
  leagueNames: ReadonlyMap<string, string> = new Map(),
  /**
   * NEO-792 — each league's sport, by id. `savePlayerFields` refuses a league
   * outside the player's home sport, so a merge moves the merged-away row's
   * league only when it is in the KEPT row's home sport; a league not listed
   * here cannot be shown to fit.
   */
  leagueSportIds: ReadonlyMap<string, string> = new Map(),
): PlayerMergePlan {
  const conflicts: MergeConflict[] = [];
  let refusal: string | undefined;

  // ---- scalar facts: the kept value wins, a value only the merged-away row has moves
  const birthYear = pick(keep.birthYear, merge.birthYear);
  const birthDate = pick(keep.birthDate, merge.birthDate);
  const country = pick(keep.country, merge.country);
  const shortCaptionName = pick(keep.shortCaptionName, merge.shortCaptionName);
  const careerYears = pick(keep.careerYears, merge.careerYears);
  const mergeLeagueFits =
    merge.leagueId !== undefined && leagueSportIds.get(merge.leagueId) === (keep.sportId as string);
  const leagueId = pick(keep.leagueId, mergeLeagueFits ? merge.leagueId : undefined);
  const hallOfFame = pick(keep.isHallOfFame, merge.isHallOfFame);
  const wikidataId = pick(keep.externalIds?.wikidataId, merge.externalIds?.wikidataId);
  const mlbamId = pick(keep.externalIds?.mlbamId, merge.externalIds?.mlbamId);

  if (keep.birthYear !== undefined && merge.birthYear !== undefined && keep.birthYear !== merge.birthYear) {
    conflicts.push({ field: "Birth year", kept: String(keep.birthYear), dropped: String(merge.birthYear) });
  }
  if (keep.birthDate !== undefined && merge.birthDate !== undefined && keep.birthDate !== merge.birthDate) {
    conflicts.push({ field: "Birth date", kept: keep.birthDate, dropped: merge.birthDate });
  }
  if (keep.country !== undefined && merge.country !== undefined && keep.country !== merge.country) {
    conflicts.push({ field: "Country", kept: keep.country, dropped: merge.country });
  }
  if (
    keep.shortCaptionName !== undefined &&
    merge.shortCaptionName !== undefined &&
    keep.shortCaptionName !== merge.shortCaptionName
  ) {
    conflicts.push({
      field: "Short caption name",
      kept: keep.shortCaptionName,
      dropped: merge.shortCaptionName,
    });
  }
  if (
    keep.careerYears !== undefined &&
    merge.careerYears !== undefined &&
    careerYearsText(keep.careerYears) !== careerYearsText(merge.careerYears)
  ) {
    conflicts.push({
      field: "Career years",
      kept: careerYearsText(keep.careerYears),
      dropped: careerYearsText(merge.careerYears),
    });
  }
  // A league the kept row lacks and cannot hold (another sport's) is left on
  // the merged-away row and shown here, as a disagreement is.
  if (
    merge.leagueId !== undefined &&
    (keep.leagueId !== undefined ? keep.leagueId !== merge.leagueId : !mergeLeagueFits)
  ) {
    conflicts.push({
      field: "League",
      kept: keep.leagueId === undefined ? "None" : (leagueNames.get(keep.leagueId) ?? "Another league"),
      dropped: leagueNames.get(merge.leagueId) ?? "Another league",
    });
  }
  if (
    keep.isHallOfFame !== undefined &&
    merge.isHallOfFame !== undefined &&
    keep.isHallOfFame !== merge.isHallOfFame
  ) {
    conflicts.push({
      field: "Hall of Fame",
      kept: keep.isHallOfFame ? "Yes" : "No",
      dropped: merge.isHallOfFame ? "Yes" : "No",
    });
  }
  // Two ids that name two different people are not a field to pick a winner
  // for: the merge is refused, and the operator fixes the wrong link first.
  const keptMlb = keep.externalIds?.mlbamId;
  const droppedMlb = merge.externalIds?.mlbamId;
  const differentIds: string[] = [];
  if (keptMlb !== undefined && droppedMlb !== undefined && keptMlb !== droppedMlb) {
    differentIds.push(MERGE_DIFFERENT_MLB);
  }
  const keptQid = keep.externalIds?.wikidataId;
  const droppedQid = merge.externalIds?.wikidataId;
  if (keptQid !== undefined && droppedQid !== undefined && keptQid !== droppedQid) {
    differentIds.push(MERGE_DIFFERENT_WIKIDATA);
  }
  for (const slot of PLAYER_SOURCE_SLOTS) {
    // NEO-822: a many-value slot's ids are all kept, so two different ones are not a refusal.
    if (playerSlotHoldsMany(slot)) continue;
    const kept = sourceIds.keep[slot];
    const dropped = sourceIds.merge[slot];
    if (kept !== undefined && dropped !== undefined && kept !== dropped) {
      differentIds.push(mergeDifferentSourceId(slot));
    }
  }
  if (differentIds.length > 0) refusal = differentIds.join(" ");

  // ---- stints: the union, the kept row's stint wins a match whole
  const keptStints = (keep.teamYears ?? []).map(stintOf);
  const known = new Set(keptStints.map(mergeStintKey));
  const addedStints: MergeStint[] = [];
  for (const stint of (merge.teamYears ?? []).map(stintOf)) {
    const key = mergeStintKey(stint);
    if (known.has(key)) continue;
    known.add(key);
    addedStints.push(stint);
  }
  const teamYears = sortTeamYears([...keptStints, ...addedStints]);
  if (teamYears.length > MAX_PLAYER_TEAM_YEARS) {
    refusal ??= `Together they'd have ${teamYears.length} career stints; a player can hold at most ${MAX_PLAYER_TEAM_YEARS}. Remove a few from either player first.`;
  }

  // ---- sports: the kept home stays; the merged-away home and extras become extras
  const extraSportIds: Array<Id<"selectorOptions">> = [];
  const addedSportIds: Array<Id<"selectorOptions">> = [];
  for (const id of keepExtraSports) {
    if (id !== keep.sportId && !extraSportIds.includes(id)) extraSportIds.push(id);
  }
  for (const id of [merge.sportId, ...mergeExtraSports]) {
    if (id === keep.sportId || extraSportIds.includes(id)) continue;
    extraSportIds.push(id);
    addedSportIds.push(id);
  }
  if (extraSportIds.length > MAX_PLAYER_EXTRA_SPORTS) {
    refusal ??= `Together they'd play ${extraSportIds.length} sports besides ${keep.name}'s own; a player can belong to at most ${MAX_PLAYER_EXTRA_SPORTS}. Take a sport off either player first.`;
  }

  // ---- aliases
  let aliases: string[];
  try {
    aliases = mergedAliases(keep, merge);
  } catch (error) {
    if (!(error instanceof ConvexError) || typeof error.data !== "string") throw error;
    refusal ??= error.data;
    aliases = normalizePlayerAliasList(keep.aliases ?? [], keep.name);
  }
  const heldAliases = new Set((keep.aliases ?? []).map((a) => normalizePlayerName(a)));
  const addedAliases = aliases.filter((a) => !heldAliases.has(normalizePlayerName(a)));

  const fingerprint = JSON.stringify([
    factsOf(keep, keepExtraSports, sourceIds.keep),
    factsOf(merge, mergeExtraSports, sourceIds.merge),
  ]);

  return {
    result: {
      birthYear: birthYear.value,
      birthDate: birthDate.value,
      country: country.value,
      shortCaptionName: shortCaptionName.value,
      careerYears: careerYears.value,
      leagueId: leagueId.value,
      isHallOfFame: hallOfFame.value,
      wikidataId: wikidataId.value,
      mlbamId: mlbamId.value,
      teamYears,
      aliases,
      extraSportIds,
    },
    moved: {
      birthYear: birthYear.moved,
      birthDate: birthDate.moved,
      country: country.moved,
      shortCaptionName: shortCaptionName.moved,
      careerYears: careerYears.moved,
      leagueId: leagueId.moved,
      isHallOfFame: hallOfFame.moved,
      wikidataId: wikidataId.moved,
      mlbamId: mlbamId.moved,
    },
    addedStints,
    addedAliases,
    addedSportIds,
    conflicts,
    differs: {
      names: normalizePlayerName(keep.name) !== normalizePlayerName(merge.name),
      sports: keep.sportId !== merge.sportId,
    },
    ...(refusal !== undefined ? { refusal } : {}),
    fingerprint,
  };
}
