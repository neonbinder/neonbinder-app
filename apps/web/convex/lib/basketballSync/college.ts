/**
 * NEO-835 (U6) - the college basketball night's pure half: the pass table, the
 * one staged blob's shape, and who each athlete id NB does not hold is.
 *
 * The rules are not here: `decideNewPerson` and `resolveHistory`
 * (`samePerson.ts`) decide. This file builds what they read, from NB's own facts
 * on a namesake, tonight's file and (when the fetch read them) the older
 * player_core files, and turns their answers into roster rows.
 */
import { v, type Infer } from "convex/values";
import type { CollegePlayerCoreRow, CollegeRosterRow } from "../../adapters/sportsdataverse";
import type { Id } from "../../_generated/dataModel";
import type { CollegeRowDecision } from "../sourceCollegeWrites";
import { COLLEGE_LEAGUE_FACTS, type CollegeBasketballLeague } from "./collegeRosterSource";
import { seasonsOf } from "./proCollegeMatch";
import {
  collegeRecords,
  collegeRuleOut,
  decideNewPerson,
  resolveHistory,
  splitAtPro,
  type BioRow,
  type CollegeGender,
  type CollegeRecord,
  type CollegeRuleOut,
  type Namesake,
  type NewPersonDecision,
  type SchoolSeasonRow,
} from "./samePerson";
import { compareIds, groupBy, plausibleBirthDate, type RecordSeason } from "./samePersonRecords";
import { normalizePlayerName } from "../../players";

/** The nightly's passes (each history has its own row). */
export const COLLEGE_BASKETBALL_NIGHT_PASSES = ["mcbbRosters", "wcbbRosters", "mcbbCoaches", "wcbbCoaches"] as const;
export type CollegeBasketballNightPass = (typeof COLLEGE_BASKETBALL_NIGHT_PASSES)[number];

export const COLLEGE_LEAGUE_PASSES: Record<
  CollegeBasketballLeague,
  {
    gender: CollegeGender;
    rosterPass: Extract<CollegeBasketballNightPass, "mcbbRosters" | "wcbbRosters">;
    coachPass: Extract<CollegeBasketballNightPass, "mcbbCoaches" | "wcbbCoaches">;
    /** How the league reads in an operator-facing line. */
    label: string;
  }
> = {
  mcbb: { gender: "men", rosterPass: "mcbbRosters", coachPass: "mcbbCoaches", label: "men's college" },
  wcbb: { gender: "women", rosterPass: "wcbbRosters", coachPass: "wcbbCoaches", label: "women's college" },
};

// ---------------------------------------------------------------------------
// The staged blob
// ---------------------------------------------------------------------------

/** One roster row as the write step sends it. `decision` is set only for an id NB did not hold at the fetch. */
export type StagedRosterRow = {
  athleteId: string;
  name: string;
  birthDate?: string;
  decision?: CollegeRowDecision;
  /** Other new ids tonight's file holds for the same person: attached to the player this row makes or finds. */
  alsoIds?: string[];
};

/** One NB-linked school's rows. `code` is its ESPN team id; `creates` is false for a school not on the D1 list. */
export type StagedTeam = { code: string; teamId: Id<"teams">; creates: boolean; rows: StagedRosterRow[] };
export type StagedCoach = { code: string; teamId: Id<"teams">; coachId: string; name: string };

/** What a pass reports of its reads, the same in the plan and the apply. */
export type StagedPassReport = {
  counts: Record<string, number>;
  failures: string[];
  notes: string[];
};

export type StagedLeague = {
  /** The newest roster file's label (the season's ending year). Absent: its read failed. */
  label?: number;
  teams: StagedTeam[];
  coaches: StagedCoach[];
  /** D1 schools no NB team is linked to, by ESPN's name. */
  waiting: string[];
  rosterReport: StagedPassReport;
  coachReport: StagedPassReport;
};

const BLOB_SHAPE = "college-basketball-night-1";
export type StagedNight = Record<CollegeBasketballLeague, StagedLeague>;

export const stagedNightText = (night: StagedNight): string => JSON.stringify({ shape: BLOB_SHAPE, ...night });

/** The blob, read back; `null` when it is not this version's shape. */
export function parseStagedNight(text: string): StagedNight | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || (value as { shape?: unknown }).shape !== BLOB_SHAPE) return null;
  return value as StagedNight;
}

// ---------------------------------------------------------------------------
// Who a new id is
// ---------------------------------------------------------------------------

/**
 * What NB's own rows say of a player, as one college league reads him. Of the
 * players who answer to a new person's name, those of the other gender are never
 * listed.
 */
