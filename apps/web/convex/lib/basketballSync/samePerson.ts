/**
 * NEO-835 (D4, D6) - are two same-name college basketball players one person?
 * The evidence rule, pure, for both callers:
 *
 *  - `resolveHistory` takes the whole load (every season of every id) and
 *    answers with people, so the history asks no question;
 *  - `decideNewPerson` takes one id the nightly does not hold and the NB
 *    players sharing his name.
 *
 * Both decide with the same two predicates (`samePersonEvidence.ts`) over the
 * same cleaned records (`samePersonRecords.ts`); `foldCareer` then turns a
 * person's seasons into NB stints.
 *
 * Names are compared by production's own normaliser and `namesAgree`. Schools
 * are opaque keys: the caller puts the records' schools and the pros' college
 * stints in ONE key space. A season is its ending-year label L, as everywhere
 * in the college night. No answer depends on input order.
 *
 * NOTE: `namesAgree` and `classifySeasonSpan` live in modules that load
 * `bulkLoad.ts`, so importing this file does too.
 */
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import { applySeasonSpanBackOrBridge, classifySeasonSpan, type SpanSeason } from "../collegeSync/seasonSpan";
import type { StoredStint } from "../mlbSync/stints";
import { namesAgree } from "../sourceRosterWrites";
import {
  collegeEvidence,
  PRO_LEAGUE_OF,
  PRO_PROOFS,
  proEvidence,
  type CollegePerson,
  type CollegeProof,
  type NbPlayerName,
  type NbPro,
  type ProCareer,
  type ProProof,
} from "./samePersonEvidence";
import {
  collegeRecords,
  compareIds,
  groupBy,
  type BioRow,
  type CollegeRecord,
  type SchoolSeasonRow,
} from "./samePersonRecords";

export * from "./samePersonEvidence";
export { collegeRecords, type BioRow, type CollegeGender, type CollegeRecord, type SchoolSeasonRow } from "./samePersonRecords";

// ---------------------------------------------------------------------------
// The whole load
// ---------------------------------------------------------------------------

/**
 * One name's records as people. Records joined by a chain of proofs are one
 * person, unless any two in the chain are ruled out: then nothing says which
 * of them the middle one is, and each stays his own person.
 */
function joinNamesakes(records: ReadonlyArray<CollegeRecord>): CollegeRecord[][] {
  const chains: CollegeRecord[][] = [];
  const left = new Set(records);
  for (const start of records) {
    if (!left.delete(start)) continue;
    const chain = [start];
    for (let i = 0; i < chain.length; i++) {
      for (const other of left) {
        if (collegeEvidence(chain[i], other).kind !== "proven") continue;
        left.delete(other);
        chain.push(other);
      }
    }
    chains.push(chain);
  }
  return chains.flatMap((chain) =>
    chain.some((a, i) => chain.slice(i + 1).some((b) => collegeEvidence(a, b).kind === "ruled-out"))
      ? chain.map((r) => [r])
      : [chain],
  );
}

function toPerson(records: ReadonlyArray<CollegeRecord>): CollegePerson {
  const byId = [...records].sort((a, b) => compareIds(a.athleteId, b.athleteId));
  const seasons = new Map(
    byId.flatMap((r) => r.seasons.map((s) => [`${s.label}:${s.school}`, { label: s.label, school: s.school }])),
  );
  const lastLabel = (r: CollegeRecord) => r.seasons[r.seasons.length - 1].label;
  const birthDate = byId.find((r) => r.birthDate)?.birthDate;
  return {
    gender: byId[0].gender,
    athleteIds: byId.map((r) => r.athleteId),
    // The newest record's spelling.
    name: byId.reduce((held, r) => (lastLabel(r) > lastLabel(held) ? r : held)).name,
    seasons: [...seasons.values()].sort((a, b) => a.label - b.label || compareIds(a.school, b.school)),
    ...(birthDate ? { birthDate } : {}),
  };
}

export type ResolvedPerson = CollegePerson & { pro?: { playerId: string; proof: ProProof } };

