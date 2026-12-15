/**
 * NEO-771: plant one nflverse (football sync) suggestion (NEO-772: or, with
 * `syncSource: "cfbd"`, the college nightly's; NEO-827: with `syncSource:
 * "npb"`, the npb.jp nightly's, a baseball source on the same hop) on a player the spec
 * made through the UI, the football twin of `seedMlbSuggestion`
 * (`support/mlb-suggestions.ts`), so Player Management has an nflverse
 * question to review without fetching nflverse.
 *
 * HOW. A spec cannot call a Convex mutation, so this opens the signed-in
 * worker's second page on `/testing/seed-football-suggestion?suggestion=<JSON>`
 * (the NEO-771 hop, which calls `api.testing.seedMyTestFootballSuggestion` as
 * that worker), reads its status line and closes it. The spec's own page is
 * never moved: the admin screen subscribes to the suggestions, so the seeded
 * row arrives on the open page by itself.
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
  /** NEO-772: the college nightly's row instead of nflverse's (absent = nflverse); NEO-827: "npb", the npb.jp nightly's. */
  syncSource?: "cfbd" | "npb";
  /** `syncSource: "npb"`, `playerIdentity`: eight digits starting "99" (`syntheticNpbPlayerId`); no weeks, no coach. */
  npbPlayerId?: string;
  /** `syncSource: "cfbd"`, `playerIdentity`, a roster person: decimal text, 9000000 or more (`syntheticCfbdId`). */
  cfbdAthleteId?: string;
  /** `syncSource: "cfbd"`, `playerIdentity`, a head coach: decimal text, 9000000 or more; pair with `source: "manager"`. */
  cfbdCoachId?: string;
};

const STATUS = /^\[testing-seed-football-suggestion\] /;
const DONE = /^\[testing-seed-football-suggestion\] Seeded /;
const FAILED = /^\[testing-seed-football-suggestion\] (Error: |Missing |Testing mode |\?suggestion=)/;

/**
 * Plant `seed` and wait for the hop to say it is done; throws with the hop's
 * own words when the seed is refused (no such name, two of them, a gsis id
 * outside the fixture range, not admin).
 */
export async function seedFootballSuggestion(page: Page, seed: FootballSuggestionSeed): Promise<void> {
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/seed-football-suggestion?suggestion=${encodeURIComponent(JSON.stringify(seed))}`, {
      waitUntil: "domcontentloaded",
    });
    // The hop's one status line. A second page is a cold app load that waits
    // on the Clerk session: the launch gate (R4).
    const line = control.getByRole("status");
    const done = line.filter({ hasText: DONE });
    const failed = line.filter({ hasText: FAILED });
    await expect(done.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) {
      throw new Error(
        `The football suggestion seed refused (${seed.kind} on ${seed.targetName}): ${(await failed.innerText()).replace(STATUS, "")}`,
      );
    }
    await expect(done).toHaveText(`[testing-seed-football-suggestion] Seeded ${seed.kind} on ${seed.targetName}.`);
  } finally {
    await control.close();
  }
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
  };
  /**
   * A team by exact full name, given an nflverse team code starting "ZZ" and/or (NEO-772) a CFBD
   * team id of 9000000 or more and/or (NEO-827) an npb.jp team code, seven digits starting "99"
   * (`syntheticNpbTeamCode`).
   */
  team?: { name: string; nflverseTeam?: string; cfbdTeamId?: number; npbTeamCode?: string };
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
