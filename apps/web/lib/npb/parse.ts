/**
 * NEO-827 — npb.jp page readers. Pure: a page's HTML in, a typed answer out.
 *
 * npb.jp is an INPUT (name, birth date, team-seasons, the player id) and
 * nothing here writes anything. Every reader refuses rather than guesses: a
 * page whose shape is not the one expected, or that is over the size bound,
 * returns null, so a layout change reads as "failed" and never as "empty".
 *
 * The markup these read (structure only, 2026-12):
 *  - all-index:   `<a href="/bis/players/search/yearly/YYYY/NNNNNNN/">label</a>`
 *  - list page:   `<section id="pl_result_list">` of `<a href="/bis/players/<8 digits>.html" class="player_unit_1 ...">`
 *  - JA player:   `<li id="pc_v_name">`, `<li id="pc_v_kana">`, a `生年月日` row, `<tr class="registerStats">` rows of `td.year` + `td.team`
 *  - EN player:   `<li id="pc_v_name">Family, Given</li>`, a `Born` row
 *  - EN roster:   `td.tenametitle > h1` club, `<h2>YYYY Roster</h2>`, `td.rosterRegister` anchors
 */

/** The most characters of HTML any reader accepts (the biggest page, the all-index, is ~0.25 MB). */
export const MAX_HTML_CHARS = 1_500_000;
const MAX_INDEX_ENTRIES = 5_000;
const MAX_LIST_PLAYERS = 2_000;
const MAX_ROSTER_PLAYERS = 500;
const MAX_STINTS = 200;
const MAX_NAME_CHARS = 80;

export const NPB_PLAYER_ID = /^\d{8}$/;
export const NPB_TEAM_CODE = /^\d{7}$/;

// ---------------------------------------------------------------------------
// Types.

export type NpbIndexEntry = { year: number; code: string; label: string };

/** "Family, Given" as npb.jp prints it. `name` is NB's order, "Given Family". */
export type NpbEnglishName = {
  family: string;
  given: string | null;
  name: string;
  /** A generational suffix ("Jr.", "III") when the page prints one: `Family, Suffix, Given`. Already part of `name`. */
  suffix?: string;
};

export type NpbStint = {
  year: number;
  /** The team column as printed (abbreviation, whitespace removed). A cross-check, not a key. */
  team: string;
};

export type NpbJaPlayer = {
  /** The name as printed (kanji or kana). Never stored. */
  kanji: string;
  /** Hiragana "family・given" when the kana field is kana; null for a foreign player. */
  kana: string | null;
  /** The registered (outer) kana of a `registered（real name）` reading, when it is kana; null otherwise. Only set with `kana`. */
  registeredKana: string | null;
  /** The Latin text, as printed (not re-cased), when the kana field holds romaji, as it does for foreign players; null otherwise. */
  romajiName: string | null;
  /** ISO `YYYY-MM-DD`, or null when the cell is blank or not a full date. */
  birthDate: string | null;
  /** The birth cell's text when it was not blank, so a caller can report an unreadable one. */
  birthDateRaw: string;
  /** One row per (year, team), batting and pitching tables merged, in page order. */
  stints: NpbStint[];
};

export type NpbEnPlayer = { name: NpbEnglishName; birthDate: string | null };

export type NpbRosterPlayer = { id: string; name: NpbEnglishName; birthDate: string | null };

export type NpbRoster = {
  season: number;
  /** The English club name printed in the page heading. */
  teamName: string;
  players: NpbRosterPlayer[];
};

// ---------------------------------------------------------------------------
// Text helpers.

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 32 || code > 0x10ffff) return " ";
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** Tags removed, entities decoded, runs of ASCII whitespace collapsed, trimmed. */
function textOf(inner: string): string {
  return decodeEntities(inner.replace(/<[^>]*>/g, " "))
    .replace(/[ \t\r\n\f]+/g, " ")
    .trim();
}

const oversize = (html: string): boolean => typeof html !== "string" || html.length > MAX_HTML_CHARS;

/** The inner HTML of the first `<li id="<id>">`, or null. */
function liById(html: string, id: string): string | null {
  const m = new RegExp(`<li\\s+id="${id}"[^>]*>([\\s\\S]*?)</li>`, "i").exec(html);
  return m ? m[1] : null;
}

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 1800 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day > days) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** `1924年4月15日` (full-width digits tolerated) -> `1924-04-15`. */
export function parseJaDate(text: string): string | null {
  const ascii = text.replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10));
  const m = /^\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*$/.exec(ascii);
  return m ? isoDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** `November 3, 1992` and the roster's `Jul. 2, 1999` -> ISO. */
