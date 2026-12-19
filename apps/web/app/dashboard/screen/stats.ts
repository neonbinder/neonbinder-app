import { dollars } from "@/app/collection/final/inventory/listing/copy";
import type { IntakeInProgress, SalesTotals, SoldTotal } from "../fake-data";
import { count } from "./bits";

/**
 * NEO-853, NEO-912 — the dashboard's stat widgets: what sold today and this
 * week, and the runs sorted this week and today. "Nice to see", never an
 * action, so they fill the side column beside whatever leads the top band (Out
 * the Door, the set boards or the all-shipped tile), after the actions, and
 * only the ones that fit there (`statsFit`). With nothing leading, none draw.
 *
 * Jason's order: sales today, sales this week, runs sorted this week, runs
 * sorted today. A widget whose number is zero is not drawn.
 */

export interface StatWidget {
  key: "salesToday" | "salesWeek" | "runsWeek" | "runsToday";
  /** The big number: "$42.50", "6". A floor reads "$42.50+". */
  value: string;
  /** Its words beside it: "3 orders sold today", "runs sorted this week". */
  words: string;
  /** Sales are lit green (Out the Door's), runs blue (the hopper's score). */
  tone: "green" | "blue";
}

/** "run sorted this week", "runs sorted this week": the words beside the week's number. */
export function sortedLabel(sortedThisWeek: number): string {
  return `${sortedThisWeek === 1 ? "run" : "runs"} sorted this week`;
}

/** "run sorted today", "runs sorted today": the words beside today's number (NEO-853). */
export function sortedTodayLabel(sortedToday: number): string {
  return `${sortedToday === 1 ? "run" : "runs"} sorted today`;
}

/** "$42.50" for the Sales tab's own formatter; a floor (the read stopped early) adds a plus. */
function amount(total: SoldTotal): string {
  return `${dollars(total.cents)}${total.more ? "+" : ""}`;
}

/** "3 orders", "1 order", "20+ orders". */
function orders(total: SoldTotal): string {
  return total.more ? `${total.orders}+ orders` : count(total.orders, "order");
}

/**
 * The widgets to offer, in order. `totals` undefined (the sales totals have not
 * answered) offers none, as a group: a late sales widget would otherwise land
 * above the runs ones already drawn. `intake` null (the hopper is still
 * loading) leaves the two runs widgets out; they come last, so they only append.
 */
export function statWidgets(totals: SalesTotals | undefined, intake: IntakeInProgress | null): StatWidget[] {
  if (!totals) return [];
  const out: StatWidget[] = [];
  if (totals.today.cents > 0) {
    out.push({ key: "salesToday", value: amount(totals.today), words: `${orders(totals.today)} sold today`, tone: "green" });
  }
  if (totals.week.cents > 0) {
    out.push({ key: "salesWeek", value: amount(totals.week), words: `${orders(totals.week)} sold this week`, tone: "green" });
  }
  if (intake && intake.sortedThisWeek > 0) {
    out.push({ key: "runsWeek", value: String(intake.sortedThisWeek), words: sortedLabel(intake.sortedThisWeek), tone: "blue" });
  }
  if (intake && intake.sortedToday > 0) {
    out.push({ key: "runsToday", value: String(intake.sortedToday), words: sortedTodayLabel(intake.sortedToday), tone: "blue" });
  }
  return out;
}

/**
 * How many widgets, from the first, fit in `available` px of height. `bottoms`
 * is each widget's bottom edge when all are stacked from the list's top, in
 * order, so gaps are already in it. Whole widgets only, and the longest
 * prefix: one that does not fit takes every later one with it. A whole pixel
 * over is a miss, so a widget never pushes the band taller than Out the Door.
 */
export function statsFit(available: number, bottoms: readonly number[]): number {
  const room = Math.floor(available);
  let n = 0;
  while (n < bottoms.length && Math.ceil(bottoms[n]) <= room) n += 1;
  return n;
}
