import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import DialogFrame, { trapTab } from "../modules/DialogFrame";
import NeonButton from "../modules/NeonButton";
import { Checkbox } from "../primitives/Checkbox";
import { ConfirmDialog } from "../modules/confirm-dialog";
import type { Id } from "../../convex/_generated/dataModel";
import { isEditableTarget } from "../../lib/dom/is-editable-target";
import { MAX_OPERATOR_DELETE_IDS } from "../../lib/cards/commit-limits";
import type { AttributeTagMap } from "../../convex/lib/attributeTags";
import { badgeWordDiff, rowBadges, type RowBadge } from "./attribute-badges";

/**
 * NEO-203 phase C — the content-diff review.
 *
 * ## Where this sits, and why it is its own dialog
 *
 *   fetch → CardPairingModal → **SyncReviewModal** → EntityReviewWizard → commit
 *
 * Pairing is an IDENTITY question ("which marketplace row is which NB row").
 * This is an EDITORIAL one ("upstream now says something different about a card
 * you already own — is it right?"). Different mental tasks, so a separate
 * dialog, reusing the pairing modal's chrome (portal + Radix `Theme`, focus
 * trap, collapsible sections, Cancel/Confirm footer) so it does not read as a
 * different application.
 *
 * ## The governing rule
 *
 * NeonBinder owns its card data. A marketplace exists only to link an NB card
 * back to a marketplace for listing. So a re-sync refreshes linkage
 * unconditionally and writes a CONTENT field only where the operator says so —
 * which is what every checkbox on this screen is. Nothing here is destructive
 * by default: unreviewed means not applied, un-ticked means not deleted.
 *
 * ## Escape is a FORWARD skip, not an abort
 *
 * `CardPairingModal`'s Escape aborts the whole sync, and correctly: nothing has
 * been decided there and nothing has been written, so cancelling costs only the
 * fetch. By the time this dialog opens, pairing IS decided, and the defaults on
 * this screen are already the safe answer. So Escape here means "skip reviewing
 * changes and carry on with nothing extra applied" — the pipeline advances,
 * linkage still refreshes, content is left alone and nothing is deleted.
 * Copying the earlier dialog's semantics would throw away a confirmed pairing
 * to avoid an editorial question, which is the wrong trade.
 */

export type SyncDiffField = {
  /** A member of the server's `NB_CONTENT_FIELDS`. */
  name: string;
  /** 1 = trust-critical, 2 = substantive-or-cosmetic. Server-assigned. */
  tier: number;
  oldValue: string;
  newValue: string;
  source: "bsc" | "sportlots" | "both" | "none";
  /**
   * Server-computed: do the two values fold to the same thing under the same
   * name fold `CardPairingModal` uses? A fold-equal change is a reformatting
   * rather than a rewrite.
   */
  foldEqual: boolean;
  /**
   * NEO-797 — the raw attribute tokens either side holds. Sent for the
   * `attributes` field only, so its diff can be read in the Set Builder row's
   * badge words instead of as two joined strings.
   */
  oldTokens?: string[];
  newTokens?: string[];
};

export type SyncDiffCard = {
  /** Index into the confirmed card array the diff was computed from. */
  index: number;
  cardNumber: string;
  cardName: string;
  bucket: "identical" | "formattingOnly" | "contentChanges" | "new";
  existingId?: Id<"cardChecklist">;
  baseVersion?: number;
  fields: SyncDiffField[];
};

export type SyncDiffConflict = {
  index: number;
  cardNumber: string;
  cardName: string;
  bsc: { rowId: Id<"cardChecklist">; cardNumber: string; cardName: string };
  sportlots: { rowId: Id<"cardChecklist">; cardNumber: string; cardName: string };
};

export type SyncDiff = {
  cards: SyncDiffCard[];
  removedUpstream: {
    fullyOrphaned: Array<{
      id: Id<"cardChecklist">;
      cardNumber: string;
      cardName: string;
      sides: Array<"bsc" | "sportlots">;
    }>;
    partialOrphanCount: number;
  };
  conflicts: SyncDiffConflict[];
  collisionInsertCount: number;
  /**
   * How many incoming cards were left unmatched BECAUSE a match key was
   * ambiguous — deliberately NOT how many ambiguous keys exist. See the note
   * where this renders, and `WithheldMatchKeys` in convex/selectorOptions.ts.
   */
  ambiguityBlockedCount: number;
};

/** Which NB row the operator believes a cross-side-conflicted card really is. */
export type ConflictChoice = "bsc" | "sportlots" | "new";

export type SyncReviewResult = {
  /** Card index → the content fields the operator accepted for it. */
  applyFieldsByIndex: Record<number, string[]>;
  /** Card index → the matched row's `lastUpdated` at review time. */
  baseVersionByIndex: Record<number, number>;
  operatorDeleteIds: Array<Id<"cardChecklist">>;
  /** Indices deliberately withheld from this commit — see the conflicts section. */
  heldBackIndices: number[];
  conflictResolutions: Array<{
    index: number;
    cardNumber: string;
    choice: ConflictChoice;
  }>;
};

const FIELD_LABEL: Record<string, string> = {
  cardName: "Card name",
  playerIds: "Players",
  teamOnCardIds: "Team",
  attributes: "Attributes",
  printRun: "Print run",
  unnumberedPrintRun: "Print run (not numbered)",
  // NEO-217 (E): `autographType` was retired from NB_CONTENT_FIELDS and the
  // diff, so the server can no longer emit a field entry for it — a label here
  // would be dead. "Is this card autographed" is `features.autographed` alone.
  cardVariation: "Variation",
};

/**
 * Which marketplace this card came from.
 *
 * Per-CARD rather than per-field, because the BSC↔SportLots merge happens in
 * `CardPairingModal.mergePair` and does not record which side won each field —
 * a per-field claim would be a guess wearing the authority of a badge. The
 * distinction the operator actually needs is still carried: a SportLots-only
 * card is the one to look at hardest, because SL's ref IS the seller's own free
 * text (NEO-91) and so its "corrections" are the least trustworthy.
 */
const SOURCE_LABEL: Record<SyncDiffField["source"], string> = {
  bsc: "via BSC",
  sportlots: "via SportLots",
  both: "via BSC + SportLots",
  none: "",
};

/**
 * The checkbox map's key. `#` cannot appear in either half - a card index is
 * a number and a field name is an `NB_CONTENT_FIELDS` identifier - so the
 * join is unambiguous.
 */
const fieldKey = (index: number, name: string) => `${index}#${name}`;

