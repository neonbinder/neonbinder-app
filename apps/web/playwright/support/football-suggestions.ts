/**
 * NEO-771: plant one nflverse (football sync) suggestion (NEO-772: or, with
 * `syncSource: "cfbd"`, the college nightly's; NEO-827: with `syncSource:
 * "npb"`, the npb.jp nightly's, a baseball source on the same hop; NEO-1033: with
 * `syncSource: "cfl"`, the cfl.ca nightly's) on a player the spec
 * made through the UI, the football twin of `seedMlbSuggestion`
 * (`support/mlb-suggestions.ts`), so Player Management has an nflverse
 * question to review without fetching nflverse.
 *
 * HOW. A spec cannot call a Convex mutation, so this opens the signed-in
 * worker's second page on `/testing/seed-football-suggestion?suggestion=<JSON>`
 * (the NEO-771 hop, which calls `api.testing.seedMyTestFootballSuggestion` as
 * that worker), reads its status line and closes it. The spec's own page is
 * never moved: the admin screen subscribes to the suggestions, so the seeded
 * row arrives on the open page by itself. NEO-834: the basketball nights' rows
 * (hoopR, wehoop, ESPN's coaches; NEO-835: their college ones too) are the same mutation's, planted by
 * `seedBasketballSuggestion` through their own hop,
 * `/testing/seed-basketball-suggestion`. NEO-907: the NHL night's rows are
 * planted by `seedHockeySuggestion` the same way, on `/testing/seed-hockey-suggestion`.
 * NEO-956: the soccer night's rows by `seedSoccerSuggestion`, on
 * `/testing/seed-soccer-suggestion`.
 *
 * The target is found by EXACT name, and exactly one player must answer to it,
 * so the spec mints its names from `env.ATTEMPT_TOKEN`. A roster person's
 * `gsisId` must be in the synthetic `00-009…` range (`syntheticGsisId`), so it
 * can never be a real player's. A coach question passes `coach` (the
 * games.csv coach string) with `source: "manager"` instead of a `gsisId`.
 *
 * TEARDOWN. A suggestion is settled (approved or dismissed) by the spec that
 * planted it; nothing here deletes one.
 *
 * Contract helper only: nothing here asserts product behaviour.
 */
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { LAUNCH_GATE } from "./fixtures";

/**
 * A synthetic gsis id (`00-009dddd`, the only range the seed accepts) for
 * `token`, FNV-1a of it: mint it from `env.ATTEMPT_TOKEN` plus a suffix per id.
 */
export function syntheticGsisId(token: string): string {
  let h = 0x811c9dc5;
  for (const ch of token) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `00-009${String(h % 10_000).padStart(4, "0")}`;
}

/**
 * A synthetic CFBD id (athlete, coach or team), 9000000 or more (the only range
 * the seeds accept), for `token`, FNV-1a of it: mint it from `env.ATTEMPT_TOKEN`
 * plus a suffix per id.
 */
export function syntheticCfbdId(token: string): number {
  let h = 0x811c9dc5;
  for (const ch of token) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 9_000_000 + (h % 1_000_000);
}

