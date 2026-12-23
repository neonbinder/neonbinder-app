/**
 * The card and result types of the Match Cards dialog (NEO-137, NEO-251,
 * NEO-940). Moved verbatim out of `components/SetSelector/CardPairingModal.tsx`
 * so the same shapes are importable from `convex/`; the modal re-exports them.
 */
import type {
  NameDisagreement,
  PlayersDisagreement,
} from "../../../lib/cards/card-name";
import type { Id } from "../../_generated/dataModel";
import type {
  ChecklistConflict,
  TeamLookupOutcome,
} from "../../../components/SetSelector/checklist-conflict";
import type {
  ServerPairedRow,
  ServerPairRevert,
  SourceNumbers,
} from "../../../components/SetSelector/checklist-match-apply";

export type PairingCard = {
  cardNumber: string;
  cardName: string;
  team?: string;
  teams?: string[];
  players?: string[];
  attributes?: string[];
  isRookie?: boolean;
  isRelic?: boolean;
  /**
   * NEO-591 — the publisher checklist's team cell said "Prospect" /
   * "Prospect (X)": the card is born with the Prospect Card attribute. A claim
   * about the card; its X is a team like any other. Rides through the dialog.
   */
  isProspect?: boolean;
  /**
   * NEO-715 — the publisher checklist's row is a manager card: the card is born
   * with the MGR chip. A claim about the card, riding through the dialog like
   * `isProspect`. (A checklist's rookie claim is `isRookie`, the flag a
   * marketplace's RC sets, so the card gets the one RC chip.)
   */
  isManager?: boolean;
  /**
   * NEO-743 — the card-type chips the publisher checklist prints for the row
   * ("LL", "CL", ...): the card is born with them beside its own `attributes`.
   * A claim about the card, riding through the dialog like `isManager`.
   */
  claimedChips?: string[];
  /**
   * NEO-591 — a checklist-only Prospect row's team cell as printed ("Cincinnati
   * Reds / Prospect (Frisco)"), present only when `teams` read as one Prospect
   * claim would say otherwise. Display only: the row line prints it, and the
   * commit never sees it (`committable` takes it off).
   */
  teamCell?: string;
  printRun?: number;
  /** NEO-714 — print run that is not serial numbered ("PR25812"); never read as "/N". */
  unnumberedPrintRun?: number;
  autographType?: string;
  cardVariation?: string;
  /**
   * NEO-693 — BSC's note behind an UER / ERR chip ("wrong birth year"). It
   * rides to the commit, which stores it on a NEW card only; a re-synced card
   * never reads it.
   */
  cardError?: string;
  /**
   * NEO-189 — this card is a second version of another card in the set.
   *
   * It was missing here, and that silently broke variations end to end: the
   * adapters set it, `previewCardValidator` carries it, and
   * `commitCardChecklist` resolves the parent link from it — but the modal sits
   * between them and dropped it, so every variation committed as a standalone
   * card. The commit tests passed because they built cards directly and never
   * went through this type.
   */
  isVariation?: boolean;
  /**
   * NEO-199 — WIRE-ONLY. Both marketplaces' names for this card, sent by
   * `fetchCardChecklist` when they disagree about who is on it.
   *
   * It exists because the auto-matched merge happens server-side, before this
   * modal is mounted: `cardName: bsc.cardName || sl?.cardName` picks a winner
   * and the loser is gone, so the screen could not flag what it was never sent.
   * That is the COMMON path — most of a 660-row set auto-matches, and manual
   * linking is the leftovers.
   *
   * It is lifted off the card and onto the PAIR by `seedMatched` the moment it
   * arrives, and never reaches `onConfirm`: `MatchedPair.nameConflict` is where
   * this screen reasons about a disagreement, from either path. Do not read it
   * anywhere else.
   */
  nameConflict?: NameDisagreement;
  /**
   * NEO-251 — WIRE-ONLY, on exactly the same terms as `nameConflict` above:
   * both marketplaces' PLAYER LISTS for this card, sent by `fetchCardChecklist`
   * when they disagree about who is on it.
   *
   * A separate field rather than part of `nameConflict` because the two fail
   * independently. The title and the roster are different fields on different
   * shapes — BSC sends a structured `players[]`, SportLots one subject string
   * the adapter splits — so a card whose two sides carry the same title can
   * still carry a different roster, and `players: bsc.players ?? sl.players`
   * threw the loser away in silence. Those names become `playerIds`, which the
   * listing title is generated from, so the disagreement surfaced to a buyer
   * rather than to the operator.
   *
   * `preferred` is the server's evidence that an operator settled this same
   * disagreement on an earlier sync: the committed NB row already carries
   * SportLots' roster. It is rendered as a HINT — "NeonBinder currently
   * stores: …" — and deliberately does NOT pre-select the radio. Two reasons,
   * and the second is the one that matters: NB owns the answer and a hint is
   * evidence rather than a decision; and `countPairingEdits` reads a players
   * conflict as settled once `chosen` has moved off `"bsc"`, so a seeded
   * non-default would make an untouched row read as operator work in the
   * discard confirm.
   *
   * Lifted onto the PAIR by `seedMatched` the moment it arrives, and never
   * reaches `onConfirm`. Do not read it anywhere else.
   */
  playersConflict?: PlayersDisagreement & {
    preferred?: "bsc" | "sportlots";
  };
  platformData: {
    bsc?: { ref: string; setId?: string };
    sportlots?: { ref: string; setId?: string };
  };
  unmatched?: "bsc" | "sl";
  /**
   * NEO-335 — how the fetch-time BSC team lookup for this card ended
   * (`pairing-cards.ts`'s `TeamLookup`). Rides through the dialog untouched;
   * the commit stamps an answered teamless card as checked.
   */
  teamLookup?: TeamLookupOutcome;
  /**
   * NEO-478 — the operator's published checklist and the marketplace
   * disagree about this card's players or teams. Rides through the dialog
   * untouched (it is not a cross-marketplace question): the wizard's
   * "Checklist says otherwise" step settles it before the commit, which
   * refuses a card that still carries one.
   */
  checklistConflict?: ChecklistConflict;
  /**
   * NEO-335 — BSC's team value for this card exactly as its fetch-time lookup
   * returned it, unsplit (`checklistCandidates.rawTeamName`). Present only
   * where `teams` does not already say it. Rides through the dialog
   * untouched; the commit stores it as the "Listed as:" hint on an answered
   * card that saves with no team. A listing claim, never a team.
   */
  rawTeamName?: string;
  /**
   * NEO-496 — WIRE-ONLY: the server paired this card with a publisher
   * checklist row (`checklistCandidates.checklistLink`). Drives the
   * "On checklist" chip: `confidence` (a near-name pair) shows as a %, and
   * `checklistNumber` (a name pair whose numbers differ) is the row's number,
   * shown beside the card's own. Never a conflict. Stripped at Confirm
   * (`committable`): the commit's validators are strict.
   *
   * NEO-591: the chip reads "Checklist: NNO" for a no-number row and
   * "Checklist: #FS-3" for a numbered one whose number the card did not carry.
   * The card itself holds the more specific of the numbers
   * (`preferCardNumber`); `revert.cardNumber` is the one it replaced.
   */
  checklistLink?: {
    via:
      | "number"
      | "caseFolded"
      | "prefixStripped"
      | "player"
      | "playerName"
      | "playerFuzzy"
      | "stem";
    confidence?: number;
    checklistNumber?: string;
    /**
     * NEO-591 (variations) — the row's index in its section, on a `"stem"`
     * pair. Several cards can hold one row (a checklist's "38" for the cards
     * 38, 38b and 38c); Unlink undoes one card, and the row is listed again
     * only when the last card holding its `rowKey` lets go.
     */
    rowKey?: number;
    /**
     * The row the server paired (`checklistPairedRowValidator`) and the card
     * as it was before the row touched it (`checklistPairRevertValidator`).
     * Both present → the pair can be undone here (Unlink); a pair from before
     * they existed carries neither and offers no Unlink.
     */
    row?: ServerPairedRow;
    revert?: ServerPairRevert;
  };
  /**
   * NEO-496 — WIRE-ONLY: the streamed candidate's id on a checklist-only row
   * (a publisher checklist row no marketplace card paired). It has no
   * marketplace ref, so this is how `ABSORB` tells a re-delivered row from a
   * new one. Stripped at Confirm.
   */
  checklistRowId?: string;
  /**
   * NEO-591 — WIRE-ONLY: the number each source printed for a card they paired
   * by NAME while their numbers differ (names first, numbers confirm). The
   * card's own `cardNumber` is the chosen one. Present only when the numbers
   * differ; a key only when that source is in the pair. Drives the "Numbers
   * differ" note, and rides to the commit (NEO-645: the new row stores it).
   */
  sourceNumbers?: SourceNumbers;
  /**
   * NEO-591 (variations) — WIRE-ONLY: NB created this card (a variation from
   * a checklist row, or a variation the other marketplace left over), so the
   * dialog opens with it already in Keeping. The operator can take it out.
   * Stripped at Confirm (`committable`).
   */
  preKept?: true;
  /**
   * NEO-591 — the number was DERIVED (minted for a SportLots-only variation,
   * or swapped in by the number rule), not printed by a marketplace for this
   * card. The commit never matches a stored card by it. Kept through the
   * picker: choosing another number does not make it a printed identity.
   */
  numberMinted?: true;
  /**
   * NEO-591 (variations) — an opaque token shared by a card that took a
   * checklist row and the variation cards made from it. The commit links them
   * by it, so it must reach the commit untouched.
   */
  variationGroup?: string;
  /**
   * NEO-779 — Set Up link mode: the NB card this one pairs with, or (on a row
   * of the third column) is. A hint the commit re-verifies. It rides to the
   * commit on a paired card; the card's number is then the NB card's own, which
   * the commit never changes, so Match Cards offers no number choice for it, no
   * "Checklist says otherwise" disagreement, and no Keep for the row.
   */
  nbCardId?: Id<"cardChecklist">;
};

