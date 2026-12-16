/**
 * NEO-696 — a one-off repair: split one player row that merges two people.
 *
 * Player P holds one person's MLB id and birth date plus stints and an alias
 * that belong to a second person. The correct state is two rows: P keeps the
 * first person's id, date, stints and aliases; a new player takes the other
 * person's id, date, stints and aliases.
 *
 * Driven by an explicit plan, run by hand (`internalMutation`, no client).
 * `apply: false` is a dry run that writes nothing. Every guard refuses with a
 * ConvexError, and a throw rolls the whole mutation back, so a split either
 * lands whole or not at all.
 *
 * The new player is created through `loadRosterPlayers`, the call
 * `approvePlayerIdentity` makes for "a new player" (mlbSyncSuggestions.ts), so
 * a split row is born exactly as an operator-approved one is. It never touches
 * a card or a suggestion row, and it never deletes a player.
 */
import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { loadRosterPlayers } from "./bulkLoad";
import { assertBirthDate } from "./lib/birthDate";
import { isMlbamId } from "./lib/mlbamId";
import { normalizePlayerAliasList, syncPlayerAliases } from "./players";
import { sortTeamYears } from "../lib/players/team-tenure";
import { stintRoleValidator } from "./lib/stintRole";

const stintValidator = v.object({
  teamId: v.id("teams"),
  fromYear: v.optional(v.number()),
  toYear: v.optional(v.number()),
  role: v.optional(stintRoleValidator),
});

const projectionValidator = v.object({
  name: v.string(),
  mlbamId: v.optional(v.number()),
  birthDate: v.optional(v.string()),
  birthYear: v.optional(v.number()),
  aliases: v.array(v.string()),
  teamYears: v.array(stintValidator),
});

type Stint = Infer<typeof stintValidator>;
type Projection = Infer<typeof projectionValidator>;

const sameStint = (a: Stint, b: Stint): boolean =>
  a.teamId === b.teamId &&
  a.fromYear === b.fromYear &&
  a.toYear === b.toYear &&
  a.role === b.role;

const stintOf = (s: Stint): Stint => ({
  teamId: s.teamId,
  ...(s.fromYear !== undefined ? { fromYear: s.fromYear } : {}),
  ...(s.toYear !== undefined ? { toYear: s.toYear } : {}),
  ...(s.role !== undefined ? { role: s.role } : {}),
});

const projectionOf = (p: Doc<"players">): Projection => ({
  name: p.name,
  ...(p.externalIds?.mlbamId !== undefined ? { mlbamId: p.externalIds.mlbamId } : {}),
  ...(p.birthDate !== undefined ? { birthDate: p.birthDate } : {}),
  ...(p.birthYear !== undefined ? { birthYear: p.birthYear } : {}),
  aliases: p.aliases ?? [],
  teamYears: (p.teamYears ?? []).map(stintOf),
});

async function sportNameOf(
  ctx: MutationCtx,
  sportId: Id<"selectorOptions">,
): Promise<string> {
  const sport = await ctx.db.get(sportId);
  const name = sport?.value?.trim();
  if (!name) throw new ConvexError("That player's sport is missing.");
  return name;
}

