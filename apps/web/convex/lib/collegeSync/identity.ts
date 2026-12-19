/**
 * NEO-772 (C3) — college player identity, pure (D8): which incoming CFBD
 * people the night may link to an existing NB player, and which go to an
 * operator as a `playerIdentity` question.
 *
 * The steps, in order (D8): (1) the `cfbdAthleteId` slot; (2) the id bridge
 * (CFBD's athlete id is ESPN's, so it may equal an NB player's
 * `espnAthleteId`), which adopts only when the names agree; (3) name or alias
 * with the NEO-701 fit in the college world, which lives in the loader
 * (`bulkLoad.ts` `collegeStintsFitCareer`; the row asks for it with
 * `sourceTeamIds`, see `collegeLoaderRow`). A same-name player who already holds
 * a CFBD id is a candidate like any other (NEO-822: a player may hold several
 * CFBD ids): he fits the school and takes the second id, or he does not fit and
 * the person is asked about; (4) no candidate: create, FBS and FCS only
 * (`classification.ts`).
 *
 * This file holds the two pure halves around the loader:
 *  - `planCollegePlayerLinks` is `planNflPlayerLinks`
 *    (`lib/footballSync/identity.ts` 45-53) over the football loader's preview
 *    rows: a row the loader found by the `cfbdAthleteId` slot is "already
 *    linked by id", and a `held` row with exactly one candidate becomes an
 *    adopt (CFBD has no birth year, so a lone fitting candidate is `held`
 *    with birthYearCheck "incoming-undated"; the NFL does the same with a
 *    missing birth date). Several candidates stay ambiguous: a question.
 *  - `collegeIdentityDrafts` is `nflIdentityDrafts` (identity.ts 71-103), its
 *    drafts stamped `syncSource: "cfbd"` instead of "nflverse".
 *  - `decideCollegeBridge` is step 2, the port of the bridge in
 *    `footballSyncWrites.applyRoster` (346-376): one NB holder of the id in
 *    `espnAthleteId`, adopted when `namesAgree` and he is in football, else a
 *    `playerIdentity` question (the F5 shape: holder outside football is
 *    `holderOutsideSport`, keyed by the id he holds; a name that disagrees is
 *    `nameTie`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import type { PlayerSourceSlot, SyncSource } from "../sourceSlots";
import { namesAgree } from "../../footballSyncWrites";
import { planPlayerLinks } from "../mlbSync/identity";
import {
  nflIdentityDrafts,
  type HolderBirthDateDraft,
  type IdentityDraft,
  type IdentityFacts,
  type LinkPlan,
  type NflIncomingPerson,
  type RosterLinkResult,
} from "../footballSync/identity";

export type { HolderBirthDateDraft, IdentityDraft, IdentityFacts, LinkPlan, RosterLinkResult };

export const CFBD_SOURCE: SyncSource = "cfbd";

/** The slot a college roster person's own id lives in: `matchedBy` on a loader row found by it. */
export const COLLEGE_ROSTER_SLOT = "cfbdAthleteId" satisfies PlayerSourceSlot;

/**
 * The NB player one preview row aims at, as `planPlayerLinks` reads it
 * (mlbSync/identity.ts 83-95): an adopt with a player, or a `held` row with
 * exactly one candidate. `undefined` for every other row.
 */
function aimOf(r: RosterLinkResult): Id<"players"> | undefined {
  if (r.status === "would-adopt" || r.status === "adopted") return r.playerId ?? undefined;
  if (r.status === "held" && r.candidates?.length === 1) return r.candidates[0].id;
  return undefined;
}

/**
 * NEO-806 (Jason, 2026-12-12: "the people that have duplicates; they should
 * just match to the ones with the NFL ids. Since we are just tracking stints
 * for the purpose of matching to cards I wouldn't expect updates to happen for
 * a player that is already in the nfl"): CFBD sometimes lists one person twice
 * on a team and season under two athlete ids. When two or more rows of one run
 * aim at the same NB player and EXACTLY ONE of them got there through the NFL
 * id bridge, the other rows reached him by name and are the same person. They
 * are returned here so the plan leaves them out: no question, no create, no
 * write (the bridged row writes the player's cfbd id slot and the stint).
 *
 * The bridge is the only thing that gives a college row a `decision`, so
 * `matchedBy === "decision"` is the bridge. Any other mix (two name matches,
 * two bridges, a row already linked by the slot) is not a twin group: its rows
 * stay a shared target for the operator, except a slot-linked row, which is
 * settled (NEO-846, `planCollegePlayerLinks`).
 */
