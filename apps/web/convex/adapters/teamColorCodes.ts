/**
 * NEO-147: teamcolorcodes.com as a team-color source.
 *
 * NEO-771: this adapter now only READS A PAGE an operator has already chosen
 * (`fetchTeamColors`, called by `teamColorSources.chooseColorSource` for a row
 * that carries `colorCandidates`). The sitemap search that found those pages
 * (`findTeamColorPages`) ran only from Team Management's "Discover" button and
 * went with it (Jason, 2026-12-09: "Those change so infrequently that admins
 * can just make updates manually").
 *
 * It is a WordPress site, so the contract here is HTML, not an API —
 * everything below is defensive and no-throw, matching the adapter conventions
 * in espn.ts: a miss returns null and the caller falls back, it is never an
 * error.
 *
 * One thing about this source is counter-intuitive and bit a naive
 * implementation: PAGES CARRY HISTORICAL COLORS. The Milwaukee Brewers page
 * lists 11 colorblocks across 5 eras (current, 2018-2019, alternate,
 * 2000-2017, retro). Taking "the colorblocks on the page" labels a binder in
 * 1990s colors. See `parseCurrentTeamColors` for the boundary rule.
 *
 * Politeness: every function here is reached only from an explicit,
 * one-page operator action. Nothing in this module may be put behind a bulk
 * loop, a background queue, or a render path.
 */

const FETCH_TIMEOUT_MS = 15_000;

/**
 * The ONLY hosts this adapter may fetch. Every URL it handles arrives from
 * somewhere it does not control — a candidate stored on a team row, picked by
 * an admin's click in the team editor — and a Convex action's `fetch` runs
 * inside our backend's network, not the user's. Without this check a URL that
 * reached `fetchText` would be a server-side request forgery primitive: cloud
 * metadata endpoints, private ranges, anything else reachable from Convex
 * egress.
 *
 * `www.` is included because the site serves both and either could appear in a
 * canonical URL; nothing else is.
 */
const ALLOWED_HOSTS = new Set(["teamcolorcodes.com", "www.teamcolorcodes.com"]);

/**
 * Hard ceiling on a single response.
 *
 * A team page is ~100KB, so 4MB is far above anything legitimate. It bounds two things: the memory an action holds
 * for one body, and the input the regex parsers below scan.
 */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * True only for an `https://` URL on {@link ALLOWED_HOSTS}. Exported so the
 * callers that hand user-supplied URLs to this adapter can reject early with a
 * useful message rather than getting a silent null.
 */
export function isAllowedSourceUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
}

/**
 * Identifies us and gives the site owner a way to make contact. Same shape as
 * the ESPN adapter's UA — this is a courtesy source with no contract, so being
 * anonymous would be the wrong posture.
 */
const USER_AGENT =
  "NeonBinder/1.0 (https://neonbinder.io; jburich@neonbinder.io)";

export interface TeamColorParseResult {
  primary?: string;
  secondary?: string;
  /** All current-era colors in source order, primary/secondary included. */
  all: string[];
  /** The heading the colors were read from — useful when a human audits a match. */
  heading: string;
}

async function fetchText(url: string): Promise<string | null> {
  if (!isAllowedSourceUrl(url)) {
    console.warn(`[teamColorCodes] refused off-host url=${url}`);
    return null;
  }
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.warn(
        `[teamColorCodes] fetch failed status=${response.status} url=${url}`,
      );
      return null;
    }
    // Redirects are FOLLOWED deliberately (the site redirects between its own
    // URL forms), so the check above only covers the first hop, and where we
    // actually landed has to be checked too, or a redirect from the source
    // site would carry us (and the parsed result) off-host.
    const finalUrl = typeof response.url === "string" ? response.url : "";
    if (finalUrl && !isAllowedSourceUrl(finalUrl)) {
      console.warn(
        `[teamColorCodes] refused off-host redirect url=${url} landed=${finalUrl}`,
      );
      return null;
    }
    const declaredLength = Number(
      response.headers?.get?.("content-length") ?? "",
    );
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
      console.warn(
        `[teamColorCodes] response too large declared=${declaredLength} url=${url}`,
      );
      return null;
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      console.warn(
        `[teamColorCodes] response too large bytes=${text.length} url=${url}`,
      );
      return null;
    }
    return text;
  } catch (error) {
    console.warn(`[teamColorCodes] fetch threw url=${url}`, error);
    return null;
  }
}

