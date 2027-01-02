/**
 * NEO-1020 / NEO-985 / NEO-1054 / NEO-1029 — what a correction to a built card
 * means, before anything is written: is the card already so, does it hold
 * something else, what changes.
 *
 * `cardEdits` reads the card, asks here, and writes through the card editor's
 * own writers. Nothing here writes, builds a title or reads a marketplace.
 *
 * Pure: no `ctx`.
 */

import type { Doc, Id } from "../../_generated/dataModel";
import { AUTOGRAPH_CHIP, isAutographFormat, type AutographFormat } from "../autographRule";
import { hasAttribute, withoutAttribute, type ChipAliasEntries } from "../cardAttributes";
import { normalizeEntityName } from "../../../lib/entities/normalize-name";
import { LISTING_TITLE_MAX } from "../../features/listingLimits";
import { cleanCardNumberForWrite } from "./cardNumber";
import type { CardChange, CardChangeField, CardEdit, CardEditSet, CardSwap } from "./shapes";

type Card = Doc<"cardChecklist">;

export const EDITS_PER_CALL = 50;
export const CARDS_PER_CALL = 200;
/** Teams one edit names: what a card carries. */
export const TEAMS_PER_EDIT = 8;

export const ONE_OF_EDITS_OR_SWAP = "Send edits or a swap, one of the two.";
export const EDIT_COUNT_REFUSAL = `Send 1 to ${EDITS_PER_CALL} edits a call.`;
export const CARD_COUNT_REFUSAL = `An edit names at least one card, and a call at most ${CARDS_PER_CALL}.`;
export const CARD_TWICE_REFUSAL = "A card is named twice. Name each card once.";
export const NOTHING_TO_SET_REFUSAL = "An edit sets nothing. Say what to change.";
export const TEAM_COUNT_REFUSAL = `Send 1 to ${TEAMS_PER_EDIT} teams.`;
export const TEAMS_AND_NO_TEAM_REFUSAL = "Send teams or No Team, not both.";
export const SAME_PLAYER_REFUSAL = "Name two different players.";
export const SAME_TEAM_REFUSAL = "Name two different teams.";

/** A typed title is kept by sending it back, and one over the cap can't be. `flag` is the call's own. */
export const typedTitleTooLongRefusal = (flag: "replaceTypedTitle" | "replaceTypedTitles") =>
  `This card's typed title is over ${LISTING_TITLE_MAX} characters, so it can't be kept. Set ${flag} to rebuild it.`;

/** The input's own faults: the whole call is refused, nothing read or written. */
export function editInputProblem(input: {
  edits?: ReadonlyArray<CardEdit>;
  swap?: CardSwap;
}): string | null {
  const { edits, swap } = input;
  if ((edits === undefined) === (swap === undefined)) return ONE_OF_EDITS_OR_SWAP;
  if (swap) {
    if (swap.kind === "team") return swap.fromTeamId === swap.toTeamId ? SAME_TEAM_REFUSAL : null;
    return swap.fromPlayerId === swap.toPlayerId ? SAME_PLAYER_REFUSAL : null;
  }
  if (!edits || edits.length < 1 || edits.length > EDITS_PER_CALL) return EDIT_COUNT_REFUSAL;
  const named = new Set<string>();
  let total = 0;
  for (const edit of edits) {
    if (edit.cardIds.length === 0) return CARD_COUNT_REFUSAL;
    total += edit.cardIds.length;
    if (total > CARDS_PER_CALL) return CARD_COUNT_REFUSAL;
    for (const id of edit.cardIds) {
      if (named.has(id)) return CARD_TWICE_REFUSAL;
      named.add(id);
    }
    const set = edit.set;
    if (Object.values(set).every((value) => value === undefined)) return NOTHING_TO_SET_REFUSAL;
    if (set.teamIds !== undefined) {
      if (set.noTeam) return TEAMS_AND_NO_TEAM_REFUSAL;
      if (set.teamIds.length < 1 || set.teamIds.length > TEAMS_PER_EDIT) return TEAM_COUNT_REFUSAL;
    }
    if (set.player && set.player.fromPlayerId === set.player.toPlayerId) return SAME_PLAYER_REFUSAL;
    if (set.cardNumber !== undefined) {
      try {
        cleanCardNumberForWrite(set.cardNumber);
      } catch (error) {
        return (error as { data: string }).data;
      }
    }
  }
  return null;
}

