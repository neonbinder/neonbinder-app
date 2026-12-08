/**
 * NEO-749 — the dollar amounts the MySlabs settings take and say: the minimum
 * price and the one shipping amount. The server keeps whole cents (a safe
 * integer, zero or more); the collector types and reads dollars. The minimum
 * offer is a whole percent of the price, 1 to 100.
 */

/** "10", "$10", "12.5", "12.50", "0.99", ".5" become whole cents; anything else (negative, a letter, three decimals, empty) becomes null. */
export function parseDollars(text: string): number | null {
  const cleaned = text.trim().replace(/^\$/, "").replace(/,/g, "");
  const match = /^(\d*)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match || (match[1] === "" && match[2] === undefined)) return null;
  const cents = Number(match[1] || "0") * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Cents as a field's text: "10" for whole dollars, "12.50" otherwise. */
export function centsToField(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** Cents as a sentence says them: "$10", "$12.50". */
export function dollarsWords(cents: number): string {
  return `$${centsToField(cents)}`;
}

/** "70", "70%" become 70; anything outside a whole number from 1 to 100 (a decimal, zero, 101, a letter, empty) becomes null. */
export function parsePercent(text: string): number | null {
  const match = /^(\d{1,3})$/.exec(text.trim().replace(/%$/, "").trim());
  if (!match) return null;
  const percent = Number(match[1]);
  return percent >= 1 && percent <= 100 ? percent : null;
}
