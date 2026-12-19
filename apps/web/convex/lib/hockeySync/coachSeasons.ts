/**
 * NEO-907 (H2) - NHL head coaches as coached seasons per team, pure.
 *
 * The NHL's coach record gives one row per coach and franchise: his first and
 * last season, and `seasons`, how many seasons he coached in between. When the
 * count is smaller than the span he left and came back, and the record does not
 * say which seasons. This turns each row into the exact seasons, or says it
 * cannot:
 *
 *  1. `seasons` equals the span: he coached every season in it. The lockout
 *     year (2004-05, never played) is not in the span and is not in the source's
 *     `seasons` either, so a span over it is counted without it.
 *  2. Otherwise the franchise's dated coaching history (the source's HTML) is
 *     read, and used only when the number of seasons it gives for him equals
 *     `seasons` and they start at the record's first season and end at its
 *     last; a history that gives the right count but other ends skips the
 *     record, listed.
 *  3. Otherwise, with exactly two seasons, they are the two endpoints.
 *  4. Otherwise the coach's row is skipped and listed. Nothing is guessed.
 *
 * Each season then takes the NHL team id its franchise played under that
 * season (`NhlFranchiseTeam`); a season no single team row covers skips the
 * whole row, listed. `coachStints` joins runs of consecutive seasons on one
 * team into stints, the lockout year not being a break (one club in 2003 and
 * 2005 is one stint, as NB stores players).
 *
 * The coaching history is untrusted text. It is read to names and dates only,
 * with every size bounded, and nothing in it is ever shown or stored.
 *
 * Pure and env-free.
 */
import { normalizeEntityName } from "../../../lib/entities/normalize-name";
import { isNhlSeason, seasonRuns, seasonsInSpan } from "./season";
import type {
  NhlCoachFranchiseRecord,
  NhlFranchiseCoachingHistory,
  NhlFranchiseTeam,
} from "./types";

/** The longest coaching history read (characters); a longer one reads as empty. */
export const MAX_HISTORY_CHARS = 100_000;
/** The most list lines read from one coaching history. */
export const MAX_HISTORY_LINES = 400;
/** The longest list line read (characters); a longer line is ignored. */
export const MAX_HISTORY_LINE_CHARS = 400;

// ---------------------------------------------------------------------------
// The dated coaching history
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  amp: "&",
  apos: "'",
  quot: '"',
  rsquo: "'",
  lsquo: "'",
  eacute: "\u00e9",
  egrave: "\u00e8",
  ecirc: "\u00ea",
  aacute: "\u00e1",
  iacute: "\u00ed",
  oacute: "\u00f3",
  uacute: "\u00fa",
  ccedil: "\u00e7",
  ocirc: "\u00f4",
  ouml: "\u00f6",
  uuml: "\u00fc",
  auml: "\u00e4",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,8});/g, (_whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? "";
  });
}

/** One list item's text: tags gone, entities read, dashes made one, spaces collapsed. */
function lineText(inner: string): string {
  return decodeEntities(inner.replace(/<[^>]*>/g, ""))
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\s\u00a0]+/g, " ")
    .trim();
}

/** The text of each `<li>` in `html`, in order, within the size bounds. */
function listLines(html: string): string[] {
  if (html.length > MAX_HISTORY_CHARS) return [];
  const lower = html.toLowerCase();
  const out: string[] = [];
  let at = 0;
  while (out.length < MAX_HISTORY_LINES) {
    const open = lower.indexOf("<li", at);
    if (open < 0) break;
    const openEnd = lower.indexOf(">", open);
    if (openEnd < 0) break;
    const close = lower.indexOf("</li>", openEnd);
    const stop = close < 0 ? html.length : close;
    if (stop - openEnd <= MAX_HISTORY_LINE_CHARS) out.push(lineText(html.slice(openEnd + 1, stop)));
    if (close < 0) break;
    at = close + 5;
  }
  return out;
}

type Day = { year?: number; month: number; day: number };