// ─── what a card holds ─────────────────────────────────────────────────────

export type AutographState = AutographFormat | "formatUnknown" | "none";

export function autographStateOf(
  card: Pick<Card, "attributes" | "features">,
  tags?: ChipAliasEntries,
): AutographState {
  const format = card.features?.autographed;
  if (isAutographFormat(format)) return format;
  return hasAttribute(card.attributes, AUTOGRAPH_CHIP, tags) ? "formatUnknown" : "none";
}

export function shortPrintOf(
  attributes: ReadonlyArray<string> | undefined,
  tags?: ChipAliasEntries,
): "SP" | "SSP" | "none" {
  if (hasAttribute(attributes, "SSP", tags)) return "SSP";
  return hasAttribute(attributes, "SP", tags) ? "SP" : "none";
}

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((x) => b.includes(x));

export const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** `ids` with `from` read as `to`, once each, order kept. */
function swapped<I extends string>(ids: ReadonlyArray<I>, from: I, to: I): I[] {
  return [...new Set(ids.map((id) => (id === from ? to : id)))];
}

// ─── the plan ──────────────────────────────────────────────────────────────

/** The `updateCard` arguments an edit sends, beside the chips and the autograph type. */
export type CardWrites = {
  cardNumber?: string;
  printRun?: number | null;
  teamOnCardIds?: Array<Id<"teams">>;
  teamNone?: true;
  playerIds?: Array<Id<"players">>;
  playerNamesOnCard?: Array<{ playerId: Id<"players">; nameOnCard: string }>;
};

/** One chip going on or coming off. */
export type ChipOp = { add: string } | { remove: string };

/** `ops` on `attributes`, in order. A chip already there is not added twice. */
export function applyChipOps(
  attributes: ReadonlyArray<string>,
  ops: ReadonlyArray<ChipOp>,
  tags?: ChipAliasEntries,
): string[] {
  let chips = [...attributes];
  for (const op of ops) {
    if ("remove" in op) chips = withoutAttribute(chips, op.remove, tags);
    else if (!hasAttribute(chips, op.add, tags)) chips = [...chips, op.add];
  }
  return chips;
}

export type CardPlan = {
  writes: CardWrites;
  /**
   * The chip changes, when they leave the card's chips other than they are.
   * Changes, not a finished list: they are made on the chips as they stand
   * after the other writes, which may have added some of their own.
   */
  chipOps?: ChipOp[];
  /** The autograph type to save (`""` clears it). Absent: leave it. */
  autographFormat?: AutographFormat | "";
  /** What the card already holds that the edit would replace, in words. */
  conflicts: string[];
};

export function planWrites(plan: CardPlan): boolean {
  return (
    Object.keys(plan.writes).length > 0 ||
    plan.chipOps !== undefined ||
    plan.autographFormat !== undefined
  );
}

export const overwriteRefusal = (conflicts: ReadonlyArray<string>) =>
  `Has ${conflicts.join(", ")} already. Set overwrite to change it.`;

export const notOnCardRefusal = (playerName: string) => `${playerName} isn't on this card.`;

/**
 * The card's players with one swapped, and the names the card prints for them:
 * every kept player keeps its own, and the new one takes the old one's.
 */
function playerWrites(card: Card, from: Id<"players">, to: Id<"players">): CardWrites {
  const ids = card.playerIds ?? [];
  const printed = new Map((card.playerLinks ?? []).map((l) => [l.playerId as string, l.nameOnCard]));
  const next = swapped(ids, from, to);
  const names: NonNullable<CardWrites["playerNamesOnCard"]> = [];
  for (const playerId of next) {
    const nameOnCard = printed.get(playerId === to && !ids.includes(to) ? from : playerId);
    if (nameOnCard !== undefined) names.push({ playerId, nameOnCard });
  }
  return { playerIds: next, ...(names.length > 0 ? { playerNamesOnCard: names } : {}) };
}

/**
 * One edit against one card. `teamsLabel` is the card's own teams in words,
 * `fromPlayerName` the player a swap takes off. A `refusal` stops the card
 * whatever `overwrite` says; `conflicts` are what `overwrite` allows.
 */
