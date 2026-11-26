// NEO-681 (R1): the Set Builder's door to the Set Up wizard, on a set's own row, says what the set
// needs. "Set up this set" shows once the set has its one Base and no cards; it opens the wizard on
// its first step (no Back, Next held until the set has a checklist), and the wizard's "Back to the
// Set Builder" returns to the set's own row having started nothing (the door still reads "Set up
// this set"). The moment
// the set gains a card (added in another tab) the door is gone from the row, live, and it comes back
// when the card goes. Once a run has begun (the wizard's Fetch step, reached from its step list,
// starts it), the door reads "Continue set up".
//
// R2: the door's absence before the Base is read on a row whose Variant Types column is open and
// empty (positive beside it); its absence after the card is a live change on a page where it was
// visible a moment before, and its return when the card goes is the positive that closes it. "Started
// nothing" and "a run has begun" are the door's own label, which the server derives from whether the
// set has a run. Browser Back steps out of the wizard to the set's row (the drill is in the URL).
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sue`): ONE hand-made set per attempt, `sue<token>`, under
// the REAL `Baseball` › 2024 › `Topps`, with ONE variant type titled `Base` made by hand. No
// marketplace id anywhere beneath it, so the Fetch step asks no marketplace. One hand-added card (`1`,
// card name `Sue<token>`, no player) is added in a second tab and DELETED again; the set, its Base
// and its run (no jobs) stand (per attempt, read by no other spec). Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";

test(
  "Set Up entry — the door shows on a set with a Base and no cards, Back to the Set Builder starts nothing, a card closes it live, and a begun run reads Continue set up (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `sue${env.ATTEMPT_TOKEN}`;
    const CARD = { cardNumber: "1", playerName: `Sue${env.ATTEMPT_TOKEN}` };
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const setUp = page.getByRole("link", { name: "Set up this set", exact: true });
    const continueSetUp = page.getByRole("link", { name: "Continue set up", exact: true });
    const checklistHeading = page.getByRole("heading", { name: "Checklist", exact: true, level: 2 });
    const backToBuilder = page.getByRole("link", { name: "Back to the Set Builder", exact: true });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ 1. NO BASE, NO DOOR: a fresh hand-made set (R9) ══
    await drillToCustom(page, target);
    await expect(page.getByText("No variant types available")).toBeVisible();
    await expect(setUp).toHaveCount(0);
    await expect(continueSetUp).toHaveCount(0);

    // ══ 2. ONE BASE, NO CARDS: the door ══
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // The door is on the set row itself; Back returns to it.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(setUp).toBeVisible();
    await expect(continueSetUp).toHaveCount(0);

    // ══ 3. THE WIZARD'S FIRST STEP ══
    await setUp.click();
    await expect(checklistHeading).toBeVisible();
    await expect(page.getByRole("heading", { name: `Set up 2024 ${SET}`, exact: true })).toBeVisible();
    // It is a page of the Admin section, not a screen of its own: the section's tabs are there, Set Builder lit.
    await expect(
      page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Set Builder", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    const footer = page.getByRole("group", { name: "Wizard actions" });
    await expect(footer.getByRole("button", { name: "Next", exact: true })).toHaveAttribute("aria-disabled", "true");
    await expect(footer.getByText("Add your checklist to go on.")).toBeVisible();
    // The first step has nowhere back to go.
    await expect(footer.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: first step, no checklist" });

    // ══ 4. BACK TO THE SET BUILDER STARTS NOTHING ══
    await backToBuilder.click();
    await expect(setBuilderReady(page)).toBeVisible();
    // It opens the set's own drill path, not the Set Builder's root: the set's row, its door unchanged.
    await expect(page).toHaveURL(/\/admin\/set-builder\?.*set=/);
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(setUp).toBeVisible();
    await expect(continueSetUp).toHaveCount(0);
    // Browser Back steps through the URL: the wizard, then the set's row, its door unchanged.
    await page.goBack();
    await expect(checklistHeading).toBeVisible();
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(setUp).toBeVisible();
    await expect(continueSetUp).toHaveCount(0);

    // ══ 5. A CARD CLOSES THE DOOR, LIVE; IT REOPENS WHEN THE CARD GOES ══
    const other = await page.context().newPage();
    try {
      await drillToCustom(other, target);
      await columnOption(other, "Variant Types", "Base").click();
      await expect(columnSelection(other, "Variant Types", "Base")).toBeVisible();
      await addCardViaForm(other, CARD);
      // This tab never moved: the set's row, its Base, and no door.
      await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
      await expect(setUp).toHaveCount(0);
      await expect(continueSetUp).toHaveCount(0);

      await deleteCardButton(other, CARD.cardNumber).click();
      await confirmDeleteCardButton(other, CARD.cardNumber).click();
      await expect(editCardButton(other, CARD.cardNumber)).toHaveCount(0);
    } finally {
      await other.close();
    }
    await expect(setUp).toBeVisible();

    // ══ 6. A BEGUN RUN: the Fetch step, from the step list, starts it ══
    await setUp.click();
    await expect(checklistHeading).toBeVisible();
    // On a phone the step list is behind a disclosure naming the step.
    if (isMobile) {
      const steps = page.getByRole("button", { name: "Checklist · 1 of 9", exact: true });
      await steps.click();
      await expect(steps).toHaveAttribute("aria-expanded", "true");
    }
    await page
      .getByRole("navigation", { name: "Set up steps" })
      .getByRole("link", { name: /^Fetch from marketplaces\s*, not done$/ })
      .click();
    await expect(page.getByRole("heading", { name: "Fetch from marketplaces", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("paragraph").filter({ hasText: /^Nothing to fetch$/ })).toBeVisible();
    await backToBuilder.click();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(continueSetUp).toBeVisible();
    await expect(setUp).toHaveCount(0);
  },
);
