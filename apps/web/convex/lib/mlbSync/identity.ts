/**
 * NEO-677 — roster identity (D8): which incoming MLB people the nightly roster
 * pass may link to an existing NB player, and which go to an operator.
 *
 * `planPlayerLinks` is a port of the one-time pass's `link.mjs` function of the
 * same name (NEO-676). It reads the roster loader's PREVIEW results
 * (`loadRosterPlayers`, `allowCreate: false`) and decides which rows may be
 * sent as an adopt:
 *  - a `would-adopt` / `adopted` row, or a `held` row with exactly one
 *    candidate, targets one NB id;
 *  - an NB id targeted by TWO or more incoming people that night is sent to an
 *    operator, none sent (one NB player cannot be two MLB people). "That
 *    night" is the whole night: the plan phase reads every roster, so the ids
 *    it saw targeted by two people (`nightShared`) reach the apply phase, whose
 *    chunks each see one club's roster only.
 * The pass's `answers` (operator skips, picked adopts) are gone: answers are
 * never stored (invariant 9), so every night starts with none.
 *
 * What the pass left unsaid, D8 says: an ambiguous row (several candidates), and
 * a shared target, become `playerIdentity` suggestions ("same as candidate" /
 * "new player"). `identityDrafts` builds them.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { capIdentityCandidates, type MlbSyncSuggestion } from "../mlbSyncSuggestion";

/** The slice of a `loadRosterPlayers` result row this plan reads. */
export type RosterLinkResult = {
  key: string;
  playerId: Id<"players"> | null;
  status: "created" | "adopted" | "would-create" | "would-adopt" | "held" | "ambiguous";
  /** How an adopt found its player: `mlbamId` means the link already existed. */
  matchedBy?: string;
  candidates?: ReadonlyArray<{ id: Id<"players"> }>;
};

export type LinkPlan = {
  /** One NB id per incoming key; `how` is how the id was found. */
  send: Array<{ key: string; id: Id<"players">; how: "adopt" | "held" }>;
  /** NB ids two or more incoming keys point at: none of those keys is sent. */
  shared: Array<[Id<"players">, string[]]>;
  /** Keys the loader would create a player for. */
  noMatch: string[];
  /**
   * Keys the loader held with one or more candidates (`ambiguous`, or `held`
   * with more than one): each is a question for an operator.
   */
  ambiguous: Array<{ key: string; candidates: Id<"players">[] }>;
  /**
   * Every NB id an incoming person would be newly linked to (adopt or held
   * single), whether sent or not: the plan phase reports these so the night can
   * see an id two clubs' people both aim at. A person already linked by his MLB
   * id is not here: his player is his own.
   */
  targets: Array<{ key: string; id: Id<"players"> }>;
};

export function planPlayerLinks(
  results: ReadonlyArray<RosterLinkResult>,
  /** NB ids the whole night found targeted by two or more people (as `String(id)`). */
  nightShared: ReadonlySet<string> = new Set(),
  /**
   * NEO-679, history run only: NB ids the run's standing tie list names (as
   * `String(id)`). Blocks like `nightShared`, except a person NB already links
   * by his MLB id. The nightly never passes it.
   */
  standingShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const targetOf = new Map<string, { id: Id<"players">; how: "adopt" | "held" }>();
  /** Keys whose person NB already links by MLB id: `standingShared` never blocks these. */
  const linkedById = new Set<string>();
  const ambiguous: LinkPlan["ambiguous"] = [];
  const targets: LinkPlan["targets"] = [];
  for (const r of results) {
    if (r.status === "would-adopt" || r.status === "adopted") {
      if (r.playerId) {
        targetOf.set(r.key, { id: r.playerId, how: "adopt" });
        if (r.matchedBy === "mlbamId") linkedById.add(r.key);
        if (r.matchedBy !== "mlbamId") targets.push({ key: r.key, id: r.playerId });
      }
    } else if (r.status === "held" && r.candidates?.length === 1) {
      targetOf.set(r.key, { id: r.candidates[0].id, how: "held" });
      targets.push({ key: r.key, id: r.candidates[0].id });
    } else if (
      (r.status === "held" || r.status === "ambiguous") &&
      (r.candidates?.length ?? 0) > 0
    ) {
      ambiguous.push({ key: r.key, candidates: (r.candidates ?? []).map((c) => c.id) });
    }
  }
  const byId = new Map<Id<"players">, string[]>();
  for (const [key, t] of targetOf) {
    if (!byId.has(t.id)) byId.set(t.id, []);
    (byId.get(t.id) as string[]).push(key);
  }
  const shared: LinkPlan["shared"] = [];
  const sharedKeys = new Set<string>();
  for (const [id, keys] of byId) {
    const standing = standingShared.has(String(id)) && !linkedById.has(keys[0]);
    if (keys.length < 2 && !nightShared.has(String(id)) && !standing) continue;
    shared.push([id, keys]);
    for (const k of keys) sharedKeys.add(k);
  }
  const send: LinkPlan["send"] = [];
  for (const [key, t] of targetOf) {
    if (sharedKeys.has(key)) continue;
    send.push({ key, id: t.id, how: t.how });
  }
  return {
    send,
    shared,
    noMatch: results.filter((r) => r.status === "would-create").map((r) => r.key),
    ambiguous,
    targets,
  };
}

