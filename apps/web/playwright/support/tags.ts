/**
 * NEO-743, NEO-915: Catalog -> Tags, what each card tag means. A tag on the list, in capitals at the
 * end of a name, comes off the name and is stored on the card ("Jacoby Dale HC / TA" is Jacoby Dale,
 * tagged HC and TA). A tag has an optional chip (a toggle in the card's drawer, and in its title)
 * and an optional name (a line in its description); with neither it is left out of listings.
 *
 * The list is GLOBAL: one for the whole deployment, read by every name any worker's spec fetches,
 * pastes or types. So a spec adds only its own tags (`ownTag`), gives them only its own chips
 * (`ownChip`), and forgets only those. It never edits or forgets a starting tag (HC, TA, LL...:
 * another worker's card may be reading one right now), never puts a starting tag's chip on its own
 * tag (the two names would share one toggle in every worker's drawers), never counts the list, and
 * runs inside `withTagCleanup`, which takes its tags out pass or fail (SET-REGISTRY.md, "Tags").
 */
import { expect, type Locator, type Page } from "@playwright/test";
import type { FlowEnv } from "./env";
import { expectAccessible, LAUNCH_GATE, test } from "./fixtures";
import { escapeRe } from "./set-builder";

const A = "A".charCodeAt(0);

/** The first letter of this attempt's first and second tag and chip. */
const NTH = ["Z", "Y"] as const;

/** The worker's letter (it keeps two shards apart), then the attempt's random number as four letters. */
function ownLetters(env: FlowEnv): { worker: string; random: string } {
  let n = Number(env.ATTEMPT_ID.split("-").at(-1));
  let random = "";
  for (let i = 0; i < 4; i++) {
    random = String.fromCharCode(A + (n % 26)) + random;
    n = Math.floor(n / 26);
  }
  return { worker: String.fromCharCode(A + (Number(env.WORKER_INDEX) % 26)), random };
}

/**
 * This attempt's own tag: six capitals, `Z` (the second one, `nth` 1, `Y`), the worker's letter and
 * four random ones. Only capitals come off a name, so ATTEMPT_TOKEN (it holds digits) cannot be one.
 * A worker runs one spec at a time and each forgets its tags.
 */
export function ownTag(env: FlowEnv, nth: 0 | 1 = 0): string {
  const { worker, random } = ownLetters(env);
  const tag = `${NTH[nth]}${worker}${random}`;
  expect(tag, "six capitals").toMatch(/^[A-Z]{6}$/);
  return tag;
}

/**
 * This attempt's own chip: four capitals, the most a chip holds, that no starting tag, NeonBinder
 * chip or other worker uses. Never a whole word of `ownTag`, so each can be looked for on its own.
 */
export function ownChip(env: FlowEnv, nth: 0 | 1 = 0): string {
  const { worker, random } = ownLetters(env);
  const chip = `${NTH[nth]}${worker}${random.slice(-2)}`;
  expect(chip, "four capitals").toMatch(/^[A-Z]{4}$/);
  return chip;
}

/** The list of tags. On screen only once they have loaded; the starting tags are always on it. */
export function tagsList(page: Page): Locator {
  return page.getByRole("list", { name: "Tags", exact: true });
}

/** One tag's row, by its pill (the row's buttons change while it is being edited). */
export function tagRow(page: Page, tag: string): Locator {
  return tagsList(page)
    .getByRole("listitem")
    .filter({ has: page.getByText(tag, { exact: true }) });
}

/**
 * What a tag's row says it does, whole: "LL · League Leaders", "No chip · League Leaders",
 * "LL · No name", or "Dropped from listings" with neither.
 */
export function tagSays(page: Page, tag: string, words: string): Locator {
  return tagRow(page, tag).getByText(words, { exact: true });
}

/** With neither chip nor name, what a tag's row says. */
export const LEFT_OUT = "Dropped from listings";

/** The "Chip for tag X" field, in a tag's row being edited or in the walk's "Card tag" tile. */
export function chipField(within: Locator, tag: string): Locator {
  return within.getByRole("combobox", { name: `Chip for tag ${tag}`, exact: true });
}

/** The "Name for tag X" field beside it. */
export function nameField(within: Locator, tag: string): Locator {
  return within.getByRole("textbox", { name: `Name for tag ${tag}`, exact: true });
}

