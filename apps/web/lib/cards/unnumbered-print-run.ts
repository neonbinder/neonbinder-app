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
 * the number, with or without commas, then the end of the text, whitespace
 * that does not lead into another digit ("PR 25 812" is no run), or (NEO-1109)
 * a semicolon, a slash, or a comma that is not part of the number ("PR847,
 * ERR", "PR847/ERR"; "PR25,812" stays one number). Global, so every token is
 * found. Linear on a long whitespace run: the leading `\s` is
 * one character, `\s*(?::\s*)?` cannot split the same spaces two ways, and a
 * failed token costs only the whitespace after it.
 */
const UNNUMBERED_PRINT_RUN_TOKENS =
  /(?:^|\s)PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?=$|\s+$|\s+[^\s\d]|[;/]|,(?!\d))/gi;

/**
 * NEO-790: a PR token wrapped in its own brackets ("(PR5493)", "[PR 5493]",
 * "(PR: 5,493)"), the brackets holding the token and nothing else, standing as
 * its own piece (start or whitespace before it; the end, whitespace, ",", ";"
 * or "/" after it). Jason: "Brackets around a lone PR token count; the brackets
 * go with it." "(Gold PR500)" is a note with a word in it and is not this.
 * Round and square only, each closed by its own kind. Linear: `\s*` runs sit
 * between fixed characters, so the same spaces never split two ways.
 */
const BRACKETED_PRINT_RUN_TOKENS =
  /(?:^|\s)(?:\(\s*PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s*\)|\[\s*PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s*\])(?=$|[\s,;/])/gi;

/**
 * A whole token that is a print run ("PR5493", "PR 5493", "PR: 5,493", and
 * the same in its own brackets: "(PR5493)", "[PR 5493]"; any case), for a
 * source that lists attribute tokens apart from the name (BSC's
 * `playerAttribute`). The same marker and number forms as the name suffix
 * above, anchored at both ends. Linear: `\s*(?::\s*)?` cannot split the same
 * spaces two ways.
 */
const UNNUMBERED_PRINT_RUN_TOKEN =
  /^(?:PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)|\(\s*PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s*\)|\[\s*PR\s*(?::\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s*\])$/i;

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
 * `name` without its last "PR<n>" token, and the number. NEO-790: the token is
 * read wherever it stands as its own token ("Darian Mensah PR5493 RC",
 * "Darian Mensah PR: 5,493 - Miami"), not only last. The LAST token found is
 * the run and is the only one taken off; any earlier one stays in the text as
 * it came (the last wins, as main, which read only the trailing token). A number
 * outside 1..1,000,000 (that token stays in the name, and is not "found"), a
 * token that is not its own ("SPR12") and a name that is only "PR12" are left
 * exactly as they came. `unnumberedPrintRun` is absent (not undefined-valued)
 * when nothing parsed, so an ordinary name compares equal to `{ name }`.
 */
export function readUnnumberedPrintRun(name: string): {
  name: string;
  unnumberedPrintRun?: number;
} {
  return readTokens(name, true);
}

/**
 * NEO-790: `readUnnumberedPrintRun` for the bracketed form only ("(PR5493)",
 * "[PR 5493]"). For a source that drops every bracket as a note before it reads
 * a name (the published checklist's cleaners), so a lone PR token in brackets
 * is read off the raw text first and the note-dropping never sees it. A PR
 * outside brackets, or inside a bracket with other words ("(Gold PR500)"), is
 * left exactly as it came.
 */
export function readBracketedUnnumberedPrintRun(text: string): {
  name: string;
  unnumberedPrintRun?: number;
} {
  return readTokens(text, false);
}

/** What may follow a token and belongs to nothing once it is gone (NEO-1109). */
const DANGLING = new Set([",", ";", "/", " ", "\t", "\n"]);

/**
 * `name` without `from`..`to`, trimmed. NEO-1109: a delimiter that only the
 * token stood against goes with it ("Trout PR847;" is "Trout", not "Trout;").
 * Index loops: linear on any run.
 */
function withoutSpan(name: string, from: number, to: number): string {
  const before = name.slice(0, from).trim();
  const after = name.slice(to);
  let start = 0;
  while (start < after.length && DANGLING.has(after[start])) start++;
  const followedByDelimiter = /^\s*[,;/]/.test(after);
  if (!followedByDelimiter) return (name.slice(0, from) + after).trim();
  if (start === after.length) return before;
  if (before === "") return after.slice(start).trim();
  return (name.slice(0, from) + after).trim();
}

function readTokens(
  name: string,
  plain: boolean,
): { name: string; unnumberedPrintRun?: number } {
  const found: Array<{ from: number; to: number; run: number }> = [];
  const bracketSpans: Array<{ from: number; to: number }> = [];
  for (const m of name.matchAll(BRACKETED_PRINT_RUN_TOKENS)) {
    const run = Number((m[1] ?? m[2]).replace(/,/g, ""));
    if (!isUnnumberedPrintRun(run)) continue;
    const from = m.index ?? 0;
    bracketSpans.push({ from, to: from + m[0].length });
    found.push({ from, to: from + m[0].length, run });
  }
  if (plain) {
    for (const m of name.matchAll(UNNUMBERED_PRINT_RUN_TOKENS)) {
      const run = Number(m[1].replace(/,/g, ""));
      if (!isUnnumberedPrintRun(run)) continue;
      const from = m.index ?? 0;
      // "( PR500 )" is one bracketed token already taken above.
      if (bracketSpans.some((s) => from >= s.from && from < s.to)) continue;
      found.push({ from, to: from + m[0].length, run });
    }
  }
  if (found.length === 0) return { name };
  const chosen = found.reduce((a, b) => (b.from > a.from ? b : a));
  const rest = withoutSpan(name, chosen.from, chosen.to);
  if (!rest) return { name };
  return { name: rest, unnumberedPrintRun: chosen.run };
}

/**
 * NEO-790: a text that may be nothing but the token. "PR5493" / "(PR 5493)"
 * alone is the run and leaves NO text (a team cell, a tag cell or a line piece
 * that is only the token must not stay behind as a "team named PR5493"); any
 * other text has its last token read out as `readUnnumberedPrintRun` does.
 */
export function takeUnnumberedPrintRun(text: string): { text: string; run?: number } {
  const whole = unnumberedPrintRunFromToken(text);
  if (whole !== undefined) return { text: "", run: whole };
  const read = readUnnumberedPrintRun(text);
  return read.unnumberedPrintRun === undefined
    ? { text: read.name }
    : { text: read.name, run: read.unnumberedPrintRun };
}

/** `readUnnumberedPrintRun` with `unnumberedPrintRun` left off when nothing parsed. */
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
  const run = Number((m[1] ?? m[2] ?? m[3]).replace(/,/g, ""));
  return isUnnumberedPrintRun(run) ? run : undefined;
}
