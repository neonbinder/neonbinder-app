/**
 * NEO-835 (D1, D2) - the roster write path of the college nights, extracted
 * from `collegeSyncWrites.applyCollegeRoster` so college basketball runs the
 * same rules over its own slots. Football's mutation is a thin wrapper that
 * maps its rows and calls `applyCollegeRows`; every read and write happens in
 * the order it did there.
 *
 * What a source supplies is a typed description (`CollegeRosterSource`): its
 * sport, its slots, its `syncSource`, how many years a season spans and the row
 * the loader is sent (which carries the team slot, and so the career fit the
 * loader tests a same-name player against). What it does not supply: the run
 * flag, the plan wrapper and whether a team creates people; those are the
 * caller's.
 *
 * Two things only college basketball asks for, both off for football: a season
 * that spans two years (`span: 1`), and a caller that has already decided who a
 * new id is (`newPeople: { by: "decision" }`), because a name is too weak a
 * match among 80,000 players.
 *
 * Nothing here is keyed on a marketplace value; the slots are read from the
 * description.
 */
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isCollegeWorldTeam, loadRosterPlayers, readStintTeamFacts, type StintFactCaches } from "../bulkLoad";
import {
  collegeIdentityDrafts,
  decideCollegeBridge,
  planCollegePlayerLinks,
  slotTwinKeys,
  type CollegeBridgeHolder,
  type CollegeIncomingPerson,
  type LinkPlan,
  type RosterLinkResult,
  type TwinAnchorPlayer,
} from "./collegeSync/identity";
import { isBirthDate } from "./birthDate";
import { sameNameRunStart } from "./collegeSync/rows";
import { applySeasonSpanBackOrBridge, type SeasonSpan } from "./collegeSync/seasonSpan";
import {
  applyUndatedFill,
  planCollegeStint,
  planUndatedFill,
  type StintClass,
  type UndatedFill,
} from "./collegeSync/stints";
import { playerIdsBySourceId, sourceIdsOfPlayer } from "./playerSourceIds";
import { namesAgree, nameOnlyMatch, sourceIdentityFacts, type SourceChunkResult } from "./sourceRosterWrites";
import type { PlayerSourceSlot, SyncSource } from "./sourceSlots";
import { openSourceIdentityKeys } from "../mlbSyncSuggestions";
import { bump, raise, type Counter } from "../mlbSyncWrites";
import { sortTeamYears } from "../../lib/players/team-tenure";
import { playerBelongsToSport } from "../players";

/**
 * Who a new id is, decided by the caller before it writes (`decideNewPerson`):
 *  - `linked`: he is this NB player. The season goes on him, and the id too
 *    unless he holds a pro id;
 *  - `create`: he is nobody NB holds, so the loader is told to create him and
 *    looks no further (only where the team creates people);
 *  - `undecided`: an operator chooses between these players.
 */
export const collegeRowDecisionValidator = v.union(
  v.object({ kind: v.literal("linked"), playerId: v.id("players") }),
  v.object({ kind: v.literal("create") }),
  v.object({ kind: v.literal("undecided"), candidates: v.array(v.id("players")) }),
);
export type CollegeRowDecision = Infer<typeof collegeRowDecisionValidator>;

/** One roster row, whatever its source calls the fields. `key` is the value in the source's `rosterSlot`. */
export type CollegeRow = {
  key: string;
  name: string;
  /** ISO, already cleaned. Written only on a created player, and shown on a question. */
  birthDate?: string;
  /** Read only for an id no NB player holds, by a source whose `newPeople` is `decision`. */
  decision?: CollegeRowDecision;
};

/** What the loader is sent for one person. */
type LoaderRow = Parameters<typeof loadRosterPlayers>[1]["players"][number];

