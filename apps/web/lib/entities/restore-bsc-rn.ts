/**
 * NEO-867 — put the "rn" back in a BSC variant name.
 *
 * BSC's variant (insert and parallel) names arrive with an interior "rn"
 * replaced by a space: "Chromatic Co erstones Red Refractor",
 * "Prospects Inte ational Refractor", "Faces of the Tou ament". Its slug is
 * broken the same way, and the slug is a key BSC reads back, so only the
 * DISPLAY label is repaired, never the slug (the caller keeps both apart).
 *
 * The rule, agreed with Jason: join two neighbouring pieces with "rn" only
 * when the result is a known word AND at least one piece is not a word by
 * itself. "Co" + "erstones" passes; "Mode" + "Autographs" does not. When it
 * is not certain the name is left exactly as BSC sent it.
 *
 * No dictionary and no dependency. The known words below are a curated list,
 * and because each word is cut at its "rn" ahead of time, "one piece is not a
 * word" is settled when a word is ADDED to the list, not guessed at run time.
 * So a word is left OUT when both its pieces are ordinary words, or could
 * plausibly stand side by side in a card name:
 *
 *   tornado   = to + ado        ("Much To Ado")
 *   arnold    = a + old
 *   cornfield = co + field
 *   cornflake = co + flake
 *   cornwall  = co + wall
 *   modernism = mode + ism
 *   barnyard  = ba + yard       (and every barn- word whose tail is a word
 *                                that can follow "Ba")
 *   mate+al, pate+al, be+al     (maternal, paternal, bernal: "Al" is a name)
 *   tu+bull                     (turnbull: "Tu" is Spanish for "your")
 *
 * Words that START or END in "rn" (modern, northern, born, learn, turn) have
 * nothing on one side of the "rn": out of scope, and not in the list. A word
 * must hold exactly one "rn", so its split is unambiguous (a test pins this).
 *
 * Every other BSC name is untouched, and the helper is idempotent: a repaired
 * name has no pair left to join.
 *
 * Browser-safe on purpose: no env reads, no `_generated` imports.
 */

/**
 * Known words with an interior "rn", lowercase, grouped by stem for the
 * reader. Plurals and inflections are listed one by one: there is no
 * suffix-guessing, because a guess is exactly what this rule refuses to make.
 */
const KNOWN_WORDS: readonly string[] = `
  cornerstone cornerstones corner corners cornered cornering
  cornerback cornerbacks cornerman cornhusker cornhuskers cornucopia
  cornell cornelius cornish
  international internationals internationally internationale
  internacional internazionale
  internal internally internet internship interns
  tournament tournaments tourney tourneys
  eternal eternally eternity eternities
  journey journeys journeyed journeyman journeymen
  journal journals journalist journalists
  modernist modernists modernize modernized modernizer
  morning mornings mourning mourned
  turning turned turner turners turnover turnovers turnaround turnout
  turnstile turnpike turns
  burning burned burner burners burnt burnout burnouts burnside burnished
  burnley burns sunburnt
  learning learned learner learners learns
  earned earning earnings earner earnest earns
  warning warnings warned warner
  yearning discerning concerning returning governing
  returned concerned governed adorned adorning scorned
  hornet hornets hornsby horns thorns longhorns
  lanterns patterns returns westerns easterns caverns taverns cisterns
  concerns unicorns barns
  carnival carnivals carnage carnivore carnivores carnelian
  supernatural supernova supernovas
  inferno infernos infernal
  furnace furnaces furnished
  garnet garnets garner garnered
  ornament ornaments ornamental
  tarnished
  alternate alternates alternating alternative alternatives alternator
  governor governors government governance
  fraternal fraternity paternity maternity
  nocturnal nocturne diurnal
  barnstormer barnstormers barnstorming barnes barney barnum barnacle barnacles
  afternoon afternoons
  california
  hernandez fernandez fernando bernard bernardo bernabeu bernie bernstein
  vernon
  bournemouth
  kernel kernels
`
  .split(/\s+/)
  .filter((word) => word.length > 0);

/** The letters a name's words are made of (marks stay with their letter). */
const LETTER_RUN = /[\p{L}\p{M}]+/gu;

/**
 * "left|right" (both lowercase) for every known word, cut at its interior
 * "rn": cornerstones -> "co|erstones". Derived once at load.
 */
const KNOWN_SPLITS: ReadonlySet<string> = new Set(
  KNOWN_WORDS.flatMap((word) => {
    const splits: string[] = [];
    for (let at = word.indexOf("rn", 1); at !== -1; at = word.indexOf("rn", at + 1)) {
      if (at + 2 < word.length) splits.push(`${word.slice(0, at)}|${word.slice(at + 2)}`);
    }
    return splits;
  }),
);

/** The known words, for the test that breaks each one and restores it. */
export const KNOWN_RN_WORDS: readonly string[] = KNOWN_WORDS;

function isAllCaps(piece: string): boolean {
  return piece === piece.toUpperCase() && piece !== piece.toLowerCase();
}

type Run = { text: string; start: number; end: number };

/**
 * Put back the "rn" BSC dropped from the inside of a word. The two pieces must
 * be whole letter runs separated by exactly one space, and together with "rn"
 * must spell a known word (case-insensitive); the pieces keep their casing, and
 * "RN" is inserted only when both pieces are all caps. Several losses in one
 * name are all repaired. Anything else is returned exactly as given.
 */
export function restoreLostRn(name: string): string {
  const runs: Run[] = [];
  for (const m of name.matchAll(LETTER_RUN)) {
    runs.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  if (runs.length < 2) return name;

  const joinsNext = (i: number): boolean => {
    const left = runs[i];
    const right = runs[i + 1];
    if (!left || !right) return false;
    if (right.start !== left.end + 1 || name[left.end] !== " ") return false;
    return KNOWN_SPLITS.has(`${left.text.toLowerCase()}|${right.text.toLowerCase()}`);
  };

  let out = "";
  let cursor = 0;
  for (let i = 0; i < runs.length; i += 1) {
    // A run that could join the one before it AND the one after it is not a
    // certain reading: leave both pairs as sent.
    if (!joinsNext(i) || (i > 0 && joinsNext(i - 1))) continue;
    if (i + 2 < runs.length && joinsNext(i + 1)) continue;
    const left = runs[i];
    const right = runs[i + 1];
    const rn = isAllCaps(left.text) && isAllCaps(right.text) ? "RN" : "rn";
    out += name.slice(cursor, left.end) + rn;
    cursor = right.start;
    i += 1;
  }
  return out + name.slice(cursor);
}
