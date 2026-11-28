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
 *    operator, none sent (one NB player cannot be two MLB people).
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
  candidates?: ReadonlyArray<{ id: Id<"players"> }>;
};

export type LinkPlan = {
  /** One NB id per incoming key; `how` is how the id was found. */
  send: Array<{ key: string; id: Id<"players">; how: "adopt" | "held" }>;
  /** NB ids two or more incoming keys point at: none of those keys is sent. */
  shared: Array<[Id<"players">, string[]]>;
  /** Keys the loader would create a player for. */
  noMatch: string[];
  /** Keys with several candidates (`ambiguous`, or `held` with more than one). */
  ambiguous: Array<{ key: string; candidates: Id<"players">[] }>;
};

export function planPlayerLinks(results: ReadonlyArray<RosterLinkResult>): LinkPlan {
  const targetOf = new Map<string, { id: Id<"players">; how: "adopt" | "held" }>();
  const ambiguous: LinkPlan["ambiguous"] = [];
  for (const r of results) {
    if (r.status === "would-adopt" || r.status === "adopted") {
      if (r.playerId) targetOf.set(r.key, { id: r.playerId, how: "adopt" });
    } else if (r.status === "held" && r.candidates?.length === 1) {
      targetOf.set(r.key, { id: r.candidates[0].id, how: "held" });
    } else if (
      (r.status === "held" || r.status === "ambiguous") &&
      (r.candidates?.length ?? 0) > 1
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
    if (keys.length < 2) continue;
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
  };
}

/** What a draft needs of the incoming person (the roster entry and its team). */
export type IncomingPerson = {
  mlbamId: number;
  mlbName: string;
  mlbBirthDate?: string;
  rosterTeamId?: Id<"teams">;
};

export type IdentityDraft = Omit<Extract<MlbSyncSuggestion, { kind: "playerIdentity" }>, "updatedAt">;

/**
 * `playerIdentity` drafts for the plan's `shared` and `ambiguous` groups,
 * reason `nameTie` (nobody holds the incoming id yet). A row has ONE target
 * player: the lowest id (a stable anchor, not a pick; the other candidates ride
 * along in `otherPlayerIds`, capped), and the operator chooses between them.
 * `season` stamps the row. A key the caller has no person for is skipped.
 */
export function identityDrafts(
  plan: LinkPlan,
  incomingByKey: ReadonlyMap<string, IncomingPerson>,
  season: number,
): IdentityDraft[] {
  const groups: Array<{ key: string; candidates: Id<"players">[] }> = [
    ...plan.ambiguous,
    ...plan.shared.flatMap(([id, keys]) => keys.map((key) => ({ key, candidates: [id] }))),
  ];
  const out: IdentityDraft[] = [];
  for (const g of groups) {
    const person = incomingByKey.get(g.key);
    if (!person || g.candidates.length === 0) continue;
    const sorted = [...g.candidates].sort((a, b) => String(a).localeCompare(String(b)));
    const [target, ...others] = sorted;
    out.push({
      kind: "playerIdentity",
      targetId: target,
      season,
      reason: "nameTie",
      mlbamId: person.mlbamId,
      mlbName: person.mlbName,
      ...(person.mlbBirthDate !== undefined ? { mlbBirthDate: person.mlbBirthDate } : {}),
      otherPlayerIds: capIdentityCandidates(others),
      ...(person.rosterTeamId !== undefined ? { rosterTeamId: person.rosterTeamId } : {}),
    });
  }
  return out;
}
