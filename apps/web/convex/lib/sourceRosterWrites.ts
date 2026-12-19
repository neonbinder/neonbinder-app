/**
 * NEO-834 (A2) - the roster and head-coach write paths of the nightly syncs,
 * extracted from `footballSyncWrites.applyRoster` (steps 1-4) and
 * `applyCoaches` so a second source (the basketball night) runs the same rules
 * over its own slots. A behaviour-preserving move: football's two mutations
 * are now thin wrappers that map their rows and call these, and every football,
 * college, MLB and NPB test passes unchanged.
 *
 * What a source supplies is a typed description (`RosterSource`,
 * `CoachSource`): its sport, its person slot, the team slot its loader tests a
 * career against (that is where the NEO-701 "world" fit lives, in
 * `bulkLoad.loadRosterPlayers`, keyed on the team slot and the sport), the
 * slots a row's second id is read in (the id bridge), its `syncSource`, and
 * the two source-specific pure rules (`planLinks`, `planPerson`). What it does
 * not supply: the run flag, the plan wrapper and its error text (each night's
 * own `planOrApply`), the CUT handling (football's), and the stint year.
 * `season` is the stint year exactly as it is to be written (`{S, S}`); a
 * source whose file label is not the stint year converts before it calls.
 *
 * Every read and write happens in the order it did in football's mutation.
 * Nothing here is keyed on a marketplace value; the slots are read from the
 * description.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { loadRosterPlayers, type CandidateDrop } from "../bulkLoad";
import { isBirthDate } from "./birthDate";
import {
  applyBackOrBridge,
  classifyStint,
  type StintClass,
} from "./mlbSync/stints";
import type { LivePlayer, PersonPlan } from "./mlbSync/people";
import type {
  IdentityFacts,
  LinkPlan,
  RosterLinkResult,
} from "./mlbSync/identity";
import { applySeasonSpanBackOrBridge, classifySeasonSpan, type SeasonSpan } from "./collegeSync/seasonSpan";
import { decideCoachIdentity } from "./footballSync/coaches";
import { nflIdentityDrafts, type NflIncomingPerson } from "./footballSync/identity";
import { capIdentityCandidates } from "./mlbSyncSuggestion";
import {
  playerSlotHoldsMany,
  type PlayerSourceSlot,
  type SyncSource,
} from "./sourceSlots";
import {
  linkPlayerSourceId,
  playerIdsBySourceId,
  sourceIdsOfPlayer,
} from "./playerSourceIds";
import { sourceIdAccess, takeNewestIds } from "./newestId";
import { openSourceIdentityKeys } from "../mlbSyncSuggestions";
import {
  bump,
  datableBirthYear,
  raise,
  raiseManagerOverlap,
  rosterNameIsUsable,
  type Counter,
} from "../mlbSyncWrites";
import { sortTeamYears } from "../../lib/players/team-tenure";
import { normalizePlayerName, playerBelongsToSport, sameNamePlayers } from "../players";

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

/**
 * Normalised-name agreement, as `suggestionStillHolds`' `nameDiffers` reads it:
 * the name or an alias. Exported for the college night's bridge (NEO-772),
 * which calls this one rather than keeping a copy.
 */
export function namesAgree(
  incoming: string,
  player: { nameNormalized: string; aliases?: ReadonlyArray<string> },
): boolean {
  let key: string;
  try {
    key = normalizePlayerName(incoming);
  } catch {
    return false;
  }
  if (key === player.nameNormalized) return true;
  return (player.aliases ?? []).some((a) => {
    try {
      return normalizePlayerName(a) === key;
    } catch {
      return false;
    }
  });
}

/** The NB player a loader preview row found by its name or alias alone; `undefined` for any other row. */
export function nameOnlyMatch(r: RosterLinkResult): Id<"players"> | undefined {
  if (r.status === "would-adopt" || r.status === "adopted") {
    return r.matchedBy === "name" || r.matchedBy === "alias" ? (r.playerId ?? undefined) : undefined;
  }
  return r.status === "held" && r.candidates?.length === 1 ? r.candidates[0].id : undefined;
}

/**
 * What the live rows say about each held group's incoming source person, for
 * `nflIdentityDrafts`: `mlbSyncWrites.identityFacts` (727-778) with the
 * person's slot read through `playerSourceIds` in place of `by_mlbam_id`.
 */