/** What a draft needs of the incoming person (the roster entry and its team). */
export type IncomingPerson = {
  mlbamId: number;
  mlbName: string;
  mlbBirthDate?: string;
  rosterTeamId?: Id<"teams">;
  /** NEO-678: a manager or a draft pick; absent = a roster entry. */
  source?: "manager" | "coach" | "draft";
};

export type IdentityDraft = Omit<Extract<MlbSyncSuggestion, { kind: "playerIdentity" }>, "updatedAt">;

/**
 * The other thing a held id can raise: the one player holding the MLB id has a
 * birth year MLB contradicts, so the question is the birth date (the existing
 * `playerBirthDate` kind, upserted by target and kind), not who the person is.
 */
export type HolderBirthDateDraft = Omit<
  Extract<MlbSyncSuggestion, { kind: "playerBirthDate" }>,
  "updatedAt"
>;

/**
 * What the database says about a group's incoming MLB id, read by the writer
 * (this module reads nothing). Both maps are keyed by the roster key.
 */
export type IdentityFacts = {
  /** Every player `by_mlbam_id` returns for the incoming id (two is as many as a verdict needs). */
  holders?: ReadonlyMap<string, ReadonlyArray<Id<"players">>>;
  /** The group's candidates that carry an MLB id other than the incoming one. */
  holdsOtherId?: ReadonlyMap<string, ReadonlySet<Id<"players">>>;
  /**
   * Keys whose ONE holder of the incoming id is outside the sport (the writer
   * decides with `playerBelongsToSport`, never from the loader's text).
   */
  holderOutsideSport?: ReadonlySet<string>;
  /**
   * Keys whose ONE holder has a birth year that contradicts the roster row's
   * birth date (an undatable date never contradicts). Independent of
   * `holderOutsideSport`: a key may be in both.
   */
  holderBirthYearContradicts?: ReadonlySet<string>;
};

/**
 * `playerIdentity` drafts for the plan's `shared` and `ambiguous` groups. A row
 * has ONE target player: the lowest id (a stable anchor, not a pick; the other
 * candidates ride along in `otherPlayerIds`, capped), and the operator chooses
 * between them. The reason is what the live rows say (`facts`), the same three
 * `suggestionStillHolds` re-reads:
 *  - two players hold the incoming id: `idHeldTwice`, the holders are the choices;
 *  - one player holds it (the loader found him by his id and refused): he is
 *    outside the sport, a `holderOutsideSport` row on him alone; and/or his
 *    birth year contradicts MLB's, a `playerBirthDate` row on him carrying the
 *    roster row's birth date (the existing kind, upserted by target and kind).
 *    Both facts are read independently, so both rows are raised when both hold.
 *    Either way the person stays counted as held. NEO-989: the loader does not
 *    hold a settled player (`lib/settledBirthDate.ts`) for his birth year, and
 *    `upsertSuggestion` raises no birth date row for him;
 *  - nobody holds it and the only candidate is linked to a different MLB
 *    person: `holdsOtherId`;
 *  - otherwise `nameTie` (nobody holds the incoming id yet).
 * `season` stamps the row. A key the caller has no person for is skipped.
 */
export function identityDrafts(
  plan: LinkPlan,
  incomingByKey: ReadonlyMap<string, IncomingPerson>,
  season: number,
  facts: IdentityFacts = {},
): Array<IdentityDraft | HolderBirthDateDraft> {
  const groups: Array<{ key: string; candidates: Id<"players">[] }> = [
    ...plan.ambiguous,
    ...plan.shared.flatMap(([id, keys]) => keys.map((key) => ({ key, candidates: [id] }))),
  ];
  const out: Array<IdentityDraft | HolderBirthDateDraft> = [];
  for (const g of groups) {
    const person = incomingByKey.get(g.key);
    if (!person || g.candidates.length === 0) continue;
    const holders = facts.holders?.get(g.key) ?? [];
    let reason: IdentityDraft["reason"] = "nameTie";
    let choices: Id<"players">[] = g.candidates;
    if (holders.length >= 2) {
      reason = "idHeldTwice";
      choices = [...holders];
    } else if (holders.length === 1) {
      const holder = holders[0];
      // The two facts are independent: a holder outside the sport whose birth
      // year MLB also contradicts raises both rows.
      if (facts.holderBirthYearContradicts?.has(g.key) && person.mlbBirthDate !== undefined) {
        out.push({
          kind: "playerBirthDate",
          targetId: holder,
          season,
          mlbBirthDate: person.mlbBirthDate,
        });
      }
      if (facts.holderOutsideSport?.has(g.key)) {
        reason = "holderOutsideSport";
        choices = [holder];
      } else {
        continue;
      }
    } else if (
      g.candidates.length === 1 &&
      facts.holdsOtherId?.get(g.key)?.has(g.candidates[0])
    ) {
      reason = "holdsOtherId";
    }
    const sorted = [...choices].sort((a, b) => String(a).localeCompare(String(b)));
    const [target, ...others] = sorted;
    out.push({
      kind: "playerIdentity",
      targetId: target,
      season,
      reason,
      mlbamId: person.mlbamId,
      mlbName: person.mlbName,
      ...(person.mlbBirthDate !== undefined ? { mlbBirthDate: person.mlbBirthDate } : {}),
      otherPlayerIds: capIdentityCandidates(others),
      ...(person.rosterTeamId !== undefined ? { rosterTeamId: person.rosterTeamId } : {}),
      ...(person.source !== undefined ? { source: person.source } : {}),
    });
  }
  return out;
}
