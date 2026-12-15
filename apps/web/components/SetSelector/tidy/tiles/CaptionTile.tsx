import { useCallback, useId, useRef, useState } from "react";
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
 *   back to number + name (Rule 3), which is a note on this field only: it is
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
/** Rule 3: a caption of 15 or fewer that left the insert or parallel out to fit. */
export const CAPTION_FALLBACK_NOTE = "The insert or parallel didn't fit, so this uses the number and name.";
const FITS_NOW = "Fits now. Enter saves it.";

/**
 * One frame after a save closed the part the operator was in: if focus fell to
 * the page (the focused field or button unmounted), the save was an ANSWER and
 * `answered` moves focus on; if it is on a live control, leave it there.
 */
function answeredIfLost(answered: () => void) {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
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
  // What the stored caption is graded at: the server's read (it knows a Rule 3
  // fallback), until it arrives or for a caption it did not grade, its length.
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
  if (seenStored !== stored) {
    setSeenStored(stored);
    if (!typedOwn) {
      const next = over ? stored : null;
      setDraft(next);
      if (next === null) setOpenedByOperator(false);
      setFitsNow(false);
      setOverByKeystroke(false);
    }
  }
  const fieldRef = useRef<HTMLInputElement | null>(null);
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
  useInlinePart(editing && openedByOperator, closeEditor, fieldRef);

  const saveCaption = useCallback(
    async (next: string) => {
      const checked = normalizeStickerCaption(oneLine(next));
      if (!checked.ok) {
        // A blank caption says so (an over-long one already says it, live, beside the field).
        if (!next.trim()) setError(checked.reason);
        return false;
      }
      setBusy(true);
      setError(null);
      try {
        await updateCard({ id: row._id, stickerCaption: checked.caption });
        setDraft(null);
        setOpenedByOperator(false);
        setFitsNow(false);
        setTypedOwn(false);
        // The field and its Save button are gone; the walk moves focus on.
        answeredIfLost(answered);
        return true;
      } catch (e) {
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
    setTypedOwn(true);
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
          ref={fieldRef}
          type="text"
          value={text}
          onChange={(e) => changeCaption(oneLine(e.target.value))}
          onFocus={() => setOpenedByOperator(true)}
          onKeyDown={(e) => {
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
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <NeonButton
            variant="primary"
            size="1"
            type="button"
            aria-disabled={cannotSave || undefined}
            onClick={() => {
              if (!cannotSave) void saveCaption(text);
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
