/**
 * NEO-535 — a title (or the "Set name in titles" box) is one line. Its field
 * wraps so the whole text stays in view, but a newline (a paste, say) is
 * never part of the value: each run of line breaks reads as one space.
 *
 * NEO-924: moved here from `components/SetSelector/card-titles.ts` (which
 * re-exports it) so the server's title answer reads the same rule.
 */
export function oneLine(raw: string): string {
  return raw.replace(/\s*[\r\n]+\s*/g, " ");
}
