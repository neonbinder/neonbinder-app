import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Checkbox } from "@/components/primitives/Checkbox";

/**
 * NEO-800 — pick the orders a label ships. The seller's 50 newest orders, any
 * status, each with a box. An order already on another of the seller's labels
 * is shown as taken and cannot be ticked: the seller takes it off that label
 * first (Label History), nothing moves on its own.
 *
 * Controlled: the caller holds the ticked ids and decides what to do with them
 * (Print Shipping sends them with the purchase; Label History saves them with
 * `setLabelOrders`). `purchaseId` names the label being edited, so its own
 * orders read as ticked-able rather than taken. `pinned` lists orders the label
 * already carries, so one older than the 50 newest still shows (and is never
 * dropped by a save the seller cannot see).
 */

type RecentOrder = FunctionReturnType<typeof api.shipping.recentOrdersForLabels>[number];

export interface PinnedOrder {
  saleId: Id<"marketplaceSales">;
  orderNo: string;
  venue: string;
  orderDate: number;
  itemCount: number;
  /** What `itemCount` counts (`shipping.ts`'s `unitOf`). */
  unit: "card" | "item";
}

export interface OrderPickerProps {
  /** The label being edited; leave out for a label not yet bought. */
  purchaseId?: Id<"labelPurchases">;
  selected: ReadonlyArray<Id<"marketplaceSales">>;
  onChange: (next: Array<Id<"marketplaceSales">>) => void;
  /** Orders the label already carries, shown even when not among the newest. */
  pinned?: ReadonlyArray<PinnedOrder>;
  disabled?: boolean;
  /**
   * The list scrolls inside its own box (the default). Off when the picker sits
   * in a body that scrolls already (the Label History dialog), so there is one
   * scroll, not two.
   */
  scrolls?: boolean;
  /** The group's name, for a screen reader and for the sighted. */
  legend: string;
  className?: string;
}

/** "On Jane's label"; a label with no name on it reads "On another label". */
function takenText(onLabel: { recipient: string }): string {
  const name = onLabel.recipient.trim();
  return name ? `On ${name}’s label` : "On another label";
}

function countText(count: number, unit: "card" | "item"): string {
  return `${count} ${count === 1 ? unit : `${unit}s`}`;
}

export default function OrderPicker({
  purchaseId,
  selected,
  onChange,
  pinned = [],
  disabled = false,
  scrolls = true,
  legend,
  className = "",
}: OrderPickerProps) {
  const recent = useQuery(api.shipping.recentOrdersForLabels, purchaseId ? { purchaseId } : {});

  const rows: RecentOrder[] | undefined = recent
    ? [
        // A pinned order the newest 50 do not reach leads the list, ticked.
        ...pinned
          .filter((p) => !recent.some((r) => r.saleId === p.saleId))
          .map((p): RecentOrder => ({ ...p, onLabel: "this" })),
        ...recent,
      ]
    : undefined;

  const toggle = (saleId: Id<"marketplaceSales">, on: boolean) => {
    onChange(on ? [...selected.filter((id) => id !== saleId), saleId] : selected.filter((id) => id !== saleId));
  };

  const list = rows && rows.length > 0 && (
    <ul className="flex flex-col">
      {rows.map((row) => {
        const taken = row.onLabel !== null && row.onLabel !== "this";
        return (
          <li key={row.saleId} className="border-b border-rule last:border-b-0">
            <Checkbox
              className="px-1 py-0.5"
              checked={!taken && selected.includes(row.saleId)}
              disabled={disabled}
              // A taken row stays reachable by keyboard so its reason is heard
              // ("On Pat's label"); the change is ignored, not blocked.
              aria-disabled={taken || undefined}
              onChange={(e) => {
                if (!taken) toggle(row.saleId, e.target.checked);
              }}
              // Beside the label, not in it: a taken row dims, and the reason must not.
              variant="withText"
              description={row.onLabel !== null && row.onLabel !== "this" ? takenText(row.onLabel) : undefined}
            >
              <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="wrap-anywhere text-sm font-medium text-ink">
                  Order {row.orderNo}
                  <span className="font-normal text-ink-2"> {row.venue}</span>
                </span>
                <span className="text-sm text-ink-3">
                  {new Date(row.orderDate).toLocaleDateString(undefined, { dateStyle: "medium" })}
                  <span aria-hidden="true"> · </span>
                  <span className="sr-only">, </span>
                  {countText(row.itemCount, row.unit)}
                </span>
              </span>
            </Checkbox>
          </li>
        );
      })}
    </ul>
  );

  return (
    <fieldset className={`rounded-lg border border-rule-strong p-3 ${className}`}>
      <legend className="px-1 text-sm font-medium text-ink-2">{legend}</legend>
      {rows === undefined ? (
        <p role="status" className="text-sm text-ink-3">
          Loading your orders…
        </p>
      ) : rows.length === 0 ? (
        <p role="status" className="text-sm text-ink-3">
          No orders yet.
        </p>
      ) : scrolls ? (
        <div
          // A scroller is a tab stop, so the keyboard can pan it (WCAG 2.1.1).
          role="group"
          tabIndex={0}
          aria-label="Your newest orders"
          className="max-h-64 overflow-y-auto rounded-md focus-outline"
        >
          {list}
        </div>
      ) : (
        list
      )}
    </fieldset>
  );
}
