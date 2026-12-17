import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import {
  STICKER_CAPTION_FIT,
  STICKER_CAPTION_MAX,
  captionLevel,
  normalizeStickerCaption,
  type StickerCaptionLevel,
} from "../../../../convex/lib/stickerCaption";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { isQuietFocus } from "../../../primitives/Autocomplete";
import { Input } from "../../../primitives/Input";
import NeonButton from "../../../modules/NeonButton";
import { oneLine } from "../../card-titles";
import { OVER_FIELD_CLASS, TitleLengthMeter, overFieldProps, titleLengthState } from "../../TitleLengthMeter";
import { useAnswered } from "../answered";
import { useInlinePart } from "../inline-stack";
import TidyTile, { type TidyTileLevel } from "../TidyTile";
import type { TidyTileProps } from "../tile-types";

/**
 * NEO-831 — "Caption": the line a price sticker prints under its code, stored
 * on the card like the title (Jason, 2026-12-14: "These will end up in Tidy Up
 * as a new field like Caption").
 *
 * - Pink over 20 characters ("at 20 its pink"), the `captionOverLimit` item,
 *   and then it opens ready to edit. Over 20 it holds like every other pink and
 *   the card is not printed.
 * - Blue from 16 to 20 ("at 15 its blue"), and blue for a caption that fell
 *   back to number + name, which is a note on this field only: it is
 *   not an attention item, so it never adds a card to the walk or its count
 *   (Rulings 2). The level is read live (`cardContext.stickerCaptionLevel`),
 *   never stored; a hand-edited caption is graded by its length.
 * - Enter saves, Escape closes. The box will not save over 20 or blank, and the
 *   server refuses them too ("do not allow any saves over 20").
 *
 * Everything saves as it is answered and opens inline, never in a dialog. This
 * ports `TitleTile`'s edit pattern; no title code path is touched.
 */

/** The card panel's words (`StickerCaptionField`), hand-copied: that module reads the collection store. Keep in step. */
export const CAPTION_BLUE_NOTE = "Over 15 characters, so it prints smaller.";
export const CAPTION_PINK_NOTE = "Over 20 characters, so it can't print.";
/** A caption of 15 or fewer that is the number and name because the rest didn't fit. */
export const CAPTION_FALLBACK_NOTE = "The full caption didn't fit, so this uses the number and name.";
const FITS_NOW = "Fits now. Enter saves it.";

/**
 * One frame after a save closed the part the operator was in: if focus fell to
 * the page (the focused field or button unmounted), the save was an ANSWER and
 * `answered` moves focus on; if it is on a live control, leave it there. The
 * `pressed` Save caption turns into Edit caption with the focus still on it: that
 * focus went with the save too.
 */
function answeredIfLost(answered: () => void, pressed: HTMLElement | null) {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && active !== pressed) return;
    answered();
  });
}

export default function CaptionTile(props: TidyTileProps) {
  // One body per card: a drafted caption or an open field never carries over.
  return <CaptionTileBody key={props.row._id} {...props} />;
}