export function planEdit(
  card: Card,
  set: CardEditSet,
  facts: { tags?: ChipAliasEntries; teamsLabel: string; fromPlayerName: string },
): CardPlan | { refusal: string } {
  const writes: CardWrites = {};
  const conflicts: string[] = [];
  const held = card.teamOnCardIds ?? [];
  const stamped = held.length === 0 && card.teamNoneConfirmedAt !== undefined;

  if (set.player) {
    const { fromPlayerId, toPlayerId } = set.player;
    const ids = card.playerIds ?? [];
    if (!(ids.includes(toPlayerId) && !ids.includes(fromPlayerId))) {
      if (!ids.includes(fromPlayerId)) return { refusal: notOnCardRefusal(facts.fromPlayerName) };
      Object.assign(writes, playerWrites(card, fromPlayerId, toPlayerId));
    }
  }

  if (set.cardNumber !== undefined) {
    const number = cleanCardNumberForWrite(set.cardNumber);
    if (number !== card.cardNumber) {
      conflicts.push(`number #${card.cardNumber}`);
      writes.cardNumber = number;
    }
  }

  if (set.printRun !== undefined && (set.printRun ?? undefined) !== card.printRun) {
    if (card.printRun !== undefined) conflicts.push(`/${card.printRun}`);
    writes.printRun = set.printRun;
  }

  if (set.teamIds !== undefined) {
    const wanted = [...new Set(set.teamIds)];
    if (!sameSet(held, wanted)) {
      if (held.length > 0) conflicts.push(facts.teamsLabel);
      else if (stamped) conflicts.push("No Team");
      writes.teamOnCardIds = wanted;
    }
  }

  // NEO-1109 — a stamped card still holding team text is not done: the write clears it.
  if (set.noTeam && !(stamped && (card.pendingTeamNames?.length ?? 0) === 0)) {
    if (held.length > 0) conflicts.push(facts.teamsLabel);
    writes.teamNone = true;
  }

  const stored = card.attributes ?? [];
  let chips = [...stored];
  const ops: ChipOp[] = [];
  const change = (op: ChipOp) => {
    ops.push(op);
    chips = applyChipOps(chips, [op], facts.tags);
  };
  const add = (token: string) => change({ add: token });
  const remove = (token: string) => change({ remove: token });

  for (const [token, wanted, label] of [
    ["RC", set.rookie, "the RC flag"],
    ["RELIC", set.relic, "the RELIC flag"],
    ["CASEHIT", set.caseHit, "the Case Hit flag"],
  ] as const) {
    if (wanted === undefined || wanted === hasAttribute(chips, token, facts.tags)) continue;
    if (wanted) {
      add(token);
    } else {
      // Turning a flag off replaces what the card says.
      conflicts.push(label);
      remove(token);
    }
  }

  if (set.shortPrint !== undefined) {
    const current = shortPrintOf(chips, facts.tags);
    if (set.shortPrint !== current) {
      if (current !== "none") conflicts.push(current);
      remove("SP");
      remove("SSP");
      if (set.shortPrint !== "none") add(set.shortPrint);
    }
  }

  let autographFormat: CardPlan["autographFormat"];
  if (set.autograph !== undefined) {
    const current = autographStateOf(card, facts.tags);
    const wanted = set.autograph;
    if (wanted !== current) {
      if (isAutographFormat(current)) {
        conflicts.push(`${current === "On Card" ? "an" : "a"} ${current} autograph`);
      }
      else if (current === "formatUnknown" && wanted === "none") conflicts.push("the AU flag");
      if (isAutographFormat(wanted)) autographFormat = wanted;
      else if (isAutographFormat(current)) autographFormat = "";
      if (wanted === "none") remove(AUTOGRAPH_CHIP);
      else if (!hasAttribute(chips, AUTOGRAPH_CHIP, facts.tags)) add(AUTOGRAPH_CHIP);
    }
  }

  return {
    writes,
    conflicts,
    ...(sameList(chips, stored) ? {} : { chipOps: ops }),
    ...(autographFormat !== undefined ? { autographFormat } : {}),
  };
}

/**
 * One swap against one card, or `null` when the card is no part of it: it does
 * not carry the player, or (a team swap) neither of the two teams. A swap names
 * the old value, so it never asks for `overwrite`.
 */
