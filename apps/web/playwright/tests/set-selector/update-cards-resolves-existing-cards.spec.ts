// NEO-773 (Addendum 2): "Update Cards" re-checks every card already under a
// row against the card's OWN set, insert and parallel; the nearest row that
// set a value wins. An edit on a row carries to the rows below it that held
// the old value or nothing, never to a card: a card changes only on the press.
//
// Jason, 2026-12-09: "copy does not copy values down but rather retriggers
// attribute resolution on all cards below it"; "trigger re-evaluation of all
// of the attributes on all of the cards under wahtever we have set"; "if the
// Insert level set 20 but the specific insert variant set it to 130 then the
// card should resolve to 130".
//
// The flow, on one hand-made set (`Insert` › `Base`):
//   1. Base has no card: Update Cards says "No cards here yet. New cards get
//      these anyway." and opens no confirm;
//   2. card #1 is added under Base; its drawer reads Card Thickness 20;
//   3. the Insert variant type goes 20 → 25, and Base's panel follows (25);
//   4. Base takes 130 (typed "130pt": the box saves and shows 130) and Print
//      run 99; the card's drawer still reads 20 and no print run (a row edit
//      never touches a card);
//   5. Back to the Insert type; Update Cards there asks "Update 1 card?",
//      "Yes, update" ends "Updated 1 card" with "Base — updated 1 card", and
//      the card now reads 130 (its own row, Base, not the pressed Insert's
//      25) and Print run 99;
//   6. pressed again: "Every card already has these. Nothing to update."
// The card's own description (the drawer's "Card description" box, what a
// listing carries) follows the press (NEO-773 Addendum 3, Jason 2026-12-09:
// "if thickness is >20 it belongs in description"): before it, no "Card
// thickness:" line and no serial line; after "Updated 1 card", the lines
// "Card thickness: 130pt." and "Serial numbered to 99 (/99).".
// Axe (light and dark, R: expectAccessible) on the panel with the button, the
// confirm, the finished ledger and the nothing-to-update line.
// Desktop and mobile: the flow and layout are the same on both projects, so
// the spec has no isMobile branch.
//
// What turns this red: a press that copies the pressed row's value (25)
// instead of resolving each card from its own row (130); a row edit that
// rewrites an existing card, or one that does not carry to the row below that
// held the old value; Print run not resolved; a confirm that miscounts; a run
// that never reaches the card; a second press that finds work; a "130pt" the
// panel does not read as 130; a description that does not carry the resolved
// thickness and print run, or carries them before the press.
//
// R7a: a per-attempt hand-made set `thk<token>` under the REAL Baseball › 2024
// › Topps, `Insert` › `Base`, no marketplace id anywhere beneath it (registered
// in SET-REGISTRY.md), so the card and the run are this attempt's alone.
// R7: the card is deleted at the end, and by the afterEach when the body went
// red after making it; the set stands.
// R3/R9: `drillToCustom`, `openAttributesPanel`, `columnOption`,
// `addCardViaForm` and the card row buttons from `support/cards`.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  drillToCustom,
  openAttributesPanel,
  setBuilderReady,
  type CustomTarget,
} from "../../support/set-builder";
import {
  addCardViaForm,
  confirmDeleteCardButton,
  deleteCardButton,
  editCardButton,
  escapeRe,
} from "../../support/cards";

const NUM = "1";
const EMPTY = "No cards in this checklist yet.";
const NO_CARDS = "No cards here yet. New cards get these anyway.";
const ALL_SET = "Every card already has these. Nothing to update.";
const INSERT_TYPE_HEADING = "Attributes for Insert (Variant)";
const BASE_HEADING = "Attributes for Base (Insert)";

/** What the afterEach must undo, recorded as each write is made. */
const written: { build?: CustomTarget; cardMade: boolean } = { cardMade: false };

function cardDrawer(page: Page): Locator {
  return page.getByRole("dialog", { name: new RegExp(`^Card #${escapeRe(NUM)}$`) });
}

