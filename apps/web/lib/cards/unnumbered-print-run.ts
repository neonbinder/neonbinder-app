/**
 * NEO-714 - a print run that is known but not serial numbered.
 *
 * Some sources write the run on the end of a card or player name ("Shohei
 * Ohtani PR25812", "Shohei Ohtani PR: 25,812"). NB takes it off the name and
 * keeps the number as the card's `unnumberedPrintRun`. It is never read as a
 * serial "/N" anywhere.
 *
 * Jason, 2026-12-01: "yes PR### and "PR: ####" should be parsed for every set,
 * we should not be doing anything special for topps now", and, asked about
 * variants, "Yes, strip variants". So "PR25812", "PR: 25812", "PR:25812",
 * "PR 25812", "PR: 25,812" and any letter case all parse, on any source, when
 * they are the LAST token of the name.
 *
 * Pure and browser-safe: imported by the Convex adapters and by the published
 * checklist parser. Call it right after `cleanseExternalName` on a card or
 * player name; never inside `cleanseExternalName` itself, which also cleans
 * team, set and brand names.
 */
import { MAX_BSC_PRINT_RUN } from "../../convex/lib/bscAttributeTokens";

/**
 * "PR" as its own last token, then the number, with or without commas. Linear
 * on a long whitespace run: the leading `\s` is one character (the name's
 * `.trim()` below takes any whitespace before it), and `\s*(?::\s*)?` cannot
 * split the same spaces two ways.
 */
const UNNUMBERED_PRINT_RUN_SUFFIX =
  /\sPR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)$/i;

/** A whole number from 1 to 1,000,000 (the same bound as a serial run). */
export function isUnnumberedPrintRun(n: unknown): n is number {
  return (
    typeof n === "number" &&
    Number.isInteger(n) &&
    n >= 1 &&
    n <= MAX_BSC_PRINT_RUN
  );
}

/**
 * `name` without a trailing "PR<n>" token, and the number. A number outside
 * 1..1,000,000, a "PR" that is not at the end, one that is not its own token
 * ("SPR12") and a name that is only "PR12" are left exactly as they came.
 * `unnumberedPrintRun` is absent (not undefined-valued) when nothing parsed, so
 * an ordinary name compares equal to `{ name }`.
 */
export function splitUnnumberedPrintRun(name: string): {
  name: string;
  unnumberedPrintRun?: number;
} {
  const m = UNNUMBERED_PRINT_RUN_SUFFIX.exec(name);
  if (!m) return { name };
  const run = Number(m[1].replace(/,/g, ""));
  if (!isUnnumberedPrintRun(run)) return { name };
  const rest = name.slice(0, m.index).trim();
  if (!rest) return { name };
  return { name: rest, unnumberedPrintRun: run };
}
