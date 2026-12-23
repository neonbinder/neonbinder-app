/**
 * The Match Cards dialog's state and action types, moved verbatim out of
 * `components/SetSelector/CardPairingModal.tsx` (NEO-940) so the reducer is
 * callable from `convex/`.
 */
import type {
  NameDisagreement,
  PlayersDisagreement,
} from "../../../lib/cards/card-name";
import type { AttributeTagMap } from "../attributeTags";
import type { ChecklistLinkRow } from "../../../components/SetSelector/checklist-match-apply";
import type { MatchCandidate } from "../../../components/SetSelector/match-cards-needed";
import type { PairingCard } from "./pairingTypes";

/**
 * NEO-189 — the two marketplaces disagree about WHO IS ON the card.
 *
 * Found in live 2021 Topps data: SportLots has "Mike Yastrzemski|Carl
 * Yastrzemski · SSSP" where BSC has a bare "#227c Mike Yastrzemski". The card
 * is Carl — a "Legend" short print whose variation pictures a different player
 * than the base card, which is a standard modern convention (2021 Topps #52 is
 * Archie Bradley; 52b/c/d are Mickey Mantle). Merging those rows used to hand
 * the pair BSC's less-informative name and drop the fact that it is Carl, and
 * the first anyone hears of it is a returned listing.
 *
 * We do not guess which name is right — that is the rule this whole feature
 * runs on (`resolveVariationParents` reports `unresolvedStems` rather than
 * picking a parent; `suggestVariationPairings` leaves un-confident pairs
 * alone). So both names are kept, the row says so, and the operator decides.
 *
 * The two names plus WHICH ONE IS WINNING. The pair of names is the wire type
 * (`NameDisagreement`); `chosen` is this screen's own state and is never sent
 * or received — the server reports the disagreement, an operator settles it.
 *
 * This lives on the PAIR, not on the card. `PairingCard` is what `onConfirm`
 * hands on to `resolveEntities` and `commitCardChecklist`, and a card that has
 * reached that point has one name, not a choice still open — so the choice is
 * kept off it deliberately rather than incidentally.
 */
export type NameConflict = NameDisagreement & {
  /** Whose name the merged card is carrying right now. */
  chosen: "bsc" | "sportlots" | "custom";
  /**
   * A name the OPERATOR typed, when neither marketplace had it right.
   *
   * Both marketplaces getting a card wrong is not hypothetical — that is the
   * same class of error the whole conflict control exists for, one step
   * further along, and the operator is the only party on this screen who can
   * see the card. So `RENAME` on a conflicted row does not simply overwrite
   * `card.cardName` and leave a radiogroup claiming BSC's name is winning: it
   * becomes a THIRD option in the same group, checked, with the two
   * marketplace names still one click away.
   *
   * Defined only once the operator has typed something that is neither
   * marketplace's name, and `custom !== undefined` is exactly the condition
   * under which the third radio renders. That keeps the group's invariant —
   * every option is reachable, exactly one is checked — a property of the
   * data rather than of the render.
   *
   * It is deliberately NOT cleared when the operator switches back to BSC or
   * SportLots: their typed name stays on offer, so the choice is as reversible
   * as the original two-way one already was.
   */
  custom?: string;
};

/**
 * NEO-251 — the roster equivalent of `NameConflict`, and deliberately its
 * mirror image rather than a variation on it.
 *
 * Same three options (BSC, SportLots, a list the operator typed), same
 * `chosen`-lives-on-the-pair rule, same reversibility right up to Confirm. The
 * one difference is the shape of the value: a LIST rather than a string, which
 * is why `custom` is `string[]` and why "did the operator just retype one of
 * the marketplace answers?" is decided by `playersKey` rather than by string
 * equality — two sides listing the same two players in a different order are
 * the same answer, and treating the reordering as a third option would put an
 * unreachable-by-meaning choice in the group.
 *
 * That fold is a KNOWN divergence from `RENAME`, which matches on the exact
 * trimmed string precisely so that a typed "José Ramírez" is not swallowed as
 * "you picked BSC's Jose Ramirez". `playersKey` folds diacritics, so the same
 * correction typed into the roster field IS swallowed. It is the contract this
 * screen was specified against (order-insensitivity is the dominant case for a
 * list); flagged here so the trade is visible rather than discovered.
 */
