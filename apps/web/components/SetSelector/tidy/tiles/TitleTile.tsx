import { useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { assessListingTitle, titleDescription } from "../../../../convex/features/generateListing";
import { titleFitsOnShortName } from "../../../../convex/features/listingInputs";
import { MAX_LISTING_SHORT_NAME_LENGTH } from "../../../../convex/listingShortName";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { isQuietFocus } from "../../../primitives/Autocomplete";
import { Input } from "../../../primitives/Input";
import { OverflowTextarea } from "../../../primitives/OverflowTextarea";
import NeonButton from "../../../modules/NeonButton";
import { oneLine } from "../../card-titles";
import { SET_NAME_SHORTENED_TEXT } from "../../title-copy";
import LeftOutPills from "../../LeftOutPills";
import {
  ASPECT_VALUE_MAX,
  LISTING_TITLE_MAX,
  OVER_FIELD_CLASS,
  TitleLengthAlert,
  TitleLengthMeter,
  overFieldProps,
  titleLengthState,
} from "../../TitleLengthMeter";
import { useTitlePreview } from "../../useTitlePreview";
import { SOURCES_WITH_CHECKLIST, SOURCE_KEYS } from "../../reconciliation-sources";
import { ChoiceChip } from "../../../SetUp/ui";
import { useBeforeSave, useWalkDiscount, useWalkHold } from "../before-save";
import { useAnswered } from "../answered";
import { useInlinePart } from "../inline-stack";
import { titleCutReasonOf, type TitleDropWhich, type TitleDrops } from "../../card-attention";
import { TITLE_DROP_TEXT } from "../parts/copy";
import TidyTile, { ApplyToAllButton, TidyNote, WRAP_LABEL_CLASS, type TidyTileLevel } from "../TidyTile";
import type { TidyTileProps } from "../tile-types";

/**
 * NEO-645 callout 7 — "Listing title".
 *
 * - Pink over 80 characters, and then it opens ready to edit. The tile stays
 *   pink while it is over; the box keeps its ordinary outline and only the
 *   characters past 80 are pink behind the letters (`OverflowTextarea`, NEO-712,
 *   Jason: "just the characters over 80 should have a pink background"). Blue when the
 *   generated title was cut to fit (`titleCut`) or the variation is over the
 *   item-specific cap (`variationOverLimit`). Plain otherwise, because the
 *   tile also carries the purple notes ("Left out", "Numbers didn't match"),
 *   which only ever show on a card that is already a stop.
 * - A title that fits only because the set name was shortened ("Shorten the
 *   set name"), with nothing else left out, is no blue check (Jason,
 *   2026-11-23): a purple note says "Set name shortened to fit." and shows only
 *   because the card is in the walk for another reason.
 * - Regenerate keeps its name. It rebuilds the title (and, like the side
 *   panel's, the description) and saves it when it fits.
 * - "Shorten the set name for every card" opens the set-name field inline.
 *   This card's title updates live as the name is typed; Save writes the name
 *   and retitles every card (`tidyCards.applySetNameToTitles`).
 * - The variation editor appears for `variationOverLimit` only: a variation
 *   over the item-specific cap, the one case the old Card titles step offered
 *   the trim. After a save, "Apply to the N cards with the same variation"
 *   offers the trim to the rest.
 * - NEO-711: "Drop Team when necessary" and "Drop Number when necessary", the
 *   checklist's two stored settings, as pressed toggles. Each shows when this
 *   card's current title left its whole team (resp. its number) out
 *   (`titleCutReasonOf(row).cut`), on or off, and never on a guest card.
 *   Pressing one writes the checklist row (`titleDrops.setTitleDrop`); the
 *   walk's attention reads it live, so the cards it releases leave the walk.
 *   No title changes.
 *
 * - NEO-712: each "Left out to fit" pill is a button that puts its piece back
 *   into the title being edited, where the generator places it
 *   (`titleWithPieceBack`). The pills read what the box shows (the live
 *   set-name preview too), and stay while it is over 80, so an operator can
 *   cut more by hand and add others back.
 *
 * Everything saves as it is answered (J1) and opens inline, never in a dialog.
 */

/** `tidyCards.MAX_APPLY_CARDS`, hand-copied: the server graph cannot be imported here. Keep in step. */
const MAX_APPLY_CARDS = 100;

const OVER_TEXT = "Over the limit, so it opens ready to edit.";
const FITS_NOW = "Fits now. Enter saves it.";
const TITLE_SAVE_FAILED = "Didn't save, try again.";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The tile's alert line, and which control put it there. The Drop toggles clear
 * only an error of their own, so pressing one never wipes a failed title save.
 */
type TileError = { text: string; from: "title" | "drop" };

/** The status line's words after a Drop toggle saves: the Attributes panel's toast, word for word. */
function dropSavedText(which: TitleDropWhich, on: boolean): string {
  return `${on ? "Saved" : "Cleared"} ${TITLE_DROP_TEXT[which]}`;
}
const DROP_SAVED_LINES: ReadonlySet<string> = new Set(
  (["team", "number"] as const).flatMap((which) => [dropSavedText(which, true), dropSavedText(which, false)]),
);

/**
 * Right after a save closed the part the operator was in: focus has fallen to
 * the page when the focused field or button unmounted. Then the save was an
 * ANSWER and `answered` moves focus on; focus on a live control (Regenerate,
 * which also saves) is not an answer, and stays where it is.
 */
function focusIsLost(): boolean {
  const active = document.activeElement;
  return !(active && active !== document.body && active.isConnected);
}

export default function TitleTile(props: TidyTileProps) {
  // One body per card: a drafted title or an open field never carries over.
  return <TitleTileBody key={props.row._id} {...props} />;
}

function TitleTileBody({ row, attention, leafId, leafCards, setName, titleDrops }: TidyTileProps) {
  const updateCard = useMutation(api.selectorOptions.updateCard);
  const applySetNameToTitles = useMutation(api.tidyCards.applySetNameToTitles);
  const applyVariation = useMutation(api.tidyCards.applyVariation);
  const uid = useId();
  const answered = useAnswered();

  const stored = row.listingTitle ?? "";
  const over = attention.items.some((i) => i.kind === "titleOverLimit");
  const cut = attention.items.some((i) => i.kind === "titleCut");
  const variationOver = attention.items.some((i) => i.kind === "variationOverLimit");

  // ── the title field ───────────────────────────────────────────────────
  // `draft` is null while the title is shown as text; an over-cap title opens
  // already in edit mode.
  const [draft, setDraft] = useState<string | null>(over ? stored : null);
  const [openedByOperator, setOpenedByOperator] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TileError | null>(null);
  const [overByKeystroke, setOverByKeystroke] = useState(false);
  const [fitsNow, setFitsNow] = useState(false);
  // The operator has typed in the title box themselves: their words stay, and a
  // set-name preview stops replacing them.
  const [typedOwn, setTypedOwn] = useState(false);
  // NEO-839: the box follows the stored title. When it changes (another tile's
  // answer, a scheduled set-name retitle) and the operator has not changed the
  // box themselves, the open box takes the new stored title in this same render,
  // so no frame shows the old text and the walk's hold never sticks to words
  // nobody typed. An editor that opened itself closes if the new title fits and
  // stays open on it if it is still over; one the operator opened (Edit title,
  // a focus, a Regenerate that came back over) stays open. Typed words and a
  // put-back (both `typedOwn`) are never replaced. A box that holds focus is never
  // closed here, whoever put the focus there (`holdsFocus` follows the box's own
  // focus and blur; the walk's own focus is not a touch, so it does not set
  // `openedByOperator`), so focus cannot fall to the page. A
  // save in flight keeps the box open too: Regenerate's first write changes
  // `stored` while its second is still going, and the save closes the box itself
  // when it finishes.
  const [holdsFocus, setHoldsFocus] = useState(false);
  if (draft === null && holdsFocus) setHoldsFocus(false);
  const [storedSeen, setStoredSeen] = useState(stored);
  if (storedSeen !== stored) {
    setStoredSeen(stored);
    if (draft !== null && !typedOwn) {
      setDraft(openedByOperator || over || busy || holdsFocus ? stored : null);
      setFitsNow(false);
      setOverByKeystroke(false);
    }
  }
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  const editing = draft !== null;
  const text = draft ?? stored;

  const closeEditor = () => {
    setDraft(null);
    setOpenedByOperator(false);
    setFitsNow(false);
    setTypedOwn(false);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  };
  // An editor that opened itself (over the cap) does not own Esc until the
  // operator touches it, so Esc on arrival still means "Save for later".
  useInlinePart(editing && openedByOperator, closeEditor, titleRef);

  // The tile is keyed per card: a save that outlives it must not answer for the card that follows.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The title write in flight (Save title, Enter, Regenerate), so Save & next waits for it
  // instead of writing the same words again (NEO-839).
  const inFlight = useRef<Promise<boolean> | null>(null);

  // `quiet`: Save & next is the one saving, and the walk moves on itself, so nothing here
  // answers or moves focus (NEO-839).
  const writeTitle = useCallback(
    async (next: string, regenerate: boolean, quiet: boolean) => {
      const trimmed = oneLine(next).trim();
      if (!trimmed || titleLengthState(trimmed.length, LISTING_TITLE_MAX).over) return false;
      setBusy(true);
      setError(null);
      try {
        await updateCard({ id: row._id, listingTitle: trimmed });
        if (regenerate) {
          // Like the side panel's Regenerate: a description that reads as the
          // builder's own is rebuilt; one the operator wrote is left alone.
          await updateCard({ id: row._id, regenerateDescription: true }).catch(() => undefined);
        }
        const closeField = () => {
          setDraft(null);
          setOpenedByOperator(false);
          setFitsNow(false);
          setTypedOwn(false);
        };
        if (quiet) {
          closeField();
        } else {
          // The field and its Save button go in this commit, so focus is read straight after it
          // and the walk is told then: not a frame later, when the walk's own focus repair may
          // already have put focus on a control and the answer would be missed (NEO-909).
          flushSync(() => {
            closeField();
            setBusy(false);
          });
          if (mounted.current && focusIsLost()) answered();
        }
        return true;
      } catch (e) {
        // Save & next shows its own "Didn't save, try again": the tile adds a line only when the
        // server said something more specific, never the same generic words twice.
        const text = userFacingMessage(e, TITLE_SAVE_FAILED);
        if (!quiet || text !== TITLE_SAVE_FAILED) setError({ text, from: "title" });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [row._id, updateCard, answered],
  );
  const saveTitle = useCallback(
    (next: string, regenerate = false, quiet = false) => {
      const flight = writeTitle(next, regenerate, quiet);
      inFlight.current = flight;
      void flight.finally(() => {
        if (inFlight.current === flight) inFlight.current = null;
      });
      return flight;
    },
    [writeTitle],
  );

  const applyGenerated = useCallback(
    (title: string) => {
      setDraft(title);
      // A regenerated title that is too long stays in the box (it cannot save),
      // and the operator's own press opened it, so Esc is its way out (NEO-839).
      if (titleLengthState(title.length, LISTING_TITLE_MAX).over) setOpenedByOperator(true);
      setFitsNow(false);
      setOverByKeystroke(false);
      setTypedOwn(false);
      void saveTitle(title, true);
    },
    [saveTitle],
  );
  const preview = useTitlePreview(row._id, applyGenerated);
  const previewData = useQuery(api.selectorOptions.previewListingTitle, { cardId: row._id });

  // ── the set name ──────────────────────────────────────────────────────
  const [shortening, setShortening] = useState(false);
  const [setNameDraft, setSetNameDraft] = useState("");
  const [setNameBusy, setSetNameBusy] = useState(false);
  const [setNameError, setSetNameError] = useState<string | null>(null);
  const [setNameSaved, setSetNameSaved] = useState<string | null>(null);
  const setNameRef = useRef<HTMLTextAreaElement | null>(null);
  const shortenButtonRef = useRef<HTMLButtonElement | null>(null);
  const setNamePanelRef = useRef<HTMLDivElement | null>(null);
  const closeSetName = () => {
    setShortening(false);
    requestAnimationFrame(() => shortenButtonRef.current?.focus());
  };
  useInlinePart(shortening, closeSetName, setNamePanelRef);

  const livePreviewTitle = useMemo(() => {
    if (!shortening || !previewData?.inputs) return null;
    const box = setNameDraft.trim();
    return assessListingTitle({ ...previewData.inputs, setShortName: box || undefined }).title;
  }, [shortening, previewData, setNameDraft]);

  // The server measures the trimmed name, so the meter and the hold read it
  // (NEO-839). The pink reads the raw text, as the box shows what was typed.
  const setNameLength = setNameDraft.trim().length;
  const setNameOver = titleLengthState(setNameLength, MAX_LISTING_SHORT_NAME_LENGTH).over;

  const applySetName = async () => {
    const name = setNameDraft.trim();
    if (!name || setNameBusy || setNameOver) return;
    setSetNameBusy(true);
    setSetNameError(null);
    try {
      const result: { scheduled: boolean } = await applySetNameToTitles({
        leafId,
        cardId: row._id,
        listingShortName: name,
        regenerateListing: true,
      });
      setSetNameSaved(
        result.scheduled
          ? "Set name saved. The other cards' titles are updating."
          : "Set name saved.",
      );
      setShortening(false);
      setDraft(null);
      // The box is the saved title again: the next Shorten previews into it.
      setTypedOwn(false);
      setFitsNow(false);
      setOverByKeystroke(false);
      setOpenedByOperator(false);
    } finally {
      setSetNameBusy(false);
    }
  };

  // ── the variation ─────────────────────────────────────────────────────
  const [variationFrom] = useState(() => (row.cardVariation ?? "").trim());
  const [variationDraft, setVariationDraft] = useState(row.cardVariation ?? "");
  const [variationSaved, setVariationSaved] = useState<string | null>(null);
  const [variationBusy, setVariationBusy] = useState(false);
  // Said into an always-mounted status line, empty until a save lands (the tile
  // opens with nothing to announce), and cleared when a save starts so a second
  // save of the same words is a change again.
  const [variationNote, setVariationNote] = useState("");
  const [variationError, setVariationError] = useState<string | null>(null);
  // Only a variation over the aspect cap is offered for trimming; once saved it
  // stays open so "Apply to the N cards" can offer the trim to the rest.
  const showVariation = variationOver || variationSaved !== null;

  const saveVariation = async () => {
    const next = variationDraft.trim();
    if (variationBusy || next === (row.cardVariation ?? "").trim()) return;
    setVariationBusy(true);
    setVariationError(null);
    setVariationNote("");
    try {
      await updateCard({ id: row._id, cardVariation: next, regenerateListing: true });
      setVariationSaved(next);
      setVariationNote("Variation saved.");
    } catch (e) {
      setVariationError(userFacingMessage(e, "Didn't save, try again."));
    } finally {
      setVariationBusy(false);
    }
  };

  const sameVariation = useMemo(
    () =>
      variationSaved === null
        ? []
        : leafCards
            .filter((c) => c._id !== row._id && (c.cardVariation ?? "").trim() === variationFrom)
            .slice(0, MAX_APPLY_CARDS),
    [variationSaved, variationFrom, leafCards, row._id],
  );

  // ── what to say about the title ───────────────────────────────────────
  // While the set name is being shortened, the title (the box too, when it is
  // open) shows this card with the new set name as it is typed, until the
  // operator types a title of their own.
  const previewing = livePreviewTitle !== null && !typedOwn;
  const shown = previewing ? livePreviewTitle : text;
  // While the set name is being shortened, pills and put-backs read the card
  // with the set name typed so far, as it will be once saved (the preview, and
  // a put-back into it): the name stands in for the description, so the
  // description's words are not "left out".
  const typedSetName = useMemo(
    () => (livePreviewTitle !== null ? { setShortName: setNameDraft } : undefined),
    [livePreviewTitle, setNameDraft],
  );
  const state = titleLengthState(shown.length, LISTING_TITLE_MAX);
  // NEO-839: attention reads the STORED title only. When the title shown (the
  // box, or the live set-name preview) is over 80 and the stored one is not, the
  // tile is pink and holds Save & next as one thing to fix; a stored title over
  // 80 is already one attention item, so it adds nothing. The level, the meter
  // and the hold all read `state.over`.
  // A box the operator has emptied (Edit title, then clear it) is held the same way: a card
  // cannot be saved with no title. Judged on the box itself, never the set-name preview.
  const blankBox = editing && oneLine(draft).trim() === "";
  // NEO-839: Save & next writes the title in the box first, so a trimmed edit is not lost
  // when the walk moves on. It writes what the box holds (never the live set-name preview),
  // only when that is a one-line title that fits and differs from the stored one; an empty
  // box writes nothing. A write already in flight (Save title, Enter, Regenerate) is waited
  // for, not repeated. A failed write holds the card, text kept (the tile's own alert, when
  // the server said why, and the walk's "Didn't save, try again").
  const boxTitle = draft === null ? "" : oneLine(draft).trim();
  const boxChanged =
    boxTitle !== "" &&
    !titleLengthState(boxTitle.length, LISTING_TITLE_MAX).over &&
    boxTitle !== oneLine(stored).trim();
  // A STORED title over 80 is one attention item, but while the box holds a title that fits and
  // Save & next writes it first, the title no longer holds the card: the walk does not count that
  // item and the tile takes the level it would otherwise have. Over again, blank, put back or
  // closed (Esc), and the item holds and counts once, as before.
  const discounted = over && boxChanged;
  const heldByBox = (state.over || blankBox) && (!over || discounted);
  useWalkHold(heldByBox);
  useBeforeSave(editing && (busy || boxChanged), async () => {
    const flight = inFlight.current;
    if (flight) return flight;
    if (!boxChanged) return true;
    return saveTitle(boxTitle, false, true);
  });
  useWalkDiscount(discounted);
  const level: TidyTileLevel =
    (over && !discounted) || state.over || blankBox ? "fix" : cut || variationOver ? "check" : "plain";
  // A name still waiting for its answer (a player or team not made yet) is not
  // in the title because it is unanswered, not because it did not fit.
  const waitingNames = useMemo(
    () => [...(row.pendingPlayerNames ?? []), ...(row.pendingTeamNames ?? [])],
    [row.pendingPlayerNames, row.pendingTeamNames],
  );
  // The pills read what the box shows, the live set-name preview included: a
  // put-back acts on `shown`, so a pill read off the stored title could name a
  // piece the preview already has (NEO-712).
  const leftOut = useMemo(
    () => preview.leftOutOf(shown, waitingNames, typedSetName),
    [preview, shown, waitingNames, typedSetName],
  );
  // The shortened-set-name note is a decision: a cut code is quiet, so it does
  // not stop the note (the pills above keep the full list).
  const leftOutWithoutCodes = useMemo(
    () => preview.leftOutOf(text, waitingNames, { codes: false }),
    [preview, text, waitingNames],
  );

  const changeTitle = (next: string) => {
    const wasOver = titleLengthState(shown.length, LISTING_TITLE_MAX).over;
    const nowOver = titleLengthState(next.length, LISTING_TITLE_MAX).over;
    setOverByKeystroke(nowOver && (wasOver ? overByKeystroke : true));
    if (nowOver) setFitsNow(false);
    else if (wasOver) setFitsNow(true);
    setTypedOwn(true);
    setOpenedByOperator(true);
    setDraft(next);
  };
  // NEO-712: a pill puts its piece back into the title being edited, where the
  // generator places it. It opens the editor if it is not open, and the result
  // is a draft like typing (Save title or Enter keeps it). The pill is gone
  // when the title says it, so focus goes to the field.
  const putBack = (item: string) => {
    if (busy) return;
    const next = oneLine(preview.putBack(shown, item, waitingNames, typedSetName));
    // Nothing to put back (the box already says it): leave the title, the
    // editor and focus exactly as they are.
    if (next === shown) return;
    changeTitle(next);
    preview.cancelConfirm();
    requestAnimationFrame(() => {
      const field = titleRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  };
  const titleAlertId = `${uid}-title-limit`;
  const variationAlertId = `${uid}-variation-limit`;
  const setNameAlertId = `${uid}-set-name-limit`;
  const nbNumbers = row.sourceNumbers;
  const mismatched = useMemo(() => {
    if (!nbNumbers) return null;
    const named = SOURCE_KEYS.flatMap((key) => {
      const num = nbNumbers[key];
      return num ? [{ key, num }] : [];
    });
    if (!named.some((n) => n.num !== row.cardNumber)) return null;
    return named
      .map((n) => `${SOURCES_WITH_CHECKLIST.find((s) => s.key === n.key)?.label ?? n.key} ${n.num}`)
      .join(", ");
  }, [nbNumbers, row.cardNumber]);

  return (
    <TidyTile
      heading="Listing title"
      level={level}
      aside={<TitleLengthMeter length={shown.length} />}
    >
      {editing ? (
        <OverflowTextarea
          ref={titleRef}
          rows={2}
          value={shown}
          limit={LISTING_TITLE_MAX}
          onChange={(e) => {
            changeTitle(oneLine(e.target.value));
            preview.cancelConfirm();
          }}
          // Focus the walk places itself is not the operator's (`placeFocus`); a key, a click or a
          // focus they move here is, and each registers the open box.
          onFocus={(e) => {
            setHoldsFocus(true);
            if (!isQuietFocus(e.currentTarget)) setOpenedByOperator(true);
          }}
          onBlur={() => setHoldsFocus(false)}
          onPointerDown={() => setOpenedByOperator(true)}
          // A screen reader or voice click on the box the walk already focused sends a click with
          // no pointer down and no new focus; it is the operator opening the box all the same.
          onClick={() => setOpenedByOperator(true)}
          onKeyDown={(e) => {
            setOpenedByOperator(true);
            if (e.key === "Enter") {
              e.preventDefault();
              void saveTitle(shown);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeEditor();
            }
          }}
          readOnly={busy}
          aria-disabled={busy || undefined}
          aria-label={`Card title for #${row.cardNumber}`}
          aria-invalid={state.over || blankBox || undefined}
          aria-describedby={state.over ? titleAlertId : undefined}
        />
      ) : (
        <p className="text-sm text-ink wrap-anywhere">{shown || "No title yet"}</p>
      )}

      <p
        id={titleAlertId}
        role={state.over && overByKeystroke ? "alert" : "status"}
        aria-atomic="true"
        className={`text-xs empty:hidden ${state.over ? "text-neon-pink-text" : "text-neon-green-text"}`}
      >
        {state.over ? OVER_TEXT : fitsNow && !blankBox ? FITS_NOW : ""}
      </p>
      {/* Mounted for the life of the tile, so the sentence is a change to a live
          region that is already in the page. */}
      <p role="status" aria-atomic="true" className="text-xs text-neon-blue-text empty:hidden">
        {preview.confirming && editing && text !== stored ? "Regenerate again to replace the title you have typed." : ""}
      </p>

      {/* The stored title is the generated one and fits only because the set name
          was shortened, with nothing else out: a purple note, never a stop. */}
      {!editing &&
        livePreviewTitle === null &&
        !state.over &&
        !cut &&
        leftOutWithoutCodes.length === 0 &&
        previewData !== undefined &&
        stored !== "" &&
        stored === previewData.title &&
        titleFitsOnShortName(previewData) && <TidyNote>{SET_NAME_SHORTENED_TEXT}</TidyNote>}
      {/* One form, cut or not: a purple pill for each thing left out. */}
      {/* Over the cap too: the pills are how a piece comes back (NEO-712). */}
      <LeftOutPills items={leftOut} onRestore={putBack} />
      <DropToggles
        row={row}
        leafId={leafId}
        titleDrops={titleDrops}
        setError={setError}
        setSaved={setSetNameSaved}
      />
      {mismatched && <TidyNote>Numbers didn't match: {mismatched}</TidyNote>}

      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <NeonButton
            variant="primary"
            size="1"
            type="button"
            aria-disabled={busy || state.over || !shown.trim() || undefined}
            onClick={() => void saveTitle(shown)}
          >
            {busy ? "Saving…" : "Save title"}
          </NeonButton>
        ) : (
          <NeonButton
            ref={editButtonRef}
            variant="secondary"
            outline
            size="1"
            type="button"
            onClick={() => {
              setDraft(stored);
              setOpenedByOperator(true);
              requestAnimationFrame(() => titleRef.current?.focus());
            }}
          >
            Edit title
          </NeonButton>
        )}
        <NeonButton
          variant="secondary"
          outline
          size="1"
          type="button"
          aria-label={preview.loading ? "Regenerate card title, rebuilding" : "Regenerate card title"}
          aria-disabled={preview.loading || busy || undefined}
          onClick={() => preview.request(editing && text !== stored)}
        >
          Regenerate
        </NeonButton>
        <NeonButton
          ref={shortenButtonRef}
          variant="secondary"
          outline
          size="1"
          type="button"
          className={WRAP_LABEL_CLASS}
          aria-expanded={shortening}
          aria-controls={shortening ? `${uid}-set-name` : undefined}
          onClick={() => {
            if (shortening) {
              closeSetName();
              return;
            }
            // What the titles open with now: the set's stored short name, else
            // the builder's own description ("1996 Score Dugout Collection …"),
            // never the set row's bare name, which no title says on its own.
            // The whole description, never cut: past the cap the tail is pink
            // and the operator trims it (NEO-839).
            const inputs = previewData?.inputs;
            // NEO-1099: with the plain year, not "2026-27". A saved name is
            // used as typed, so its "-27" could never be cut.
            const current = inputs
              ? inputs.setShortName?.trim() ||
                titleDescription({
                  ...inputs,
                  setShortName: undefined,
                  splitSeason: undefined,
                }).trim()
              : "";
            // Committed now so the field exists to focus in this same click: a
            // caret placed on a later frame would land on top of anything typed
            // or selected in between (select-all + type appended to the name).
            flushSync(() => {
              setSetNameDraft(current || setName);
              setSetNameSaved(null);
              setShortening(true);
            });
            // The caret goes to the end of the name, as a field the operator
            // would keep typing in (an input did this; a textarea starts at 0).
            const field = setNameRef.current;
            if (field) {
              field.focus();
              field.setSelectionRange(field.value.length, field.value.length);
            }
          }}
        >
          Shorten the set name for every card
        </NeonButton>
      </div>
      <p role="alert" className="text-xs text-neon-pink-text empty:hidden">
        {error?.text}
      </p>
      <p role="status" className="text-xs text-neon-green-text empty:hidden">
        {setNameSaved}
      </p>

      {shortening && (
        <div
          ref={setNamePanelRef}
          id={`${uid}-set-name`}
          className="grid gap-2 rounded-lg border border-rule-strong bg-raised-deep p-2.5"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <p className="font-medium text-ink">Set name in titles</p>
            <TitleLengthMeter length={setNameLength} max={MAX_LISTING_SHORT_NAME_LENGTH} />
          </div>
          <OverflowTextarea
            ref={setNameRef}
            rows={2}
            value={setNameDraft}
            limit={MAX_LISTING_SHORT_NAME_LENGTH}
            onChange={(e) => setSetNameDraft(oneLine(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                // Over the cap the server would refuse it: hold, and the alert
                // below says why.
                if (setNameOver) return;
                // The panel (field, Save and apply, Cancel) is gone with the save,
                // so the walk moves focus on. The button path does the same
                // through ApplyToAllButton.
                applySetName().then(
                  () => answered(),
                  (err: unknown) => setSetNameError(userFacingMessage(err, "Didn't save, try again.")),
                );
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeSetName();
              }
            }}
            readOnly={setNameBusy}
            aria-disabled={setNameBusy || undefined}
            aria-label="Set name in titles"
            aria-invalid={setNameOver || undefined}
            aria-describedby={setNameOver ? setNameAlertId : undefined}
            placeholder="A shorter name for the set"
          />
          <TitleLengthAlert
            id={setNameAlertId}
            length={setNameLength}
            max={MAX_LISTING_SHORT_NAME_LENGTH}
            what="Set name"
          />
          <p className="text-xs text-ink-3 wrap-anywhere">{`Was “${setName}”`}</p>
          <p className="text-xs text-ink-2">
            The title above shows this card with the new set name as you type.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ApplyToAllButton
              count={setNameDraft.trim() ? leafCards.length : 0}
              cardIds={leafCards.map((c) => c._id)}
              label={`Save and apply to all ${plural(leafCards.length, "card", "cards")}`}
              onApply={applySetName}
              held={setNameOver}
              describedBy={setNameOver ? setNameAlertId : undefined}
            />
            <NeonButton
              variant="negative"
              outline
              size="1"
              type="button"
              aria-label="Cancel set name change"
              onClick={closeSetName}
            >
              Cancel
            </NeonButton>
          </div>
          <p role="alert" className="text-xs text-neon-pink-text empty:hidden">
            {setNameError}
          </p>
        </div>
      )}

      {showVariation && (
        <div className="grid gap-1.5 border-t border-rule pt-2">
          <div className="flex items-center justify-between gap-2 text-xs text-ink-2">
            <span>Variation</span>
            <TitleLengthMeter length={variationDraft.length} max={ASPECT_VALUE_MAX} />
          </div>
          <Input
            bare
            type="text"
            value={variationDraft}
            onChange={(e) => setVariationDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void saveVariation();
              }
            }}
            readOnly={variationBusy}
            aria-label="Trim the variation"
            className={`w-full p-1.5 text-sm ${OVER_FIELD_CLASS}`}
            {...overFieldProps(variationDraft.length > ASPECT_VALUE_MAX)}
            aria-describedby={variationDraft.length > ASPECT_VALUE_MAX ? variationAlertId : undefined}
          />
          <TitleLengthAlert
            id={variationAlertId}
            length={variationDraft.length}
            max={ASPECT_VALUE_MAX}
            what="Variation"
            blocking={false}
          />
          <div className="flex flex-wrap items-center gap-2">
            <NeonButton
              variant="primary"
              size="1"
              type="button"
              aria-disabled={variationBusy || undefined}
              onClick={() => void saveVariation()}
            >
              {variationBusy ? "Saving…" : "Save variation"}
            </NeonButton>
            {variationSaved !== null && (
              <ApplyToAllButton
                count={sameVariation.length}
                cardIds={sameVariation.map((c) => c._id)}
                label={`Apply to the ${plural(sameVariation.length, "card", "cards")} with the same variation`}
                onApply={() =>
                  applyVariation({
                    cardIds: sameVariation.map((c) => c._id),
                    from: variationFrom,
                    to: variationSaved,
                  })
                }
              />
            )}
          </div>
          <p role="alert" className="text-xs text-neon-pink-text empty:hidden">
            {variationError}
          </p>
          <p role="status" className="text-xs text-neon-green-text empty:hidden">
            {variationNote}
          </p>
        </div>
      )}
    </TidyTile>
  );
}

/**
 * NEO-711: the checklist's two settings, in one wrapping row. A chip shows when
 * this card's current title left that part out, whether the setting is on or
 * off; pressed is the stored setting. A guest card (from another checklist) and
 * a tile rendered alone (no settings handed in) show neither. A saved write
 * says so on the tile's status line ("Saved Drop Team when necessary", the
 * Attributes panel's toast); a failed one on its alert line. A press clears
 * only what a Drop toggle put there, and a repeat failure empties the alert
 * for a frame first, so it is announced again.
 */
function DropToggles({
  row,
  leafId,
  titleDrops,
  setError,
  setSaved,
}: {
  row: TidyTileProps["row"];
  leafId: TidyTileProps["leafId"];
  titleDrops: TitleDrops | undefined;
  setError: Dispatch<SetStateAction<TileError | null>>;
  setSaved: Dispatch<SetStateAction<string | null>>;
}) {
  const setTitleDrop = useMutation(api.titleDrops.setTitleDrop);
  const [saving, setSaving] = useState<TitleDropWhich | null>(null);
  if (!titleDrops || row.selectorOptionId !== leafId) return null;
  const cut = titleCutReasonOf(row)?.cut;
  if (!cut) return null;
  const shown = (["team", "number"] as const).filter((which) => cut[which]);
  if (shown.length === 0) return null;
  const toggle = async (which: TitleDropWhich) => {
    const on = !titleDrops[which];
    const clearOwnError = (current: TileError | null) => (current?.from === "drop" ? null : current);
    setSaving(which);
    setError(clearOwnError);
    setSaved((current) => (current !== null && DROP_SAVED_LINES.has(current) ? null : current));
    try {
      await setTitleDrop({ id: leafId, which, on });
      setSaved(dropSavedText(which, on));
    } catch (e) {
      // The line may already hold these very words (a title save's, or this
      // toggle's from a moment ago): commit it empty, then fill it a frame
      // later, so it changes and is announced again.
      const text = userFacingMessage(e, "Didn't save, try again.");
      flushSync(() => setError(null));
      requestAnimationFrame(() => setError({ text, from: "drop" }));
    } finally {
      setSaving(null);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {shown.map((which) => (
        <ChoiceChip
          key={which}
          pressed={titleDrops[which]}
          disabled={saving !== null}
          onClick={() => void toggle(which)}
        >
          {TITLE_DROP_TEXT[which]}
        </ChoiceChip>
      ))}
    </div>
  );
}
