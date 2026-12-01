/**
 * NEO-356: what the light and dark themes look like, as a user sees them.
 *
 * A spec proves a mode by what is painted, never by the root attribute: the
 * page colour (the header banner sits on it) and the colour of a heading. The
 * values are the `surface` and `ink` roles of app/theme.css (mirrored in
 * src/theme/tokens.ts); change them together.
 *
 * The suite runs as a dark-OS user (playwright.config.ts pins
 * `colorScheme: "dark"`). Only the theme specs and `expectAccessible` (which
 * checks every screen in both modes, support/a11y.ts) call `page.emulateMedia`
 * or change the saved theme, and each leaves the OS dark again.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { escapeRe } from "./set-builder";

export type Look = "light" | "dark";

const LOOKS: Record<Look, { page: string; ink: string }> = {
  dark: { page: "rgb(10, 10, 10)", ink: "rgb(255, 255, 255)" },
  light: { page: "rgb(247, 248, 252)", ink: "rgb(24, 18, 43)" },
};

/** The page is painted in `look`: the colour behind the header banner. */
export async function expectPageLook(page: Page, look: Look): Promise<void> {
  await expect(page.getByRole("banner")).toHaveCSS("background-color", LOOKS[look].page);
}

/** The page colour AND one heading drawn in the primary ink colour are `look`. */
export async function expectLook(page: Page, look: Look, heading: Locator): Promise<void> {
  await expectPageLook(page, look);
  await expect(heading).toHaveCSS("color", LOOKS[look].ink);
}

/**
 * Whether the page has a banner at all. `includeHidden`: a modal dialog marks
 * everything behind it aria-hidden, and the page behind it is still the page.
 * A few pages have none (the public profile and sale pages are a dark
 * standalone design with no header), so the mode cannot be read there.
 */
export async function pageHasBanner(page: Page): Promise<boolean> {
  return (await page.getByRole("banner", { includeHidden: true }).count()) > 0;
}

/**
 * Does the page paint `look` once the browser settles? Resolves true as soon
 * as it does (an instant answer on a page that follows the OS) and false when
 * `timeout` passes without it, meaning the page is pinned to the other mode
 * (a ForceDark route, the demo toggle's override, an explicit saved theme).
 * It never throws; a page with no banner to read answers false.
 *
 * Painted colour, not the root attribute, is the proof, so a page scoped to
 * one mode inside a root that flipped (the public profile) reads as pinned,
 * which is what the user sees.
 */
export async function paintsLook(page: Page, look: Look, timeout = 7_000): Promise<boolean> {
  try {
    await expect(page.getByRole("banner", { includeHidden: true }).first()).toHaveCSS(
      "background-color",
      LOOKS[look].page,
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * NEO-606: a field over its length cap is marked as a whole, in the app's
 * error pink: the field's edge, and the note under it that says why. Both are
 * the `neon-pink-text` role (app/theme.css), read in the dark mode the suite
 * is pinned to. The pink IS the feature here, so it is read as painted; the
 * note's words and the field's `aria-invalid` (a blocking title) are the spec's
 * own asserts.
 */
const OVER_CAP_PINK = "rgb(255, 64, 163)";

/** `field` wears the over-cap pink edge, and `note` (what it says about the length) the same pink ink. */
export async function expectOverCapLook(field: Locator, note: Locator): Promise<void> {
  await expect(field).toHaveCSS("border-top-color", OVER_CAP_PINK);
  await expect(note).toHaveCSS("color", OVER_CAP_PINK);
}

/** `field` no longer wears the over-cap pink edge. Pair it with a positive assert (GUIDE R2). */
export async function expectNoOverCapLook(field: Locator): Promise<void> {
  await expect(field).not.toHaveCSS("border-top-color", OVER_CAP_PINK);
}

/**
 * NEO-712: the `neon-pink` role (#ff2e9a) at half strength (`bg-neon-pink/50`,
 * a `color-mix` in oklab, so Chromium reports it in oklab), painted behind the
 * characters past a box's cap. Read as painted, like the pink above; the role
 * is the same in both modes.
 */
const OVER_LIMIT_TAIL_PINK = "oklab(0.667657 0.249618 -0.0184051 / 0.5)";

/**
 * The characters a user sees highlighted past the cap, inside `scope` (the
 * tile that holds the box). The box cannot paint part of its own text, so a
 * mirror behind it carries them, `aria-hidden` paint with no role: what a
 * sighted user perceives is exactly these characters on pink, so they are
 * found by their exact visible text (GUIDE hard rule 2, `getByText`). Exact
 * text matches the innermost element holding it, the highlight itself, never
 * the box (whose own text is the whole title).
 */
export function overLimitTail(scope: Locator, tail: string): Locator {
  return scope.getByText(tail, { exact: true });
}

/**
 * NEO-712 (Jason: "just the characters over 80 should have a pink background
 * so it is immediately visual how many characters need to be removed"): a
 * title box over the cap keeps its ordinary edge, the line under it (`note`)
 * keeps the error pink ink, and exactly `tail` (the value's characters past
 * the cap, `value.slice(cap)`) is on pink. The text is compared raw (a regex,
 * not the whitespace-folded string match), so a highlight one character off,
 * its leading space included, fails.
 */
export async function expectOverLimitTail(scope: Locator, field: Locator, note: Locator, tail: string): Promise<void> {
  expect(tail.trim(), "a title over the cap has characters past it").not.toBe("");
  await expect(field).not.toHaveCSS("border-top-color", OVER_CAP_PINK);
  await expect(note).toHaveCSS("color", OVER_CAP_PINK);
  const highlight = overLimitTail(scope, tail);
  await expect(highlight).toBeVisible();
  await expect(highlight).toHaveText(new RegExp(`^${escapeRe(tail)}$`));
  await expect(highlight).toHaveCSS("background-color", OVER_LIMIT_TAIL_PINK);
}