export async function sourceIdentityFacts(
  ctx: QueryCtx | MutationCtx,
  link: LinkPlan,
  incoming: ReadonlyMap<string, NflIncomingPerson>,
  sportId: Id<"selectorOptions">,
): Promise<IdentityFacts> {
  const holders = new Map<string, Id<"players">[]>();
  const holdsOtherId = new Map<string, Set<Id<"players">>>();
  const holderOutsideSport = new Set<string>();
  const holderBirthYearContradicts = new Set<string>();
  for (const g of link.ambiguous) {
    const person = incoming.get(g.key);
    if (!person) continue;
    const { slot, value } = person.sourceId;
    const held = await playerIdsBySourceId(ctx, slot, value);
    holders.set(g.key, held);
    if (held.length === 1) {
      const holder = await ctx.db.get(held[0]);
      if (holder) {
        if (!(await playerBelongsToSport(ctx, holder, sportId))) holderOutsideSport.add(g.key);
        const year = datableBirthYear(person.mlbBirthDate);
        if (holder.birthYear !== undefined && year !== undefined && year !== holder.birthYear) {
          holderBirthYearContradicts.add(g.key);
        }
      }
    }
    if (held.length === 0 && g.candidates.length === 1) {
      const other = (await sourceIdsOfPlayer(ctx, g.candidates[0]))[slot];
      // NEO-822: a many-value slot (a CFBD athlete id) never conflicts; he takes the new id too.
      if (!playerSlotHoldsMany(slot) && other !== undefined && other !== value) {
        holdsOtherId.set(g.key, new Set([g.candidates[0]]));
      }
    }
  }
  return { holders, holdsOtherId, holderOutsideSport, holderBirthYearContradicts };
}

// ---------------------------------------------------------------------------
// The source description
// ---------------------------------------------------------------------------

/** What the loader takes as a person's career teams, from its own validator (so a new team slot widens this). */
type LoaderRow = Parameters<typeof loadRosterPlayers>[1]["players"][number];
type LoaderTeamIds = NonNullable<LoaderRow["sourceTeamIds"]>;
/** A team slot whose ids are strings (nflverse codes, npb.jp codes, an ESPN team id as text). */
export type StringTeamSlot = Extract<LoaderTeamIds, { values: ReadonlyArray<string> }>["slot"];

/** What every source says of itself, roster and coach paths alike. */
type SourceBase = {
  /** The NB sport value the loader matches (`FOOTBALL_SYNC_SPORT`), case-insensitively. */
  sport: string;
  /** The NB sport row; throws the source's own "no sport row" error. */
  sportId: (ctx: QueryCtx | MutationCtx) => Promise<Id<"selectorOptions">>;
  /** Stamped on every question the path raises. */
  syncSource: SyncSource;
  /**
   * The link rule over the loader's preview: `planPlayerLinks` with this
   * source's own slot read as "found by his own id" (football: `planNflPlayerLinks`).
   */
  planLinks: (
    results: ReadonlyArray<RosterLinkResult>,
    nightShared: ReadonlySet<string>,
  ) => LinkPlan;
};

export type RosterSource = SourceBase & {
  /** The slot a roster person's own id lives in (football `gsisId`; basketball one slot per league, e.g. `espnNbaAthleteId`, since ESPN ids collide across leagues). */
  rosterSlot: PlayerSourceSlot;
  /** The team slot the loader tests a career against, and the row's `teamCode` is read in (basketball one per league, e.g. `espnNbaTeamId`). */
  teamSlot: StringTeamSlot;
  /**
   * Slots a row's second id (`bridgeId`) is read in, in order, for a person
   * no NB player holds by `rosterSlot` (football: `espnAthleteId`, then
   * `cfbdAthleteId`). The first is also the slot the id is attached in on a
   * created or adopted player, unless `attachBridgeId` is false. Empty: the
   * source has no bridge.
   */
  bridgeSlots: ReadonlyArray<PlayerSourceSlot>;
  /**
   * NEO-835: `false` when `bridgeId` is only a way to find him (basketball: a pro
   * id tried as a college id), so it is never written. Absent: it is attached.
   */
  attachBridgeId?: false;
  /** NEO-835 (D7): the same-name players the loader sets aside (basketball: the other gender's). Absent: none. */
  candidateDrop?: CandidateDrop;
  /**
   * NEO-835: may a player only the name found be linked? `false` turns the match
   * into a question. Absent: every name match the loader accepts links.
   */
  nameMatchMayLink?: (
    ctx: MutationCtx,
    sportId: Id<"selectorOptions">,
    row: SourceRosterRow,
    playerId: Id<"players">,
    season: number,
  ) => Promise<boolean>;
  /** D6 for a person NB already holds: the birth date and name drafts, stamped with this source. */
  planPerson: (
    live: LivePlayer,
    row: { fullName: string; birthDate?: string },
    season: number,
  ) => PersonPlan;
};