/** The panel's value box for one attribute, inside its `Set feature …` cell. */
function panelValue(page: Page, label: string): Locator {
  return page
    .getByLabel(`Set feature ${label}`, { exact: true })
    .getByRole("textbox", { name: `Value for ${label}`, exact: true });
}

/** The panel's save toast (its one `status`), by its exact words. */
function savedToast(page: Page, label: string): Locator {
  return page.getByRole("status").getByText(`Saved ${label}`, { exact: true });
}

function updateCards(page: Page): Locator {
  return page.getByRole("button", { name: "Update Cards", exact: true });
}

/**
 * Open the card's drawer, read its Card Thickness and Print run, close it.
 * `description`, when given, reads the drawer's Card description box too.
 */
async function expectCard(
  page: Page,
  want: { thickness: string; printRun: string; description?: (box: Locator) => Promise<void> },
): Promise<void> {
  await editCardButton(page, NUM).click();
  const drawer = cardDrawer(page);
  await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toBeVisible();
  if (want.description) {
    await want.description(drawer.getByRole("textbox", { name: "Card description", exact: true }));
  }
  await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue(want.printRun);
  await drawer.getByRole("button", { name: "Show features editor" }).click();
  await expect(drawer.getByLabel("Card features editor", { exact: true })).toBeVisible();
  // "Feature Card Thickness" is the drawer's cell; exact, as the panel's
  // "Set feature Card Thickness" holds it as a substring.
  const thickness = drawer
    .getByLabel("Feature Card Thickness", { exact: true })
    .getByRole("textbox", { name: "Value for Card Thickness", exact: true });
  await expect(thickness).toHaveValue(want.thickness);
  await drawer.getByRole("button", { name: "Done editing card" }).click();
  await expect(drawer).toBeHidden();
}

