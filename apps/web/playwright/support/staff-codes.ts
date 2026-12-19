/**
 * NEO-915: Admin -> Staff Codes, the codes that come off the end of a name before it is matched.
 *
 * The table is GLOBAL: one list for the whole deployment, read by every name any worker's spec
 * fetches, pastes or types. So a spec adds one code, its own (`ownStaffCode`), and removes only
 * that one; it never removes a starting code (HC, TA, PC...: another worker's name may be losing
 * one right now), never counts the list, and runs inside `withStaffCodeCleanup`, which takes its
 * code out pass or fail (SET-REGISTRY.md, "Staff codes").
 */
import { expect, type Locator, type Page } from "@playwright/test";
import type { FlowEnv } from "./env";
import { LAUNCH_GATE, test } from "./fixtures";
import { escapeRe } from "./set-builder";

const A = "A".charCodeAt(0);

/**
 * This attempt's own code: six capitals, `Z`, the worker's letter, then the attempt's random number
 * as four letters. A code is 2 to 6 letters with no digits, so ATTEMPT_TOKEN cannot be one. The
 * worker's letter keeps two shards apart; a worker runs one spec at a time and each removes its code.
 */
export function ownStaffCode(env: FlowEnv): string {
  let n = Number(env.ATTEMPT_ID.split("-").at(-1));
  let random = "";
  for (let i = 0; i < 4; i++) {
    random = String.fromCharCode(A + (n % 26)) + random;
    n = Math.floor(n / 26);
  }
  const code = `Z${String.fromCharCode(A + (Number(env.WORKER_INDEX) % 26))}${random}`;
  expect(code, "a staff code is at most six capitals").toMatch(/^[A-Z]{6}$/);
  return code;
}

/** The list of codes. On screen only once they have loaded. */
export function staffCodeList(page: Page): Locator {
  return page.getByRole("list", { name: "Staff codes", exact: true });
}

/** A listed code's Remove button; exact, because "Remove SC" also starts "Remove SCO". */
export function removeStaffCodeButton(page: Page, code: string): Locator {
  return staffCodeList(page).getByRole("button", { name: `Remove ${code}`, exact: true });
}

export function staffCodeField(page: Page): Locator {
  return page.getByRole("textbox", { name: "Staff code to add", exact: true });
}

/** The screen's sr-only line, whole ("Added X." / "Removed X."). */
export function staffCodeNotice(page: Page, text: string): Locator {
  return page.getByRole("status").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) });
}

/** From any admin screen: the "Staff Codes" tab, with the list loaded. */
export async function openStaffCodesTab(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Admin sections" })
    .getByRole("link", { name: "Staff Codes", exact: true })
    .click();
  await expect(staffCodeList(page)).toBeVisible();
}

/** Add `code`, typed as given, ending with it in the list in upper case. */
export async function addStaffCode(page: Page, code: string): Promise<void> {
  await staffCodeField(page).fill(code);
  await page.getByRole("button", { name: "Add staff code", exact: true }).click();
  await expect(removeStaffCodeButton(page, code.toUpperCase())).toBeVisible();
}

/** Remove `code` (the attempt's own) if it is listed. Loads the screen itself. */
async function removeOwnStaffCode(page: Page, code: string): Promise<void> {
  await page.goto("/admin/staff-codes");
  // The codes arrive in one read, so once the list shows, a code that is on file is in it.
  await expect(staffCodeList(page)).toBeVisible({ timeout: LAUNCH_GATE });
  const remove = removeStaffCodeButton(page, code);
  if (await remove.isVisible()) await remove.click();
  await expect(remove, `${code} is off the list`).toHaveCount(0);
  await expect(removeStaffCodeButton(page, "HC"), "the starting codes stand").toBeVisible();
}

/**
 * Run `body`, then remove `code` whether it passed or not (R7). The body's own error is the one
 * reported; a cleanup that fails after it is an annotation, and one that fails alone is the error.
 */
export async function withStaffCodeCleanup(page: Page, code: string, body: () => Promise<void>): Promise<void> {
  let passed = false;
  try {
    await body();
    passed = true;
  } finally {
    const failure = await removeOwnStaffCode(page, code).then(
      () => undefined,
      (e: unknown) => ({ e }),
    );
    if (failure) test.info().annotations.push({ type: "cleanup", description: String(failure.e) });
    if (passed && failure) throw failure.e;
  }
}
