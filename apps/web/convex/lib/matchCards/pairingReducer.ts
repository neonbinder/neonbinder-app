/**
 * The Match Cards dialog's seed, helpers, reducer and choice helpers, moved
 * verbatim out of `components/SetSelector/CardPairingModal.tsx` (NEO-940) so
 * the same code runs in `convex/`. Nothing here is edited; declarations only
 * gained `export`.
 */
import {
  compareCardNumbers,
  inChecklistCapitals,
  preferCardNumber,
  preferOverChecklistNumber,
  sameNumberButForCapitals,
} from "../../../lib/cards/card-number";
import { hasCardName } from "../../../lib/cards/unnamed-card";
// NEO-199: the wrong-player check is SHARED with the server. `fetchCardChecklist`
// runs this exact function over an auto-matched pair before it discards the
// losing name, so an auto-matched disagreement and a hand-linked one are
// definitionally the same thing. See lib/cards/card-name.ts.
// NEO-251: the roster half of the same question, shared the same way — and
// `playersKey` is what decides whether a list the operator TYPED is really one
// of the two marketplace answers.
import {
  conflictingNames,
  conflictingPlayers,
  nameKey,
  playersKey,
} from "../../../lib/cards/card-name";
import { MAX_CARD_PLAYERS } from "../../features/cardAttention";
import { MAX_PLAYER_NAME_LENGTH } from "../../../lib/players/name-limits";
import {
  cardNeedsOperator,
  type FetchSource,
} from "../setUp/matchCardsNeeded";
import { isNoNumber, playersAgree } from "../../../lib/checklists/match-published-checklist";
import { hasAttribute } from "../cardAttributes";
import type { AttributeTagMap } from "../attributeTags";
import {
  pairedRowCard,
  pairedRowOf,
  revertServerChecklistPair,
  distinctNumbers,
  numbersDiffer,
  numbersDifferInText,
  ownSourceNumbers,
  pickedNumber,
  unlinkableServerPair,
  UNLINKED_ROW_ID_PREFIX,
  type ChecklistLinkRow,
  type ServerPairRevert,
  type SourceNumbers,
} from "../setUp/checklistMatchApply";
import {
  findChoice,
  pickChoices,
  type PickChoice,
  type PickOption,
} from "./pickOptions";
import type { PairingCard } from "./pairingTypes";
import type {
  Action,
  IncomingPair,
  MatchedPair,
  NameConflict,
  PairingInitialData,
  PlayersConflict,
  State,
} from "./pairingState";
/**
 * NEO-344 — the SPELLING of a typed card name, with only the invisible
 * differences taken out: Unicode normalisation form (NFD "José" vs NFC
 * "José") and runs of whitespace of any kind (a doubled space, an NBSP)
 * collapsed to one ordinary space, then trimmed.
 *
 * Why it exists: the conflict pills are bare names, so a typed name that
 * differs from a marketplace name only in one of those ways would render as a
 * third pill that looks and reads aloud exactly like the marketplace one —
 * a radiogroup offering a choice between two identical options.
 *
 * Deliberately NOT `nameKey`: case and accents are visible, meaningful
 * corrections ("José" over "Jose" is the operator fixing the card), so both
 * survive here. Only what neither the eye nor a screen reader can tell apart
 * is folded.
 */
export function canonicalTypedName(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, " ").trim();
}

/**
 * NEO-195 — stable identity for a candidate across streamed updates.
 *
 * The marketplace ref is the real identity; SportLots in particular reuses a
 * card NUMBER across a card and its variations, so keying on the number would
 * make three rows look like one and absorb would drop two of them.
 */
export function candidateKey(c: PairingCard): string {
  return (
    c.platformData.bsc?.ref ??
    c.platformData.sportlots?.ref ??
    `#${c.cardNumber}`
  );
}

/**
 * `candidateKey` reduced to characters that are legal in a DOM id.
 *
 * The name-conflict row needs a per-row handle for two things — the `id` its
 * `aria-describedby` points at, and the `[data-name-conflict=…]` selector
 * `refocusSelectedRadio` re-queries after a dispatch. Both were keyed on the
 * card NUMBER, which is not unique here for the same reason it is not unique
 * anywhere else on this screen: a card and its variation share one. Two
 * conflicting pairs on the same number therefore emitted a duplicate `id`
 * (invalid HTML — `aria-describedby` resolves to whichever came first) and
 * sent the arrow-key focus into the FIRST row's radiogroup no matter which row
 * the operator was working in.
 *
 * A ref can contain spaces and `#` (SportLots refs are whole card titles), and
 * an id containing a space is not addressable by `aria-describedby` at all,
 * hence the fold to `[A-Za-z0-9_-]`.
 */
export function domKey(c: PairingCard): string {
  return candidateKey(c).replace(/[^A-Za-z0-9_-]+/g, "-");
}

/**
 * NEO-189 operator feedback — the two unmatched columns are drag-and-drop.
 *
 * Click-to-select-then-click was the only way to link a BSC-only card to a
 * SportLots-only one, and nothing on screen said so: a row highlighted cyan
 * with no other affordance, in an app that uses drag-and-drop for exactly this
 * "these two lists describe the same thing" gesture everywhere else
 * (ReconciliationModal pairs marketplace SETS by drag; ParallelGroupingModal
 * groups parallels by drag). This column pair is the same gesture one level
 * down, so it now behaves the same way.
 *
 * The click path is NOT replaced. It is the keyboard/assistive-tech path —
 * dnd-kit's pointer drag has no keyboard equivalent that survives this
 * dialog's focus trap — and it is what the Maestro flow drives. Drag is an
 * addition on top of it.
 */
export type DragSide = "bsc" | "sl";

/**
 * A drag id is `side:candidateKey`. The SIDE has to travel with the key
 * because a drop is only a link when the two ends are on OPPOSITE sides, and
 * `candidateKey` alone cannot say which column a row came from — a SportLots
 * ref is a whole card title and a BSC ref is an opaque id, with no shared
 * shape to test.
 *
 * Split on the FIRST colon only: a SportLots ref can contain one
 * ("#227 Carl Yastrzemski [ VAR: SSSP ]"), the two side prefixes cannot.
 */
export function dragId(side: DragSide, key: string): string {
  return `${side}:${key}`;
}

export function parseDragId(
  id: string,
): { side: DragSide; key: string } | undefined {
  const i = id.indexOf(":");
  if (i < 0) return undefined;
  const side = id.slice(0, i);
  if (side !== "bsc" && side !== "sl") return undefined;
  return { side, key: id.slice(i + 1) };
}

/**
 * NEO-490 — a checklist row is dragged as `ck:<rowIndex>`. The prefix is not a
 * `DragSide`, so `parseDragId` reads it as "not a BSC/SportLots row" and the
 * card-to-card link path never sees it.
 */
export function checklistDragId(rowIndex: number): string {
  return `ck:${rowIndex}`;
}