export const namesakeFactsValidator = v.object({
  playerId: v.id("players"),
  name: v.string(),
  nameNormalized: v.string(),
  aliases: v.optional(v.array(v.string())),
  birthDate: v.optional(v.string()),
  birthYear: v.optional(v.number()),
  /** His ids in this league's college slot. */
  collegeIds: v.array(v.string()),
  collegeStints: v.array(
    v.object({ school: v.string(), fromYear: v.optional(v.number()), toYear: v.optional(v.number()) }),
  ),
  /** Set when he has a playing stint, or an id, in this gender's pro league. */
  pro: v.optional(v.object({ athleteIds: v.array(v.string()), firstYear: v.optional(v.number()) })),
});
export type NamesakeFacts = Infer<typeof namesakeFactsValidator>;

/** `overflow`: more players answer to the name than NB compares, so only an operator can say. */
export type NamesakeFactsRead = { namesakes: ReadonlyArray<NamesakeFacts>; overflow: boolean };

/** D6: the older player_core files are read only for a person one of whose namesakes holds a college id. */
export const needsOlderBios = (read: NamesakeFactsRead): boolean =>
  !read.overflow && read.namesakes.some((n) => n.collegeIds.length > 0);

export type DecideNewIdsInput = {
  league: CollegeBasketballLeague;
  /** Tonight's file label. */
  label: number;
  /** Every usable row of tonight's file, one per athlete id. */
  file: ReadonlyMap<string, CollegeRosterRow>;
  /** The ids to decide; each is in `file`. */
  newIds: ReadonlyArray<string>;
  /** By the name as the file writes it. */
  namesakes: ReadonlyMap<string, NamesakeFactsRead>;
  /** The older player_core rows, or none when nobody needed them. */
  olderBios: ReadonlyArray<CollegePlayerCoreRow>;
  /** Every usable row of the OTHER gender's file tonight, one per athlete id; empty when it was not read. */
  otherFile?: ReadonlyMap<string, CollegeRosterRow>;
  /**
   * New ids NB holds in one of the other gender's slots, on a player of the same
   * name: that person, whichever file the row came from. The facts are as the
   * other gender's league reads them.
   */
  sameIdPlayers?: ReadonlyMap<string, ReadonlyArray<NamesakeFacts>>;
};

export type DecidedRow = { birthDate?: string; decision: CollegeRowDecision; alsoIds?: string[] };

export type DecidedIds = {
  /** The rows to write, by athlete id. An id in neither list here is carried by another's `alsoIds`. */
  rows: Map<string, DecidedRow>;
  /** Ids whose season is a stray one of the pro they belong to (`splitAtPro`): nothing is written for them. */
  stray: string[];
  /** Ids that are in the other gender's file or slots under the same name and can't be that person: nothing is written. */
  leftOut: Array<{ athleteId: string; by: CollegeRuleOut }>;
};

/**
 * Each new id's decision. An id NB holds in the other gender's slots under the
 * same name is that player, unless a college rule-out says not; then it is left
 * out, never made into a second player. Ids of tonight's file that the college
 * rule proves to be one person are decided together: when they agree, one row
 * carries them all; when they do not, each is asked about.
 */