export type CoachSource = SourceBase & {
  /** NEO-835: years a season starts before its label. Absent: 0, `{S, S}`; 1 is `{S-1, S}`. */
  span?: SeasonSpan;
  /** The slot a coach's own key lives in (football `nflverseCoach`; basketball one per league, e.g. `espnNbaCoachId`). */
  coachSlot: PlayerSourceSlot;
};

/** A chunk's answer (`footballChunkResultValidator`'s shape; the plan-only fields are set only on a plan). */
export type SourceChunkResult = {
  counts: Record<string, number>;
  consumed: number;
  createdKeys?: string[];
  askedKeys?: string[];
  targets?: Array<{ playerId: Id<"players">; key: string }>;
};

// ---------------------------------------------------------------------------
// Rosters (steps 1-4; step 5, football's CUT, stays in `footballSyncWrites`)
// ---------------------------------------------------------------------------

/** One roster row, whatever its source calls the fields. */
export type SourceRosterRow = {
  /** The value in the source's `rosterSlot` (football: the gsis id). */
  key: string;
  fullName: string;
  birthDate?: string;
  /** The person's id in another source's slot, for the id bridge (football: nflverse's `espn_id`). */
  bridgeId?: string;
};

export type ApplyRosterRowsArgs = {
  plan: boolean;
  /** The stint year, written as `{S, S}`. */
  season: number;
  teamId: Id<"teams">;
  /** The team's id in `teamSlot` (the person's team in the NEO-701 test). */
  teamCode: string;
  loadStartedAt: number;
  rows: ReadonlyArray<SourceRosterRow>;
  plannedKeys?: ReadonlyArray<string>;
  plannedAdoptedKeys?: ReadonlyArray<string>;
  plannedAskedKeys?: ReadonlyArray<string>;
  nightShared?: ReadonlyArray<Id<"players">>;
  /**
   * NEO-817: every person id the source gave for this team tonight, in the
   * `rosterSlot`, as the adapter returns the rows (it drops unnamed or
   * unreadable ones first), before any dedupe or name filter here. Only the
   * nightly sends it (with every chunk of the team); absent (a history run) a
   * changed id is never swapped. See `lib/newestId.ts`.
   */
  fetchedIds?: ReadonlyArray<string>;
  /** NEO-817: the ids among `fetchedIds` that share a normalised name with another one (`tiedIdsOf`), sent with every chunk; never swapped in. */
  tiedIds?: ReadonlyArray<string>;
};

/** One person after step 1: what he does to a career NB already holds (`mlbSyncWrites.CorePlan`). */
type CorePlan = {
  index: number;
  row: SourceRosterRow;
  wire: {
    key: string;
    name: string;
    birthYear?: number;
    birthDate?: string;
    sourceId: { slot: PlayerSourceSlot; value: string };
    sourceTeamIds: LoaderTeamIds;
    stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>;
    candidateDrop?: CandidateDrop;
    decision?: { adopt: Id<"players"> };
  };
  holder: Doc<"players"> | null;
  extend?: { index: number; toYear: number };
  join?: Extract<StintClass, { kind: "extend-back" | "bridge" }>;
  planned?: boolean;
  leftAlone?: boolean;
};

/**
 * One team's roster rows for the season, steps 1-4 of football's `applyRoster`
 * (the port of `mlbSyncWrites.applyRoster` 1090-1245 over `identifyAndLoad`
 * 841-1088 with kind `roster`). The caller owns `planOrApply`; `write` is
 * `!args.plan` there. The result is the chunk answer, with its plan-only fields
 * set when `args.plan`; `counts` is live, so a caller's step 5 bumps it.
 *  1. what each person does to a career NB holds, found by his `rosterSlot`
 *     value; the id bridge: a person no NB player holds by that slot whose
 *     `bridgeId` one NB player holds in a `bridgeSlots` slot, with the names
 *     agreeing, is that player (an adopt decision); the names disagreeing, a
 *     `playerIdentity` question;
 *  2. who he is: the loader's preview, then the link rule (`planLinks`),
 *     questions (`nflIdentityDrafts`), then the write; the `bridgeId` is
 *     attached to the player as a link in the first bridge slot;
 *  3. a season that continues a stint extends it;
 *  4. D6: for a person NB already held by the slot, a birth date that
 *     disagrees and a name NB does not know are questions.
 */
