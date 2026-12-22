/**
 * NEO-923 — the reads around `autoCardChips` (`features/autoCardChips.ts`, the
 * rule): a team's names off its row, the rule asked of a card at birth, and the
 * re-check a saved card's writer folds into its own patch.
 *
 * Add-only everywhere. A chip is never removed here: nothing records whether an
 * operator set it, and the operator's own chip edit always wins (a patch that
 * carries `attributes` is left exactly as it is).
 */
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import {
  autoCardChips,
  type AutoChip,
  type TeamForms,
} from "./features/autoCardChips";
import type { NameTagSet } from "../lib/cards/staff-code-tokens";

/** Team names read once per transaction (a handful of rows against hundreds of cards). */
export type TeamFormsCache = Map<string, TeamForms | null>;

export function newTeamFormsCache(): TeamFormsCache {
  return new Map();
}

/** The names a team row answers to, as the rule reads them. */
export function teamFormsOfRow(
  team: Pick<Doc<"teams">, "name" | "location" | "aliases">,
): TeamForms {
  return {
    name: team.name,
    ...(team.location ? { location: team.location } : {}),
    ...(team.aliases && team.aliases.length > 0 ? { aliases: team.aliases } : {}),
  };
}

/** The forms of the linked teams (a team that is gone is skipped), each row read once per cache. */
export async function teamFormsOfIds(
  ctx: Pick<QueryCtx, "db">,
  ids: ReadonlyArray<Id<"teams">> | undefined,
  cache: TeamFormsCache,
): Promise<TeamForms[]> {
  const out: TeamForms[] = [];
  for (const id of new Set(ids ?? [])) {
    if (!cache.has(id)) {
      const row = await ctx.db.get(id);
      cache.set(id, row ? teamFormsOfRow(row) : null);
    }
    const forms = cache.get(id);
    if (forms) out.push(forms);
  }
  return out;
}

/** Are the sources still disputing the card's players (NEO-915)? */
export function playersAreDisputed(
  disagreements: ReadonlyArray<{ field: string }> | undefined,
): boolean {
  return (disagreements ?? []).some((entry) => entry.field === "players");
}

/**
 * The chips the card gets by itself, from the row as it is (or will be) written.
 * Team rows are read only for a card the rule can still say yes to: one with no
 * linked player and no dispute over its players.
 */
export async function autoChipsOfCard(
  ctx: Pick<QueryCtx, "db">,
  card: {
    cardName: string;
    linkedPlayerCount: number;
    pendingPlayerNames?: ReadonlyArray<string>;
    teamOnCardIds?: ReadonlyArray<Id<"teams">>;
    pendingTeamNames?: ReadonlyArray<string>;
    playersInDispute?: boolean;
    nameTags?: NameTagSet;
  },
  cache: TeamFormsCache,
): Promise<AutoChip[]> {
  if (card.playersInDispute || card.linkedPlayerCount > 0) return [];
  const linked = await teamFormsOfIds(ctx, card.teamOnCardIds, cache);
  const typed: TeamForms[] = (card.pendingTeamNames ?? [])
    .filter((name) => name.trim() !== "")
    .map((name) => ({ name }));
  return autoCardChips({
    cardName: card.cardName,
    linkedPlayerCount: card.linkedPlayerCount,
    pendingPlayerNames: card.pendingPlayerNames,
    teams: [...linked, ...typed],
    playersInDispute: card.playersInDispute,
    nameTags: card.nameTags,
  });
}

/** `attributes` with the chips it lacks added after it (case-insensitive), or undefined when it lacks none. */
export function withAddedChips(
  attributes: ReadonlyArray<string> | undefined,
  chips: ReadonlyArray<string>,
): string[] | undefined {
  const have = new Set((attributes ?? []).map((token) => token.trim().toUpperCase()));
  const missing: string[] = [];
  for (const chip of chips) {
    const key = chip.trim().toUpperCase();
    if (have.has(key)) continue;
    have.add(key);
    missing.push(chip);
  }
  if (missing.length === 0) return undefined;
  return [...(attributes ?? []), ...missing];
}

type CheckedFields = Pick<
  Doc<"cardChecklist">,
  | "cardName"
  | "playerIds"
  | "pendingPlayerNames"
  | "teamOnCardIds"
  | "pendingTeamNames"
  | "sourceDisagreements"
  | "attributes"
>;

const WATCHED = [
  "cardName",
  "playerIds",
  "pendingPlayerNames",
  "teamOnCardIds",
  "pendingTeamNames",
] as const;

/**
 * The cheap, read-free pre-check a caller makes before loading the stored card:
 * does `patch` name a field the rule reads, and leave `attributes` to the rule?
 */
export function patchNamesAutoChipFacts(patch: object): boolean {
  return !("attributes" in patch) && WATCHED.some((key) => key in patch);
}

function sameValue(a: unknown, b: unknown): boolean {
  const norm = (value: unknown) =>
    value === undefined || (Array.isArray(value) && value.length === 0) ? null : value;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/**
 * The saved-card re-check. `before` is the stored row, `patch` what a writer is
 * about to apply. Returns the card's `attributes` with the chips it now earns
 * added, or undefined when the writer should change nothing:
 *
 *  - the patch changes none of the card's name, players, pending player names,
 *    teams or pending team names (an empty list and no list are the same);
 *  - the patch carries `attributes` itself (the operator's chip edit wins);
 *  - the card already holds every chip it earns.
 *
 * The caller folds the result into its own patch before it builds the title or
 * the description, so both read the chips the card ends up with. Never removes a
 * chip, never rebuilds a title.
 */
export async function autoChipsForPatch(
  ctx: Pick<QueryCtx, "db">,
  before: CheckedFields,
  patch: Partial<CheckedFields>,
  cache: TeamFormsCache,
): Promise<string[] | undefined> {
  if ("attributes" in patch) return undefined;
  const changed = WATCHED.some(
    (key) => key in patch && !sameValue(patch[key] ?? undefined, before[key] ?? undefined),
  );
  if (!changed) return undefined;
  const after = { ...before, ...patch };
  const chips = await autoChipsOfCard(
    ctx,
    {
      cardName: after.cardName,
      linkedPlayerCount: after.playerIds?.length ?? 0,
      pendingPlayerNames: after.pendingPlayerNames,
      teamOnCardIds: after.teamOnCardIds,
      pendingTeamNames: after.pendingTeamNames,
      playersInDispute: playersAreDisputed(after.sourceDisagreements),
    },
    cache,
  );
  return withAddedChips(before.attributes, chips);
}
