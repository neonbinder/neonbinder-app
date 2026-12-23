/**
 * NEO-942 (P3-B) — Match Cards answered on the server, for the MCP.
 *
 * D6 (Jason's plan decision): "Match Cards answers are actions replayed, never stored. The server seeds the
 * dialog's state from the parked batch (`seedState`), applies the agent's list of the dialog's own actions
 * through the dialog's own reducer, builds the result exactly as Confirm does (`handleConfirm`), and hands
 * [the replay] to the executor for the commit tail. One call carries every decision for a leaf (invariant
 * 9: no stored answers)."
 *
 * J4 (Jason, NEO-940: "We should not be keeping answers to anything."): nothing here writes a row. The
 * agent's actions travel in one call (and, for the commit, in the scheduler's args until it has run); the
 * state they act on is re-seeded from the parked batch every time, so an answer is never a record.
 *
 * J3 (Jason, NEO-940: "yes and there are many sources of checklists, so long as the agent feels it is
 * reliable it is acceptable but the agent must then be aware of the status if there are conflicts then
 * BSC/SL should be more trusted than an uploaded checklist."): every name and number option below carries
 * the source that said it, so the agent (and its guide) can apply that order. Nothing here picks for it:
 * the preselected choice is the dialog's own, and a tie stays for the operator.
 *
 * ## What is NOT here
 *
 * No rule. The seed is `serverSeed` (the dialog's own mount order), the reducer is the dialog's `reducer`
 * (the same wrapper the screen dispatches through, so the rows are ordered as they are on screen), the
 * result is `buildPairingResult` (the body of the dialog's Confirm). This module adds only the part a
 * person's hands do on a screen: pointing at a card. A card is pointed at by an opaque handle (B4: no
 * marketplace id in any MCP input or output), resolved against the seeded state at each step.
 *
 * ## The allowlist (B6)
 *
 * The agent may make only the choices an operator can make in the dialog: the actions
 * `CardPairingModal` itself dispatches from a click, a drag or a typed field. `serverActionValidator`
 * lists them and nothing else; `SET_TAGS`, `ABSORB` and `CHECKLIST_SOURCE` are applied by the seed in the
 * component's own mount order, never taken from a caller. `CHOOSE_NAME` is not in the list because the
 * dialog never dispatches it (its name picker dispatches `CHOOSE_NAME_VALUE`, which settles the pair's
 * side itself). An action the reducer leaves unchanged is refused, so a call never claims a choice that
 * changed nothing.
 */

import { v } from "convex/values";
import { stripInvisible } from "../stripInvisible";
import type { FetchSource, MatchCandidate } from "../setUp/matchCardsNeeded";
import {
  candidateKey,
  isChecklistTarget,
  isMarketplacePair,
  matchedRowNeedsYou,
  nameChoiceOf,
  numberChoiceOf,
  openChecklistRows,
  reducer,
} from "./pairingReducer";
import { buildPairingResult } from "./pairingConfirm";
import { serverSeed } from "./serverSeed";
import { streamedPairing } from "./streamedPairing";
import { unlinkableServerPair } from "../setUp/checklistMatchApply";
import type { Action, MatchedPair, State } from "./pairingState";
import type { PairingCard, PairingResult } from "./pairingTypes";

// ---------------------------------------------------------------------------
// Caps (S8: the actions travel in a scheduler's args until the commit has run)
// ---------------------------------------------------------------------------

/** Most actions one call may carry. */
export const MAX_ACTIONS = 500;
/** Most serialized bytes (UTF-8) the actions may take (a scheduled function's args outlive the call). */
export const MAX_ACTIONS_BYTES = 256 * 1024;
/** Longest handle or key text. A minted handle is `h_` + 12 hex. */
export const MAX_HANDLE_CHARS = 64;
/** Longest typed text (a card name, a number, a player name). */
export const MAX_TYPED_CHARS = 300;
/** Most names one `EDIT_PLAYERS` may carry (the reducer refuses more than `MAX_CARD_PLAYERS`). */
export const MAX_PLAYERS_PER_EDIT = 40;

/** Most cards a `questions` page lists. */
export const QUESTIONS_PAGE_DEFAULT = 100;
export const QUESTIONS_PAGE_MAX = 300;
/** Most dropped cards a preview lists by name (the count is always whole). */
export const MAX_DROPPED_LISTED = 500;

