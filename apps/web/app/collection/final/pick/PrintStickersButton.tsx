import { useId, useRef, useState } from "react";
import { QrCodeIcon } from "@heroicons/react/20/solid";
import { printOrderStickers, type OrderStickerPage } from "@/lib/print/order-sticker-html";
import { scanPageUrl } from "@/lib/shipping/scan-page-link";
import { QUIET_BUTTON } from "../../prototypes/p3/classes";
import { useListing } from "../data/store";
import type { PickOrder } from "./types";

/** How many orders ask the store for their sticker at once. */
const AT_A_TIME = 4;

export const STICKERS_FAILED = "Couldn't print the QR stickers. Try again.";

/**
 * NEO-810 — "Print QR stickers": one in-envelope sticker for every order on the
 * Pick List, in one print dialog, one 1 inch page each. It asks the store for
 * each order's token (the same call as Sales' "Print QR sticker"), a few at a
 * time, and prints only when every order has one: a run that missed an order
 * would leave an envelope with no sticker and say nothing, so a refusal prints
 * nothing and says so beside the button. Left out where the store can't make a
 * sticker (the public demo). The seller's shop logo comes back with every
 * token; the first one is the run's.
 */
export default function PrintStickersButton({ orders }: { orders: readonly PickOrder[] }) {
  const makeSticker = useListing()?.orderSticker;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const failedId = useId();
  if (!makeSticker || orders.length === 0) return null;

  const print = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const stickers: OrderStickerPage[] = new Array(orders.length);
      let logoUrl: string | undefined;
      let next = 0;
      let broken = false;
      const worker = async () => {
        while (!broken && next < orders.length) {
          const i = next++;
          try {
            const made = await makeSticker(orders[i].id);
            stickers[i] = {
              url: scanPageUrl(window.location.origin, made.token),
              caption: { platform: orders[i].venue, orderNo: orders[i].number },
            };
            if (i === 0) logoUrl = made.logoUrl;
          } catch (error) {
            broken = true;
            throw error;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_A_TIME, orders.length) }, worker));
      await printOrderStickers(stickers, logoUrl);
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void print()}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        aria-describedby={failed ? failedId : undefined}
        className={`${QUIET_BUTTON} aria-disabled:cursor-progress aria-disabled:opacity-70`}
      >
        <QrCodeIcon aria-hidden="true" className="size-4" />
        {busy ? "Preparing stickers…" : "Print QR stickers"}
      </button>
      <span role="status" className="sr-only">
        {busy ? "Preparing stickers…" : ""}
      </span>
      {failed && (
        <p id={failedId} role="alert" className="basis-full text-sm text-notice-danger-ink">
          {STICKERS_FAILED}
        </p>
      )}
    </>
  );
}
