import { BanknotesIcon } from "@heroicons/react/20/solid";
import type { PayMethod } from "@/lib/sale/payment-links";

/**
 * A small mark beside each way to pay, drawn here: the page no longer asks a
 * third-party favicon service for them (NEO-831), so a buyer's phone tells
 * nobody which apps the seller takes. Decorative; the button's own words name
 * the method.
 */
const MARK: Record<Exclude<PayMethod, "cash">, string> = {
  paypal_ff: "P",
  paypal_gs: "P",
  venmo: "V",
  cashapp: "$",
};

export default function PaymentIcon({ method }: { method: PayMethod }) {
  if (method === "cash") return <BanknotesIcon aria-hidden="true" className="size-5 shrink-0" />;
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-full border-2 border-current text-xs font-extrabold leading-none"
    >
      {MARK[method]}
    </span>
  );
}
