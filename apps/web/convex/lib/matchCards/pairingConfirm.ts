/**
 * What the Match Cards dialog's Confirm builds from its state (NEO-940): the
 * body of the modal's `handleConfirm`, moved verbatim, minus the focus,
 * announcement and busy-flag work that belongs to the screen. The modal and
 * `convex/` both call it, so the cards a Confirm commits are one answer.
 */
import { settlePlayersByName } from "../../../components/SetSelector/checklist-conflict";
import {
  applyChecklistAnswers,
  buildChecklistPairRequests,
  committable,
  type ChecklistPairAnswer,
  type ChecklistPairRequest,
} from "../../../components/SetSelector/checklist-match-apply";
import type { PairingCard, PairingConflicts, PairingResult } from "./pairingTypes";
import type { State } from "./pairingState";
import { candidateKey, confirmedNameOf } from "./pairingReducer";

/**
 * Either the cards Confirm commits, or "the server could not answer for the
 * checklist links" (no resolver, or it threw), which the screen words and the
 * caller treats as a refusal to confirm.
 */
export type PairingOutcome =
  | { ok: true; result: PairingResult }
  | { ok: false; reason: "checklist-links-failed" };

export async function buildPairingResult(
  state: State,
  {
    resolveChecklistPairs,
  }: {
    resolveChecklistPairs?: (
      pairs: ChecklistPairRequest[],
    ) => Promise<ChecklistPairAnswer[]>;
  },
): Promise<PairingOutcome> {
  // Only confirmed pairs and deliberately-kept singles become NB cards.
  // Everything still sitting in an unmatched column is discarded — that
  // is what keeps a shared SL set's sibling-owned cards from being
  // invented under this row.
  // NEO-251: the disagreements, addressed by their card's index in the
  // array below. `state.matched` is emitted first, so a matched pair's
  // index IS its index in `cards` — kept singles follow and can never
  // carry a conflict.
  const conflictsByIndex: Record<number, PairingConflicts> = {};
  state.matched.forEach((m, index) => {
    if (!m.nameConflict && !m.playersConflict) return;
    // NEO-251 — a row the operator DECIDED in this session contributes
    // nothing.
    //
    // The entry exists to tell the diff "nobody has settled this, so a
    // stored value equal to the losing side is last session's answer, not
    // an upstream change". Once the operator has touched the row that
    // sentence is false, and leaving the entry in place makes the diff
    // suppress the very field they just decided — the review is skipped,
    // the commit runs with no `applyFields`, and their choice is discarded
    // without a word. Withheld rather than flagged, so the rule stays a
    // property of what is on the wire rather than of a boolean two layers
    // read differently.
    if (m.touched) return;
    conflictsByIndex[index] = {
      // The two answers only — `chosen` / `custom` / `preferred` are this
      // screen's state and mean nothing downstream.
      ...(m.nameConflict
        ? {
            nameConflict: {
              bsc: m.nameConflict.bsc,
              sportlots: m.nameConflict.sportlots,
            },
          }
        : {}),
      ...(m.playersConflict
        ? {
            playersConflict: {
              bsc: m.playersConflict.bsc,
              sportlots: m.playersConflict.sportlots,
            },
          }
        : {}),
    };
  });
  let cards: PairingCard[] = [
    ...state.matched.map((m) => m.card),
    ...state.keptBsc,
    ...state.keptSl,
  ];
  // NEO-490: the operator's checklist links. The server answers what
  // each one means for its card (the same rule its own number pairs
  // follow), and the answers fold onto the cards in place — same order,
  // so `conflictsByIndex` still addresses the right card. Rows left
  // unlinked are simply not sent: they are dropped.
  if (state.checklistRows && state.checklistLinks.size > 0) {
    const pairs = buildChecklistPairRequests(
      cards,
      state.checklistLinks,
      state.checklistRows,
      candidateKey,
    );
    if (pairs.length > 0) {
      // The caller's own Confirm shows the failure and takes focus back.
      if (!resolveChecklistPairs) return { ok: false, reason: "checklist-links-failed" };
      let answers: ChecklistPairAnswer[];
      try {
        answers = await resolveChecklistPairs(pairs);
      } catch {
        return { ok: false, reason: "checklist-links-failed" };
      }
      cards = applyChecklistAnswers(
        cards,
        answers,
        candidateKey,
        // NEO-591: the card takes the more specific of its number and the
        // linked row's, so the row's number has to reach the fold.
        new Map(pairs.map((p) => [p.cardKey, p.row.number])),
        state.numberPicks,
        // NEO-779: a card hand-linked to one of the set's own cards
        // takes that card's id (and, with it, its number).
        new Map(
          [...state.checklistLinks].flatMap(([cardKey, rowIndex]) => {
            const nbCardId = state.checklistCards[rowIndex]?.nbCardId;
            return nbCardId ? [[cardKey, nbCardId] as const] : [];
          }),
        ),
      );
    }
  }
  // NEO-591: a name the operator picked where the checklist's differs is
  // what the card saves as, and the answer to the wizard's question about
  // the same player. After the answers, which is where a hand link's
  // disagreement arrives.
  //
  // NEO-736: Confirm accepts the preselected name, as it does a number. A
  // row whose name pills were shown is read as the name the operator saw
  // checked (their click, else the preselect), whichever sources the pills
  // came from, so a name already seen here is never asked again in Tidy Up.
  // A difference the cameo button would offer showed no pills and goes to
  // Tidy Up as it is. That is read from the pair the dialog DISPLAYED
  // (`pair.card`), never from the card after the server's answer: a hand
  // link's pills were shown, so what the operator saw is what settles.
  // Rows with no pills keep today's path.
  const pairs = new Map(state.matched.map((m) => [candidateKey(m.card), m]));
  cards = cards.map((card) => {
    const key = candidateKey(card);
    const pair = pairs.get(key);
    if (!pair || pair.card.checklistConflict?.players?.cameoShaped) return card;
    const name = confirmedNameOf(state, pair, !!card.checklistConflict?.players);
    if (name === undefined) return card;
    return settlePlayersByName({ ...card, cardName: name }, name);
  });
  // NEO-496: the checklist rows the operator kept, as cards of their own,
  // after every marketplace card (so `conflictsByIndex` still addresses
  // the matched pairs at the front). Unkept rows are dropped. Then the
  // wire-only fields come off every card.
  cards = [
    ...cards,
    ...state.checklistKept.flatMap((i) => {
      const row = state.checklistCards[i];
      return row ? [row] : [];
    }),
  ].map(committable);
  return { ok: true, result: { cards, conflictsByIndex } };
}