export async function applyRosterRows(
  ctx: MutationCtx,
  source: RosterSource,
  args: ApplyRosterRowsArgs,
): Promise<SourceChunkResult> {
  const write = !args.plan;
  const counts: Counter = {};
  const { season, teamId } = args;
  const sportId = await source.sportId(ctx);

  // 1. What each person does to a career we already hold (read only).
  // NEO-817: decided before the leave-alone below, which an open question on
  // exactly this person would otherwise make permanent. A swapped person is
  // left alone for the rest of the night.
  const swapped = await takeNewestIds(ctx, {
    write,
    sportId,
    fetchedIds: args.fetchedIds,
    ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
    access: sourceIdAccess(source.rosterSlot),
    people: args.rows.map((r) => {
      const birthYear = datableBirthYear(r.birthDate);
      return {
        key: r.key,
        name: r.fullName,
        ...(birthYear !== undefined ? { birthYear } : {}),
        ...(r.bridgeId !== undefined ? { bridgeId: r.bridgeId } : {}),
      };
    }),
    bridgeSlots: source.bridgeSlots,
    teamId,
    season,
    ageSeason: season,
  });
  // A count only (a plan counts what the apply will do); never an id or a name.
  bump(counts, "idsSwapped", swapped.size);
  const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
  const alreadyAdopted = new Set(args.plan ? (args.plannedAdoptedKeys ?? []) : []);
  const askedOpen = await openSourceIdentityKeys(
    ctx,
    source.rosterSlot,
    args.rows.map((r) => r.key),
  );
  if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
  const askedIds: string[] = [];
  const plans: CorePlan[] = [];
  for (const [index, row] of args.rows.entries()) {
    const sourceId: { slot: PlayerSourceSlot; value: string } = { slot: source.rosterSlot, value: row.key };
    const year = datableBirthYear(row.birthDate);
    const wire: CorePlan["wire"] = {
      key: row.key,
      name: row.fullName,
      ...(year !== undefined ? { birthYear: year, birthDate: row.birthDate } : {}),
      sourceId,
      sourceTeamIds: { slot: source.teamSlot, values: [args.teamCode] },
      ...(source.candidateDrop ? { candidateDrop: source.candidateDrop } : {}),
      stints: [{ teamId, fromYear: season, toYear: season }],
    };
    if (swapped.has(row.key) || askedOpen.has(row.key)) {
      plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
      continue;
    }
    const holderIds = await playerIdsBySourceId(ctx, source.rosterSlot, row.key);
    const holder = holderIds.length === 1 ? await ctx.db.get(holderIds[0]) : null;
    const planned = holder === null && alreadyPlanned.has(row.key);
    let extend: CorePlan["extend"];
    let join: CorePlan["join"];
    if (planned) {
      bump(counts, "stintsAdded");
      wire.stints = [];
    } else if (holder) {
      const cls = classifyStint(holder.teamYears ?? [], { teamId, season });
      if (cls.kind === "present") wire.stints = [];
      else if (cls.kind === "extend") {
        wire.stints = [];
        extend = { index: cls.index, toYear: cls.toYear };
      } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
        wire.stints = [];
        join = cls;
      }
    } else if (
      holderIds.length === 0 &&
      row.bridgeId !== undefined &&
      source.bridgeSlots.length > 0
    ) {
      // D5 step 2, the id bridge (the row's second id is a link; this is its one read).
      // NEO-772 (P10): CFBD's athlete id is ESPN's, so the id is also read
      // in the `cfbdAthleteId` slot, for a college player the college night
      // made. One distinct holder is today's rule; two are a question,
      // never the first.
      const heldBySlot = new Map<PlayerSourceSlot, Id<"players">[]>();
      for (const slot of source.bridgeSlots) {
        heldBySlot.set(slot, await playerIdsBySourceId(ctx, slot, row.bridgeId));
      }
      const bridged = [...new Set([...heldBySlot.values()].flat())];
      if (bridged.length >= 2) {
        const sorted = [...bridged].sort((a, b) => String(a).localeCompare(String(b)));
        const outcome = await raise(ctx, counts, {
          kind: "playerIdentity",
          targetId: sorted[0],
          season,
          syncSource: source.syncSource,
          reason: "nameTie",
          sourceId,
          mlbName: row.fullName,
          ...(row.birthDate !== undefined && isBirthDate(row.birthDate)
            ? { mlbBirthDate: row.birthDate }
            : {}),
          otherPlayerIds: capIdentityCandidates(sorted.slice(1)),
          rosterTeamId: teamId,
        });
        if (outcome !== "invalid") askedIds.push(row.key);
        plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
        continue;
      }
      const other = bridged.length === 1 ? await ctx.db.get(bridged[0]) : null;
      // F5 - as MLB's one holder outside the sport (`identityDrafts`): the
      // bridge holder outside this sport is asked about, never adopted. The
      // question is keyed by the id he holds (the bridge id), as MLB's is by
      // the MLB id its holder holds, so it stands while he holds it.
      const outside = other !== null && !(await playerBelongsToSport(ctx, other, sportId));
      if (other && !outside && namesAgree(row.fullName, other)) {
        wire.decision = { adopt: other._id };
      } else if (other) {
        // The slot he is held in: the first bridge slot with a holder (football: ESPN's, else CFBD's).
        const heldSlot: PlayerSourceSlot =
          source.bridgeSlots.find((s) => (heldBySlot.get(s) ?? []).length > 0) ??
          source.bridgeSlots[source.bridgeSlots.length - 1];
        const outcome = await raise(ctx, counts, {
          kind: "playerIdentity",
          targetId: other._id,
          season,
          syncSource: source.syncSource,
          reason: outside ? "holderOutsideSport" : "nameTie",
          sourceId: outside ? { slot: heldSlot, value: row.bridgeId } : sourceId,
          mlbName: row.fullName,
          ...(row.birthDate !== undefined && isBirthDate(row.birthDate)
            ? { mlbBirthDate: row.birthDate }
            : {}),
          otherPlayerIds: [],
          rosterTeamId: teamId,
        });
        if (outcome !== "invalid") askedIds.push(row.key);
        plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
        continue;
      }
    }
    plans.push({
      index,
      row,
      holder,
      ...(extend ? { extend } : {}),
      ...(join ? { join } : {}),
      ...(planned ? { planned } : {}),
      wire,
    });
  }

  // 2. Who is each person? The loader's own preview, then the link rule.
  let consumed = plans.length;
  const createdIds: string[] = [];
  const planTargets: NonNullable<SourceChunkResult["targets"]> = [];
  const toLoad = plans.filter((p) => !p.planned && !p.leftAlone);
  if (toLoad.length > 0) {
    const preview = await loadRosterPlayers(
      ctx,
      { sport: source.sport, loadStartedAt: args.loadStartedAt, players: toLoad.map((p) => p.wire) },
      false,
    );
    if (preview.processed < toLoad.length) consumed = toLoad[preview.processed].index;
    const rowOf = new Map(toLoad.map((p) => [p.wire.key, p.row]));
    const results: RosterLinkResult[] = [];
    for (const r of preview.results) {
      const found = source.nameMatchMayLink ? nameOnlyMatch(r) : undefined;
      const row = rowOf.get(r.key);
      const asked =
        found !== undefined &&
        row !== undefined &&
        !(await source.nameMatchMayLink?.(ctx, sportId, row, found, season));
      results.push(asked ? { key: r.key, playerId: null, status: "ambiguous", candidates: [{ id: found }] } : r);
    }
    const link = source.planLinks(results, new Set((args.nightShared ?? []).map(String)));
    planTargets.push(...link.targets.map((t) => ({ playerId: t.id, key: t.key })));
    const incoming = new Map<string, NflIncomingPerson>(
      toLoad.map((p) => [
        p.wire.key,
        {
          sourceId: p.wire.sourceId,
          mlbName: p.row.fullName,
          ...(p.row.birthDate !== undefined && isBirthDate(p.row.birthDate)
            ? { mlbBirthDate: p.row.birthDate }
            : {}),
          rosterTeamId: teamId,
        },
      ]),
    );
    const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
    for (const draft of nflIdentityDrafts(link, incoming, season, facts, source.syncSource)) {
      const outcome = await raise(ctx, counts, draft);
      if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
        askedIds.push(draft.sourceId.value);
      }
    }

    const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
    const creates = new Set(
      preview.results.filter((r) => r.status === "would-create").map((r) => r.key),
    );
    const sendPlans = toLoad
      .slice(0, preview.processed)
      .filter((p) => creates.has(p.wire.key) || adoptBy.has(p.wire.key));
    bump(counts, "held", preview.processed - sendPlans.length);

    if (sendPlans.length > 0) {
      const written = await loadRosterPlayers(
        ctx,
        {
          sport: source.sport,
          loadStartedAt: args.loadStartedAt,
          players: sendPlans.map((p) => {
            const s = adoptBy.get(p.wire.key);
            return s?.how === "held" ? { ...p.wire, decision: { adopt: s.id } } : p.wire;
          }),
        },
        write,
      );
      const bridgeOf = new Map(sendPlans.map((p) => [p.wire.key, p.row.bridgeId]));
      for (const r of written.results) {
        if (r.status === "created" || r.status === "would-create") {
          bump(counts, "playersCreated");
          createdIds.push(r.key);
        } else if (r.status === "ambiguous" || r.status === "held") {
          bump(counts, "held");
        }
        if (r.filled?.includes("birthDate") && !alreadyAdopted.has(r.key)) {
          bump(counts, "birthDatesFilled");
        }
        // D2: the row's second id is kept as a link on the player (never
        // overwritten, never stolen; that source is never called).
        const bridgeId = bridgeOf.get(r.key);
        if (
          write &&
          bridgeId !== undefined &&
          source.attachBridgeId !== false &&
          source.bridgeSlots.length > 0 &&
          r.playerId !== null &&
          (r.status === "created" || r.status === "adopted")
        ) {
          await linkPlayerSourceId(ctx, r.playerId, source.bridgeSlots[0], bridgeId);
        }
      }
      bump(counts, "stintsAdded", written.summary.stintsAdded);
      if (written.processed < sendPlans.length) consumed = sendPlans[written.processed].index;
    }
  }

  // 3. A season that continues a stint extends it, for the rows consumed.
  for (const p of plans.slice(0, consumed)) {
    if (!p.holder || (!p.join && !p.extend)) continue;
    const fresh = await ctx.db.get(p.holder._id);
    if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId))) continue;
    if (p.join) {
      const joined = applyBackOrBridge(fresh.teamYears ?? [], p.join, { teamId, season });
      if (!joined) continue;
      bump(counts, "stintsExtended");
      if (write) {
        await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(joined), lastUpdated: Date.now() });
      }
      continue;
    }
    const ext = p.extend as NonNullable<CorePlan["extend"]>;
    const career = (fresh.teamYears ?? []).map((s) => ({ ...s }));
    const at = career[ext.index];
    // A playing stint extends only from a playing one.
    if (!at || at.teamId !== teamId || at.toYear !== season - 1 || at.role !== undefined) continue;
    career[ext.index] = { ...at, toYear: ext.toYear };
    bump(counts, "stintsExtended");
    if (write) {
      await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(career), lastUpdated: Date.now() });
    }
  }

  // 4. D6: the people half for a person NB already held by the slot.
  for (const p of plans.slice(0, consumed)) {
    if (!p.holder) continue;
    const live = await ctx.db.get(p.holder._id);
    if (!live) continue;
    const decided = source.planPerson(
      {
        id: live._id,
        nameNormalized: live.nameNormalized,
        ...(live.aliases ? { aliases: live.aliases } : {}),
        ...(live.birthDate !== undefined ? { birthDate: live.birthDate } : {}),
        ...(live.birthYear !== undefined ? { birthYear: live.birthYear } : {}),
      },
      p.row,
      season,
    );
    if (decided.birth.kind === "suggest") await raise(ctx, counts, decided.birth.draft);
    if (decided.name) await raise(ctx, counts, decided.name);
  }

  return {
    counts,
    consumed,
    ...(args.plan ? { createdKeys: createdIds, askedKeys: askedIds, targets: planTargets } : {}),
  };
}

