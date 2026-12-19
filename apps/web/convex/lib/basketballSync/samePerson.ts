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
  birthYearOf,
  collegeEvidence,
  collegeRecordsDisagree,
  playedAfterFirstProYear,
  PRO_LEAGUE_OF,
  PRO_PROOFS,
  proEvidence,
  splitAtPro,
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

/**
 * `seasons` of a person with a `pro` leaves out the stray ones, so it can be
 * empty. `heldBy`: the NB players of his name who hold one of his college ids.
 */
export type ResolvedPerson = CollegePerson & { pro?: { playerId: string; proof: ProProof }; heldBy?: string[] };

/** Who holds each college id in NB, by `${gender}:${athleteId}`. Only ids of people beside a pro's name matter. */
export type IdHolders = ReadonlyMap<string, ReadonlyArray<NbPlayerName>>;

/** A proof that a person is one pro, not used: his college id is on another NB player. */
export type HeldElsewhere = { athleteIds: ReadonlyArray<string>; name: string; playerId: string; heldBy: string[] };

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
  /** College seasons left off the pro they were linked to: they start in or after his first pro year. */
  strayCollegeSeasons: Array<{
    gender: CollegePerson["gender"];
    athleteIds: ReadonlyArray<string>;
    playerId: string;
    seasons: Array<{ label: number; school: string }>;
  }>;
  /** A pro's further college ids: not joined to the person matched to him by the college rule, each proven to be him by itself (`spareProof`). */
  spareIds: Array<{
    gender: CollegePerson["gender"];
    athleteIds: ReadonlyArray<string>;
    playerId: string;
    proof: ProProof;
  }>;
  heldElsewhere: HeldElsewhere[];
  /** A pro's own id on a college person of another name who may still be him (`mayBeHim`): never linked. */
  sharedIdOtherName: Array<{ gender: CollegePerson["gender"]; athleteId: string; playerId: string }>;
};

/**
 * Is one id under two names worth an operator's look? The source reuses old id
 * numbers across its leagues, so most of these are two strangers. Birth years
 * answer when both are known. When one is blank, the names must share a word
 * and his college career must not begin after the pro's does.
 */
function mayBeHim(person: CollegePerson, pro: NbPro): boolean {
  const born = birthYearOf(person);
  const proBorn = birthYearOf(pro);
  if (born !== undefined && proBorn !== undefined) return born === proBorn;
  const words = new Set(normalizePlayerName(person.name).split(" "));
  return (
    pro.nameNormalized.split(" ").some((w) => words.has(w)) &&
    splitAtPro(person.seasons, pro).seasons.length > 0
  );
}

type Claim = { person: CollegePerson; pro: NbPro; tier: number };

/** The claims on the strongest proof held, all of them when it is a tie. */
function strongest(claims: ReadonlyArray<Claim>): Claim[] {
  const best = Math.min(...claims.map((c) => c.tier));
  return claims.filter((c) => c.tier === best);
}

/**
 * The strongest claims on one pro. A tie on an equal whole birth date goes to
 * those with no college season after his first pro year.
 */
function strongestOnPro(claims: ReadonlyArray<Claim>): Claim[] {
  const best = strongest(claims);
  if (best.length < 2 || PRO_PROOFS[best[0].tier] !== "birth date") return best;
  const inTime = best.filter((c) => !playedAfterFirstProYear(c.person, c.pro));
  return inTime.length > 0 ? inTime : best;
}

/** A college person and the records he was made from. */
type Sourced = { person: CollegePerson; records: ReadonlyArray<CollegeRecord> };

/**
 * A college person who is not the one matched to `pro`, but claims him: the
 * proof that he is that pro as well (the files give some players a second id),
 * or nothing. Nothing is proven when
 *  - his birth date is not the pro's, or a record of his disagrees with one of
 *    the person matched (`collegeRecordsDisagree`);
 *  - he has a school that neither the pro's stints nor the person matched has,
 *    unless his whole birth date is equal to either's;
 *  - the proof is a birth year alone: the year has already ruled out what it
 *    can, so it is left out here.
 * The seasons of the person matched are the pro's, so a first pro year at
 * another school proves nothing; they are given undated, which keeps them from
 * being a "college stint" proof of their own.
 */