/** From the Insert type's view, open Base's checklist through the Inserts column. */
async function openBase(page: Page): Promise<void> {
  await columnOption(page, "Inserts", "Base").click();
  await expect(page.getByRole("heading", { name: BASE_HEADING, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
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
  "Update Cards: each card under the pressed row resolves from its own insert (Base 130 beats the Insert type's 25), print run included, and a second press finds nothing to do",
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

    // ══ 1. Base has no card: the press says so and asks nothing ══
    await openAttributesPanel(page);
    await expect(page.getByRole("heading", { name: BASE_HEADING, exact: true })).toBeVisible();
    await expect(updateCards(page)).toBeVisible();
    await updateCards(page).click();
    await expect(page.getByText(NO_CARDS, { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(updateCards(page)).toBeVisible();
    await expectAccessible(page, { label: "Attributes panel with Update Cards, no cards yet" });

    // ══ 2. A card is born with the row's 20 ══
    written.cardMade = true; // from the submit on, the afterEach owns deleting it
    await addCardViaForm(page, { cardNumber: NUM, playerName: "Patch" });
    await expectCard(page, { thickness: "20", printRun: "" });

    // ══ 3. The Insert type goes 20 → 25; Base, which held 20, follows ══
    await drillToCustom(page, { ...build, variant: undefined });
    await openAttributesPanel(page);
    await expect(page.getByRole("heading", { name: INSERT_TYPE_HEADING, exact: true })).toBeVisible();
    const thickness = panelValue(page, "Card Thickness");
    // R2 precondition: the type holds the value Base holds, so Base follows it.
    await expect(thickness).toHaveValue("20");
    await thickness.fill("25");
    await thickness.press("Enter");
    await expect(savedToast(page, "Card Thickness")).toBeVisible();
    await expect(thickness).toHaveValue("25");

    await openBase(page);
    await openAttributesPanel(page);
    await expect(thickness).toHaveValue("25");

    // ══ 4. Base takes 130 and Print run 99; the card keeps its 20, no print run ══
    // Print run first: its toast replaces the type's "Saved Card Thickness",
    // so the Card Thickness toast below can only be this save's.
    const printRun = panelValue(page, "Print run");
    await printRun.fill("99");
    await printRun.press("Enter");
    await expect(savedToast(page, "Print run")).toBeVisible();
    await expect(printRun).toHaveValue("99");
    // Typed with its unit, as a paste from a checklist reads: the box holds
    // "130pt" until Enter, then saves and shows the digits alone.
    await thickness.fill("130pt");
    await expect(thickness).toHaveValue("130pt");
    await thickness.press("Enter");
    await expect(savedToast(page, "Card Thickness")).toBeVisible();
    await expect(thickness).toHaveValue("130");
    await expectCard(page, {
      thickness: "20",
      printRun: "",
      // A row edit leaves the card's description alone too: at the default
      // 20pt and no print run it has neither line. R2: the box holds the
      // builder's text (its Sport line) before the lines are asserted absent.
      description: async (box) => {
        await expect(box).toHaveValue(/^Sport: Baseball\.$/m);
        await expect(box).not.toHaveValue(/^Card thickness:/m);
        await expect(box).not.toHaveValue(/^Serial numbered to /m);
      },
    });

    // ══ 5. Back to the Insert type; Update Cards there ══
    await page.goBack();
    await expect(page.getByRole("heading", { name: INSERT_TYPE_HEADING, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open add card form" })).toHaveCount(0);
    await openAttributesPanel(page);
    // The type still says 25: what the card gets must come from Base, not here.
    await expect(thickness).toHaveValue("25");

    await updateCards(page).click();
    const confirm = page.getByRole("dialog", { name: "Update 1 card?", exact: true });
    await expect(confirm).toBeVisible();
    await expect(
      confirm.getByText(
        "Every card under Insert is re-checked against its set, insert and parallel, and takes what they say in place of its own. Anything none of them set stays as it is.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await expectAccessible(page, { within: confirm, label: "Update Cards confirm" });

    await confirm.getByRole("button", { name: "Yes, update", exact: true }).click();
    await expect(confirm).toBeHidden();
    // The ledger is a region named by its heading; focus parks on it.
    const ledger = page.getByRole("region", { name: "Updated 1 card", exact: true });
    await expect(ledger).toBeVisible();
    await expect(ledger.getByText("Base — updated 1 card", { exact: true })).toBeVisible();
    await expect(ledger).toBeFocused();
    const dismiss = ledger.getByRole("button", { name: "Dismiss the update run", exact: true });
    await expect(dismiss).toBeVisible();
    await expectAccessible(page, { within: ledger, label: "Update Cards ledger, finished" });

    // Dismiss: the ledger goes and the button is back.
    await dismiss.click();
    await expect(ledger).toHaveCount(0);
    await expect(updateCards(page)).toBeVisible();

    // The card resolved from its own row, Base: 130, Print run 99.
    await openBase(page);
    await expectCard(page, {
      thickness: "130",
      printRun: "99",
      // NEO-773 Addendum 3: the press rebuilt the description with the
      // resolved facts.
      description: async (box) => {
        await expect(box).toHaveValue(/^Card thickness: 130pt\.$/m);
        await expect(box).toHaveValue(/^Serial numbered to 99 \(\/99\)\.$/m);
        await expectAccessible(page, { label: "Card drawer, description with thickness" });
      },
    });

    // ══ 6. Pressed again: nothing left to update ══
    await page.goBack();
    await expect(page.getByRole("heading", { name: INSERT_TYPE_HEADING, exact: true })).toBeVisible();
    await openAttributesPanel(page);
    await updateCards(page).click();
    await expect(page.getByText(ALL_SET, { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectAccessible(page, { label: "Update Cards, nothing to update" });

    // R7: this attempt's card goes; the set stands.
    await openBase(page);
    await deleteTheCard(page);
    written.cardMade = false;
  },
);
