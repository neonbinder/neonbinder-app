/**
 * NEO-677: plant one MLB sync suggestion on a player or team the spec made
 * through the UI, so Player and Team Management have something to review
 * without the nightly sync (which needs MLB's Stats API).
 *
 * HOW. A spec cannot call a Convex mutation, so this opens the signed-in
 * worker's second page on `/testing/seed-mlb-suggestion?suggestion=<JSON>` (the
 * NEO-677 hop, which calls `api.testing.seedMyTestMlbSuggestion` as that
 * worker), reads its status line and closes it. The spec's own page is never
 * moved: the admin screens subscribe to the suggestions, so the seeded row
 * arrives on the open page by itself.
 *
 * The target is found by EXACT name (a player's name; a team's full name,
 * "<location> <name>"), and exactly one row must answer to it, so the spec
 * mints its names from `env.ATTEMPT_TOKEN`. A repeat call on the same kind and
 * target updates the row rather than adding one. The fixture's MLB person id
 * must be 900000 or higher (the synthetic range).
 *
 * A `managerPlayingOverlap` seed also writes what the nightly would have: the
 * manager stint on the player (NEO-678), or his coach stint with `source: "coach"` (NEO-858).
 *
 * TEARDOWN. A suggestion is settled (approved or dismissed) by the spec that
 * planted it; nothing here deletes one.
 *
 * FIELDS. `seedMlbFields` is the second hop (`/testing/seed-mlb-fields?fields=`,
 * `api.testing.seedMyTestMlbFields`): it plants the NEO-676 fields a suggestion
 * disagrees with, on rows found by the same exact names. Call it BEFORE
 * `seedMlbSuggestion` when a suggestion reads them. An MLB id must be 900000
 * or higher and is shared by every player holding it, so a spec that plants one
 * mints it from its own attempt.
 *
 * Contract helper only: nothing here asserts product behaviour.
 */
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { LAUNCH_GATE } from "./fixtures";

/**
 * A synthetic MLB id (>= 900000, the range the seams accept) for `token`, FNV-1a
 * of it: mint it from `env.ATTEMPT_TOKEN` plus a suffix per id, so no earlier
 * attempt's row holds it.
 */
export function syntheticMlbamId(token: string): number {
  let h = 0x811c9dc5;
  for (const ch of token) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 900_000 + (h % 1_000_000_000);
}

/** `api.testing.seedMyTestMlbSuggestion`'s arguments (convex/testing.ts). */
export type MlbSuggestionSeed =
  | { kind: "teamName"; targetName: string; season: number; mlbName: string; mlbLocation?: string }
  | { kind: "teamParentClub"; targetName: string; season: number; mlbParentTeamName?: string }
  | { kind: "playerName"; targetName: string; season: number; mlbName: string }
  | { kind: "playerBirthDate"; targetName: string; season: number; mlbBirthDate?: string }
  | {
      kind: "playerIdentity";
      targetName: string;
      season: number;
      mlbName: string;
      mlbamId: number;
      mlbBirthDate?: string;
      reason?: "nameTie" | "idHeldTwice" | "holdsOtherId" | "holderOutsideSport";
      otherPlayerNames?: string[];
      /** The club's full name; a `manager` or `coach` question needs it, a `draft` question has none. */
      rosterTeamName?: string;
      /**
       * NEO-678: where MLB's person came from. `manager` = he manages `rosterTeamName` (Link
       * writes a manager stint); `coach` (NEO-858) = he coaches there (Link writes a coach stint);
       * `draft` = a draft pick (Link writes no stint). Absent = a roster.
       */
      source?: "manager" | "coach" | "draft";
    }
  | {
      /**
       * NEO-678: a manager stint written beside a playing stint. `rosterTeamName` is the club he
       * manages in `season`, by full name; the player must already hold a PLAYING stint on it
       * covering `season` (the seed refuses otherwise). The seed adds the one-season manager
       * stint unless he already manages that club that season.
       */
      kind: "managerPlayingOverlap";
      targetName: string;
      season: number;
      rosterTeamName: string;
      /** NEO-858: the stint beside the playing one is a COACH stint. Absent = a manager stint. */
      source?: "coach";
    };