/** FNV-1a of `token`, the mint every synthetic id here shares. */
function fnv1a(token: string): number {
  let h = 0x811c9dc5;
  for (const ch of token) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * NEO-827: a synthetic npb.jp player id, eight digits starting "99" (the only
 * range the seeds accept), for `token`: mint it from `env.ATTEMPT_TOKEN` plus a
 * suffix per id.
 */
export function syntheticNpbPlayerId(token: string): string {
  return `99${String(fnv1a(token) % 1_000_000).padStart(6, "0")}`;
}

/**
 * NEO-827: a synthetic npb.jp team code, seven digits starting "99" (the only
 * range the seeds accept), for `token`: mint it from `env.ATTEMPT_TOKEN` plus a
 * suffix per code.
 */
export function syntheticNpbTeamCode(token: string): string {
  return `99${String(fnv1a(token) % 100_000).padStart(5, "0")}`;
}

/**
 * NEO-1033: a synthetic cfl.ca player id, "99" and six digits (the only range
 * the seeds accept), for `token`: mint it from `env.ATTEMPT_TOKEN` plus a suffix
 * per id.
 */
export function syntheticCflPlayerId(token: string): string {
  return `99${String(fnv1a(token) % 1_000_000).padStart(6, "0")}`;
}

/**
 * NEO-1033: a synthetic cfl.ca team id, "99" and four digits (the only range the
 * seeds accept), for `token`: mint it from `env.ATTEMPT_TOKEN` plus a suffix per id.
 */
export function syntheticCflTeamId(token: string): string {
  return `99${String(fnv1a(token) % 10_000).padStart(4, "0")}`;
}

/**
 * NEO-834: a synthetic ESPN basketball id (an NBA or WNBA athlete, coach or
 * team), decimal text of 9000000 or more (the only range the seeds accept), for
 * `token`: mint it from `env.ATTEMPT_TOKEN`, which carries the worker, the
 * project and the attempt, plus a suffix per id, so no two shards share one
 * (the seed refuses an id another row holds).
 */
export function syntheticEspnBasketballId(token: string): string {
  return String(9_000_000 + (fnv1a(token) % 90_000_000));
}

/**
 * NEO-956: a synthetic ESPN soccer id (a men's or women's athlete, or a club),
 * decimal text of 9000000 or more (the only range the seeds accept), for `token`:
 * mint it from `env.ATTEMPT_TOKEN` plus a suffix per id. A club's id must be the
 * spec's own: the year it was read under is kept for the whole deployment.
 */
export function syntheticEspnSoccerId(token: string): string {
  return syntheticEspnBasketballId(token);
}

/**
 * NEO-907: a synthetic NHL player id, `8` and six digits starting "899" (the only
 * range the seeds accept), for `token`: mint it from `env.ATTEMPT_TOKEN` plus a
 * suffix per id.
 */
export function syntheticNhlPlayerId(token: string): string {
  return `899${String(fnv1a(token) % 10_000).padStart(4, "0")}`;
}

/** NEO-907: a synthetic NHL head-coach id, 900000 to 999999 (the only range the seeds accept), for `token`. */
export function syntheticNhlCoachId(token: string): string {
  return String(900_000 + (fnv1a(token) % 100_000));
}

/** `api.testing.seedMyTestFootballSuggestion`'s arguments (convex/testing.ts). */
export type FootballSuggestionSeed = {
  kind: "playerName" | "playerBirthDate" | "playerIdentity" | "managerPlayingOverlap";
  /** The player's exact name. */
  targetName: string;
  season: number;
  /** The name nflverse gives. */
  sourceName?: string;
  /** "YYYY-MM-DD". */
  sourceBirthDate?: string;
  reason?: "nameTie" | "idHeldTwice" | "holdsOtherId" | "holderOutsideSport";
  /** `playerIdentity`, a roster person: `00-009…` only (`syntheticGsisId`). Exactly one of this and `coach`. */
  gsisId?: string;
  /** `playerIdentity`, a head coach: the games.csv coach string; pair with `source: "manager"`. */
  coach?: string;
  otherPlayerNames?: string[];
  /** `playerIdentity`: the team, by full name. `managerPlayingOverlap`: the team he coaches. */
  rosterTeamName?: string;
  source?: "manager";
  /** A coach question: the first and last week he led the team (nflverse only; a CFBD row has none). */
  weeks?: { first: number; last: number };
  /**
   * NEO-772: the college nightly's row instead of nflverse's (absent = nflverse); NEO-827: "npb",
   * the npb.jp nightly's; NEO-1033: "cfl", the cfl.ca nightly's.
   */
  syncSource?: "cfbd" | "npb" | "cfl";
  /** `syncSource: "cfl"`, `playerIdentity`: "99" and six digits (`syntheticCflPlayerId`); no weeks, no coach. */
  cflPlayerId?: string;
  /** `syncSource: "npb"`, `playerIdentity`: eight digits starting "99" (`syntheticNpbPlayerId`); no weeks, no coach. */
  npbPlayerId?: string;
  /** `syncSource: "cfbd"`, `playerIdentity`, a roster person: decimal text, 9000000 or more (`syntheticCfbdId`). */
  cfbdAthleteId?: string;
  /** `syncSource: "cfbd"`, `playerIdentity`, a head coach: decimal text, 9000000 or more; pair with `source: "manager"`. */
  cfbdCoachId?: string;
};

/**
 * NEO-834: a basketball night's row, the same mutation's arguments as its
 * validator pairs them: hoopR's roster person by his NBA athlete id, wehoop's by
 * her WNBA one, and a head coach (`syncSource: "espnBasketball"`) by one of the
 * two coach ids, always with `source: "manager"` and his team. Every id is
 * `syntheticEspnBasketballId`'s.
 *
 * NEO-835: the college nights' rows pair the same way: hoopR's men
 * (`hooprCollege`), wehoop's women (`wehoopCollege`) and ESPN's head coaches of
 * both (`espnCollegeBasketball`). Their `season` is its ending year, and the
 * screens print both years.
 */
export type BasketballSuggestionSeed = {
  /** The player's exact name. */
  targetName: string;
  /** NB's stint year; a college season's ending year. */
  season: number;
  /** The name the source gives. */
  sourceName: string;
} & (
  | {
      kind: "playerName";
      syncSource: "hoopr" | "wehoop" | "espnBasketball" | "hooprCollege" | "wehoopCollege" | "espnCollegeBasketball";
    }
  | ({
      kind: "playerIdentity";
      reason?: FootballSuggestionSeed["reason"];
      otherPlayerNames?: string[];
      /** The team, by full name. */
      rosterTeamName: string;
    } & (
      | { syncSource: "hoopr"; espnNbaAthleteId: string }
      | { syncSource: "wehoop"; espnWnbaAthleteId: string }
      | { syncSource: "espnBasketball"; source: "manager"; espnNbaCoachId: string }
      | { syncSource: "espnBasketball"; source: "manager"; espnWnbaCoachId: string }
      | { syncSource: "hooprCollege"; espnMcbbAthleteId: string }
      | { syncSource: "wehoopCollege"; espnWcbbAthleteId: string }
      | { syncSource: "espnCollegeBasketball"; source: "manager"; espnMcbbCoachId: string }
      | { syncSource: "espnCollegeBasketball"; source: "manager"; espnWcbbCoachId: string }
    ))
);

/**
 * NEO-907: the NHL night's row, the same mutation's arguments as its validator
 * pairs them: a roster person by his NHL player id with his team, a draft pick by
 * the same kind of id with `source: "draft"` and no team, and a head coach by his
 * coach id with `source: "manager"` and his team. The ids are
 * `syntheticNhlPlayerId`'s and `syntheticNhlCoachId`'s.
 */
export type HockeySuggestionSeed = {
  /** The player's exact name. */
  targetName: string;
  /** NB's stint year: the year the season starts (2026 is 2026-27). */
  season: number;
  /** The name the NHL gives. */
  sourceName: string;
} & (
  | { kind: "playerName" }
  | ({
      kind: "playerIdentity";
      reason?: FootballSuggestionSeed["reason"];
      otherPlayerNames?: string[];
    } & (
      | { nhlPlayerId: string; rosterTeamName: string }
      | { nhlPlayerId: string; source: "draft" }
      | { nhlCoachId: string; source: "manager"; rosterTeamName: string }
    ))
);

/**
 * NEO-956: the soccer night's row, the same mutation's arguments as its validator
 * pairs them: a roster person by his men's or her women's ESPN soccer athlete id
 * (exactly one, `syntheticEspnSoccerId`), with the club. The night reads no
 * managers, so there is no `source` and no `weeks`.
 */
export type SoccerSuggestionSeed = {
  /** The player's exact name. */
  targetName: string;
  /** NB's stint year: the year the season starts. */
  season: number;
  /** The name ESPN gives. */
  sourceName: string;
} & (
  | { kind: "playerName" }
  | ({
      kind: "playerIdentity";
      reason?: FootballSuggestionSeed["reason"];
      otherPlayerNames?: string[];
      /** The club, by full name. */
      rosterTeamName: string;
    } & ({ espnSoccerAthleteId: string } | { espnWomensSoccerAthleteId: string }))
);

/**
 * Open a suggestion hop (`/testing/<hop>`) with `seed` on a second page and wait
 * for it to say it is done; throws with the hop's own words on a refusal.
 */
async function plantSuggestion(
  page: Page,
  hop:
    | "seed-football-suggestion"
    | "seed-basketball-suggestion"
    | "seed-hockey-suggestion"
    | "seed-soccer-suggestion",
  seed:
    | FootballSuggestionSeed
    | BasketballSuggestionSeed
    | (HockeySuggestionSeed & { syncSource: "nhl" })
    | (SoccerSuggestionSeed & { syncSource: "espnSoccer" }),
): Promise<void> {
  const prefix = `[testing-${hop}] `;
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/${hop}?suggestion=${encodeURIComponent(JSON.stringify(seed))}`, {
      waitUntil: "domcontentloaded",
    });
    // The hop's one status line. A second page is a cold app load that waits
    // on the Clerk session: the launch gate (R4).
    const line = control.getByRole("status");
    const done = line.filter({ hasText: new RegExp(`^\\[testing-${hop}\\] Seeded `) });
    const failed = line.filter({
      hasText: new RegExp(`^\\[testing-${hop}\\] (Error: |Missing |Testing mode |\\?suggestion=)`),
    });
    await expect(done.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) {
      throw new Error(
        `The ${hop} hop refused (${seed.kind} on ${seed.targetName}): ${(await failed.innerText()).replace(prefix, "")}`,
      );
    }
    await expect(done).toHaveText(`${prefix}Seeded ${seed.kind} on ${seed.targetName}.`);
  } finally {
    await control.close();
  }
}

/**
 * Plant `seed` and wait for the hop to say it is done; throws with the hop's
 * own words when the seed is refused (no such name, two of them, a gsis id
 * outside the fixture range, not admin).
 */
export async function seedFootballSuggestion(page: Page, seed: FootballSuggestionSeed): Promise<void> {
  await plantSuggestion(page, "seed-football-suggestion", seed);
}

/** NEO-834: `seedFootballSuggestion` for a basketball night's row, on the basketball hop. */
export async function seedBasketballSuggestion(page: Page, seed: BasketballSuggestionSeed): Promise<void> {
  await plantSuggestion(page, "seed-basketball-suggestion", seed);
}

/** NEO-907: `seedFootballSuggestion` for the NHL night's row, on the hockey hop. */
export async function seedHockeySuggestion(page: Page, seed: HockeySuggestionSeed): Promise<void> {
  await plantSuggestion(page, "seed-hockey-suggestion", { ...seed, syncSource: "nhl" });
}

/** NEO-956: `seedFootballSuggestion` for the soccer night's row, on the soccer hop. */
export async function seedSoccerSuggestion(page: Page, seed: SoccerSuggestionSeed): Promise<void> {
  await plantSuggestion(page, "seed-soccer-suggestion", { ...seed, syncSource: "espnSoccer" });
}

const LABEL_STATUS = /^\[testing-seed-football-stint-label\] /;
const LABEL_FAILED = /^\[testing-seed-football-stint-label\] (Error: |Missing |Testing mode )/;

/**
 * Set what a managing stint is called on the football sport row ("Head coach"), or remove it
 * with `""` (every career then reads the default "Manager"), through
 * `/testing/seed-football-stint-label?label=<label>` on a second page; throws with the hop's own
 * words on a refusal. The football row is SHARED by every worker: a caller sets it, asserts, and
 * restores what it found in a `finally` (R7).
 */
export async function seedFootballStintLabel(page: Page, label: string): Promise<void> {
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/seed-football-stint-label?label=${encodeURIComponent(label)}`, {
      waitUntil: "domcontentloaded",
    });
    const line = control.getByRole("status");
    const trimmed = label.trim();
    const doneText =
      trimmed.length > 0
        ? `[testing-seed-football-stint-label] Seeded stint label ${trimmed}.`
        : "[testing-seed-football-stint-label] Removed stint label.";
    const done = line.filter({ hasText: doneText });
    const failed = line.filter({ hasText: LABEL_FAILED });
    // A second page is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(done.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) {
      throw new Error(`The football stint label seed refused: ${(await failed.innerText()).replace(LABEL_STATUS, "")}`);
    }
    await expect(done).toHaveText(doneText);
  } finally {
    await control.close();
  }
}