export function parseChecklistDragId(id: string): number | undefined {
  if (!id.startsWith("ck:")) return undefined;
  const n = Number(id.slice(3));
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** The card key a checklist row may be dropped on: a column row. */
export function checklistDropKey(id: string): string | undefined {
  return parseDragId(id)?.key;
}

/** "1 pairing" / "2 pairings". */
export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * NEO-201 — total, arrival-order-independent ordering for one column.
 *
 * `compareCardNumbers` alone is not a total order on this screen, and that is
 * the whole point of this branch: SportLots files a card and its variations
 * under ONE number ("#1 [ Sliding ]", "#1 [ In Dugout ]"), so same-numbered
 * rows tie and `Array.prototype.sort` falls back to the order they happened to
 * be in. During a streamed fetch that is ARRIVAL order, and `ABSORB` appends —
 * so a card and its variation can trade places between renders while the
 * operator is part-way through reviewing 900 of them.
 *
 * Not a correctness bug since `65d8352`: nothing on this screen is selected,
 * kept or linked by position any more. It is a legibility one, and ordering
 * instability on this screen has already been reported once.
 *
 * The tiebreak is chosen to be USEFUL, not merely deterministic:
 *
 *  1. A parent sorts before its own variations. That is how a checklist is
 *     printed and how the operator reads one — the base card, then the things
 *     that vary from it.
 *  2. Then the printed variation description, so a card's variations read in a
 *     fixed, nameable order rather than an opaque one.
 *  3. Then `candidateKey` — the marketplace ref — purely to make the order
 *     TOTAL. Two rows can only reach here by sharing a number, a variation
 *     flag and a variation description, and the ref is the one thing that is
 *     guaranteed to differ (it is what makes them two rows at all).
 *
 * `cardName` is deliberately NOT a key anywhere in here. It is the one field
 * `CHOOSE_NAME` rewrites, so sorting on it would make a matched row jump to a
 * different position the moment the operator resolved a name conflict on it —
 * reintroducing the exact instability this function exists to remove, at the
 * worst possible moment.
 */
export function compareCards(
  a: PairingCard,
  b: PairingCard,
  numberOf: (c: PairingCard) => string = (c) => c.cardNumber,
): number {
  const byNumber = compareCardNumbers(numberOf(a), numberOf(b));
  if (byNumber !== 0) return byNumber;
  const aIsVariation = a.isVariation ? 1 : 0;
  const bIsVariation = b.isVariation ? 1 : 0;
  if (aIsVariation !== bIsVariation) return aIsVariation - bIsVariation;
  const byVariation = (a.cardVariation ?? "").localeCompare(
    b.cardVariation ?? "",
  );
  if (byVariation !== 0) return byVariation;
  return candidateKey(a).localeCompare(candidateKey(b));
}

/** NEO-591 — the number a Matched row is ordered and named by: the rule's pick, never the operator's. */
export function stableNumberOf(c: PairingCard, minted?: ReadonlyMap<string, string>): string {
  // NEO-779: an NB card's number is its own, whatever the sources printed.
  if (c.nbCardId) return c.cardNumber;
  return c.sourceNumbers && numbersDifferInText(c.sourceNumbers)
    ? pickedNumber(c.sourceNumbers)
    : (minted?.get(candidateKey(c)) ?? c.cardNumber);
}

/**
 * NEO-195 — keep every column in natural card-number order.
 *
 * The fetch streams, and candidates are released as their stems resolve rather
 * than in numeric order, so ABSORB appends #351 next to #40. The operator reads
 * a checklist by number; a list in arrival order is not a checklist.
 *
 * Applied to EVERY transition rather than at each render site, so a card moved
 * by LINK, UNLINK, KEEP or UNKEEP lands in its right place too — a card
 * unlinked back into a column would otherwise reappear at the bottom.
 *
 * Sorting state rather than a rendered copy also keeps `UNLINK`'s index valid:
 * it indexes `state.matched`, which is exactly what the list renders.
 *
 * The comparator is `compareCards`, not the bare card-number compare: a number
 * is not unique here, and a tie left to `sort` is a tie left to arrival order.
 */
export function ordered(state: State): State {
  return {
    ...state,
    // NEO-591: a Matched row sorts by the number the rule picks, so choosing
    // the other number in its picker does not move the row under the cursor.
    matched: [...state.matched].sort((a, b) =>
      compareCards(a.card, b.card, stableNumberOf),
    ),
    unmatchedBsc: [...state.unmatchedBsc].sort(compareCards),
    unmatchedSl: [...state.unmatchedSl].sort(compareCards),
    keptBsc: [...state.keptBsc].sort(compareCards),
    keptSl: [...state.keptSl].sort(compareCards),
  };
}

export function reducer(state: State, action: Action): State {
  const next = baseReducer(state, action);
  // A no-op action returns the same reference; do not churn the list for it.
  return next === state ? state : ordered(next);
}

/**
 * Do these two candidates disagree about the card's name?
 *
 * The comparison itself is `conflictingNames` in lib/cards/card-name.ts, shared
 * verbatim with `fetchCardChecklist` — an auto-matched conflict and a
 * hand-linked one must be the same predicate or the screen is telling the
 * operator two different stories. All this adds is the default choice.
 */
export function nameConflictOf(
  bsc: PairingCard,
  sl: PairingCard,
): NameConflict | undefined {
  const conflict = conflictingNames(bsc.cardName, sl.cardName);
  // `chosen` starts on BSC because that is what `mergePair` produces when both
  // sides have a name — and what the server's merge produces on the auto path,
  // for the same reason. It is a DEFAULT, not a decision, which is the whole
  // reason the row has to say so out loud.
  return conflict ? { ...conflict, chosen: "bsc" } : undefined;
}

/**
 * NEO-251 — do these two candidates disagree about WHO IS ON the card?
 *
 * `nameConflictOf`'s sibling, sharing `conflictingPlayers` with the server for
 * the same reason: an auto-matched roster disagreement and a hand-linked one
 * have to be the same fact, because the operator cannot tell which path put the
 * row in front of them.
 *
 * `chosen` starts on BSC because `mergePair` takes `bsc.players ?? sl.players`
 * and a conflict requires both sides to be non-empty — so the default is a
 * truthful statement about what the card is carrying, not a decision.
 */
export function playersConflictOf(
  bsc: PairingCard,
  sl: PairingCard,
): PlayersConflict | undefined {
  const conflict = conflictingPlayers(bsc.players, sl.players);
  return conflict ? { ...conflict, chosen: "bsc" } : undefined;
}

/** How a roster reads inside a pill: "Alec Bohm / Spencer Howard". */
export function joinPlayers(players: string[]): string {
  return players.join(" / ");
}

/**
 * How a roster reads inside the EDIT field: "Alec Bohm | Spencer Howard".
 *
 * Deliberately not `joinPlayers`. The field's own label names `|` as the
 * separator, and a field pre-filled with a separator its label does not
 * mention teaches the operator the wrong thing about what they may type. The
 * pills keep ` / ` because they are prose, not input.
 */
export function joinCustomPlayers(players: string[]): string {
  return players.join(" | ");
}

/**
 * The custom-roster field's own separator, and the one its label names.
 *
 * ` / ` is accepted too because it is what the pills show, and an operator
 * copying a pill's text into the field should not be punished for it. Split on
 * a SPACED slash only: "Ken Griffey Jr./Sr." is one name, and an unspaced
 * slash inside a name is not a separator.
 */
export function splitPlayers(text: string): string[] {
  return text
    .split(/\||\s+\/\s+/)
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * NEO-199 — turn pairs as they ARRIVE into pairs this screen can reason about.
 *
 * Two jobs, and the second is the one that matters:
 *
 *  1. LIFT. A server-merged pair carries the disagreement on the card
 *     (`PairingCard.nameConflict`); this screen wants it on the PAIR, next to
 *     `chosen`, exactly where `LINK` puts a hand-made one. After this, every
 *     downstream reader — the render, the header count, `CHOOSE_NAME`,
 *     `UNLINK` — is path-agnostic and needed no change at all.
 *  2. STRIP. The field comes off the card, so the object handed to `onConfirm`
 *     is byte-identical to what it was before this field existed. Widening
 *     `previewCardValidator` made carrying it legal, not mandatory, and a card
 *     on its way to `commitCardChecklist` has one name rather than an open
 *     question.
 *
 * The comparison is RE-RUN rather than trusted. It is the same function the
 * server used, so on a healthy payload it is a no-op — but it costs a string
 * compare on the fraction of rows that are flagged at all, and it means a
 * degenerate pair (two spellings of one name, an empty side) cannot render a
 * radiogroup asking the operator to choose between two identical options.
 *
 * An agreeing pair is returned BY REFERENCE. This runs on every `ABSORB`, which
 * on a streamed 908-card set is every tick of the candidates subscription; the
 * common row must not allocate.
 */
export function seedMatched(incoming: IncomingPair[]): MatchedPair[] {
  return incoming.map((pair) => {
    const wireName = pair.card.nameConflict;
    // NEO-251: the roster disagreement travels the same wire and is lifted and
    // stripped on the same terms. Checked together so the common row — neither
    // field present — still returns BY REFERENCE and allocates nothing; this
    // runs on every `ABSORB`, i.e. every tick of a 908-card subscription.
    const wirePlayers = pair.card.playersConflict;
    if (!wireName && !wirePlayers) return pair;
    const card: PairingCard = { ...pair.card };
    delete card.nameConflict;
    delete card.playersConflict;
    // Both comparisons are RE-RUN rather than trusted, for the reason above:
    // it is the same function the server used, so on a healthy payload it is a
    // no-op — and it means a degenerate pair cannot render a radiogroup asking
    // the operator to choose between two identical options.
    const nameConflict = wireName
      ? conflictingNames(wireName.bsc, wireName.sportlots)
      : undefined;
    const playersConflict = wirePlayers
      ? conflictingPlayers(wirePlayers.bsc, wirePlayers.sportlots)
      : undefined;
    return {
      card,
      confidence: pair.confidence,
      ...(pair.pairedBy ? { pairedBy: pair.pairedBy } : {}),
      // BSC by default on BOTH: the server's merge took `bsc.cardName ||
      // sl.cardName` and `bsc.players ?? sl.players`, and a conflict requires
      // both sides to be non-empty, so the card is necessarily carrying BSC's
      // answer. Same invariant `nameConflictOf` / `playersConflictOf` rely on.
      ...(nameConflict
        ? { nameConflict: { ...nameConflict, chosen: "bsc" as const } }
        : {}),
      ...(playersConflict
        ? {
            playersConflict: {
              ...playersConflict,
              chosen: "bsc" as const,
              // Evidence only — see `PairingCard.playersConflict`. Carried
              // across so the row can SAY what NB already stores; it never
              // moves `chosen`.
              ...(wirePlayers?.preferred
                ? { preferred: wirePlayers.preferred }
                : {}),
            },
          }
        : {}),
    };
  });
}

/**
 * The reducer's opening state, built once from the first snapshot of the
 * candidates stream.
 *
 * Lazy (passed as `useReducer`'s initializer rather than its value) because it
 * now allocates a Set alongside the sort, and because `seedMatched` runs here
 * exactly once — it used to run on every render only to be thrown away.
 */
export function seedState({
  initialData,
  checklistSource,
  tags,
}: {
  tags?: AttributeTagMap;
  initialData: PairingInitialData;
  /** NEO-496 — the checklist is a source of this fetch (`sources`). */
  checklistSource: boolean;
}): State {
  // NEO-199: `seedMatched`, not the raw array — an auto-matched pair the
  // marketplaces name differently has to arrive already flagged, on the very
  // first paint. That is the common path; waiting for the operator to
  // hand-link something before the guard exists is the defect.
  // NEO-496: a one-marketplace card the server paired with a checklist row is
  // on two sources, so it is matched too.
  const bscSplit = splitChecklistMatched(initialData.unmatchedBsc);
  const slSplit = splitChecklistMatched(initialData.unmatchedSl);
  const matched = [
    ...seedMatched(initialData.autoMatched),
    ...bscSplit.matched,
    ...slSplit.matched,
  ];
  const checklistCards = initialData.checklistOnly ?? [];
  // NEO-591 (variations): cards NB created arrive already in Keeping.
  const bscPre = splitPreKept(bscSplit.unmatched);
  const slPre = splitPreKept(slSplit.unmatched);
  const checklistPreKept = preKeptRows(checklistCards, 0);
  const checklistInPlay =
    checklistSource ||
    checklistCards.length > 0 ||
    matched.some((m) => m.card.checklistLink !== undefined);
  // NEO-195: `ordered` on the seed too — the first paint is otherwise in
  // whatever order the fetch produced, which for a streamed batch is arrival
  // order, not card order.
  return ordered({
    matched,
    unmatchedBsc: bscPre.rest,
    unmatchedSl: slPre.rest,
    keptBsc: bscPre.kept,
    keptSl: slPre.kept,
    seedMatchedKeys: new Set(matched.map((m) => candidateKey(m.card))),
    preKeptKeys: new Set([...bscPre.kept, ...slPre.kept].map(candidateKey)),
    checklistPreKept,
    numberPicks: new Map(),
    namePicks: new Map(),
    mintedNumbers: new Map(),
    // NEO-341: only an ABSORB may say so — see `State.streamSettled`.
    streamSettled: false,
    checklistRows: checklistInPlay ? checklistCards.map(checklistRowOf) : null,
    checklistCards,
    checklistUnused: checklistCards.map((_, i) => i),
    checklistKept: [...checklistPreKept],
    checklistLinks: new Map(),
    checklistServerUnlinks: 0,
    tags,
  });
}

/**
 * NEO-591 (variations) — the cards NB created, split from the rest: they open
 * in Keeping, not waiting on a Keep.
 */
export function splitPreKept(cards: readonly PairingCard[]): {
  kept: PairingCard[];
  rest: PairingCard[];
} {
  const kept: PairingCard[] = [];
  const rest: PairingCard[] = [];
  for (const c of cards) (c.preKept ? kept : rest).push(c);
  return { kept, rest };
}

/** The row indices (from `offset`) of the checklist rows NB created. */
export function preKeptRows(cards: readonly PairingCard[], offset: number): number[] {
  return cards.flatMap((c, i) => (c.preKept ? [offset + i] : []));
}

/**
 * NEO-496 — one-marketplace cards the server paired with a publisher
 * checklist row are MATCHED (the card is on two sources, as a BSC + SportLots
 * pair is), not singles waiting on a Keep. They join the Matched list with
 * full confidence; the "On checklist" chip carries the name match's %.
 */
export function splitChecklistMatched(cards: readonly PairingCard[]): {
  matched: MatchedPair[];
  unmatched: PairingCard[];
} {
  const matched: MatchedPair[] = [];
  const unmatched: PairingCard[] = [];
  for (const c of cards) {
    if (c.checklistLink) matched.push({ card: c, confidence: 1 });
    else unmatched.push(c);
  }
  return { matched, unmatched };
}

/**
 * NEO-496 — a `checklistOnly` candidate as the checklist row it came from:
 * the row's number as printed, its players, and its teams (already resolved
 * by the server). A blank or "NNO" number is a no-number row; a row whose
 * team the checklist answered with nothing is its "No Team" claim (NEO-489).
 */
export function checklistRowOf(card: PairingCard): ChecklistLinkRow {
  const teams = card.teams ?? [];
  return {
    number: card.cardNumber,
    players: card.players ?? [],
    teams,
    // NEO-779: the row is one of the set's own cards; a hand link carries it.
    ...(card.nbCardId ? { nbCardId: card.nbCardId } : {}),
    ...(isNoNumber(card.cardNumber) ? { noNumber: true as const } : {}),
    ...(card.teamLookup === "checklist" && teams.length === 0 ? { noTeam: true as const } : {}),
    // NEO-591: the Prospect claim travels with the row, so an operator link
    // sends it to the server and the claim is not lost.
    ...(card.isProspect ? { prospect: true as const } : {}),
    // NEO-715: and so do its rookie and manager claims.
    ...(card.isRookie ? { rookie: true as const } : {}),
    ...(card.isManager ? { manager: true as const } : {}),
    // NEO-743: and its card-type chips.
    ...(card.claimedChips && card.claimedChips.length > 0 ? { chips: [...card.claimedChips] } : {}),
    ...(card.teamCell ? { claim: card.teamCell } : {}),
    // NEO-645: a row with no player is named for what it printed ("Checklist",
    // "Team Card"); the placeholder name is no name and is not sent.
    ...((card.players ?? []).length === 0 && hasCardName(card.cardName) ? { cardName: card.cardName } : {}),
  };
}

/**
 * NEO-496 — how a re-delivered checklist row is recognised: the candidate's
 * id, else (a caller that does not send one) its number and name.
 */
export function checklistRowKey(card: PairingCard): string {
  return card.checklistRowId ?? `#${card.cardNumber}\u0000${card.cardName}`;
}

/**
 * NEO-490 — the marketplace refs a card answers to as a checklist link
 * target: its BSC ref and its SportLots ref.
 *
 * Refs only. `candidateKey`'s `#number` fallback is NOT a target, because a
 * card number is not unique (product invariant 7) and "#17" could name two
 * cards at once.
 */
export function cardRefs(c: PairingCard): string[] {
  const refs: string[] = [];
  if (c.platformData.bsc?.ref) refs.push(c.platformData.bsc.ref);
  if (c.platformData.sportlots?.ref) refs.push(c.platformData.sportlots.ref);
  return refs;
}

/**
 * NEO-490 / NEO-496 — may a checklist row be linked to this card? A
 * marketplace card the server paired with no row: one with a ref and no
 * `checklistLink` of its own.
 */
export function isChecklistTarget(state: State, c: PairingCard): boolean {
  if (!state.checklistRows) return false;
  return cardRefs(c).length > 0 && c.checklistLink === undefined;
}

/**
 * NEO-496 — a matched row that holds BOTH marketplace halves. Anything else
 * in the Matched list is one marketplace's card the server paired with a
 * checklist row.
 */
export function isMarketplacePair(c: PairingCard): boolean {
  return !!c.platformData.bsc && !!c.platformData.sportlots;
}

/**
 * NEO-717 — does this Matched row still need the operator? The same per-card
 * rule that lets Match Cards be skipped (`cardNeedsOperator`), fed the row's
 * LIVE facts, so it is read from state on every render and a row the operator
 * changes (an unlink of its checklist row, a name or number question) comes
 * back on its own. A name difference is read as the dialog shows it
 * (`nameChoiceOf`: the marketplaces', or the checklist's). A hand link, or a
 * pair written before NEO-640, carries no `pairedBy` and so is never clean.
 */
export function matchedRowNeedsYou(
  state: Pick<State, "checklistLinks" | "checklistRows" | "namePicks">,
  m: MatchedPair,
  sources: readonly FetchSource[],
): boolean {
  return cardNeedsOperator(
    {
      bucket: isMarketplacePair(m.card) ? "matched" : "bscOnly",
      platformData: m.card.platformData,
      confidence: m.confidence,
      pairedBy: m.pairedBy,
      sourceNumbers: m.card.sourceNumbers,
      numberMinted: m.card.numberMinted,
      checklistLink: m.card.checklistLink,
      checklistConflict: m.card.checklistConflict,
      nameConflict: nameChoiceOf(state, m),
      playersConflict: m.playersConflict,
    },
    sources,
  );
}

/** NEO-490 — the rows linked to a card. */
export function linkedRowSet(state: State): Set<number> {
  return new Set(state.checklistLinks.values());
}

/**
 * NEO-496 — the rows still listed for a decision: neither linked to a card
 * nor kept. What Keep all keeps, and what the column heading counts.
 */
export function openChecklistRows(state: State): number[] {
  const linked = linkedRowSet(state);
  const kept = new Set(state.checklistKept);
  return state.checklistUnused.filter((i) => !linked.has(i) && !kept.has(i));
}

/**
 * NEO-490 — one link, applied. Returns `state` when the link is not possible
 * (unknown row or card, row already linked or kept, card not a target).
 *
 * An unmatched or kept card moves up into Matched with the row (NEO-591): a
 * linked card is a card the operator has said is real, so it is always saved.
 */
export function linkChecklist(state: State, rowIndex: number, cardKey: string): State {
  if (!state.checklistRows) return state;
  if (!state.checklistUnused.includes(rowIndex)) return state;
  if (state.checklistKept.includes(rowIndex)) return state;
  for (const row of state.checklistLinks.values()) {
    // A row links to one card. Moving it means unlinking it first.
    if (row === rowIndex) return state;
  }
  const inMatched = state.matched.some((m) => candidateKey(m.card) === cardKey);
  const ki = inMatched ? -1 : state.keptBsc.findIndex((c) => candidateKey(c) === cardKey);
  const ksi =
    inMatched || ki !== -1 ? -1 : state.keptSl.findIndex((c) => candidateKey(c) === cardKey);
  const bi =
    inMatched || ki !== -1 || ksi !== -1
      ? -1
      : state.unmatchedBsc.findIndex((c) => candidateKey(c) === cardKey);
  const si =
    inMatched || ki !== -1 || ksi !== -1 || bi !== -1
      ? -1
      : state.unmatchedSl.findIndex((c) => candidateKey(c) === cardKey);
  const card = inMatched
    ? state.matched.find((m) => candidateKey(m.card) === cardKey)?.card
    : ki !== -1
      ? state.keptBsc[ki]
      : ksi !== -1
        ? state.keptSl[ksi]
        : bi !== -1
          ? state.unmatchedBsc[bi]
          : si !== -1
            ? state.unmatchedSl[si]
            : undefined;
  if (!card || !isChecklistTarget(state, card)) return state;
  const checklistLinks = new Map(state.checklistLinks);
  checklistLinks.set(cardKey, rowIndex);
  if (inMatched) return { ...state, checklistLinks };
  // The card and the row leave their lists together and sit as one Matched
  // row, like a pair the server made. Unlink puts the card back where it was.
  return {
    ...state,
    checklistLinks,
    matched: [
      ...state.matched,
      { card, confidence: 0, linkedFrom: ki !== -1 || ksi !== -1 ? "kept" : "column" },
    ],
    unmatchedBsc: bi !== -1 ? state.unmatchedBsc.filter((_, i) => i !== bi) : state.unmatchedBsc,
    unmatchedSl: si !== -1 ? state.unmatchedSl.filter((_, i) => i !== si) : state.unmatchedSl,
    keptBsc: ki !== -1 ? state.keptBsc.filter((_, i) => i !== ki) : state.keptBsc,
    keptSl: ksi !== -1 ? state.keptSl.filter((_, i) => i !== ksi) : state.keptSl,
  };
}

/**
 * NEO-490 / NEO-496 — how many checklist decisions a discard would throw
 * away: every link and every kept row is the operator's own.
 */
export function checklistEdits(state: State): number {
  // NEO-591 (variations): rows NB kept for the operator are not their work;
  // taking one out is.
  const kept = new Set(state.checklistKept);
  const pre = new Set(state.checklistPreKept);
  const keptByOperator = state.checklistKept.filter((i) => !pre.has(i)).length;
  const preTakenOut = state.checklistPreKept.filter((i) => !kept.has(i)).length;
  // NEO-591: a number picked off the rule's choice is the operator's too.
  const numberPicked = state.matched.filter(
    (m) =>
      !m.card.nbCardId &&
      m.card.sourceNumbers &&
      numbersDifferInText(m.card.sourceNumbers) &&
      m.card.cardNumber.trim() !== pickedNumber(m.card.sourceNumbers),
  ).length;
  return (
    state.checklistLinks.size +
    keptByOperator +
    preTakenOut +
    state.checklistServerUnlinks +
    numberPicked +
    state.numberPicks.size +
    state.namePicks.size
  );
}

/**
 * NEO-591 (variations) — does another card still hold the checklist row this
 * card is paired with? Several cards can share one row (`checklistLink.rowKey`:
 * a checklist's "38" for the cards 38, 38b and 38c). False for a pair that
 * names no `rowKey`.
 */
export function rowHeldByOthers(
  state: Pick<State, "matched" | "keptBsc" | "keptSl" | "unmatchedBsc" | "unmatchedSl">,
  card: PairingCard,
): boolean {
  return otherRowHolders(state, card).length > 0;
}

/** NEO-591 (variations) — the other cards holding this card's checklist row. */
export function otherRowHolders(
  state: Pick<State, "matched" | "keptBsc" | "keptSl" | "unmatchedBsc" | "unmatchedSl">,
  card: PairingCard,
): PairingCard[] {
  const rowKey = card.checklistLink?.rowKey;
  if (rowKey === undefined) return [];
  const self = candidateKey(card);
  return [
    ...state.matched.map((m) => m.card),
    ...state.keptBsc,
    ...state.keptSl,
    ...state.unmatchedBsc,
    ...state.unmatchedSl,
  ].filter((c) => c.checklistLink?.rowKey === rowKey && candidateKey(c) !== self);
}

/**
 * NEO-496 — undo the server's pairing of one card with a checklist row.
 * Returns `state` when there is nothing to undo (unknown card, no pairing,
 * or a pairing stored before it carried its row and revert).
 *
 * NEO-591 (variations): a row several cards share is listed again only when
 * the last of them lets go; before that, Unlink reverts this card alone.
 *
 * The card gets back what it had before the row (`revertServerChecklistPair`)
 * and the row joins the checklist column as the card it would have been on
 * its own, so it can be kept, or linked to this card or another. Where the
 * card goes:
 *
 *  - a BSC + SportLots pair stays matched: the two marketplaces still pair.
 *    The players are left alone when the marketplaces disagree about them:
 *    the row never touched a roster that existed, and the operator may have
 *    picked one already.
 *  - a one-marketplace card was matched only because of the row. It moves to
 *    its side's keep shelf, still saved: an Unlink says the row is wrong, not
 *    that the card is (the shelf's Remove drops it).
 *  - a card already on a shelf or in a column stays there.
 */
export function unlinkServerChecklist(state: State, cardKey: string): State {
  if (!state.checklistRows) return state;
  const rowIndex = state.checklistCards.length;
  const listRow = (card: PairingCard) => {
    if (!unlinkableServerPair(card)) return null;
    // NEO-591 (variations): other cards still hold this row, so it is not
    // free to list again; only this card lets go.
    if (rowHeldByOthers(state, card)) return {};
    const row = card.checklistLink.row;
    return {
      checklistCards: [
        ...state.checklistCards,
        // NEO-779: the NB card the pair held goes back on its row.
        pairedRowCard(row, `${UNLINKED_ROW_ID_PREFIX}${cardKey}`, card.nbCardId),
      ],
      checklistRows: [...(state.checklistRows ?? []), pairedRowOf(row)],
      checklistUnused: [...state.checklistUnused, rowIndex],
    };
  };

  const mi = state.matched.findIndex((m) => candidateKey(m.card) === cardKey);
  if (mi !== -1) {
    const pair = state.matched[mi];
    const reverted = revertServerChecklistPair(pair.card, state.tags);
    const rows = listRow(pair.card);
    if (!reverted || !rows) return state;
    if (isMarketplacePair(pair.card)) {
      const card: PairingCard = pair.playersConflict
        ? { ...reverted, ...(pair.card.players ? { players: pair.card.players } : {}) }
        : reverted;
      return {
        ...state,
        ...rows,
        matched: state.matched.map((m, i) => (i === mi ? { ...m, card } : m)),
        checklistServerUnlinks: state.checklistServerUnlinks + 1,
      };
    }
    const toBsc = !!pair.card.platformData.bsc;
    return {
      ...state,
      ...rows,
      matched: state.matched.filter((_, i) => i !== mi),
      ...(toBsc
        ? { keptBsc: [...state.keptBsc, reverted] }
        : { keptSl: [...state.keptSl, reverted] }),
    };
  }

  const lists = ["keptBsc", "keptSl", "unmatchedBsc", "unmatchedSl"] as const;
  for (const name of lists) {
    const list = state[name];
    const i = list.findIndex((c) => candidateKey(c) === cardKey);
    if (i === -1) continue;
    const reverted = revertServerChecklistPair(list[i], state.tags);
    const rows = listRow(list[i]);
    if (!reverted || !rows) return state;
    return {
      ...state,
      ...rows,
      [name]: list.map((c, j) => (j === i ? reverted : c)),
      checklistServerUnlinks: state.checklistServerUnlinks + 1,
    };
  }
  return state;
}

/**
 * NEO-591 — a checklist pairing's revert with the number to put back on
 * Unlink: `before` when the row changed the card's number to `after`, none when
 * it did not (so there is nothing to restore).
 */
export function revertNumberOf(revert: ServerPairRevert, before: string, after: string): ServerPairRevert {
  const next: ServerPairRevert = { ...revert };
  if (before === after) delete next.cardNumber;
  else next.cardNumber = before;
  return next;
}

/** NEO-743 — the card-type chips either half claims, each once, in the order met. */
export function mergedClaimedChips(bsc: PairingCard, sl: PairingCard): string[] {
  return Array.from(new Set([...(bsc.claimedChips ?? []), ...(sl.claimedChips ?? [])]));
}

/** Merge a BSC-side and SL-side candidate into the single NB card they describe. */
export function mergePair(bsc: PairingCard, sl: PairingCard, tags?: AttributeTagMap): PairingCard {
  const attributes = Array.from(
    new Set([...(bsc.attributes ?? []), ...(sl.attributes ?? [])]),
  );
  // NEO-591 (names first, numbers confirm): each half's OWN number (a half
  // that came out of an Unlink carries what it printed on `sourceNumbers`).
  const bscOwn = bsc.sourceNumbers?.bsc ?? bsc.cardNumber;
  const slOwn = sl.sourceNumbers?.sportlots ?? sl.cardNumber;
  const checklistNumber = bsc.sourceNumbers?.checklist ?? sl.sourceNumbers?.checklist;
  // The NB card number is the more specific of the two (letters over digits
  // over none); on a tie it follows BSC, the side that splits series and so
  // the side whose numbering the operator is reconciling against.
  const marketplaceNumber = preferCardNumber(bscOwn, slOwn);
  const cardNumber =
    checklistNumber === undefined
      ? marketplaceNumber
      : preferOverChecklistNumber(marketplaceNumber, checklistNumber);
  const printed: SourceNumbers = {
    bsc: bscOwn,
    sportlots: slOwn,
    ...(checklistNumber !== undefined ? { checklist: checklistNumber } : {}),
  };
  const link = bsc.checklistLink ?? sl.checklistLink;
  const group = bsc.variationGroup ?? sl.variationGroup;
  return {
    cardNumber,
    // NEO-591: a number that is not the one BSC printed is swapped in, not
    // printed for this card (the sync flags it the same way). NEO-1109: the
    // checklist's capitals on the same number are no swap.
    ...(!sameNumberButForCapitals(cardNumber, bscOwn) ? { numberMinted: true as const } : {}),
    ...(group ? { variationGroup: group } : {}),
    ...(numbersDifferInText(printed) ? { sourceNumbers: printed } : {}),
    cardName: bsc.cardName || sl.cardName,
    team: bsc.team ?? sl.team,
    teams: bsc.teams ?? sl.teams,
    // NEO-251: an EMPTY roster is an absent one. `??` only falls through on
    // null/undefined, so a BSC row carrying a literal `[]` used to beat a real
    // SportLots roster and drop it silently — with no conflict raised either,
    // because one empty side is genuinely not a disagreement. Both adapters
    // send an absent key today, so this changes nothing in practice; it is
    // here because SportLots supplies rosters now, which is what makes the
    // difference between "absent" and "empty" worth being right about.
    players: bsc.players?.length ? bsc.players : sl.players,
    attributes: attributes.length ? attributes : undefined,
    // NEO-715: the checklist's rookie claim is `isRookie` too, and rides on
    // whichever half carried it; recomputing from the chips alone would drop it.
    isRookie: hasAttribute(attributes, "RC", tags) || bsc.isRookie || sl.isRookie || undefined,
    isRelic: attributes.includes("RELIC") || undefined,
    printRun: bsc.printRun ?? sl.printRun,
    // NEO-714: BSC first, then SportLots, as `printRun` merges.
    unnumberedPrintRun: bsc.unnumberedPrintRun ?? sl.unnumberedPrintRun,
    autographType: bsc.autographType ?? sl.autographType,
    cardVariation: bsc.cardVariation ?? sl.cardVariation,
    // NEO-693: BSC's error note rides on whichever half carried it.
    ...((bsc.cardError ?? sl.cardError)
      ? { cardError: bsc.cardError ?? sl.cardError }
      : {}),
    // Either side recognising a variation makes it one. BSC suffixes the
    // number, SportLots brackets the description, and one may have catalogued
    // a variation the other has not.
    isVariation: bsc.isVariation || sl.isVariation || undefined,
    // NEO-335: the lookup is BSC's — only the BSC side ever runs one — so a
    // hand-linked pair carries the BSC card's outcome. Dropping it would fall
    // back to queueing the card for a lookup that already answered.
    ...(bsc.teamLookup ? { teamLookup: bsc.teamLookup } : {}),
    // NEO-335: and BSC's raw team value with it, from the BSC side only — it
    // is what BSC listed, and SportLots never runs that lookup.
    ...(bsc.rawTeamName ? { rawTeamName: bsc.rawTeamName } : {}),
    // NEO-591: the checklist's Prospect claim is about the card too, and rides
    // on whichever half carried it (the one holding its checklist pairing).
    ...(bsc.isProspect || sl.isProspect ? { isProspect: true } : {}),
    // NEO-715: and so is its manager claim.
    ...(bsc.isManager || sl.isManager ? { isManager: true } : {}),
    // NEO-743: and its card-type chips, from whichever half carried them.
    ...(mergedClaimedChips(bsc, sl).length > 0 ? { claimedChips: mergedClaimedChips(bsc, sl) } : {}),
    // NEO-478: a checklist disagreement is about the CARD, not about either
    // marketplace's half, so a hand-linked pair keeps whichever side carried
    // one. Dropping it would commit a card the operator was never asked
    // about (the commit refuses it, but only after the wizard has closed).
    ...((bsc.checklistConflict ?? sl.checklistConflict)
      ? { checklistConflict: bsc.checklistConflict ?? sl.checklistConflict }
      : {}),
    // NEO-496: the server's checklist pairing is about the card too, and
    // rides on the half that carried it (the BSC half, after an Unlink).
    // NEO-591: its revert number is the card's number before the ROW, which
    // is now the pair's marketplace number, not the half's.
    ...(link
      ? {
          checklistLink: link.revert
            ? { ...link, revert: revertNumberOf(link.revert, marketplaceNumber, cardNumber) }
            : link,
        }
      : {}),
    platformData: {
      ...(bsc.platformData.bsc ? { bsc: bsc.platformData.bsc } : {}),
      ...(sl.platformData.sportlots
        ? { sportlots: sl.platformData.sportlots }
        : {}),
    },
  };
}

/**
 * NEO-251 — record that the operator decided something about one row, without
 * changing anything else about it.
 *
 * Only reached from the two `CHOOSE_*` cases when the side asked for is already
 * the side that is chosen. That dispatch used to be a pure no-op, and had to
 * stop being one: re-picking the checked pill is how an operator confirms BSC
 * over a stored SportLots answer, and it is the case `chosen` alone cannot see
 * (see `MatchedPair.touched`).
 *
 * Returns the SAME state object once the row is already touched, so a second
 * click on the same pill costs no render and no re-sort.
 */
export function withoutKey(map: Map<string, string>, key: string): Map<string, string> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

export function markTouched(state: State, index: number): State {
  const pair = state.matched[index];
  if (!pair || pair.touched) return state;
  return {
    ...state,
    matched: state.matched.map((m, i) =>
      i === index ? { ...m, touched: true } : m,
    ),
  };
}

export function baseReducer(state: State, action: Action): State {
  switch (action.type) {
    /**
     * NEO-195 — fold newly-ready candidates into a session already in progress.
     *
     * The fetch streams, so the modal opens on the first candidates and keeps
     * receiving more. Two different things arrive on that stream and they are
     * handled differently:
     *
     *  NEW ROWS are APPENDED. Whatever the operator has already linked,
     *  unlinked or kept stays exactly as they left it. A card is new if no
     *  bucket — including the kept shelves — already holds its ref.
     *
     *  ENRICHMENT of rows already here is MERGED, field by field, and today
     *  that is exactly one field: `teams`. A checklist fetch publishes every
     *  candidate at ~6s and then spends ~74s resolving one team per card
     *  against BSC, patching them onto the streamed rows as they land. Those
     *  patches arrive long after the row itself.
     *
     * The merge is not cosmetic — the modal never displays a team. `teams` is
     * carried on `PairingCard` through `onConfirm` into
     * `resolveChecklistEntities` (which surfaces the new ones in the review
     * wizard) and `commitCardChecklist` (which resolves them to
     * `teamOnCardIds`). Append-only, this reducer dropped every team that
     * resolved after the dialog opened — which is nearly all of them — so the
     * enrichment was silently discarded and the operator was never asked to
     * confirm those teams. It went unnoticed because the background
     * `processBscTeamEnrichmentQueue` re-resolves the same cards after the
     * commit, one 300ms HTTP call at a time: the data eventually appears,
     * having been fetched twice and reviewed never.
     *
     * ONLY `teams` is merged, plus (NEO-556) the BSC lookup's outcome and raw
     * listed team on a row that has none (`enrichLookup`). `cardName` in
     * particular must not be: it is what
     * `CHOOSE_NAME` rewrites when an operator settles a name conflict, and a
     * later stream update would silently undo their choice.
     */
    case "ABSORB": {
      const seen = new Set<string>([
        ...state.matched.flatMap((m) => [
          m.card.platformData.bsc?.ref,
          m.card.platformData.sportlots?.ref,
        ]),
        ...state.unmatchedBsc.map(candidateKey),
        ...state.unmatchedSl.map(candidateKey),
        ...state.keptBsc.map(candidateKey),
        ...state.keptSl.map(candidateKey),
      ].filter(Boolean) as string[]);

      const isNew = (c: PairingCard) => {
        const bsc = c.platformData.bsc?.ref;
        const sl = c.platformData.sportlots?.ref;
        if (bsc && seen.has(bsc)) return false;
        if (sl && seen.has(sl)) return false;
        return !seen.has(candidateKey(c));
      };

      // NEO-496: a single the server paired with a checklist row is matched
      // (see `splitChecklistMatched`).
      const bscSplit = splitChecklistMatched(action.unmatchedBsc.filter(isNew));
      const slSplit = splitChecklistMatched(action.unmatchedSl.filter(isNew));
      const newMatched = [
        ...action.autoMatched.filter((m) => isNew(m.card)),
        ...bscSplit.matched,
        ...slSplit.matched,
      ];
      const newBsc = bscSplit.unmatched;
      const newSl = slSplit.unmatched;
      // NEO-591 (variations): new cards NB created join Keeping.
      const bscPre = splitPreKept(newBsc);
      const slPre = splitPreKept(newSl);

      // NEO-496: checklist rows have no ref; a re-delivered one is known by
      // its candidate id.
      const seenRows = new Set(state.checklistCards.map(checklistRowKey));
      const newRows = action.checklistOnly.filter(
        (c) => !seenRows.has(checklistRowKey(c)),
      );
      const newPreKeptRows = preKeptRows(newRows, state.checklistCards.length);

      // Every incoming row, reachable by either of its refs — a pair the
      // operator linked by hand carries both, and the enrichment that resolved
      // its team came in on the BSC side alone.
      const incomingByRef = new Map<string, PairingCard>();
      for (const c of [
        ...action.autoMatched.map((m) => m.card),
        ...action.unmatchedBsc,
        ...action.unmatchedSl,
      ]) {
        const bsc = c.platformData.bsc?.ref;
        const sl = c.platformData.sportlots?.ref;
        if (bsc) incomingByRef.set(bsc, c);
        if (sl) incomingByRef.set(sl, c);
      }

      // The same rows by their BSC ref alone: the fetch-time team lookup is
      // BSC's, so only a BSC ref may carry its outcome onto a held row.
      const incomingByBscRef = new Map<string, PairingCard>();
      for (const c of [
        ...action.autoMatched.map((m) => m.card),
        ...action.unmatchedBsc,
      ]) {
        const bsc = c.platformData.bsc?.ref;
        if (bsc) incomingByBscRef.set(bsc, c);
      }

      let enriched = false;
      /**
       * NEO-556 — adopt how the fetch-time BSC team lookup ENDED, for a row
       * absorbed before it landed. The dialog opens on the first streamed
       * rows, still pending, so without this a row whose lookup came back
       * "answered" reached `onConfirm` with no `teamLookup` and the commit
       * queued it for the same BSC lookup a second time (NEO-335's "an
       * answered card is not asked again"), holding back a set-level No Team
       * stamp until the background lane got to it.
       *
       * Separate from `enrich` because it is a different fact: a lookup can
       * answer with no team at all, and a row that already holds a team still
       * needs the outcome. `rawTeamName` comes with it, because a listing that
       * names a team is a claim that must keep blocking a guess (rule 8).
       *
       * Never replaces an outcome the row already has, never adopts
       * `"checklist"` (the publisher row's answer, not a BSC lookup — a pair
       * the operator unlinked must not take it back), and never touches
       * `teams`.
       */
      const enrichLookup = (c: PairingCard): PairingCard => {
        if (c.teamLookup !== undefined) return c;
        const bscRef = c.platformData.bsc?.ref;
        const fresh = bscRef ? incomingByBscRef.get(bscRef) : undefined;
        const outcome = fresh?.teamLookup;
        if (!fresh || !outcome || outcome === "checklist") return c;
        enriched = true;
        return {
          ...c,
          teamLookup: outcome,
          ...(fresh.rawTeamName !== undefined && c.rawTeamName === undefined
            ? { rawTeamName: fresh.rawTeamName }
            : {}),
        };
      };
      /** Adopt a team that resolved after this row was absorbed. Nothing else. */
      const enrichTeams = (c: PairingCard): PairingCard => {
        if (c.teams?.length) return c;
        const bscRef = c.platformData.bsc?.ref;
        const slRef = c.platformData.sportlots?.ref;
        const fresh =
          (bscRef ? incomingByRef.get(bscRef) : undefined) ??
          (slRef ? incomingByRef.get(slRef) : undefined);
        if (!fresh?.teams?.length) return c;
        // NEO-496: the stream still carries the server's checklist pairing,
        // so a card the operator unlinked would take the row's team straight
        // back. That team is the row's, not a lookup's: never adopted.
        if (fresh.teamLookup === "checklist" && !c.checklistLink) return c;
        enriched = true;
        return { ...c, teams: fresh.teams };
      };
      const enrich = (c: PairingCard): PairingCard => enrichTeams(enrichLookup(c));

      const matched = state.matched.map((m) => {
        const card = enrich(m.card);
        return card === m.card ? m : { ...m, card };
      });
      const unmatchedBsc = state.unmatchedBsc.map(enrich);
      const unmatchedSl = state.unmatchedSl.map(enrich);
      const keptBsc = state.keptBsc.map(enrich);
      const keptSl = state.keptSl.map(enrich);

      const streamSettled = state.streamSettled || action.settled;

      // Nothing arrived and nothing changed — return the SAME state object so
      // the render this dispatch would otherwise cause does not happen. The
      // stream fires this on every reactive update of a 900-row batch.
      if (
        !newMatched.length &&
        !newBsc.length &&
        !newSl.length &&
        !newRows.length &&
        !enriched &&
        streamSettled === state.streamSettled
      ) {
        return state;
      }

      const checklistCards = newRows.length
        ? [...state.checklistCards, ...newRows]
        : state.checklistCards;
      const checklistInPlay =
        state.checklistRows !== null ||
        newRows.length > 0 ||
        newMatched.some((m) => m.card.checklistLink !== undefined);
      return {
        ...state,
        streamSettled,
        matched: [...matched, ...newMatched],
        unmatchedBsc: [...unmatchedBsc, ...bscPre.rest],
        unmatchedSl: [...unmatchedSl, ...slPre.rest],
        keptBsc: bscPre.kept.length ? [...keptBsc, ...bscPre.kept] : keptBsc,
        keptSl: slPre.kept.length ? [...keptSl, ...slPre.kept] : keptSl,
        preKeptKeys:
          bscPre.kept.length || slPre.kept.length
            ? new Set([
                ...state.preKeptKeys,
                ...bscPre.kept.map(candidateKey),
                ...slPre.kept.map(candidateKey),
              ])
            : state.preKeptKeys,
        checklistPreKept: newPreKeptRows.length
          ? [...state.checklistPreKept, ...newPreKeptRows]
          : state.checklistPreKept,
        checklistKept: newPreKeptRows.length
          ? [...state.checklistKept, ...newPreKeptRows]
          : state.checklistKept,
        checklistCards,
        checklistRows: checklistInPlay
          ? [...(state.checklistRows ?? []), ...newRows.map(checklistRowOf)]
          : null,
        checklistUnused: newRows.length
          ? checklistCards.map((_, i) => i)
          : state.checklistUnused,
        // NEO-220: a pair that streams in already matched is as much "the
        // server's work" as one in the seed, so unlinking it later is as much
        // an edit. Only the genuinely NEW rows are added — a pair the operator
        // has already taken apart is not `isNew` (both its refs are in `seen`),
        // so a re-delivery cannot resurrect the key it was counted by.
        seedMatchedKeys: newMatched.length
          ? new Set([
              ...state.seedMatchedKeys,
              ...newMatched.map((m) => candidateKey(m.card)),
            ])
          : state.seedMatchedKeys,
      };
    }
    case "LINK": {
      const bi = state.unmatchedBsc.findIndex(
        (c) => candidateKey(c) === action.bscKey,
      );
      const si = state.unmatchedSl.findIndex(
        (c) => candidateKey(c) === action.slKey,
      );
      if (bi === -1 || si === -1) return state;
      const bscSide = state.unmatchedBsc[bi];
      const slSide = state.unmatchedSl[si];
      // NEO-189: recorded BEFORE the merge throws one of the two names away.
      const nameConflict = nameConflictOf(bscSide, slSide);
      // NEO-251: likewise, before `mergePair` drops one of the two rosters.
      const playersConflict = playersConflictOf(bscSide, slSide);
      return {
        ...state,
        matched: [
          ...state.matched,
          {
            card: mergePair(bscSide, slSide, state.tags),
            // Operator-made pairing: shown as manual rather than scored, so a
            // hand-linked row is never mistaken for a high-confidence guess.
            confidence: 0,
            ...(nameConflict ? { nameConflict } : {}),
            ...(playersConflict ? { playersConflict } : {}),
          },
        ],
        unmatchedBsc: state.unmatchedBsc.filter((_, i) => i !== bi),
        unmatchedSl: state.unmatchedSl.filter((_, i) => i !== si),
      };
    }
    case "UNLINK": {
      const pair = state.matched[action.index];
      if (!pair) return state;
      const printed = pair.card.sourceNumbers;
      const bscOwn = printed?.bsc ?? pair.card.cardNumber;
      // NEO-496: a card on one marketplace and the checklist has no second
      // marketplace half to split off (the dialog offers no marketplace
      // Unlink); its checklist chip's own Unlink undoes the row instead
      // (`UNLINK_SERVER_CHECKLIST`).
      if (!isMarketplacePair(pair.card)) return state;
      // Split the merged card back into its two sides so either can be
      // re-paired or kept independently.
      const bscSide: PairingCard = {
        ...pair.card,
        // NEO-189: give each half its OWN name back. The merged row carries
        // one side's name, so spreading it onto both would stamp BSC's "Mike
        // Yastrzemski" over SportLots' "Mike Yastrzemski|Carl Yastrzemski" —
        // an unlink that does not undo the merge, and a conflict that could
        // never be detected again on a re-link because both rows now agree.
        //
        // This reads the CONFLICT, not `card.cardName`, so it is already right
        // for a row the operator renamed: a typed name belongs to the merged
        // card, not to either marketplace's row, and stamping it onto both
        // halves would destroy the disagreement the operator was correcting.
        cardName: pair.nameConflict?.bsc ?? pair.card.cardName,
        // NEO-591: and its own NUMBER back. The merged card carries the more
        // specific of the sources' numbers; this half printed `sourceNumbers.bsc`.
        cardNumber: bscOwn,
        // NEO-251: and its own ROSTER back, for exactly the same reason. The
        // merged row carries one side's players, so spreading it onto both
        // halves would stamp BSC's single subject over SportLots' pair — an
        // unlink that does not undo the merge, and a disagreement that could
        // never be detected again on a re-link because both rows now agree.
        // Reads the CONFLICT, not `card.players`, so a roster the operator
        // typed stays on the merged card rather than being stamped onto two
        // marketplace rows that never claimed it.
        players: pair.playersConflict?.bsc ?? pair.card.players,
        platformData: pair.card.platformData.bsc
          ? { bsc: pair.card.platformData.bsc }
          : {},
        unmatched: "sl",
      };
      // NEO-496: the server's checklist pairing stays on the BSC half (below),
      // so the SportLots half must not keep what the row put on the card: it
      // gets the card as it was before the row, when the link says what that
      // was (a pair stored before it did keeps the old behaviour).
      const slBase =
        pair.card.checklistLink && revertServerChecklistPair(pair.card, state.tags);
      const slPlayers =
        pair.playersConflict?.sportlots ?? (slBase ? slBase.players : pair.card.players);
      const slSide: PairingCard = {
        ...(slBase || pair.card),
        // NEO-591: the number SportLots printed (`slBase` already has the
        // number the pair had before the checklist row).
        cardNumber: printed?.sportlots ?? (slBase || pair.card).cardNumber,
        cardName: pair.nameConflict?.sportlots ?? pair.card.cardName,
        players: slPlayers,
        platformData: pair.card.platformData.sportlots
          ? { sportlots: pair.card.platformData.sportlots }
          : {},
        unmatched: "bsc",
      };
      if (slBase && slSide.players === undefined) delete slSide.players;
      if (slSide.cardNumber.trim() === (printed?.sportlots ?? slSide.cardNumber).trim()) {
        delete slSide.numberMinted;
      }
      if (bscSide.cardNumber.trim() === bscOwn.trim()) delete bscSide.numberMinted;
      // A single half has no second source to differ from.
      delete slSide.sourceNumbers;
      // NEO-490: a checklist link on the pair stays on the half it is keyed
      // by — the pair's `candidateKey`, which is its BSC ref — and that half
      // is KEPT, because a linked card is always saved. The SportLots half
      // goes back to its column as before.
      // NEO-496: the server's own checklist pairing does the same: it stays
      // on the BSC half, which is kept, and leaves the SportLots half.
      const pairKey = candidateKey(pair.card);
      const hasBsc = !!pair.card.platformData.bsc;
      const hasSl = !!pair.card.platformData.sportlots;
      const linkStays =
        hasBsc &&
        ((state.checklistLinks.has(pairKey) && candidateKey(bscSide) === pairKey) ||
          pair.card.checklistLink !== undefined);
      if (pair.card.checklistLink) delete slSide.checklistLink;
      // NEO-591: the BSC half that keeps the server's pairing keeps the row's
      // number beside its own, and takes the more specific of the two (the
      // pair's number was chosen over all of them); one without a pairing
      // printed `bscOwn` alone.
      const checklistPrinted = printed?.checklist;
      if (pair.card.checklistLink && hasBsc && checklistPrinted !== undefined) {
        const own: SourceNumbers = { bsc: bscOwn, checklist: checklistPrinted };
        bscSide.cardNumber = preferOverChecklistNumber(bscOwn, checklistPrinted);
        if (numbersDifferInText(own)) bscSide.sourceNumbers = own;
        else delete bscSide.sourceNumbers;
        if (bscSide.checklistLink?.revert) {
          bscSide.checklistLink = {
            ...bscSide.checklistLink,
            revert: revertNumberOf(bscSide.checklistLink.revert, bscOwn, bscSide.cardNumber),
          };
        }
      } else {
        delete bscSide.sourceNumbers;
      }
      // NEO-591: the half that keeps a checklist row is linked across, so it
      // stays in Matched as a one-marketplace row, not on the Keeping shelf.
      // A hand link goes back to Keeping if its chip is unlinked (it was saved
      // as the pair); the server's own pairing unlinks as it always has.
      const handLinked = state.checklistLinks.has(pairKey) && candidateKey(bscSide) === pairKey;
      const stays: MatchedPair[] =
        hasBsc && linkStays
          ? [
              {
                card: bscSide,
                confidence: pair.card.checklistLink ? pair.confidence : 0,
                ...(handLinked && !pair.card.checklistLink ? { linkedFrom: "kept" as const } : {}),
              },
            ]
          : [];
      return {
        ...state,
        namePicks: withoutKey(state.namePicks, pairKey),
        matched: [...state.matched.filter((_, i) => i !== action.index), ...stays],
        unmatchedBsc:
          hasBsc && !linkStays ? [...state.unmatchedBsc, bscSide] : state.unmatchedBsc,
        unmatchedSl: hasSl ? [...state.unmatchedSl, slSide] : state.unmatchedSl,
        ...(state.checklistLinks.has(pairKey) && !linkStays
          ? {
              checklistLinks: new Map(
                [...state.checklistLinks].filter(([k]) => k !== pairKey),
              ),
            }
          : {}),
      };
    }
    /**
     * NEO-189 — the operator settles a name disagreement.
     *
     * Both names are retained on the pair either way, so this is reversible
     * right up to Confirm, and after Confirm the name is editable in
     * CardDetailPanel. Nothing here blocks Confirm: a conflict is recoverable,
     * and blocking would mean one flagged row in a streamed 660-card set holds
     * the entire commit hostage.
     */
    case "CHOOSE_NUMBER": {
      const key = action.cardKey;
      const number = action.number.trim();
      const found =
        state.matched.map((m) => m.card).find((c) => candidateKey(c) === key) ??
        state.keptBsc.find((c) => candidateKey(c) === key) ??
        state.keptSl.find((c) => candidateKey(c) === key);
      if (!found) return state;
      if (state.checklistLinks.has(key) && state.matched.some((m) => candidateKey(m.card) === key)) {
        // A hand-linked row: the card keeps its number until Confirm.
        const rowIndex = state.checklistLinks.get(key);
        const rowNumber = rowIndex === undefined ? undefined : state.checklistRows?.[rowIndex]?.number;
        const printed = {
          ...(found.sourceNumbers ?? ownSourceNumbers(found)),
          ...(rowNumber !== undefined ? { checklist: rowNumber } : {}),
        };
        if (!distinctNumbers(printed).includes(number)) return state;
        return { ...state, numberPicks: new Map(state.numberPicks).set(key, number) };
      }
      const offered = numberChoiceOf(state, found);
      if (!offered || !offered.options.includes(number)) return state;
      if (found.cardNumber.trim() === number) return state;
      const mintedNumbers = found.numberMinted && !state.mintedNumbers.has(key)
        ? new Map(state.mintedNumbers).set(key, found.cardNumber.trim())
        : state.mintedNumbers;
      // A number other than the first marketplace's is not one it printed
      // for this card (the sync flags a swapped-in number the same way); a
      // minted card stays minted whatever is picked.
      const primary = (found.sourceNumbers?.bsc ?? found.sourceNumbers?.sportlots)?.trim();
      const flag =
        found.numberMinted || (primary !== undefined && !sameNumberButForCapitals(number, primary));
      const pick = (c: PairingCard): PairingCard =>
        candidateKey(c) === key
          ? { ...c, cardNumber: number, ...(flag ? { numberMinted: true as const } : {}) }
          : c;
      return {
        ...state,
        mintedNumbers,
        matched: state.matched.map((m) => ({ ...m, card: pick(m.card) })),
        keptBsc: state.keptBsc.map(pick),
        keptSl: state.keptSl.map(pick),
      };
    }
    case "CHOOSE_NAME": {
      const pair = state.matched[action.index];
      if (!pair?.nameConflict) return state;
      // NEO-251: re-picking the side that is ALREADY chosen is still a
      // decision, and on a row whose NB value came from the other side it is
      // the whole decision. Recorded rather than dropped — see
      // `MatchedPair.touched`.
      if (pair.nameConflict.chosen === action.side) {
        return markTouched(state, action.index);
      }
      const conflict = pair.nameConflict;
      const cardName =
        action.side === "bsc"
          ? conflict.bsc
          : action.side === "sportlots"
            ? conflict.sportlots
            : conflict.custom;
      // "custom" is only selectable once the operator has typed one. Guarded
      // here rather than at the call sites so the radiogroup's invariant —
      // exactly one of the rendered options is checked — cannot be broken by a
      // dispatch for an option that is not on screen.
      if (cardName === undefined) return state;
      return {
        ...state,
        matched: state.matched.map((m, i) =>
          i === action.index
            ? {
                ...pair,
                card: { ...pair.card, cardName },
                nameConflict: { ...conflict, chosen: action.side },
                touched: true,
              }
            : m,
        ),
      };
    }
    /**
     * NEO-189 follow-up — the operator types the card's real name.
     *
     * Three outcomes, and the interesting one is the third:
     *
     *  1. On an ordinary row: `card.cardName` is rewritten and that is all.
     *  2. On a CONFLICTED row where the typed name is exactly one of the two
     *     marketplace names: this is indistinguishable from having clicked
     *     that pill, so it IS that — same `chosen`, same result. Anything else
     *     would leave the radiogroup showing the operator's copy of BSC's name
     *     checked alongside an unchecked, identical BSC pill, which is a
     *     control asking the operator to choose between two spellings of the
     *     same decision. Matched on `canonicalTypedName` (Unicode form and
     *     whitespace only) rather than `nameKey`, deliberately: `nameKey`
     *     folds accents and punctuation, so "José Ramírez" typed over BSC's
     *     "Jose Ramirez" would be swallowed as "you picked BSC" and the
     *     operator's correction silently discarded. Case and accents stay
     *     significant; a doubled space or an NFD accent does not (NEO-344:
     *     the pills are bare names, so those would read as twins). On a match
     *     the card carries the marketplace's own spelling, not the typed one.
     *  3. On a conflicted row where it matches neither: it becomes a third
     *     option in the same radiogroup, checked. See `NameConflict.custom`.
     *
     * A no-op — blank, or the name the row already carries — returns the same
     * state object, so it does not re-render or re-sort the list. That is what
     * makes "commit on blur" safe to wire up: leaving the field without typing
     * anything is genuinely nothing, not a rename to the same value.
     */
    case "RENAME": {
      const renamed = ((): State => {
      const pair = state.matched[action.index];
      if (!pair) return state;
      // NEO-344: canonicalised once, here, so every comparison below and the
      // stored `custom` value are the same form — a later re-type with a
      // doubled space compares equal to what is stored.
      const cardName = canonicalTypedName(action.cardName);
      if (!cardName) return state;
      // NEO-251 security review — this name reaches `players.findOrCreate`
      // through the entity wizard, which refuses over-length names at the
      // write path. Refusing here too means the operator finds out while the
      // field is still in front of them rather than at the end of a 900-card
      // commit. Refused, never trimmed, for the reason `players.ts` gives:
      // silently storing something other than what was typed is how a mangled
      // name becomes canonical.
      if (cardName.length > MAX_PLAYER_NAME_LENGTH) return state;
      const conflict = pair.nameConflict;
      if (!conflict) {
        // Canonicalised on both sides: tabbing through the field of a card
        // whose marketplace name carries a doubled space must stay a no-op,
        // not a silent rename to the single-spaced form.
        if (cardName === canonicalTypedName(pair.card.cardName)) return state;
        return {
          ...state,
          matched: state.matched.map((m, i) =>
            i === action.index
              ? { ...pair, card: { ...pair.card, cardName }, touched: true }
              : m,
          ),
        };
      }
      const chosen: NameConflict["chosen"] =
        cardName === canonicalTypedName(conflict.bsc)
          ? "bsc"
          : cardName === canonicalTypedName(conflict.sportlots)
            ? "sportlots"
            : "custom";
      const nameConflict: NameConflict =
        chosen === "custom"
          ? { ...conflict, chosen, custom: cardName }
          : { ...conflict, chosen };
      // A typed match IS a click on that pill, so the card carries that
      // marketplace's own spelling — exactly what `CHOOSE_NAME` would set.
      const nextCardName =
        chosen === "bsc"
          ? conflict.bsc
          : chosen === "sportlots"
            ? conflict.sportlots
            : cardName;
      if (
        nextCardName === pair.card.cardName &&
        conflict.chosen === nameConflict.chosen &&
        conflict.custom === nameConflict.custom
      ) {
        return state;
      }
      return {
        ...state,
        matched: state.matched.map((m, i) =>
          i === action.index
            ? {
                ...pair,
                card: { ...pair.card, cardName: nextCardName },
                nameConflict,
                touched: true,
              }
            : m,
        ),
      };
      })();
      // NEO-591: a name typed over a row whose checklist has its own is the
      // operator's answer to that choice, the same as a pill.
      const at = renamed === state ? undefined : renamed.matched[action.index];
      if (!at || !nameSourceOptions(renamed, at).some((o) => o.source === "checklist")) {
        return renamed;
      }
      return {
        ...renamed,
        namePicks: new Map(renamed.namePicks).set(candidateKey(at.card), at.card.cardName),
      };
    }
    /**
     * NEO-591 — the operator picks a name by value. A pill is one distinct
     * name (`nameChoiceOf`), whoever said it.
     *
     * A name one of the marketplaces gave is the old pick: the card takes it
     * and the pair's `nameConflict` follows, exactly as before. A name only
     * the checklist gave waits in `namePicks`, as a number does, until Confirm.
     * Either way the row is the operator's now (`touched`), and a row whose
     * checklist offers a name records the pick so Confirm can count it.
     */
    case "CHOOSE_NAME_VALUE": {
      const pair = state.matched[action.index];
      if (!pair) return state;
      const choice = nameChoiceOf(state, pair);
      if (!choice) return state;
      const hit = findChoice(choice.choices, action.value);
      if (!hit) return state;
      const conflict = pair.nameConflict;
      // The pill is a value; which of the pair's own answers it is, is read
      // back from the value (exact spelling first, as the pills are made).
      const is = (name: string | undefined) =>
        name !== undefined && hit.value === name.trim();
      const side: "bsc" | "sportlots" | "custom" | undefined = !conflict
        ? undefined
        : is(conflict.custom)
          ? "custom"
          : is(conflict.bsc)
            ? "bsc"
            : is(conflict.sportlots)
              ? "sportlots"
              : undefined;
      const settled =
        side !== undefined
          ? baseReducer(state, { type: "CHOOSE_NAME", index: action.index, side })
          : markTouched(state, action.index);
      const key = candidateKey(pair.card);
      if (!choice.hasChecklist) return settled;
      return { ...settled, namePicks: new Map(settled.namePicks).set(key, hit.value) };
    }
    /**
     * NEO-251 — the operator settles a roster disagreement.
     *
     * `CHOOSE_NAME`'s shape exactly, one field over, and nothing here blocks
     * Confirm for the same reason: a conflict is recoverable, and blocking
     * would let one flagged row in a streamed 660-card set hold the whole
     * commit hostage.
     */
    case "CHOOSE_PLAYERS": {
      const pair = state.matched[action.index];
      if (!pair?.playersConflict) return state;
      // Same as `CHOOSE_NAME` above: the re-pick is the decision.
      if (pair.playersConflict.chosen === action.side) {
        return markTouched(state, action.index);
      }
      const conflict = pair.playersConflict;
      const players =
        action.side === "bsc"
          ? conflict.bsc
          : action.side === "sportlots"
            ? conflict.sportlots
            : conflict.custom;
      // "custom" is only selectable once the operator has typed one — guarded
      // here rather than at the call sites, so the radiogroup's invariant
      // cannot be broken by a dispatch for an option that is not on screen.
      if (players === undefined) return state;
      return {
        ...state,
        matched: state.matched.map((m, i) =>
          i === action.index
            ? {
                ...pair,
                card: { ...pair.card, players },
                playersConflict: { ...conflict, chosen: action.side },
                touched: true,
              }
            : m,
        ),
      };
    }
    /**
     * NEO-251 — the operator types the card's real roster.
     *
     * Only meaningful on a CONFLICTED row: unlike `cardName`, the player list
     * is not shown on an ordinary row here, and the field that edits it is
     * rendered as part of the conflict control. An unconflicted row therefore
     * has no way to reach this and the reducer says so rather than inventing a
     * second roster editor.
     *
     * A blank list is a no-op returning the SAME state object, which is what
     * makes commit-on-blur safe: tabbing through the field without typing is
     * genuinely nothing, not a rewrite to the same value.
     */
    case "EDIT_PLAYERS": {
      const pair = state.matched[action.index];
      const conflict = pair?.playersConflict;
      if (!pair || !conflict) return state;
      const players = action.players
        .map((name) => name.trim())
        .filter(Boolean);
      if (players.length === 0) return state;
      // NEO-251 security review — the same two bounds the server enforces on
      // every write path, applied at the point the operator's own text becomes
      // a roster. Refused rather than trimmed: a truncated roster is a wrong
      // roster that looks right, and this list becomes `playerIds`, which the
      // listing title is generated from. Reported by LENGTH, never by echoing
      // the text back (players.ts convention).
      if (players.length > MAX_CARD_PLAYERS) return state;
      if (players.some((name) => name.length > MAX_PLAYER_NAME_LENGTH)) {
        return state;
      }
      const typed = playersKey(players);
      const chosen: PlayersConflict["chosen"] =
        typed === playersKey(conflict.bsc)
          ? "bsc"
          : typed === playersKey(conflict.sportlots)
            ? "sportlots"
            : "custom";
      const playersConflict: PlayersConflict =
        chosen === "custom"
          ? { ...conflict, chosen, custom: players }
          : { ...conflict, chosen };
      // Retyping one of the two marketplace answers means "I pick that one",
      // so the card carries THAT side's spelling rather than the operator's
      // re-keying of it — the same rule `RENAME` follows.
      const next =
        chosen === "bsc"
          ? conflict.bsc
          : chosen === "sportlots"
            ? conflict.sportlots
            : players;
      if (
        conflict.chosen === chosen &&
        playersKey(pair.card.players ?? []) === playersKey(next)
      ) {
        return state;
      }
      return {
        ...state,
        matched: state.matched.map((m, i) =>
          i === action.index
            ? {
                ...pair,
                card: { ...pair.card, players: next },
                playersConflict,
                touched: true,
              }
            : m,
        ),
      };
    }
    case "KEEP": {
      const from = action.side === "bsc" ? state.unmatchedBsc : state.unmatchedSl;
      const idx = from.findIndex((c) => candidateKey(c) === action.key);
      if (idx === -1) return state;
      const card = from[idx];
      if (action.side === "bsc") {
        return {
          ...state,
          unmatchedBsc: state.unmatchedBsc.filter((_, i) => i !== idx),
          keptBsc: [...state.keptBsc, card],
        };
      }
      return {
        ...state,
        unmatchedSl: state.unmatchedSl.filter((_, i) => i !== idx),
        keptSl: [...state.keptSl, card],
      };
    }
    case "KEEP_ALL": {
      // A set that simply is not on the other marketplace produces an entire
      // column of legitimate unmatched cards — hundreds, for a parallel set.
      // Keeping those one tap at a time is not a workflow anyone would use,
      // and without this the discard-by-default rule would quietly cost real
      // catalog data on an ordinary single-marketplace sync.
      if (action.side === "bsc") {
        if (state.unmatchedBsc.length === 0) return state;
        return {
          ...state,
          unmatchedBsc: [],
          keptBsc: [...state.keptBsc, ...state.unmatchedBsc],
        };
      }
      if (state.unmatchedSl.length === 0) return state;
      return {
        ...state,
        unmatchedSl: [],
        keptSl: [...state.keptSl, ...state.unmatchedSl],
      };
    }
    case "UNKEEP": {
      const from = action.side === "bsc" ? state.keptBsc : state.keptSl;
      const idx = from.findIndex((c) => candidateKey(c) === action.key);
      if (idx === -1) return state;
      const card = from[idx];
      // NEO-490: a card that goes back to its column is no longer saved, so
      // its checklist link goes with it and the row is listed again.
      const checklist = state.checklistLinks.has(action.key)
        ? {
            checklistLinks: new Map(
              [...state.checklistLinks].filter(([k]) => k !== action.key),
            ),
          }
        : {};
      if (action.side === "bsc") {
        return {
          ...state,
          keptBsc: state.keptBsc.filter((_, i) => i !== idx),
          unmatchedBsc: [...state.unmatchedBsc, card],
          ...checklist,
        };
      }
      return {
        ...state,
        keptSl: state.keptSl.filter((_, i) => i !== idx),
        unmatchedSl: [...state.unmatchedSl, card],
        ...checklist,
      };
    }
    case "CHECKLIST_SOURCE":
      if (state.checklistRows) return state;
      return {
        ...state,
        checklistRows: state.checklistCards.map(checklistRowOf),
      };
    case "LINK_CHECKLIST":
      return linkChecklist(state, action.rowIndex, action.cardKey);
    case "KEEP_CHECKLIST": {
      if (!openChecklistRows(state).includes(action.rowIndex)) return state;
      // NEO-779 (D8): a card the set already has is never kept (never added).
      if (state.checklistCards[action.rowIndex]?.nbCardId) return state;
      return { ...state, checklistKept: [...state.checklistKept, action.rowIndex] };
    }
    case "KEEP_ALL_CHECKLIST": {
      const open = openChecklistRows(state).filter((i) => !state.checklistCards[i]?.nbCardId);
      if (open.length === 0) return state;
      return { ...state, checklistKept: [...state.checklistKept, ...open] };
    }
    case "UNKEEP_CHECKLIST": {
      if (!state.checklistKept.includes(action.rowIndex)) return state;
      return {
        ...state,
        checklistKept: state.checklistKept.filter((i) => i !== action.rowIndex),
      };
    }
    case "UNLINK_CHECKLIST": {
      if (!state.checklistLinks.has(action.cardKey)) return state;
      const checklistLinks = new Map(
        [...state.checklistLinks].filter(([k]) => k !== action.cardKey),
      );
      const at = state.matched.findIndex((m) => candidateKey(m.card) === action.cardKey);
      const back = at === -1 ? undefined : state.matched[at];
      if (!back?.linkedFrom) return { ...state, checklistLinks, namePicks: withoutKey(state.namePicks, action.cardKey) };
      // The card goes back where it came from, with the pick it never made
      // for a row it no longer has.
      const numberPicks = new Map(state.numberPicks);
      numberPicks.delete(action.cardKey);
      const namePicks = new Map(state.namePicks);
      namePicks.delete(action.cardKey);
      const card = back.card;
      const bsc = !!card.platformData.bsc;
      const kept = back.linkedFrom === "kept";
      return {
        ...state,
        checklistLinks,
        numberPicks,
        namePicks,
        matched: state.matched.filter((_, i) => i !== at),
        unmatchedBsc: !kept && bsc ? [...state.unmatchedBsc, card] : state.unmatchedBsc,
        unmatchedSl: !kept && !bsc ? [...state.unmatchedSl, card] : state.unmatchedSl,
        keptBsc: kept && bsc ? [...state.keptBsc, card] : state.keptBsc,
        keptSl: kept && !bsc ? [...state.keptSl, card] : state.keptSl,
      };
    }
    case "RENAME_KEPT": {
      const cardName = canonicalTypedName(action.cardName);
      if (!cardName || cardName.length > MAX_PLAYER_NAME_LENGTH) return state;
      const renamed = (c: PairingCard): PairingCard =>
        cardName === canonicalTypedName(c.cardName) ? c : { ...c, cardName };
      if (action.shelf === "checklist") {
        const at = Number(action.id);
        const row = state.checklistCards[at];
        if (!row || !state.checklistKept.includes(at)) return state;
        const next = renamed(row);
        if (next === row) return state;
        return {
          ...state,
          checklistCards: state.checklistCards.map((c, i) => (i === at ? next : c)),
        };
      }
      const list = action.shelf === "bsc" ? state.keptBsc : state.keptSl;
      const at = list.findIndex((c) => candidateKey(c) === action.id);
      if (at === -1) return state;
      const next = renamed(list[at]);
      if (next === list[at]) return state;
      const mapped = list.map((c, i) => (i === at ? next : c));
      return action.shelf === "bsc"
        ? { ...state, keptBsc: mapped }
        : { ...state, keptSl: mapped };
    }
    case "SET_TAGS":
      return state.tags === action.tags ? state : { ...state, tags: action.tags };
    case "UNLINK_SERVER_CHECKLIST": {
      const next = unlinkServerChecklist(state, action.cardKey);
      return next === state
        ? state
        : { ...next, namePicks: withoutKey(next.namePicks, action.cardKey) };
    }
    default:
      return state;
  }
}

/**
 * NEO-189 — a variation's NAME is part of its label, not decoration.
 *
 * Without it a set's variations are indistinguishable in this list: 2021 Topps
 * shows "#1b Fernando Tatis Jr." and "#1c Fernando Tatis Jr.", and three
 * "#13x Mookie Betts" rows, with nothing to tell them apart. An operator
 * pairing by hand has to pick the right one and cannot.
 *
 * The name is already on the card — BSC's "Sliding" / "In Dugout", SportLots'
 * bracketed equivalent — it just was not being shown. Folding it into `label`
 * rather than a badge means it reaches the aria-labels and the Maestro targets
 * too, which is where the ambiguity would bite hardest.
 */
export function label(card: PairingCard): string {
  const base = `#${card.cardNumber} ${card.cardName}`.trim();
  return card.cardVariation ? `${base} · ${card.cardVariation}` : base;
}

/**
 * NEO-201 — what to call a name-conflict row out loud, when the card number
 * cannot do the job on its own.
 *
 * The conflict region and its radiogroup were named `#227c` alone. Two
 * conflicting pairs on one number therefore announced two identically-named
 * regions and two identically-named radiogroups — precisely the ambiguity
 * `label()` exists to kill in the unmatched columns, left standing in the one
 * place on this screen where the operator is being asked to make a decision.
 *
 * The obvious fix — reuse `label()` — is wrong. `label()` reads `cardName`,
 * and `cardName` is the exact thing this control CHANGES: the region would
 * rename itself under the operator the instant they picked the other name. A
 * region whose accessible name mutates while you are using it is worse than
 * one that is merely ambiguous, because a screen reader re-announces it and
 * the thing you were just in appears to have become something else.
 *
 * So the disambiguator has to be stable across the choice, which rules out
 * every name-derived candidate. What is left:
 *
 *  - `cardVariation` — stable, and the only candidate that MEANS anything
 *    ("#227 · Sliding" / "#227 · In Dugout" is how the two rows differ on the
 *    printed card). Not always available: the row that motivated this had BSC
 *    filing #227c with an empty variation description, and two rows can also
 *    share one.
 *  - an ordinal — always available, stable now that `compareCards` gives the
 *    list a total order, but says nothing about WHICH card.
 *  - the marketplace ref — unique and stable, and unusable: SportLots refs are
 *    whole card titles ("#227 Carl Yastrzemski [ VAR SSSP ]"), so it reads as
 *    machine noise and re-announces the name that is under dispute.
 *
 * Hence: prefer the variation, fall back to an ordinal. The fallback is
 * decided PER NUMBER, not per row, so a group never mixes "· Sliding" with
 * "(2 of 2)" — a half-meaningful naming scheme is harder to follow than a
 * uniformly dull one, and "#227" versus "#227 · Sliding" distinguishes the two
 * rows only by an absence, which is not something you can hear.
 *
 * A number with a single conflict on it is not ambiguous and gets NO suffix:
 * "(1 of 1)" is noise on every ordinary row, and leaving the common case
 * byte-identical is also what keeps the existing Maestro selectors valid.
 *
 * Returned keyed by `candidateKey` because that is the row's identity;
 * `state.matched` is re-sorted after every dispatch, so an index would not
 * survive the trip to the render.
 */
export function conflictScopeLabels(
  matched: MatchedPair[],
  minted?: ReadonlyMap<string, string>,
  offersName?: (m: MatchedPair) => boolean,
): Map<string, string> {
  const byNumber = new Map<string, MatchedPair[]>();
  for (const m of matched) {
    // NEO-251: EITHER conflict puts the row in the naming scheme. The scope is
    // a property of the ROW, not of which field is disputed — two rows on one
    // number need telling apart whichever control they are carrying, and the
    // two controls on a single row must agree about what that row is called.
    // NEO-591: and a number to pick; named by the rule's number, which holds
    // still while the operator picks the other (`stableNumberOf`).
    if (
      !m.nameConflict &&
      !m.playersConflict &&
      !numberChoiceOf(EMPTY_NUMBER_STATE, m.card) &&
      !offersName?.(m)
    ) {
      continue;
    }
    const number = stableNumberOf(m.card, minted);
    const rows = byNumber.get(number);
    if (rows) rows.push(m);
    else byNumber.set(number, [m]);
  }

  const labels = new Map<string, string>();
  for (const [cardNumber, rows] of byNumber) {
    if (rows.length === 1) {
      labels.set(candidateKey(rows[0].card), `#${cardNumber}`);
      continue;
    }
    const variations = rows.map((m) => (m.card.cardVariation ?? "").trim());
    // Usable only if it actually separates every row in the group — an empty
    // one, or two rows sharing a description, and the whole group falls back.
    const useVariation =
      variations.every((v) => v.length > 0) &&
      new Set(variations).size === rows.length;
    rows.forEach((m, i) => {
      labels.set(
        candidateKey(m.card),
        useVariation
          ? `#${cardNumber} · ${variations[i]}`
          : `#${cardNumber} (${i + 1} of ${rows.length})`,
      );
    });
  }
  return labels;
}

/**
 * NEO-591 — a number as the picker and the chips print it: "#VA-AUBR", or
 * "NNO" for a card with no number.
 */
export function numberChoiceLabel(n: string): string {
  return isNoNumber(n) ? "NNO" : `#${n}`;
}

/**
 * NEO-591 — the numbers a Matched row offers, and which is chosen; null when
 * the sources print the card's number the same way (nothing to choose).
 *
 * The numbers come from `sourceNumbers` (the server's pairing, or a hand link
 * between the marketplaces) and, for a checklist row the operator linked by
 * hand, from that row beside the card's own. Chosen: a pick the operator made,
 * else what the card carries (`cardNumber`), else what Confirm would choose
 * for a hand link (`preferCardNumber`).
 */
export const EMPTY_NUMBER_STATE: Pick<
  State,
  "checklistLinks" | "checklistRows" | "numberPicks" | "mintedNumbers"
> = {
  checklistLinks: new Map(),
  checklistRows: null,
  numberPicks: new Map(),
  mintedNumbers: new Map(),
};

/**
 * NEO-591 — the players the operator's checklist lists for this card: the
 * hand link's row, else the one the server paired, else (a pair stored before
 * the row was kept) the checklist's side of the card's players disagreement.
 * Undefined when no checklist row is behind the card or the row names nobody.
 */
export function checklistPlayersOf(
  state: Pick<State, "checklistLinks" | "checklistRows">,
  card: PairingCard,
): string[] | undefined {
  const rowIndex = state.checklistLinks.get(candidateKey(card));
  const players =
    (rowIndex === undefined ? undefined : state.checklistRows?.[rowIndex]?.players) ??
    card.checklistLink?.row?.players ??
    card.checklistConflict?.players?.checklist;
  const named = (players ?? []).map((n) => n.trim()).filter(Boolean);
  return named.length > 0 ? named : undefined;
}

/**
 * The adapter from a Matched row to the name picker's list: the marketplaces'
 * names (the pair's two when they disagree, else the card's own), the
 * operator's checklist's, and a name the operator typed. Everything past this
 * function reads a list of `{source, value}`.
 *
 * ONE rule for "the checklist names the card differently": `playersAgree`,
 * the very check the server runs for its players disagreement
 * (`compareChecklistRow`). A checklist that agrees (a trailing "SP" dropped,
 * a surname only, a different order) is not a source of its own, so nothing
 * is warned here that the wizard would not ask later. Agreeing with either
 * marketplace's answer counts: a name a marketplace already gave needs no
 * third pill.
 */
export function nameSourceOptions(
  state: Pick<State, "checklistLinks" | "checklistRows">,
  m: MatchedPair,
): PickOption[] {
  const out: PickOption[] = [];
  const conflict = m.nameConflict;
  if (conflict) {
    out.push({ source: "bsc", value: conflict.bsc }, { source: "sportlots", value: conflict.sportlots });
  } else {
    const platforms = [
      ...(m.card.platformData.bsc ? ["bsc"] : []),
      ...(m.card.platformData.sportlots ? ["sportlots"] : []),
    ];
    for (const source of platforms.length > 0 ? platforms : ["bsc"]) {
      out.push({ source, value: m.card.cardName });
    }
  }
  // NEO-736 (Jason, 2026-12-05): a difference the Tidy Up cameo button would
  // offer (`checklistConflict.players.cameoShaped`, read by the server with
  // `tidyCameo`'s rule) shows no checklist name here; Tidy Up asks about it.
  const listed = m.card.checklistConflict?.players?.cameoShaped
    ? undefined
    : checklistPlayersOf(state, m.card);
  if (listed !== undefined) {
    const cardPlayers = (m.card.players ?? []).map((n) => n.trim()).filter(Boolean);
    const answers: string[][] = [
      cardPlayers.length > 0 ? cardPlayers : [m.card.cardName],
      ...(conflict ? [[conflict.bsc], [conflict.sportlots]] : []),
    ];
    if (!answers.some((answer) => playersAgree(answer, listed))) {
      out.push({ source: "checklist", value: listed.join(" / "), own: true });
    }
  }
  if (conflict?.custom !== undefined) {
    out.push({ source: "typed", value: conflict.custom, exact: true });
  }
  return out;
}

/**
 * NEO-591 — the names a Matched row offers, and which is chosen; null when the
 * sources name the card the same way (nothing to choose). One answer for every
 * name difference, wherever it came from: the two marketplaces, a marketplace
 * and the operator's checklist, a server pairing or a hand link.
 *
 * Chosen: a pick the operator made, else what the card carries now (the
 * default is the existing name rule: the pair's chosen side, or the card's own
 * title).
 */
export function nameChoiceOf(
  state: Pick<State, "checklistLinks" | "checklistRows" | "namePicks">,
  m: MatchedPair,
): {
  choices: PickChoice[];
  chosen: string;
  /** The operator's checklist is one of the sources. */
  hasChecklist: boolean;
} | null {
  const sources = nameSourceOptions(state, m);
  const choices = pickChoices(sources);
  // Names that fold to the same key (accents, punctuation) are not a
  // difference the marketplaces are asked about either (`conflictingNames`).
  const differ = new Set(choices.map((c) => nameKey(c.value))).size > 1;
  if (!m.nameConflict && !differ) return null;
  if (choices.length < 2) return null;
  const conflict = m.nameConflict;
  const carried = conflict
    ? conflict.chosen === "bsc"
      ? conflict.bsc
      : conflict.chosen === "sportlots"
        ? conflict.sportlots
        : (conflict.custom ?? conflict.bsc)
    : m.card.cardName;
  const picked = state.namePicks.get(candidateKey(m.card));
  return {
    choices,
    chosen: (findChoice(choices, picked) ?? findChoice(choices, carried) ?? choices[0]).value,
    hasChecklist: sources.some((o) => o.source === "checklist"),
  };
}

/**
 * The name the operator picked on a row whose checklist names the card
 * differently, if it is still one of the names on offer. Not `nameChoiceOf`:
 * a name typed over the row can leave one pill (nothing left to choose) and is
 * still the operator's answer.
 */
export function settledNameOf(
  state: Pick<State, "checklistLinks" | "checklistRows" | "namePicks">,
  m: MatchedPair,
): string | undefined {
  const picked = state.namePicks.get(candidateKey(m.card));
  if (picked === undefined) return undefined;
  const sources = nameSourceOptions(state, m);
  if (!sources.some((o) => o.source === "checklist")) return undefined;
  return findChoice(pickChoices(sources), picked)?.value;
}

/**
 * NEO-736 — the name Confirm saves for a Matched row whose pills were shown:
 * the operator's pick when the checklist's name was on offer (`settledNameOf`),
 * else the checked pill (their click moves a marketplace pill's
 * `nameConflict.chosen`, which `nameChoiceOf` reads; untouched, it is the
 * preselect). The checked pill settles a row whose pills include the
 * checklist's, and any shown row still carrying a players disagreement
 * (`carriesPlayersConflict`: the checklist agreed with one marketplace, so its
 * pill is hidden but its disagreement with the other marketplace remains).
 * A row that showed no pills has none; a pick no longer on offer settles
 * nothing, as before.
 */
export function confirmedNameOf(
  state: Pick<State, "checklistLinks" | "checklistRows" | "namePicks">,
  m: MatchedPair,
  carriesPlayersConflict: boolean,
): string | undefined {
  const picked = settledNameOf(state, m);
  if (picked !== undefined) return picked;
  if (state.namePicks.has(candidateKey(m.card))) return undefined;
  const shown = nameChoiceOf(state, m);
  return shown && (shown.hasChecklist || carriesPlayersConflict) ? shown.chosen : undefined;
}

/**
 * The adapter from the wire's `sourceNumbers` (keyed bsc / sportlots /
 * checklist) to the picker's list. Everything past this function reads a list
 * of `{source, value}`, so a marketplace or a second checklist is one more
 * entry here and nothing in the picker. A fully generic wire would send the
 * list itself (`[{source, value}]`) and this would be a copy.
 */
export function numberSourceOptions(printed: SourceNumbers): PickOption[] {
  const out: PickOption[] = [];
  // NEO-1109: a number that differs from the checklist's only by capitals is
  // offered the checklist's way (the two are one pill).
  const spelled = (value: string) => inChecklistCapitals(value, printed.checklist);
  if (printed.bsc !== undefined) out.push({ source: "bsc", value: spelled(printed.bsc) });
  if (printed.sportlots !== undefined) out.push({ source: "sportlots", value: spelled(printed.sportlots) });
  if (printed.checklist !== undefined) {
    out.push({ source: "checklist", value: printed.checklist, own: true });
  }
  return out;
}

export function numberChoiceOf(
  state: Pick<State, "checklistLinks" | "checklistRows" | "numberPicks" | "mintedNumbers">,
  card: PairingCard,
): {
  options: string[];
  /** The same options as pills: value, who said it, whether only the operator did. */
  choices: PickChoice[];
  chosen: string;
  disagree: boolean;
} | null {
  const key = candidateKey(card);
  const rowIndex = state.checklistLinks.get(key);
  const rowNumber = rowIndex === undefined ? undefined : state.checklistRows?.[rowIndex]?.number;
  const printed: SourceNumbers = {
    ...(card.sourceNumbers ?? (rowNumber !== undefined ? ownSourceNumbers(card) : {})),
    ...(rowNumber !== undefined ? { checklist: rowNumber } : {}),
  };
  const sources = numberSourceOptions(printed);
  // NEO-591: a minted card's own number (SportLots' "38" minted to "38b") is
  // an option beside the one that was printed.
  const minted = card.numberMinted
    ? (state.mintedNumbers.get(key) ?? card.cardNumber.trim())
    : undefined;
  let choices = pickChoices(sources);
  if (minted !== undefined && !choices.some((c) => c.value === minted)) {
    choices = pickChoices([{ source: "minted", value: minted }, ...sources]);
  }
  const options = choices.map((c) => c.value);
  if (options.length < 2) return null;
  const picked = state.numberPicks.get(key)?.trim();
  const chosen =
    rowNumber !== undefined
      ? picked !== undefined && options.includes(picked)
        ? picked
        : preferOverChecklistNumber(card.cardNumber, rowNumber).trim()
      : card.cardNumber.trim();
  return {
    options,
    choices,
    chosen: options.includes(chosen) ? chosen : options[0],
    // "38" and "38a" agree: offered, but nothing to flag.
    disagree: numbersDiffer(printed),
  };
}
