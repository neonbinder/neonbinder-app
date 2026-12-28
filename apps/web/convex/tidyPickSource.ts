/**
 * NEO-645 — "the sources disagree: use this one" on ONE card.
 *
 * `tidyCards.pickSourceValue` writes the open card in its own transaction and
 * hands the "apply to the cards with the same disagreement" ones to scheduled
 * pages; both end here, so a card reached by the pages is exactly the card the
 * operator picked on.
 *
 * Until a value is chosen the disagreeing field holds NOTHING (no links, no
 * pending names), which is what keeps the losing side out of the walk. Choosing
 * resolves each name of the value the same way the commit does:
 *
 *   1. exactly ONE NB match links (the one player who answers to the name, by
 *      its own name or an alias, or one team the set's year allows; a tied
 *      match is a question, never an adoption);
 *   2. otherwise the name stays pending and the card carries the printed name.
 *
 * NEO-656 (Jason: "Once you pick a source, the card keeps only the result"): a
 * pick REMOVES the disagreement's entry from the card instead of stamping
 * `chosen` on it, and nothing is read from or written to a name row.
 *
 * Every write goes through `writeNameChange` (links, title, description, the
 * teamless default; a pick that moves no name still rebuilds the title and
 * description, `regenerateListingNow`). Removing the entry alone does not bump
 * `lastUpdated` (the NEO-203 baseVersion); the link writes it causes do, and so
 * does a card name that follows the pick (`pickedCardName`).
 */

import { ConvexError, getConvexSize } from "convex/values";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { MAX_CARD_PLAYERS, MAX_CARD_TEAMS } from "./features/cardAttention";
import {
  nameFieldsOf,
  planNameChange,
  printedRefOf,
  writeNameChange,
  type NameFields,
  type NameWriteCache,
} from "./tidyCardWrites";
import { regenerateListingNow } from "./tidyListingText";
import { MAX_TIDY_NAME_LENGTH } from "./tidyNames";
import {
  createCardYearTeamCache,
  namesakesForAutoLink,
  playersOnCardTeamInYear,
  type CardYearTeamCache,
} from "./players";
import {
  computeCoverage,
  newCoverageMemo,
  type CoverageMemo,
  type CoveragePairInput,
} from "./lib/careerCoverageFacts";
import { cardTeamNamesOf } from "./lib/cardTeamNames";
import { setLeagueLoader } from "./lib/selectorLeagues";
import { resolveTeamForSetYear } from "./lib/teamRow";
import { stampNoTeam } from "./lib/selectorTeams";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { withoutLinkedNames } from "./lib/pendingLinkedNames";

/** Names one picked value may hold (a card carries at most 20 players). */
export const MAX_PICK_NAMES = 20;
/** `sourceDisagreements` bytes per card (schema.ts: 4096); also the bound on an `offered` entry. */
export const SOURCE_DISAGREEMENTS_MAX_BYTES = 4096;

export type PickField = "players" | "teams";

type Entry = NonNullable<Doc<"cardChecklist">["sourceDisagreements"]>[number];

