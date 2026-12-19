/**
 * NEO-835 - one person in both college files, pure. A women's game filed under
 * the men's season (or the reverse) puts a player in the other gender's file
 * under her own ESPN athlete id, and loading that file would make a second
 * player of her.
 *
 * The rule: an id of this file that is also hers in the other file, or that NB
 * holds in the other gender's pro slot, with the names agreeing, is the same
 * person. An id alone proves nothing: the two files share thousands under other
 * names. The college rule-outs (`collegeRuleOut`) still tell the two apart, and
 * then one side is the stray: it is left out, never made into a second player.
 *
 * Each history reads both files, so each load can say which side is the stray
 * and the answer is the same whichever runs first. This module decides only who
 * is left out, and which pro a stray row belongs to; a person who is in both is
 * found by id when the second load writes him (`applyPeople`).
 */
import { normalizePlayerName } from "../../players";
import { namesAgree } from "../sourceRosterWrites";
import { resolveHistory, type HistoryResolution, type IdHolders, type ResolvedPerson } from "./samePerson";
import {
  collegeRuleOut,
  PRO_LEAGUE_OF,
  splitAtPro,
  type CollegeFacts,
  type CollegePerson,
  type CollegeRuleOut,
  type NbPro,
} from "./samePersonEvidence";
import {
  collegeRecords,
  groupBy,
  seasonsOf,
  type BioRow,
  type CollegeRecord,
  type SchoolSeasonRow,
} from "./samePersonRecords";

export type CollegeFile = { rows: ReadonlyArray<SchoolSeasonRow>; bios: ReadonlyArray<BioRow> };

type Season = { label: number; school: string };

/** One person of this file who is left out: nothing is written for him. */
export type LeftOut = {
  athleteIds: ReadonlyArray<string>;
  name: string;
  seasons: ReadonlyArray<Season>;
  by: CollegeRuleOut;
  /** The pro he was told apart from; absent when it is the same id's person in the other file. */
  playerId?: string;
};

export type BothFilesResolution = Omit<HistoryResolution, "people"> & {
  /**
   * `otherFilePro`: the pro of the other gender's league whose own id he has, or
   * who his id's person in the other file is. His seasons are the college ones only.
   */
  people: Array<ResolvedPerson & { otherFilePro?: string }>;
  leftOut: LeftOut[];
  /** People of this file who are also in the other one, under the same id and name. */
  inBothFiles: number;
};

/** What NB holds of a pro's college years, in the shape the rule-outs read. */
const proFacts = (pro: NbPro, more: ReadonlyArray<Season> = []): CollegeFacts => ({
  ...(pro.birthDate ? { birthDate: pro.birthDate } : {}),
  seasons: [...pro.collegeStints.flatMap(seasonsOf), ...more],
});

/**
 * Each pro with the college seasons the OTHER gender's file gives him by his own
 * id, as NB holds them once that file is loaded. Without it, the proofs a load
 * finds for a pro would depend on which file was loaded first.
 */
function withStraySeasons(
  pros: ReadonlyArray<NbPro>,
  recordOf: (gender: CollegePerson["gender"], athleteId: string) => CollegeRecord | undefined,
): NbPro[] {
  return pros.map((pro) => {
    const [own, other] = pro.league === "nba" ? (["men", "women"] as const) : (["women", "men"] as const);
    const collegeStints = [...pro.collegeStints];
    for (const id of pro.athleteIds) {
      const stray = recordOf(other, id);
      if (!stray || !namesAgree(stray.name, pro)) continue;
      const his = recordOf(own, id);
      const held = proFacts(pro, his && namesAgree(his.name, pro) ? splitAtPro(his.seasons, pro).seasons : []);
      const { seasons } = splitAtPro(stray.seasons, pro);
      if (collegeRuleOut({ birthDate: stray.birthDate, seasons }, held)) continue;
      collegeStints.push(...seasons.map((s) => ({ school: s.school, fromYear: s.label - 1, toYear: s.label })));
    }
    return collegeStints.length === pro.collegeStints.length ? pro : { ...pro, collegeStints };
  });
}