function bridgeTwinKeys(results: ReadonlyArray<RosterLinkResult>, rosterSlot: PlayerSourceSlot): Set<string> {
  const byTarget = new Map<Id<"players">, RosterLinkResult[]>();
  for (const r of results) {
    const id = aimOf(r);
    if (id === undefined) continue;
    const rows = byTarget.get(id);
    if (rows) rows.push(r);
    else byTarget.set(id, [r]);
  }
  const twins = new Set<string>();
  for (const rows of byTarget.values()) {
    if (rows.length < 2) continue;
    const bridged = rows.filter((r) => r.matchedBy === "decision");
    if (bridged.length !== 1) continue;
    const others = rows.filter((r) => r.matchedBy !== "decision");
    if (others.some((r) => r.matchedBy === rosterSlot)) continue;
    for (const r of others) twins.add(r.key);
  }
  return twins;
}

/** An NB player one of the run's rows reached by the bridge or the slot, as the twin rule reads him. */
export type TwinAnchorPlayer = {
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  /** He holds a `gsisId` (an NFL id). Only read for a row found by the cfbd slot. */
  hasNflId: boolean;
};

/**
 * NEO-806, later nights (Jason, 2026-12-12: "the people that have
 * duplicates; they should just match to the ones with the NFL ids. Since we
 * are just tracking stints for the purpose of matching to cards I wouldn't
 * expect updates to happen for a player that is already in the nfl"). After
 * the first night the bridged row's cfbd id sits in the player's slot, so the
 * row is found by the slot. Before NEO-822 the loader set that player aside
 * as a name candidate for the twin, so the twin would be created as a second
 * player. Now he stays a candidate (a player may hold several CFBD ids), so the
 * twin finds him by name: the loader would adopt him, or hold the row on him.
 * Such a row is a twin too, and stays silent as before: no question, no second
 * id, no player.
 *
 * The anchor is the ONE row of the run that reached NB player P through the
 * bridge (`matchedBy === "decision"`), or through the cfbd slot when P holds
 * an NFL id. A twin is another row of the run (same team and season) the
 * loader would CREATE whose name `namesAgree` with exactly one anchor player,
 * or (NEO-822) one the loader found by name on the anchor player himself
 * (`aimOf` is an anchor, `matchedBy` is neither the slot nor the bridge).
 * Nothing is raised or written for a twin. No anchor, a player without an NFL
 * id, two anchors on one player, a name that fits two anchors or none, and a
 * row the loader matched to someone else (its status is not `would-create`)
 * all stay as they were.
 *
 * `nameOf` maps a row key to its CFBD name; `players` holds each player a row
 * aims at through the bridge or the slot (`aimOf`).
 */
export function slotTwinKeys(
  results: ReadonlyArray<RosterLinkResult>,
  nameOf: ReadonlyMap<string, string>,
  players: ReadonlyMap<Id<"players">, TwinAnchorPlayer>,
  rosterSlot: PlayerSourceSlot = COLLEGE_ROSTER_SLOT,
): Set<string> {
  const anchorRows = new Map<Id<"players">, number>();
  for (const r of results) {
    const id = aimOf(r);
    const player = id === undefined ? undefined : players.get(id);
    if (id === undefined || !player) continue;
    const anchors =
      r.matchedBy === "decision" || (r.matchedBy === rosterSlot && player.hasNflId);
    if (anchors) anchorRows.set(id, (anchorRows.get(id) ?? 0) + 1);
  }
  const anchoredIds = new Set([...anchorRows].filter(([, n]) => n === 1).map(([id]) => id));
  const anchored = [...anchoredIds].map((id) => players.get(id) as TwinAnchorPlayer);
  const twins = new Set<string>();
  if (anchored.length === 0) return twins;
  for (const r of results) {
    const aim = aimOf(r);
    if (
      aim !== undefined &&
      anchoredIds.has(aim) &&
      r.matchedBy !== "decision" &&
      r.matchedBy !== rosterSlot
    ) {
      twins.add(r.key);
      continue;
    }
    if (r.status !== "would-create") continue;
    const name = nameOf.get(r.key);
    if (name === undefined) continue;
    if (anchored.filter((p) => namesAgree(name, p)).length === 1) twins.add(r.key);
  }
  return twins;
}

/**
 * `planPlayerLinks` over the college loader's preview rows, as
 * `planNflPlayerLinks` runs it: a row the loader found by the `cfbdAthleteId`
 * slot (or the caller's own `rosterSlot`) is translated to the "already linked by id" marker `planPlayerLinks`
 * reads (`matchedBy === "mlbamId"`, mlbSync/identity.ts 79); every other
 * `matchedBy` passes through untouched. A row that is the name-found twin of a
 * bridged row (`bridgeTwinKeys`) is left out of the plan altogether. A row found
 * by the slot is always sent, even when another row aims at the same player.
 */