export function parseEnDate(text: string): string | null {
  const m = /^\s*([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\s*$/.exec(text);
  if (!m) return null;
  const word = m[1].toLowerCase();
  const index = MONTHS.findIndex((full) => full === word || (word.length >= 3 && full.startsWith(word)));
  if (index < 0) return null;
  return isoDate(Number(m[3]), index + 1, Number(m[2]));
}

/** `1979.03.20` (the Japanese roster's form) -> ISO. */
export function parseDottedDate(text: string): string | null {
  const m = /^\s*(\d{4})\.(\d{1,2})\.(\d{1,2})\s*$/.exec(text);
  return m ? isoDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

const GENERATIONAL_SUFFIX = /^(?:jr\.?|sr\.?|ii|iii|iv)$/i;

/**
 * `Abe, Shota` -> { family: "Abe", given: "Shota", name: "Shota Abe" }.
 * `Fixture, Jr., Quill` (Family, generational suffix, Given) -> name "Quill Fixture Jr.".
 */
export function parseEnglishName(text: string): NpbEnglishName | null {
  const t = text.replace(/\s+/g, " ").trim();
  if (t === "" || t.length > MAX_NAME_CHARS) return null;
  const parts = t.split(",").map((p) => p.trim());
  if (parts.length > 3 || parts.some((p) => p === "")) return null;
  if (parts.length === 3 && !GENERATIONAL_SUFFIX.test(parts[1])) return null;
  // Letters in any script, plus the marks a name carries. No digits, no markup.
  if (!parts.every((p) => /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(p))) return null;
  if (parts.length === 3) {
    const [family, suffix, given] = parts;
    return { family, given, name: `${given} ${family} ${suffix}`, suffix };
  }
  const [family, given] = parts;
  return { family, given: given ?? null, name: given ? `${given} ${family}` : family };
}

/** The `<td>` after the `<th>` whose text equals one of `labels`, as text. Null when no such row. */
function bioCell(html: string, labels: readonly string[]): string | null {
  // Every window is bounded, so a page of openers with no closers is linear, not quadratic.
  const re = /<th[^>]{0,500}>([^<]{0,500})<\/th>\s{0,500}<td[^>]{0,500}>([\s\S]{0,2000}?)<\/td>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (labels.includes(textOf(m[1]))) return textOf(m[2]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pages.

/** `/bis/players/all/`: one entry per year x franchise-era page. Null when none is found. */
export function parseAllIndex(html: string): NpbIndexEntry[] | null {
  if (oversize(html) || !html.includes('id="pl_ly_result"')) return null;
  const re = /<a\s+href="\/bis\/players\/search\/yearly\/(\d{4})\/(\d{7})\/"[^>]*>([\s\S]*?)<\/a>/gi;
  const seen = new Set<string>();
  const out: NpbIndexEntry[] = [];
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const year = Number(m[1]);
    if (year < 1900 || year > 2100) return null;
    const key = `${year}/${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ year, code: m[2], label: textOf(m[3]) });
    if (out.length > MAX_INDEX_ENTRIES) return null;
  }
  return out.length > 0 ? out : null;
}

/** A year x franchise list page: the player ids on it, in page order. An empty list is an answer; a page with no list section is not. */
export function parseYearTeamList(html: string): string[] | null {
  if (oversize(html)) return null;
  const start = html.indexOf('id="pl_result_list"');
  if (start < 0) return null;
  // The list is its own section; anything after it (a footer, a menu) is not the list.
  const close = html.indexOf("</section>", start);
  const section = close < 0 ? html.slice(start) : html.slice(start, close);
  const re = /<a\s+href="\/bis\/players\/(\d{8})\.html"\s+class="player_unit_1[^"]*"/gi;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let m = re.exec(section); m; m = re.exec(section)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    ids.push(m[1]);
    if (ids.length > MAX_LIST_PLAYERS) return null;
  }
  return ids;
}

const KANA_FIELD = /^[ぁ-ゖァ-ヺ・ー･　 ]+$/;
const LATIN_FIELD = /^[A-Za-z][A-Za-z .'’,-]*$/;
/** `<outer><spaces>(<inner>)`, brackets full-width or ASCII; every part bounded. */
const BRACKETED_READING = /^([^()（）]{0,80}?)[ 　]{0,10}[（(]([^()（）]{1,80})[)）]$/;

/** A Japanese player page. Null when the name or the kana/romaji field is missing or is neither. */
export function parsePlayerJa(html: string): NpbJaPlayer | null {
  if (oversize(html)) return null;
  const nameHtml = liById(html, "pc_v_name");
  const kanaHtml = liById(html, "pc_v_kana");
  if (nameHtml === null || kanaHtml === null) return null;
  const kanji = textOf(nameHtml);
  const reading = textOf(kanaHtml);
  if (kanji === "" || kanji.length > MAX_NAME_CHARS || reading === "" || reading.length > MAX_NAME_CHARS) return null;
  let kana: string | null = null;
  let registeredKana: string | null = null;
  let romajiName: string | null = null;
  // A bracketed reading is `registered name (real name)`: the inner text is the reading.
  const bracketed = BRACKETED_READING.exec(reading);
  const outer = bracketed ? bracketed[1].trim() : "";
  const field = bracketed ? bracketed[2].trim() : reading;
  if (KANA_FIELD.test(field)) {
    kana = field;
    if (outer !== "" && KANA_FIELD.test(outer)) registeredKana = outer;
  } else if (LATIN_FIELD.test(field)) romajiName = field;
  else return null;

  const birthText = bioCell(html, ["生年月日"]);
  if (birthText === null) return null;
  const birthDate = birthText === "" ? null : parseJaDate(birthText);

  const stints: NpbStint[] = [];
  const seen = new Set<string>();
  const chunks = html.split(/<tr\s+class="registerStats"[^>]*>/i);
  for (let i = 1; i < chunks.length; i++) {
    const row = /<td\s+class="year"[^>]*>([\s\S]*?)<\/td>\s*<td\s+class="team"[^>]*>([\s\S]*?)<\/td>/i.exec(
      chunks[i].slice(0, 2000),
    );
    if (!row) continue;
    const yearText = textOf(row[1]);
    if (!/^\d{4}$/.test(yearText)) continue;
    // Whitespace inside a label ("太　陽") is layout padding, not part of it.
    const team = textOf(row[2]).replace(/[\s　]+/g, "");
    if (team === "") continue;
    const key = `${yearText}|${team}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stints.push({ year: Number(yearText), team });
    if (stints.length > MAX_STINTS) return null;
  }
  return { kanji, kana, registeredKana, romajiName, birthDate, birthDateRaw: birthText, stints };
}

/** An English player page: `Family, Given` and the `Born` date. Null when the name is missing or unreadable. */
export function parsePlayerEn(html: string): NpbEnPlayer | null {
  if (oversize(html)) return null;
  const nameHtml = liById(html, "pc_v_name");
  if (nameHtml === null) return null;
  const name = parseEnglishName(textOf(nameHtml));
  if (!name) return null;
  const born = bioCell(html, ["Born", "Date of Birth"]);
  if (born === null) return null;
  return { name, birthDate: born === "" ? null : parseEnDate(born) };
}

/** An English team roster page (`/bis/eng/teams/rst_<x>.html`). Null when the heading, the season or every player is missing. */
export function parseRoster(html: string): NpbRoster | null {
  if (oversize(html)) return null;
  // The page also has a site-wide <h1>; the club's is the one in the title block.
  const club = /class="tenametitle"[^>]*>\s*<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const season = /<h2[^>]*>\s*(\d{4})\s+Roster\s*<\/h2>/i.exec(html);
  if (!club || !season) return null;
  const teamName = textOf(club[1]);
  if (teamName === "" || teamName.length > MAX_NAME_CHARS) return null;
  const players: NpbRosterPlayer[] = [];
  const seen = new Set<string>();
  const re =
    /<td\s+class="rosterRegister"[^>]{0,500}>\s{0,500}<a\s+href="\/bis\/eng\/players\/(\d{8})\.html"[^>]{0,500}>([\s\S]{0,2000}?)<\/a>\s{0,500}<\/td>\s{0,500}<td[^>]{0,500}>([\s\S]{0,2000}?)<\/td>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (seen.has(m[1])) continue;
    const name = parseEnglishName(textOf(m[2]));
    if (!name) return null;
    seen.add(m[1]);
    const born = textOf(m[3]);
    players.push({ id: m[1], name, birthDate: born === "" ? null : parseEnDate(born) });
    if (players.length > MAX_ROSTER_PLAYERS) return null;
  }
  if (players.length === 0) return null;
  return { season: Number(season[1]), teamName, players };
}
