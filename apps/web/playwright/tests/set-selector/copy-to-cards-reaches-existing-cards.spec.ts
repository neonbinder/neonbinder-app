// NEO-773 (R1): "Copy to Cards" puts a row's attributes on the cards that
// already exist beneath it. An attribute changed on the row reaches only NEW
// cards on its own; an existing card keeps its value until the operator presses
// Copy to Cards on the row's attributes panel.
//
// Jason, 2026-12-09: "We should update the attribute panel to add a button that
// says "Copy to Cards" that copies all attributes to cards."
//
// The flow, on one hand-made insert with one card:
//   1. the card's drawer reads Card Thickness 20 (the default it was born with);
//   2. Card Thickness 35 is saved on the insert's panel, and the card's drawer
//      still reads 20 (the row's change never touches an existing card);
//   3. Copy to Cards asks "Copy to 1 card?", "Yes, copy" runs it, the ledger
//      ends "Copied to 1 card" with the line "Base — copied to 1 card", and the
//      card's drawer now reads 35.
// Axe (light and dark) on the panel with the button, the confirm and the
// finished ledger.
//
// What turns this red: the copy skipping Card Thickness (or any attribute the
// row holds), the button missing from the insert's panel, a confirm that
// miscounts, a run that never reaches the card, or a row edit that rewrites
// existing cards on its own.
//
// R7a: a per-attempt hand-made set `thk<token>` under the REAL Baseball › 2024
// › Topps, `Insert` › `Base`, no marketplace id anywhere beneath it (registered
// in SET-REGISTRY.md), so the card and the run are this attempt's alone.
// R7: the card is deleted at the end, and by the afterEach when the body went
// red after making it; the set stands.
// R3/R9: `drillToCustom`, `openAttributesPanel`, `addCardViaForm` and the card
// row buttons from `support/cards`.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, openAttributesPanel, setBuilderReady, type CustomTarget } from "../../support/set-builder";
import {
  addCardViaForm,
  confirmDeleteCardButton,
  deleteCardButton,
  editCardButton,
  escapeRe,
} from "../../support/cards";

const NUM = "1";
const EMPTY = "No cards in this checklist yet.";

/** What the afterEach must undo, recorded as each write is made. */
const written: { build?: CustomTarget; cardMade: boolean } = { cardMade: false };

function cardDrawer(page: Page): Locator {
  return page.getByRole("dialog", { name: new RegExp(`^Card #${escapeRe(NUM)}$`) });
}

/** Open the card's drawer, read its Card Thickness in the features editor, close it. */
async function expectCardThickness(page: Page, value: string): Promise<void> {
  await editCardButton(page, NUM).click();
  const drawer = cardDrawer(page);
  await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "Show features editor" }).click();
  await expect(drawer.getByLabel("Card features editor", { exact: true })).toBeVisible();
  // "Feature Card Thickness" is the drawer's cell; exact, as the panel's
  // "Set feature Card Thickness" holds it as a substring.
  const thickness = drawer
    .getByLabel("Feature Card Thickness", { exact: true })
    .getByRole("textbox", { name: "Value for Card Thickness", exact: true });
  await expect(thickness).toHaveValue(value);
  await drawer.getByRole("button", { name: "Done editing card" }).click();
  await expect(drawer).toBeHidden();
}

async function deleteTheCard(page: Page): Promise<void> {
  await deleteCardButton(page, NUM).click();
  await expect(page.getByText("Confirm?")).toBeVisible();
  await confirmDeleteCardButton(page, NUM).click();
  await expect(page.getByText(EMPTY)).toBeVisible();
}

test.afterEach(async ({ page }, testInfo) => {
  if (!written.cardMade || !written.build) return;
  const build = written.build;
  const bodyFailed = testInfo.status !== testInfo.expectedStatus;
  // A page of its own, so a red body's screenshot stays whole.
  const tidy = await page.context().newPage();
  try {
    await drillToCustom(tidy, build);
    await deleteTheCard(tidy);
    written.cardMade = false;
  } catch (error) {
    // The body's own error stays the one the report shows (a throw here would replace it).
    if (!bodyFailed) throw error;
    testInfo.annotations.push({ type: "cleanup-failed", description: `delete card ${NUM}: ${String(error)}` });
  } finally {
    await tidy.close();
  }
});

test(
  "Copy to Cards: a row's Card Thickness reaches the card already under it only when Copy to Cards runs",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const build: CustomTarget = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `thk${env.ATTEMPT_TOKEN}`,
      variantType: "Insert",
      variant: "Base",
    };
    written.build = build;
    written.cardMade = false;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, build);
    // R2 precondition: a fresh per-attempt insert, no card yet.
    await expect(page.getByText(EMPTY)).toBeVisible();

    written.cardMade = true; // from the submit on, the afterEach owns deleting it
    await addCardViaForm(page, { cardNumber: NUM, playerName: "Patch" });

    // ══ 1. The card is born with the default ══
    await expectCardThickness(page, "20");

    // ══ 2. The insert's panel takes 35; the card keeps its 20 ══
    await openAttributesPanel(page);
    const panelThickness = page
      .getByLabel("Set feature Card Thickness", { exact: true })
      .getByRole("textbox", { name: "Value for Card Thickness", exact: true });
    await expect(panelThickness).toHaveValue("20");
    await panelThickness.fill("35");
    await panelThickness.press("Enter");
    await expect(page.getByText(/Saved Card Thickness/)).toBeVisible();
    await expect(panelThickness).toHaveValue("35");
    await expectCardThickness(page, "20");

    // ══ 3. Copy to Cards ══
    const copy = page.getByRole("button", { name: "Copy to Cards", exact: true });
    await expect(copy).toBeVisible();
    await expect(panelThickness).toHaveValue("35");
    await expectAccessible(page, { label: "Attributes panel with Copy to Cards" });

    await copy.click();
    const confirm = page.getByRole("dialog", { name: "Copy to 1 card?", exact: true });
    await expect(confirm).toBeVisible();
    await expect(
      confirm.getByText(
        "Every card under Base takes these attributes in place of its own. Anything not set here stays as it is.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await expectAccessible(page, { within: confirm, label: "Copy to Cards confirm" });

    await confirm.getByRole("button", { name: "Yes, copy", exact: true }).click();
    await expect(confirm).toBeHidden();
    // The ledger is a region named by its heading; focus parks on it.
    const ledger = page.getByRole("region", { name: "Copied to 1 card", exact: true });
    await expect(ledger).toBeVisible();
    await expect(ledger.getByText("Base — copied to 1 card", { exact: true })).toBeVisible();
    await expect(ledger).toBeFocused();
    const dismiss = ledger.getByRole("button", { name: "Dismiss the copy run", exact: true });
    await expect(dismiss).toBeVisible();
    await expectAccessible(page, { within: ledger, label: "Copy to Cards ledger, finished" });

    // The card took the row's 35.
    await expectCardThickness(page, "35");

    // Dismiss: the ledger goes and the button is back.
    await dismiss.click();
    await expect(ledger).toHaveCount(0);
    await expect(copy).toBeVisible();

    // R7: this attempt's card goes; the set stands.
    await deleteTheCard(page);
    written.cardMade = false;
  },
);