// ---------------------------------------------------------------------------
// Head coaches (D17, D18)
// ---------------------------------------------------------------------------

/** One head coach of a team's season, whatever the source calls the fields. */
export type SourceCoachEntry = {
  /** The value in the source's `coachSlot` (football: the games.csv coach string). */
  key: string;
  /** The name a question shows and the name candidates are found by (football: the same string). */
  name: string;
  /** D18: the first and last week he coached the season; only a source that has them (football) shows them. */
  firstWeek?: number;
  lastWeek?: number;
  games?: number;
};

export type ApplyCoachRowsArgs = {
  plan: boolean;
  season: number;
  teamId: Id<"teams">;
  /** The team's id in the source's team slot (shown in the coach question). */
  teamCode: string;
  loadStartedAt: number;
  entries: ReadonlyArray<SourceCoachEntry>;
  plannedKeys?: ReadonlyArray<string>;
  plannedAskedKeys?: ReadonlyArray<string>;
  /**
   * NEO-817: every coach key the source gave for this team tonight, in the
   * `coachSlot`, as the adapter returns them. Only the nightly sends it; absent
   * (a history run) a changed key is never swapped. See `lib/newestId.ts`.
   */
  fetchedIds?: ReadonlyArray<string>;
  /** NEO-817: the keys among `fetchedIds` that share a normalised name with another one (`tiedIdsOf`), sent with every chunk; never swapped in. */
  tiedIds?: ReadonlyArray<string>;
};

