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
 * TEARDOWN. A suggestion is settled (approved or dismissed) by the spec that
 * planted it; nothing here deletes one.
 *
 * Contract helper only: nothing here asserts product behaviour.
 */
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { LAUNCH_GATE } from "./fixtures";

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
      reason?: "nameTie" | "idHeldTwice" | "holdsOtherId";
      otherPlayerNames?: string[];
      rosterTeamName?: string;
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