/** `TeamCode` is the source's own team id, in whatever type its team slot stores. */
export type CollegeRosterSource<TeamCode> = {
  /** The NB sport value the loader matches, case-insensitively. */
  sport: string;
  /** The NB sport row; throws the source's own "no sport row" error. */
  sportId: (ctx: QueryCtx | MutationCtx) => Promise<Id<"selectorOptions">>;
  /** Stamped on every question the path raises. */
  syncSource: SyncSource;
  /** The slot a roster person's own id lives in. */
  rosterSlot: PlayerSourceSlot;
  /**
   * How an id no NB player holds by `rosterSlot` finds its player.
   *  - `bridge` (football): one NB player holding the same id number in
   *    `bridgeSlot` (`espnAthleteId`: CFBD's athlete id is ESPN's) with the names
   *    agreeing, else the loader's name rule.
   *  - `decision`: the row's `decision`. A row without one still goes through the
   *    loader's name rule, but a name alone never links: a match it finds is a
   *    question. A linked player who holds an id in one of `proSlots` gets the season
   *    only, never a `rosterSlot` id.
   */
  newPeople:
    | { by: "bridge"; bridgeSlot: PlayerSourceSlot }
    | { by: "decision"; proSlots: ReadonlyArray<PlayerSourceSlot> };
  /**
   * NEO-806: the pro slot that marks a player NB found by `rosterSlot` as the
   * anchor of a doubled person (football: `gsisId`). Absent: the source has no
   * twin rule.
   */
  twinAnchorSlot?: PlayerSourceSlot;
  /** Years a season starts before its label: 0 = `{S, S}`, 1 = `{S-1, S}`. */
  span: SeasonSpan;
  /** The counter of people left out because the team creates no one. */
  notCreatedCount: string;
  /** The loader's row: the id in `rosterSlot`, the team in its slot, and the season's stint. */
  loaderRow: (row: CollegeRow, teamCode: TeamCode, teamId: Id<"teams">, season: number) => LoaderRow;
};

export type ApplyCollegeRowsArgs<TeamCode> = {
  plan: boolean;
  /** The season's label: the stint's `toYear`. */
  season: number;
  teamId: Id<"teams">;
  /** The source's id of `teamId` (the person's team in the NEO-701 fit). */
  teamCode: TeamCode;
  /** A person nobody holds is created; otherwise the team only adopts and extends. */
  creates: boolean;
  loadStartedAt: number;
  rows: ReadonlyArray<CollegeRow>;
  plannedKeys?: ReadonlyArray<string>;
  plannedAskedKeys?: ReadonlyArray<string>;
  nightShared?: ReadonlyArray<Id<"players">>;
};

/** He holds an id in a pro slot, so no college id is written on him. */
export async function holdsProId(
  ctx: QueryCtx | MutationCtx,
  playerId: Id<"players">,
  proSlots: ReadonlyArray<PlayerSourceSlot>,
): Promise<boolean> {
  const ids = await sourceIdsOfPlayer(ctx, playerId);
  return proSlots.some((slot) => ids[slot] !== undefined);
}

/** One person after step 1: what he does to a career NB already holds (`footballSyncWrites.CorePlan`). */
type CorePlan = {
  index: number;
  row: CollegeRow;
  wire: LoaderRow;
  holder: Doc<"players"> | null;
  extend?: { index: number; toYear: number };
  join?: Extract<StintClass, { kind: "extend-back" | "bridge" }>;
  /** D16 (P7a): the one undated stint of this team the season dates. */
  fill?: UndatedFill;
  planned?: boolean;
  leftAlone?: boolean;
};

/**
 * NEO-806: read what `slotTwinKeys` needs of the players this chunk's rows
 * reached by the bridge or the source's own slot, and run it. Nothing is read
 * when no row would be created (there is no twin to find).
 */
async function collegeSlotTwinKeys<TeamCode>(
  ctx: MutationCtx,
  source: CollegeRosterSource<TeamCode>,
  results: ReadonlyArray<RosterLinkResult>,
  rows: ReadonlyArray<CorePlan>,
): Promise<Set<string>> {
  const { twinAnchorSlot, rosterSlot } = source;
  if (twinAnchorSlot === undefined) return new Set();
  // A twin is a row the loader would create, or (NEO-822) one it found by name.
  const mayTwin = (r: RosterLinkResult) =>
    r.status === "would-create" ||
    r.status === "held" ||
    ((r.status === "would-adopt" || r.status === "adopted") &&
      r.matchedBy !== "decision" &&
      r.matchedBy !== rosterSlot);
  if (!results.some(mayTwin)) return new Set();
  const players = new Map<Id<"players">, TwinAnchorPlayer>();
  for (const r of results) {
    if ((r.status !== "would-adopt" && r.status !== "adopted") || !r.playerId) continue;
    if (r.matchedBy !== "decision" && r.matchedBy !== rosterSlot) continue;
    if (players.has(r.playerId)) continue;
    const player = await ctx.db.get(r.playerId);
    if (!player) continue;
    players.set(r.playerId, {
      nameNormalized: player.nameNormalized,
      ...(player.aliases ? { aliases: player.aliases } : {}),
      hasNflId: (await sourceIdsOfPlayer(ctx, r.playerId))[twinAnchorSlot] !== undefined,
    });
  }
  return slotTwinKeys(results, new Map(rows.map((p) => [p.wire.key, p.row.name] as const)), players, rosterSlot);
}