/**
 * Does this diff contain anything a human has to look at?
 *
 * Exported because `CardChecklist` asks BEFORE mounting the dialog: a re-sync
 * that changed nothing and orphaned nothing must not put a modal in front of
 * the operator that they can only click through. Same precedent as the
 * `candidateCount === 0` short-circuit that skips the pairing dialog.
 *
 * Conflicts count as reviewable even though the operator cannot resolve them
 * into this commit (see the conflicts section): cards being held back is
 * exactly the kind of thing that must not happen silently.
 */
export function needsSyncReview(diff: SyncDiff): boolean {
  return (
    diff.conflicts.length > 0 ||
    diff.removedUpstream.fullyOrphaned.length > 0 ||
    diff.cards.some(
      (c) => c.bucket === "formattingOnly" || c.bucket === "contentChanges",
    )
  );
}

/**
 * The initial checkbox state, by `fieldKey`.
 *
 * ONE rule: a change is pre-accepted if and only if it FOLDS EQUAL — i.e. it is
 * a reformatting ("Jose" → "José", "Ken Griffey Jr" → "Ken Griffey Jr."), not a
 * rewrite. That is the spec's tier-3 overlay, and it deliberately outranks the
 * field's own tier: a tier-1 field whose change folds equal is still the same
 * statement about the card, so pre-accepting it is safe, and refusing to would
 * make the "200 cards re-capitalised" case unbulk-acceptable for exactly the
 * fields most likely to be re-capitalised.
 *
 * Everything else — every substantive change, on every field — starts
 * UNCHECKED. An operator who closes this dialog without reading it applies
 * nothing, which is the whole ownership rule expressed as a default.
 *
 * Exported for its own test: this seeding IS the safety property.
 */
export function seedCheckedFields(cards: SyncDiffCard[]): Record<string, boolean> {
  const seeded: Record<string, boolean> = {};
  for (const c of cards) {
    for (const f of c.fields) {
      seeded[fieldKey(c.index, f.name)] = f.foldEqual;
    }
  }
  return seeded;
}

/** Split the reviewable cards into the two bulk groups the screen shows. */
export function groupDiffCards(cards: SyncDiffCard[]): {
  formattingOnly: SyncDiffCard[];
  contentChanges: SyncDiffCard[];
  identicalCount: number;
  newCount: number;
} {
  const formattingOnly: SyncDiffCard[] = [];
  const contentChanges: SyncDiffCard[] = [];
  let identicalCount = 0;
  let newCount = 0;
  for (const c of cards) {
    if (c.bucket === "formattingOnly") formattingOnly.push(c);
    else if (c.bucket === "contentChanges") contentChanges.push(c);
    else if (c.bucket === "identical") identicalCount++;
    else newCount++;
  }
  return { formattingOnly, contentChanges, identicalCount, newCount };
}

type DiffLine = {
  sign: "−" | "+";
  word: "was" | "now" | "removed" | "added";
  text: string;
  /**
   * The badges `text` was joined from, when it is badge words: each carries its
   * own `spoken` suffix (a tag dropped from listings), which the screen reader
   * hears and the visible text does not show.
   */
  badges?: RowBadge[];
};

/** A line as a sentence: each badge's word with what it says aloud. */
function spokenLine(l: DiffLine): string {
  return l.badges ? l.badges.map((b) => `${b.label}${b.spoken}`).join(", ") : l.text;
}

/**
 * NEO-797 — how one field's change reads, as `−`/`+` lines.
 *
 * Every field but a tokened `attributes` change reads old then new, as it
 * always has. An attributes change lists only the badge words that went
 * (`−`) and the ones that came (`+`), a side with none getting no line
 * (`delta`); a change with neither (a reorder, an alias) falls back to the
 * full old and new badge words so the row never reads as empty.
 */
function describeChange(
  field: SyncDiffField,
  tags: AttributeTagMap | undefined,
): { lines: DiffLine[]; delta: boolean } {
  const em = "—";
  const pair = (
    oldText: string,
    newText: string,
    oldBadges?: RowBadge[],
    newBadges?: RowBadge[],
  ): DiffLine[] => [
    { sign: "−", word: "was", text: oldText || em, badges: oldBadges?.length ? oldBadges : undefined },
    { sign: "+", word: "now", text: newText || em, badges: newBadges?.length ? newBadges : undefined },
  ];
  if (
    field.name !== "attributes" ||
    field.oldTokens === undefined ||
    field.newTokens === undefined
  ) {
    return { lines: pair(field.oldValue, field.newValue), delta: false };
  }
  const { removed, added } = badgeWordDiff(field.oldTokens, field.newTokens, tags);
  if (removed.length === 0 && added.length === 0) {
    const oldBadges = rowBadges(field.oldTokens, tags);
    const newBadges = rowBadges(field.newTokens, tags);
    const words = (badges: RowBadge[]) => badges.map((b) => b.label).join(", ");
    return {
      lines: pair(words(oldBadges), words(newBadges), oldBadges, newBadges),
      delta: false,
    };
  }
  const lines: DiffLine[] = [];
  if (removed.length > 0) {
    lines.push({
      sign: "−",
      word: "removed",
      text: removed.map((b) => b.label).join(", "),
      badges: removed,
    });
  }
  if (added.length > 0) {
    lines.push({
      sign: "+",
      word: "added",
      text: added.map((b) => b.label).join(", "),
      badges: added,
    });
  }
  return { lines, delta: true };
}

/** What a checkbox's accessible name says the change is. */
function changeSummary(
  field: SyncDiffField,
  tags: AttributeTagMap | undefined,
): string {
  const { lines, delta } = describeChange(field, tags);
  if (delta) {
    return lines
      .map((l) => `${l.sign === "−" ? "removes" : "adds"} ${spokenLine(l)}`)
      .join(", ");
  }
  const spoken = (l: DiffLine) => (l.text === "—" ? "empty" : spokenLine(l));
  return `${spoken(lines[0])} becomes ${spoken(lines[1])}`;
}

