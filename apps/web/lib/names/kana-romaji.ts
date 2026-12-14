/**
 * NEO-827 — hiragana name to NB's English spelling. Pure, no library: the
 * table below is the whole scheme (modified Hepburn, no macrons).
 *
 * Input is npb.jp's kana field, "family・given" (あらかわ・しょうじ). NB names
 * are "Given Family", so the order flips (Shoji Arakawa).
 *
 * Jason, 2026-12-14: long vowels are dropped, as npb.jp's own English does
 * (さとう -> "Sato"), and the longer spellings ("Satou", "Satoh") come back as
 * aliases so a card printed that way still finds the player. The name row
 * never carries them.
 *
 * Refuses rather than guesses: anything that is not plain hiragana (katakana,
 * which npb.jp uses for foreign players, kanji, Latin, small vowel kana) and
 * anything that does not romanize cleanly returns null. Kanji is never stored.
 */

export type KanaRomaji = {
  /** "Given Family", long vowels dropped. */
  name: string;
  /** Other spellings of the same name (long vowels written out); never contains `name`. */
  aliases: string[];
};

/** Longest kana string accepted; a real name is a handful of characters per part. */
const MAX_KANA_LENGTH = 40;
/** Most aliases returned (two parts, three spellings each, minus the name). */
const MAX_ALIASES = 8;

const BASE: Readonly<Record<string, string>> = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", ゐ: "i", ゑ: "e", を: "o",
  ん: "n",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
};

/** The i-column kana that take ゃゅょ, with the romaji stem before the vowel. */
const YOON_STEM: Readonly<Record<string, string>> = {
  き: "ky", し: "sh", ち: "ch", に: "ny", ひ: "hy", み: "my", り: "ry",
  ぎ: "gy", じ: "j", ぢ: "j", び: "by", ぴ: "py",
};
const SMALL_YA: Readonly<Record<string, string>> = { ゃ: "a", ゅ: "u", ょ: "o" };

const VOWEL_KANA = new Set(["あ", "い", "う", "え", "お"]);
/** The kana after which an o-sound's う is kept as its own syllable. */
const O_UU_STAYS_BEFORE = new Set(["あ", "え", "お"]);

type Syllable = {
  /** Romaji as written; "" for a dropped long vowel. */
  rom: string;
  /** The vowel the syllable ends in. */
  vowel: "a" | "i" | "u" | "e" | "o" | null;
  /** A long vowel dropped from the name: the spellings it can be written with. */
  dropped?: { literal: string; h: string };
  /** A sokuon (っ): doubles the next syllable. */
  sokuon?: true;
};

function syllables(kana: string): Syllable[] | null {
  const chars = Array.from(kana);
  const out: Syllable[] = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === "っ") {
      out.push({ rom: "", vowel: null, sokuon: true });
      continue;
    }
    if (c === "ー") {
      // Prolonged-sound mark: dropped, like a long vowel.
      if (out.length === 0) return null;
      out.push({ rom: "", vowel: out[out.length - 1].vowel, dropped: { literal: "", h: "" } });
      continue;
    }
    const next = chars[i + 1];
    if (YOON_STEM[c] !== undefined && next !== undefined && SMALL_YA[next] !== undefined) {
      const v = SMALL_YA[next] as "a" | "u" | "o";
      out.push({ rom: YOON_STEM[c] + v, vowel: v });
      i += 1;
      continue;
    }
    const rom = BASE[c];
    if (rom === undefined) return null;
    const vowel = rom[rom.length - 1] as Syllable["vowel"];
    const prev = out.length > 0 ? out[out.length - 1] : undefined;
    const following = chars[i + 1];
    const beforeVowel = following !== undefined && VOWEL_KANA.has(following);
    // After an o-sound only え, お and あ make the う a syllable of its own
    // (いのうえ -> Inoue); before い it is still a long vowel (こういち -> Koichi).
    const beforeSyllableVowel = following !== undefined && O_UU_STAYS_BEFORE.has(following);
    // おう, おお: a long o. ゆう, くう...: a long u. A う before a vowel kana is a
    // syllable of its own.
    if (prev && !prev.dropped && !prev.sokuon) {
      if (prev.vowel === "o" && c === "お") {
        out.push({ rom: "", vowel: "o", dropped: { literal: "o", h: "h" } });
        continue;
      }
      if (prev.vowel === "o" && c === "う" && !beforeSyllableVowel) {
        out.push({ rom: "", vowel: "o", dropped: { literal: "u", h: "h" } });
        continue;
      }
      if (prev.vowel === "u" && c === "う" && !beforeVowel) {
        out.push({ rom: "", vowel: "u", dropped: { literal: "u", h: "u" } });
        continue;
      }
    }
    out.push({ rom, vowel });
  }
  return out;
}

/** One part (family or given) in each spelling it has: dropped, literal, "h". */
function spellings(kana: string): string[] | null {
  const syl = syllables(kana);
  if (!syl || syl.length === 0) return null;
  const build = (style: "none" | "literal" | "h"): string | null => {
    let out = "";
    let double = false;
    for (const s of syl) {
      if (s.sokuon) {
        if (double) return null;
        double = true;
        continue;
      }
      const piece =
        s.rom + (s.dropped ? (style === "literal" ? s.dropped.literal : style === "h" ? s.dropped.h : "") : "");
      if (double) {
        if (piece === "") return null;
        if (piece.startsWith("ch")) out += "t";
        else if (/^[kstpgzdbjfhr]/.test(piece)) out += piece[0];
        else return null;
        double = false;
      }
      out += piece;
    }
    return double || out === "" ? null : out;
  };
  const dropped = build("none");
  if (dropped === null) return null;
  const all = [dropped];
  for (const style of ["literal", "h"] as const) {
    const spelled = build(style);
    if (spelled === null) return null;
    if (!all.includes(spelled)) all.push(spelled);
  }
  return all;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Hiragana, the prolonged-sound mark, and nothing else. */
const PLAIN_KANA = /^[ぁ-ゖー]+$/;
/** The middle dots npb.jp has used between family and given. */
const SEPARATOR = /[・･]/;

/**
 * "あらかわ・しょうじ" -> { name: "Shoji Arakawa", aliases: ["Shouji Arakawa", ...] }.
 * A name with one part (no dot) romanizes as that one part. Null when any part
 * is not plain hiragana (katakana-only foreign names included), has more than
 * two parts, or does not romanize.
 */
export function romanizeKanaName(kana: string): KanaRomaji | null {
  const trimmed = kana.trim();
  if (trimmed === "" || trimmed.length > MAX_KANA_LENGTH) return null;
  const parts = trimmed.split(SEPARATOR).map((p) => p.trim());
  if (parts.length > 2 || parts.some((p) => !PLAIN_KANA.test(p))) return null;
  const spelled = parts.map(spellings);
  if (spelled.some((s) => s === null)) return null;
  const [family, given] = spelled as string[][];
  const join = (f: string, g: string | undefined): string =>
    g === undefined ? capital(f) : `${capital(g)} ${capital(f)}`;
  const givens: (string | undefined)[] = given ? given : [undefined];
  const name = join(family[0], given ? given[0] : undefined);
  const aliases: string[] = [];
  for (const f of family) {
    for (const g of givens) {
      const candidate = join(f, g);
      if (candidate !== name && !aliases.includes(candidate)) aliases.push(candidate);
    }
  }
  if (aliases.length > MAX_ALIASES) return null;
  return { name, aliases };
}
