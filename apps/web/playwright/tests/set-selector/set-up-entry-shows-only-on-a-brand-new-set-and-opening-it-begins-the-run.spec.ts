// NEO-681, NEO-691, NEO-779 (R1): the Set Builder's door to the Set Up wizard, on a set's own row,
// says what the set needs. "Set up this set" shows once the set has its one Base and no cards; the
// moment the set gains a card that no marketplace could link (added in another tab) the door is gone
// from the row, live, and it comes back when the card goes. (NEO-779: a set with cards keeps the door
// while some part holds cards none of which carries a ref on an unpaused marketplace that lists the
// set; this set has no BuySportsCards set id, so only SportLots, by sport and year, could list it.)
// With SportLots paused that set has nothing left to link and no run, so the wizard opened at the
// door's own address refuses it ("Nothing to set up here: ...", with "Back to the Set Builder"), and
// the row offers none of the three doors. The door opens the wizard on its first step (no Back, Next
// held until the set has a checklist), and opening it begins the set's run: the wizard starts its marketplace fetch as it
// opens (NEO-691), so after "Back to the Set Builder" (or browser Back) the set's own row reads
// "Continue set up" (Jason, 2026-11-29: accepted). The run's door reopens the wizard, whose Fetch
// step (from its step list) has nothing to fetch, and leaving again still reads "Continue set up".
//
// R2: the door's absence before the Base is read on a row whose Variant Types column is open and
// empty (positive beside it); its absence after the card is a live change on a page where it was
// visible a moment before, and its return when the card goes is the positive that closes it. "A run
// has begun" is the door's own label, which the server derives from whether the set has a run; the
// card step runs before the wizard is first opened, because a begun run keeps its door whatever the
// set holds. Browser Back steps out of the wizard to the set's row (the drill is in the URL).
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sue`): ONE hand-made set per attempt, `sue<token>`, under
// the REAL `Baseball` › 2024 › `Topps`, with ONE variant type titled `Base` made by hand. No
// marketplace id anywhere beneath it, so the fetch asks no marketplace. One hand-added card (`1`,
// card name `Sue<token>`, no player) is added in a second tab and DELETED again; then opening the
// wizard starts the set's run (no jobs), which stands with the set and its Base (per attempt, read by
// no other spec). Re-runnable without a re-seed. The refusal is read before the wizard is first
// opened: the refused wizard starts no fetch and so begins no run, which step 3's door coming back
// proves (a begun run would read "Continue set up").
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
  "Set Up entry — the door shows on a set with a Base and no cards, a card nothing can link closes it live, and opening the wizard begins the run, so leaving it reads Continue set up (NEO-681, NEO-691)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `sue${env.ATTEMPT_TOKEN}`;
    const CARD = { cardNumber: "1", playerName: `Sue${env.ATTEMPT_TOKEN}` };
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const setUp = page.getByRole("link", { name: "Set up this set", exact: true });
    const continueSetUp = page.getByRole("link", { name: "Continue set up", exact: true });
    const linkRemaining = page.getByRole("link", { name: "Link remaining cards", exact: true });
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
    // The door's own address (the set's id is in it): step 3 opens it on the set once it has a card.
    await expect(setUp).toHaveAttribute("href", /\/catalog\/set-builder\/set-up\?set=[^&]+/);
    const doorHref = (await setUp.getAttribute("href"))!;

    // ══ 3. A CARD NOTHING CAN LINK CLOSES THE DOOR, LIVE; IT REOPENS WHEN THE CARD GOES ══
    // Before the wizard is first opened: once a run has begun its door stays whatever the set holds.
    // NEO-779: BuySportsCards never lists this set (no set id). SportLots lists it by sport and year
    // (Baseball › 2024 carry its ids): paused, the card leaves nothing to link and the door goes;
    // live, the card is SportLots' to link, so "Set up this set" stays (that branch is unproven while
    // SportLots is paused).
    const doorWithACard = env.SL_PAUSED ? 0 : 1;
    const other = await page.context().newPage();
    try {
      await drillToCustom(other, target);
      await columnOption(other, "Variant Types", "Base").click();
      await expect(columnSelection(other, "Variant Types", "Base")).toBeVisible();
      await addCardViaForm(other, CARD);
      // This tab never moved: the set's row, its Base, and no door (SportLots paused).
      await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
      await expect(setUp).toHaveCount(doorWithACard);
      await expect(continueSetUp).toHaveCount(0);
      await expect(linkRemaining).toHaveCount(0);
      if (env.SL_PAUSED) {
        // NEO-779 refusal: a set with a card, nothing to link and no run. The wizard at the door's
        // address, and at its Fetch step (the "Link remaining cards" address), refuses it.
        const refusal = other.getByText(
          "Nothing to set up here: this set's cards are already linked wherever they can be.",
          { exact: true },
        );
        const refusalBack = other.getByRole("link", { name: "Back to the Set Builder", exact: true });
        for (const address of [doorHref, `${doorHref}&step=fetch`]) {
          await other.goto(address);
          await expect(refusal).toBeVisible();
          await expect(refusalBack).toBeVisible();
          await expect(other.getByRole("heading", { name: `Set up 2024 ${SET}`, exact: true })).toHaveCount(0);
        }
        await expectAccessible(other, { label: "Set Up wizard: refused, a set with cards and nothing to link" });
        // Back steps through the URL to the set's row, its card and no door.
        await other.goBack();
        await expect(refusal).toBeVisible();
        await other.goBack();
        await expect(columnSelection(other, "Variant Types", "Base")).toBeVisible();
        await expect(editCardButton(other, CARD.cardNumber)).toBeVisible();
        for (const door of ["Set up this set", "Link remaining cards", "Continue set up"]) {
          await expect(other.getByRole("link", { name: door, exact: true })).toHaveCount(0);
        }
      }

      await deleteCardButton(other, CARD.cardNumber).click();
      await confirmDeleteCardButton(other, CARD.cardNumber).click();
      await expect(editCardButton(other, CARD.cardNumber)).toHaveCount(0);
    } finally {
      await other.close();
    }
    await expect(setUp).toBeVisible();
    await expect(continueSetUp).toHaveCount(0);

    // ══ 4. THE WIZARD'S FIRST STEP ══
    await setUp.click();
    await expect(checklistHeading).toBeVisible();
    await expect(page.getByRole("heading", { name: `Set up 2024 ${SET}`, exact: true })).toBeVisible();
    // It is a page of the Catalog section, not a screen of its own: the section's tabs are there, Set Builder lit.
    await expect(
      page.getByRole("navigation", { name: "Catalog sections" }).getByRole("link", { name: "Set Builder", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    const footer = page.getByRole("group", { name: "Wizard actions" });
    await expect(footer.getByRole("button", { name: "Next", exact: true })).toHaveAttribute("aria-disabled", "true");
    // The first step has nowhere back to go.
    await expect(footer.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: first step, no checklist" });

    // ══ 5. OPENING THE WIZARD BEGAN THE RUN: leaving it, the door reads Continue set up (NEO-691) ══
    await backToBuilder.click();
    await expect(setBuilderReady(page)).toBeVisible();
    // It opens the set's own drill path, not the Set Builder's root: the set's row, its door now Continue.
    await expect(page).toHaveURL(/\/catalog\/set-builder\?.*set=/);
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(continueSetUp).toBeVisible();
    await expect(setUp).toHaveCount(0);
    // Browser Back steps through the URL: the wizard, then the set's row, its door still Continue.
    await page.goBack();
    await expect(checklistHeading).toBeVisible();
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(continueSetUp).toBeVisible();
    await expect(setUp).toHaveCount(0);

    // ══ 6. THE BEGUN RUN'S DOOR: the wizard again, its Fetch step has nothing to fetch ══
    await continueSetUp.click();
    await expect(checklistHeading).toBeVisible();
    // On a phone the step list is behind a disclosure naming the step.
    if (isMobile) {
      const steps = page.getByRole("button", { name: "Checklist · 1 of 8", exact: true });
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
