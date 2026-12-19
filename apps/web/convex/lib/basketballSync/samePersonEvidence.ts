/**
 * NEO-835 (D6) - the two predicates behind `samePerson.ts`, pure. The history
 * and the nightly both decide with these and nothing else: `collegeEvidence`
 * compares two college records, `proEvidence` a college person and an NB pro.
 *
 * Each answers with a rule-out, a proof, or neither. A rule-out beats every
 * proof but two (a pro's own id, and a pro's whole birth date over his first
 * pro year), and a blank field is neither. Position, height, state or jersey alone
 * never prove anything: the plan's counts show each agrees too often between
 * strangers.
 */
import { namesAgree } from "../sourceRosterWrites";
import type { BasketballLeague } from "./leagues";
import { seasonsOf, type CollegeGender, type CollegeRecord, type RecordSeason } from "./samePersonRecords";

export type Evidence<RuleOut extends string, Proof extends string> =
  | { kind: "ruled-out"; by: RuleOut }
  | { kind: "proven"; by: Proof }
  | { kind: "unproven" };

export type CollegeRuleOut = "other gender" | "birth dates differ" | "two schools in one season" | "too many seasons";
export type CollegeProof = "birth date" | "birthplace" | "next season, same school" | "same season, school and jersey";
export type CollegeEvidence = Evidence<CollegeRuleOut, CollegeProof>;

/** Two ids together may span this many seasons; one college career rarely does more. */
const MAX_CAREER_SEASONS = 7;
const HEIGHT_TOLERANCE_INCHES = 2;

const firstLabel = (seasons: ReadonlyArray<RecordSeason>) => seasons[0].label;
const lastLabel = (seasons: ReadonlyArray<{ label: number }>) => seasons[seasons.length - 1].label;

/** Known on both sides, and different. */
const differ = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && a !== b;
const heightsDiffer = (a: CollegeRecord, b: CollegeRecord): boolean =>
  !!a.heightInches && !!b.heightInches && Math.abs(a.heightInches - b.heightInches) > HEIGHT_TOLERANCE_INCHES;

/** What the college rule-outs read of one person. `seasons` may be empty. */
export type CollegeFacts = { birthDate?: string; seasons: ReadonlyArray<{ label: number; school: string }> };

/**
 * The college rule-out that tells two sets of facts apart, whichever file each
 * came from. Men and women apart is not here: two records of one ESPN id and one
 * name are one person in both files (`bothFiles.ts`), and only these tell them apart.
 */
export function collegeRuleOut(a: CollegeFacts, b: CollegeFacts): Exclude<CollegeRuleOut, "other gender"> | undefined {
  if (differ(a.birthDate, b.birthDate)) return "birth dates differ";
  if (a.seasons.length === 0 || b.seasons.length === 0) return undefined;
  const schoolsB = new Map<number, Set<string>>();
  for (const { label, school } of b.seasons) schoolsB.set(label, (schoolsB.get(label) ?? new Set()).add(school));
  const shared = new Map<number, boolean>();
  for (const { label, school } of a.seasons) {
    const his = schoolsB.get(label);
    if (his) shared.set(label, shared.get(label) === true || his.has(school));
  }
  if ([...shared.values()].includes(false)) return "two schools in one season";
  const labels = [...a.seasons, ...b.seasons].map((s) => s.label);
  return Math.max(...labels) - Math.min(...labels) + 1 > MAX_CAREER_SEASONS ? "too many seasons" : undefined;
}

/**
 * What the facts say about two records THAT SHARE A NAME (the caller has
 * grouped by it).
 *
 * A state blank on one side does not stop equal cities agreeing, and a blank
 * height does not stop the birthplace: that is the form the plan's counts were
 * measured on. "Next season" is one record ending the season before the other
 * begins, at one school: a renumbered player.
 */
export function collegeEvidence(a: CollegeRecord, b: CollegeRecord): CollegeEvidence {
  if (a.gender !== b.gender) return { kind: "ruled-out", by: "other gender" };
  const ruledOut = collegeRuleOut(a, b);
  if (ruledOut) return { kind: "ruled-out", by: ruledOut };
  const sameJersey = a.seasons.some((x) =>
    b.seasons.some((y) => x.label === y.label && x.school === y.school && x.jersey && x.jersey === y.jersey),
  );

  if (a.birthDate && a.birthDate === b.birthDate) return { kind: "proven", by: "birth date" };
  const sameBirthplace =
    a.birthCity !== undefined && a.birthCity === b.birthCity && !differ(a.birthState, b.birthState);
  if (sameBirthplace && !heightsDiffer(a, b)) return { kind: "proven", by: "birthplace" };
  if (sameJersey) return { kind: "proven", by: "same season, school and jersey" };
  const [earlier, later] = lastLabel(a.seasons) < firstLabel(b.seasons) ? [a, b] : [b, a];
  const end = lastLabel(earlier.seasons);
  if (
    end + 1 === firstLabel(later.seasons) &&
    earlier.seasons.some(
      (x) => x.label === end && later.seasons.some((y) => y.label === end + 1 && y.school === x.school),
    )
  )
    return { kind: "proven", by: "next season, same school" };
  return { kind: "unproven" };
}

/**
 * Does anything two records carry disagree? Wider than a rule-out of
 * `collegeEvidence`: a birthplace, a height or a jersey that differs is enough.
 * For a pro's second college id, which must not disagree at all.
 */
export function collegeRecordsDisagree(a: CollegeRecord, b: CollegeRecord): boolean {
  return (
    collegeEvidence(a, b).kind === "ruled-out" ||
    differ(a.birthCity, b.birthCity) ||
    differ(a.birthState, b.birthState) ||
    heightsDiffer(a, b) ||
    a.seasons.some((x) =>
      b.seasons.some((y) => x.label === y.label && x.school === y.school && differ(x.jersey, y.jersey)),
    )
  );
}

