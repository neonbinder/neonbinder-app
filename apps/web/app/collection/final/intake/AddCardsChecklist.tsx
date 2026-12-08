import Checklist from "../Checklist";
import type { RowActions } from "../CardRows";
import { useSide, useVariantCards } from "../data/store";
import { QuickEntryProvider } from "../inventory/QuickEntry";

/**
 * NEO-750 — the checklist of the set picked for this run, under the photo
 * inputs on Add cards: the same component the Checklists tab draws (`../Checklist`,
 * which picks the collection's rows or the inventory's quantity rows by the
 * page's side), so the counts, the rows and the card drawer a row opens are
 * the Checklists tab's own, not a copy. It is there to review the picks and
 * to correct them from the rows, as on that tab.
 *
 * Its heading reads "Checklist, <title>", which names the region, so it is never
 * named like the set's own checklist on the Checklists tab.
 *
 * A long set scrolls inside its own box, so it never buries what is below it;
 * the box's padding leaves room for the sheet's offset shadow and focus ring.
 *
 * The set's id is read off the checklist's cards (the picker holds the variant,
 * not its set); until they load, or if there are none, the id is empty, which
 * the stores skip.
 */
export default function AddCardsChecklist({
  variantId,
  title,
  actions,
  selectedCardId,
}: {
  variantId: string;
  title: string | null;
  actions: RowActions;
  /** The card whose drawer is open (the page's `detail=`), ringed in its row. */
  selectedCardId: string | null;
}) {
  const side = useSide();
  const cards = useVariantCards(variantId);
  const checklist = (
    <div className="-mx-2 max-h-[70vh] overflow-y-auto overscroll-contain p-2">
      <Checklist
        key={variantId}
        setId={cards?.[0]?.set.id ?? ""}
        variantId={variantId}
        title={title ? `Checklist, ${title}` : "Checklist"}
        actions={actions}
        selectedCardId={selectedCardId}
        highlightCardId={null}
      />
    </div>
  );
  // The inventory's quantity rows count a target box (`QuickEntry`); the
  // Checklists tab mounts the provider on that side, and so does this.
  return side === "inventory" ? <QuickEntryProvider>{checklist}</QuickEntryProvider> : checklist;
}
