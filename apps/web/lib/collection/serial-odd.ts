/**
 * NEO-939 — a serial number that looks wrong. It still saves; Add Cards only
 * says so. Fine: blank, or "number/number" (spaces around either number or the
 * slash, and leading zeros, are fine; so is 1/1) with neither number zero and
 * the first no higher than the second.
 */
export function serialWarning(value: string): string | null {
  const text = value.trim();
  if (text === "") return null;
  const parts = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
  const copy = Number(parts?.[1]);
  const run = Number(parts?.[2]);
  if (!parts || copy === 0 || run === 0) return "That doesn't look like a serial number. Check the card.";
  return copy > run ? `${text} is higher than its print run. Check the card.` : null;
}