/** `api.testing.seedMyTestFootballLinks`'s arguments (convex/testing.ts): fixture ranges only. */
export type FootballLinksSeed = {
  /** A player by exact name, given a gsis id (`00-009…`) and/or an ESPN athlete id (9000000 or more). */
  player?: {
    name: string;
    gsisId?: string;
    espnAthleteId?: string;
    /** NEO-772: CFBD athlete id, decimal text, 9000000 or more. */
    cfbdAthleteId?: string;
    /** NEO-772: CFBD head-coach id, decimal text, 9000000 or more. */
    cfbdCoachId?: string;
    /** NEO-827: npb.jp player id, eight digits starting "99" (`syntheticNpbPlayerId`). */
    npbPlayerId?: string;
    /** NEO-1033: cfl.ca player id, "99" and six digits (`syntheticCflPlayerId`). */
    cflPlayerId?: string;
    /** NEO-834: ESPN basketball ids, per league (`syntheticEspnBasketballId`). */
    espnNbaAthleteId?: string;
    espnWnbaAthleteId?: string;
    espnNbaCoachId?: string;
    espnWnbaCoachId?: string;
    /** NEO-835: ESPN college basketball ids, men's and women's (`syntheticEspnBasketballId`). */
    espnMcbbAthleteId?: string;
    espnWcbbAthleteId?: string;
    espnMcbbCoachId?: string;
    espnWcbbCoachId?: string;
    /** NEO-907: NHL player id (`syntheticNhlPlayerId`) and head-coach id (`syntheticNhlCoachId`). */
    nhlPlayerId?: string;
    nhlCoachId?: string;
    /** NEO-956: ESPN soccer athlete ids, men's and women's (`syntheticEspnSoccerId`). */
    espnSoccerAthleteId?: string;
    espnWomensSoccerAthleteId?: string;
  };
  /**
   * A team by exact full name, given an nflverse team code starting "ZZ" and/or (NEO-772) a CFBD
   * team id of 9000000 or more and/or (NEO-827) an npb.jp team code, seven digits starting "99"
   * (`syntheticNpbTeamCode`) and/or (NEO-1033) a cfl.ca team id, "99" and four digits
   * (`syntheticCflTeamId`) and/or (NEO-834) an ESPN team id per league
   * (`syntheticEspnBasketballId`).
   */
  team?: {
    name: string;
    nflverseTeam?: string;
    cfbdTeamId?: number;
    npbTeamCode?: string;
    cflTeamId?: string;
    espnNbaTeamId?: string;
    espnWnbaTeamId?: string;
    /** NEO-835: one id for the school's men's and women's teams both. */
    espnCollegeBasketballTeamId?: string;
    /** NEO-907: the NHL's team id, text, 900 to 999 (`seedHockeyLinks` picks one). */
    nhlTeamId?: string;
    /** NEO-956: ESPN's soccer club id (`syntheticEspnSoccerId`). */
    espnSoccerTeamId?: string;
  };
  /**
   * NEO-834: with a player and a team given ids in `league`, also the synced stint (the
   * player on the team, `season` only) and `season` as the one that league's roster night
   * last read, which is the season Remove Sync Links takes back. That record is one row per
   * league on the deployment, so every spec plants the same season. NEO-835: a college
   * league's `season` is its ending year and the stint is `season - 1` to `season`. One league a
   * call: a player linked in two is planted in two calls.
   */
  basketball?: { league: "nba" | "wnba" | "mcbb" | "wcbb"; season: number };
  /**
   * NEO-907: with a player and a team given NHL ids, also the synced stint (the player on the
   * team, `season` only) and `season` (the year it starts) as the one the NHL roster night last
   * read, which is the season Remove Sync Links takes back. That record is one row on the
   * deployment, so every spec plants the same season.
   */
  hockey?: { season: number };
  /**
   * NEO-956: with a team given its ESPN soccer id and a player given exactly one of the two soccer
   * athlete ids, also the synced stint (the player on the team, `season` only) and `season` (the
   * year it starts) as the one that club was last read under, in the men's or the women's pass,
   * which is the year Remove Sync Links takes back for that club. The year is per club, so one
   * player's clubs on two years are two calls. The record is the deployment's and the reset does
   * not clear it: every spec uses club ids of its own.
   */
  soccer?: { season: number };
};

