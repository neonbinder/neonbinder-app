// NEO-724 (R1): the Set Up wizard's Map Base, reached by Next with the Base unmapped, saves nothing
// by itself when its picker has no pre-pick: a checklist that offers two sections, neither named
// base, pre-ticks neither, so the step stays on screen with both sections offered, Next held on
// "Pick a set to go on.", and no "Base set linked" said. A pick is the operator's: ticking one frees
// Next. (The auto-save itself, a lone pre-pick linked with no press, is
// set-up-wizard-builds-a-brand-new-set-from-its-checklist.spec.ts.)
//
// R2: the step's own heading and the URL (step=base) prove where Next landed; both offered sections
// unticked (aria-selected false) and Next's aria-disabled prove the picker is waiting; the shell's
// sr-only status is absent (paired with the heading); the rail reads "Map Base, not done". The
// picker confirms its pre-picks once its options have loaded, so the options being on screen is the
// point after which an auto-save would already have run; the page is then checked (axe, light and
// dark) and the URL is read again, still step=base. Ticking ROOKIES then frees Next (not pressed:
// the negative is the feature).
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sum`): ONE hand-made set per attempt, `sum<token>`, under
// the REAL `Baseball` › 2024 › `Topps`, with ONE variant type titled `Base` made by hand. No
// marketplace id anywhere beneath it, so neither marketplace is asked and the checklist is the
// picker's only side. The pasted checklist has two sections, `ROOKIES` (#1 Gunnar Henderson) and
// `LEGENDS` (#2 Colt Keith), each `No Team`; neither is a base name, so neither is pre-ticked (and
// Fetch adds the set an `Inserts` type for them, the checklist's own rule). Nothing is built and
// nothing is linked: no card is made and no player is linked. The set, its types, its checklist and
// its run stand (per attempt, read by no other spec). Re-runnable without a re-seed.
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

const SECTIONS = [
  { name: "ROOKIES", line: "1 Gunnar Henderson - No Team" },
  { name: "LEGENDS", line: "2 Colt Keith - No Team" },
] as const;

test(
  "Set Up wizard — Map Base reached by Next stays and waits for a pick when the checklist offers two sections and pre-ticks neither (NEO-724)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `sum${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    // NEO-724: the shell's sr-only polite status, set only when Next did more than move one step.
    const skipNote = page.getByRole("status").filter({ hasText: /^Skipped|^Base set linked/ });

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

    // ══ CHECKLIST: two sections, neither named base ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(SECTIONS.map((s) => `${s.name}\n${s.line}\n`).join(""));
    await expect(preview.getByText("2 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("2 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 2 sections, 2 cards.").first()).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ FETCH: nothing to ask (no marketplace id) ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expect(page.getByRole("paragraph").filter({ hasText: /^Nothing to fetch$/ })).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ MAP BASE, REACHED BY NEXT, NO PRE-PICK: it stays and waits ══
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    const mapBaseHeading = mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 });
    await expect(mapBaseHeading).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    // Both sections are offered (neither is base-like, so the list shows them all, with no "Show all"
    // box), and neither is ticked. The options on screen mean the picker has loaded: an auto-save
    // would run from here.
    const option = (name: string) => mapBase.getByRole("option", { name: `Checklist base section: ${name}`, exact: true });
    for (const s of SECTIONS) {
      await expect(option(s.name)).toBeVisible();
      await expect(option(s.name), `${s.name} is offered, not pre-ticked`).toHaveAttribute("aria-selected", "false");
    }
    await expect(mapBase.getByRole("checkbox", { name: /^Show all checklist sections/ })).toHaveCount(0);
    // Next is held until the operator picks, and says why.
    await expect(setUpNext(page)).toHaveAttribute("aria-disabled", "true");
    await expect(setUpFooter(page).getByText("Pick a set to go on.", { exact: true })).toBeVisible();
    // Nothing was linked, so nothing is said (paired with the heading above).
    await expect(skipNote).toHaveCount(0);
    // The rail: on a phone it is behind a disclosure naming the step.
    if (isMobile) {
      const disclosure = page.getByRole("button", { name: /^Map Base · \d of 8$/ });
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    }
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    await expect(rail.getByRole("link", { name: /^Map Base\s*,/ })).toHaveAccessibleName(/^Map Base\s*, not done$/);
    await expectAccessible(page, { label: "Set Up wizard: Map Base, waiting for a pick" });
    // Still here after the check: no save moved the wizard on.
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(mapBaseHeading).toBeVisible();
    await expect(option(SECTIONS[0].name)).toHaveAttribute("aria-selected", "false");
    await expect(skipNote).toHaveCount(0);

    // ══ THE PICK IS THE OPERATOR'S: ticking a section frees Next ══
    await option(SECTIONS[0].name).click();
    await expect(option(SECTIONS[0].name)).toHaveAttribute("aria-selected", "true");
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
  },
);