export function planCollegePlayerLinks(
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
  standingShared: ReadonlySet<string> = new Set(),
  rosterSlot: PlayerSourceSlot = COLLEGE_ROSTER_SLOT,
): LinkPlan {
  const twins = bridgeTwinKeys(results, rosterSlot);
  const asMlb = results
    .filter((r) => !twins.has(r.key))
    .map((r) => (r.matchedBy === rosterSlot ? { ...r, matchedBy: "mlbamId" } : r));
  const plan = planPlayerLinks(asMlb, nightShared, standingShared);
  // NEO-846: a player may hold several CFBD ids (NEO-822), so two rows of one
  // roster can both be his by id. A row found by its own id is settled: it is
  // sent, never asked about. Only the rows that reached him another way stay shared.
  const bySlot = new Set(results.filter((r) => r.matchedBy === rosterSlot).map((r) => r.key));
  const shared: LinkPlan["shared"] = [];
  const settled: LinkPlan["send"] = [];
  for (const [id, keys] of plan.shared) {
    for (const key of keys) if (bySlot.has(key)) settled.push({ key, id, how: "adopt" });
    const asked = keys.filter((key) => !bySlot.has(key));
    if (asked.length > 0) shared.push([id, asked]);
  }
  return { ...plan, shared, send: [...plan.send, ...settled] };
}

/** What a draft needs of an incoming college person: `sourceId` is `{ slot: "cfbdAthleteId", value: cfbdId }`. */
export type CollegeIncomingPerson = Omit<NflIncomingPerson, "weeks">;

/** `nflIdentityDrafts`, each draft stamped with the college source (`"cfbd"` unless a caller says otherwise) at birth. */
export function collegeIdentityDrafts(
  plan: LinkPlan,
  incomingByKey: ReadonlyMap<string, CollegeIncomingPerson>,
  season: number,
  facts: IdentityFacts = {},
  syncSource: SyncSource = CFBD_SOURCE,
): Array<IdentityDraft | HolderBirthDateDraft> {
  return nflIdentityDrafts(plan, incomingByKey, season, facts, syncSource);
}

/** An NB player holding `espnAthleteId` = the CFBD id, as the bridge reads him. */
export type CollegeBridgeHolder = {
  id: Id<"players">;
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  /** The writer's `!playerBelongsToSport(ctx, holder, sportId)`: never decided from a text. */
  outsideFootball: boolean;
};

export type CollegeBridgeDecision =
  | { kind: "none" }
  | { kind: "adopt"; playerId: Id<"players"> }
  | { kind: "ask"; draft: IdentityDraft };

const CFBD_BRIDGE = {
  syncSource: CFBD_SOURCE,
  rosterSlot: COLLEGE_ROSTER_SLOT,
  bridgeSlot: "espnAthleteId",
} as const;

/**
 * D8 step 2. The caller runs it only for a person no `cfbdAthleteId` slot
 * holds (`footballSyncWrites` 351: `holderIds.length === 0`) and passes every
 * NB player holding the id in `espnAthleteId` (two is as many as the rule
 * reads). Exactly one holder is the bridge; no holder, or two, is `none` (the
 * NFL pass treats a doubly-held id the same way, and raises its own question).
 */
export function decideCollegeBridge(args: {
  row: { cfbdId: string; name: string };
  holders: ReadonlyArray<CollegeBridgeHolder>;
  season: number;
  teamId: Id<"teams">;
  /** The source's slots and stamp; college football's when absent. */
  source?: { syncSource: SyncSource; rosterSlot: PlayerSourceSlot; bridgeSlot: PlayerSourceSlot };
}): CollegeBridgeDecision {
  const { row, holders, season, teamId, source = CFBD_BRIDGE } = args;
  if (holders.length !== 1) return { kind: "none" };
  const other = holders[0];
  if (!other.outsideFootball && namesAgree(row.name, other)) {
    return { kind: "adopt", playerId: other.id };
  }
  return {
    kind: "ask",
    draft: {
      kind: "playerIdentity",
      targetId: other.id,
      season,
      syncSource: source.syncSource,
      reason: other.outsideFootball ? "holderOutsideSport" : "nameTie",
      sourceId: other.outsideFootball
        ? { slot: source.bridgeSlot, value: row.cfbdId }
        : { slot: source.rosterSlot, value: row.cfbdId },
      mlbName: row.name,
      otherPlayerIds: [],
      rosterTeamId: teamId,
    },
  };
}