export function decideNewIds(input: DecideNewIdsInput): DecidedIds {
  const { league, label, file } = input;
  const { gender } = COLLEGE_LEAGUE_PASSES[league];
  const { proLeague } = COLLEGE_LEAGUE_FACTS[league];
  const older = groupBy(input.olderBios, (b) => b.athleteId);

  const biosOf = (athleteId: string): BioRow[] => {
    const tonight = file.get(athleteId);
    return [...(tonight ? [tonight] : []), ...(older.get(athleteId) ?? [])].map(
      ({ label: at, birthDate, birthCity, birthState, heightInches }) => ({
        gender,
        athleteId,
        label: at,
        birthDate,
        birthCity,
        birthState,
        heightInches,
      }),
    );
  };
  const rowsOf = (athleteId: string, name: string, seasons: Iterable<RecordSeason>): SchoolSeasonRow[] =>
    [...seasons].map((s) => ({ gender, athleteId, name, rows: 1, ...s }));
  const tonightOf = (athleteId: string): RecordSeason[] => {
    const row = file.get(athleteId);
    return row ? [{ label, school: row.teamId, ...(row.jersey ? { jersey: row.jersey } : {}) }] : [];
  };

  /**
   * A namesake's college records: one per college id, or one from the stints of
   * a player with no college id and no pro career (a pro is judged by the pro
   * rule). The seasons are NB's, plus tonight's, which NB does not hold yet: a
   * player who has just moved school is ruled out by it.
   */
  const heldRecords = (n: NamesakeFacts): CollegeRecord[] => {
    const seasons = new Map<string, RecordSeason>();
    for (const s of [...n.collegeIds.flatMap(tonightOf), ...n.collegeStints.flatMap(seasonsOf)]) {
      const key = `${s.label}:${s.school}`;
      if (!seasons.has(key)) seasons.set(key, s);
    }
    const ids = n.collegeIds.length > 0 ? n.collegeIds : n.pro ? [] : [`nb:${n.playerId}`];
    return ids.flatMap((id) =>
      collegeRecords(rowsOf(id, n.name, seasons.values()), [
        // What NB holds speaks before any file.
        { gender, athleteId: id, label: label + 1, birthDate: n.birthDate },
        ...biosOf(id),
      ]),
    );
  };
  const namesakeOf = (n: NamesakeFacts): Namesake => ({
    playerId: n.playerId,
    nameNormalized: n.nameNormalized,
    aliases: n.aliases,
    ...(n.pro
      ? {
          pro: {
            league: proLeague,
            athleteIds: n.pro.athleteIds,
            birthDate: n.birthDate,
            birthYear: n.birthYear,
            firstYear: n.pro.firstYear,
            collegeStints: n.collegeStints,
          },
        }
      : {}),
    college: heldRecords(n),
  });

  const newRows = input.newIds.flatMap((id) => {
    const row = file.get(id);
    return row ? rowsOf(id, row.fullName, tonightOf(id)) : [];
  });
  const newBios = input.newIds.flatMap(biosOf);
  const records = new Map(collegeRecords(newRows, newBios).map((r) => [r.athleteId, r]));
  const seasonIn = (from: CollegeRosterRow | undefined) => (from ? [{ label: from.label, school: from.teamId }] : []);
  /** Who the id is by the other gender's slots and file; nothing when they don't know it under this name. */
  const decideSameId = (record: CollegeRecord): NewPersonDecision | { kind: "left-out"; by: CollegeRuleOut } | undefined => {
    const held = input.sameIdPlayers?.get(record.athleteId) ?? [];
    if (held.length > 1) return { kind: "undecided", candidates: held.map((h) => h.playerId) };
    const row = input.otherFile?.get(record.athleteId);
    const inFile = row && normalizePlayerName(row.fullName) === normalizePlayerName(record.name) ? row : undefined;
    const [player] = held;
    if (!player && !inFile) return undefined;
    const { seasons, stray } = splitAtPro(record.seasons, player?.pro ?? {});
    const by = collegeRuleOut(
      { birthDate: record.birthDate, seasons },
      {
        birthDate: player?.birthDate ?? plausibleBirthDate(inFile?.birthDate, inFile?.label ?? label),
        seasons: player
          ? [
              ...player.collegeStints.flatMap(seasonsOf),
              // Tonight's, which NB does not hold yet: his rows in the other file.
              ...splitAtPro(
                [inFile, ...player.collegeIds.map((id) => input.otherFile?.get(id))].flatMap(seasonIn),
                player.pro ?? {},
              ).seasons,
            ]
          : seasonIn(inFile),
      },
    );
    if (by) return { kind: "left-out", by };
    // New in both files tonight: whichever is written second finds him by id (`applyRoster`).
    return player ? { kind: "linked", playerId: player.playerId, proof: "own id", seasons, stray } : undefined;
  };
  const decide = (record: CollegeRecord): ReturnType<typeof decideSameId> & object => {
    const sameId = decideSameId(record);
    if (sameId) return sameId;
    const name = (file.get(record.athleteId) as CollegeRosterRow).fullName;
    const read = input.namesakes.get(name);
    if (!read) throw new Error("A new player's name was not looked up.");
    if (read.overflow) return { kind: "undecided", candidates: read.namesakes.map((n) => n.playerId) };
    return decideNewPerson(record, read.namesakes.map(namesakeOf));
  };

  const out: DecidedIds = { rows: new Map(), stray: [], leftOut: [] };
  // The college rule across tonight's new ids: two ids proven to be one person are one.
  for (const person of resolveHistory({ rows: newRows, bios: newBios, pros: [] }).people) {
    const [first, ...others] = person.athleteIds;
    const verdicts = person.athleteIds.map((id) => decide(records.get(id) as CollegeRecord));
    const ruledOut = verdicts.find((d) => d.kind === "left-out");
    if (ruledOut) {
      out.leftOut.push(...person.athleteIds.map((athleteId) => ({ athleteId, by: ruledOut.by })));
      continue;
    }
    const asked = new Set(
      verdicts.flatMap((d) => (d.kind === "linked" ? [d.playerId] : d.kind === "undecided" ? d.candidates : [])),
    );
    const agree = verdicts.every((d) => d.kind === "create") || (asked.size === 1 && verdicts.every((d) => d.kind === "linked"));
    if (agree && verdicts.some((d) => d.kind === "linked" && d.seasons.length === 0)) {
      out.stray.push(...person.athleteIds);
      continue;
    }
    const candidates = [...asked].sort(compareIds) as Id<"players">[];
    const decision: CollegeRowDecision = !agree
      ? { kind: "undecided", candidates }
      : candidates.length === 0
        ? { kind: "create" }
        : { kind: "linked", playerId: candidates[0] };
    for (const id of agree ? [first] : person.athleteIds) {
      const birthDate = records.get(id)?.birthDate ?? person.birthDate;
      out.rows.set(id, {
        ...(birthDate ? { birthDate } : {}),
        decision,
        ...(agree && others.length > 0 ? { alsoIds: [...others] } : {}),
      });
    }
  }
  return out;
}
