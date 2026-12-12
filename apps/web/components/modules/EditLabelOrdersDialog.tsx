import { useEffect, useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import DialogFrame, { trapTab } from "@/components/modules/DialogFrame";
import NeonButton from "@/components/modules/NeonButton";
import OrderPicker, { type PinnedOrder } from "@/components/modules/OrderPicker";
import { inertBackground } from "@/lib/dom/inert-background";
import { sellerMessage } from "@/lib/shipping/postage-error";

/**
 * NEO-800 — Label History's "Edit orders": the order picker in a dialog, for
 * one bought label. Saving replaces the label's whole set of orders
 * (`shipping.setLabelOrders`), so ticking an order adds it, unticking takes it
 * off, and a refusal (an order already on another label, too many) is shown
 * here in the server's own words.
 *
 * Not part of the URL: editing a label's orders is an in-view tweak, not
 * somewhere the seller went. Keyboard: Escape cancels from anywhere inside,
 * Tab stays inside, and focus goes back to the button that opened it.
 *
 * Leaving with a changed selection (Escape, a click on the scrim or Cancel)
 * asks first, the NEO-220 discard confirm the Set Builder's dialogs use; with
 * nothing changed it closes at once.
 */

/** Copy (NB voice; Jason reviews while testing). */
export const DISCARD_ORDERS_TITLE = "Toss your order changes?";
const DISCARD_ORDERS_DESCRIPTION = "Nothing you changed here gets saved. The label keeps the orders it has now.";
export const DISCARD_ORDERS_CONFIRM = "Toss 'em";
const DISCARD_ORDERS_BUSY = "Tossing…";

export default function EditLabelOrdersDialog({
  purchaseId,
  recipient,
  current,
  onClose,
  onSaved,
}: {
  purchaseId: Id<"labelPurchases">;
  /** The name on the label, or "" when it has none. */
  recipient: string;
  /** The orders the label carries now. */
  current: ReadonlyArray<PinnedOrder>;
  onClose: () => void;
  /** Called after a save lands, before the dialog closes. */
  onSaved: () => void;
}) {
  const setLabelOrders = useMutation(api.shipping.setLabelOrders);
  const [selected, setSelected] = useState<Array<Id<"marketplaceSales">>>(() => current.map((o) => o.saleId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const titleId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Captured first: making the page inert blurs whatever held focus.
    triggerRef.current = document.activeElement as HTMLElement | null;
    const release = dialogRef.current ? inertBackground(dialogRef.current) : () => {};
    dialogRef.current?.focus();
    return () => {
      release();
      const trigger = triggerRef.current;
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  // A disabled control blurs, which would drop focus out of the modal for the round-trip.
  useEffect(() => {
    if (saving) dialogRef.current?.focus();
  }, [saving]);

  /** The selection differs from the saved set (order does not matter). */
  const changed =
    selected.length !== current.length || selected.some((id) => !current.some((o) => o.saleId === id));

  /** Escape, the scrim and Cancel all come through here. */
  const leave = () => {
    if (saving || confirming) return;
    if (changed) setConfirming(true);
    else onClose();
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await setLabelOrders({ purchaseId, saleIds: selected });
      onSaved();
      onClose();
    } catch (err) {
      setError(sellerMessage(err, "Could not save the orders."));
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      leave();
      return;
    }
    trapTab(event, dialogRef.current, {
      isParked: (active) => active === dialogRef.current,
      holdWhenEmpty: true,
    });
  };

  const name = recipient.trim();

  return (
    <DialogFrame
      labelledBy={titleId}
      describedBy={error ? errorId : undefined}
      scrimClassName="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 outline-none"
      panelClassName="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col rounded-lg border border-rule-strong bg-raised-deep shadow-xl shadow-offset"
      scrimRef={dialogRef}
      scrimProps={{
        tabIndex: -1,
        onKeyDown,
        onClick: leave,
        // The discard confirm is a sibling and owns the page while it is up.
        inert: confirming || undefined,
      }}
      panelProps={{ onClick: (event) => event.stopPropagation() }}
      beside={
        confirming && (
          <ConfirmDialog
            title={DISCARD_ORDERS_TITLE}
            description={DISCARD_ORDERS_DESCRIPTION}
            confirmLabel={DISCARD_ORDERS_CONFIRM}
            busyLabel={DISCARD_ORDERS_BUSY}
            busy={false}
            onConfirm={() => onClose()}
            onCancel={() => {
              setConfirming(false);
              // The confirm's own focus restore aimed at a control that was
              // inert; land back on the dialog once it is live again.
              requestAnimationFrame(() => dialogRef.current?.focus());
            }}
          />
        )
      }
    >
      <h2 id={titleId} className="shrink-0 px-5 pt-5 pb-4 text-lg font-semibold text-ink">
        {name ? `Orders for ${name}` : "Orders for this label"}
      </h2>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
        <OrderPicker
          legend="Orders to put on this label"
          purchaseId={purchaseId}
          selected={selected}
          onChange={setSelected}
          pinned={current}
          disabled={saving}
          scrolls={false}
        />
      </div>
      <div className="shrink-0 space-y-4 border-t border-rule px-5 pt-4 pb-5">
        {error && (
          <p id={errorId} role="alert" className="text-sm text-neon-pink-text">
            {error}
          </p>
        )}
        <div className="flex flex-col gap-3 sm:flex-row">
          <NeonButton variant="primary" type="button" onClick={() => void save()} aria-disabled={saving || undefined}>
            {saving ? "Saving…" : "Save orders"}
          </NeonButton>
          <NeonButton variant="negative" type="button" onClick={leave} disabled={saving}>
            Cancel
          </NeonButton>
        </div>
      </div>
    </DialogFrame>
  );
}
