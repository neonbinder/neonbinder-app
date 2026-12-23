import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import CommonPrice from "./CommonPrice";
import { ListingGateNote } from "./listing/ListingGate";

/**
 * NEO-844 — the common price choices by an action a missing common price holds
 * (adding to a box, raising a box count, Move or Sell into a box). The same
 * `CommonPrice` line as the checklist's, in the listing note; the action waits
 * on the price and nothing typed beside it resets.
 *
 * The note goes once the price lands, and the focused choice (a quick price,
 * or the typed amount) goes with it. When the keyboard was in the note, it
 * returns to the form's own submit button, the action that was held. Nothing
 * is pressed, and focus the collector has moved elsewhere is never taken.
 */
export default function CommonPriceHold({
  variantId,
  title,
  holdRef,
  noteId,
  className = "mt-4",
  ask = "Set one to put it in a box.",
}: {
  variantId: string;
  title: string;
  holdRef: RefObject<HTMLDivElement | null>;
  noteId?: string;
  className?: string;
  /** What setting the price is for, where the held action isn't putting a card in a box. */
  ask?: string;
}) {
  const own = useId();
  // The keyboard was last in the note. A disabled button (a pick saving) may
  // already have let focus fall to the page by the time the note goes.
  const inNote = useRef(false);
  useLayoutEffect(() => {
    const note = holdRef.current;
    return () => {
      const active = document.activeElement;
      const fell = !active || active === document.body;
      const had = !!note && ((active !== null && note.contains(active)) || (fell && inNote.current));
      // Layout cleanups run before the note leaves the page: read the form now.
      const form = note?.closest("form");
      if (!had || !form) return;
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body) return;
        form.querySelector<HTMLElement>('button[type="submit"]')?.focus();
      });
    };
  }, [holdRef]);
  return (
    <div
      ref={holdRef}
      className={className}
      onFocus={() => {
        inNote.current = true;
      }}
      onBlur={(e) => {
        // Focus handed to something else is the collector's; a blur to nowhere (a disabled pick) is not.
        if (e.relatedTarget) inNote.current = false;
      }}
    >
      <ListingGateNote id={noteId ?? own} line={`Price tag first! ${title} has no common price yet. ${ask}`}>
        <CommonPrice variantId={variantId} title={title} />
      </ListingGateNote>
    </div>
  );
}