/** What a coach question says of him: his key, the season's team and weeks (D18). */
function coachIncoming(
  source: CoachSource,
  e: SourceCoachEntry,
  teamId: Id<"teams">,
): NflIncomingPerson {
  return {
    sourceId: { slot: source.coachSlot, value: e.key },
    mlbName: e.name,
    source: "manager",
    ...(e.firstWeek !== undefined && e.lastWeek !== undefined
      ? { weeks: { first: e.firstWeek, last: e.lastWeek } }
      : {}),
    rosterTeamId: teamId,
  };
}

/**
 * One team's head coaches for the season (D17, D18). Each coach is decided by
 * `decideCoachIdentity` (slot, then a question for any name candidate, then a
 * create), and his stint is production's manager stint:
 *  - a new stint goes through the loader by his `coachSlot`, as MLB's manager
 *    rows go through it by MLB id (`identifyAndLoad` kind `manager`);
 *  - a season that continues a manager stint extends it (`applyRoster` step 3,
 *    a manager stint only from a manager stint);
 *  - every manager write raises `managerPlayingOverlap` when a playing stint
 *    on that team covers the season (NEO-678), as the source's question;
 *  - nothing closes a coach stint.
 * The caller owns `planOrApply`; the result carries its plan-only fields when
 * `args.plan`.
 */
