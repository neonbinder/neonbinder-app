/**
 * NEO-831 — the payment links the sale page offers, one per handle the seller
 * has saved. Ported byte for byte from the page's own list (production): the
 * URLs, their order and their labels are unchanged. Jason: payment apps are
 * "still ... done more 'by hand'", so these are plain links the buyer pays
 * through; NB records the sale separately (`inPersonSales.record`).
 *
 * `dollars` is the total as a number, exactly as the page held it before the
 * stack: PayPal writes it with two decimals, Venmo and Cash App as the bare
 * number (8 stays "8", 8.5 stays "8.5").
 */

/** A method that opens a link; "cash" has none. */
export type LinkMethod = "paypal_ff" | "paypal_gs" | "venmo" | "cashapp";
/** Every way a buyer can say they paid (`inPersonSales.record`'s `method`). */
export type PayMethod = LinkMethod | "cash";

export interface PaymentHandles {
  paypalUsername?: string | null;
  paypalEmail?: string | null;
  venmoUsername?: string | null;
  cashAppUsername?: string | null;
}

export interface PaymentLink {
  method: LinkMethod;
  label: string;
  href: string;
}

/** The seller's configured links, in the page's order. Empty when no handle is saved. */
export function paymentLinks(handles: PaymentHandles, dollars: number): PaymentLink[] {
  const all: { method: LinkMethod; label: string; href: string | undefined }[] = [
    {
      method: "paypal_ff",
      href: handles.paypalUsername ? `https://paypal.me/${handles.paypalUsername}/${dollars.toFixed(2)}` : undefined,
      label: "PayPal (F&F)",
    },
    {
      method: "paypal_gs",
      href: handles.paypalEmail
        ? `https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=${encodeURIComponent(handles.paypalEmail)}&amount=${dollars.toFixed(2)}&item_name=Card+Show+Purchase&no_shipping=1`
        : undefined,
      label: "PayPal (G&S)",
    },
    {
      method: "venmo",
      href: handles.venmoUsername
        ? `https://venmo.com/${handles.venmoUsername}?txn=pay&amount=${dollars}&note=Card+purchase`
        : undefined,
      label: "Venmo",
    },
    {
      method: "cashapp",
      href: handles.cashAppUsername ? `https://cash.app/$${handles.cashAppUsername}/${dollars}` : undefined,
      label: "Cash App",
    },
  ];
  return all.filter((l): l is PaymentLink => !!l.href);
}
