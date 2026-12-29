/**
 * NEO-1033 — the name the nightly gives a cfl.ca roster row. Pure.
 *
 * The feed prints many surnames in capitals, which is formatting. A surname is
 * capitals when every word is, apart from a leading `Mc`/`Mac` and a `Jr`/`Sr`
 * suffix: those are title-cased. Any other mixed-case surname stays as printed,
 * and so does the first name.
 *
 * The casing of a capitalised surname is a best reading, not a fact the source
 * states: only `Mc`, `O'`, a `Mac` the feed itself prints as one, hyphens,
 * spaces (and periods, as `npbSync/names.ts` splits them) and the suffixes Jr,
 * Sr, II, III and IV are handled, so `MAC-` or `DE-` comes out with one capital.
 */
import { cleanseExternalName } from "../../../lib/entities/cleanse-name";

const SUFFIXES: ReadonlyMap<string, string> = new Map([
  ["JR", "Jr"],
  ["SR", "Sr"],
  ["II", "II"],
  ["III", "III"],
  ["IV", "IV"],
]);

/** Half of a surrogate pair on its own: with the `u` flag a whole pair is one character and does not match. */
const LONE_SURROGATE = /\p{Cs}/u;

const capitalise = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** Whether one word of a surname is printed in capitals. A suffix is only one when it follows another word. */
function isCapitalWord(word: string, follows: boolean): boolean {
  if (follows && (word === "Jr" || word === "Sr")) return true;
  const rest = /^(?:Mc|Mac)(.+)$/.exec(word)?.[1] ?? word;
  return rest === rest.toUpperCase();
}

/** One word of a capitals surname. */
function titleCaseWord(word: string, follows: boolean): string {
  const suffix = follows ? SUFFIXES.get(word.toUpperCase()) : undefined;
  if (suffix !== undefined) return suffix;
  const prefixed = /^(MC|Mc|Mac|O['’])(.+)$/.exec(word);
  if (prefixed) return capitalise(prefixed[1]) + capitalise(prefixed[2]);
  return capitalise(word);
}

/** "MCQUILL-FERRENT Jr." -> "McQuill-Ferrent Jr.". A mixed-case surname is returned unchanged. */
export function titleCaseSurname(surname: string): string {
  const parts = surname.split(/([ .-])/);
  if (!parts.every((part, i) => isCapitalWord(part, i > 0))) return surname;
  return parts.map((part, i) => titleCaseWord(part, i > 0)).join("");
}

/**
 * `First Last` from the feed's two parts, both cleansed. Null when either part
 * is missing, empty or not well-formed text (a lone surrogate, which Convex
 * would refuse to store). The name's length is not judged here.
 */
export function cflPlayerName(first: unknown, last: unknown): string | null {
  if (typeof first !== "string" || typeof last !== "string") return null;
  if (LONE_SURROGATE.test(first) || LONE_SURROGATE.test(last)) return null;
  const given = cleanseExternalName(first);
  const family = cleanseExternalName(last);
  if (given === "" || family === "") return null;
  return `${given} ${titleCaseSurname(family)}`;
}
