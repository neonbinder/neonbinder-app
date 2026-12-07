import { foldNameForCompare } from "../entities/normalize-name";

/**
 * NEO-645 (Jason, 2026-11-23: "A name for the card should be required, even if
 * not a player. So it could be Team Card or Checklist or something else but
 * there should always be a name associated with the card.").
 *
 * `cardChecklist.cardName` is a required string, so "no name" is a name NB made
 * up when nothing printed one: `Card #<number>` (a checklist row that names no
 * one, a listing that came with no name). That placeholder is NB's own text,
 * never a marketplace value, and it is the only thing this module reads, so
 * the Tidy Up walk and the checklist reader agree on what "unnamed" means.
 *
 * Pure: strings in, string or boolean out, so the browser and the server both
 * import it.
 */

/** The name NB gives a card that nothing named: "Card #38", "Card #NNO". */
export function placeholderCardName(cardNumber: string): string {
  return `Card #${cardNumber.trim() || "NNO"}`;
}

/** `Card #` and one token, as `placeholderCardName` writes it (and the merges' own fallback). */
const PLACEHOLDER = /^card\s*#\s*\S*$/i;

/**
 * Whether a stored card name says anything: not blank and not the placeholder
 * above. A card whose name fails this and that has no player is unnamed.
 */
export function hasCardName(cardName: string | undefined): boolean {
  const name = (cardName ?? "").trim();
  return name !== "" && !PLACEHOLDER.test(name);
}

/**
 * Words of a name as a comparison reads them: folded (accents, case, dashes),
 * punctuation and the joiners between names ("/", "&", "and") dropped.
 */
function nameWords(text: string): string[] {
  return foldNameForCompare(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "" && w !== "and");
}

/**
 * NEO-742 (the card's name is the title's subject) — the
 * name a title carries for a card, or undefined when the card has none:
 *
 *  - NB's placeholder and a blank are no name (`hasCardName`), so the title
 *    falls back to the card's players, as it always did;
 *  - any other name is the card's name, trimmed, whatever it says. The title
 *    puts it where the player names go and does not name the players again
 *    (`generateListing`).
 *
 * NEO-645 (Jason, 2026-11-23: "Whatever name we put on a card should always
 * show up, whether that is checklist, Team Card, Boston Red Sox or just cool
 * card. If there is a name we include it in title.") gave a name its place in
 * the title; NEO-742 stopped second-guessing it against the players.
 *
 * Pure, and the one place the question is answered: the stored-card reader,
 * the born row and the generator all call it.
 */
export function cardSubjectName(input: { cardName: string | undefined }): string | undefined {
  const name = (input.cardName ?? "").trim();
  return hasCardName(name) ? name : undefined;
}

/**
 * Whether a card name is made only of people: every word of it is a word of
 * one of the players' NB names, the names the card printed for them
 * (`nameOnCard`: "Doc Gooden" on Dwight Gooden) or one of the cameos' (folded, so accents,
 * case, dashes and the joiners between names do not matter). "Pete Rose /
 * Johnny Bench" on a card of those two is people-only; "Mike Trout RC" and
 * "Pete Rose Graded" are not. The generator shows a people-only name as its
 * own parts, each a person the cut steps treat as one (`generateListing`);
 * any other name stands whole and is never cut.
 */
export function isPeopleOnlyCardName(input: {
  cardName: string;
  playerNames?: readonly string[];
  /** The players' names as the card printed them (`playerLinks.nameOnCard`). */
  printedPlayerNames?: readonly string[];
  cameoNames?: readonly string[];
}): boolean {
  const words = nameWords(input.cardName);
  if (words.length === 0) return false;
  const people = new Set(
    [
      ...(input.playerNames ?? []),
      ...(input.printedPlayerNames ?? []),
      ...(input.cameoNames ?? []),
    ].flatMap((n) => nameWords(n.trim())),
  );
  return words.every((w) => people.has(w));
}

function hasRun(words: readonly string[], phrase: readonly string[]): boolean {
  if (phrase.length === 0) return false;
  for (let i = 0; i + phrase.length <= words.length; i += 1) {
    if (phrase.every((w, j) => words[i + j] === w)) return true;
  }
  return false;
}

/**
 * NEO-742 (existing text is never rewritten) — `cardSubjectName` as it was
 * before the card's name became the title's subject, so a title written then
 * still reads as the builder's own (`preNeo742Inputs`). A name that added
 * nothing the players say was left out: one made only of the people's own
 * words (the players', their printed spellings, the cameos'), or one that
 * already contained every player (or every printed name). Used only to
 * recognise old text, never to build a new title.
 */
export function cardSubjectNameBeforeNeo742(input: {
  cardName: string | undefined;
  playerNames?: readonly string[];
  printedPlayerNames?: readonly string[];
  cameoNames?: readonly string[];
}): string | undefined {
  const name = (input.cardName ?? "").trim();
  if (!hasCardName(name)) return undefined;
  const words = nameWords(name);
  if (words.length === 0) return undefined;
  const clean = (list: readonly string[] | undefined) =>
    (list ?? []).map((n) => n.trim()).filter(Boolean);
  const players = clean(input.playerNames);
  const printed = clean(input.printedPlayerNames);
  const cameos = clean(input.cameoNames);
  const people = new Set([...players, ...printed, ...cameos].flatMap(nameWords));
  if (words.every((w) => people.has(w))) return undefined;
  const containsAll = (list: readonly string[]) =>
    list.length > 0 && list.every((n) => hasRun(words, nameWords(n)));
  const record = players.length > 0 ? players : cameos;
  if (containsAll(record) || (players.length > 0 && containsAll(printed))) return undefined;
  return name;
}