function normalizeHex(raw: string): string | null {
  const hex = raw.trim().toLowerCase();
  const short = hex.match(/^#([0-9a-f]{3})$/);
  if (short) {
    const [r, g, b] = short[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
}

/**
 * Relative luminance, used only to keep near-white out of the `primary` slot.
 * Not the WCAG contrast calculation — the UI does that (and shows it to the
 * user); this is just "is this swatch effectively blank paper".
 */
function luminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const NEAR_WHITE_LUMINANCE = 0.92;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&#8217;|&#39;|&rsquo;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract the CURRENT colors from a team page.
 *
 * The boundary rule: take the `div.colorblock`s that appear between the FIRST
 * heading and the SECOND. Every page opens with its current-colors section and
 * then moves on — to historical eras (Brewers: "Primary Logo Colors
 * (2018-2019)", "(2000-2017)", "Retro"), or straight to the Pantone/HEX/RGB
 * reference tables. Both are headings, so "before the second heading" cuts in
 * the right place for both shapes without having to enumerate era-heading
 * spellings.
 *
 * Matching the heading TEXT instead would be brittle: across four sampled
 * pages the first heading was "Milwaukee Brewers Primary Colors", "Saitama
 * Seibu Lions&#8217; Primary Colors" (entity apostrophe), "Chiba Lotte
 * Marines’ Primary Color" (raw curly apostrophe, singular "Color") and "UConn
 * Huskies Primary Logo Colors". Position is stable where wording is not; the
 * text is only used as a sanity guard below.
 *
 * Returns null when the page does not look like a color page at all, which the
 * caller escalates to human review rather than guessing.
 */
export function parseCurrentTeamColors(html: string): TeamColorParseResult | null {
  const contentMatch = html.match(
    /<div class="entry-content"[^>]*>([\s\S]*?)<\/article>/i,
  );
  const body = contentMatch ? contentMatch[1] : html;

  const tokens = [
    ...body.matchAll(
      /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>|<div[^>]*class="[^"]*\bcolorblock\b[^"]*"[^>]*style="[^"]*background-color:\s*(#[0-9a-fA-F]{3,6})/gi,
    ),
  ];

  let heading: string | null = null;
  let headingsSeen = 0;
  const all: string[] = [];

  for (const token of tokens) {
    const isHeading = token[2] !== undefined;
    if (isHeading) {
      headingsSeen += 1;
      if (headingsSeen === 1) heading = stripTags(token[2]);
      // Second heading closes the current-colors section.
      if (headingsSeen >= 2) break;
      continue;
    }
    // A colorblock before any heading is not part of a titled section; ignore
    // it rather than attribute it to a section that has not started.
    if (headingsSeen === 0) continue;
    const hex = normalizeHex(token[3]);
    if (hex && !all.includes(hex)) all.push(hex);
  }

  if (heading === null || all.length === 0) return null;

  // Sanity guard: the first heading on a team page always names colors. If it
  // does not, the page shape has changed and a silent wrong answer is worse
  // than no answer.
  if (!/colou?rs?\b/i.test(heading)) {
    console.warn(
      `[teamColorCodes] first heading did not look like a colors heading: "${heading}"`,
    );
    return null;
  }

  // Near-white is real team livery but useless as a label background, and
  // several pages lead with it (Chiba Lotte Marines opens #E5E1E6, #FFFFFF).
  // Prefer ink for the two stored slots; fall back to the raw order if
  // filtering leaves nothing, so an all-white team still yields something the
  // user can see and override.
  const inked = all.filter((hex) => luminance(hex) < NEAR_WHITE_LUMINANCE);
  const ordered = inked.length > 0 ? inked : all;

  return {
    primary: ordered[0],
    secondary: ordered[1],
    all,
    heading,
  };
}

/** Fetch and parse one team page. No-throw; null means "no usable answer". */
export async function fetchTeamColors(
  url: string,
): Promise<TeamColorParseResult | null> {
  const html = await fetchText(url);
  if (!html) return null;
  return parseCurrentTeamColors(html);
}