/** `−`/`+` old-vs-new pair, git-diff shaped, in the app's own palette. */
function FieldDiff({
  field,
  tags,
}: {
  field: SyncDiffField;
  tags: AttributeTagMap | undefined;
}) {
  return (
    <div className="font-mono text-xs leading-5 min-w-0">
      {describeChange(field, tags).lines.map((l) => (
        <div
          key={l.sign}
          className={`${
            l.sign === "−" ? "text-neon-pink-text" : "text-neon-green-text"
          } break-words`}
        >
          {/* The glyph is decoration; the word ("was"/"now", or "removed"/
              "added" for a badge-word delta) is what AT reads. */}
          <span aria-hidden="true">{l.sign} </span>
          <span className="sr-only">{l.word} </span>
          {l.badges
            ? l.badges.map((b, i) => (
                <Fragment key={b.key}>
                  {i > 0 ? ", " : ""}
                  {b.label}
                  {b.spoken !== "" && <span className="sr-only">{b.spoken}</span>}
                </Fragment>
              ))
            : l.text}
        </div>
      ))}
    </div>
  );
}

function CardDiffRow({
  card,
  checked,
  onToggleField,
  tags,
}: {
  card: SyncDiffCard;
  checked: Record<string, boolean>;
  onToggleField: (index: number, name: string) => void;
  tags: AttributeTagMap | undefined;
}) {
  return (
    <li className="border border-rule-strong rounded p-3 bg-raised/40">
      <div className="text-sm text-ink font-medium mb-2">
        #{card.cardNumber} {card.cardName}
      </div>
      <ul className="flex flex-col gap-2">
        {card.fields.map((f) => {
          const isChecked = checked[fieldKey(card.index, f.name)] ?? false;
          return (
            <li key={f.name}>
              <Checkbox
                className="text-xs text-ink-2"
                checked={isChecked}
                onChange={() => onToggleField(card.index, f.name)}
                // The visible label is the field name; the accessible name has
                // to carry the card too, or a screen-reader user hears "Card
                // name" nine times with nothing to tell them apart (WCAG 2.4.6).
                aria-label={`Apply ${
                  FIELD_LABEL[f.name] ?? f.name
                } to #${card.cardNumber} ${card.cardName}: ${changeSummary(f, tags)}`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">
                    {FIELD_LABEL[f.name] ?? f.name}
                  </span>
                  {f.tier === 1 && (
                    <span
                      // a11y: pink-on-pink here needs a LOWER fill opacity, not
                      // higher — text and background share a hue, so raising
                      // the tint drags the background toward the text color
                      // and contrast falls. /20 measured 3.99:1 against this
                      // row's actual (composited) background — fails WCAG
                      // 1.4.3's 4.5:1 for this text-xs badge, on exactly the
                      // label the tier exists to make someone stop and read.
                      // /10 measures 4.55:1.
                      className="rounded px-1.5 py-0.5 bg-neon-pink/10 text-neon-pink-text"
                      // Not decoration: "check this one deliberately" is the
                      // entire point of the tier.
                    >
                      needs review
                    </span>
                  )}
                  {f.foldEqual && (
                    <span className="rounded px-1.5 py-0.5 bg-chip text-ink-2">
                      formatting
                    </span>
                  )}
                  {SOURCE_LABEL[f.source] && (
                    <span className="rounded px-1.5 py-0.5 bg-neon-blue/15 text-neon-blue-text">
                      {SOURCE_LABEL[f.source]}
                    </span>
                  )}
                </span>
              </Checkbox>
              <div className="pl-6">
                <FieldDiff field={f} tags={tags} />
              </div>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

/** "1 selection" / "2 selections". */
function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export default function SyncReviewModal({
  isOpen,
  diff,
  setLabel,
  saving,
  restoreFocusRef,
  onSkip,
  onConfirm,
  maxDeleteSelection = MAX_OPERATOR_DELETE_IDS,
  knownTags,
}: {
  isOpen: boolean;
  diff: SyncDiff;
  /**
   * NEO-294 — the ceiling on how many cards one commit may be told to delete.
   *
   * Defaults to the SAME constant `commitCardChecklistFinalize` throws on, so
   * production has one number and it lives in `lib/cards/commit-limits.ts`.
   * It is a prop rather than a bare import so the cap's own behaviour — the
   * notice, the capped bulk-select, the refused tick — can be exercised at a
   * handful of rows instead of the thousand-plus a real cap would need
   * rendered. A component test that has to build the ceiling to test the
   * ceiling is a test nobody runs.
   */
  maxDeleteSelection?: number;
  /**
   * NEO-797 — the tag vocabulary, so an attributes change reads in the same
   * badge words the Set Builder row prints. Absent while it is still loading.
   */
  knownTags?: AttributeTagMap;
  /** e.g. "Dugout Collection Artist's Proofs" — names the set in the heading. */
  setLabel?: string;
  /** The pipeline is already working; the footer buttons lock. */
  saving?: boolean;
  /**
   * a11y: where to send keyboard focus when this dialog closes, PREFERRED
   * over this component's own `document.activeElement`-at-mount capture.
   *
   * That capture is the right default when this modal is opened directly
   * from a click (nothing async in between — `document.activeElement` at
   * mount really is the trigger). It is NOT reliable for this modal
   * specifically: its one real caller (`CardChecklist`) mounts it only after
   * unmounting `CardPairingModal` and then `await`ing a Convex query, so by
   * the time this component's own mount effect runs, whatever was focused
   * before that async gap has already reverted to `<body>` — capturing that
   * would "restore" focus to nowhere. A caller that knows its own durable
   * trigger (e.g. the button that started the whole pipeline) can hand it
   * over here instead. Optional and additive: every existing caller/test that
   * omits it keeps the exact original mount-time-capture behavior.
   */
  restoreFocusRef?: RefObject<HTMLElement | null>;
  /**
   * Escape, or the footer's "Skip". Advances the pipeline applying NOTHING
   * extra — NOT an abort of the sync.
   */
  onSkip: () => void;
  onConfirm: (result: SyncReviewResult) => void;
}) {
  const groups = useMemo(() => groupDiffCards(diff.cards), [diff.cards]);

  const [checked, setChecked] = useState<Record<string, boolean>>(() =>
    seedCheckedFields(diff.cards),
  );
  const [deleteIds, setDeleteIds] = useState<Record<string, boolean>>({});
  const [conflictChoice, setConflictChoice] = useState<
    Record<number, ConflictChoice>
  >(() => Object.fromEntries(diff.conflicts.map((c) => [c.index, "new"])));
  // Collapsed by default — the whole point of the split is that 200
  // re-capitalisations do not bury the six changes that matter.
  const [formattingCollapsed, setFormattingCollapsed] = useState(true);
  const [confirmingDeletes, setConfirmingDeletes] = useState(false);
  /**
   * NEO-220 — is the "skip anyway?" confirm on screen?
   *
   * Separate from `confirmingDeletes`: that one guards a DESTRUCTIVE apply,
   * this one guards walking away from selections that were never applied. Both
   * are "are you sure", and they are never open at once — `requestSkip` stands
   * down while the delete confirm has the screen.
   */
  const [skipConfirmOpen, setSkipConfirmOpen] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const skipBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
  // a11y: the control the delete-confirm was opened FROM. Backing out of the
  // confirm (Cancel, or Escape) unmounts the confirm's own DOM but leaves the
  // review dialog open — nothing then moves focus back to Apply & Continue,
  // so the browser drops it to <body> the instant the focused Cancel button
  // is removed. Same failure shape documented for this codebase's shared
  // busy-flag pattern; the fix here is the same idea, just triggered by a
  // conditional unmount instead of a `disabled` flip.
  const applyBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    // a11y: prefer the caller's durable trigger (see restoreFocusRef's own
    // doc comment) over document.activeElement — falls back to the original
    // capture-on-mount behavior whenever the prop is absent, so every caller
    // that does not pass it keeps working exactly as before. Captured into a
    // local rather than read again in the cleanup: restoreFocusRef.current
    // is a plain DOM ref (React does not clear it out from under an effect
    // the way it would a ref callback), and reading it once keeps this an
    // ordinary mount/unmount pairing.
    const restoreTarget = restoreFocusRef?.current;
    triggerRef.current =
      restoreTarget ?? (document.activeElement as HTMLElement | null);
    const id = requestAnimationFrame(() => skipBtnRef.current?.focus());
    return () => {
      cancelAnimationFrame(id);
      triggerRef.current?.focus?.();
    };
  }, [isOpen, restoreFocusRef]);

  // Non-destructive by default, every time: focus lands on Cancel, not on the
  // button that deletes rows.
  useEffect(() => {
    if (!confirmingDeletes) return;
    const id = requestAnimationFrame(() => confirmCancelRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [confirmingDeletes]);

  const toggleField = useCallback((index: number, name: string) => {
    setChecked((prev) => {
      const key = fieldKey(index, name);
      return { ...prev, [key]: !prev[key] };
    });
  }, []);

  const formattingFieldKeys = useMemo(
    () =>
      groups.formattingOnly.flatMap((c) =>
        c.fields.map((f) => fieldKey(c.index, f.name)),
      ),
    [groups.formattingOnly],
  );
  const allFormattingAccepted =
    formattingFieldKeys.length > 0 &&
    formattingFieldKeys.every((k) => checked[k]);

  const toggleAllFormatting = useCallback(() => {
    setChecked((prev) => {
      const next = { ...prev };
      const accepting = !formattingFieldKeys.every((k) => prev[k]);
      for (const k of formattingFieldKeys) next[k] = accepting;
      return next;
    });
  }, [formattingFieldKeys]);

  // NEO-797 (Jason: "we need to add a 'select all' to this screen"): every
  // field checkbox on the screen, formatting-only rows included. They only
  // set the field ticks - never the delete ticks, never a conflict choice.
  const allFieldKeys = useMemo(
    () => diff.cards.flatMap((c) => c.fields.map((f) => fieldKey(c.index, f.name))),
    [diff.cards],
  );
  const setAllFields = useCallback(
    (value: boolean) => {
      setChecked((prev) => {
        const next = { ...prev };
        for (const k of allFieldKeys) next[k] = value;
        return next;
      });
    },
    [allFieldKeys],
  );

  const selectedDeleteIds = useMemo(
    () =>
      diff.removedUpstream.fullyOrphaned
        .filter((r) => deleteIds[r.id as string])
        .map((r) => r.id),
    [diff.removedUpstream.fullyOrphaned, deleteIds],
  );

  const acceptedFieldCount = useMemo(
    () => Object.values(checked).filter(Boolean).length,
    [checked],
  );

  const buildResult = useCallback((): SyncReviewResult => {
    const applyFieldsByIndex: Record<number, string[]> = {};
    const baseVersionByIndex: Record<number, number> = {};
    for (const c of diff.cards) {
      if (c.baseVersion === undefined) continue;
      const accepted = c.fields
        .filter((f) => checked[fieldKey(c.index, f.name)])
        .map((f) => f.name);
      // An empty list is the same statement as no list at all, and the server
      // fails closed on both — so send neither, and keep the wire identical to
      // an unreviewed commit for every untouched card.
      if (accepted.length === 0) continue;
      applyFieldsByIndex[c.index] = accepted;
      baseVersionByIndex[c.index] = c.baseVersion;
    }
    return {
      applyFieldsByIndex,
      baseVersionByIndex,
      operatorDeleteIds: selectedDeleteIds,
      heldBackIndices: diff.conflicts.map((c) => c.index),
      conflictResolutions: diff.conflicts.map((c) => ({
        index: c.index,
        cardNumber: c.cardNumber,
        choice: conflictChoice[c.index] ?? "new",
      })),
    };
  }, [checked, conflictChoice, diff.cards, diff.conflicts, selectedDeleteIds]);

  const submit = useCallback(() => {
    setConfirmingDeletes(false);
    onConfirm(buildResult());
  }, [buildResult, onConfirm]);

  const handleApply = useCallback(() => {
    if (selectedDeleteIds.length > 0) {
      setConfirmingDeletes(true);
      return;
    }
    submit();
  }, [selectedDeleteIds.length, submit]);

  /**
   * NEO-220 — how many decisions skipping would leave on the table.
   *
   * Not "edits the operator made": the fold-equal fields arrive pre-ticked, and
   * skipping drops those too. What the operator is walking away from is the
   * SELECTION as it stands, so that is what the number counts and what the
   * confirm's title says.
   */
  const unappliedSelections = acceptedFieldCount + selectedDeleteIds.length;

  /**
   * The single door out of the review. Both Escape and the footer's "Skip
   * changes" come through here.
   *
   * Skip is a FORWARD move, not an abort (see this file's header) — the paired
   * cards still save either way, which is why the confirm's wording is about
   * what does NOT get applied rather than about losing work.
   */
  const requestSkip = useCallback(() => {
    // The delete confirm has the screen; it is a modal over a modal, and
    // stacking a third would be one "are you sure" too many.
    if (confirmingDeletes) return;
    if (unappliedSelections === 0) {
      onSkip();
      return;
    }
    setSkipConfirmOpen(true);
  }, [confirmingDeletes, onSkip, unappliedSelections]);

  if (!isOpen) return null;

  const orphans = diff.removedUpstream.fullyOrphaned;
  const anyOrphanSelected = selectedDeleteIds.length > 0;
  /*
   * ── NEO-294: one commit can only be told to delete so much ───────────────
   *
   * `commitCardChecklistFinalize` refuses a list longer than
   * `MAX_OPERATOR_DELETE_IDS`, and it refuses it in the FINALIZE phase — after
   * every card chunk has already written. So a "Select all" that seeded the
   * whole orphan array bought the operator a failed commit on top of a
   * half-finished one, for a list the screen had already shown them.
   *
   * The cap is applied here, against the same constant the server throws on,
   * and it is never silent: the count is stated, the selection stops at it,
   * and the ticked rows are the FIRST ones in the list the operator is
   * looking at, so "run it again for the rest" is a sentence they can act on.
   */
  const deleteListFull = selectedDeleteIds.length >= maxDeleteSelection;
  const orphansOverCap = orphans.length > maxDeleteSelection;
  const selectableOrphanCount = Math.min(orphans.length, maxDeleteSelection);
  const allOrphansSelected =
    orphans.length > 0 && selectedDeleteIds.length === selectableOrphanCount;

  return (
    <DialogFrame
      labelledBy="sync-review-heading"
      scrimClassName="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      panelClassName="bg-raised-deep border border-rule-strong shadow-offset rounded-lg w-full max-w-4xl max-h-[92vh] flex flex-col"
      scrimRef={dialogRef}
      scrimProps={{
        onKeyDown: (e) => {
          if (e.key === "Escape") {
            // The nested delete confirm owns its own Escape; it stops
            // propagation, so reaching here means it is not open.
            e.stopPropagation();
            // NEO-220: the skip confirm is a sibling in this portal and owns
            // Escape while it is open.
            if (skipConfirmOpen) return;
            // NEO-220 (D8): inside a text field Escape means something
            // smaller and local. Checkboxes are excluded from "editable" —
            // Escape from a tick box is still a skip.
            if (isEditableTarget(e.target)) return;
            requestSkip();
            return;
          }
          // Keep Tab inside the dialog — aria-modal="true" promises this.
          trapTab(e, dialogRef.current);
        },
      }}
      afterPanel={
        /* One confirm, for deletions only. Not a type-to-confirm: that is
            proportionate to deleting a whole set, not to a handful of cards an
            operator has just individually ticked. */
        confirmingDeletes && (
          <div
            ref={confirmDialogRef}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sync-delete-confirm-heading"
            aria-describedby="sync-delete-confirm-body"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                // Escape here backs out of the confirm ONLY. It must not also
                // skip the review behind it — one keypress that dismisses two
                // dialogs is how an operator loses work they had just
                // finished.
                e.stopPropagation();
                setConfirmingDeletes(false);
                // a11y: Apply & Continue is still mounted (only the confirm's
                // own DOM unmounts), so it is safe to focus synchronously —
                // no rAF/remount race to wait out. See applyBtnRef's comment.
                applyBtnRef.current?.focus();
                return;
              }
              if (e.key !== "Tab") return;
              // a11y: this alertdialog is a DOM descendant of the outer
              // review dialog's own `dialogRef`, so without stopping
              // propagation AND trapping Tab locally here, an unhandled Tab
              // bubbles up to the outer dialog's onKeyDown, which computes
              // its focusable set from the WHOLE subtree — including the
              // review dialog's own checkboxes and buttons sitting behind
              // this overlay. Concretely: Shift+Tab from this dialog's own
              // first focusable (Cancel) would not match the outer handler's
              // "first" element (the review dialog's own first checkbox), so
              // the outer handler no-ops and native Tab order takes over,
              // walking focus straight into content that is supposed to be
              // inert while this confirm is open. Trapping — and stopping
              // propagation — here keeps Tab entirely inside whichever
              // dialog is actually on top, matching what `aria-modal="true"`
              // promises.
              e.stopPropagation();
              const root = confirmDialogRef.current;
              if (!root) return;
              const focusable = root.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), [href], select, textarea, [tabindex]:not([tabindex="-1"])',
              );
              if (focusable.length === 0) return;
              const first = focusable[0];
              const last = focusable[focusable.length - 1];
              if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
              } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
              }
            }}
          >
            <div className="bg-raised-deep border border-rule-strong shadow-offset rounded-lg w-full max-w-md p-4">
              <h3
                id="sync-delete-confirm-heading"
                className="text-base font-semibold text-ink"
              >
                Delete {selectedDeleteIds.length.toLocaleString()} card
                {selectedDeleteIds.length === 1 ? "" : "s"}?
              </h3>
              <p
                id="sync-delete-confirm-body"
                className="text-xs text-ink-3 mt-2"
              >
                These rows and their cross-listings are removed from NeonBinder.
                Anything that varies them is re-parented rather than deleted.
                This cannot be undone.
                {/* NEO-294 — a capped selection says what it is leaving
                    behind, at the last moment it matters.
                    Gated on the cap ACTUALLY BITING, not on the list merely
                    being long. `orphansOverCap` alone is a fact about the
                    LIST: a dealer who scans 1,247 delisted rows and
                    deliberately ticks three of them — the normal case — was
                    told "1,244 of the 1,247 … stay for now — run the sync
                    again to clear them", which instructs him to delete 1,244
                    cards he had just chosen to keep. The sentence is only
                    true when the ceiling, not the operator, decided what was
                    left out. */}
                {orphansOverCap && deleteListFull && (
                  <>
                    {" "}
                    {(orphans.length - selectedDeleteIds.length).toLocaleString()}{" "}
                    of the {orphans.length.toLocaleString()} cards in this list
                    are staying — one pass can only take{" "}
                    {maxDeleteSelection.toLocaleString()}. Run Sync Sets again
                    to clear the rest.
                  </>
                )}
              </p>
              <div className="flex justify-end gap-2 mt-4">
                <NeonButton
                  ref={confirmCancelRef}
                  variant="secondary"
                  size="2"
                  onClick={() => {
                    setConfirmingDeletes(false);
                    // a11y: see applyBtnRef's comment above — this button is
                    // about to unmount while focused, and the review dialog
                    // stays open, so without this the browser drops focus to
                    // <body> the instant it disappears.
                    applyBtnRef.current?.focus();
                  }}
                  aria-label="Cancel deleting cards"
                >
                  Cancel
                </NeonButton>
                <NeonButton
                  variant="negative"
                  size="2"
                  onClick={submit}
                  aria-label={`Confirm deleting ${selectedDeleteIds.length.toLocaleString()} cards`}
                >
                  Delete
                </NeonButton>
              </div>
            </div>
          </div>
        )
      }
      beside={
        /* NEO-220 — a SIBLING of the review dialog, so its Escape and its
          backdrop click are its own. Unlike the delete confirm above (which is
          a descendant and has to stop propagation to stay that way), this one
          needs no such arrangement. */
        skipConfirmOpen && (
        <ConfirmDialog
          title={`${plural(unappliedSelections, "selection")} not applied — skip anyway?`}
          description="Skip applies none of your ticked changes and deletes nothing. The cards you paired still save."
          confirmLabel="Skip anyway"
          // Nothing is written on this path, so there is no in-flight window.
          busyLabel="Skip anyway"
          busy={false}
          onConfirm={() => {
            setSkipConfirmOpen(false);
            onSkip();
          }}
          onCancel={() => setSkipConfirmOpen(false)}
        />
      )
      }
    >
          <header className="p-4 border-b border-rule-strong">
            <h2
              id="sync-review-heading"
              className="text-lg font-semibold text-ink"
            >
              Review Changes{setLabel ? ` — ${setLabel}` : ""}
            </h2>
            <p className="text-xs text-ink-3 mt-1">
              NeonBinder owns this checklist. A sync always refreshes the
              marketplace links; it only changes what a card SAYS where you tick
              a box below. Nothing here is applied — or deleted — unless you say
              so.
            </p>
            <p className="text-xs text-ink-3 mt-1">
              {groups.contentChanges.length} card
              {groups.contentChanges.length === 1 ? "" : "s"} with content
              changes · {groups.formattingOnly.length} formatting-only ·{" "}
              {groups.newCount} new · {groups.identicalCount} unchanged
              {orphans.length > 0
                ? ` · ${orphans.length} no longer listed upstream`
                : ""}
            </p>
            {allFieldKeys.length > 0 && (
              <div className="flex gap-2 mt-3">
                <NeonButton
                  variant="secondary"
                  size="1"
                  onClick={() => setAllFields(true)}
                  aria-label="Select all changes"
                >
                  Select all
                </NeonButton>
                <NeonButton
                  variant="secondary"
                  size="1"
                  onClick={() => setAllFields(false)}
                  aria-label="Select none of the changes"
                >
                  Select none
                </NeonButton>
              </div>
            )}
          </header>

          <div className="flex-1 overflow-y-auto px-4 pb-4 pt-4 flex flex-col gap-5">
            {/* ── Cross-side conflicts ──────────────────────────────────────
                A card whose BSC ref and SportLots ref point at two DIFFERENT
                NB rows. Surfaced rather than resolved silently, on the same
                "surfacing beats narrowing" principle the matching cascade
                itself runs on.

                HONESTY NOTE — read before "fixing" this. The commit contract
                has no target-row override, and inventing a client-supplied row
                id was ruled out by the security audit: the server must decide
                which row an incoming card is, from data the client cannot
                forge. So NO choice here can retarget the write, and the card is
                held back from this commit whichever option is picked. The
                radiogroup records the operator's reading so it can be reported
                back; a follow-up sync matches the card once the duplicate
                linkage upstream is corrected. */}
            {diff.conflicts.length > 0 && (
              <section aria-labelledby="sync-review-conflicts">
                <h3
                  id="sync-review-conflicts"
                  className="text-sm font-semibold text-neon-pink-text mb-1"
                >
                  Linked to two cards ({diff.conflicts.length}) — held back from
                  this sync
                </h3>
                <p className="text-xs text-ink-3 mb-2">
                  Each of these is linked by BuySportsCards to one NeonBinder
                  card and by SportLots to a different one. NeonBinder will not
                  write either row while they disagree, so these cards are not
                  saved this time. Record which you believe is right — the next
                  sync matches it once the duplicate link upstream is fixed.
                </p>
                <ul className="flex flex-col gap-2">
                  {diff.conflicts.map((c) => {
                    const chosen = conflictChoice[c.index] ?? "new";
                    const options: Array<{
                      value: ConflictChoice;
                      label: string;
                      detail: string;
                    }> = [
                      {
                        value: "bsc",
                        label: "BSC row",
                        detail: `#${c.bsc.cardNumber} ${c.bsc.cardName}`,
                      },
                      {
                        value: "sportlots",
                        label: "SportLots row",
                        detail: `#${c.sportlots.cardNumber} ${c.sportlots.cardName}`,
                      },
                      {
                        value: "new",
                        label: "Treat as new",
                        detail: "neither — this is its own card",
                      },
                    ];
                    return (
                      <li
                        key={c.index}
                        className="border border-rule-strong rounded p-3 bg-raised/40"
                      >
                        <div className="text-sm text-ink font-medium mb-2">
                          #{c.cardNumber} {c.cardName}
                        </div>
                        {/* Same control shape as the pairing modal's
                            nameConflict choice: a real radiogroup with roving
                            tabindex and arrow-key selection, because this is a
                            mutually-exclusive one-of-three, not three toggles. */}
                        <div
                          role="radiogroup"
                          aria-label={`Which NeonBinder card is #${c.cardNumber} ${c.cardName}?`}
                          data-sync-conflict={c.index}
                          className="flex flex-wrap items-center gap-2"
                          onKeyDown={(e) => {
                            if (
                              !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                                e.key,
                              )
                            ) {
                              return;
                            }
                            // APG: focus moves WITH selection on a
                            // single-select radiogroup, and wraps at both ends.
                            e.preventDefault();
                            const order = options.map((o) => o.value);
                            const step =
                              e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
                            const at = order.indexOf(chosen);
                            const next =
                              order[(at + step + order.length) % order.length];
                            setConflictChoice((prev) => ({
                              ...prev,
                              [c.index]: next,
                            }));
                            requestAnimationFrame(() => {
                              dialogRef.current
                                ?.querySelector<HTMLElement>(
                                  `[data-sync-conflict="${c.index}"] [role="radio"][tabindex="0"]`,
                                )
                                ?.focus();
                            });
                          }}
                        >
                          {options.map((o) => (
                            <button
                              key={o.value}
                              type="button"
                              role="radio"
                              aria-checked={chosen === o.value}
                              tabIndex={chosen === o.value ? 0 : -1}
                              // Starts with the visible label so speech input
                              // matches what is announced (WCAG 2.5.3).
                              aria-label={`${o.label} — ${o.detail}`}
                              onClick={() =>
                                setConflictChoice((prev) => ({
                                  ...prev,
                                  [c.index]: o.value,
                                }))
                              }
                              className={`text-xs rounded px-2 py-1.5 ${
                                chosen === o.value
                                  ? "bg-notice-info-bg text-ink ring-2 ring-selection"
                                  : "bg-chip/60 text-ink-2"
                              }`}
                            >
                              {/* A non-colour cue for the state the ring/hue
                                  pair alone would carry (WCAG 1.4.1). */}
                              <span aria-hidden="true">
                                {chosen === o.value ? "✓ " : ""}
                              </span>
                              {o.label}
                              <span className="text-ink-3"> — {o.detail}</span>
                            </button>
                          ))}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* ── Content changes: expanded, reviewed one at a time ───────── */}
            <section aria-labelledby="sync-review-content">
              <h3
                id="sync-review-content"
                className="text-sm font-semibold text-ink-2 mb-2"
              >
                Content changes ({groups.contentChanges.length})
              </h3>
              {groups.contentChanges.length === 0 ? (
                <p className="text-xs text-ink-3">
                  Nothing upstream contradicts what NeonBinder already says.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {groups.contentChanges.map((c) => (
                    <CardDiffRow
                      key={c.index}
                      card={c}
                      checked={checked}
                      onToggleField={toggleField}
                      tags={knownTags}
                    />
                  ))}
                </ul>
              )}
            </section>

            {/* ── Formatting only: collapsed, one button accepts the lot ──── */}
            {groups.formattingOnly.length > 0 && (
              <section aria-labelledby="sync-review-formatting">
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                  {/* a11y: the sibling sections ("Content changes", "Linked to
                      two cards", "No longer listed upstream") all head
                      themselves with a real <h3>, which is what lets a
                      screen-reader user jump section-to-section by heading
                      (NVDA/JAWS "H" key etc). This section's own heading IS
                      interactive (an APG disclosure button), so it gets the
                      same treatment the pattern calls for — a heading
                      WRAPPING the button — rather than dropping out of the
                      heading list entirely. `className="contents"` keeps the
                      <h3> from adding its own box/font-size, so nothing here
                      looks different. */}
                  <h3 className="contents">
                    <button
                      type="button"
                      id="sync-review-formatting"
                      className="text-sm font-semibold text-ink-2"
                      aria-expanded={!formattingCollapsed}
                      // a11y: only meaningful while expanded — the list
                      // unmounts entirely rather than being hidden when
                      // collapsed, so there is nothing to point at at that
                      // point, which is the same "not in the tree" disclosure
                      // behaviour aria-expanded is reporting.
                      aria-controls="sync-review-formatting-list"
                      onClick={() => setFormattingCollapsed((v) => !v)}
                      aria-label={`${
                        formattingCollapsed ? "Expand" : "Collapse"
                      } formatting-only changes, ${groups.formattingOnly.length} cards`}
                    >
                      <span aria-hidden="true">
                        {formattingCollapsed ? "▶" : "▼"}{" "}
                      </span>
                      Formatting only ({groups.formattingOnly.length})
                    </button>
                  </h3>
                  <NeonButton
                    variant="secondary"
                    size="1"
                    onClick={toggleAllFormatting}
                    aria-label={
                      allFormattingAccepted
                        ? "Skip all formatting changes"
                        : "Accept all formatting changes"
                    }
                  >
                    {allFormattingAccepted
                      ? "Skip all formatting changes"
                      : "Accept all formatting changes"}
                  </NeonButton>
                </div>
                <p className="text-xs text-ink-3 mb-2">
                  Spelling, capitalisation and accents only — these cards still
                  say the same thing, so they are pre-accepted.
                </p>
                {!formattingCollapsed && (
                  <ul id="sync-review-formatting-list" className="flex flex-col gap-2">
                    {groups.formattingOnly.map((c) => (
                      <CardDiffRow
                        key={c.index}
                        card={c}
                        checked={checked}
                        onToggleField={toggleField}
                        tags={knownTags}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* ── No longer listed upstream ──────────────────────────────── */}
            {orphans.length > 0 && (
              <section aria-labelledby="sync-review-removed">
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                  <h3
                    id="sync-review-removed"
                    className="text-sm font-semibold text-ink-2"
                  >
                    {`No longer listed upstream (${orphans.length.toLocaleString()})`}
                  </h3>
                  {/* Bulk select is scoped to THIS list, which is only the
                      fully-orphaned rows — a card still live on one of its
                      marketplaces never reaches a delete affordance at all. */}
                  <button
                    type="button"
                    className="text-xs text-ink-2 underline"
                    onClick={() =>
                      setDeleteIds(
                        allOrphansSelected
                          ? {}
                          : Object.fromEntries(
                              // NEO-294 — the first `MAX_OPERATOR_DELETE_IDS`,
                              // not the whole array. See `deleteListFull`.
                              orphans
                                .slice(0, maxDeleteSelection)
                                .map((r) => [r.id as string, true]),
                            ),
                      )
                    }
                    // a11y (WCAG 2.5.3 Label in Name): the accessible name has
                    // to START from the visible words, or voice control loses
                    // the control — "click Select all" cannot reach a button
                    // whose accessible name never contains "Select all". Over
                    // the cap the VISIBLE label changes too, because the
                    // button no longer selects all and saying it does is the
                    // falsehood, not the aria-label.
                    aria-label={
                      allOrphansSelected
                        ? "Clear every delete selection"
                        : orphansOverCap
                          ? `Select first ${maxDeleteSelection.toLocaleString()} of ${orphans.length.toLocaleString()} cards for deletion`
                          : `Select all ${orphans.length.toLocaleString()} cards for deletion`
                    }
                  >
                    {allOrphansSelected
                      ? "Clear all"
                      : orphansOverCap
                        ? `Select first ${maxDeleteSelection.toLocaleString()}`
                        : "Select all"}
                  </button>
                </div>
                <p className="text-xs text-ink-3 mb-2">
                  Every marketplace this card was linked to answered this sync,
                  and none of them lists it any more. A marketplace dropping a
                  card never deletes it here — these rows keep their NeonBinder
                  data unless you tick them.
                  {diff.removedUpstream.partialOrphanCount > 0 && (
                    <>
                      {" "}
                      {diff.removedUpstream.partialOrphanCount.toLocaleString()}{" "}
                      further row
                      {diff.removedUpstream.partialOrphanCount === 1
                        ? " is"
                        : "s are"}{" "}
                      unaccounted for but still live on at least one marketplace
                      (or contested), so {"they are"} not offered for deletion.
                    </>
                  )}
                </p>
                {/* TODO(NEO-203): the partial orphans above should also carry a
                    per-card chip in the checklist itself (a `ChecklistSourceFilter`
                    `Chip`, per the "removed-upstream" section of
                    .claude/agent-memory/card-collector-tester/neo-203-content-diff-review-spec.md).
                    That needs a persisted per-row orphan marker, which is a
                    schema change and a separate concern from this review. */}
                {/* NEO-294 — stated before the list, because it changes what
                    the bulk-select button does. Not role="alert": it is a
                    standing limit the operator can read at any time, not an
                    event. It describes BOTH controls it governs: the bulk
                    button above and the per-row checkboxes below, which point
                    here with aria-describedby — a screen-reader user who
                    focuses a dimmed row after the cap bites gets this text and
                    nothing else, so a sentence about the bulk button alone
                    left them to infer why their own tick did nothing. */}
                {orphansOverCap && (
                  <p
                    id="sync-delete-cap"
                    className="text-xs text-notice-warn-ink mb-2"
                  >
                    One pass can delete up to{" "}
                    {maxDeleteSelection.toLocaleString()} cards. Select first{" "}
                    {maxDeleteSelection.toLocaleString()} takes them from the
                    top of this list of {orphans.length.toLocaleString()} —
                    apply these, then run Sync Sets again for the rest. Once{" "}
                    {maxDeleteSelection.toLocaleString()} are ticked, another
                    tick is refused until you untick one.
                  </p>
                )}
                <ul className="flex flex-col gap-1">
                  {orphans.map((r) => {
                    return (
                      <li key={r.id as string}>
                        <Checkbox
                          className="text-xs text-ink-2"
                          // ALWAYS unchecked to begin with. Not a style choice:
                          // deletion is the one irreversible action on this
                          // screen.
                          checked={!!deleteIds[r.id as string]}
                          onChange={() =>
                            setDeleteIds((prev) => {
                              // NEO-294 — un-ticking is always allowed;
                              // ticking past the cap is not. Refused here as
                              // well as on Select all, or an operator could
                              // walk past the ceiling one row at a time and
                              // hit the server's refusal instead of this
                              // screen's own count.
                              const already = !!prev[r.id as string];
                              if (!already && deleteListFull) return prev;
                              return { ...prev, [r.id as string]: !already };
                            })
                          }
                          // The reason a tick does nothing has to be reachable
                          // from the control that refused it, and the control
                          // has to stay in the tab order to be read at all —
                          // so aria-disabled, never native `disabled`.
                          aria-disabled={
                            deleteListFull && !deleteIds[r.id as string]
                              ? true
                              : undefined
                          }
                          aria-describedby={
                            orphansOverCap ? "sync-delete-cap" : undefined
                          }
                          aria-label={`Delete #${r.cardNumber} ${r.cardName}`}
                        >
                          #{r.cardNumber} {r.cardName}
                          <span className="text-ink-3">
                            {" "}
                            — was on{" "}
                            {r.sides
                              .map((s) => (s === "bsc" ? "BSC" : "SportLots"))
                              .join(" + ")}
                          </span>
                        </Checkbox>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* Both lines count CARDS, and both are suppressed at zero.
                `ambiguityBlockedCount` used to be a count of ambiguous KEYS,
                which on a variant fanned out across two marketplace series is
                a large number in perfectly healthy data: the 1996 Score
                re-sync announced "110 match keys are held by more than one
                card, so those cards are treated as new" directly above "0
                new". Every card had matched on its ref and the fallback tiers
                were never consulted, so the sentence was false — and false in
                the alarming direction, on exactly the duplicate-numbered sets
                this whole feature exists for. The server now reports how many
                cards ambiguity actually cost a match, so this line appears
                only when it has something to say. */}
            {(diff.collisionInsertCount > 0 ||
              diff.ambiguityBlockedCount > 0) && (
              <p className="text-xs text-ink-3" role="status">
                {diff.collisionInsertCount > 0 &&
                  `${diff.collisionInsertCount} card${
                    diff.collisionInsertCount === 1 ? "" : "s"
                  } will be saved as new rows because another card claimed the same match. `}
                {diff.ambiguityBlockedCount > 0 &&
                  `${diff.ambiguityBlockedCount} card${
                    diff.ambiguityBlockedCount === 1 ? "" : "s"
                  } could not be matched to an existing card because more than one card claims the same identity — ${
                    diff.ambiguityBlockedCount === 1
                      ? "it will be saved as a new row"
                      : "they will be saved as new rows"
                  } rather than guessed at.`}
              </p>
            )}
          </div>

          <footer className="p-4 border-t border-rule-strong flex items-center justify-between gap-2 flex-wrap">
            {/* a11y (WCAG 4.1.3): this running total updates on every checkbox
                toggle, the same "cart count" shape the SC's own examples use —
                without a live region a screen-reader user gets no non-visual
                feedback that their tick changed the count that is about to be
                applied. role="status" only (no explicit aria-live): the role
                already implies aria-live="polite" + aria-atomic="true", and it
                never toggles to "alert" here, so there is no reason to add the
                explicit attribute — see the codebase's own status/alert notice
                pattern for when that IS needed. */}
            <span className="text-xs text-ink-3" role="status">
              {acceptedFieldCount.toLocaleString()} change
              {acceptedFieldCount === 1 ? "" : "s"} will be applied
              {anyOrphanSelected
                ? ` · ${selectedDeleteIds.length.toLocaleString()} card${
                    selectedDeleteIds.length === 1 ? "" : "s"
                  } will be deleted`
                : ""}
              {/* NEO-294 — this counter is sticky and already a live region,
                  so it is the surface that can tell a screen-reader user why
                  ticking stopped working AT THE MOMENT it stops: the count
                  they just changed is the count that hit the ceiling. */}
              {anyOrphanSelected && deleteListFull
                ? " — the most one pass can take."
                : ""}
            </span>
            <div className="flex gap-2">
              <NeonButton
                ref={skipBtnRef}
                variant="secondary"
                size="2"
                disabled={saving}
                onClick={requestSkip}
                // Deliberately NOT "Cancel": this does not cancel the sync. The
                // paired cards are still saved; only the content changes and
                // deletions on this screen are skipped.
                aria-label="Skip reviewing changes and continue"
              >
                Skip changes
              </NeonButton>
              <NeonButton
                ref={applyBtnRef}
                size="2"
                disabled={saving}
                onClick={handleApply}
                aria-label="Apply selected changes"
              >
                {saving ? "Saving…" : "Apply & Continue"}
              </NeonButton>
            </div>
          </footer>
    </DialogFrame>
  );
}
