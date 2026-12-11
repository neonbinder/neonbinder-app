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
 * "PR 25812", "PR: 25,812" and any letter case all parse, on any source.
 *
 * NEO-790, Jason: "those attributes should parse from all names, checklists,
 * sportlots, etc could all use them. they are not specific to BSC". The one
 * reader below serves every source, in a name wherever the token stands (not
 * only last) and as a whole attribute / tag token (`unnumberedPrintRunFromToken`).
 *
 * Pure and browser-safe: imported by the Convex adapters and by the published
 * checklist parser. Call it right after `cleanseExternalName` on a card or
 * player name; never inside `cleanseExternalName` itself, which also cleans
 * team, set and brand names.
 */
import { MAX_BSC_PRINT_RUN } from "../../convex/lib/bscAttributeTokens";

/**
 * "PR" as its own token (NEO-790: anywhere in the text, not only last), then
 * the number, with or without commas, then the end of the text or whitespace
 * that does not lead into another digit ("PR 25 812" is no run). Global, so
 * every token is found. Linear on a long whitespace run: the leading `\s` is
 * one character, `\s*(?::\s*)?` cannot split the same spaces two ways, and a
 * failed token costs only the whitespace after it.
 */
const UNNUMBERED_PRINT_RUN_TOKENS =
  /(?:^|\s)PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?=$|\s+$|\s+[^\s\d])/gi;

/**
 * A whole token that is a print run ("PR5493", "PR 5493", "PR: 5,493", any
 * case), for a source that lists attribute tokens apart from the name (BSC's
 * `playerAttribute`). The same marker and number forms as the name suffix
 * above, anchored at both ends. Linear: `\s*(?::\s*)?` cannot split the same
 * spaces two ways.
 */
const UNNUMBERED_PRINT_RUN_TOKEN = /^PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)$/i;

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
 * `name` without its "PR<n>" tokens, and the number. NEO-790: the token is read
 * wherever it stands as its own token ("Darian Mensah PR5493 RC",
 * "Darian Mensah PR: 5,493 - Miami"), not only last. A number outside
 * 1..1,000,000 (that token stays in the name), a token that is not its own
 * ("SPR12") and a name that is only "PR12" are left exactly as they came.
 * Two different numbers in one text are not guessed between: nothing is taken
 * off and no run is returned (`conflict`). The same number twice is one run.
 * `unnumberedPrintRun` is absent (not undefined-valued) when nothing parsed, so
 * an ordinary name compares equal to `{ name }`.
 */
export function readUnnumberedPrintRun(name: string): {
  name: string;
  unnumberedPrintRun?: number;
  conflict?: true;
} {
  const spans: Array<{ from: number; to: number }> = [];
  const runs = new Set<number>();
  for (const m of name.matchAll(UNNUMBERED_PRINT_RUN_TOKENS)) {
    const run = Number(m[1].replace(/,/g, ""));
    if (!isUnnumberedPrintRun(run)) continue;
    runs.add(run);
    const from = m.index ?? 0;
    spans.push({ from, to: from + m[0].length });
  }
  if (runs.size === 0) return { name };
  if (runs.size > 1) return { name, conflict: true };
  let rest = "";
  let at = 0;
  for (const { from, to } of spans) {
    rest += name.slice(at, from);
    at = to;
  }
  rest = (rest + name.slice(at)).trim();
  if (!rest) return { name };
  return { name: rest, unnumberedPrintRun: [...runs][0] };
}

/** `readUnnumberedPrintRun` without the conflict flag: a conflict reads as no run. */
export function splitUnnumberedPrintRun(name: string): {
  name: string;
  unnumberedPrintRun?: number;
} {
  const { name: rest, unnumberedPrintRun } = readUnnumberedPrintRun(name);
  return unnumberedPrintRun === undefined ? { name: rest } : { name: rest, unnumberedPrintRun };
}

/**
 * The run in an attribute token that is itself a print-run marker, else
 * undefined. A bare "PR", a number outside 1..1,000,000 and a token with
 * anything else in it ("SPR12") are not one. Never a serial "/N".
 */
export function unnumberedPrintRunFromToken(token: string): number | undefined {
  const m = UNNUMBERED_PRINT_RUN_TOKEN.exec(token.trim());
  if (!m) return undefined;
  const run = Number(m[1].replace(/,/g, ""));
  return isUnnumberedPrintRun(run) ? run : undefined;
}