/** A person created beside an NB pro of his name that nothing rules out. */
export type UnprovenPro = {
  gender: CollegePerson["gender"];
  athleteIds: ReadonlyArray<string>;
  /** Every same-name pro not ruled out. */
  playerIds: string[];
  /** `contested`: he has a proof, but ties with or loses to another claim. */
  why: "no proof" | "contested";
};

export type HistoryResolution = {
  people: ResolvedPerson[];
  unprovenPros: UnprovenPro[];
  /** A pro's own id on a college person of another name: never linked. */
  sharedIdOtherName: Array<{ gender: CollegePerson["gender"]; athleteId: string; playerId: string }>;
};

type Claim = { person: CollegePerson; pro: NbPro; tier: number };

/** The claims on the strongest proof held, all of them when it is a tie. */
function strongest(claims: ReadonlyArray<Claim>): Claim[] {
  const best = Math.min(...claims.map((c) => c.tier));
  return claims.filter((c) => c.tier === best);
}

/**
 * Every row of every season as people, each with the NB pro he is, if any.
 *
 * A pro goes to a person only when that claim is the one strongest on BOTH
 * sides: one pro to one person, and a tie links nobody.
 */
export function resolveHistory(load: {
  rows: ReadonlyArray<SchoolSeasonRow>;
  bios: ReadonlyArray<BioRow>;
  pros: ReadonlyArray<NbPro>;
}): HistoryResolution {
  const people = [
    ...groupBy(collegeRecords(load.rows, load.bios), (r) => `${r.gender}:${normalizePlayerName(r.name)}`).values(),
  ]
    .flatMap(joinNamesakes)
    .map(toPerson);

  const prosByName = new Map<string, Set<NbPro>>();
  for (const pro of load.pros) {
    for (const name of [pro.nameNormalized, ...(pro.aliases ?? []).map(normalizePlayerName)]) {
      const key = `${pro.league}:${name}`;
      prosByName.set(key, (prosByName.get(key) ?? new Set()).add(pro));
    }
  }
  const claimsOfPerson = new Map<CollegePerson, Claim[]>();
  const claimsOnPro = new Map<string, Claim[]>();
  const standing = new Map<CollegePerson, string[]>();
  for (const person of people) {
    for (const pro of prosByName.get(`${PRO_LEAGUE_OF[person.gender]}:${normalizePlayerName(person.name)}`) ?? []) {
      const evidence = proEvidence(person, pro);
      if (evidence.kind === "ruled-out") continue;
      standing.set(person, [...(standing.get(person) ?? []), pro.playerId]);
      if (evidence.kind !== "proven") continue;
      const claim = { person, pro, tier: PRO_PROOFS.indexOf(evidence.by) };
      claimsOfPerson.set(person, [...(claimsOfPerson.get(person) ?? []), claim]);
      claimsOnPro.set(pro.playerId, [...(claimsOnPro.get(pro.playerId) ?? []), claim]);
    }
  }

  const unprovenPros: UnprovenPro[] = [];
  const resolved = people.map((person): ResolvedPerson => {
    const playerIds = standing.get(person);
    if (!playerIds) return person;
    const claims = claimsOfPerson.get(person);
    if (claims) {
      const best = strongest(claims);
      const onHisPro = strongest(claimsOnPro.get(best[0].pro.playerId) ?? []);
      if (best.length === 1 && onHisPro.length === 1 && onHisPro[0] === best[0])
        return { ...person, pro: { playerId: best[0].pro.playerId, proof: PRO_PROOFS[best[0].tier] } };
    }
    unprovenPros.push({
      gender: person.gender,
      athleteIds: person.athleteIds,
      playerIds: playerIds.sort(compareIds),
      why: claims ? "contested" : "no proof",
    });
    return person;
  });

  const personOfId = new Map(people.flatMap((p) => p.athleteIds.map((id) => [`${PRO_LEAGUE_OF[p.gender]}:${id}`, p])));
  const sharedIdOtherName = load.pros
    .flatMap((pro) =>
      pro.athleteIds.flatMap((athleteId) => {
        const person = personOfId.get(`${pro.league}:${athleteId}`);
        return person && !namesAgree(person.name, pro)
          ? [{ gender: person.gender, athleteId, playerId: pro.playerId }]
          : [];
      }),
    )
    .sort((a, b) => compareIds(a.athleteId, b.athleteId) || compareIds(a.playerId, b.playerId));
  return { people: resolved, unprovenPros, sharedIdOtherName };
}