export type PlayersConflict = PlayersDisagreement & {
  /** Whose roster the merged card is carrying right now. */
  chosen: "bsc" | "sportlots" | "custom";
  /** A roster the OPERATOR typed, when neither marketplace had it right. */
  custom?: string[];
  /**
   * NEO-251 — the side the NB row this card matches ALREADY carries, i.e.
   * how this same disagreement was settled on an earlier sync.
   *
   * Displayed, never applied. See `PairingCard.playersConflict`.
   */
  preferred?: "bsc" | "sportlots";
};

/**
 * A pair as it ARRIVES — off the streamed `checklistCandidates` query, which
 * is the only wire the cards travel now that `fetchCardChecklist` returns just
 * a count and a message.
 *
 * Distinct from `MatchedPair` on purpose: an incoming pair has no `chosen`,
 * because nobody has chosen yet. `seedMatched` turns one into the other.
 */
export type IncomingPair = {
  card: PairingCard;
  confidence: number;
  /**
   * NEO-717 — which lookup paired the two halves (`ReadyCandidate.pairedBy`);
   * missing = written before NEO-640. Read only by the "only cards that need
   * you" filter, through `cardNeedsOperator`. Never reaches `onConfirm`.
   */
  pairedBy?: MatchCandidate["pairedBy"];
};

/**
 * The candidates snapshot this dialog opens on, and keeps receiving.
 *
 * Named rather than inlined on the props so `seedState` — the reducer's lazy
 * initializer, which lives outside the component — can take it by type.
 */
export type PairingInitialData = {
  /**
   * Pairs the server already merged. Typed as INCOMING — no `chosen`, because
   * nobody has chosen yet; `seedMatched` derives that here (NEO-199).
   */
  autoMatched: IncomingPair[];
  unmatchedBsc: PairingCard[];
  unmatchedSl: PairingCard[];
  /**
   * NEO-496 — publisher checklist rows no marketplace card paired
   * (`checklistOnly` candidates). Optional: a fetch with no checklist has none.
   */
  checklistOnly?: PairingCard[];
};

/**
 * NEO-591 — where a Keeping-shelf row came from, so `renderCardRow` can draw
 * it like a Matched row and Remove can send it back. `key` is its React key
 * and edit handle (a checklist row has no marketplace ref to be keyed by).
 */
export type ShelfRow = {
  kind: "bsc" | "sl" | "checklist";
  /** The card's `candidateKey`, or the checklist row's index. */
  id: string;
  key: string;
};

