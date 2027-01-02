/**
 * Card checklist helpers for the hand-made ("custom") subtree a worker owns.
 * Origins:
 *   .maestro/flows/set-selector/util-add-custom-card.yaml -> addCustomCard / addCardViaForm
 *   .maestro/flows/set-selector/util-drill-to-custom.yaml (its VARIANT step) -> openVariant
 * (Maestro suite retired in NEO-341; the YAML is in git history.)
 */
import { expect, type Locator, type Page } from "@playwright/test";
import type { FlowEnv } from "./env";
import {
  columnHeading,
  columnOption,
  columnSearch,
  CUSTOM_CONFIRM,
  drillToCustomSet,
  escapeRe,
  type Column,
} from "./set-builder";

// One implementation, in set-builder.ts (its failed-sync regex needs it, and
// set-builder must not import this module back); re-exported for the specs
// that import it from here.
export { escapeRe };

/** A checklist row's edit control; its name may carry the card's title after a comma. */
export function editCardButton(page: Page, cardNumber: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^Edit card ${escapeRe(cardNumber)}(, .*)?$`) });
}

/**
 * NEO-645: a checklist row's attention mark (`role="img"`), whose name is "Card <n>[, <name>]
 * needs attention: <reasons>" (pink) or "… is worth a check: <reasons>" (blue), the reasons
 * joined by "; ". `reason` (a regex SOURCE, e.g. "team name not yet linked|no team on this
 * card yet") narrows it to a mark that names one of those reasons. A row with no mark has
 * none: pair a `toHaveCount(0)` with the row's `editCardButton` being visible.
 */
export function cardAttentionMark(page: Page, cardNumber: string, reason?: string): Locator {
  const reasons = reason === undefined ? "" : `(.*; )?(${reason})(;|$)`;
  return page.getByRole("img", {
    name: new RegExp(`^Card ${escapeRe(cardNumber)}(, [^:]+)? (needs attention|is worth a check): ${reasons}`),
  });
}

export function deleteCardButton(page: Page, cardNumber: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^Delete card ${escapeRe(cardNumber)}(, .*)?$`) });
}

export function confirmDeleteCardButton(page: Page, cardNumber: string): Locator {
  return page.getByRole("button", {
    name: new RegExp(`^Confirm delete card ${escapeRe(cardNumber)}(, .*)?$`),
  });
}

/** The column the drill opens after `column` (none past Sets: the variant columns name their own marker). */
const NEXT: Partial<Record<Column, Column>> = {
  Sports: "Years",
  Years: "Manufacturers",
  Manufacturers: "Sets",
  Sets: "Variant Types",
};

/** Columns whose rows are picked straight from the list rather than through the search box. */
function picksFromList(column: Column): boolean {
  return column === "Variant Types" || column === "Inserts" || column === "Parallels";
}

/**
 * Make sure `name` exists in `column` and return with it selected, ALWAYS
 * going through the "+ Custom" form (typing a name the column already holds
 * selects it with no confirm). The form therefore either advances the drill
 * (`advanced` appears; by default the next column's heading) or asks to
 * confirm the create, after which the new row is picked.
 */
export async function ensureAndSelect(
  page: Page,
  column: Column,
  name: string,
  advanced?: Locator,
): Promise<void> {
  await page.getByRole("button", { name: `Add custom ${column}` }).click();
  await expect(page.getByText("Add Custom Entry")).toBeVisible();
  const value = page.getByPlaceholder("Enter custom value...");
  await value.fill(name);
  await value.press("Enter");
  const create = page.getByRole("button", { name: CUSTOM_CONFIRM[column], exact: true });
  const next = NEXT[column];
  const marker = advanced ?? (next ? columnHeading(page, next) : undefined);
  await expect(marker ? create.or(marker) : create).toBeVisible();
  if (await create.isVisible()) {
    await create.click();
    await expect(page.getByText("Add Custom Entry")).toBeHidden();
    if (!picksFromList(column)) await columnSearch(page, column).fill(name);
    await columnOption(page, column, name).click();
  }
  await expect(page.getByText("Add Custom Entry")).toBeHidden();
}

/**
 * Open (creating it through "+ Custom" when missing) the `variant` row of the
 * open variant type's column, leaving its checklist on screen.
 */
export async function openVariant(page: Page, variantType: string, variant: string): Promise<void> {
  await ensureAndSelect(
    page,
    `${variantType}s` as Column,
    variant,
    page.getByRole("button", { name: "Open add card form" }),
  );
  await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
}