// ---------------------------------------------------------------------------
// One new id, at night
// ---------------------------------------------------------------------------

/** An NB player who shares the new person's name, with whatever NB or the source says of him. */
export type Namesake = NbPlayerName & {
  pro?: ProCareer;
  /** One record per college id he holds, or one built from his stints. */
  college?: ReadonlyArray<CollegeRecord>;
};

export type NewPersonDecision =
  | { kind: "linked"; playerId: string; proof: ProProof | CollegeProof }
  | { kind: "create" }
  /** The NB players an operator must choose between, in id order. */
  | { kind: "undecided"; candidates: string[] };

/**
 * Who an id NB does not hold is: the pro rule, then the college rule, then
 * create when every namesake is ruled out, else the operator. A namesake with
 * no facts is never ruled out. Two namesakes proven equally are a question
 * between those two.
 */
export function decideNewPerson(incoming: CollegeRecord, namesakes: ReadonlyArray<Namesake>): NewPersonDecision {
  const person = toPerson([incoming]);
  const standing = namesakes
    .filter((n) => namesAgree(incoming.name, n))
    .map((n) => ({
      playerId: n.playerId,
      pro: n.pro && proEvidence(person, { ...n, ...n.pro }),
      college: (n.college ?? []).map((held) => collegeEvidence(incoming, held)),
    }))
    .filter((n) => n.pro?.kind !== "ruled-out" && n.college.every((e) => e.kind !== "ruled-out"));
  const ask = (of: ReadonlyArray<{ playerId: string }>): NewPersonDecision => ({
    kind: "undecided",
    candidates: of.map((n) => n.playerId).sort(compareIds),
  });

  for (const proof of PRO_PROOFS) {
    const proven = standing.filter((n) => n.pro?.kind === "proven" && n.pro.by === proof);
    if (proven.length === 1) return { kind: "linked", playerId: proven[0].playerId, proof };
    if (proven.length > 1) return ask(proven);
  }
  const proven = standing.flatMap((n) => {
    const proofs = n.college.flatMap((e) => (e.kind === "proven" ? [e.by] : []));
    return proofs.length > 0 ? [{ playerId: n.playerId, proof: proofs.sort()[0] }] : [];
  });
  if (proven.length === 1) return { kind: "linked", ...proven[0] };
  if (proven.length > 1) return ask(proven);
  return standing.length > 0 ? ask(standing) : { kind: "create" };
}

// ---------------------------------------------------------------------------
// Seasons -> stints
// ---------------------------------------------------------------------------

/**
 * A person's college seasons added to `career` by the two-year stint rule
 * (`classifySeasonSpan`): `career` is empty for a new player, NB's own for one
 * it holds. Never shortens or removes a stint's years.
 *
 * `teamIdOf` names the NB team a school was in that season; a season with none
 * (the school is not linked) comes back in `unlinked`. An UNDATED stint at that
 * team counts as present, so dating it is the writer's own step, as in the
 * football night.
 */
export function foldCareer(
  career: ReadonlyArray<StoredStint>,
  seasons: ReadonlyArray<{ label: number; school: string }>,
  teamIdOf: (school: string, label: number) => Id<"teams"> | undefined,
): { career: StoredStint[]; unlinked: Array<{ label: number; school: string }> } {
  let next = career.map((s) => ({ ...s }));
  const unlinked: Array<{ label: number; school: string }> = [];
  for (const { label, school } of [...seasons].sort((a, b) => a.label - b.label || compareIds(a.school, b.school))) {
    const teamId = teamIdOf(school, label);
    if (teamId === undefined) {
      unlinked.push({ label, school });
      continue;
    }
    const season: SpanSeason = { teamId, label, span: 1 };
    const cls = classifySeasonSpan(next, season);
    if (cls.kind === "new") next.push(cls.stint);
    else if (cls.kind === "extend") next[cls.index] = { ...next[cls.index], toYear: cls.toYear };
    else next = applySeasonSpanBackOrBridge(next, cls, season) ?? next;
  }
  return { career: next, unlinked };
}
