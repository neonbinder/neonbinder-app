// ONE FEATURE (R1, NEO-940): a Set Up build goes on with the wizard's tab closed. The server runs
// the build queue (`setUpExecutor`, acting as the admin who pressed Build it), so an admin who
// presses Build it and closes the tab while a row is still building finds every row built when they
// come back; the Build step no longer asks them to keep the tab open or stops them leaving, and
// Build it's Total Cards fill is the server's (`setUpTotals.fillOfferedTotals`).
//
// R2:
// - Before the close, on the Build step: a row reads "Building…" (only a server claim of the job
//   says that: the ledger drawn before the run exists reads "Waiting" on every row) and the headline
//   is not finished ("Building 0 of 2" or "Building 1 of 2"; one checklist job builds at a time, so
//   the insert is still waiting), with no "keep this tab open" line beside it.
// - The close: `page.close({ runBeforeUnload: true })` runs the page's leave handlers as a person
//   closing the tab does, and the page is closed. The Build step has no leave prompt of its own any
//   more (its unit test pins that no `beforeunload` listener is added). The Convex client still asks
//   "Leave site?" while one of its requests is in flight (its default `unsavedChangesWarning`, on
//   every screen of the app; measured here on one run in two, the Build step's own mutations at
//   open), so a prompt is answered Leave, as the person closing the tab chose, and counted in the
//   test's annotations; it is not this feature's proof.
// - After: a fresh page in the same browser signs in again and opens the Set Builder on the set,
//   where no page has the Build step open (it is the only screen that asks the server to look again,
//   `setUp.kick`), so the cards on both rows are the server's own work, built with no tab: #1 and #2
//   on the Base, #SC-1 and #SC-2 on the insert. The set's and the insert's "Value for Total Cards"
//   read 2 (the checklist sections' counts), written by the server's fill at Build it. Then the
//   Build step, opened by its URL: "Built 2 of 2", "Base: Built 2 cards", "Stars: Built 2 cards",
//   no "keep this tab open". Browser Back returns to the Set Builder on the insert.
//
// Planted break: a throw at the top of `setUpExecutor.pump` (nothing is ever claimed) reds at the
// "Building…" row before the close.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `suc`): ONE hand-made set per attempt, `suc<token>`, under
// the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players, as `sua`'s do), with an
// empty `Insert` type and then a `Base` type made by hand. No marketplace id anywhere beneath it, so
// the wizard never reaches a marketplace and every wait is our own work (7 s, R5). The checklist is
// pasted in the wizard and KEPT: `BASE CARDS` (#1 Gunnar Henderson, #2 Colt Keith) and `STARS`
// (#SC-1 Gunnar Henderson, #SC-2 Colt Keith), each `No Team` (a claim, so no card is asked anything
// and both rows build clean; the seed holds each name once, read only). Map Base links BASE CARDS;
// Reconcile inserts makes STARS its own insert, `Stars`; Build it COMMITS the four cards, which are
// DELETED at the end so no catalogue player keeps a card here. The set, its rows, its checklist and
// its finished run stand (per attempt, read by no other spec). Re-runnable without a re-seed.
//
// The walk to Build is written here, not through `buildTwoTidyRowsInSetUp` (R3): that helper makes
// its set in the worker's custom sport and ends on two pink rows, and this spec needs clean rows
// built from catalogue players.
import type { Dialog } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE, signInUrl } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  openAttributesPanel,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { buildResults, expandReady, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

const BASE = [
  { number: "1", player: "Gunnar Henderson" },
  { number: "2", player: "Colt Keith" },
] as const;
const INSERT = {
  section: "STARS",
  name: "Stars",
  cards: [
    { number: "SC-1", player: "Gunnar Henderson" },
    { number: "SC-2", player: "Colt Keith" },
  ],
} as const;

test(
  "Set Up wizard — Build it, then the tab closed while a row builds: the server finishes every row and fills Total Cards (NEO-940)",
  { tag: ["@set-selector"] },
  async ({ page, context, signIn, env }) => {
    const SET = `suc${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const keepOpen = /keep this tab open/i;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: an empty Insert type, then the Base (R9) ══
    await drillToCustom(page, { ...target, variantType: "Insert" });
    await drillToCustom(page, target);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // The door is on the set's own row, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Insert")).toBeVisible();
    await page.getByRole("link", { name: "Set up this set", exact: true }).click();

    // ══ CHECKLIST, FETCH, MAP BASE, RECONCILE INSERTS, GROUP PARALLELS, ATTRIBUTES ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    const line = (c: { number: string; player: string }) => `${c.number} ${c.player} - No Team`;
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(["BASE CARDS", ...BASE.map(line), INSERT.section, ...INSERT.cards.map(line), ""].join("\n"));
    await expect(preview.getByText("2 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("4 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // Fetch: nothing to ask (no marketplace id).
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // Map Base saves its lone pre-pick, BASE CARDS, and goes on (NEO-724) to Reconcile inserts,
    // where the second section becomes its own insert.
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await page
      .getByRole("button", { name: `Make its own set from checklist section: ${INSERT.section}`, exact: true })
      .click();
    await expandReady(page);
    await expect(page.getByRole("textbox", { name: `NeonBinder set name for ${INSERT.name}`, exact: true })).toBeVisible();
    await expect(setUpNext(page, "Save 1 set")).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page, "Save 1 set").click();

    // Group Parallels: one insert, nothing to group.
    await expect(page.getByRole("heading", { name: "Group Parallels" }).first()).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // Attributes: Build it (which asks the server to fill each empty Total Cards).
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await expect(setUpNext(page, "Build it")).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page, "Build it").click();

    // ══ BUILD, WHILE A ROW IS STILL BUILDING ══
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    const results = buildResults(page);
    // "Building…" is a server claim (the planned ledger reads "Waiting" on every row).
    await expect(results.getByRole("listitem").filter({ hasText: /: Building…$/ }).first()).toBeVisible();
    await expect(page.getByText(/^Building [01] of 2$/).first()).toBeVisible();
    await expect(page.getByText(keepOpen)).toHaveCount(0);
    const buildStep = new URL(page.url());
    expect(buildStep.searchParams.get("step"), "the Build step is in the URL").toBe("build");

    // ══ THE TAB IS CLOSED, as a person closes it ══
    let leavePrompts = 0;
    page.on("dialog", (dialog: Dialog) => {
      // Only the Convex client's in-flight warning can ask here; the person closing the tab leaves.
      if (dialog.type() === "beforeunload") leavePrompts++;
      void dialog.accept().catch(() => undefined);
    });
    const closed = page.waitForEvent("close");
    await page.close({ runBeforeUnload: true });
    await closed;
    expect(page.isClosed(), "the tab closed").toBe(true);
    test.info().annotations.push({ type: "leave prompts at close", description: String(leavePrompts) });

    // ══ A FRESH PAGE, SIGNED IN AGAIN: the Set Builder, with no Build step open anywhere ══
    const again = await context.newPage();
    await again.goto(signInUrl("/set-selector", env.WORKER_INDEX), { waitUntil: "domcontentloaded" });
    await expect(setBuilderReady(again)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(again, target);
    // The whole set's Total Cards: the Base's count, filled by the server at Build it.
    const attributes = again.getByRole("region", { name: "Set attributes panel" });
    await openAttributesPanel(again);
    await expect(attributes.getByLabel("Value for Total Cards")).toHaveValue("2");

    // The Base's cards, built with no tab open. Production's Set Builder offers Map Base on a Base
    // no marketplace links: Cancel writes nothing.
    await columnOption(again, "Variant Types", "Base").click();
    const picker = again.getByRole("dialog", { name: "Select Base Set" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(picker).toBeHidden();
    for (const card of BASE) await expect(editCardButton(again, card.number)).toBeVisible();

    // The insert's cards (built after the Base, so after the close) and its Total Cards.
    await drillToCustom(again, { ...target, variantType: "Insert", variant: INSERT.name });
    for (const card of INSERT.cards) await expect(editCardButton(again, card.number)).toBeVisible();
    await openAttributesPanel(again);
    await expect(attributes.getByLabel("Value for Total Cards")).toHaveValue("2");

    // ══ THE BUILD STEP, REOPENED: every row built, nothing asks to keep the tab open ══
    await again.goto(`${buildStep.pathname}${buildStep.search}`);
    await expect(setUpStepHeading(again, "Build")).toBeVisible();
    const ledger = buildResults(again);
    await expect(ledger.getByRole("listitem").filter({ hasText: /^Base: / })).toHaveText("Base: Built 2 cards");
    await expect(ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${INSERT.name}: `) })).toHaveText(
      `${INSERT.name}: Built 2 cards`,
    );
    await expect(again.getByText("Built 2 of 2", { exact: true }).first()).toBeVisible();
    await expect(again.getByText(keepOpen)).toHaveCount(0);
    await expectAccessible(again, { label: "Set Up wizard: Build, built with the tab closed" });

    // Navigation lives in the URL: Back returns to the Set Builder on the insert.
    await again.goBack();
    await expect(setBuilderReady(again)).toBeVisible();
    await expect(editCardButton(again, INSERT.cards[0].number)).toBeVisible();

    // ══ TIDY: the cards name catalogue players, so they go (the set and its run stand) ══
    for (const card of INSERT.cards) {
      await deleteCardButton(again, card.number).click();
      await confirmDeleteCardButton(again, card.number).click();
      await expect(editCardButton(again, card.number)).toHaveCount(0);
    }
    // Back up to the set's row (the drill opens Variant Types again), then its Base.
    await drillToCustom(again, target);
    await columnOption(again, "Variant Types", "Base").click();
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(picker).toBeHidden();
    for (const card of BASE) {
      await deleteCardButton(again, card.number).click();
      await confirmDeleteCardButton(again, card.number).click();
      await expect(editCardButton(again, card.number)).toHaveCount(0);
    }
  },
);
