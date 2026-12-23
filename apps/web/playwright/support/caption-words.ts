/**
 * NEO-856 — what the sticker caption generator reads: Catalog -> Caption Words (abbreviations and
 * droppable words), and the "Short caption name" on a player's own record (/catalog/players).
 *
 * The table is GLOBAL: one list for the whole deployment, at most 200 rows, with other workers'
 * rows coming and going in it. So a spec only ever names its own rows (every word holds its
 * ATTEMPT_TOKEN), never says a list is empty or counts all of it, and runs inside
 * `withCaptionWordCleanup`, which takes its rows out pass or fail. A player's short name is set
 * only on a player the spec made, and the same cleanup clears it.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { LAUNCH_GATE, test } from "./fixtures";
import { expectPlayersLoaded, playersCounter } from "./players";
import { escapeRe } from "./set-builder";

export type CaptionWordSection = "Abbreviations" | "Droppable Words";

/** One of the screen's two lists, with its Add form. On screen only once the words have loaded. */
export function captionSection(page: Page, section: CaptionWordSection): Locator {
  return page.getByRole("region", { name: section, exact: true });
}

/**
 * The row whose buttons say `subject`: an abbreviation's name, or "droppable <word>". Closed rows
 * only (an open one has "Save <subject>", not "Edit <subject>").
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

/** From any Catalog screen: the "Caption Words" tab, with the two lists loaded. */
export async function openCaptionWordsTab(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Catalog sections" })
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

/** Add the droppable word `word`, ending with its row in the list. */
export async function addDroppableWord(page: Page, word: string): Promise<void> {
  const field = captionSection(page, "Droppable Words").getByRole("textbox", { name: "Word to drop", exact: true });
  await field.fill(word);
  await field.press("Enter");
  await expect(captionRow(page, "Droppable Words", `droppable ${word}`)).toBeVisible();
}

/** The open player's "Short caption name" (/catalog/players, his edit panel). */
export function shortCaptionNameField(page: Page): Locator {
  return page.getByRole("textbox", { name: "Short caption name", exact: true });
}

/**
 * On /catalog/players (loaded): open `name`, false when he is not on file. The search answers to any
 * word of a name, so the filter is his last one, which holds the attempt's token: one row or none.
 */
async function openPlayerIfOnFile(page: Page, name: string): Promise<boolean> {
  await page.getByRole("textbox", { name: "Filter players" }).fill(name.split(" ").at(-1) ?? name);
  const one = playersCounter(page, "1 match");
  await expect(one.or(playersCounter(page, "0 matches"))).toBeVisible();
  if (!(await one.isVisible())) return false;
  await page.getByRole("button", { name }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(shortCaptionNameField(page)).toBeVisible();
  return true;
}

/** Load /catalog/players and open `name`'s panel: what it shows is what is stored, not a draft. */
export async function openPlayerRecord(page: Page, name: string): Promise<void> {
  await page.goto("/catalog/players");
  await expectPlayersLoaded(page, LAUNCH_GATE);
  expect(await openPlayerIfOnFile(page, name), `${name} is on file`).toBe(true);
}

/** In `name`'s open panel: save `short` as his short caption name ("" clears it). */
export async function saveShortCaptionName(page: Page, name: string, short: string): Promise<void> {
  await shortCaptionNameField(page).fill(short);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: `Saved ${name}.` })).toBeVisible();
}

/** Clear `name`'s short caption name if he was made and still has one. Loads the screen itself. */
async function clearShortCaptionName(page: Page, name: string): Promise<void> {
  await page.goto("/catalog/players");
  await expectPlayersLoaded(page, LAUNCH_GATE);
  if (!(await openPlayerIfOnFile(page, name))) return;
  // The panel mounts with the stored value in the field, so it can be read at once.
  if ((await shortCaptionNameField(page).inputValue()) !== "") await saveShortCaptionName(page, name, "");
  await expect(shortCaptionNameField(page)).toHaveValue("");
}

/** Most rows one attempt adds; a runaway guard. */
const MAX_OWN_ROWS = 10;

/** Take out every row whose name holds `token`, in both lists. Loads the screen itself. */
async function removeOwnCaptionWords(page: Page, token: string): Promise<void> {
  await page.goto("/catalog/caption-words");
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
 * Run `body`, then remove this attempt's rows, and the short caption name of `player` when one is
 * given (a player this attempt makes), whether it passed or not (R7). The body's own error is the
 * one reported; a cleanup that fails after it is an annotation, and one that fails alone is the error.
 */
export async function withCaptionWordCleanup(
  page: Page,
  token: string,
  body: () => Promise<void>,
  { player }: { player?: string } = {},
): Promise<void> {
  let passed = false;
  try {
    await body();
    passed = true;
  } finally {
    // Each step on its own, so one that fails leaves the other done.
    const failures: unknown[] = [];
    await removeOwnCaptionWords(page, token).catch((e) => failures.push(e));
    if (player !== undefined) await clearShortCaptionName(page, player).catch((e) => failures.push(e));
    for (const e of failures) test.info().annotations.push({ type: "cleanup", description: String(e) });
    if (passed && failures.length > 0) throw failures[0];
  }
}