/** `Feb. 10, 2022`, `March 10`, or (with `month` given) a bare `12, 2022`. */
function parseDay(text: string, month?: number): Day | null {
  const t = text.trim().replace(/\.$/, "");
  const named = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?$/.exec(t);
  if (named) {
    const m = MONTHS[named[1].slice(0, 3).toLowerCase()];
    if (m === undefined) return null;
    return { month: m, day: Number(named[2]), ...(named[3] ? { year: Number(named[3]) } : {}) };
  }
  const bare = /^(\d{1,2})(?:,?\s*(\d{4}))?$/.exec(t);
  if (bare && month !== undefined) {
    return { month, day: Number(bare[1]), ...(bare[2] ? { year: Number(bare[2]) } : {}) };
  }
  return null;
}

const dayKey = (year: number, d: Day): number => year * 10000 + d.month * 100 + d.day;
const validDay = (d: Day): boolean => d.month >= 1 && d.month <= 12 && d.day >= 1 && d.day <= 31;

/**
 * A tenure's dates as sortable keys (`yyyymmdd`); `end` is `null` for "Present".
 * A missing year is the other date's; a start that would then fall after the
 * end is a year earlier. Anything else is not a tenure.
 */
function parseTenure(text: string): { start: number; end: number | null } | null {
  const dates = text.split("(")[0].trim();
  const dash = dates.indexOf("-");
  if (dash < 0) {
    const one = parseDay(dates);
    if (!one || one.year === undefined || !validDay(one)) return null;
    const k = dayKey(one.year, one);
    return { start: k, end: k };
  }
  const left = parseDay(dates.slice(0, dash));
  if (!left || !validDay(left)) return null;
  const rightText = dates.slice(dash + 1).trim();
  if (/^present$/i.test(rightText)) {
    return left.year === undefined ? null : { start: dayKey(left.year, left), end: null };
  }
  const right = parseDay(rightText, left.month);
  if (!right || !validDay(right)) return null;
  const endYear = right.year ?? left.year;
  if (endYear === undefined) return null;
  const end = dayKey(endYear, right);
  let startYear = left.year ?? endYear;
  if (left.year === undefined && dayKey(startYear, left) > end) startYear -= 1;
  const start = dayKey(startYear, left);
  return start <= end ? { start, end } : null;
}

/**
 * The seasons a tenure covers. A season's games run from the first of October
 * to the end of April after it; a tenure covers the season when it overlaps
 * that window, so a coach hired in June or fired in August coaches no game of
 * the season he left or joined in the summer. `end` of `null` is through
 * `lastSeason`.
 */
function tenureSeasons(start: number, end: number | null, lastSeason: number): number[] {
  const out: number[] = [];
  const first = Math.floor(start / 10000) - 1;
  const last = end === null ? lastSeason : Math.min(Math.floor(end / 10000), lastSeason);
  for (let s = first; s <= last; s += 1) {
    if (!isNhlSeason(s)) continue;
    const from = s * 10000 + 1001;
    const to = (s + 1) * 10000 + 430;
    if (start <= to && (end === null || end >= from)) out.push(s);
  }
  return out;
}

/** The key a coach's name is looked up by in a coaching history: the shared entity-name key. */
export function coachNameKey(name: string): string {
  try {
    return normalizeEntityName(name);
  } catch {
    return "";
  }
}

/**
 * The seasons each coach named in one franchise's coaching history coached
 * (every dated tenure of a name added together), by `coachNameKey`.
 * `lastSeason` is where "Present" stops. Lines that are not a dated tenure
 * (footnotes, notes, undatable text) are ignored.
 */