/** "Save tag X", usable, in the same two places. */
export function saveTagButton(within: Locator, tag: string): Locator {
  return within.getByRole("button", { name: `Save tag ${tag}`, exact: true, disabled: false });
}

/** The "Tag to add" field above the list. */
export function tagField(page: Page): Locator {
  return page.getByRole("textbox", { name: "Tag to add", exact: true });
}

/** The screen's sr-only line, whole ("Added X." / "Saved X." / "X is now dropped from listings." / "Forgot X."). */
export function tagNotice(page: Page, text: string): Locator {
  return page.getByRole("status").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) });
}

/** From any Catalog screen: the "Tags" tab, with the list loaded. */
export async function openTagsTab(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Catalog sections" })
    .getByRole("link", { name: "Tags", exact: true })
    .click();
  await expect(tagsList(page)).toBeVisible();
}

/** Add `tag`, typed as given, ending with it on the list in upper case, left out of listings. */
export async function addTag(page: Page, tag: string): Promise<void> {
  await tagField(page).fill(tag);
  await page.getByRole("button", { name: "Add tag", exact: true }).click();
  await expect(tagSays(page, tag.toUpperCase(), LEFT_OUT)).toBeVisible();
}

/** Open `tag`'s row for editing. EXIT its Chip field has focus. */
export async function openTagEdit(page: Page, tag: string): Promise<void> {
  await tagRow(page, tag).getByRole("button", { name: `Edit tag ${tag}`, exact: true, disabled: false }).click();
  await expect(chipField(tagRow(page, tag), tag)).toBeFocused();
}

/**
 * Give `tag` this chip and this name, in one Save; "" clears one. Both fields are written whatever
 * they held. EXIT the row reads what was saved.
 */
export async function setTag(page: Page, tag: string, { chip, name }: { chip: string; name: string }): Promise<void> {
  const row = tagRow(page, tag);
  await openTagEdit(page, tag);
  await chipField(row, tag).fill(chip);
  await nameField(row, tag).fill(name);
  await saveTagButton(row, tag).click();
  await expect(chipField(row, tag), "a save closes the fields").toHaveCount(0);
  const words = chip || name ? `${chip || "No chip"} · ${name || "No name"}` : LEFT_OUT;
  await expect(tagSays(page, tag, words)).toBeVisible();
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

/** A card drawer's toggle for a chip ("Subset attributes": MGR, then every chip on the Tags list). */
export function subsetChip(drawer: Locator, chip: string): Locator {
  return drawer.getByRole("group", { name: "Subset attributes", exact: true }).getByRole("button", { name: `Toggle ${chip}`, exact: true });
}

/**
 * A card drawer's read-only pill for a tag with no chip (a tag with one is that chip's toggle,
 * `subsetChip`, and has no pill). It reads "HC · Head Coach" when named, and
 * "HC (dropped from listings)" with neither.
 */
export function cardTagPill(drawer: Locator, tag: string): Locator {
  return drawer.getByRole("group", { name: "Card attributes", exact: true }).getByText(new RegExp(`^${escapeRe(tag)}\\b`));
}

/** Forget each of `tags` (the attempt's own) that is listed. Loads the screen itself. */
async function forgetOwnTags(page: Page, tags: readonly string[]): Promise<void> {
  await page.goto("/catalog/tags");
  // The tags arrive in one read, so once the list shows, a tag that is on file is in it.
  await expect(tagsList(page)).toBeVisible({ timeout: LAUNCH_GATE });
  for (const tag of tags) {
    if ((await tagRow(page, tag).count()) > 0) await forgetTag(page, tag);
    await expect(tagRow(page, tag), `${tag} is off the list`).toHaveCount(0);
  }
  await expect(tagRow(page, "HC"), "the starting tags stand").toBeVisible();
}

/**
 * Run `body`, then forget `tags` whether it passed or not (R7). The body's own error is the one
 * reported; a cleanup that fails after it is an annotation, and one that fails alone is the error.
 */
export async function withTagCleanup(page: Page, tags: readonly string[], body: () => Promise<void>): Promise<void> {
  let passed = false;
  try {
    await body();
    passed = true;
  } finally {
    const failure = await forgetOwnTags(page, tags).then(
      () => undefined,
      (e: unknown) => ({ e }),
    );
    if (failure) test.info().annotations.push({ type: "cleanup", description: String(failure.e) });
    if (passed && failure) throw failure.e;
  }
}