function spareProof({ person, records }: Sourced, pro: NbPro, matched: Sourced): ProProof | undefined {
  const { birthDate } = person;
  if (birthDate && pro.birthDate && birthDate !== pro.birthDate) return undefined;
  if (records.some((a) => matched.records.some((b) => collegeRecordsDisagree(a, b)))) return undefined;
  const collegeStints = [...pro.collegeStints, ...matched.person.seasons.map(({ school }) => ({ school }))];
  const his = new Set(collegeStints.map((s) => s.school));
  const sameBirthDate = !!birthDate && (birthDate === pro.birthDate || birthDate === matched.person.birthDate);
  if (!sameBirthDate && person.seasons.some((s) => !his.has(s.school))) return undefined;
  const evidence = proEvidence(person, { ...pro, birthYear: undefined, collegeStints });
  return evidence.kind === "proven" ? evidence.by : undefined;
}

const anyRuledOut = (a: ReadonlyArray<CollegeRecord>, b: ReadonlyArray<CollegeRecord>): boolean =>
  a.some((x) => b.some((y) => collegeEvidence(x, y).kind === "ruled-out"));

/**
 * Every row of every season as people, each with the NB pro he is, if any.
 *
 * A pro goes to a person only when that claim is the one strongest on BOTH
 * sides: one pro to one person, and a tie links nobody (but see
 * `strongestOnPro`). A person who loses to the one matched joins him when his
 * own evidence proves the same pro and disagrees with neither (`spareProof`),
 * and the college rule does not rule out him and another such person.
 *
 * A college id NB holds on a player of the same name is that player (`holders`).
 * He claims no pro but himself, whatever the proof: on a rerun the pro's own
 * stints, written by the first run, would "prove" the separate player that run
 * made. Ids joined to his by the college rule go to him too, unless without his
 * they are matched to a pro.
 */