export function parseCoachingHistory(html: string, lastSeason: number): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const line of listLines(html)) {
    if (line === "" || line[0] === "*" || line[0] === "^") continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const tenure = parseTenure(line.slice(colon + 1));
    if (!tenure) continue;
    const seasons = tenureSeasons(tenure.start, tenure.end, lastSeason);
    for (const name of line.slice(0, colon).split(/, | and /)) {
      const key = coachNameKey(name);
      if (key === "") continue;
      const held = out.get(key) ?? new Set<number>();
      for (const s of seasons) held.add(s);
      out.set(key, held);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// One record to its seasons
// ---------------------------------------------------------------------------

export type CoachSeasonVia = "span" | "tenure" | "endpoints";

export type SettledSeasons =
  | { kind: "settled"; seasons: number[]; via: CoachSeasonVia }
  | { kind: "skipped"; reason: "invalid-record" | "season-count" };

/**
 * The seasons one record covers, by the three rules in the module note, or why
 * not. `tenures` is the franchise's parsed coaching history (absent when it
 * could not be read).
 */
export function settleCoachSeasons(
  record: Pick<NhlCoachFranchiseRecord, "coachName" | "startSeason" | "endSeason" | "seasons">,
  tenures: ReadonlyMap<string, ReadonlySet<number>> | undefined,
): SettledSeasons {
  const { startSeason, endSeason, seasons } = record;
  if (
    !isNhlSeason(startSeason) ||
    !isNhlSeason(endSeason) ||
    startSeason > endSeason ||
    !Number.isInteger(seasons) ||
    seasons < 1
  ) {
    return { kind: "skipped", reason: "invalid-record" };
  }
  const span = seasonsInSpan(startSeason, endSeason);
  if (seasons > span.length) return { kind: "skipped", reason: "season-count" };
  if (seasons === span.length) return { kind: "settled", seasons: span, via: "span" };
  const dated = tenures?.get(coachNameKey(record.coachName));
  if (dated !== undefined && dated.size === seasons) {
    const datedSeasons = [...dated].sort((a, b) => a - b);
    // The dated seasons must agree with the record's own first and last season; a history that does not is not used.
    if (datedSeasons[0] !== startSeason || datedSeasons[datedSeasons.length - 1] !== endSeason) {
      return { kind: "skipped", reason: "season-count" };
    }
    return { kind: "settled", seasons: datedSeasons, via: "tenure" };
  }
  if (seasons === 2) return { kind: "settled", seasons: [startSeason, endSeason], via: "endpoints" };
  return { kind: "skipped", reason: "season-count" };
}

// ---------------------------------------------------------------------------
// The plan over every record
// ---------------------------------------------------------------------------

/** One season one coach coached one NHL team. */
export type CoachedSeason = {
  nhlCoachId: string;
  nhlPlayerId: string | null;
  coachName: string;
  franchiseId: string;
  nhlTeamId: string;
  season: number;
  via: CoachSeasonVia;
};

/** A record the rules would not settle, for the operator's list. */
export type SkippedCoachRecord = {
  nhlCoachId: string;
  coachName: string;
  franchiseId: string;
  startSeason: number;
  endSeason: number;
  seasons: number;
  /** `no-team`: a season of the record has no single team row of the franchise (`detail` names it). */
  reason: "invalid-record" | "season-count" | "no-team";
  detail?: string;
};

export type CoachSeasonsPlan = {
  /** Sorted by season, team id, coach id. */
  coached: CoachedSeason[];
  /** Sorted by franchise, coach id. */
  skipped: SkippedCoachRecord[];
  counts: {
    records: number;
    coaches: number;
    coachedSeasons: number;
    bySpan: number;
    byTenure: number;
    byEndpoints: number;
    skipped: number;
  };
};

/** The NHL team id a franchise played under in `season`, or `null` when no single row says. */
export function franchiseTeamIn(
  teams: ReadonlyArray<NhlFranchiseTeam>,
  franchiseId: string,
  season: number,
): string | null {
  const hits = teams.filter(
    (t) =>
      t.franchiseId === franchiseId &&
      t.firstSeason <= season &&
      (t.lastSeason === null || season <= t.lastSeason),
  );
  return hits.length === 1 ? hits[0].nhlTeamId : null;
}

/** Ids order as numbers when they are numbers (`7` before `31`). */
const byText = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

/**
 * Every coach record to its coached seasons per NHL team, and the records that
 * could not be settled. `histories` is read only for a record whose span hides
 * a gap, once per franchise. `lastSeason` is the newest season a coaching
 * history's "Present" may reach.
 */
export function planCoachSeasons(input: {
  records: ReadonlyArray<NhlCoachFranchiseRecord>;
  histories: ReadonlyArray<NhlFranchiseCoachingHistory>;
  franchiseTeams: ReadonlyArray<NhlFranchiseTeam>;
  lastSeason: number;
}): CoachSeasonsPlan {
  const htmlByFranchise = new Map(input.histories.map((h) => [h.franchiseId, h.html]));
  const parsed = new Map<string, Map<string, Set<number>>>();
  const tenuresOf = (franchiseId: string) => {
    const held = parsed.get(franchiseId);
    if (held) return held;
    const html = htmlByFranchise.get(franchiseId);
    const read = html === undefined ? undefined : parseCoachingHistory(html, input.lastSeason);
    if (read) parsed.set(franchiseId, read);
    return read;
  };

  const coached = new Map<string, CoachedSeason>();
  const skipped: SkippedCoachRecord[] = [];
  const counts = { bySpan: 0, byTenure: 0, byEndpoints: 0 };

  for (const r of input.records) {
    const skip = (reason: SkippedCoachRecord["reason"], detail?: string) =>
      skipped.push({
        nhlCoachId: r.nhlCoachId,
        coachName: r.coachName,
        franchiseId: r.franchiseId,
        startSeason: r.startSeason,
        endSeason: r.endSeason,
        seasons: r.seasons,
        reason,
        ...(detail !== undefined ? { detail } : {}),
      });
    // A record that ends after the newest season cannot be true: it is never expanded.
    if (r.endSeason > input.lastSeason) {
      skip("invalid-record");
      continue;
    }
    const span =
      isNhlSeason(r.startSeason) && isNhlSeason(r.endSeason) && r.startSeason <= r.endSeason
        ? seasonsInSpan(r.startSeason, r.endSeason)
        : [];
    // The history is read only when the span hides a gap.
    const needsHistory = span.length > r.seasons;
    const settled = settleCoachSeasons(r, needsHistory ? tenuresOf(r.franchiseId) : undefined);
    if (settled.kind === "skipped") {
      skip(settled.reason);
      continue;
    }
    const placed: CoachedSeason[] = [];
    let missing: number | null = null;
    for (const season of settled.seasons) {
      const nhlTeamId = franchiseTeamIn(input.franchiseTeams, r.franchiseId, season);
      if (nhlTeamId === null) {
        missing = season;
        break;
      }
      placed.push({
        nhlCoachId: r.nhlCoachId,
        nhlPlayerId: r.nhlPlayerId,
        coachName: r.coachName,
        franchiseId: r.franchiseId,
        nhlTeamId,
        season,
        via: settled.via,
      });
    }
    if (missing !== null) {
      skip("no-team", `season ${missing}`);
      continue;
    }
    if (settled.via === "span") counts.bySpan += 1;
    else if (settled.via === "tenure") counts.byTenure += 1;
    else counts.byEndpoints += 1;
    for (const c of placed) {
      const key = JSON.stringify([c.nhlCoachId, c.nhlTeamId, c.season]);
      if (!coached.has(key)) coached.set(key, c);
    }
  }

  const list = [...coached.values()].sort(
    (a, b) => a.season - b.season || byText(a.nhlTeamId, b.nhlTeamId) || byText(a.nhlCoachId, b.nhlCoachId),
  );
  skipped.sort((a, b) => byText(a.franchiseId, b.franchiseId) || byText(a.nhlCoachId, b.nhlCoachId));
  return {
    coached: list,
    skipped,
    counts: {
      records: input.records.length,
      coaches: new Set(input.records.map((r) => r.nhlCoachId)).size,
      coachedSeasons: list.length,
      ...counts,
      skipped: skipped.length,
    },
  };
}

/** One unbroken stint of one coach on one NHL team (seasons, start years). */
export type CoachStint = { nhlCoachId: string; nhlTeamId: string; fromYear: number; toYear: number };

/**
 * The coached seasons as stints: each run of consecutive seasons of one coach
 * on one NHL team is one stint, the lockout year not being a break.
 */
export function coachStints(coached: ReadonlyArray<CoachedSeason>): CoachStint[] {
  const groups = new Map<string, { nhlCoachId: string; nhlTeamId: string; seasons: number[] }>();
  for (const c of coached) {
    const key = JSON.stringify([c.nhlCoachId, c.nhlTeamId]);
    const group = groups.get(key) ?? { nhlCoachId: c.nhlCoachId, nhlTeamId: c.nhlTeamId, seasons: [] };
    group.seasons.push(c.season);
    groups.set(key, group);
  }
  const out: CoachStint[] = [];
  for (const g of groups.values()) {
    for (const run of seasonRuns(g.seasons)) {
      out.push({ nhlCoachId: g.nhlCoachId, nhlTeamId: g.nhlTeamId, ...run });
    }
  }
  return out.sort(
    (a, b) =>
      byText(a.nhlTeamId, b.nhlTeamId) || a.fromYear - b.fromYear || byText(a.nhlCoachId, b.nhlCoachId),
  );
}
