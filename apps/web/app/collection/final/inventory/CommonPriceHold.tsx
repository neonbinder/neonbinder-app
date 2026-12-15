import { useId, type RefObject } from "react";
import CommonPrice from "./CommonPrice";
import { ListingGateNote } from "./listing/ListingGate";

/**
 * NEO-844 — the common price choices by an action a missing common price holds
 * (adding to a box, raising a box count, Move or Sell into a box). The same
 * `CommonPrice` line as the checklist's, in the listing note; the action waits
 * on the price and nothing typed beside it resets.
 */
export default function CommonPriceHold({
  variantId,
  title,
  holdRef,
  noteId,
  className = "mt-4",
}: {
  variantId: string;
  title: string;
  holdRef: RefObject<HTMLDivElement | null>;
  noteId?: string;
  className?: string;
}) {
  const own = useId();
  return (
    <div ref={holdRef} className={className}>
      <ListingGateNote id={noteId ?? own} line={`Price tag first! ${title} has no common price yet. Set one to put it in a box.`}>
        <CommonPrice variantId={variantId} title={title} />
      </ListingGateNote>
    </div>
  );
}
