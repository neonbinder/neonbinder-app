// NEO-714 (R1): the Set Up wizard's Checklist step lets a set with no checklist go on. While the set
// has no stored checklist the footer offers a pink "Skip" immediately before the held "Next" (no
// line about why Next is held: "Add your checklist to go on." is gone), Next still refuses, and Skip
// opens the next step, "Fetch from marketplaces". Back on Checklist, once a checklist is saved, Skip
// is gone and Next is live.
//
// R2: the footer's buttons are read in order as exactly ["Skip", "Next"] (the first step has no Back),
// so "Skip immediately before Next" is one assert. Next's refusal is proved by keyboard (it is
// aria-disabled, so a click would only wait): Enter on the focused Next leaves the Checklist step on
// screen with Skip still offered. The removed reason line's absence sits beside Skip's presence. Skip
// is proved by the Fetch step's own heading and the step in the URL; browser Back reopens Checklist
// (the step is in the URL) with Skip offered again. The saved checklist is proved by the panel's own
// "Checklist saved" line; Skip's absence then sits beside the live Next, which is pressed and opens
// Fetch.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sus`): ONE hand-made set per attempt, `sus<token>`, under
// the REAL `Baseball` › 2024 › `Topps`, with ONE variant type titled `Base` made by hand. No
// marketplace id anywhere beneath it, so Fetch asks no marketplace. The pasted checklist (one
// section, BASE CARDS, two rows naming catalogue players, No Team) is saved and KEPT; nothing is
// built, so no card is made and no player is linked. The set, its Base, its checklist and its run
// (opening the wizard begins one) stand, per attempt, read by no other spec. Re-runnable without a
// re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

test(
  "Set Up wizard — with no checklist the Checklist step offers Skip right before the held Next, Skip opens Fetch, and a saved checklist takes Skip away and frees Next (NEO-714)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `sus${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const footer = setUpFooter(page);
    const skip = footer.getByRole("button", { name: "Skip", exact: true });
    const next = setUpNext(page);

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: a fresh hand-made set with one type titled Base (R9) ══
    await drillToCustom(page, target);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // The door is on the set's own row, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.getByRole("link", { name: "Set up this set", exact: true }).click();

    // ══ 1. CHECKLIST, NONE YET: Skip right before the held Next, and no reason line ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await expect(page).toHaveURL(/\/catalog\/set-builder\/set-up\?set=/);
    await expect(footer.getByRole("button")).toHaveText(["Skip", "Next"]);
    await expect(next).toHaveAttribute("aria-disabled", "true");
    await expect(skip).toBeVisible();
    await expect(page.getByText("Add your checklist to go on.")).toHaveCount(0);
    // The held Next refuses: Enter on it leaves the step where it was, Skip still offered.
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await expect(skip).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]step=fetch\b/);
    await expectAccessible(page, { label: "Set Up wizard: Checklist, none yet, Skip offered" });

    // ══ 2. SKIP: the next step, Fetch from marketplaces ══
    await skip.click();
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=fetch\b/);
    await expect(skip).toHaveCount(0);

    // ══ 3. BACK TO CHECKLIST: Skip again; a saved checklist takes it away and frees Next ══
    await page.goBack();
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await expect(skip).toBeVisible();
    await expect(next).toHaveAttribute("aria-disabled", "true");

    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill("BASE CARDS\n1 Gunnar Henderson - No Team\n2 Colt Keith - No Team\n");
    await expect(preview.getByText("2 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 1 section, 2 cards.").first()).toBeVisible();
    await expect(next).not.toHaveAttribute("aria-disabled", "true");
    await expect(footer.getByRole("button")).toHaveText(["Next"]);
    await expect(skip).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: Checklist, saved, no Skip" });

    // The live Next goes on.
    await next.click();
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=fetch\b/);
  },
);