/** `resolveHistory` over this load's file, knowing what the other gender's file says. `pros` holds both leagues'. */
export function resolveBothFiles(load: {
  mine: CollegeFile;
  theirs: CollegeFile;
  pros: ReadonlyArray<NbPro>;
  holders?: IdHolders;
}): BothFilesResolution {
  const { mine, theirs, pros, holders } = load;
  const records = new Map(
    [mine, theirs].flatMap((f) =>
      collegeRecords(f.rows, f.bios).map((r) => [`${r.gender}:${r.athleteId}`, r] as const),
    ),
  );
  const known = withStraySeasons(pros, (gender, id) => records.get(`${gender}:${id}`));
  const resolved = resolveHistory({ ...mine, pros: known, holders });
  const others = resolveHistory({ ...theirs, pros: known, holders }).people;

  const otherOf = new Map(others.flatMap((p) => p.athleteIds.map((id) => [id, p] as const)));
  const proOf = new Map(
    known.flatMap((p) => p.athleteIds.map((id) => [`${p.league}:${id}`, p] as const)),
  );
  const proByPlayer = new Map(known.map((p) => [`${p.league}:${p.playerId}`, p] as const));
  // Games, for two sides with as many seasons each.
  const gamesOf = new Map(
    [mine, theirs].flatMap((f) =>
      [...groupBy(f.rows, (r) => `${r.gender}:${r.athleteId}`)].map(
        ([id, rows]) => [id, rows.reduce((n, r) => n + r.rows, 0)] as const,
      ),
    ),
  );
  const games = (p: CollegePerson) => p.athleteIds.reduce((n, id) => n + (gamesOf.get(`${p.gender}:${id}`) ?? 0), 0);
  /** Fewer seasons, then fewer games. Equal on both, nothing says which side is real and neither is written. */
  const isStray = (p: CollegePerson, other: CollegePerson) =>
    (p.seasons.length - other.seasons.length || games(p) - games(other)) <= 0;

  const people: BothFilesResolution["people"] = [];
  const leftOut: LeftOut[] = [];
  const strayCollegeSeasons = [...resolved.strayCollegeSeasons];
  const heldElsewhere = [...resolved.heldElsewhere];
  let inBothFiles = 0;
  for (const person of resolved.people) {
    // A pro of this gender is found already; his stray row is the other file's.
    if (person.pro) {
      people.push(person);
      continue;
    }
    const { gender, athleteIds, name, heldBy } = person;
    const same = [
      ...new Set(
        athleteIds.flatMap((id) => {
          const other = otherOf.get(id);
          return other && normalizePlayerName(other.name) === normalizePlayerName(name) ? [other] : [];
        }),
      ),
    ];
    const otherLeague = PRO_LEAGUE_OF[gender === "men" ? "women" : "men"];
    // By the pro's own id, or the pro the other file's person was matched to on any proof.
    const pro =
      athleteIds.map((id) => proOf.get(`${otherLeague}:${id}`)).find((p) => p !== undefined && namesAgree(name, p)) ??
      same.map((p) => p.pro && proByPlayer.get(`${otherLeague}:${p.pro.playerId}`)).find((p) => p !== undefined);
    // His college id is on another NB player: he is that one, as in `resolveHistory`.
    if (pro && heldBy && !heldBy.includes(pro.playerId)) {
      heldElsewhere.push({ athleteIds, name, playerId: pro.playerId, heldBy });
    } else if (pro) {
      inBothFiles += 1;
      const { playerId } = pro;
      const { seasons, stray } = splitAtPro(person.seasons, pro);
      const hers = same.filter((p) => p.pro === undefined || p.pro.playerId === playerId).flatMap((p) => p.seasons);
      const by = collegeRuleOut({ birthDate: person.birthDate, seasons }, proFacts(pro, splitAtPro(hers, pro).seasons));
      if (by) {
        leftOut.push({ athleteIds, name, seasons: person.seasons, by, playerId });
        continue;
      }
      if (stray.length > 0) strayCollegeSeasons.push({ gender, athleteIds, playerId, seasons: stray });
      people.push({ ...person, seasons, otherFilePro: playerId });
      continue;
    }
    if (same.length > 0) inBothFiles += 1;
    const apart = same.map((other) => ({ other, by: collegeRuleOut(person, other) })).find((x) => x.by);
    if (apart?.by && isStray(person, apart.other)) {
      leftOut.push({ athleteIds, name, seasons: person.seasons, by: apart.by });
      continue;
    }
    // Whichever file is loaded first creates him, so he gets the birth date either one has.
    const birthDate = person.birthDate ?? (apart ? undefined : same.find((p) => p.birthDate)?.birthDate);
    people.push({ ...person, ...(birthDate ? { birthDate } : {}) });
  }
  // Nobody is made beside a same-name pro for someone who was left out, or who is the other league's pro.
  const made = new Set(people.filter((p) => p.otherFilePro === undefined).map((p) => p.athleteIds[0]));
  const unprovenPros = resolved.unprovenPros.filter((u) => made.has(u.athleteIds[0]));
  return { ...resolved, people, unprovenPros, strayCollegeSeasons, heldElsewhere, leftOut, inBothFiles };
}