// ---------------------------------------------------------------------------
// The pro rule: a college person and an NB player with a pro playing stint
// ---------------------------------------------------------------------------

/** One college person: one id, or several the college rule joined. */
export type CollegePerson = {
  gender: CollegeGender;
  athleteIds: ReadonlyArray<string>;
  name: string;
  /** By label, then school; one entry per label and school. Never empty. */
  seasons: ReadonlyArray<{ label: number; school: string }>;
  birthDate?: string;
};

/** An NB player as a name to compare. */
export type NbPlayerName = {
  playerId: string;
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
};

/** What NB holds on a player with a playing stint in `league`. */
export type ProCareer = {
  league: BasketballLeague;
  /** His own ids in that league's slot. */
  athleteIds: ReadonlyArray<string>;
  birthDate?: string;
  birthYear?: number;
  /** The earliest year of his playing stints in that league. */
  firstYear?: number;
  /**
   * EVERY college playing stint he holds, `school` in the records' key space.
   * One at a school the source has no key for must still be here, under any key
   * that matches nothing: it says he went elsewhere.
   */
  collegeStints: ReadonlyArray<{ school: string; fromYear?: number; toYear?: number }>;
};

export type NbPro = NbPlayerName & ProCareer;

export type ProRuleOut = "other league" | "names differ" | "birth years differ" | "college after first pro year";
/** Strongest first: an index here is the proof's tier. */
export const PRO_PROOFS = ["own id", "birth date", "college stint", "first pro year"] as const;
export type ProProof = (typeof PRO_PROOFS)[number];
export type ProEvidence = Evidence<ProRuleOut, ProProof>;

export const PRO_LEAGUE_OF: Record<CollegeGender, BasketballLeague> = { men: "nba", women: "wnba" };

/** The year of a birth date, or the year NB holds alone. */
export const birthYearOf = (who: { birthDate?: string; birthYear?: number }): number | undefined =>
  who.birthDate ? Number(who.birthDate.slice(0, 4)) : who.birthYear;

/** Has he a college season after the pro's first pro year? */
export const playedAfterFirstProYear = (
  person: Pick<CollegePerson, "seasons">,
  pro: Pick<ProCareer, "firstYear">,
): boolean => pro.firstYear !== undefined && lastLabel(person.seasons) > pro.firstYear;

/**
 * What the facts say about a college person and an NB pro.
 *
 *  - "own id", with the name agreeing, beats every rule-out but the league, as
 *    the football night's id bridge does: the source itself says he is this
 *    pro. `splitAtPro` then keeps stray later seasons off him;
 *  - "birth date" is the whole date, or the year when NB holds only that. Two
 *    equal whole dates beat the first pro year too, because the files give some
 *    pros a one-game college row after they left; a year alone does not;
 *  - "college stint" is a DATED stint NB holds at one of his schools, with one
 *    of his labels there among its seasons (`seasonsOf`; a stint with no
 *    `toYear` runs on);
 *  - "first pro year" stands for the draft year, which NB does not hold: his
 *    last college season is the one the pro career starts in. A pro whose
 *    college stints are all at other schools does not get it.
 */
export function proEvidence(person: CollegePerson, pro: NbPro): ProEvidence {
  if (PRO_LEAGUE_OF[person.gender] !== pro.league) return { kind: "ruled-out", by: "other league" };
  if (!namesAgree(person.name, pro)) return { kind: "ruled-out", by: "names differ" };
  if (person.athleteIds.some((id) => pro.athleteIds.includes(id))) return { kind: "proven", by: "own id" };
  if (person.birthDate !== undefined && person.birthDate === pro.birthDate)
    return { kind: "proven", by: "birth date" };
  const bornIn = birthYearOf(person);
  const proBornIn = birthYearOf(pro);
  if (bornIn !== undefined && proBornIn !== undefined && bornIn !== proBornIn)
    return { kind: "ruled-out", by: "birth years differ" };
  if (playedAfterFirstProYear(person, pro)) return { kind: "ruled-out", by: "college after first pro year" };

  // NB holds only the year, and the two years are equal: a difference was ruled out above.
  if (pro.birthDate === undefined && bornIn !== undefined && proBornIn !== undefined)
    return { kind: "proven", by: "birth date" };
  const atHisSchool = (covers: (stint: ProCareer["collegeStints"][number], label: number) => boolean) =>
    pro.collegeStints.some((s) => person.seasons.some((x) => x.school === s.school && covers(s, x.label)));
  if (
    atHisSchool(
      // `label + 1` stands for the end of a stint that has none: past the season asked about.
      (s, label) => seasonsOf({ ...s, toYear: s.toYear ?? label + 1 }).some((x) => x.label === label),
    )
  )
    return { kind: "proven", by: "college stint" };
  if (pro.firstYear === lastLabel(person.seasons) && (pro.collegeStints.length === 0 || atHisSchool(() => true)))
    return { kind: "proven", by: "first pro year" };
  return { kind: "unproven" };
}

/**
 * The seasons a pro gets, and the stray ones he does not: a college season that
 * starts in or after his first pro year. The season labelled with that year
 * started the year before, so it is his last college season and stays.
 */
export function splitAtPro<S extends { label: number }>(
  seasons: ReadonlyArray<S>,
  pro: Pick<ProCareer, "firstYear">,
): { seasons: S[]; stray: S[] } {
  const isStray = (s: S) => pro.firstYear !== undefined && s.label - 1 >= pro.firstYear;
  return { seasons: seasons.filter((s) => !isStray(s)), stray: seasons.filter(isStray) };
}