export interface CardFormInput {
  cardNumber: string;
  /** What the flow types into the form's one name field ("Card name", placeholder "Player name"). */
  playerName: string;
  /** Replaces the player name in that field, when the flow sets one. */
  cardName?: string;
  /** Runs with the form open and filled, before Submit (e.g. to pick a team). */
  beforeSubmit?: () => Promise<void>;
}

/**
 * The second half of util-add-custom-card.yaml: open the open checklist's
 * add-card form, fill it, submit, and wait for the new card's row.
 */
export async function addCardViaForm(page: Page, card: CardFormInput): Promise<void> {
  const { cardNumber, playerName, cardName, beforeSubmit } = card;
  await page.getByRole("button", { name: "Open add card form" }).click();
  const name = page.getByRole("textbox", { name: "Card name", exact: true });
  const number = page.getByRole("textbox", { name: "Card number", exact: true });
  await expect(name).toBeVisible({ timeout: 15_000 });
  await number.fill(cardNumber);
  await name.fill(cardName ?? playerName);
  if (beforeSubmit) await beforeSubmit();
  await page.getByRole("button", { name: "Submit new card" }).click();
  await expect(name).toBeHidden();
  await expect(number).toBeHidden();
  await expect(editCardButton(page, cardNumber)).toBeVisible();
}

/**
 * In an open add-card form (or a card drawer), raise a BRAND-NEW team through
 * its team picker and leave it on the card: "Add team", type the name, Enter on
 * the create row opens the New team dialog, "Create team <name>". Ends with the
 * picker's search closed (focus moved to the "Card name" field), so a popover
 * never hangs over the next control.
 *
 * Contract: ENTRY a card form or drawer is open and no team named `name`
 * exists. EXIT the card holds the team ("Remove team <full name>" is up). 7 s each.
 * `location` (typed in the dialog) opens the full name; `league` is an existing
 * league of the sport, picked by its exact name.
 */
export async function createTeamInCardForm(
  page: Page,
  name: string,
  { location, league }: { location?: string; league?: string } = {},
): Promise<void> {
  const fullName = location ? `${location} ${name}` : name;
  await page.getByRole("button", { name: "Add team" }).click();
  const search = page.getByRole("textbox", { name: "Search teams" });
  await expect(search).toBeVisible();
  await search.fill(name);
  // The picker is keyboard-first: Enter on a name no team has opens "New team".
  // (Its dropdown can sit below the fold of the card form, so no click here.)
  await expect(page.getByRole("button", { name: `New team ${name}` })).toBeVisible();
  // NEO-331: Enter on the create row is dropped while the rows are HELD from an
  // earlier query; "No matches." is the verdict for THIS query, so wait for it.
  await expect(page.getByText("No matches.")).toBeVisible();
  await search.press("Enter");
  const dialog = page.getByRole("dialog", { name: `New team: ${name}` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "New team name" })).toHaveValue(name);
  if (location) {
    await dialog.getByRole("textbox", { name: "New team location (optional)" }).fill(location);
  }
  if (league) {
    const leagueField = dialog.getByRole("combobox", { name: "League", exact: true });
    await leagueField.fill(league);
    await dialog.getByRole("option", { name: new RegExp(`^${escapeRe(league)}\\b`) }).click();
    await expect(leagueField).toHaveValue(league);
  }
  await dialog.getByRole("button", { name: `Create team ${fullName}` }).click();
  await expect(page.getByRole("button", { name: `Remove team ${fullName}` })).toBeVisible();
  // Leaving the picker closes its search.
  await page.getByRole("textbox", { name: "Card name", exact: true }).click();
  await expect(search).toBeHidden();
}

export interface CustomCard extends Omit<CardFormInput, "beforeSubmit"> {
  /** The per-worker custom set (under E2E Test Sport <worker> / 2026 / Topps). */
  set: string;
  variantType?: string;
  /** The row created (if missing) and opened in the variant type's column. Default "Base". */
  insertName?: string;
}

/**
 * util-add-custom-card.yaml: drill to the worker's custom set, make sure the
 * insert row exists and is open, and add one card. Leaves the new card's
 * "Edit card" control on screen.
 */
export async function addCustomCard(page: Page, env: FlowEnv, card: CustomCard): Promise<void> {
  const { set, variantType = "Insert", insertName = "Base", cardNumber, playerName, cardName } = card;
  await drillToCustomSet(page, env, { set, variantType, variant: insertName });
  await addCardViaForm(page, { cardNumber, playerName, cardName });
}