// ---------------------------------------------------------------------------
// The sentences (data, never thrown: the MCP flattens a thrown error)
// ---------------------------------------------------------------------------

/** Another admin's batch, or an actor who is not the caller (B6; production's "gone, fetch again"). */
export const FETCHED_BY_ANOTHER_ADMIN =
  "This row was fetched by another admin. Open it in the Build step to fetch it again as you.";
/** The batch the row parked on is gone (swept, replaced): production's refetch path. */
export const BATCH_GONE =
  "This row's fetched cards are gone. Open it in the Build step to fetch it again as you.";
/** A confirm for this row is already running (the lease): ask set_setup, do not confirm again. */
export const CONFIRMING =
  "This row is being confirmed already. Poll set_setup; it turns built, or failed with its sentence.";
/**
 * How long a confirm's tail may run: a Convex action's own limit (10 minutes). A tail the scheduler starts
 * with less than this left on its lease could outlive the lease, so it commits nothing.
 */
export const CONFIRM_ACTION_LIMIT_MS = 10 * 60 * 1000;
/** Headroom above the action limit a tail needs on its lease before it commits (clock skew, a slow start). */
export const CONFIRM_TAIL_MARGIN_MS = 60 * 1000;
/** The executor's kill switch is on (`SET_UP_EXECUTOR_PAUSED`): builds do not run. */
export const BUILDS_PAUSED = "Builds are paused right now. Nothing was confirmed: try again later.";
export const NOT_PARKED = "This row is not waiting on Match Cards (anymore).";
export const WRONG_SET = "That row is not part of this set.";
export const STALE_ATTEMPT = "This row moved on since you read it. Ask match_cards_questions again.";
export const STALE_BATCH = "The fetched cards changed since you read them. Ask match_cards_questions again.";
export const TOO_MANY_ACTIONS = `At most ${MAX_ACTIONS} actions a call.`;
export const ACTIONS_TOO_BIG = "Those actions are too large to send in one call. Split the work.";
export const LINKS_FAILED =
  "The checklist links could not be checked just now. Nothing is saved: try again.";

// ---------------------------------------------------------------------------
// The allowlist, as a Convex validator (the public function's args)
// ---------------------------------------------------------------------------

const handle = v.string();
const side = v.union(v.literal("bsc"), v.literal("sl"));

/**
 * One choice an operator makes in the dialog, naming its cards by handle. `pair` is the handle of a row of
 * Matched (the handle of its card); `card` any card in a column, on a shelf or in Matched; `row` a
 * checklist row. Index and key fields of the dialog's own actions become handles, resolved at replay.
 */
export const serverActionValidator = v.union(
  // The Unmatched columns: pair a card of the first column with one of the second.
  v.object({ type: v.literal("LINK"), bsc: handle, sl: handle }),
  v.object({ type: v.literal("UNLINK"), pair: handle }),
  // The name picker, by value (a name one of the row's sources said), and a name typed over the row.
  v.object({ type: v.literal("CHOOSE_NAME_VALUE"), pair: handle, value: v.string() }),
  v.object({ type: v.literal("RENAME"), pair: handle, cardName: v.string() }),
  // The number picker.
  v.object({ type: v.literal("CHOOSE_NUMBER"), card: handle, number: v.string() }),
  // The roster picker and the typed roster.
  v.object({
    type: v.literal("CHOOSE_PLAYERS"),
    pair: handle,
    side: v.union(v.literal("bsc"), v.literal("sportlots"), v.literal("custom")),
  }),
  v.object({ type: v.literal("EDIT_PLAYERS"), pair: handle, players: v.array(v.string()) }),
  // The keep shelves.
  v.object({ type: v.literal("KEEP"), side, card: handle }),
  v.object({ type: v.literal("KEEP_ALL"), side }),
  v.object({ type: v.literal("UNKEEP"), side, card: handle }),
  v.object({
    type: v.literal("RENAME_KEPT"),
    shelf: v.union(v.literal("bsc"), v.literal("sl"), v.literal("checklist")),
    /** A kept card's handle, or (on the checklist shelf) a checklist row's. */
    item: handle,
    cardName: v.string(),
  }),
  // The checklist column.
  v.object({ type: v.literal("KEEP_CHECKLIST"), row: handle }),
  v.object({ type: v.literal("KEEP_ALL_CHECKLIST") }),
  v.object({ type: v.literal("UNKEEP_CHECKLIST"), row: handle }),
  v.object({ type: v.literal("LINK_CHECKLIST"), row: handle, card: handle }),
  v.object({ type: v.literal("UNLINK_CHECKLIST"), card: handle }),
  v.object({ type: v.literal("UNLINK_SERVER_CHECKLIST"), card: handle }),
);

