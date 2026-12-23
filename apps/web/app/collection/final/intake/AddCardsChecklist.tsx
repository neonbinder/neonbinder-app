import type { ReactNode } from "react";
import type { RowActions } from "../CardRows";
import Checklist from "../Checklist";
import { useContainers, useSide, useVariantCards } from "../data/store";
import type { Side } from "../data/types";
import { QuickEntryProvider } from "../inventory/QuickEntry";
import { ViewScopeProvider } from "../mode";
import { usePageApi } from "../pageApi";
import { ScopedRows } from "../ScopedRows";

/**
 * NEO-750 — the checklist of the set picked for this run, below the lanes on
 * Add cards: the same component the Checklists tab draws (`../Checklist`,
 * which picks the collection's rows or the inventory's quantity rows by the
 * page's side), so the counts, the rows and the card drawer a row opens are
 * the Checklists tab's own, not a copy. It is there to review the picks and
 * to correct them from the rows, as on that tab.
 *
 * It works on the run's home (Jason, 2026-12-07: "The run's box"): the
 * "Put them in this box / binder" pick, following it as it changes. On the
 * inventory that is the quantity fields' box (`QuickEntryProvider`'s
 * `targetBoxId`, which touches neither the kept pick nor `box=`); on the
 * collection it is the page's scope, so Have, Mark a range and Want file into
 * that binder (`ScopedRows` rebuilds the row actions under it) and the Binder
 * picker is left out. `homeId` is null when there is no home of the side's
 * own kind to follow (a run opened from the other side, or no home yet), and
 * the checklist then behaves as the Checklists tab does.
 *
 * Its heading reads "Checklist, <title>", which names the region, so it is never
 * named like the set's own checklist on the Checklists tab.
 *
 * A long set scrolls inside its own box, so it never buries what is above or
 * below it. The box is capped at 70vh but never under 24rem, so at 200-400%
 * zoom or on a short landscape phone it is still a usable window (WCAG
 * 1.4.4/1.4.10), and it does not trap wheel or touch scroll at its edge
 * (no `overscroll-contain`). The box's padding leaves room for the sheet's offset shadow and
 * focus ring.
 *
 * The set's id is read off the checklist's cards (the picker holds the variant,
 * not its set); until they load, or if there are none, the id is empty, which
 * the stores skip.
 */
export default function AddCardsChecklist({
  variantId,
  title,
  homeId,
  selectedCardId,
}: {
  variantId: string;
  title: string | null;
  /** The run's box (inventory) or binder (collection), or null when there is none of the side's own kind. */
  homeId: string | null;
  /** The card whose drawer is open (the page's `detail=`), ringed in its row. */
  selectedCardId: string | null;
}) {
  const side = useSide();
  const cards = useVariantCards(variantId);
  return (
    <RunRows side={side} homeId={homeId}>
      {(actions) => (
        <Checklist
          key={variantId}
          setId={cards?.[0]?.set.id ?? ""}
          variantId={variantId}
          title={title ? `Checklist, ${title}` : "Checklist"}
          priceTitle={title ?? undefined}
          actions={actions}
          selectedCardId={selectedCardId}
          highlightCardId={null}
          binderFixed={side === "collection" && homeId !== null}
          noteInHost={homeId !== null}
        />
      )}
    </RunRows>
  );
}

/**
 * What a list below the lanes needs to work on the run's home, and the box it
 * scrolls in: the quantity fields' box on the inventory, the page's scope on
 * the collection (see above), and the row actions under it. NEO-939: the
 * wide-pick panel (`./WidePickChecklist`) sits in the same one.
 */
export function RunRows({
  side,
  homeId,
  children,
}: {
  side: Side;
  homeId: string | null;
  children: (actions: RowActions) => ReactNode;
}) {
  const containers = useContainers();
  const { openCard, run } = usePageApi();
  const binder = side === "collection" ? homeId : null;
  const rows = (
    <ScopedRows containers={containers} openCard={openCard} run={run}>
      {(actions) => (
        <div data-run-scroll="" className="-mx-2 max-h-[max(24rem,70vh)] overflow-y-auto p-2">
          {children(actions)}
        </div>
      )}
    </ScopedRows>
  );
  // The inventory's quantity rows count a target box (`QuickEntry`): the run's
  // box when there is one, else the Checklists tab's own pick.
  if (side === "inventory") {
    return <QuickEntryProvider targetBoxId={homeId ?? undefined} hinted={false}>{rows}</QuickEntryProvider>;
  }
  return binder ? <ViewScopeProvider value={binder}>{rows}</ViewScopeProvider> : rows;
}