export async function applyCoachRows(
  ctx: MutationCtx,
  source: CoachSource,
  args: ApplyCoachRowsArgs,
): Promise<SourceChunkResult> {
  const write = !args.plan;
  const counts: Counter = {};
  const { season, teamId } = args;
  const sportId = await source.sportId(ctx);
  const role = "manager" as const;
  const span = source.span ?? 0;
  const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
  // NEO-817: decided before the leave-alone below (an open question on exactly
  // this coach would otherwise make it permanent). A swapped coach is left
  // alone for the rest of the night: his stint already covers the season.
  const swapped = await takeNewestIds(ctx, {
    write,
    sportId,
    fetchedIds: args.fetchedIds,
    ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
    access: sourceIdAccess(source.coachSlot),
    people: args.entries.map((e) => ({ key: e.key, name: e.name })),
    teamId,
    season,
    // The loader's coach stint starts at `season - span` (college basketball: a two-year season).
    ageSeason: season - span,
    ...(source.span !== undefined ? { span: source.span } : {}),
    role,
  });
  // A count only (a plan counts what the apply will do); never an id or a name.
  bump(counts, "idsSwapped", swapped.size);
  const askedOpen = await openSourceIdentityKeys(
    ctx,
    source.coachSlot,
    args.entries.map((e) => e.key),
  );
  if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
  const createdKeys: string[] = [];
  const askedKeys: string[] = [];
  const toLoad: Array<{
    key: string;
    name: string;
    sourceId: { slot: PlayerSourceSlot; value: string };
    stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number; role: "manager" }>;
  }> = [];
  /** What a question about each loaded coach says (`nflIdentityDrafts`). */
  const incoming = new Map<string, NflIncomingPerson>();

  for (const e of args.entries) {
    if (swapped.has(e.key) || askedOpen.has(e.key)) continue;
    const slotHolders = await playerIdsBySourceId(ctx, source.coachSlot, e.key);
    let nameCandidates: Id<"players">[] = [];
    const holdsOtherCoachKey = new Set<Id<"players">>();
    if (slotHolders.length === 0) {
      let key: string | null = null;
      try {
        key = normalizePlayerName(e.name);
      } catch {
        key = null;
      }
      if (key) {
        nameCandidates = (await sameNamePlayers(ctx, key, sportId)).map((p) => p._id);
        for (const id of nameCandidates) {
          const held = (await sourceIdsOfPlayer(ctx, id))[source.coachSlot];
          if (held !== undefined && held !== e.key) holdsOtherCoachKey.add(id);
        }
      }
    }
    const decided = decideCoachIdentity(
      {
        coach: e.key,
        name: e.name,
        team: args.teamCode,
        season,
        ...(e.firstWeek !== undefined ? { firstWeek: e.firstWeek } : {}),
        ...(e.lastWeek !== undefined ? { lastWeek: e.lastWeek } : {}),
        ...(e.games !== undefined ? { games: e.games } : {}),
      },
      { slotHolders, nameCandidates, holdsOtherCoachKey },
      teamId,
      { slot: source.coachSlot, syncSource: source.syncSource },
    );
    const stint = { teamId, fromYear: season - span, toYear: season, role };
    const sourceId = { slot: source.coachSlot, value: e.key };

    if (decided.kind === "ask") {
      const outcome = await raise(ctx, counts, decided.draft);
      if (outcome !== "invalid") askedKeys.push(e.key);
      continue;
    }
    if (decided.kind === "create") {
      if (alreadyPlanned.has(e.key)) {
        bump(counts, "stintsAdded");
        continue;
      }
      if (!rosterNameIsUsable(e.name)) {
        bump(counts, "held");
        continue;
      }
      // F2: no decision, as MLB's manager rows: the loader's own rule decides.
      toLoad.push({ key: e.key, name: e.name, sourceId, stints: [stint] });
      incoming.set(e.key, coachIncoming(source, e, teamId));
      continue;
    }

    // Linked by the slot: what the season does to his career.
    const player = await ctx.db.get(decided.playerId);
    if (!player) continue;
    const cls = classifySeasonSpan(player.teamYears ?? [], { teamId, label: season, role, span });
    if (cls.kind === "present") continue;
    if (cls.kind === "new") {
      toLoad.push({ key: e.key, name: player.name, sourceId, stints: [stint] });
      incoming.set(e.key, coachIncoming(source, e, teamId));
      continue;
    }
    let next: NonNullable<Doc<"players">["teamYears"]> | null = null;
    if (cls.kind === "extend") {
      const career = (player.teamYears ?? []).map((s) => ({ ...s }));
      const at = career[cls.index];
      // A manager stint extends only from a manager stint.
      if (at && at.teamId === teamId && at.toYear === season - 1 && at.role === role) {
        career[cls.index] = { ...at, toYear: cls.toYear };
        next = career;
      }
    } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
      next = applySeasonSpanBackOrBridge(player.teamYears ?? [], cls, { teamId, label: season, role, span });
    }
    if (!next) continue;
    bump(counts, "stintsExtended");
    await raiseManagerOverlap(ctx, counts, player, teamId, season, source.syncSource);
    if (write) {
      await ctx.db.patch(player._id, { teamYears: sortTeamYears(next), lastUpdated: Date.now() });
    }
  }

  let consumed = args.entries.length;
  if (toLoad.length > 0) {
    // F2 - `mlbSyncWrites.identifyAndLoad` (1013-1030): the loader's own
    // preview, then the link rule; a person it holds goes to the operator
    // as a question (`nflIdentityDrafts`) and is not sent.
    const preview = await loadRosterPlayers(
      ctx,
      { sport: source.sport, loadStartedAt: args.loadStartedAt, players: toLoad },
      false,
    );
    // A partial load leaves the rest for the next run (the stint is id-keyed).
    if (preview.processed < toLoad.length) consumed = preview.processed;
    const link = source.planLinks(preview.results, new Set());
    const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
    for (const draft of nflIdentityDrafts(link, incoming, season, facts, source.syncSource)) {
      const outcome = await raise(ctx, counts, draft);
      if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
        askedKeys.push(draft.sourceId.value);
      }
    }
    const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
    const creates = new Set(
      preview.results.filter((r) => r.status === "would-create").map((r) => r.key),
    );
    const sendPlans = toLoad
      .slice(0, preview.processed)
      .filter((p) => creates.has(p.key) || adoptBy.has(p.key));
    bump(counts, "held", preview.processed - sendPlans.length);
    if (sendPlans.length === 0) {
      return { counts, consumed, ...(args.plan ? { createdKeys, askedKeys } : {}) };
    }
    const written = await loadRosterPlayers(
      ctx,
      {
        sport: source.sport,
        loadStartedAt: args.loadStartedAt,
        players: sendPlans.map((p) => {
          const s = adoptBy.get(p.key);
          return s?.how === "held" ? { ...p, decision: { adopt: s.id } } : p;
        }),
      },
      write,
    );
    if (written.processed < sendPlans.length) {
      consumed = Math.min(consumed, toLoad.indexOf(sendPlans[written.processed]));
    }
    for (const r of written.results) {
      if (r.status === "created" || r.status === "would-create") {
        bump(counts, "playersCreated");
        createdKeys.push(r.key);
      } else if (r.status === "ambiguous" || r.status === "held") {
        bump(counts, "held");
      }
      // NEO-678: a manager stint written onto a player NB already held.
      if ((r.status !== "adopted" && r.status !== "would-adopt") || r.playerId === null) continue;
      for (const st of r.stints) {
        if ((st.outcome !== "added" && st.outcome !== "would-add") || st.teamId === undefined) continue;
        const player = await ctx.db.get(r.playerId);
        if (player) await raiseManagerOverlap(ctx, counts, player, st.teamId, season, source.syncSource);
      }
    }
    bump(counts, "stintsAdded", written.summary.stintsAdded);
  }
  return {
    counts,
    consumed,
    ...(args.plan ? { createdKeys, askedKeys } : {}),
  };
}