function CaptionTileBody({ row, attention, context }: TidyTileProps) {
  const updateCard = useMutation(api.selectorOptions.updateCard);
  const uid = useId();
  const answered = useAnswered();

  const stored = row.stickerCaption ?? "";
  const over = attention.items.some((i) => i.kind === "captionOverLimit");
  // What the stored caption is graded at: the server's read (it knows a number and
  // name fallback), until it arrives or for a caption it did not grade, its length.
  const storedLevel: StickerCaptionLevel =
    stored === "" ? "clean" : (context?.stickerCaptionLevel ?? captionLevel(stored));
  const level: TidyTileLevel = over ? "fix" : storedLevel === "check" ? "check" : "plain";

  // `draft` is null while the caption is shown as text; an over-cap caption
  // opens already in edit mode.
  const [draft, setDraft] = useState<string | null>(over ? stored : null);
  const [openedByOperator, setOpenedByOperator] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overByKeystroke, setOverByKeystroke] = useState(false);
  const [fitsNow, setFitsNow] = useState(false);
  // The operator has typed in the box themselves: their words stay (TitleTile's
  // `typedOwn`), whatever else rewrites the stored caption.
  const [typedOwn, setTypedOwn] = useState(false);
  // Another tile's answer (Player, Team) can rewrite the stored caption under an
  // open box. An untouched draft follows it, and the box opens or closes with the
  // new level; a typed one is left alone.
  const [seenStored, setSeenStored] = useState(stored);
  // The caption this operator is saving, set before the save is sent: the query
  // can reflect it before the save's own continuation runs, and it is not a rewrite.
  const [ownSave, setOwnSave] = useState<string | null>(null);
  // Said (visually hidden) in the blue status line when another answer rewrote the
  // caption under an untouched box; cleared by the operator's next move here.
  const [rewriteNote, setRewriteNote] = useState("");
  // Counts closes caused by a rewrite, so an effect can put focus back after one.
  const [rewriteCloses, setRewriteCloses] = useState(0);
  if (seenStored !== stored) {
    setSeenStored(stored);
    if (!typedOwn) {
      const next = over ? stored : null;
      if (stored !== ownSave) setRewriteNote(stored ? `Caption is now "${stored}"` : "Caption is now blank");
      if (draft !== null && next === null) setRewriteCloses((n) => n + 1);
      setDraft(next);
      if (next === null) setOpenedByOperator(false);
      setFitsNow(false);
      setOverByKeystroke(false);
    }
  }
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  // Whether the field held focus as it unmounted. A callback-ref cleanup runs
  // before the node leaves the page, so it still sees focus on it. (The Save
  // button needs none: React reuses its node as "Edit caption", focus and all.)
  const fieldHadFocus = useRef(false);
  const fieldRefCallback = useCallback((node: HTMLInputElement | null) => {
    fieldRef.current = node;
    return () => {
      fieldHadFocus.current = node !== null && node === document.activeElement;
    };
  }, []);
  // A rewrite closed the box. If focus was in the field, it fell to the page: put it on
  // "Edit caption". Focus that went anywhere else is left alone.
  useEffect(() => {
    if (rewriteCloses === 0) return;
    const held = fieldHadFocus.current;
    fieldHadFocus.current = false;
    const active = document.activeElement;
    if (held && (!active || active === document.body || !active.isConnected)) editButtonRef.current?.focus();
  }, [rewriteCloses]);
  const editing = draft !== null;
  const text = draft ?? stored;

  const closeEditor = () => {
    setRewriteNote("");
    setDraft(null);
    setOpenedByOperator(false);
    setFitsNow(false);
    setTypedOwn(false);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  };
  // An editor that opened itself (over the cap) does not own Esc until the
  // operator touches it, so Esc on arrival still means "Save for later".
  useInlinePart(editing && openedByOperator, closeEditor, fieldRef);

  const saveCaption = useCallback(
    async (next: string, pressed: HTMLElement | null = null) => {
      const checked = normalizeStickerCaption(oneLine(next));
      if (!checked.ok) {
        // A blank caption says so (an over-long one already says it, live, beside the field).
        if (!next.trim()) setError(checked.reason);
        return false;
      }
      setBusy(true);
      setError(null);
      setRewriteNote("");
      setOwnSave(checked.caption);
      try {
        await updateCard({ id: row._id, stickerCaption: checked.caption });
        setDraft(null);
        setOpenedByOperator(false);
        setFitsNow(false);
        setTypedOwn(false);
        // The field and its Save button are gone; the walk moves focus on.
        answeredIfLost(answered, pressed);
        return true;
      } catch (e) {
        setOwnSave(null);
        setError(userFacingMessage(e, "Didn't save, try again."));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [row._id, updateCard, answered],
  );

  const changeCaption = (next: string) => {
    const wasOver = titleLengthState(text.length, STICKER_CAPTION_MAX).over;
    const nowOver = titleLengthState(next.length, STICKER_CAPTION_MAX).over;
    setOverByKeystroke(nowOver && (wasOver ? overByKeystroke : true));
    if (nowOver) setFitsNow(false);
    else if (wasOver) setFitsNow(true);
    setError(null);
    setRewriteNote("");
    setTypedOwn(true);
    setOpenedByOperator(true);
    setDraft(next);
  };

  // The note follows what the box shows: a draft is graded by its length, the
  // stored caption by its own level.
  const shownLevel: StickerCaptionLevel = !editing || text === stored ? storedLevel : captionLevel(text.trim());
  const state = titleLengthState(text.length, STICKER_CAPTION_MAX);
  const blueNote =
    shownLevel !== "check" ? "" : text.length > STICKER_CAPTION_FIT ? CAPTION_BLUE_NOTE : CAPTION_FALLBACK_NOTE;
  const alertId = `${uid}-caption-limit`;
  const cannotSave = busy || state.over || !text.trim();

  return (
    <TidyTile
      heading="Caption"
      level={level}
      aside={<TitleLengthMeter length={text.length} max={STICKER_CAPTION_MAX} />}
    >
      {editing ? (
        <Input
          bare
          ref={fieldRefCallback}
          type="text"
          value={text}
          onChange={(e) => changeCaption(oneLine(e.target.value))}
          // Focus the walk places itself is not the operator's (`placeFocus`); a key, a click or a
          // focus they move here is, and each registers the open box.
          onFocus={(e) => {
            if (!isQuietFocus(e.currentTarget)) setOpenedByOperator(true);
          }}
          onPointerDown={() => setOpenedByOperator(true)}
          // A screen reader or voice click on the box the walk already focused sends a click with
          // no pointer down and no new focus; it is the operator opening the box all the same.
          onClick={() => setOpenedByOperator(true)}
          onKeyDown={(e) => {
            setOpenedByOperator(true);
            if (e.key === "Enter") {
              e.preventDefault();
              void saveCaption(text);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeEditor();
            }
          }}
          readOnly={busy}
          aria-disabled={busy || undefined}
          aria-label={`Caption for #${row.cardNumber}`}
          aria-invalid={state.over || undefined}
          aria-describedby={state.over ? alertId : undefined}
          autoComplete="off"
          spellCheck={false}
          className={`w-full p-1.5 text-sm ${OVER_FIELD_CLASS}`}
          {...overFieldProps(state.over)}
        />
      ) : (
        <p className="text-sm text-ink wrap-anywhere">{stored || "No caption yet"}</p>
      )}

      <p
        id={alertId}
        role={state.over && overByKeystroke ? "alert" : "status"}
        aria-atomic="true"
        className={`text-xs empty:hidden ${state.over ? "text-neon-pink-text" : "text-neon-green-text"}`}
      >
        {state.over ? CAPTION_PINK_NOTE : fitsNow ? FITS_NOW : ""}
      </p>
      {/* Mounted for the life of the tile, so the sentence is a change to a live
          region that is already in the page. */}
      <p role="status" aria-atomic="true" className="text-xs text-neon-blue-text empty:hidden">
        {state.over ? "" : blueNote}
        {rewriteNote ? <span className="sr-only"> {rewriteNote}</span> : null}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <NeonButton
            variant="primary"
            size="1"
            type="button"
            aria-disabled={cannotSave || undefined}
            onClick={(e) => {
              if (!cannotSave) void saveCaption(text, e.currentTarget);
            }}
          >
            {busy ? "Saving…" : "Save caption"}
          </NeonButton>
        ) : (
          <NeonButton
            ref={editButtonRef}
            variant="secondary"
            outline
            size="1"
            type="button"
            onClick={() => {
              setRewriteNote("");
              setDraft(stored);
              setOpenedByOperator(true);
              requestAnimationFrame(() => fieldRef.current?.focus());
            }}
          >
            Edit caption
          </NeonButton>
        )}
      </div>
      <p role="alert" className="text-xs text-neon-pink-text empty:hidden">
        {error}
      </p>
    </TidyTile>
  );
}