export type MatchedPair = {
  card: PairingCard;
  confidence: number;
  /** NEO-717 — see `IncomingPair.pairedBy`. Absent on a hand link. */
  pairedBy?: MatchCandidate["pairedBy"];
  /**
   * NEO-591 — the operator linked a checklist row to this one-marketplace
   * card by hand, and it moved up from where it was (its column, or the
   * Keeping shelf where they had kept it). Unlink puts it back there. Never on
   * the wire: `state.matched` is read for its `card` only.
   */
  linkedFrom?: "column" | "kept";
  /**
   * Set on ANY merged pair whose two sides name the card differently —
   * hand-linked here by `LINK`, or auto-matched server-side and carried over on
   * `PairingCard.nameConflict` (NEO-199).
   *
   * Both paths run the same `conflictingNames`, so "these two marketplaces
   * disagree" means one thing on this screen regardless of who did the merging.
   * That matters more for the auto path than the manual one: most of a 660-row
   * set auto-matches, so a guard that only covered the leftovers would have
   * been a screen that looks like it is protecting you and mostly is not.
   */
  nameConflict?: NameConflict;
  /**
   * NEO-251 — set on ANY merged pair whose two sides list different PLAYERS,
   * from either path, under the same rule as `nameConflict` above.
   *
   * Both can be set on one row: the marketplaces can disagree about the title
   * AND about the roster, and they are two decisions, so the row shows two
   * controls.
   */
  playersConflict?: PlayersConflict;
  /**
   * NEO-251 — has the operator made a DECISION about this row in this session?
   *
   * Set by any of the four settle actions (`CHOOSE_NAME`, `CHOOSE_PLAYERS`,
   * `RENAME`, `EDIT_PLAYERS`), and it is the reason the row's conflict is
   * withheld from `conflictsByIndex` at Confirm — see `PairingResult`.
   *
   * ## Why `chosen` cannot answer this
   *
   * The obvious test — "`chosen` has moved off its `"bsc"` default" — is wrong
   * in the one direction that costs data. An operator whose NB row already
   * carries SportLots' roster (they settled it on a previous sync) can open
   * this screen and deliberately pick BSC. That is a real decision, and it
   * leaves `chosen === "bsc"`: identical, from the outside, to a row nobody
   * looked at. Treated as untouched, the diff suppresses the field and their
   * re-pick is discarded in silence.
   *
   * So this is a record of the GESTURE, not of the value it produced. It is
   * therefore also set when the operator clicks the pill that is already
   * checked — that dispatch is otherwise a no-op, and it is exactly the shape
   * the re-pick takes.
   *
   * Deliberately NOT set by a refused or empty edit. A blank field, an
   * over-length name and a re-typed identical value all return the same state
   * object; nothing was decided, so nothing is recorded.
   *
   * `countPairingEdits` is intentionally left reading `chosen`/`custom`
   * instead: it answers "how much work would a discard throw away", and a bare
   * re-pick of the default changes nothing that a re-open would not reproduce.
   */
  touched?: boolean;
};

export type State = {
  matched: MatchedPair[];
  unmatchedBsc: PairingCard[];
  unmatchedSl: PairingCard[];
  keptBsc: PairingCard[];
  keptSl: PairingCard[];
  /**
   * NEO-220 — `candidateKey` of every pair that ARRIVED matched: the seed plus
   * everything `ABSORB` has folded in since. Never pruned.
   *
   * It exists so the discard confirm can count an auto-pair the operator took
   * apart, which nothing else in this state can see: after `UNLINK` both halves
   * sit in the unmatched columns looking exactly like cards that never matched.
   * A discard count blind to that would read 0 on a session whose entire work
   * was correcting the server's matches, and a confirm that says "nothing to
   * lose" while there is is worse than no confirm at all.
   *
   * Carried on the state rather than in a ref beside it because `ordered` and
   * every reducer case already thread the state through; a parallel ref would
   * be one more thing to keep in sync with `ABSORB`.
   */
  seedMatchedKeys: Set<string>;
  /**
   * NEO-591 (variations) — `candidateKey` of every marketplace card that
   * ARRIVED pre-kept (`preKept`), and `checklistPreKept` the same for
   * checklist rows (row indices). Like `seedMatchedKeys`, never pruned: the
   * server's own Keeping is not the operator's work, but taking one out is.
   */
  preKeptKeys: Set<string>;
  checklistPreKept: number[];
  /**
   * NEO-591 — the number the operator picked for a card whose checklist row
   * they linked by hand: `candidateKey` to number. A card the server paired
   * carries its number on `cardNumber` (the picker writes it there); a hand
   * link changes nothing until Confirm, so the pick waits here and
   * `applyChecklistAnswers` applies it.
   */
  numberPicks: Map<string, string>;
  /**
   * NEO-591 — the name the operator picked for a card whose checklist row has
   * a different one (hand-linked or the server's pairing): `candidateKey` to
   * name. The card keeps its own name until Confirm, which saves the pick as
   * the card's name and counts it as the answer to the wizard's "Checklist
   * disagreements" question about the same player. Dropped on Unlink, like a
   * number pick.
   */
  namePicks: Map<string, string>;
  /**
   * NEO-591 — the number a minted card arrived with, remembered the first
   * time the operator picks another so the picker can offer it again.
   */
  mintedNumbers: Map<string, string>;
  /**
   * NEO-341 — has an `ABSORB` carried the parent's word that this fetch's
   * whole batch, with every team lookup landed, has reached the client?
   *
   * Latched (once true it stays true for this instance, which is one per
   * fetch) and carried HERE rather than read off the prop at click time, so it
   * can only turn true in the same dispatch that folds in the teams it vouches
   * for: Confirm can never read a state that has the flag but not the last
   * chunk's teams.
   */
  streamSettled: boolean;
  /**
   * NEO-490 / NEO-496 — the publisher's checklist rows no card paired, as the
   * dialog lists them: one per `checklistOnly` candidate, in arrival order
   * (append-only, so a row index never moves). Null while the checklist is not
   * a source of this fetch. `[]` when it is, and every row found its card.
   */
  checklistRows: ChecklistLinkRow[] | null;
  /**
   * NEO-496 — the candidate behind each row, index for index with
   * `checklistRows`. A kept row is committed as this card (number, players and
   * teams from the row, no marketplace link).
   */
  checklistCards: PairingCard[];
  /** Every row index, ascending: the rows the server paired with no card. */
  checklistUnused: number[];
  /**
   * NEO-496 — rows the operator kept as cards of their own (Keep / Keep all),
   * in keep order. A kept row cannot be linked; Remove puts it back.
   */
  checklistKept: number[];
  /**
   * The operator's links: card `candidateKey` → row index. A linked card is
   * always saved (matched, or on a keep shelf): linking an unmatched card
   * keeps it, and Remove drops the link.
   */
  checklistLinks: Map<string, number>;
  /**
   * NEO-496 — how many server pairings the operator undid on a card that
   * stayed where it was (a BSC + SportLots pair, a card on a keep shelf or
   * in a column). Those leave no other trace for the discard count; a
   * one-marketplace card that leaves Matched for the keep shelf is already
   * counted by `countPairingEdits`.
   */
  checklistServerUnlinks: number;
  /**
   * NEO-743 — the card-tag vocabulary, so a tag matched to RC (ROO) counts as
   * the card's own RC where the pairing reads RC (`mergePair`, an Unlink's
   * revert). Held in the state the reducer already owns, refreshed by `SET_TAGS`.
   */
  tags?: AttributeTagMap;
};