const STATUS = /^\[testing-seed-mlb-suggestion\] /;
const DONE = /^\[testing-seed-mlb-suggestion\] Seeded /;
const FAILED = /^\[testing-seed-mlb-suggestion\] (Error: |Missing |Testing mode |\?suggestion=)/;

/**
 * Plant `seed` and wait for the hop to say it is done; throws with the hop's
 * own words when the seed is refused (no such name, two of them, not admin).
 */
export async function seedMlbSuggestion(page: Page, seed: MlbSuggestionSeed): Promise<void> {
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/seed-mlb-suggestion?suggestion=${encodeURIComponent(JSON.stringify(seed))}`, {
      waitUntil: "domcontentloaded",
    });
    // The hop's one status line (role=status, inside <main>). A second page is
    // a cold app load that waits on the Clerk session: the launch gate (R4).
    const line = control.getByRole("status");
    const done = line.filter({ hasText: DONE });
    const failed = line.filter({ hasText: FAILED });
    await expect(done.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) {
      throw new Error(`The MLB suggestion seed refused (${seed.kind} on ${seed.targetName}): ${(await failed.innerText()).replace(STATUS, "")}`);
    }
    await expect(done).toHaveText(`[testing-seed-mlb-suggestion] Seeded ${seed.kind} on ${seed.targetName}.`);
  } finally {
    await control.close();
  }
}

/** `api.testing.seedMyTestMlbFields`'s arguments (convex/testing.ts); every part is optional. */
export type MlbFieldsSeed = {
  /** By exact player name. `birthYear` is written only when given. `mlbamId` >= 900000. */
  player?: { name: string; birthDate?: string; birthYear?: number; mlbamId?: number };
  /**
   * By exact full name ("Toledo Mud Hens"). `parentClubs` (each parent by its exact full name)
   * replaces the list and is written only when given; `mlbamId` (>= 900000, NEO-701) is the
   * team's MLB club id, so a spec may plant just the id.
   */
  team?: {
    name: string;
    parentClubs?: { parentTeamName: string; fromYear: number; toYear?: number }[];
    mlbamId?: number;
  };
  /**
   * By exact league name; each field is written only when given. `minorLeagueClasses` is set
   * once, on a league with none. `splitSeason` (NEO-1099) makes a set in that league title its
   * year "2026-27": only on a league the spec made, never the NBA's or NHL's (every shard's).
   */
  league?: {
    name: string;
    splitSeason?: boolean;
    minorLeagueClasses?: {
      class: "aaa" | "aa" | "high-a" | "single-a" | "short-season-a" | "rookie-advanced" | "rookie";
      fromYear: number;
      toYear?: number;
    }[];
  };
};

const FIELDS_STATUS = /^\[testing-seed-mlb-fields\] /;
const FIELDS_DONE = /^\[testing-seed-mlb-fields\] Seeded MLB fields\.$/;
const FIELDS_FAILED = /^\[testing-seed-mlb-fields\] (Error: |Missing |Testing mode |\?fields=)/;

/**
 * Plant the NEO-676 fields and wait for the hop to say it is done; throws with
 * the hop's own words when the seed is refused (no such name, two of them, a
 * bad date, an id below 900000, not admin). Nothing is written on a refusal.
 */
export async function seedMlbFields(page: Page, seed: MlbFieldsSeed): Promise<void> {
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/seed-mlb-fields?fields=${encodeURIComponent(JSON.stringify(seed))}`, {
      waitUntil: "domcontentloaded",
    });
    const line = control.getByRole("status");
    const done = line.filter({ hasText: FIELDS_DONE });
    const failed = line.filter({ hasText: FIELDS_FAILED });
    await expect(done.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) {
      throw new Error(`The MLB fields seed refused: ${(await failed.innerText()).replace(FIELDS_STATUS, "")}`);
    }
  } finally {
    await control.close();
  }
}