/** What a question says of a roster person: his id, his name and the season's team. */
function incomingPerson<TeamCode>(
  source: CollegeRosterSource<TeamCode>,
  row: CollegeRow,
  teamId: Id<"teams">,
): CollegeIncomingPerson {
  return {
    sourceId: { slot: source.rosterSlot, value: row.key },
    mlbName: row.name,
    ...(row.birthDate !== undefined && isBirthDate(row.birthDate) ? { mlbBirthDate: row.birthDate } : {}),
    rosterTeamId: teamId,
  };
}

/** A player only the name found becomes a candidate to ask about, never a link. */
function askNameOnlyMatch(r: RosterLinkResult): RosterLinkResult {
  const id = nameOnlyMatch(r);
  return id === undefined ? r : { key: r.key, playerId: null, status: "ambiguous", candidates: [{ id }] };
}

/**
 * One team's roster rows for the season. The port of
 * `footballSyncWrites.applyRoster` (279-541) over the college rules (D8):
 *  1. what each person does to a career NB holds, found by his `rosterSlot`
 *     value: the D16 fill first (one undated stint of this team gets the
 *     season), else production's `classifyStint` over the source's span; a
 *     person no NB player holds by that slot is found the way `newPeople` says:
 *     the id bridge (one NB player holding the id in `bridgeSlot`, with the names
 *     agreeing, is that player; the names disagreeing or a holder outside the
 *     sport is a `playerIdentity` question), or the caller's decision;
 *  2. who he is: the loader's preview (the NEO-701 fit in the college world),
 *     then the link rule (`planCollegePlayerLinks`), questions
 *     (`collegeIdentityDrafts`), then the write. A person nobody holds is
 *     CREATED only when `creates`; another team only adopts and extends;
 *  3. a season that continues a stint extends it, and a player the loader
 *     adopted in this chunk (bridge or name) whose one undated stint of this
 *     team is still undated gets it dated (D16, P7b: the loader counts an
 *     undated stint as present, so it adds nothing for him). With a two-year
 *     span the loader also counts a stint that only touches the season as
 *     present, so the adopted player's stint is extended here too.
 *
 * Two new ids that reach one NB player are a shared target, as in every night:
 * neither is linked and each becomes a question on him, whether the two are in
 * this call or (`nightShared`) elsewhere in the night.
 * The caller owns `planOrApply`; the result carries its plan-only fields when
 * `args.plan`.
 */