const LINKS_STATUS = /^\[testing-seed-football-links\] /;
const LINKS_DONE = /^\[testing-seed-football-links\] Seeded football links\.$/;
const LINKS_FAILED = /^\[testing-seed-football-links\] (Error: |Missing |Testing mode |\?links=)/;

/**
 * Give a player the spec made its football links, and/or a team its nflverse
 * code, through `/testing/seed-football-links?links=<JSON>` on a second page
 * (the spec's page subscribes to the player, so the links arrive there by
 * themselves); throws with the hop's own words on a refusal.
 */
export async function seedFootballLinks(page: Page, links: FootballLinksSeed): Promise<void> {
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/seed-football-links?links=${encodeURIComponent(JSON.stringify(links))}`, {
      waitUntil: "domcontentloaded",
    });
    const line = control.getByRole("status");
    const done = line.filter({ hasText: LINKS_DONE });
    const failed = line.filter({ hasText: LINKS_FAILED });
    // A second page is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(done.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) {
      throw new Error(`The football links seed refused: ${(await failed.innerText()).replace(LINKS_STATUS, "")}`);
    }
  } finally {
    await control.close();
  }
}

/** The fixture NHL team ids the seed accepts, 900 to 999. */
const NHL_TEAM_ID_FLOOR = 900;
const NHL_TEAM_IDS = 100;
/** How many held ids `seedHockeyLinks` steps over before it gives up. */
const NHL_TEAM_ID_TRIES = 10;
const NHL_TEAM_ID_HELD = /NHL team id is already held by another team/;

/**
 * NEO-907: give a player the spec made his NHL id and a team it made an NHL team id, with the
 * synced stint between them in `season` (see `FootballLinksSeed.hockey`).
 *
 * The seed takes three-digit team ids only (900 to 999), and a team keeps the one it was given, so
 * two runs on one seed can mint the same one. The seed refuses a held id before it writes
 * anything, so this starts from the team name's own id and steps to the next on that refusal;
 * any other refusal throws.
 */
export async function seedHockeyLinks(
  page: Page,
  links: { player: { name: string; nhlPlayerId: string }; teamName: string; season: number },
): Promise<void> {
  const first = fnv1a(links.teamName) % NHL_TEAM_IDS;
  for (let step = 0; step < NHL_TEAM_ID_TRIES; step += 1) {
    const nhlTeamId = String(NHL_TEAM_ID_FLOOR + ((first + step) % NHL_TEAM_IDS));
    try {
      await seedFootballLinks(page, {
        player: links.player,
        team: { name: links.teamName, nhlTeamId },
        hockey: { season: links.season },
      });
      return;
    } catch (e: unknown) {
      if (!(e instanceof Error) || !NHL_TEAM_ID_HELD.test(e.message)) throw e;
    }
  }
  throw new Error(`The football links seed found ${NHL_TEAM_ID_TRIES} NHL team ids in a row already held: re-seed the deployment`);
}