export type ServerAction = typeof serverActionValidator.type;

/** Every `type` the allowlist names, for the MCP's own schema and its test. */
export const SERVER_ACTION_TYPES = [
  "LINK",
  "UNLINK",
  "CHOOSE_NAME_VALUE",
  "RENAME",
  "CHOOSE_NUMBER",
  "CHOOSE_PLAYERS",
  "EDIT_PLAYERS",
  "KEEP",
  "KEEP_ALL",
  "UNKEEP",
  "RENAME_KEPT",
  "KEEP_CHECKLIST",
  "KEEP_ALL_CHECKLIST",
  "UNKEEP_CHECKLIST",
  "LINK_CHECKLIST",
  "UNLINK_CHECKLIST",
  "UNLINK_SERVER_CHECKLIST",
] as const satisfies readonly ServerAction["type"][];

/**
 * The size caps a validator cannot say (B6, S8). Null when the actions may be replayed; else the sentence.
 */
export function checkActionCaps(actions: readonly ServerAction[]): string | null {
  if (actions.length > MAX_ACTIONS) return TOO_MANY_ACTIONS;
  // Bytes, not UTF-16 units: a multi-byte name counts what it will weigh in the scheduler's args.
  if (new TextEncoder().encode(JSON.stringify(actions)).length > MAX_ACTIONS_BYTES) return ACTIONS_TOO_BIG;
  for (const action of actions) {
    for (const value of Object.values(action)) {
      if (typeof value === "string" && value.length > MAX_TYPED_CHARS) return "A value is too long.";
      if (Array.isArray(value)) {
        if (value.length > MAX_PLAYERS_PER_EDIT) return "A list is too long.";
        for (const item of value) {
          if (typeof item === "string" && item.length > MAX_TYPED_CHARS) return "A value is too long.";
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Handles (B4)
// ---------------------------------------------------------------------------

async function sha12(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const byte of new Uint8Array(digest).slice(0, 6)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/**
 * The opaque handle of a card or a checklist row: `h_` + 12 hex of SHA-256 over the leaf, the batch, the
 * kind and the key. It names no marketplace id and means nothing outside this batch: a new batch has new
 * handles, so an old answer cannot land on new cards.
 *
 * Why unsalted (a security audit asked; deliberately no HMAC): a handle is batch-scoped and resolves only
 * against this batch's own seeded book, so one means nothing anywhere else. The only thing that could be
 * recovered from one is the key it hashes (a candidate id or a place in a list), and the same admin, the
 * only caller the gate lets in, can already read those refs through the admin-gated candidate queries.
 * A salt would add a secret to keep and nothing to protect.
 */
export async function handleOf(
  leafId: string,
  batchId: string,
  kind: "card" | "row",
  key: string,
): Promise<string> {
  return `h_${await sha12(`${leafId}\u0000${batchId}\u0000${kind}\u0000${key}`)}`;
}

/** The key a checklist row answers to: its candidate's id when it has one, else its place in the list. */
export function rowKeyOf(card: PairingCard, index: number): string {
  return card.checklistRowId ?? `#row${index}`;
}

/**
 * Handles for everything the seeded state holds. A handle shared by two items (two cards with one key)
 * is `ambiguous`: naming it is refused, which leaves those cards to the operator (a tie is never given
 * to the first).
 */
export type HandleBook = {
  cardKey: Map<string, string>;
  rowKey: Map<string, string>;
  ambiguous: Set<string>;
  cardHandle: (key: string) => string;
  rowHandle: (key: string) => string;
};

export async function buildHandleBook(state: State, leafId: string, batchId: string): Promise<HandleBook> {
  const cardKey = new Map<string, string>();
  const rowKey = new Map<string, string>();
  const ambiguous = new Set<string>();
  const byCard = new Map<string, string>();
  const byRow = new Map<string, string>();
  const cards = [
    ...state.unmatchedBsc,
    ...state.unmatchedSl,
    ...state.keptBsc,
    ...state.keptSl,
    ...state.matched.map((m) => m.card),
  ];
  const cardKeys = [...new Set(cards.map(candidateKey))];
  const countOf = new Map<string, number>();
  for (const c of cards) countOf.set(candidateKey(c), (countOf.get(candidateKey(c)) ?? 0) + 1);
  const cardHandles = await Promise.all(cardKeys.map((key) => handleOf(leafId, batchId, "card", key)));
  cardKeys.forEach((key, i) => {
    const h = cardHandles[i];
    byCard.set(key, h);
    if (cardKey.has(h)) ambiguous.add(h);
    cardKey.set(h, key);
  });
  // Two cards in one list with one key are a tie on identity: both stay out of reach.
  const inList = (list: readonly PairingCard[]) => {
    const seen = new Set<string>();
    for (const c of list) {
      const key = candidateKey(c);
      if (seen.has(key)) ambiguous.add(byCard.get(key)!);
      seen.add(key);
    }
  };
  inList(state.unmatchedBsc);
  inList(state.unmatchedSl);
  inList(state.keptBsc);
  inList(state.keptSl);
  inList(state.matched.map((m) => m.card));
  const rowKeys = state.checklistCards.map(rowKeyOf);
  const rowHandles = await Promise.all(rowKeys.map((key) => handleOf(leafId, batchId, "row", key)));
  rowKeys.forEach((key, i) => {
    const h = rowHandles[i];
    byRow.set(key, h);
    if (rowKey.has(h)) ambiguous.add(h);
    rowKey.set(h, key);
  });
  return {
    cardKey,
    rowKey,
    ambiguous,
    cardHandle: (key) => byCard.get(key) ?? "",
    rowHandle: (key) => byRow.get(key) ?? "",
  };
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

/** What `getReadyCandidates` hands back: the caller's own batch for a leaf. */
export type StagedBatch = {
  batchId?: string;
  total: number;
  cards: readonly MatchCandidate[];
};

/**
 * The dialog's state for a parked row, as the Build step's dialog opens it (`BuildDialogs.MatchCardsDialog`:
 * `streamedPairing` over the stored batch, the checklist a source when the fetch said so, no tag
 * vocabulary, the batch whole). Null when the batch is empty.
 */
export function seedFromBatch(batch: StagedBatch, sources: readonly FetchSource[] | undefined): State | null {
  const initialData = streamedPairing(batch);
  if (!initialData) return null;
  return serverSeed(initialData, {
    tags: undefined,
    checklistSource: sources?.includes("checklist") === true,
  });
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

export type ReplayRefusal = { at: number; reason: string };

const UNKNOWN_HANDLE = "That handle is not one of this batch's cards. Ask match_cards_questions again.";
const AMBIGUOUS_HANDLE = "That handle names more than one card, so it is left for the admin.";
const NOT_MATCHED_NOW = "That card is not a matched row at this point in the list.";
const NO_CHANGE = "This choice changes nothing, so it was refused.";

type Resolved = { ok: true; action: Action } | { ok: false; reason: string };

function cardKeyFor(book: HandleBook, h: string): { key: string } | { reason: string } {
  if (h.length > MAX_HANDLE_CHARS) return { reason: UNKNOWN_HANDLE };
  const key = book.cardKey.get(h);
  if (key === undefined) return { reason: UNKNOWN_HANDLE };
  if (book.ambiguous.has(h)) return { reason: AMBIGUOUS_HANDLE };
  return { key };
}

/** The place of a row in the CURRENT state (an unlinked server row is appended, so the index can move). */
function rowIndexFor(book: HandleBook, state: State, h: string): { index: number } | { reason: string } {
  if (h.length > MAX_HANDLE_CHARS) return { reason: UNKNOWN_HANDLE };
  const key = book.rowKey.get(h);
  if (key === undefined) return { reason: UNKNOWN_HANDLE };
  if (book.ambiguous.has(h)) return { reason: AMBIGUOUS_HANDLE };
  const index = state.checklistCards.findIndex((c, i) => rowKeyOf(c, i) === key);
  return index === -1 ? { reason: UNKNOWN_HANDLE } : { index };
}

/** The place of a Matched row in the CURRENT state: it moves as rows are linked, unlinked and re-sorted. */
function pairIndexFor(book: HandleBook, state: State, h: string): { index: number } | { reason: string } {
  const found = cardKeyFor(book, h);
  if ("reason" in found) return found;
  const hits = state.matched.flatMap((m, i) => (candidateKey(m.card) === found.key ? [i] : []));
  if (hits.length === 0) return { reason: NOT_MATCHED_NOW };
  if (hits.length > 1) return { reason: AMBIGUOUS_HANDLE };
  return { index: hits[0] };
}

const typed = (text: string): string => stripInvisible(text);

/** One allowlisted action, its handles resolved against `state`, as the dialog's own action. */
export function resolveAction(book: HandleBook, state: State, action: ServerAction): Resolved {
  const card = (h: string) => cardKeyFor(book, h);
  const fail = (reason: string): Resolved => ({ ok: false, reason });
  switch (action.type) {
    case "LINK": {
      const bsc = card(action.bsc);
      if ("reason" in bsc) return fail(bsc.reason);
      const sl = card(action.sl);
      if ("reason" in sl) return fail(sl.reason);
      return { ok: true, action: { type: "LINK", bscKey: bsc.key, slKey: sl.key } };
    }
    case "UNLINK":
    case "CHOOSE_PLAYERS":
    case "EDIT_PLAYERS":
    case "CHOOSE_NAME_VALUE":
    case "RENAME": {
      const at = pairIndexFor(book, state, action.pair);
      if ("reason" in at) return fail(at.reason);
      switch (action.type) {
        case "UNLINK":
          return { ok: true, action: { type: "UNLINK", index: at.index } };
        case "CHOOSE_PLAYERS":
          return { ok: true, action: { type: "CHOOSE_PLAYERS", index: at.index, side: action.side } };
        case "EDIT_PLAYERS":
          return {
            ok: true,
            action: { type: "EDIT_PLAYERS", index: at.index, players: action.players.map(typed) },
          };
        case "CHOOSE_NAME_VALUE":
          return { ok: true, action: { type: "CHOOSE_NAME_VALUE", index: at.index, value: typed(action.value) } };
        default:
          return { ok: true, action: { type: "RENAME", index: at.index, cardName: typed(action.cardName) } };
      }
    }
    case "CHOOSE_NUMBER": {
      const found = card(action.card);
      if ("reason" in found) return fail(found.reason);
      return { ok: true, action: { type: "CHOOSE_NUMBER", cardKey: found.key, number: typed(action.number) } };
    }
    case "KEEP":
    case "UNKEEP": {
      const found = card(action.card);
      if ("reason" in found) return fail(found.reason);
      return { ok: true, action: { type: action.type, side: action.side, key: found.key } };
    }
    case "KEEP_ALL":
      return { ok: true, action: { type: "KEEP_ALL", side: action.side } };
    case "KEEP_ALL_CHECKLIST":
      return { ok: true, action: { type: "KEEP_ALL_CHECKLIST" } };
    case "KEEP_CHECKLIST":
    case "UNKEEP_CHECKLIST": {
      const at = rowIndexFor(book, state, action.row);
      if ("reason" in at) return fail(at.reason);
      return { ok: true, action: { type: action.type, rowIndex: at.index } };
    }
    case "LINK_CHECKLIST": {
      const at = rowIndexFor(book, state, action.row);
      if ("reason" in at) return fail(at.reason);
      const found = card(action.card);
      if ("reason" in found) return fail(found.reason);
      return { ok: true, action: { type: "LINK_CHECKLIST", rowIndex: at.index, cardKey: found.key } };
    }
    case "UNLINK_CHECKLIST":
    case "UNLINK_SERVER_CHECKLIST": {
      const found = card(action.card);
      if ("reason" in found) return fail(found.reason);
      return { ok: true, action: { type: action.type, cardKey: found.key } };
    }
    case "RENAME_KEPT": {
      const cardName = typed(action.cardName);
      if (action.shelf === "checklist") {
        const at = rowIndexFor(book, state, action.item);
        if ("reason" in at) return fail(at.reason);
        return { ok: true, action: { type: "RENAME_KEPT", shelf: "checklist", id: String(at.index), cardName } };
      }
      const found = card(action.item);
      if ("reason" in found) return fail(found.reason);
      return { ok: true, action: { type: "RENAME_KEPT", shelf: action.shelf, id: found.key, cardName } };
    }
  }
}

/**
 * The agent's actions, replayed through the dialog's own reducer in the order given. The first action that
 * names something unknown, ambiguous or already settled, or that the reducer leaves unchanged, refuses the
 * whole list (`at` is its place): a call is all of its choices or none, so a half-answered leaf never
 * reaches Confirm.
 */
export function replayActions(
  seed: State,
  book: HandleBook,
  actions: readonly ServerAction[],
): { ok: true; state: State } | ({ ok: false } & ReplayRefusal) {
  let state = seed;
  for (let at = 0; at < actions.length; at++) {
    const resolved = resolveAction(book, state, actions[at]);
    if (!resolved.ok) return { ok: false, at, reason: resolved.reason };
    const next = reducer(state, resolved.action);
    // "A no-op action returns the same reference" (the dialog's own wrapper): the dialog would have shown
    // nothing happen, so the agent is told rather than believing a choice was made.
    if (next === state) return { ok: false, at, reason: NO_CHANGE };
    state = next;
  }
  return { ok: true, state };
}

// ---------------------------------------------------------------------------
// What Confirm would save (the preview)
// ---------------------------------------------------------------------------

export type DroppedCard = {
  /** "column" (a marketplace card left in an Unmatched column) or "checklistRow". */
  from: "column" | "checklistRow";
  number: string;
  name: string;
};

export type ConfirmSummary = {
  /** Marketplace pairs and one-marketplace cards the checklist paired: the Matched section. */
  matched: number;
  /** Cards kept on a shelf (a marketplace card, or a checklist row, kept by hand or by NB). */
  kept: number;
  /** Cards Confirm commits. */
  saved: number;
  /** Cards Confirm drops: still in an Unmatched column, or an unkept checklist row. */
  dropped: number;
  droppedCards: DroppedCard[];
  droppedOmitted: number;
};

/** What `result` commits and what the state drops. The counts are whole; the list is capped. */
export function summarize(state: State, result: PairingResult): ConfirmSummary {
  const droppedAll: DroppedCard[] = [
    ...state.unmatchedBsc.map((c) => ({ from: "column" as const, number: c.cardNumber, name: c.cardName })),
    ...state.unmatchedSl.map((c) => ({ from: "column" as const, number: c.cardNumber, name: c.cardName })),
    ...openChecklistRows(state).map((i) => ({
      from: "checklistRow" as const,
      number: state.checklistCards[i]?.cardNumber ?? "",
      name: state.checklistCards[i]?.cardName ?? "",
    })),
  ];
  return {
    matched: state.matched.length,
    kept: state.keptBsc.length + state.keptSl.length + state.checklistKept.length,
    saved: result.cards.length,
    dropped: droppedAll.length,
    droppedCards: droppedAll.slice(0, MAX_DROPPED_LISTED),
    droppedOmitted: Math.max(0, droppedAll.length - MAX_DROPPED_LISTED),
  };
}

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

type SourcedValue = { source: string; value: string };

export type QuestionItem = {
  /** What the item is: a Matched row that needs you, a card in an Unmatched column, or an open checklist row. */
  kind: "matched" | "unmatched" | "checklistRow";
  /** The handle every action names this item by (a checklist row has its own kind of handle). */
  handle: string;
  number: string;
  name: string;
  /** Which column an unmatched card sits in ("bsc" or "sl": the dialog's own names for them). */
  column?: "bsc" | "sl";
  players?: string[];
  teams?: string[];
  /** A Matched row's confidence (0 to 1; 0 is a hand link) and how the server paired it. */
  confidence?: number;
  pairedBy?: string;
  /** Both marketplaces hold the pair, or one marketplace and the checklist. */
  pairOf?: "marketplaces" | "marketplaceAndChecklist";
  /** The names on offer, who said each, and the one the dialog preselects. */
  names?: { options: SourcedValue[]; chosen: string };
  /** The numbers on offer, who printed each, and the one the rule preselects. */
  numbers?: { options: SourcedValue[]; chosen: string; differ: boolean };
  /** The two marketplaces' player lists, when they disagree, and the side the dialog preselects. */
  roster?: { bsc: string[]; sportlots: string[]; chosen: "bsc" | "sportlots" | "custom" };
  /** The publisher's checklist row this card is paired with. */
  checklist?: { number: string; players: string[]; teams: string[]; confidence?: number };
  /** The checklist and the marketplaces disagree about the card's players or teams (Tidy Up settles it). */
  checklistDisagrees?: boolean;
  /** The set already holds this card (a link, never a new card). */
  inSet?: boolean;
  /** The kinds of action that may be sent for this item. */
  actions: ServerAction["type"][];
};

export type QuestionCounts = {
  matched: number;
  matchedNeedYou: number;
  unmatchedBsc: number;
  unmatchedSl: number;
  checklistRowsOpen: number;
  kept: number;
};

const ROUND = (n: number) => Math.round(n * 100) / 100;

/**
 * What a parked row asks of the operator, in the order the dialog lists it: the Matched rows that still
 * need them (`matchedRowNeedsYou`, the dialog's own "only cards that need you" rule), the two Unmatched
 * columns and the open checklist rows. Handles name each item. Nothing here chooses.
 */
export function questionItems(
  state: State,
  sources: readonly FetchSource[],
  book: HandleBook,
): { items: QuestionItem[]; counts: QuestionCounts } {
  const items: QuestionItem[] = [];
  const sourcedChoices = (choices: readonly { value: string; sources: string[] }[]): SourcedValue[] =>
    choices.flatMap((choice) => choice.sources.map((source) => ({ source, value: choice.value })));
  // A checklist row may be linked to a card the server paired with no row (`isChecklistTarget`).
  const anyTarget = [
    ...state.unmatchedBsc,
    ...state.unmatchedSl,
    ...state.keptBsc,
    ...state.keptSl,
    ...state.matched.map((m) => m.card),
  ].some((c) => isChecklistTarget(state, c));

  const matchedItem = (m: MatchedPair): QuestionItem => {
    const c = m.card;
    const names = nameChoiceOf(state, m);
    const numbers = numberChoiceOf(state, c);
    const rowIndex = state.checklistLinks.get(candidateKey(c));
    const row = rowIndex === undefined ? undefined : state.checklistRows?.[rowIndex];
    const paired = c.checklistLink?.row;
    const actions: ServerAction["type"][] = ["RENAME"];
    if (isMarketplacePair(c)) actions.push("UNLINK");
    if (names) actions.push("CHOOSE_NAME_VALUE");
    if (numbers) actions.push("CHOOSE_NUMBER");
    if (m.playersConflict) actions.push("CHOOSE_PLAYERS", "EDIT_PLAYERS");
    if (unlinkableServerPair(c)) actions.push("UNLINK_SERVER_CHECKLIST");
    if (rowIndex !== undefined) actions.push("UNLINK_CHECKLIST");
    return {
      kind: "matched",
      handle: book.cardHandle(candidateKey(c)),
      number: c.cardNumber,
      name: c.cardName,
      ...(c.players ? { players: c.players } : {}),
      ...(c.teams ? { teams: c.teams } : {}),
      confidence: ROUND(m.confidence),
      ...(m.pairedBy ? { pairedBy: m.pairedBy } : {}),
      pairOf: isMarketplacePair(c) ? "marketplaces" : "marketplaceAndChecklist",
      ...(names ? { names: { options: sourcedChoices(names.choices), chosen: names.chosen } } : {}),
      ...(numbers
        ? {
            numbers: {
              options: sourcedChoices(numbers.choices),
              chosen: numbers.chosen,
              differ: numbers.disagree,
            },
          }
        : {}),
      ...(m.playersConflict
        ? {
            roster: {
              bsc: [...m.playersConflict.bsc],
              sportlots: [...m.playersConflict.sportlots],
              chosen: m.playersConflict.chosen,
            },
          }
        : {}),
      ...(row || paired
        ? {
            checklist: {
              number: (row ?? paired)!.number,
              players: [...(row ?? paired)!.players],
              teams: [...(row ?? paired)!.teams],
              ...(c.checklistLink?.confidence !== undefined ? { confidence: ROUND(c.checklistLink.confidence) } : {}),
            },
          }
        : {}),
      ...(c.checklistConflict ? { checklistDisagrees: true } : {}),
      ...(c.nbCardId ? { inSet: true } : {}),
      actions,
    };
  };

  const needYou = state.matched.filter((m) => matchedRowNeedsYou(state, m, sources));
  for (const m of needYou) items.push(matchedItem(m));

  const column = (list: readonly PairingCard[], which: "bsc" | "sl") => {
    for (const c of list) {
      const actions: ServerAction["type"][] = ["KEEP"];
      if (which === "bsc" ? state.unmatchedSl.length > 0 : state.unmatchedBsc.length > 0) actions.push("LINK");
      if (isChecklistTarget(state, c) && openChecklistRows(state).length > 0) actions.push("LINK_CHECKLIST");
      items.push({
        kind: "unmatched",
        handle: book.cardHandle(candidateKey(c)),
        number: c.cardNumber,
        name: c.cardName,
        column: which,
        ...(c.players ? { players: c.players } : {}),
        ...(c.teams ? { teams: c.teams } : {}),
        ...(c.nbCardId ? { inSet: true } : {}),
        actions,
      });
    }
  };
  column(state.unmatchedBsc, "bsc");
  column(state.unmatchedSl, "sl");

  for (const i of openChecklistRows(state)) {
    const row = state.checklistCards[i];
    const actions: ServerAction["type"][] = [];
    if (!row.nbCardId) actions.push("KEEP_CHECKLIST");
    if (anyTarget) actions.push("LINK_CHECKLIST");
    items.push({
      kind: "checklistRow",
      handle: book.rowHandle(rowKeyOf(row, i)),
      number: row.cardNumber,
      name: row.cardName,
      ...(row.players ? { players: row.players } : {}),
      ...(row.teams ? { teams: row.teams } : {}),
      ...(row.nbCardId ? { inSet: true } : {}),
      actions,
    });
  }
  return {
    items,
    counts: {
      matched: state.matched.length,
      matchedNeedYou: needYou.length,
      unmatchedBsc: state.unmatchedBsc.length,
      unmatchedSl: state.unmatchedSl.length,
      checklistRowsOpen: openChecklistRows(state).length,
      kept: state.keptBsc.length + state.keptSl.length + state.checklistKept.length,
    },
  };
}


// ---------------------------------------------------------------------------
// The whole replay: batch + actions -> what Confirm would commit
// ---------------------------------------------------------------------------

export type ReplayOutcome =
  | { ok: true; state: State; result: PairingResult; summary: ConfirmSummary }
  | { ok: false; reason: string; at?: number };

/**
 * Seeds the dialog's state from a parked batch, replays the actions through the dialog's reducer and builds
 * what its Confirm would hand back (`buildPairingResult`, the body of `handleConfirm`). The one function
 * both the call that previews or schedules (`matchCards.confirm`) and the commit tail
 * (`setUpExecutor.confirmTail`) run, so a preview and its commit cannot disagree. Writes nothing.
 *
 * `resolveChecklistPairs` is `applyPublishedChecklistPairs`, asked as the caller or the actor.
 */
export async function replayToResult(input: {
  leafId: string;
  batchId: string;
  batch: StagedBatch;
  sources: readonly FetchSource[] | undefined;
  actions: readonly ServerAction[];
  resolveChecklistPairs: Parameters<typeof buildPairingResult>[1]["resolveChecklistPairs"];
}): Promise<ReplayOutcome> {
  const seed = seedFromBatch(input.batch, input.sources);
  if (!seed) return { ok: false, reason: BATCH_GONE };
  const book = await buildHandleBook(seed, input.leafId, input.batchId);
  const replayed = replayActions(seed, book, input.actions);
  if (!replayed.ok) return { ok: false, reason: replayed.reason, at: replayed.at };
  const outcome = await buildPairingResult(replayed.state, {
    resolveChecklistPairs: input.resolveChecklistPairs,
  });
  if (!outcome.ok) return { ok: false, reason: LINKS_FAILED };
  return {
    ok: true,
    state: replayed.state,
    result: outcome.result,
    summary: summarize(replayed.state, outcome.result),
  };
}
