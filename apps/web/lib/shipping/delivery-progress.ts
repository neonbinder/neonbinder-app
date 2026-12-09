/**
 * NEO-764 — the four stops on the buyer's progress rail, worked out from what
 * the buyer's page already has: the status word and how many scans there are.
 *
 * Display only. Nothing stores a stage and no rule reads one: the rail is a
 * picture of the same two facts the status pill and the scan list state in
 * words. The stage is the furthest stop any of those facts reaches, and every
 * stop before it counts as passed, so the rail never skips a stop it has
 * evidence for later on.
 *
 * For a letter `out_for_delivery` is the finish line (see tracking-status.ts):
 * the last stop reads as reached, not as "almost there".
 */

export const DELIVERY_STOPS = ["Label bought", "Postmarked", "Moving through USPS", "Out for delivery"] as const;

/** `current` is the furthest stop reached; `upcoming` has not happened yet. */
export type StopState = "done" | "current" | "upcoming";

export interface DeliveryStop {
  label: (typeof DELIVERY_STOPS)[number];
  state: StopState;
}

/** EasyPost statuses that mean the letter is in USPS's network or past it. */
const MOVING_OR_LATER = new Set(["in_transit", "available_for_pickup", "out_for_delivery", "delivered"]);
/** The statuses that mean the destination post office has it. */
const AT_THE_END = new Set(["out_for_delivery", "delivered"]);

export function deliveryProgress(status: string | undefined, scanCount: number): DeliveryStop[] {
  const word = status?.trim().toLowerCase() ?? "";
  let current = 0; // the label was bought: the page exists because of it
  if (scanCount > 0) current = 1;
  if (MOVING_OR_LATER.has(word) || scanCount >= 2) current = 2;
  if (AT_THE_END.has(word)) current = 3;
  return DELIVERY_STOPS.map((label, index) => ({
    label,
    state: index < current ? "done" : index === current ? "current" : "upcoming",
  }));
}
