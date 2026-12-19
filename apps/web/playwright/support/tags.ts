/**
 * NEO-743, NEO-915: Admin -> Tags, what each card tag means. A tag on the list, in capitals at the
 * end of a name, comes off the name and is stored on the card ("Jacoby Dale HC / TA" is Jacoby Dale,
 * tagged HC and TA).
 *
 * The list is GLOBAL: one for the whole deployment, read by every name any worker's spec fetches,
 * pastes or types. So a spec adds one tag, its own (`ownTag`), and forgets only that one; it never
 * names, matches or forgets a starting tag (HC, TA, PC...: another worker's name may be losing one
 * right now), never counts the list, and runs inside `withTagCleanup`, which takes its tag out pass
 * or fail (SET-REGISTRY.md, "Tags").
 */
import { expect, type Locator, type Page } from "@playwright/test";
import type { FlowEnv } from "./env";
import { expectAccessible, LAUNCH_GATE, test } from "./fixtures";
import { escapeRe } from "./set-builder";

const A = "A".charCodeAt(0);

/**
 * This attempt's own tag: six capitals, `Z`, the worker's letter, then the attempt's random number
 * as four letters. Only capitals come off a name, so ATTEMPT_TOKEN (it holds digits) cannot be one.
 * The worker's letter keeps two shards apart; a worker runs one spec at a time and each forgets its tag.
 */
export function ownTag(env: FlowEnv): string {
  let n = Number(env.ATTEMPT_ID.split("-").at(-1));
  let random = "";
  for (let i = 0; i < 4; i++) {
    random = String.fromCharCode(A + (n % 26)) + random;
    n = Math.floor(n / 26);
  }
  const tag = `Z${String.fromCharCode(A + (Number(env.WORKER_INDEX) % 26))}${random}`;
  expect(tag, "six capitals").toMatch(/^[A-Z]{6}$/);
  return tag;
}

/** The list of tags. On screen only once they have loaded; the starting tags are always on it. */
export function tagsList(page: Page): Locator {
  return page.getByRole("list", { name: "Tags", exact: true });
}

/** One tag's row, by its pill (the row's buttons change while it is being named). */
export function tagRow(page: Page, tag: string): Locator {
  return tagsList(page)
    .getByRole("listitem")
    .filter({ has: page.getByText(tag, { exact: true }) });
}

export function tagField(page: Page): Locator {
  return page.getByRole("textbox", { name: "Tag to add", exact: true });
}

/** The screen's sr-only line, whole ("Added X." / "Named X: Y." / "Forgot X."). */
export function tagNotice(page: Page, text: string): Locator {
  return page.getByRole("status").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) });
}

/** From any admin screen: the "Tags" tab, with the list loaded. */
export async function openTagsTab(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Admin sections" })
    .getByRole("link", { name: "Tags", exact: true })
    .click();
  await expect(tagsList(page)).toBeVisible();
}

/** Add `tag`, typed as given, ending with it on the list in upper case, left out of listings. */
export async function addTag(page: Page, tag: string): Promise<void> {
  await tagField(page).fill(tag);
  await page.getByRole("button", { name: "Add tag", exact: true }).click();
  await expect(tagRow(page, tag.toUpperCase()).getByText("Dropped from listings", { exact: true })).toBeVisible();
}

/** Forget `tag` through its confirm dialog. EXIT the row is gone. */
export async function forgetTag(page: Page, tag: string, axeLabel?: string): Promise<void> {
  await tagRow(page, tag).getByRole("button", { name: `Forget tag ${tag}`, exact: true, disabled: false }).click();
  const dialog = page.getByRole("dialog", { name: `Forget ${tag}?`, exact: true });
  await expect(dialog).toBeVisible();
  if (axeLabel) await expectAccessible(page, { label: axeLabel });
  await dialog.getByRole("button", { name: "Yes, ask again", exact: true, disabled: false }).click();
  await expect(dialog).toBeHidden();
  await expect(tagRow(page, tag), `${tag} is forgotten`).toHaveCount(0);
}

/** A card drawer's read-only pill for a tag (its text, then " (dropped from listings)" when dropped). */
export function cardTagPill(drawer: Locator, tag: string): Locator {
  return drawer.getByRole("group", { name: "Card attributes", exact: true }).getByText(new RegExp(`^${escapeRe(tag)}\\b`));
}

/** Forget `tag` (the attempt's own) if it is listed. Loads the screen itself. */
async function forgetOwnTag(page: Page, tag: string): Promise<void> {
  await page.goto("/admin/tags");
  // The tags arrive in one read, so once the list shows, a tag that is on file is in it.
  await expect(tagsList(page)).toBeVisible({ timeout: LAUNCH_GATE });
  if ((await tagRow(page, tag).count()) > 0) await forgetTag(page, tag);
  await expect(tagRow(page, tag), `${tag} is off the list`).toHaveCount(0);
  await expect(tagRow(page, "HC"), "the starting tags stand").toBeVisible();
}

/**
 * Run `body`, then forget `tag` whether it passed or not (R7). The body's own error is the one
 * reported; a cleanup that fails after it is an annotation, and one that fails alone is the error.
 */
export async function withTagCleanup(page: Page, tag: string, body: () => Promise<void>): Promise<void> {
  let passed = false;
  try {
    await body();
    passed = true;
  } finally {
    const failure = await forgetOwnTag(page, tag).then(
      () => undefined,
      (e: unknown) => ({ e }),
    );
    if (failure) test.info().annotations.push({ type: "cleanup", description: String(failure.e) });
    if (passed && failure) throw failure.e;
  }
}
