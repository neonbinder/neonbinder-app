/**
 * NEO-848 — a one-off repair: split one college player who holds several CFBD
 * athlete ids that belong to different people.
 *
 * NEO-822 lets a player hold several `cfbdAthleteId` values, because CFBD can
 * give one person several ids. Sometimes the ids really name two or three
 * people. `removeSyncLinks` cannot fix that: it takes every id off. This takes
 * the NAMED ids (and the stints and aliases that go with them) off the player
 * and gives each group to a new player of its own.
 *
 * Driven by a reviewed plan from the CLI (`internalMutation`, no client, no
 * public function). One player per call, one transaction: a throw rolls the
 * whole call back. `apply: false` does every check and returns what would
 * happen, writing nothing. A refusal is a result, not a throw: the reasons
 * come back together, and nothing was written.
 *
 * Armed like the bulk tools (`assertBulkLoadArmed`): `confirm: "BULK_LOAD"`
 * and `ALLOW_BULK_LOAD=true` on the deployment.
 *
 * The new people are created through `loadRosterPlayers` with
 * `decision: { create: true }`, the call `approvePlayerIdentity` makes for "a
 * new player", so the name key, the alias index and the source-id row are
 * written by their usual writers. A same-name player (the original included)
 * neither blocks nor redirects it. The loader takes one id per row and dedupes
 * stints by overlap, so the first id rides the row, the rest are linked with
 * `linkPlayerSourceId`, and the stints are written exactly as the plan gives
 * them (the way `mlbPlayerSplit` writes its moved stints).
 *
 * Untouched on the original: externalIds, hall of fame, country, league,
 * sports, and (unless a `pro` entry takes them) gsisId, espnAthleteId, birth
 * date and birth year. The new people are born with only what the plan gives
 * them.
 *
 * A `pro` entry (at most one) is the NFL man leaving: it takes the original's
 * `gsisId`, `espnAthleteId`, `birthDate` and `birthYear` with its CFBD ids. It
 * is refused unless the original holds both NFL ids and the ESPN value is one
 * of the entry's CFBD ids, and when the original holds any other source slot
 * or any `externalIds`. Without `pro`, an id equal to his `espnAthleteId`
 * stays.
 *
 * `expect` is checked in full on every call (name, CFBD ids, stints, aliases,
 * gsisId, espnAthleteId, birthDate, birthYear; absent means he has none), and a
 * player holding any other source slot or any `externalIds` is refused. A
 * `pro` move is also refused when hall of fame, country, league or career
 * years are set on the original. Aliases are compared by name key: one the
 * original holds today must end up on someone, and none may be invented.
 *
 * In the same transaction the original's open `cfbd` `playerName` and dated
 * `playerBirthDate` questions are deleted (the leaving man may have raised
 * them; the nightly re-raises a true one), and with a `pro` move the
 * `nflverse` ones too; the birth-year question is re-read. `playerIdentity`
 * rows are left alone. A rename of the original refreshes the cards'
 * generated descriptions as `savePlayerFields` does.
 *
 * Cards: `expect.cards` is the reviewed number of `cardPlayerLinks` +
 * `cardSecondaryPlayerLinks` rows on the player (absent = 0). A different
 * count refuses, with the actual count in the result. When it matches the
 * cards stay on the original; no card row is read further or written. The
 * read stops at 1,000 rows, and a player with more is refused.
 */
import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertBulkLoadArmed, boundedAliasList, loadRosterPlayers, rowPlayerName } from "./bulkLoad";
import { refreshDescriptionsAfterRename } from "./cardDescriptionFanOut";
import { clearSuggestion, raiseBirthYearEdit } from "./mlbSyncSuggestions";
import { pageCardPlayerLinksForPlayer } from "./cardPlayerLinks";
import { cardSecondaryPlayerLinkPage } from "./cardSecondaryPlayers";
import {
  MAX_PLAYER_NAME_LENGTH,
  MAX_PLAYER_TEAM_YEARS,
  additionalSportIds,
  normalizePlayerAliasList,
  normalizePlayerName,
  syncPlayerAliases,
  syncPlayerSports,
} from "./players";
import {
  linkPlayerSourceId,
  playerIdsBySourceId,
  sourceIdsOfPlayer,
  unlinkPlayerSourceId,
  unlinkPlayerSourceValue,
} from "./lib/playerSourceIds";
import { planPlayerSplit, type SplitStint } from "./lib/playerSplitPlan";
import { MIN_CAREER_YEAR, maxCareerYear } from "../lib/players/career-years";
import { sortTeamYears } from "../lib/players/team-tenure";
import { stintRoleValidator } from "./lib/stintRole";

