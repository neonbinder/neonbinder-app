/**
 * NEO-827 — the name the nightly gives a player npb.jp has no English roster
 * page for. Pure.
 *
 * A player on a roster page has an English name already (the page's own
 * `Family, Given`, which the parser turns into NB's `Given Family`). A player
 * whose English player page does not exist is named from his Japanese page:
 * a foreign player's page prints his Latin name (`romajiName`, upper case),
 * which is title-cased; any other player's kana is romanized by
 * `romanizeKanaName`, whose other spellings come back as aliases. Kanji is
 * never stored. A page that gives neither returns null: the night does not
 * create a player it cannot name.
 */
import { romanizeKanaName } from "../../../lib/names/kana-romaji";
import type { NpbJaPlayer } from "../../../lib/npb/parse";

const MAX_NAME_CHARS = 80;
/** Letters, spaces and the marks a Latin name carries. */
const LATIN_NAME = /^[A-Za-z][A-Za-z .'’-]*$/;

/** "QUILL FERRENT" -> "Quill Ferrent". Null when the text is not a plain Latin name. */
export function titleCaseRomaji(text: string): string | null {
  const t = text.replace(/\s+/g, " ").trim();
  if (t === "" || t.length > MAX_NAME_CHARS || !LATIN_NAME.test(t)) return null;
  return t
    .toLowerCase()
    .split(/([ .'’-])/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export type NpbNamed = { name: string; aliases: string[] };

/** The name for a player known only from his Japanese page, or null. */
export function nameFromJaPage(page: Pick<NpbJaPlayer, "romajiName" | "kana" | "registeredKana">): NpbNamed | null {
  if (page.romajiName !== null) {
    const name = titleCaseRomaji(page.romajiName);
    return name === null ? null : { name, aliases: [] };
  }
  if (page.kana !== null) {
    const romanized = romanizeKanaName(page.kana);
    if (romanized === null) return null;
    const aliases = [...romanized.aliases];
    // A reading like `registered（real name）` also carries the name the player is registered under.
    const registered = page.registeredKana === null ? null : romanizeKanaName(page.registeredKana);
    if (registered !== null) {
      const known = new Set([romanized.name, ...aliases].map((n) => n.toLowerCase()));
      for (const candidate of [registered.name, ...registered.aliases]) {
        if (known.has(candidate.toLowerCase())) continue;
        known.add(candidate.toLowerCase());
        aliases.push(candidate);
      }
    }
    return { name: romanized.name, aliases };
  }
  return null;
}