export type Action =
  | { type: "SET_TAGS"; tags: AttributeTagMap | undefined }
  // Keyed on candidateKey (the marketplace ref), NOT the card number:
  // SportLots files "#1 [ Sliding ]" and "#1 [ In Dugout ]" under the same
  // number, so a number-keyed link silently picks whichever came first.
  | { type: "LINK"; bscKey: string; slKey: string }
  | { type: "UNLINK"; index: number }
  // NEO-189: which marketplace's name the merged card keeps. Indexes
  // `state.matched` exactly as UNLINK does — that array is what the list
  // renders, and `ordered` sorts state rather than a rendered copy.
  //
  // `custom` is the operator's own name, and is only a legal side once
  // `nameConflict.custom` exists — the reducer guards it rather than trusting
  // the render, since the render is not the only caller (the radiogroup's
  // arrow-key handler dispatches this too).
  | { type: "CHOOSE_NAME"; index: number; side: "bsc" | "sportlots" | "custom" }
  /**
   * NEO-591 — the name picker's choice, by VALUE. The picker lists one pill per
   * distinct name from however many sources the row has (the marketplaces',
   * the operator's checklist), so a pill is a name, not a marketplace.
   */
  | { type: "CHOOSE_NAME_VALUE"; index: number; value: string }
  // NEO-591: which printed number the card keeps. Keyed by `candidateKey`,
  // not an index: it works on a hand-linked row too.
  | { type: "CHOOSE_NUMBER"; cardKey: string; number: string }
  /**
   * NEO-189 follow-up — the operator retypes a card's name.
   *
   * Marketplaces get names wrong, and both can be wrong at once; the operator
   * holding the card is the only one who can settle it, and after Confirm the
   * name is a committed NB card. So the name is editable HERE, before anything
   * is written, rather than in CardDetailPanel one commit later.
   *
   * No backend change: this rewrites `card.cardName`, the same field
   * CHOOSE_NAME already rewrites, and that field already flows through
   * `onConfirm` into `commitCardChecklist`.
   *
   * Indexes `state.matched` exactly as UNLINK and CHOOSE_NAME do. Note what it
   * must NOT touch: `cardNumber`, `cardVariation` and `platformData` are what
   * `candidateKey`, `domKey` and `compareCards` are derived from, so a rename
   * cannot move a row, break a React key, or invalidate the `data-` handles
   * the focus helpers re-query after a dispatch.
   */
  | { type: "RENAME"; index: number; cardName: string }
  /**
   * NEO-251 — which marketplace's PLAYER LIST the merged card keeps.
   *
   * The exact shape of `CHOOSE_NAME` one field over, including the `"custom"`
   * guard: the reducer refuses a side whose value does not exist, so the
   * radiogroup's "every rendered option is reachable and exactly one is
   * checked" invariant is a property of the data rather than of three call
   * sites agreeing.
   */
  | {
      type: "CHOOSE_PLAYERS";
      index: number;
      side: "bsc" | "sportlots" | "custom";
    }
  /**
   * NEO-251 — the operator types the card's real roster.
   *
   * The list arrives already split (the input splits on `|` or ` / `), so this
   * action never parses. Same three outcomes as `RENAME`, with one deliberate
   * difference: a typed list is matched against each marketplace side with
   * `playersKey` rather than by exact string, because two lists naming the same
   * players in a different order are the same answer and a third "Custom"
   * option spelling one of the first two is a choice with no meaning. The cost
   * of that fold is recorded on `PlayersConflict`.
   */
  | { type: "EDIT_PLAYERS"; index: number; players: string[] }
  // Keyed on candidateKey for exactly the same reason LINK is: two SportLots
  // rows filed under one number are two different cards, and a number-keyed
  // lookup moves whichever of them sorted first. The operator watches the row
  // they clicked leave the column while a DIFFERENT card is what actually
  // reaches the keep shelf and, from there, the committed checklist.
  | { type: "KEEP"; side: "bsc" | "sl"; key: string }
  | { type: "KEEP_ALL"; side: "bsc" | "sl" }
  | { type: "UNKEEP"; side: "bsc" | "sl"; key: string }
  // NEO-195: more candidates arrived while the operator is already working.
  | {
      type: "ABSORB";
      autoMatched: MatchedPair[]; // already through `seedMatched`
      unmatchedBsc: PairingCard[];
      unmatchedSl: PairingCard[];
      /** NEO-496 — publisher checklist rows no card paired (`checklistOnly`). */
      checklistOnly: PairingCard[];
      /** NEO-341 — the parent has seen this fetch end; see `State.streamSettled`. */
      settled: boolean;
    }
  /**
   * NEO-496 — the checklist is a source of this fetch. Idempotent: lists the
   * (possibly empty) checklist column if it is not listed yet.
   */
  | { type: "CHECKLIST_SOURCE" }
  /** NEO-496 — keep one checklist row as a card of its own. */
  | { type: "KEEP_CHECKLIST"; rowIndex: number }
  /** NEO-496 — keep every row still listed (not linked, not kept). */
  | { type: "KEEP_ALL_CHECKLIST" }
  /** NEO-496 — a kept row goes back to the list; unkept rows are dropped. */
  | { type: "UNKEEP_CHECKLIST"; rowIndex: number }
  /** NEO-490 — link a checklist row to a card; an unmatched card is kept. */
  | { type: "LINK_CHECKLIST"; rowIndex: number; cardKey: string }
  /** NEO-490 — drop a card's checklist link; the row is listed again. */
  | { type: "UNLINK_CHECKLIST"; cardKey: string }
  // NEO-591: a Keeping-shelf row's title edit. `id` is the card's
  // `candidateKey` (a marketplace card) or the checklist row's index.
  | { type: "RENAME_KEPT"; shelf: "bsc" | "sl" | "checklist"; id: string; cardName: string }
  /**
   * NEO-496 — undo the SERVER's pairing of a card with a checklist row: the
   * card gets back what it had before the row, and the row is listed again.
   */
  | { type: "UNLINK_SERVER_CHECKLIST"; cardKey: string };
