import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/primitives/Input";
import { captionLevel, normalizeStickerCaption, STICKER_CAPTION_FIT, STICKER_CAPTION_MAX } from "@/convex/lib/stickerCaption";
import { QUIET_BUTTON } from "../../prototypes/p3/classes";
import { useListing, useStickerCaption } from "../data/store";
import type { CardId, StickerCaptionView } from "../data/types";

/** What the blue note says: the caption fits, but it prints smaller. */
export const CAPTION_BLUE_NOTE = "Over 15 characters, so it prints smaller.";
/** A caption of 15 or fewer that is the number and name, or "Dual AU", because the rest didn't fit (the Tidy Up caption tile's words). */
export const CAPTION_FALLBACK_NOTE = "The full caption didn't fit, so this is the short one.";
/** What the pink note says: a card's own caption is too long to print until it is shortened here. */
export const CAPTION_PINK_NOTE = "Over 20 characters, so it can't print.";
/** What shows while the caption is edited and not yet saved. */
export const CAPTION_EDIT_HINT = "Enter saves. Escape puts it back.";
export const CAPTION_SAVED = "Sticker caption saved";
export const CAPTION_CLEARED = "Using the card's caption";
export const CAPTION_TOO_LONG_NOT_SAVED = `Not saved. A caption holds ${STICKER_CAPTION_MAX} characters at most.`;
export const CAPTION_NOT_SAVED = "Couldn't save the caption. Try again.";

/** What the field holds while the caption loads: empty and clean, so it takes the loaded field's room and nothing under it moves. */
const LOADING_VIEW: StickerCaptionView = { caption: "", override: false, level: "clean" };

/** The draft as a save would keep it, for grading it while it is typed. */
const squashed = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * NEO-831 — "Sticker caption": the line a dealer's price stickers print under
 * the QR code for this card. It shows the caption the sticker will print (the
 * dealer's own, else the card's), and the dealer can type their own. Enter
 * saves, Escape puts the saved one back (a clean field lets Escape through, so
 * the panel still closes), and a caption over 20 characters is refused. Saving
 * a blank, or "Use the card's caption", goes back to the card's own.
 *
 * Left out where the store lists nowhere (the public demo) or has no sticker
 * captions. The caller shows it only for a card the dealer holds a box copy of.
 * While the caption loads the field is there already, empty and disabled, so the
 * form under it does not jump when the caption arrives.
 */
export default function StickerCaptionField({ cardId }: { cardId: CardId }) {
  const listing = useListing();
  // A store with no way to read a caption never answers, so it must not look like one still loading.
  const save = listing?.useStickerCaption ? listing.setStickerCaption : undefined;
  const stored = useStickerCaption(save ? cardId : null);
  // `null`: nothing typed, the field follows what is saved.
  const [draft, setDraft] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const savingNow = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const noteId = useId();

  if (!save || stored === null) return null;
  const loading = stored === undefined;
  const view = stored ?? LOADING_VIEW;

  const shown = draft ?? view.caption;
  const dirty = draft !== null && squashed(draft) !== view.caption;
  const checked = draft === null ? null : normalizeStickerCaption(draft);
  // A blank draft is "go back to the card's caption", which is a save, not a refusal.
  const blank = draft !== null && squashed(draft) === "";
  const refusal = checked && !checked.ok && !blank ? checked.reason : null;
  const level = draft === null ? view.level : blank ? "clean" : captionLevel(squashed(draft));

  // What the caption is graded as, then what a draft still needs done with it.
  // Blue is either over 15 characters or, at 15 or fewer, a short fallback: the number and name or "Dual AU" (`stickerCaptions.forCard`).
  const blueNote = shown.length > STICKER_CAPTION_FIT ? CAPTION_BLUE_NOTE : CAPTION_FALLBACK_NOTE;
  const grade = level === "fix" ? CAPTION_PINK_NOTE : level === "check" ? blueNote : "";
  const text = refusal ?? [grade, dirty || blank ? CAPTION_EDIT_HINT : ""].filter(Boolean).join(" ");
  const note = text ? { text, bad: refusal !== null || level === "fix" } : null;

  const run = async (caption: string, done: string) => {
    if (savingNow.current) return;
    savingNow.current = true;
    setSaving(true);
    setSaid(null);
    try {
      await save(cardId, caption);
      setDraft(null);
      setSaid({ text: done, bad: false });
    } catch (error) {
      setSaid({ text: error instanceof Error && error.message ? error.message : CAPTION_NOT_SAVED, bad: true });
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (draft === null || (!dirty && !blank)) return;
      if (refusal) {
        setSaid({ text: refusal.startsWith("Caption is ") ? CAPTION_TOO_LONG_NOT_SAVED : `Not saved. ${refusal}`, bad: true });
        return;
      }
      // A blank draft over a card's own caption has nothing to clear.
      if (blank && !view.override) {
        setDraft(null);
        return;
      }
      void run(blank ? "" : (checked && checked.ok ? checked.caption : ""), blank ? CAPTION_CLEARED : CAPTION_SAVED);
      return;
    }
    if (event.key === "Escape" && draft !== null) {
      // Escape puts the saved caption back and stops there: the panel behind stays open.
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
      setSaid(null);
    }
  };

  const goBackToCards = () => {
    void run("", CAPTION_CLEARED).then(() => fieldRef.current?.focus());
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <Input
            ref={fieldRef}
            surface="panel"
            inputSize="small"
            label="Sticker caption"
            autoComplete="off"
            spellCheck={false}
            className="aria-invalid:border-neon-pink-text"
            value={shown}
            readOnly={saving}
            disabled={loading}
            aria-describedby={note ? noteId : undefined}
            aria-invalid={refusal || level === "fix" ? true : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setSaid(null);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        {view.override && draft === null && (
          <button
            type="button"
            className={QUIET_BUTTON}
            aria-disabled={saving || undefined}
            onClick={() => {
              if (!saving) goBackToCards();
            }}
          >
            Use the card&apos;s caption
          </button>
        )}
      </div>
      <p id={noteId} className={`text-sm ${note?.bad ? "text-notice-danger-ink" : level === "check" ? "text-neon-blue-text" : "text-ink-3"}`} hidden={!note}>
        {note?.text}
      </p>
      {/* Said when the draft crosses the 20 limit: the note above is not live, this one is, and says it once. */}
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {level === "fix" ? CAPTION_PINK_NOTE : ""}
      </p>
      <p role="status" className="text-sm text-ink-2 empty:hidden">
        {said && !said.bad ? said.text : ""}
      </p>
      {/* A refused Enter or save: an alert, so it is said at once. */}
      <p role="alert" className="text-sm text-notice-danger-ink empty:hidden">
        {said?.bad ? said.text : ""}
      </p>
    </div>
  );
}
