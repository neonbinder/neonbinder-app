/**
 * NEO-856 — Admin -> Caption Words: the abbreviations, player short names and droppable words the
 * sticker caption generator reads.
 *
 * The table is GLOBAL: one list for the whole deployment, at most 200 rows, with other workers'
 * rows coming and going in it. So a spec only ever names its own rows (every word and player holds
 * its ATTEMPT_TOKEN), never says a list is empty or counts all of it, and runs inside
 * `withCaptionWordCleanup`, which takes its rows out pass or fail.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { LAUNCH_GATE, test } from "./fixtures";
import { escapeRe } from "./set-builder";

export type CaptionWordSection = "Abbreviations" | "Player Short Names" | "Droppable Words";

/** One of the screen's three lists, with its Add form. On screen only once the words have loaded. */
export function captionSection(page: Page, section: CaptionWordSection): Locator {
  return page.getByRole("region", { name: section, exact: true });
}

/**
 * The row whose buttons say `subject`: an abbreviation's name, a player's name, or
 * "droppable <word>". Closed rows only (an open one has "Save <subject>", not "Edit <subject>").
 */
export function captionRow(page: Page, section: CaptionWordSection, subject: string): Locator {
  return captionSection(page, section)
    .getByRole("list", { name: section, exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: `Edit ${subject}`, exact: true }) });
}

/** A refusal, in the section whose form or row it was made for. */
export function captionRefusal(page: Page, section: CaptionWordSection, message: string): Locator {
  return captionSection(page, section).getByRole("alert").filter({ hasText: message });
}

/** From any admin screen: the "Caption Words" tab, with the three lists loaded. */
export async function openCaptionWordsTab(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Admin sections" })
    .getByRole("link", { name: "Caption Words", exact: true })
    .click();
  await expect(captionSection(page, "Abbreviations")).toBeVisible();
}

/** Add `name` -> `short`, ending with its row in the list. */
export async function addAbbreviation(page: Page, name: string, short: string): Promise<void> {
  const section = captionSection(page, "Abbreviations");
  await section.getByRole("textbox", { name: "Word to shorten", exact: true }).fill(name);
  const shortField = section.getByRole("textbox", { name: "Shortened to", exact: true });
  await shortField.fill(short);
  await shortField.press("Enter");
  await expect(captionRow(page, "Abbreviations", name).getByText(short, { exact: true })).toBeVisible();
}

/** Pick `player` (already on file, under a name nobody else has) in the Add form, ready for a short name. */
export async function pickCaptionPlayer(page: Page, player: string): Promise<Locator> {
  const section = captionSection(page, "Player Short Names");
  await section.getByRole("combobox", { name: "Find a player", exact: true }).fill(player);
  await page.getByRole("option", { name: player, exact: true }).click();
  const short = section.getByRole("textbox", { name: `Short name for ${player}`, exact: true });
  await expect(short, "the pick moves focus on to the short name").toBeFocused();
  return short;
}

/** Add `short` for `player`, ending with the row in the list. */
export async function addPlayerShortName(page: Page, player: string, short: string): Promise<void> {
  const field = await pickCaptionPlayer(page, player);
  await field.fill(short);
  await field.press("Enter");
  await expect(captionRow(page, "Player Short Names", player).getByText(short, { exact: true })).toBeVisible();
}

/** Add the droppable word `word`, ending with its row in the list. */
export async function addDroppableWord(page: Page, word: string): Promise<void> {
  const field = captionSection(page, "Droppable Words").getByRole("textbox", { name: "Word to drop", exact: true });
  await field.fill(word);
  await field.press("Enter");
  await expect(captionRow(page, "Droppable Words", `droppable ${word}`)).toBeVisible();
}

/** Most rows one attempt adds; a runaway guard. */
const MAX_OWN_ROWS = 10;

/** Take out every row whose name holds `token`, in all three lists. Loads the screen itself. */
async function removeOwnCaptionWords(page: Page, token: string): Promise<void> {
  await page.goto("/admin/caption-words");
  await expect(captionSection(page, "Abbreviations")).toBeVisible({ timeout: LAUNCH_GATE });
  // Not a longer token that starts with this one.
  const own = page.getByRole("button", { name: new RegExp(`^Remove .*${escapeRe(token)}(?!\\d)`) });
  for (let i = 0; i < MAX_OWN_ROWS; i++) {
    const left = await own.count();
    if (left === 0) break;
    await own.first().click();
    await expect(own).toHaveCount(left - 1);
  }
  await expect(own, "this attempt's caption words are gone").toHaveCount(0);
}

/**
 * Run `body`, then remove this attempt's rows whether it passed or not (R7). The body's own error is
 * the one reported; a cleanup that fails after it is an annotation, and one that fails alone is the error.
 */
export async function withCaptionWordCleanup(page: Page, token: string, body: () => Promise<void>): Promise<void> {
  let passed = false;
  try {
    await body();
    passed = true;
  } finally {
    try {
      await removeOwnCaptionWords(page, token);
    } catch (e) {
      if (passed) throw e;
      test.info().annotations.push({ type: "cleanup", description: String(e) });
    }
  }
}