/** At most this many new people per call. */
const MAX_NEW_PEOPLE = 3;
/** The most card rows the count reads; a player with more is refused. */
const MAX_CARD_ROWS = 1000;

const stintValidator = v.object({
  teamId: v.id("teams"),
  fromYear: v.optional(v.number()),
  toYear: v.optional(v.number()),
  role: v.optional(stintRoleValidator),
});
/** A new person's stints are playing stints: no `role`, so a manager stint cannot be sent. */
const playingStintValidator = v.object({
  teamId: v.id("teams"),
  fromYear: v.optional(v.number()),
  toYear: v.optional(v.number()),
});

const projectionValidator = v.object({
  name: v.string(),
  aliases: v.array(v.string()),
  cfbdAthleteIds: v.array(v.string()),
  teamYears: v.array(stintValidator),
  /** The NFL ids and birth fields: shown for the original, and for the person who takes them (`pro`). */
  gsisId: v.optional(v.string()),
  espnAthleteId: v.optional(v.string()),
  birthDate: v.optional(v.string()),
  birthYear: v.optional(v.number()),
});
type Projection = Infer<typeof projectionValidator>;

const resultValidator = v.object({
  status: v.union(v.literal("refused"), v.literal("dryRun"), v.literal("applied")),
  /** Why a split was refused; empty otherwise. Nothing was written when it is not empty. */
  reasons: v.array(v.string()),
  /** The card rows (`cardPlayerLinks` + `cardSecondaryPlayerLinks`) on the player; one more than 1,000 means more than 1,000. Absent when the player does not exist. */
  cards: v.optional(v.number()),
  /** The original: his state now and, unless refused, after the split. */
  original: v.optional(
    v.object({
      playerId: v.id("players"),
      before: projectionValidator,
      after: v.optional(projectionValidator),
    }),
  ),
  /** The new people, in the plan's order; `playerId` once applied. Empty when refused. */
  people: v.array(v.object({ playerId: v.optional(v.id("players")), ...projectionValidator.fields })),
});

type Stint = Infer<typeof stintValidator>;

const stintOf = (s: Stint): Stint => ({
  teamId: s.teamId,
  ...(s.fromYear !== undefined ? { fromYear: s.fromYear } : {}),
  ...(s.toYear !== undefined ? { toYear: s.toYear } : {}),
  ...(s.role !== undefined ? { role: s.role } : {}),
});

async function projectionOf(ctx: QueryCtx | MutationCtx, p: Doc<"players">): Promise<Projection> {
  const ids = await sourceIdsOfPlayer(ctx, p._id);
  return {
    name: p.name,
    aliases: p.aliases ?? [],
    cfbdAthleteIds: [...(ids.cfbdAthleteId ?? [])].sort(),
    teamYears: (p.teamYears ?? []).map(stintOf),
    ...(ids.gsisId !== undefined ? { gsisId: ids.gsisId } : {}),
    ...(ids.espnAthleteId !== undefined ? { espnAthleteId: ids.espnAthleteId } : {}),
    ...(p.birthDate !== undefined ? { birthDate: p.birthDate } : {}),
    ...(p.birthYear !== undefined ? { birthYear: p.birthYear } : {}),
  };
}

const refused = (
  reasons: string[],
  original?: { playerId: Id<"players">; before: Projection },
  cards?: number,
) => ({
  status: "refused" as const,
  reasons,
  ...(cards !== undefined ? { cards } : {}),
  ...(original ? { original } : {}),
  people: [],
});

