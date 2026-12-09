/**
 * NEO-762: the one line of a marketplace's own words that a refused card
 * carries on its sync problem (`detail`, shown after "<Marketplace> turned
 * this one down. Reason:"). Pure; both adapters' drains call it after their
 * own sanitiser (`myslabsErrorDetail`, `ebayRefusalLine`), so the stored text
 * is bounded and printable whichever marketplace it came from.
 *
 * Control characters (`\p{Cc}`, read as a space so words stay apart) and
 * format characters (`\p{Cf}`: zero-width, bidirectional overrides) are
 * dropped, whitespace collapses, the line ends in `.`, `!` or `?`, and a line
 * longer than `max` is cut to `max` characters ending in `…`. Null when
 * nothing is left, so the caller falls back to its step sentence.
 */

/** The cap on a stored refusal line, the sync problem detail's existing limit. */
export const REFUSAL_DETAIL_MAX = 160;

export function refusalDetail(line: string | null | undefined, max: number = REFUSAL_DETAIL_MAX): string | null {
  if (typeof line !== "string") return null;
  const text = line
    .replace(/\p{Cc}/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return null;
  const ended = /[.!?]$/.test(text) ? text : `${text}.`;
  return ended.length > max ? `${ended.slice(0, max - 1).trimEnd()}…` : ended;
}