export function resolveHistory(load: {
  rows: ReadonlyArray<SchoolSeasonRow>;
  bios: ReadonlyArray<BioRow>;
  pros: ReadonlyArray<NbPro>;
  holders?: IdHolders;
}): HistoryResolution {
  const isPro = new Set(load.pros.map((p) => `${p.league}:${p.playerId}`));
  const holdersOf = (records: ReadonlyArray<CollegeRecord>): string[] => [
    ...new Set(
      records.flatMap((r) =>
        (load.holders?.get(`${r.gender}:${r.athleteId}`) ?? [])
          .filter((h) => namesAgree(r.name, h))
          .map((h) => h.playerId),
      ),
    ),
  ];
  const onSomeoneElse = (r: CollegeRecord) =>
    holdersOf([r]).some((playerId) => !isPro.has(`${PRO_LEAGUE_OF[r.gender]}:${playerId}`));
  /** The two parts of a group judged apart: the first is on a player who is no pro. */
  const parts: Array<[held: CollegePerson, rest: CollegePerson]> = [];
  const recordsOf = new Map<CollegePerson, ReadonlyArray<CollegeRecord>>();
  const asPerson = (records: ReadonlyArray<CollegeRecord>): CollegePerson => {
    const person = toPerson(records);
    recordsOf.set(person, records);
    return person;
  };
  for (const group of [
    ...groupBy(collegeRecords(load.rows, load.bios), (r) => `${r.gender}:${normalizePlayerName(r.name)}`).values(),
  ].flatMap(joinNamesakes)) {
    const held = group.filter(onSomeoneElse);
    if (held.length === 0 || held.length === group.length) asPerson(group);
    else parts.push([asPerson(held), asPerson(group.filter((r) => !held.includes(r)))]);
  }
  const people = [...recordsOf.keys()];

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
  const heldElsewhere: HeldElsewhere[] = [];
  for (const person of people) {
    const heldBy = holdersOf(recordsOf.get(person) ?? []);
    for (const pro of prosByName.get(`${PRO_LEAGUE_OF[person.gender]}:${normalizePlayerName(person.name)}`) ?? []) {
      const evidence = proEvidence(person, pro);
      if (evidence.kind === "ruled-out") continue;
      if (evidence.kind === "proven" && heldBy.length > 0 && !heldBy.includes(pro.playerId)) {
        const { athleteIds, name } = person;
        heldElsewhere.push({ athleteIds, name, playerId: pro.playerId, heldBy });
        continue;
      }
      standing.set(person, [...(standing.get(person) ?? []), pro.playerId]);
      if (evidence.kind !== "proven") continue;
      const claim = { person, pro, tier: PRO_PROOFS.indexOf(evidence.by) };
      claimsOfPerson.set(person, [...(claimsOfPerson.get(person) ?? []), claim]);
      claimsOnPro.set(pro.playerId, [...(claimsOnPro.get(pro.playerId) ?? []), claim]);
    }
  }

  const matched = new Map<string, Claim>();
  const losing: Claim[] = [];
  for (const claims of claimsOfPerson.values()) {
    const best = strongest(claims);
    if (best.length > 1) continue;
    const onHisPro = strongestOnPro(claimsOnPro.get(best[0].pro.playerId) ?? []);
    if (onHisPro.length === 1 && onHisPro[0] === best[0]) matched.set(best[0].pro.playerId, best[0]);
    else losing.push(best[0]);
  }
  const records = (person: CollegePerson) => recordsOf.get(person) ?? [];
  const provenSpares = losing.flatMap(({ person, pro }) => {
    const to = matched.get(pro.playerId);
    if (!to) return [];
    const sourced = (p: CollegePerson): Sourced => ({ person: p, records: records(p) });
    const proof = spareProof(sourced(person), pro, sourced(to.person));
    return proof ? [{ person, playerId: pro.playerId, proof }] : [];
  });
  const spares = provenSpares.filter(
    (a) =>
      !provenSpares.some(
        (b) => b !== a && b.playerId === a.playerId && anyRuledOut(records(a.person), records(b.person)),
      ),
  );
  const isSpare = new Set(spares.map((s) => s.person));
  const claimed = new Set([...matched.values()].map((c) => c.person));
  /** The held part of a group whose rest is no pro: one person again. */
  const restOf = new Map(parts.filter(([, rest]) => !claimed.has(rest) && !isSpare.has(rest)));
  const joinedToHeld = new Set(restOf.values());

  const unprovenPros: UnprovenPro[] = [];
  const strayCollegeSeasons: HistoryResolution["strayCollegeSeasons"] = [];
  const resolved = people.flatMap((part): ResolvedPerson[] => {
    if (isSpare.has(part) || joinedToHeld.has(part)) return [];
    const rest = restOf.get(part);
    const person = rest ? toPerson([...records(part), ...records(rest)]) : part;
    const heldBy = holdersOf(records(part));
    const whoever = { ...person, ...(heldBy.length > 0 ? { heldBy } : {}) };
    const playerIds = [...new Set([part, rest].flatMap((p) => (p && standing.get(p)) ?? []))];
    if (playerIds.length === 0) return [whoever];
    const claims = claimsOfPerson.get(part) ?? (rest && claimsOfPerson.get(rest));
    const claim = claims?.find((c) => matched.get(c.pro.playerId) === c);
    if (claim) {
      const { pro, tier } = claim;
      const his = spares.filter((s) => s.playerId === pro.playerId).map((s) => s.person);
      const whole = toPerson([person, ...his].flatMap(records));
      const { seasons, stray } = splitAtPro(whole.seasons, pro);
      if (stray.length > 0) {
        const { gender, athleteIds } = whole;
        strayCollegeSeasons.push({ gender, athleteIds, playerId: pro.playerId, seasons: stray });
      }
      return [{ ...whole, seasons, pro: { playerId: pro.playerId, proof: PRO_PROOFS[tier] } }];
    }
    unprovenPros.push({
      gender: person.gender,
      athleteIds: person.athleteIds,
      playerIds: playerIds.sort(compareIds),
      why: claims ? "contested" : "no proof",
    });
    return [whoever];
  });
  const spareIds = spares
    .map(({ person, playerId, proof }) => ({ gender: person.gender, athleteIds: person.athleteIds, playerId, proof }))
    .sort((a, b) => compareIds(a.athleteIds[0], b.athleteIds[0]));

  const personOfId = new Map(people.flatMap((p) => p.athleteIds.map((id) => [`${PRO_LEAGUE_OF[p.gender]}:${id}`, p])));
  const sharedIdOtherName = load.pros
    .flatMap((pro) =>
      pro.athleteIds.flatMap((athleteId) => {
        const person = personOfId.get(`${pro.league}:${athleteId}`);
        return person && !namesAgree(person.name, pro) && mayBeHim(person, pro)
          ? [{ gender: person.gender, athleteId, playerId: pro.playerId }]
          : [];
      }),
    )
    .sort((a, b) => compareIds(a.athleteId, b.athleteId) || compareIds(a.playerId, b.playerId));
  return { people: resolved, unprovenPros, strayCollegeSeasons, spareIds, heldElsewhere, sharedIdOtherName };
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
  /** `seasons` are the ones to write; `stray` the ones left off a pro (`splitAtPro`). */
  | {
      kind: "linked";
      playerId: string;
      proof: ProProof | CollegeProof;
      seasons: Array<{ label: number; school: string }>;
      stray: Array<{ label: number; school: string }>;
    }
  | { kind: "create" }
  /** The NB players an operator must choose between, in id order. */
  | { kind: "undecided"; candidates: string[] };

/**
 * Who an id NB does not hold is: the pro rule, then the college rule, then
 * create when every namesake is ruled out, else the operator. A pro's own id
 * beats the rule-outs of both rules. A namesake with no facts is never ruled out. Two namesakes proven equally are a question
 * between those two.
 */
export function decideNewPerson(incoming: CollegeRecord, namesakes: ReadonlyArray<Namesake>): NewPersonDecision {
  const person = toPerson([incoming]);
  const standing = namesakes
    .filter((n) => namesAgree(incoming.name, n))
    .map((n) => ({
      playerId: n.playerId,
      career: n.pro,
      pro: n.pro && proEvidence(person, { ...n, ...n.pro }),
      college: (n.college ?? []).map((held) => collegeEvidence(incoming, held)),
    }))
    .filter(
      (n) =>
        (n.pro?.kind === "proven" && n.pro.by === "own id") ||
        (n.pro?.kind !== "ruled-out" && n.college.every((e) => e.kind !== "ruled-out")),
    );
  const link = (to: (typeof standing)[number], proof: ProProof | CollegeProof): NewPersonDecision => ({
    kind: "linked",
    playerId: to.playerId,
    proof,
    ...splitAtPro(person.seasons, to.career ?? {}),
  });
  const ask = (of: ReadonlyArray<{ playerId: string }>): NewPersonDecision => ({
    kind: "undecided",
    candidates: of.map((n) => n.playerId).sort(compareIds),
  });

  for (const proof of PRO_PROOFS) {
    const proven = standing.filter((n) => n.pro?.kind === "proven" && n.pro.by === proof);
    if (proven.length === 1) return link(proven[0], proof);
    if (proven.length > 1) return ask(proven);
  }
  const proven = standing.flatMap((n) => {
    const proofs = n.college.flatMap((e) => (e.kind === "proven" ? [e.by] : []));
    return proofs.length > 0 ? [{ to: n, proof: proofs.sort()[0] }] : [];
  });
  if (proven.length === 1) return link(proven[0].to, proven[0].proof);
  if (proven.length > 1) return ask(proven.map((p) => p.to));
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