/**
 * Split one player. See the module note for the protocol.
 *
 * `expect` is what the plan was built from: refused when the player's name,
 * CFBD id set, stints (as a multiset) or aliases (as a set) differ, so a rerun
 * after an apply refuses cleanly and never makes a second copy. `keep` is the
 * original's exact end state; his CFBD ids are what is left once the people's
 * are taken. `people` are the 1 to 3 new players.
 *
 * Other rows that name a player and are left pointing at the original (this
 * does not handle them): `selectorOptions.defaultPlayerIds` / `defaultCameoIds`,
 * smart-binder rules naming him (`collectionContainers.rule`, a `player`
 * leaf), `mlbSyncSuggestions` rows that target him or list him as a candidate,
 * and `checklistNameResolutions.players` (scratch). A card's own `playerIds` /
 * `playerLinks` and its cameo list stay pointing at the original too: the
 * card count is what a person reviews.
 */
export const splitPlayer = internalMutation({
  args: {
    confirm: v.literal("BULK_LOAD"),
    /** false = dry run: every check runs, nothing is written. */
    apply: v.boolean(),
    playerId: v.id("players"),
    expect: v.object({
      name: v.string(),
      cfbdIds: v.array(v.string()),
      teamYears: v.array(stintValidator),
      aliases: v.array(v.string()),
      /** The reviewed count of card rows on the player (`cardPlayerLinks` + `cardSecondaryPlayerLinks`). Absent means 0. */
      cards: v.optional(v.number()),
      /** A `pro` move only: the original's NFL ids and birth fields, as reviewed. */
      gsisId: v.optional(v.string()),
      espnAthleteId: v.optional(v.string()),
      birthDate: v.optional(v.string()),
      birthYear: v.optional(v.number()),
    }),
    keep: v.object({
      name: v.string(),
      aliases: v.array(v.string()),
      teamYears: v.array(stintValidator),
    }),
    people: v.array(
      v.object({
        name: v.string(),
        aliases: v.array(v.string()),
        cfbdIds: v.array(v.string()),
        teamYears: v.array(playingStintValidator),
        /**
         * The NFL man (at most one per call): takes the original's `gsisId` and
         * `espnAthleteId` and its `birthDate`/`birthYear` along with its CFBD ids.
         */
        pro: v.optional(v.literal(true)),
      }),
    ),
  },
  returns: resultValidator,
  handler: async (ctx, args) => {
    assertBulkLoadArmed(args.confirm);

    const player = await ctx.db.get(args.playerId);
    if (!player) return refused(["That player does not exist."]);
    const ids = await sourceIdsOfPlayer(ctx, player._id);
    const before = await projectionOf(ctx, player);
    const original = { playerId: player._id, before };

    // ---- the people as the loader will read them (same cleanser, same bounds) ----
    const prelude: string[] = [];
    const people = args.people.map((p, i) => {
      const label = `Person ${i + 1}`;
      let name = p.name.trim();
      let aliases = p.aliases;
      try {
        name = rowPlayerName(p.name, label).name;
      } catch (e) {
        prelude.push(`${label}'s name is unusable: ${e instanceof ConvexError ? String(e.data) : "refused"}`);
      }
      try {
        aliases = normalizePlayerAliasList(boundedAliasList(p.aliases, label), name);
      } catch (e) {
        prelude.push(`${label}'s aliases are unusable: ${e instanceof ConvexError ? String(e.data) : "refused"}`);
      }
      return { ...p, name, aliases };
    });
    const facts = [
      ...(player.isHallOfFame === true ? ["hall of fame"] : []),
      ...(player.country !== undefined ? ["country"] : []),
      ...(player.leagueId !== undefined ? ["league"] : []),
      ...(player.careerYears !== undefined ? ["career years"] : []),
    ];

    // ---- checks that need no read beyond the player -------------------------
    const reasons = planPlayerSplit({
      current: {
        name: player.name,
        aliases: player.aliases ?? [],
        cfbdIds: ids.cfbdAthleteId ?? [],
        teamYears: (player.teamYears ?? []).map(stintOf),
        ...(ids.espnAthleteId !== undefined ? { espnAthleteId: ids.espnAthleteId } : {}),
        ...(ids.gsisId !== undefined ? { gsisId: ids.gsisId } : {}),
        ...(player.birthDate !== undefined ? { birthDate: player.birthDate } : {}),
        ...(player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
        otherSlots: (Object.keys(ids) as string[]).filter(
          (slot) => slot !== "cfbdAthleteId" && slot !== "gsisId" && slot !== "espnAthleteId",
        ),
        hasExternalIds: Object.values(player.externalIds ?? {}).some((x) => x !== undefined),
        factsSet: facts,
      },
      expect: args.expect,
      keep: args.keep,
      people,
      limits: {
        maxPeople: MAX_NEW_PEOPLE,
        maxStints: MAX_PLAYER_TEAM_YEARS,
        minYear: MIN_CAREER_YEAR,
        maxYear: maxCareerYear(),
      },
    });

    reasons.push(...prelude);

    // ---- a moved id held by another player would hold the loader's create ----
    for (const id of new Set(args.people.flatMap((p) => p.cfbdIds))) {
      const holders = await playerIdsBySourceId(ctx, "cfbdAthleteId", id, 3);
      if (holders.some((h) => h !== player._id)) {
        reasons.push(`CFBD id ${id} is also held by another player.`);
      }
    }

    // ---- his sport has a name the loader can find ---------------------------
    const sportName = (await ctx.db.get(player.sportId))?.value?.trim();
    if (!sportName) reasons.push("The player's sport is missing.");

    // ---- teams: they exist, and are in his sport(s) --------------------------
    const homeSport = player.sportId;
    const sports = new Set<Id<"selectorOptions">>([homeSport, ...(await additionalSportIds(ctx, player._id))]);
    const teamIds = new Set<Id<"teams">>();
    for (const s of [
      ...(player.teamYears ?? []),
      ...args.keep.teamYears,
      ...args.people.flatMap((p) => p.teamYears),
    ]) {
      teamIds.add(s.teamId);
    }
    const teams = new Map<Id<"teams">, Doc<"teams"> | null>();
    for (const id of teamIds) teams.set(id, await ctx.db.get(id));
    for (const [id, team] of teams) {
      if (team === null) reasons.push(`Team ${id} does not exist.`);
      else if (!sports.has(team.sportId)) reasons.push(`Team ${id} is outside the player's sport.`);
    }
    args.people.forEach((p, i) => {
      for (const s of p.teamYears) {
        const team = teams.get(s.teamId);
        if (team && team.sportId !== homeSport) {
          reasons.push(`Person ${i + 1} cannot hold a stint at team ${s.teamId}: it is not in the player's own sport.`);
        }
      }
    });

    // ---- the rename, when the original is renamed ----------------------------
    const keepName = args.keep.name.trim();
    const renamed = keepName !== player.name;
    const keepNormalized = normalizePlayerName(keepName);
    if (renamed) {
      if (keepName.length === 0 || keepNormalized.length === 0) {
        reasons.push("The original's new name is empty.");
      } else if (keepName.length > MAX_PLAYER_NAME_LENGTH) {
        reasons.push(`The original's new name is ${keepName.length} characters; the limit is ${MAX_PLAYER_NAME_LENGTH}.`);
      } else if (keepNormalized !== player.nameNormalized) {
        const taken = await ctx.db
          .query("players")
          .withIndex("by_name_normalized_and_sport_id", (q) =>
            q.eq("nameNormalized", keepNormalized).eq("sportId", player.sportId),
          )
          .first();
        if (taken && taken._id !== player._id) {
          reasons.push(`Another player already holds the original's new name (${taken._id}).`);
        }
      }
    }

    // ---- cards: a person has reviewed the count; the cards stay where they are ----
    const primary = await pageCardPlayerLinksForPlayer(ctx, player._id, null, MAX_CARD_ROWS + 1);
    const cameos = await cardSecondaryPlayerLinkPage(ctx, player._id, null, MAX_CARD_ROWS + 1);
    const cards = primary.cardIds.length + cameos.length;
    if (!primary.isDone && primary.cardIds.length <= MAX_CARD_ROWS) {
      // A page that ends early under the cap is not a count to trust.
      reasons.push("The card rows could not be counted in one read. Nothing was changed.");
    } else if (cards > MAX_CARD_ROWS) {
      reasons.push(`More than ${MAX_CARD_ROWS} card rows point at this player; a split reads no more than that.`);
    } else if (cards !== (args.expect.cards ?? 0)) {
      reasons.push(
        `${cards} card rows point at this player; the plan expects ${args.expect.cards ?? 0}. Which man a card shows is a person's call.`,
      );
    }

    if (reasons.length > 0) return refused(reasons, original, cards);

    // ---- the plan, as it will read ------------------------------------------
    const movedIds = new Set(args.people.flatMap((p) => p.cfbdIds));
    const keptCfbd = (ids.cfbdAthleteId ?? []).filter((id) => !movedIds.has(id)).sort();
    const keepAliases = normalizePlayerAliasList(args.keep.aliases, keepName);
    const keepStints = sortTeamYears(args.keep.teamYears.map(stintOf));
    const proLeaves = args.people.some((p) => p.pro === true);
    const projectedOriginal: Projection = {
      name: keepName,
      aliases: keepAliases,
      cfbdAthleteIds: keptCfbd,
      teamYears: keepStints,
      // A pro move takes the NFL ids and the birth fields off him.
      ...(!proLeaves && ids.gsisId !== undefined ? { gsisId: ids.gsisId } : {}),
      ...(!proLeaves && ids.espnAthleteId !== undefined ? { espnAthleteId: ids.espnAthleteId } : {}),
      ...(!proLeaves && player.birthDate !== undefined ? { birthDate: player.birthDate } : {}),
      ...(!proLeaves && player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
    };
    const projectedPeople: Projection[] = people.map((p) => ({
      name: p.name,
      aliases: p.aliases,
      cfbdAthleteIds: [...p.cfbdIds].sort(),
      teamYears: sortTeamYears(p.teamYears.map(stintOf)),
      ...(p.pro === true && ids.gsisId !== undefined ? { gsisId: ids.gsisId } : {}),
      ...(p.pro === true && ids.espnAthleteId !== undefined ? { espnAthleteId: ids.espnAthleteId } : {}),
      ...(p.pro === true && player.birthDate !== undefined ? { birthDate: player.birthDate } : {}),
      ...(p.pro === true && player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
    }));

    if (!args.apply) {
      return {
        status: "dryRun" as const,
        reasons: [],
        cards,
        original: { ...original, after: projectedOriginal },
        people: projectedPeople,
      };
    }

    // ---- writes: the original first, so it lets go of the ids ----------------
    for (const id of movedIds) {
      const gone = await unlinkPlayerSourceValue(ctx, player._id, "cfbdAthleteId", id);
      if (gone !== 1) throw new ConvexError(`CFBD id ${id} could not be taken off the player. Nothing was changed.`);
    }
    if (proLeaves) {
      await unlinkPlayerSourceId(ctx, player._id, "gsisId");
      await unlinkPlayerSourceId(ctx, player._id, "espnAthleteId");
    }
    // The rename and the alias list go through the writers `savePlayerFields` uses.
    await syncPlayerAliases(ctx, { playerId: player._id, aliases: keepAliases });
    await ctx.db.patch(player._id, {
      ...(renamed ? { name: keepName, nameNormalized: keepNormalized } : {}),
      aliases: keepAliases.length > 0 ? keepAliases : undefined,
      teamYears: keepStints,
      ...(proLeaves ? { birthDate: undefined, birthYear: undefined } : {}),
      lastUpdated: Date.now(),
    });
    // The cards that carry him follow a rename, as in `savePlayerFields`.
    if (renamed) {
      await refreshDescriptionsAfterRename(
        ctx,
        { kind: "player", playerId: player._id, before: { name: player.name } },
        { inline: true },
      );
    }
    if (renamed && keepNormalized !== player.nameNormalized) {
      await syncPlayerSports(ctx, player._id, await additionalSportIds(ctx, player._id));
    }
    // Questions the leaving man's data raised: the nightly re-raises a true one. The
    // `playerIdentity` rows are left alone.
    for (const source of proLeaves ? (["cfbd", "nflverse"] as const) : (["cfbd"] as const)) {
      await clearSuggestion(ctx, player._id, "playerName", undefined, source);
      await clearSuggestion(ctx, player._id, "playerBirthDate", undefined, source);
    }
    await raiseBirthYearEdit(ctx, player._id);

    // ---- writes: each new person, the way `approvePlayerIdentity` makes one --
    const sport = sportName;
    if (!sport) throw new ConvexError("That player's sport is missing. Nothing was changed.");
    const createdIds: Id<"players">[] = [];
    for (let i = 0; i < args.people.length; i++) {
      const person = { ...args.people[i], ...people[i] };
      const [first, ...rest] = [...person.cfbdIds];
      const loaded = await loadRosterPlayers(
        ctx,
        {
          sport,
          loadStartedAt: Date.now(),
          players: [
            {
              key: `split-${player._id}-${i}`,
              name: person.name,
              sourceId: { slot: "cfbdAthleteId", value: first },
              aliases: person.aliases,
              stints: [],
              decision: { create: true },
            },
          ],
        },
        true,
      );
      const result = loaded.results[0];
      if (!result || result.status !== "created" || result.playerId === null) {
        throw new ConvexError(`Person ${i + 1} could not be added. Nothing was changed.`);
      }
      const links: Array<["cfbdAthleteId" | "gsisId" | "espnAthleteId", string]> = rest.map((id) => [
        "cfbdAthleteId",
        id,
      ]);
      if (person.pro === true) {
        if (ids.gsisId !== undefined) links.push(["gsisId", ids.gsisId]);
        if (ids.espnAthleteId !== undefined) links.push(["espnAthleteId", ids.espnAthleteId]);
      }
      for (const [slot, value] of links) {
        const outcome = await linkPlayerSourceId(ctx, result.playerId, slot, value);
        if (outcome !== "linked") {
          throw new ConvexError(`${slot} ${value} could not be linked to person ${i + 1} (${outcome}). Nothing was changed.`);
        }
      }
      const born = projectedPeople[i];
      await ctx.db.patch(result.playerId, {
        ...(person.teamYears.length > 0 ? { teamYears: born.teamYears } : {}),
        ...(born.birthDate !== undefined ? { birthDate: born.birthDate } : {}),
        ...(born.birthYear !== undefined ? { birthYear: born.birthYear } : {}),
        lastUpdated: Date.now(),
      });
      createdIds.push(result.playerId);
    }

    // ---- read it all back; anything off rolls the lot back -------------------
    const afterOriginal = await ctx.db.get(player._id);
    if (!afterOriginal) throw new ConvexError("The split did not land. Nothing was changed.");
    const originalAfter = await projectionOf(ctx, afterOriginal);
    const landed = (a: Projection, b: Projection) =>
      JSON.stringify([a.name, a.aliases, a.cfbdAthleteIds, a.teamYears, a.gsisId, a.espnAthleteId, a.birthDate, a.birthYear]) ===
      JSON.stringify([b.name, b.aliases, b.cfbdAthleteIds, b.teamYears, b.gsisId, b.espnAthleteId, b.birthDate, b.birthYear]);
    if (!landed(originalAfter, projectedOriginal)) {
      throw new ConvexError("The original did not end as planned. Nothing was changed.");
    }
    const peopleAfter: Array<Projection & { playerId: Id<"players"> }> = [];
    for (let i = 0; i < createdIds.length; i++) {
      const created = await ctx.db.get(createdIds[i]);
      if (!created) throw new ConvexError(`Person ${i + 1} did not land. Nothing was changed.`);
      if (created.sportId !== player.sportId) {
        throw new ConvexError(`Person ${i + 1} landed in another sport. Nothing was changed.`);
      }
      const projection = await projectionOf(ctx, created);
      if (!landed(projection, projectedPeople[i])) {
        throw new ConvexError(`Person ${i + 1} did not end as planned. Nothing was changed.`);
      }
      peopleAfter.push({ playerId: createdIds[i], ...projection });
    }

    return {
      status: "applied" as const,
      reasons: [],
      cards,
      original: { ...original, after: originalAfter },
      people: peopleAfter,
    };
  },
});