export const splitMergedPlayer = internalMutation({
  args: {
    confirm: v.literal("SPLIT MERGED PLAYER"),
    /** false = dry run: the projections are returned and nothing is written. */
    apply: v.boolean(),
    playerId: v.id("players"),
    /** P's current state; the split refuses when it differs. */
    expect: v.object({ mlbamId: v.number(), birthDate: v.string() }),
    /** P's correct id and date after the split (its birth year is the date's year). */
    keep: v.object({ mlbamId: v.number(), birthDate: v.string() }),
    /** The new player: takes P's current id (`expect.mlbamId`) and its own date. */
    newPlayer: v.object({
      name: v.string(),
      mlbamId: v.number(),
      birthDate: v.string(),
    }),
    /** Each must match exactly one of P's stints, field for field. */
    moveStints: v.array(stintValidator),
    /** Each must be on P exactly as written. */
    moveAliases: v.array(v.string()),
  },
  returns: v.object({
    applied: v.boolean(),
    before: projectionValidator,
    after: v.object({ player: projectionValidator, newPlayer: projectionValidator }),
    newPlayerId: v.optional(v.id("players")),
  }),
  handler: async (ctx, args) => {
    const player = await ctx.db.get(args.playerId);
    if (!player) throw new ConvexError("That player does not exist.");

    // ---- guards -----------------------------------------------------------
    // A real run needs the flag set on the deployment; a dry run never does.
    if (args.apply && process.env.ALLOW_PLAYER_SPLIT !== "true") {
      throw new ConvexError(
        "Applying a player split is off: set ALLOW_PLAYER_SPLIT=true on this deployment first. Nothing was changed.",
      );
    }
    if (
      player.externalIds?.mlbamId !== args.expect.mlbamId ||
      player.birthDate !== args.expect.birthDate
    ) {
      throw new ConvexError(
        "That player's MLB id or birth date is not what the plan expects. Nothing was changed.",
      );
    }
    if (!isMlbamId(args.keep.mlbamId)) {
      throw new ConvexError("The MLB id the plan keeps is not a valid MLB id.");
    }
    assertBirthDate(args.expect.birthDate);
    assertBirthDate(args.keep.birthDate);
    assertBirthDate(args.newPlayer.birthDate);
    if (args.newPlayer.mlbamId !== args.expect.mlbamId) {
      throw new ConvexError(
        "The new player must take the MLB id the player holds now.",
      );
    }
    if (args.newPlayer.birthDate !== args.expect.birthDate) {
      throw new ConvexError(
        "The new player must take the birth date the player holds now.",
      );
    }
    const holders = await ctx.db
      .query("players")
      .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", args.keep.mlbamId))
      .take(2);
    if (holders.length > 0) {
      throw new ConvexError("Another player already holds the MLB id the plan keeps.");
    }

    const career = player.teamYears ?? [];
    const movedIndexes = new Set<number>();
    for (const wanted of args.moveStints) {
      const hits = career.flatMap((s, i) => (sameStint(s, wanted) ? [i] : []));
      if (hits.length !== 1) {
        throw new ConvexError(
          `A stint to move matches ${hits.length} of the player's stints; it must match exactly one.`,
        );
      }
      movedIndexes.add(hits[0]);
    }
    const aliases = player.aliases ?? [];
    for (const alias of args.moveAliases) {
      if (!aliases.includes(alias)) {
        throw new ConvexError(`"${alias}" is not one of the player's aliases.`);
      }
    }

    // ---- projections ------------------------------------------------------
    const keptYear = Number(args.keep.birthDate.slice(0, 4));
    const keptStints = career.filter((_, i) => !movedIndexes.has(i)).map(stintOf);
    const keptAliases = aliases.filter((a) => !args.moveAliases.includes(a));
    const movedStints = sortTeamYears(
      career.filter((_, i) => movedIndexes.has(i)).map(stintOf),
    );
    const newAliases = normalizePlayerAliasList(args.moveAliases, args.newPlayer.name);
    const before = projectionOf(player);
    const projectedPlayer: Projection = {
      name: player.name,
      mlbamId: args.keep.mlbamId,
      birthDate: args.keep.birthDate,
      birthYear: keptYear,
      aliases: keptAliases,
      teamYears: keptStints,
    };
    const projectedNew: Projection = {
      name: args.newPlayer.name.trim(),
      mlbamId: args.newPlayer.mlbamId,
      birthDate: args.newPlayer.birthDate,
      birthYear: Number(args.newPlayer.birthDate.slice(0, 4)),
      aliases: newAliases,
      teamYears: movedStints,
    };

    if (!args.apply) {
      return {
        applied: false,
        before,
        after: { player: projectedPlayer, newPlayer: projectedNew },
      };
    }

    // ---- writes -----------------------------------------------------------
    // 1. P first: it must let go of the id before the new player can take it.
    const { mlbamId: _heldId, ...otherIds } = player.externalIds ?? {};
    void _heldId;
    await ctx.db.patch(player._id, {
      externalIds: { ...otherIds, mlbamId: args.keep.mlbamId },
      birthDate: args.keep.birthDate,
      birthYear: keptYear,
      teamYears: keptStints,
      aliases: keptAliases,
      lastUpdated: Date.now(),
    });
    await syncPlayerAliases(ctx, { playerId: player._id, aliases: keptAliases });

    // 2. The new player, the way approvePlayerIdentity makes one for "new".
    const sport = await sportNameOf(ctx, player.sportId);
    const loaded = await loadRosterPlayers(
      ctx,
      {
        sport,
        loadStartedAt: Date.now(),
        players: [
          {
            key: `split-${player._id}`,
            name: args.newPlayer.name,
            birthDate: args.newPlayer.birthDate,
            mlbamId: args.newPlayer.mlbamId,
            aliases: args.moveAliases,
            stints: [],
            decision: { create: true },
          },
        ],
      },
      true,
    );
    const result = loaded.results[0];
    if (!result || result.status !== "created" || result.playerId === null) {
      throw new ConvexError(
        "The new player couldn't be added. Nothing was changed.",
      );
    }

    // 3. The moved stints, exactly (open stints and roles kept).
    await ctx.db.patch(result.playerId, {
      teamYears: movedStints,
      lastUpdated: Date.now(),
    });

    const after = await ctx.db.get(player._id);
    const created = await ctx.db.get(result.playerId);
    if (!after || !created) throw new ConvexError("The split did not land. Nothing was changed.");
    return {
      applied: true,
      before,
      after: { player: projectionOf(after), newPlayer: projectionOf(created) },
      newPlayerId: result.playerId,
    };
  },
});
