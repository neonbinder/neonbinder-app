// ONE FEATURE (R1, NEO-729; Jason, 2026-12-03: "BSC has a bunch of these inserts listed as parallels
// instead of inserts. I want them in the right place in NB because NB trusts our data as correct, but
// we also need to be able to map it so that it falls into the parallel filter in BSC."): on the Set Up
// wizard's Reconcile parallels step, a BuySportsCards "parallel" that is really an insert is filed as
// a new insert, and it stays linked to BSC's PARALLEL filter, so its checklist fetch reads its cards.
//
// R2:
// - The control: every unsaved Ready set reads "File as: Parallel" with its own `Change where <set> is
//   filed`; unfolded, the group "File as, <set>" offers `File <set> as a parallel` (checked) and
//   `File <set> as a new insert` (the set's Insert type holds no insert with no BSC link yet, so no
//   "Add <set> to insert …" radio). Choosing folds it to "File as: New insert". axe reads it unfolded.
// - Filing: BSC's "1991 Topps Baseball 35th Anniversary Chrome Autographs" and one of its refractors
//   are made their own sets from BSC's Pending list and filed as new inserts; the checklist's
//   `BASE CARDS GOLD` rides on BSC's "Gold", left as a parallel. "Save 3 sets" files the two under
//   Insert and Gold under Parallel (the Set Builder's columns say so at the end).
// - The link survives an Inserts re-sync: Reconcile inserts is reopened from the rail, lists the two
//   filed sets in Ready, and its own "Save N sets" stores the Inserts again (the store's unlink pass
//   runs over every Insert row: a row whose BSC id the insert list does not return would be detached).
// - Group Parallels: the refractor goes under the autographs insert.
// - The proof that BSC's parallel filter is kept: the autographs insert's card checklist, fetched in
//   the Set Builder with its captured checklist uploaded, saves all 76 of BSC's cards (a dropped link
//   or a wrong filter, `variant=insert`, answers no card: the fetch would keep the checklist's rows
//   alone and say so) and every card carries its BSC source.
// - Back steps through the URL at the step changes the spec makes.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Baseball → 2026 → Topps › Topps Update"): a REAL set, because the
// feature is a BSC link kept on an NB insert, and a hand-made set never carries a marketplace id. This
// spec is its SOLE WRITER and is FRESH-ONLY: the door must read "Set up this set" (a re-run on the same
// seed fails there by name: re-seed first). It writes the set's pasted checklist (BASE CARDS and BASE
// CARDS GOLD, two real Base cards each), the Base mapping, the Parallel `Gold`, the two filed inserts,
// the grouping and the 76 committed cards. Nothing is removed: the next seed is its cleanup. BSC is the
// fake (NEO-552); its recordings hold the set's lists, the Base check's reads, and the autographs'
// results. The autographs' 76 rows are captured from BSC (`capture-bsc-checklist-teams.mjs`), so no
// card is asked of BSC one by one.
//
// Desktop and mobile: the same steps and names; on a phone the rail is behind the step disclosure.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { columnOption, columnSearch, drillToSet, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  CHECKLISTS,
  savedLine,
  setChecklistPanel,
  settleChecklistFetch,
  usePublishersChecklist,
} from "../../support/published-checklist";
import { expandReady, setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";
import { saveForLater, settleWalkAfterCommit } from "../../support/tidy-walk";

const TARGET = { sport: "Baseball", year: "2026", manufacturer: "Topps", set: "Topps Update" } as const;
/** BSC lists it under `variant=parallel`; it is an insert (its own 76 cards, not the Base's 352). */
const AUTOS = "1991 Topps Baseball 35th Anniversary Chrome Autographs";
/** One of its refractors, also a BSC parallel. */
const REFRACTOR = `${AUTOS} Red Refractor`;
/** A real Base parallel, auto-paired with the checklist's BASE CARDS GOLD: it stays a parallel. */
const GOLD = "Gold";

/** Two real Base cards, and the same two as the Gold parallel: the checklist the wizard is given. */
const CHECKLIST = [
  "BASE CARDS",
  "US13 Danny Jansen - Texas Rangers",
  "US100 Andrew McCutchen - Texas Rangers",
  "BASE CARDS GOLD",
  "US13 Danny Jansen - Texas Rangers",
  "US100 Andrew McCutchen - Texas Rangers",
  "",
].join("\n");

test(
  "Set Up wizard Reconcile parallels — a BSC parallel that is really an insert is filed as a new insert and keeps BSC's parallel filter, so its fetch saves its cards (NEO-729)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: the real 2026 Topps Update, brand new (R9: drillToSet) ══
    await drillToSet(page, env, TARGET);
    // Fresh-only: a run on this seed already began the set's run ("Continue set up").
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();
    await door.click();

    // The rail: on a phone it is behind a disclosure naming the step.
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    const railStep = (label: string) => rail.getByRole("link", { name: new RegExp(`^${label}\\s*,`) });
    const goToStep = async (from: string, label: string) => {
      if (isMobile) {
        const disclosure = page.getByRole("button", { name: new RegExp(`^${from} · \\d of 8$`) });
        await disclosure.click();
        await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      }
      await railStep(label).click();
    };

    // ══ 1. CHECKLIST: pasted, two sections ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview.getByRole("textbox", { name: "Paste the set's checklist" }).fill(CHECKLIST);
    await expect(preview.getByText("2 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("4 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ 2. FETCH runs on in the background (one BSC read per line, every insert and parallel of a
    // large set); this spec needs none of it, so it goes straight to Reconcile parallels by the rail. ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();

    // ══ 3. RECONCILE PARALLELS ══
    await goToStep("Fetch from marketplaces", "Reconcile parallels");
    await expect(page).toHaveURL(/[?&]step=parallels(&|$)/);
    const reconcile = page.getByRole("group", { name: "Reconcile Parallels", exact: true });
    await expect(reconcile.getByRole("heading", { name: "Reconcile Parallels", exact: true, level: 2 })).toBeVisible();
    // BASE CARDS GOLD rides on BSC's Gold: a Ready set, unsaved.
    await expandReady(reconcile);
    await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${GOLD}`, exact: true })).toBeVisible();

    // BSC's autographs and the refractor, made their own sets from BSC's Pending list. The Base check
    // (NEO-325) has no Base cards to compare with here, so it sets nothing aside: both stay listed.
    await reconcile.getByRole("textbox", { name: "Filter BSC items", exact: true }).fill(AUTOS);
    for (const name of [AUTOS, REFRACTOR]) {
      const own = reconcile.getByRole("button", { name: `Make its own set: ${name}`, exact: true });
      await own.click();
      await expect(own).toHaveCount(0);
      await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
    }

    // ══ 4. FILE AS: each unsaved Ready set reads "File as: Parallel" ══
    await expect(reconcile.getByText("File as: Parallel", { exact: true })).toHaveCount(3);
    const change = (name: string) => reconcile.getByRole("button", { name: `Change where ${name} is filed`, exact: true });
    const fileAs = (name: string) => reconcile.getByRole("radiogroup", { name: `File as, ${name}`, exact: true });
    for (const name of [GOLD, AUTOS, REFRACTOR]) await expect(change(name)).toBeVisible();

    await change(AUTOS).click();
    const autosChoices = fileAs(AUTOS);
    await expect(autosChoices).toBeVisible();
    await expect(autosChoices.getByRole("radio")).toHaveCount(2);
    await expect(autosChoices.getByRole("radio", { name: `File ${AUTOS} as a parallel`, exact: true })).toHaveAttribute("aria-checked", "true");
    const asInsert = autosChoices.getByRole("radio", { name: `File ${AUTOS} as a new insert`, exact: true });
    await expect(asInsert).toHaveAttribute("aria-checked", "false");
    // Focus moves into the list on open (the checked radio is the one Tab stop).
    await expect(autosChoices.getByRole("radio", { name: `File ${AUTOS} as a parallel`, exact: true })).toBeFocused();
    await expectAccessible(page, { label: "Set Up wizard: Reconcile parallels, File as unfolded" });
    await asInsert.click();
    await expect(autosChoices).toHaveCount(0);
    await expect(change(AUTOS)).toBeFocused();

    // The refractor by keyboard: Enter opens, an arrow moves, Enter chooses and folds.
    await change(REFRACTOR).focus();
    await page.keyboard.press("Enter");
    const refractorChoices = fileAs(REFRACTOR);
    await expect(refractorChoices.getByRole("radio", { name: `File ${REFRACTOR} as a parallel`, exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(refractorChoices.getByRole("radio", { name: `File ${REFRACTOR} as a new insert`, exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Enter");
    await expect(refractorChoices).toHaveCount(0);
    await expect(change(REFRACTOR)).toBeFocused();

    await expect(reconcile.getByText("File as: New insert", { exact: true })).toHaveCount(2);
    await expect(reconcile.getByText("File as: Parallel", { exact: true })).toHaveCount(1);
    await expectAccessible(page, { label: "Set Up wizard: Reconcile parallels, two sets filed as new inserts" });

    const saveParallels = setUpFooter(page).getByRole("button", { name: "Save 3 sets", exact: true });
    await expect(saveParallels).not.toHaveAttribute("aria-disabled", "true");
    await saveParallels.click();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);

    // ══ 5. RECONCILE INSERTS AGAIN: the filed sets are Inserts, and a save keeps their link ══
    await goToStep("Group Parallels", "Reconcile inserts");
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    const inserts = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
    await expect(inserts.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expandReady(inserts);
    for (const name of [AUTOS, REFRACTOR]) {
      await expect(inserts.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
    }
    // Inserts offer no "File as" (the control is the Parallels step's).
    await expect(inserts.getByRole("button", { name: /^Change where .* is filed$/ })).toHaveCount(0);
    const saveInserts = setUpFooter(page).getByRole("button", { name: "Save 2 sets", exact: true });
    await expect(saveInserts).not.toHaveAttribute("aria-disabled", "true");
    await saveInserts.click();
    // The save's Next stops on Reconcile parallels: its checklist still has BASE CARDS pending (the
    // Base was mapped from BSC when the wizard opened, not from the checklist; NEO-724: a Reconcile
    // step is checked only with 0 pending). The rail goes on to Group Parallels.
    const parallelsAgain = page.getByRole("group", { name: "Reconcile Parallels", exact: true });
    await expect(parallelsAgain.getByRole("heading", { name: "Reconcile Parallels", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=parallels(&|$)/);
    // The Inserts store kept both links: no "No longer listed on BSC" notice held the step (the BSC
    // insert list never returns these ids; they are BSC parallels). Paired with the heading above.
    await expect(page.getByText(/^No longer listed on BSC/)).toHaveCount(0);
    // The filed sets are not offered as parallels again (they are BSC-linked Inserts now).
    await parallelsAgain.getByRole("textbox", { name: "Filter BSC items", exact: true }).fill(AUTOS);
    await expect(parallelsAgain.getByRole("button", { name: `Make its own set: ${REFRACTOR}`, exact: true })).toHaveCount(0);
    await expect(parallelsAgain.getByRole("button", { name: `Make its own set: ${AUTOS} Orange Refractor`, exact: true })).toBeVisible();
    await goToStep("Reconcile parallels", "Group Parallels");
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);

    // ══ 6. GROUP PARALLELS: the refractor under the autographs ══
    // The step suggests it already (the refractor's name is the autographs' name plus a colour): the
    // refractor sits in the autographs' box, marked Suggested, and Save writes it.
    const group = page.getByRole("group", { name: "Group Parallels", exact: true });
    const autosBox = group.getByRole("group", { name: `Parallels of "${AUTOS}"`, exact: true });
    await expect(autosBox.getByRole("checkbox", { name: `Select ${REFRACTOR}`, exact: true })).toBeVisible();
    await expect(autosBox.getByText("Suggested", { exact: true })).toBeVisible();
    await expect(group.getByRole("button", { name: "Accept all suggestions (1)", exact: true })).toBeVisible();
    const saveGroup = setUpFooter(page).getByRole("button", { name: /^Save 1 change$/ });
    await expect(saveGroup).not.toHaveAttribute("aria-disabled", "true");
    await saveGroup.click();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    // Back reopens Group Parallels: the refractor is the autographs' parallel now, saved, no longer a suggestion.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(autosBox.getByRole("checkbox", { name: `Select ${REFRACTOR}`, exact: true })).toBeVisible();
    await expect(autosBox.getByText("Suggested", { exact: true })).toHaveCount(0);
    await expect(group.getByRole("button", { name: /^Accept all suggestions/ })).toHaveCount(0);

    // ══ 7. THE SET BUILDER: under Insert, and its fetch reads BSC's parallel filter ══
    await drillToSet(page, env, TARGET);
    await columnOption(page, "Variant Types", "Parallel").click();
    await expect(columnOption(page, "Parallels", GOLD)).toBeVisible();
    await columnSearch(page, "Parallels").fill(AUTOS);
    await expect(columnOption(page, "Parallels", AUTOS)).toHaveCount(0);
    await page.goBack();
    await columnOption(page, "Variant Types", "Insert").click();
    await expect(columnOption(page, "Inserts", AUTOS)).toBeVisible();
    await expect(columnOption(page, "Inserts", REFRACTOR)).toHaveCount(0);
    await columnOption(page, "Inserts", AUTOS).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    const facts = await usePublishersChecklist(page, CHECKLISTS.toppsUpdate2026ChromeAutographs1991);
    await syncChecklistButton(page).click();
    await settleChecklistFetch(page, env, { facts, what: `${AUTOS}'s fetch` });
    const saved = savedLine(page, facts.rows);
    // Every card is an autograph whose format nobody has said yet (pink), so the Tidy Up walk opens
    // after the save; it is left with "Save for later", which writes nothing.
    expect(await settleWalkAfterCommit(page, saved, { opens: true })).toBe(true);
    await saveForLater(page);
    // BSC answered under its parallel filter: all 76 cards came back from BSC and paired with the
    // checklist's rows. A dropped link or an insert filter answers none, and the line would say the
    // checklist alone was in play.
    await expect(saved).toContainText(
      /^Saved 76 cards\. BSC and your checklist agreed on every one, so Match Cards sat this one out\./,
    );
    await expect(page.getByRole("heading", { name: "Cards (76)", exact: true })).toBeVisible();
    // Any one saved card wears its BSC source: BSC's own name for the set.
    await expect(page.getByTitle(`BSC source: ${AUTOS}`, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(`Attributes for ${AUTOS} (Insert)`, { exact: true })).toBeVisible();
  },
);