export async function applyCollegeRows<TeamCode>(
  ctx: MutationCtx,
  source: CollegeRosterSource<TeamCode>,
  args: ApplyCollegeRowsArgs<TeamCode>,
): Promise<SourceChunkResult> {
  const write = !args.plan;
  const counts: Counter = {};
  const { season, teamId } = args;
  const { rosterSlot, span } = source;
  const sportId = await source.sportId(ctx);

  // 1. What each person does to a career we already hold (read only).
  const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
  const askedOpen = await openSourceIdentityKeys(
    ctx,
    rosterSlot,
    args.rows.map((r) => r.key),
  );
  if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
  const askedIds: string[] = [];
  const plans: CorePlan[] = [];
  for (const [index, row] of args.rows.entries()) {
    const wire = source.loaderRow(row, args.teamCode, teamId, season);
    if (askedOpen.has(row.key)) {
      plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
      continue;
    }
    const holderIds = await playerIdsBySourceId(ctx, rosterSlot, row.key);
    const holder = holderIds.length === 1 ? await ctx.db.get(holderIds[0]) : null;
    const planned = holder === null && alreadyPlanned.has(row.key);
    let extend: CorePlan["extend"];
    let join: CorePlan["join"];
    let fill: CorePlan["fill"];
    if (planned) {
      bump(counts, "stintsAdded");
      wire.stints = [];
    } else if (holder) {
      // The season only (there is no people pass): his birth is not the file's to say.
      delete wire.birthYear;
      delete wire.birthDate;
      const cls = planCollegeStint(holder.teamYears ?? [], teamId, season, span);
      if (cls.kind === "fill") {
        wire.stints = [];
        fill = cls;
      } else if (cls.kind === "present") wire.stints = [];
      else if (cls.kind === "extend") {
        wire.stints = [];
        extend = { index: cls.index, toYear: cls.toYear };
      } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
        wire.stints = [];
        join = cls;
      }
    } else if (holderIds.length === 0 && source.newPeople.by === "decision") {
      const { decision } = row;
      if (decision?.kind === "undecided") {
        // Production's question for a name several NB players answer to.
        const tie: LinkPlan = {
          send: [],
          shared: [],
          noMatch: [],
          ambiguous: [{ key: row.key, candidates: decision.candidates }],
          targets: [],
        };
        for (const draft of collegeIdentityDrafts(
          tie,
          new Map([[row.key, incomingPerson(source, row, teamId)]]),
          season,
          {},
          source.syncSource,
        )) {
          if ((await raise(ctx, counts, draft)) !== "invalid") askedIds.push(row.key);
        }
        plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
        continue;
      }
      if (decision?.kind === "create") wire.decision = { create: true };
      if (decision?.kind === "linked") {
        // The decision was read before this write, so the player is checked again:
        // one that is gone or renamed since leaves the row for the next night.
        const player = await ctx.db.get(decision.playerId);
        if (!player || !(await playerBelongsToSport(ctx, player, sportId)) || !namesAgree(row.name, player)) {
          bump(counts, "held");
          plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
          continue;
        }
        wire.decision = { adopt: player._id };
        // The season only: nothing the row says of his birth is written on him.
        delete wire.birthYear;
        delete wire.birthDate;
        if (await holdsProId(ctx, player._id, source.newPeople.proSlots)) delete wire.sourceId;
      }
    } else if (holderIds.length === 0 && source.newPeople.by === "bridge") {
      // D8 step 2, the id bridge (the pro slot's id is a link; this is its one read).
      const { bridgeSlot } = source.newPeople;
      const bridgeHolders = await playerIdsBySourceId(ctx, bridgeSlot, row.key);
      const holders: CollegeBridgeHolder[] = [];
      for (const id of bridgeHolders) {
        const other = await ctx.db.get(id);
        if (!other) continue;
        holders.push({
          id: other._id,
          nameNormalized: other.nameNormalized,
          ...(other.aliases ? { aliases: other.aliases } : {}),
          outsideFootball: !(await playerBelongsToSport(ctx, other, sportId)),
        });
      }
      const bridge = decideCollegeBridge({
        row: { cfbdId: row.key, name: row.name },
        holders,
        season,
        teamId,
        source: { syncSource: source.syncSource, rosterSlot, bridgeSlot },
      });
      if (bridge.kind === "adopt") {
        wire.decision = { adopt: bridge.playerId };
      } else if (bridge.kind === "ask") {
        const outcome = await raise(ctx, counts, bridge.draft);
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
      ...(fill ? { fill } : {}),
      ...(planned ? { planned } : {}),
      wire,
    });
  }

  // 2. Who is each person? The loader's own preview, then the link rule.
  let consumed = plans.length;
  const createdIds: string[] = [];
  const planTargets: NonNullable<SourceChunkResult["targets"]> = [];
  /** NB players the loader adopted in this chunk (not found by the slot): D16 (b) dates their undated stint. */
  const adoptedNow: Id<"players">[] = [];
  const toLoad = plans.filter((p) => !p.planned && !p.leftAlone);
  if (toLoad.length > 0) {
    const preview = await loadRosterPlayers(
      ctx,
      { sport: source.sport, loadStartedAt: args.loadStartedAt, players: toLoad.map((p) => p.wire) },
      false,
    );
    // NEO-806: the loader's own budget may stop inside a run of one name; the call
    // then stops before the run, so a twin is never planned apart from its anchor.
    const processed =
      preview.processed < toLoad.length
        ? sameNameRunStart(toLoad, (p) => p.row.name, preview.processed)
        : preview.processed;
    if (processed < toLoad.length) consumed = toLoad[processed].index;
    const loadedKeys = new Set(toLoad.slice(0, processed).map((p) => p.wire.key));
    const previewResults = preview.results
      .filter((r) => loadedKeys.has(r.key))
      .map((r) => (source.newPeople.by === "decision" ? askNameOnlyMatch(r) : r));
    // NEO-806: a row the loader would create that is the name twin of the one
    // pro-id row of this run is left out entirely (see `slotTwinKeys`).
    const twinKeys = await collegeSlotTwinKeys(ctx, source, previewResults, toLoad);
    const results = previewResults.filter((r) => !twinKeys.has(r.key));
    const link = planCollegePlayerLinks(
      results,
      new Set((args.nightShared ?? []).map(String)),
      new Set(),
      rosterSlot,
    );
    planTargets.push(...link.targets.map((t) => ({ playerId: t.id, key: t.key })));
    const incoming = new Map<string, CollegeIncomingPerson>(
      toLoad.map((p) => [p.wire.key, incomingPerson(source, p.row, teamId)]),
    );
    const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
    for (const draft of collegeIdentityDrafts(link, incoming, season, facts, source.syncSource)) {
      const outcome = await raise(ctx, counts, draft);
      if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
        askedIds.push(draft.sourceId.value);
      }
    }

    const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
    const creates = new Set(
      results.filter((r) => r.status === "would-create").map((r) => r.key),
    );
    // A team that creates no one (D8 step 4): only an adopt is sent.
    const sendPlans = toLoad
      .slice(0, processed)
      .filter((p) => (args.creates && creates.has(p.wire.key)) || adoptBy.has(p.wire.key));
    const notCreated = toLoad
      .slice(0, processed)
      .filter((p) => !args.creates && creates.has(p.wire.key)).length;
    bump(counts, source.notCreatedCount, notCreated);
    bump(counts, "held", processed - sendPlans.length - notCreated);

    // Risk 1 (build plan §7): how many adopts were by name, and how many of
    // those onto a player with no college stint. Read before the write.
    const byNameIds = new Set<Id<"players">>();
    for (const r of results) {
      if (
        (r.status === "would-adopt" || r.status === "adopted") &&
        (r.matchedBy === "name" || r.matchedBy === "alias") &&
        r.playerId &&
        adoptBy.has(r.key)
      ) {
        byNameIds.add(r.playerId);
      }
    }
    for (const s of link.send) if (s.how === "held") byNameIds.add(s.id);
    if (byNameIds.size > 0) {
      const caches: StintFactCaches = { teams: new Map(), leagueLevels: new Map() };
      for (const id of byNameIds) {
        bump(counts, "adoptedByName");
        const player = await ctx.db.get(id);
        if (!player) continue;
        const teamFacts = await readStintTeamFacts(ctx, player, sportId, caches, () => undefined);
        if (!teamFacts.some((f) => isCollegeWorldTeam(f))) bump(counts, "adoptedByNameNoCollegeStint");
      }
    }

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
      const holderOf = new Map(sendPlans.map((p) => [p.wire.key, p.holder] as const));
      for (const r of written.results) {
        if (r.status === "created" || r.status === "would-create") {
          bump(counts, "playersCreated");
          createdIds.push(r.key);
        } else if (r.status === "ambiguous" || r.status === "held") {
          bump(counts, "held");
        } else if (
          (r.status === "adopted" || r.status === "would-adopt") &&
          r.playerId !== null &&
          holderOf.get(r.key) === null
        ) {
          adoptedNow.push(r.playerId);
        }
      }
      bump(counts, "stintsAdded", written.summary.stintsAdded);
      if (written.processed < sendPlans.length) consumed = sendPlans[written.processed].index;
    }
  }

  // 3. A season that continues a stint extends it (and D16's fill dates an
  // undated one), for the rows consumed.
  for (const p of plans.slice(0, consumed)) {
    if (!p.holder || (!p.join && !p.extend && !p.fill)) continue;
    const fresh = await ctx.db.get(p.holder._id);
    if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId))) continue;
    if (p.fill) {
      const filled = applyUndatedFill(fresh.teamYears ?? [], p.fill, { teamId });
      if (!filled) continue;
      bump(counts, "stintsExtended");
      bump(counts, "undatedStintsFilled");
      if (write) {
        await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(filled), lastUpdated: Date.now() });
      }
      continue;
    }
    if (p.join) {
      const joined = applySeasonSpanBackOrBridge(fresh.teamYears ?? [], p.join, { teamId, label: season, span });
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

  // D16 (b), P7b: a player adopted in this chunk by the bridge, a name or a decision.
  for (const id of adoptedNow) {
    const fresh = await ctx.db.get(id);
    if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId))) continue;
    const career = fresh.teamYears ?? [];
    // One-year seasons: the loader adds a season that only touches a stint, so
    // all that is left to do is the fill. Two-year seasons overlap it.
    const change =
      span === 0 ? planUndatedFill(career, { teamId, season }) : planCollegeStint(career, teamId, season, span);
    if (!change) continue;
    const next =
      change.kind === "fill"
        ? applyUndatedFill(career, change, { teamId })
        : change.kind === "extend"
          ? career.map((s, i) => (i === change.index ? { ...s, toYear: change.toYear } : s))
          : applySeasonSpanBackOrBridge(career, change, { teamId, label: season, span });
    if (!next) continue;
    bump(counts, "stintsExtended");
    if (change.kind === "fill") bump(counts, "undatedStintsFilled");
    if (write) {
      await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(next), lastUpdated: Date.now() });
    }
  }

  return {
    counts,
    consumed,
    ...(args.plan ? { createdKeys: createdIds, askedKeys: askedIds, targets: planTargets } : {}),
  };
}