/**
 * NEO-251 — what one card's two marketplaces disagreed about, as the sync
 * review needs to hear it.
 *
 * The DISAGREEMENT only: no `chosen`, no `custom`, no `preferred`. Those are
 * this screen's own state and the operator has already spent them; what the
 * diff needs is the pair of answers that were on offer, so it can tell "the
 * operator settled this last sync" apart from "upstream changed it".
 */
export type PairingConflicts = {
  nameConflict?: NameDisagreement;
  playersConflict?: PlayersDisagreement;
};

/**
 * What Confirm hands back.
 *
 * `cards` is exactly what it always was: a card here is a COMMITTABLE card,
 * carrying no open question. That invariant is load-bearing in two places —
 * `commitCardChecklist` throws on a card still carrying `playersConflict`, and
 * the byte-identical-payload test pins it — so the disagreements travel
 * BESIDE the cards rather than on them.
 *
 * Keyed by index into `cards`, which is the vocabulary the sync review already
 * speaks (`applyFieldsByIndex`, `baseVersionByIndex`, `heldBackIndices` all
 * address the same array the same way). A parallel array would have to be
 * filtered in step with `heldBackIndices`; a record simply misses.
 *
 * Only matched pairs can appear: a kept single has one marketplace and nothing
 * to disagree with. And only UNSETTLED ones — a row the operator decided in
 * this session is withheld, because the entry's whole meaning to the diff is
 * "nobody has answered this yet" (see `MatchedPair.touched`).
 */
export type PairingResult = {
  cards: PairingCard[];
  conflictsByIndex: Record<number, PairingConflicts>;
};