export function planSwap(card: Card, swap: CardSwap): CardPlan | null {
  const ids = card.playerIds ?? [];
  if (swap.kind === "player") {
    if (ids.includes(swap.fromPlayerId)) {
      return { writes: playerWrites(card, swap.fromPlayerId, swap.toPlayerId), conflicts: [] };
    }
    return ids.includes(swap.toPlayerId) ? { writes: {}, conflicts: [] } : null;
  }
  if (!ids.includes(swap.playerId)) return null;
  const held = card.teamOnCardIds ?? [];
  if (held.includes(swap.fromTeamId)) {
    return {
      writes: { teamOnCardIds: swapped(held, swap.fromTeamId, swap.toTeamId) },
      conflicts: [],
    };
  }
  return held.includes(swap.toTeamId) ? { writes: {}, conflicts: [] } : null;
}

// ─── carrying to parallels ─────────────────────────────────────────────────

/** Who a card is, beside its number: its players (linked and waiting) and its variation. */
export function cardIdentity(
  card: Pick<Card, "playerIds" | "pendingPlayerNames" | "cardVariation">,
): string {
  return JSON.stringify([
    [...(card.playerIds ?? [])].sort(),
    (card.pendingPlayerNames ?? []).map(normalizeEntityName).sort(),
    (card.cardVariation ?? "").trim(),
  ]);
}

/** `cardIdentity` as it reads once the edit has landed. */
export function cardIdentityAfter(card: Card, set: CardEditSet): string {
  if (!set.player) return cardIdentity(card);
  const { fromPlayerId, toPlayerId } = set.player;
  return cardIdentity({ ...card, playerIds: swapped(card.playerIds ?? [], fromPlayerId, toPlayerId) });
}

// ─── before and after ──────────────────────────────────────────────────────

export type CardNames = {
  players: ReadonlyMap<string, string>;
  teams: ReadonlyMap<string, string>;
};

const joined = (parts: ReadonlyArray<string>, by: string) =>
  parts.length > 0 ? parts.join(by) : null;

function snapshot(card: Card, names: CardNames): Record<CardChangeField, string | null> {
  const printed = new Map((card.playerLinks ?? []).map((l) => [l.playerId as string, l.nameOnCard]));
  const players = (card.playerIds ?? []).map((id) => {
    const name = names.players.get(id) ?? "";
    const onCard = printed.get(id);
    return onCard !== undefined && onCard !== name ? `${name} (printed ${onCard})` : name;
  });
  return {
    cardNumber: card.cardNumber,
    printRun: card.printRun === undefined ? null : `/${card.printRun}`,
    players: joined(players, " / "),
    teams: joined(
      (card.teamOnCardIds ?? []).map((id) => names.teams.get(id) ?? ""),
      " / ",
    ),
    noTeam: card.teamNoneConfirmedAt === undefined ? null : "No Team",
    flags: joined(card.attributes ?? [], ", "),
    autographFormat: card.features?.autographed ?? null,
    waitingNames: joined(
      [...(card.pendingPlayerNames ?? []), ...(card.pendingTeamNames ?? [])],
      ", ",
    ),
  };
}

/**
 * The fields that read differently, in a fixed order. Players and teams are also
 * changed when their ids are: two of them can share one name.
 */
export function cardChanges(before: Card, after: Card, names: CardNames): CardChange[] {
  const was = snapshot(before, names);
  const now = snapshot(after, names);
  const moved: Partial<Record<CardChangeField, boolean>> = {
    players: !sameList(before.playerIds ?? [], after.playerIds ?? []),
    teams: !sameList(before.teamOnCardIds ?? [], after.teamOnCardIds ?? []),
  };
  return (Object.keys(was) as CardChangeField[])
    .filter((field) => was[field] !== now[field] || moved[field] === true)
    .map((field) => ({ field, before: was[field], after: now[field] }));
}

// ─── cursors ───────────────────────────────────────────────────────────────

/** `value` as text, object keys sorted, so the same input reads the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** A short digest of a call's input (FNV-1a, two seeds): binds a cursor to it. */
export function inputKey(input: unknown): string {
  const text = stable(input);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}.${text.length.toString(36)}`;
}

/** Longest cursor read back. */
const CURSOR_MAX = 4096;

export function formatCursor(key: string, place: Record<string, unknown>): string {
  return JSON.stringify({ ...place, k: key });
}

/** The place in a cursor handed out for this input, or `null` for any other text. */
export function readCursor(raw: string, key: string): Record<string, unknown> | null {
  if (raw.length > CURSOR_MAX) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object") return null;
    const place = parsed as Record<string, unknown>;
    return place.k === key ? place : null;
  } catch {
    return null;
  }
}