/** The value's names: trimmed, one line, blanks and repeats (by key) dropped. */
export function cleanPickNames(raw: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const name = entry.replace(/\s+/g, " ").trim();
    if (!name) continue;
    if (name.length > MAX_TIDY_NAME_LENGTH) {
      throw new ConvexError(
        `A name is ${name.length} characters; the limit is ${MAX_TIDY_NAME_LENGTH}.`,
      );
    }
    const key = normalizeEntityName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

const keysOf = (names: ReadonlyArray<string>) => names.map((n) => normalizeEntityName(n));

/** Two values are the same when their names agree one for one, in order. */
export function sameValue(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  const ka = keysOf(a);
  const kb = keysOf(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

/** Two lists of values are the same set (order aside, each value by `sameValue`). */
export function sameValueSets(
  a: ReadonlyArray<ReadonlyArray<string>>,
  b: ReadonlyArray<ReadonlyArray<string>>,
): boolean {
  if (a.length !== b.length) return false;
  return a.every((va) => b.some((vb) => sameValue(va, vb)));
}

/** Two entries carry the same disagreement: the same set of values (order aside). */
export function sameDisagreement(a: Entry, b: Entry): boolean {
  if (a.field !== b.field) return false;
  return sameValueSets(
    a.values.map((x) => x.value),
    b.values.map((x) => x.value),
  );
}

/**
 * The card's open disagreement on `field`, or undefined.
 */
export function entryFor(
  card: Pick<Doc<"cardChecklist">, "sourceDisagreements">,
  field: PickField,
): { entry: Entry; index: number } | undefined {
  const list = card.sourceDisagreements ?? [];
  const index = list.findIndex((e) => e.field === field);
  return index < 0 ? undefined : { entry: list[index], index };
}

/**
 * NEO-656 (D13) — the entry a pick works from when the card no longer carries it:
 * the values the walk kept for the open card, bounded the way the stored field
 * is (at most 3 values, `MAX_PICK_NAMES` names of at most `MAX_TIDY_NAME_LENGTH`
 * characters, `SOURCE_DISAGREEMENTS_MAX_BYTES`). Refused without them. Typed
 * values are already unchecked, so this gives an admin no new power.
 */
export function entryFromOffered(
  field: PickField,
  offered: ReadonlyArray<ReadonlyArray<string>> | undefined,
): Entry {
  if (!offered || offered.length === 0) throw new ConvexError("That card has nothing to pick.");
  if (offered.length > 3) throw new ConvexError("A disagreement holds at most 3 values.");
  const values = offered.map((value) => {
    if (value.length > MAX_PICK_NAMES) {
      throw new ConvexError(`A value holds at most ${MAX_PICK_NAMES} names.`);
    }
    if (value.some((name) => name.length > MAX_TIDY_NAME_LENGTH)) {
      throw new ConvexError(`A name is at most ${MAX_TIDY_NAME_LENGTH} characters.`);
    }
    return { value: [...value], sources: [] };
  });
  const entry: Entry = { field, values };
  if (getConvexSize([entry]) > SOURCE_DISAGREEMENTS_MAX_BYTES) {
    throw new ConvexError("Those values are too long to pick from.");
  }
  return entry;
}

/** Two names alike when only case and edge space differ (main's `sameName`). */
function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * The card name a pick leaves, or undefined to leave it alone (decision 23).
 *
 * Main's rule (`applyChecklistChoice`, checklist-conflict.ts): a pick renames
 * a one-player card whose name WAS the losing player ("Rhett Lowder" ->
 * "Rhett Loder"), so the card's name and its player never disagree. The pick
 * and the losing side each hold exactly one name, and the card's name equals
 * the losing side's. Any other card name is left alone, and so is a pick or a
 * side holding several names. A teams pick never renames (main's teams branch
 * leaves `cardName` alone).
 *
 * With more than two values the "losing side" is any other offered value: a
 * Change re-follows because the value the card is named for is still offered.
 */
export function pickedCardName(
  card: Pick<Doc<"cardChecklist">, "cardName">,
  entry: Entry,
  names: ReadonlyArray<string>,
): string | undefined {
  if (entry.field !== "players" || names.length !== 1) return undefined;
  const others = entry.values.filter((o) => !sameValue(o.value, names));
  return others.some((o) => o.value.length === 1 && sameName(card.cardName, o.value[0]))
    ? names[0]
    : undefined;
}

/**
 * How a waiting name came to link: `lone` (one player answers to it, NEO-680),
 * `cardTeam` (the card's own team settled two or more, NEO-681) or `setPick`
 * (NEO-862: the set had already linked the name to exactly one player).
 */
export type LinkVia = "lone" | "cardTeam" | "setPick";

type Resolved =
  | { state: "playerLink"; playerId: Id<"players">; via: "lone" | "cardTeam" }
  | { state: "teamLink"; teamId: Id<"teams"> }
  | { state: "pending" };

/** The index reads `namesakesForAutoLink` makes before it fetches any row (name, sport membership, alias). */
const SAME_NAME_INDEX_READS = 3;

/**
 * What a caller that resolves several names in one transaction hands
 * `resolveName` so the work is paid once. Every field changes what a lookup
 * COSTS, never what it concludes.
 */
export type ResolveNameOptions = {
  /** The card's NB team names, read once per card by the caller (`cardTeamNamesOf`). */
  cardTeamNames?: ReadonlyArray<string>;
  /** The team reads the card-year rule memoises, shared across the names of one page. */
  teamCache?: CardYearTeamCache;
  /**
   * Filled by `resolveName`: the keys of player names that reached fewer than
   * two rows. Such a name resolves the same for every card of a leaf, and the
   * card's team only chooses between two or more, so a caller that links only
   * by the card's team (`onlyCardTeam`) need not ask again.
   */
  fewerThanTwo?: Set<string>;
  /**
   * Filled by `resolveName`: the reads its player lookups made, for a caller's
   * page budget. NEO-873 — and `deferred`, set when a name's card-team read did
   * not fit in what the shared `teamCache` has left of the transaction: the
   * name was left waiting UNANSWERED, so a caller that pages (the settle)
   * ends its page there and re-reads that card on the next one.
   */
  meter?: { reads: number; deferred?: boolean };
};

/**
 * What one name of a picked value becomes: exactly ONE NB match links, anything
 * else stays pending for the operator. NEO-656 (B10): nothing stored is read,
 * so a name a card once had answered is matched like any other.
 *
 * NEO-681 (Jason: "If the card has a team and there is one and only one match
 * to a player we should consider it a perfect match"): when two or more players
 * answer to a player name, the card's own linked team decides, by the build-time
 * rule 4 test (`playersOnCardTeamInYear`: a stint on the card's team covering the
 * set's year). Exactly one such player links (`via: "cardTeam"`); none, several,
 * a card with no linked team or no set year leaves the name waiting. Printed-only
 * team names (`pendingTeamNames`) are not the card's team.
 *
 * NEO-873: the rule reads every namesake's whole season before it answers
 * (`NAMESAKE_TEAM_READS_PER_NAME`), so it no longer runs out on a real name. A
 * name that cannot be read whole leaves the name waiting, never a partial
 * answer: one whose seasons alone exceed that allowance waits for the operator;
 * one that does not fit in what earlier names left of the transaction waits
 * too, and sets `opts.meter.deferred` so a paging caller asks again from a
 * fresh transaction.
 */
export async function resolveName(
  ctx: MutationCtx,
  card: Doc<"cardChecklist">,
  kind: "player" | "team",
  name: string,
  setYear: number | undefined,
  opts: ResolveNameOptions = {},
): Promise<Resolved> {
  const key = normalizeEntityName(name);
  if (kind === "player") {
    const { players: same, overflow } = await namesakesForAutoLink(ctx, key, card.sportId);
    if (opts.meter) opts.meter.reads += SAME_NAME_INDEX_READS + same.length + (overflow ? 1 : 0);
    // NEO-873: more than 32 namesakes is never matched (Jason, 2026-12-17); the
    // name waits for the operator. Not "fewer than two", so it is not recorded.
    if (overflow) return { state: "pending" };
    if (same.length < 2) opts.fewerThanTwo?.add(key);
    // NEO-680: one player who answers to the name links, by its own name or an
    // alias alike; two holders are a question.
    if (same.length === 1) {
      return { state: "playerLink", playerId: same[0]._id, via: "lone" };
    }
    if (same.length >= 2 && setYear !== undefined && (card.teamOnCardIds?.length ?? 0) > 0) {
      const { onTeam, deferred } = await playersOnCardTeamInYear(ctx, same, {
        cardYear: setYear,
        cardTeamNames: opts.cardTeamNames ?? (await cardTeamNamesOf(ctx, card)),
        ...(opts.teamCache ? { teamCache: opts.teamCache } : {}),
      });
      if (deferred) {
        if (opts.meter) opts.meter.deferred = true;
        return { state: "pending" };
      }
      if (onTeam.size === 1) {
        const only = same.find((p) => onTeam.has(p._id as string));
        if (only) return { state: "playerLink", playerId: only._id, via: "cardTeam" };
      }
    }
  } else {
    const found = await resolveTeamForSetYear(ctx, card.sportId, name, setYear, {
      allowPastEra: true,
      // NEO-991 — among several same-name rows, the card's set league picks.
      setLeagueIds: setLeagueLoader(ctx, card.selectorOptionId),
    });
    if (found.teamId) return { state: "teamLink", teamId: found.teamId };
  }
  return { state: "pending" };
}

/** NEO-862: what one printed team costs per coverage check (measured at about 6 reads). */
const PRINTED_TEAM_READS = 6;

/**
 * NEO-862 — does the card's team say the set's pick is the wrong namesake?
 *
 * The set linked the name to exactly one player (`pickedId`), but a card whose
 * team names another same-name player is a data claim, and a claim holds a guess
 * back (Jason's rule 8). Both halves are the production career-coverage rule
 * (`computeCoverage`: his career covers the card's team by the card's year, by
 * id, franchise or name, undated or begun by then):
 *
 *  - the card names no team (none linked, none printed): the pick stands;
 *  - the picked player's career covers ANY of the card's teams: it stands;
 *  - otherwise it is held back when another player answering to the name covers
 *    one of them, or when the same-name list came back at its cap (a rival may
 *    be unseen). Nobody covering the team leaves the pick standing. A player
 *    with no stints covers nothing (`careerCoversCardTeam`), a rival included.
 *
 * A card with an OPEN teams disagreement (`entryFor(card, "teams")`) has no
 * settled team yet: the sources disagree about it, which is a claim nobody has
 * ruled on, so the pick is held back until the operator settles the source (the
 * card's link check runs again after a write).
 *
 * `setYear` absent counts every stint (`Number.MAX_SAFE_INTEGER`, as rule 6b's
 * reader does); `null` would switch the check off. Reads go on `meter`.
 */
async function cardTeamSaysOtherwise(
  ctx: MutationCtx,
  card: Doc<"cardChecklist">,
  key: string,
  pickedId: Id<"players">,
  setYear: number | undefined,
  memo: CoverageMemo,
  meter: { reads: number } | undefined,
): Promise<boolean> {
  if (entryFor(card, "teams")) return true;
  const claims: Array<{ teamId?: Id<"teams">; teamName?: string }> = [
    ...(card.teamOnCardIds ?? []).map((teamId) => ({ teamId })),
    ...(card.pendingTeamNames ?? []).map((teamName) => ({ teamName })),
  ];
  if (claims.length === 0) return false;
  const year = setYear ?? Number.MAX_SAFE_INTEGER;
  const coveredAny = async (playerIds: ReadonlyArray<Id<"players">>): Promise<boolean> => {
    const before = memo.teams.size + memo.stintsByPlayer.size;
    const pairs: CoveragePairInput[] = playerIds.flatMap((playerId) =>
      claims.map((claim) => ({ playerId, ...claim })),
    );
    const answered = await computeCoverage(ctx, {
      sportId: card.sportId,
      setYear: year,
      pairs,
      memo,
    });
    if (meter) {
      // One read per player and team the memo took on, and about `PRINTED_TEAM_READS` per printed team
      // (the team-name index, then its rows) on every coverage check.
      meter.reads +=
        memo.teams.size +
        memo.stintsByPlayer.size -
        before +
        PRINTED_TEAM_READS * (card.pendingTeamNames?.length ?? 0);
    }
    return answered.some((a) => a.covered);
  };
  if (await coveredAny([pickedId])) return false;
  const scan = await namesakesForAutoLink(ctx, key, card.sportId);
  if (meter) meter.reads += SAME_NAME_INDEX_READS + scan.players.length + (scan.overflow ? 1 : 0);
  // NEO-873: more than 32 namesakes cannot all be checked; the operator decides.
  if (scan.overflow) return true;
  const rivals = scan.players.filter((p) => p._id !== pickedId).map((p) => p._id);
  // Several rivals are asked one at a time: the first one covering the team ends it.
  for (const rival of rivals) {
    if (await coveredAny([rival])) return true;
  }
  return false;
}

/**
 * NEO-680 (Jason: a lone alias match "should be automatic"): when the walk opens
 * a card, each name still WAITING on it that exactly one player answers to
 * links by itself. Same resolver as the pick (`resolveName`), same writer as an
 * answer (`planNameChange` + `writeNameChange`), so the title, description and
 * team fill follow as for any link. `skip` holds name keys the operator has
 * taken back this sitting (Edit); it only narrows what is linked. A name no one
 * answers to, or two players do, stays waiting, and a card with nothing to link
 * is not written. Returns the names it linked (the name as printed, the player
 * it now links to, and how: `lone` is NEO-680's own, `cardTeam` is NEO-681's);
 * empty when the card was not written.
 *
 * NEO-681: the set's year is read here (`setYear` hands in one the caller
 * already has; `null` is "the set has none"), so the card's linked team can
 * settle a name two players answer to. `onlyCardTeam` links nothing else: the
 * settle on read (`tidySettleTeamNames`) links by the card's team alone, and
 * leaves a lone alias match to the walk's open, which says so.
 */
export async function linkWaitingPlayerNames(
  ctx: MutationCtx,
  card: Doc<"cardChecklist">,
  args: {
    userId: string;
    cache: NameWriteCache;
    skip: ReadonlySet<string>;
    onlyCardTeam?: boolean;
    setYear?: number | null;
    /** One cache per transaction page (the settle) or per call (the walk's open); made here when absent. */
    teamCache?: CardYearTeamCache;
    /** With `onlyCardTeam`: names already known to reach fewer than two rows (see `ResolveNameOptions`). */
    fewerThanTwo?: Set<string>;
    /**
     * Reads this card's player lookups made, added to the caller's page meter.
     * NEO-873: `deferred` is set when a name could not be read whole in what the
     * shared `teamCache` has left (see `ResolveNameOptions.meter`).
     */
    meter?: { reads: number; deferred?: boolean };
    /**
     * NEO-694 — the walk's open: a waiting name that is the same name as one the
     * card already has linked (one key under `normalizeEntityName`) is dropped
     * from the card, and is not resolved. Off for the settle.
     */
    dropLinkedDuplicates?: boolean;
    /**
     * NEO-862 — name key -> the one player this card's set has already linked
     * the name to, PROVEN by the caller's own scan (`tidyCards.linkSetPicks`;
     * client input is never a pick). Applied only to a name `resolveName` left
     * waiting, and not when the card's team says another same-name player (see
     * `cardTeamSaysOtherwise`). Ignored with `onlyCardTeam`.
     */
    setPicks?: ReadonlyMap<string, Id<"players">>;
    /**
     * NEO-862 — when given, only a name whose key is in it is looked at (the
     * names `linkSetPicks` was told it may touch). A name the operator
     * re-opened with Edit after the call was sent is out of its reach.
     */
    only?: ReadonlySet<string>;
    /** The coverage reads the exception shares across cards; made here when absent. */
    coverageMemo?: CoverageMemo;
  },
): Promise<{ printed: string; player: string; via: LinkVia }[]> {
  let fields = nameFieldsOf(card);
  const linked: { printed: string; player: string; via: LinkVia }[] = [];
  let dropped = false;
  if (args.dropLinkedDuplicates) {
    const kept = withoutLinkedNames(fields.pendingPlayerNames, fields.playerLinks);
    if (kept.length !== fields.pendingPlayerNames.length) {
      fields = { ...fields, pendingPlayerNames: kept };
      dropped = true;
    }
  }
  const waiting = fields.pendingPlayerNames;
  if (waiting.length === 0) {
    if (dropped) await writeNameChange(ctx, card, fields, args.cache, args.userId);
    return linked;
  }
  const setYear =
    args.setYear === undefined
      ? await findSetYearForSelectorOption(ctx, card.selectorOptionId)
      : (args.setYear ?? undefined);
  const teamCache = args.teamCache ?? createCardYearTeamCache();
  // The card's team names are read once for the card, by the same test
  // `resolveName` gates its own read on, and only when a name gets that far.
  let cardTeamNames: string[] | undefined;
  let coverageMemo: CoverageMemo | undefined;
  for (const printed of waiting) {
    const key = normalizeEntityName(printed);
    if (args.skip.has(key)) continue;
    if (args.only && !args.only.has(key)) continue;
    if (args.onlyCardTeam && args.fewerThanTwo?.has(key)) continue;
    if (cardTeamNames === undefined && setYear !== undefined && (card.teamOnCardIds?.length ?? 0) > 0) {
      cardTeamNames = await cardTeamNamesOf(ctx, card);
      if (args.meter) args.meter.reads += cardTeamNames.length;
    }
    const resolved = await resolveName(ctx, card, "player", printed, setYear, {
      ...(cardTeamNames ? { cardTeamNames } : {}),
      teamCache,
      ...(args.fewerThanTwo ? { fewerThanTwo: args.fewerThanTwo } : {}),
      ...(args.meter ? { meter: args.meter } : {}),
    });
    let playerId: Id<"players">;
    let via: LinkVia;
    if (resolved.state === "playerLink") {
      if (args.onlyCardTeam && resolved.via !== "cardTeam") continue;
      playerId = resolved.playerId;
      via = resolved.via;
    } else {
      // NEO-862: today's answer first; the set's pick only for a name left waiting.
      const pick = args.onlyCardTeam ? undefined : args.setPicks?.get(key);
      if (!pick) continue;
      // The picked player is already on the card (Griffey Jr. linked, "Ken Griffey"
      // waiting): the name is left waiting, never dropped without a link.
      if (fields.playerIds.includes(pick)) continue;
      if (args.meter) args.meter.reads += 1;
      if (!(await ctx.db.get(pick))) continue;
      coverageMemo ??= args.coverageMemo ?? newCoverageMemo();
      if (await cardTeamSaysOtherwise(ctx, card, key, pick, setYear, coverageMemo, args.meter)) continue;
      playerId = pick;
      via = "setPick";
    }
    const { ref, unlinkedBefore } = printedRefOf(fields, "player", key, printed);
    const plan = planNameChange(
      fields,
      ref,
      { kind: "linkPlayer", playerId },
      "any",
      { unlinkedBefore },
    );
    if (plan.status === "changed") {
      fields = plan.fields;
      const player = await ctx.db.get(playerId);
      linked.push({ printed, player: player?.name ?? printed, via });
    }
  }
  if (linked.length > 0 || dropped) await writeNameChange(ctx, card, fields, args.cache, args.userId);
  return linked;
}

/**
 * Write `names` as the chosen value of `field` on `card`, and remove the
 * disagreement's entry. The caller has already checked the value is one the
 * entry offers (or typed).
 *
 * The entry is the card's own open one. A card that no longer carries it (the
 * walk is Changing a pick it made a moment ago) passes `entry`, the values the
 * walk kept (`entryFromOffered`); nothing is then removed from the card.
 * Returns whether names were left pending.
 */
export async function applyPickToCard(
  ctx: MutationCtx,
  card: Doc<"cardChecklist">,
  args: {
    field: PickField;
    names: string[];
    typed: boolean;
    userId: string;
    cache: NameWriteCache;
    entry?: Entry;
    /** One cache per call, or one a page of picks shares (a memo: it changes cost, never an answer). */
    teamCache?: CardYearTeamCache;
  },
): Promise<{ pending: boolean; written: boolean }> {
  const kind = args.field === "players" ? "player" : "team";
  const found = entryFor(card, args.field);
  const entry = found?.entry ?? args.entry;
  if (!entry) throw new ConvexError("That card has nothing to pick.");
  const cap = kind === "player" ? MAX_CARD_PLAYERS : MAX_CARD_TEAMS;
  if (args.names.length > cap) {
    throw new ConvexError(`A card holds at most ${cap} ${args.field}.`);
  }

  const setYear = await findSetYearForSelectorOption(ctx, card.selectorOptionId);
  const fields: NameFields = nameFieldsOf(card);

  // The disagreeing field held nothing, or held the value Change is replacing.
  if (kind === "player") {
    fields.playerIds = [];
    fields.playerLinks = [];
    fields.pendingPlayerNames = [];
  } else {
    fields.teamOnCardIds = [];
    fields.pendingTeamNames = [];
  }

  let anyPending = false;
  const teamCache = args.teamCache ?? createCardYearTeamCache();
  // The card's team names are the same for each name it picks: read them once.
  const cardTeamNames =
    kind === "player" && setYear !== undefined && (card.teamOnCardIds?.length ?? 0) > 0
      ? await cardTeamNamesOf(ctx, card)
      : undefined;
  for (const name of args.names) {
    const resolved = await resolveName(ctx, card, kind, name, setYear, {
      ...(cardTeamNames ? { cardTeamNames } : {}),
      teamCache,
    });
    if (resolved.state === "playerLink") {
      if (!fields.playerIds.includes(resolved.playerId)) {
        fields.playerIds.push(resolved.playerId);
        fields.playerLinks.push({ playerId: resolved.playerId, nameOnCard: name });
      }
    } else if (resolved.state === "teamLink") {
      if (!fields.teamOnCardIds.includes(resolved.teamId)) {
        fields.teamOnCardIds.push(resolved.teamId);
      }
    } else {
      anyPending = true;
      if (kind === "player") fields.pendingPlayerNames.push(name);
      else fields.pendingTeamNames.push(name);
    }
  }

  // The pick keeps only its result: the entry leaves the card (the other
  // field's entry, and every entry nobody picked, stay). Removing an entry only
  // shrinks the field, so there is no size check.
  const remaining = (card.sourceDisagreements ?? []).filter((_, i) => i !== found?.index);
  const sourceDisagreements = remaining.length > 0 ? remaining : undefined;

  const before = nameFieldsOf(card);
  const changed =
    JSON.stringify(before.playerIds) !== JSON.stringify(fields.playerIds) ||
    JSON.stringify(before.playerLinks) !== JSON.stringify(fields.playerLinks) ||
    JSON.stringify(before.pendingPlayerNames) !== JSON.stringify(fields.pendingPlayerNames) ||
    JSON.stringify(before.teamOnCardIds) !== JSON.stringify(fields.teamOnCardIds) ||
    JSON.stringify(before.pendingTeamNames) !== JSON.stringify(fields.pendingTeamNames);

  // The removal first, alone: on its own it must not bump `lastUpdated`. A card
  // name that follows the pick is content, so it does (the NEO-203 baseVersion).
  const cardName = pickedCardName(card, entry, args.names);
  // A teams value that names nobody ("No Team") IS the No-team answer: the
  // operator took the source's own claim that this card has no team, so the card
  // is stamped the way "No team on this card" stamps it and is not asked again.
  // Taking a value that names a team retires a stamp an earlier pick left.
  // The operator is the server-resolved caller of the pick, never a client value.
  const operatorId = args.userId;
  const noTeamStamp: Partial<Doc<"cardChecklist">> =
    kind !== "team"
      ? {}
      : args.names.length === 0
        ? stampNoTeam(operatorId, Date.now())
        : card.teamNoneConfirmedAt !== undefined
          ? {
              teamNoneConfirmedAt: undefined,
              teamNoneConfirmedByUserId: undefined,
            }
          : {};
  await ctx.db.patch(card._id, {
    sourceDisagreements,
    ...noTeamStamp,
    ...(cardName !== undefined ? { cardName, lastUpdated: Date.now() } : {}),
  });
  if (changed) {
    const stamped = {
      ...card,
      sourceDisagreements,
      ...noTeamStamp,
      ...(cardName !== undefined ? { cardName } : {}),
    } as Doc<"cardChecklist">;
    await writeNameChange(ctx, stamped, fields, args.cache, args.userId);
  } else {
    // No name moved (a stamp, or a card name that followed the pick), but the
    // write still rebuilds the title and description (NEO-645 T4).
    await regenerateListingNow(ctx, card._id, args.cache.titles);
  }
  return { pending: anyPending, written: changed || cardName !== undefined };
}
