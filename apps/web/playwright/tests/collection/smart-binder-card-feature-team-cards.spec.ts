// NEO-743 (R1): a smart binder can take cards by card type. Its rule's
// "Card feature" line offers the card-type chips, and a rule "this set, and
// Team cards" makes Find cards offer the set's team card and not the set's
// other card. Both cards are in Main, so only the feature line separates them.
//
// The set builder (admin) adds two cards to a hand-made set: #1 with a team
// and no player, which is born a team card (TC); #2 with neither, which is
// not. The collector marks both Have in Main, makes the binder, and Find cards
// (it opens on its own) offers #1 alone; #1 is added and lands in the binder.
// The "Which" picker lists every card feature (26, Rookie cards first, "1st
// cards (first card)" last) in two groups, "What's on it" (13) then "Card
// type" (13, "Instant replays" and "Pro Bowl cards" after "Draft picks").
// Before that, #1's Collection card detail says "Card type: Team Card" and #2's has no "Card type" row (R2). The line turned around ("Leave these out": "this set, and not
// Team cards") makes Find cards offer #2 alone, once the first binder is gone
// and #1 is back in Main.
//
// Reachability (R7, never chip a seed card): a hand-made set reaches the
// collector's Checklists once a card is beneath it
// (`checklists-drill-offers-only-levels-with-cards` proves it at the sport
// level, `card-collectors-own-cannot-be-deleted` at the set level).
//
// R7a: a per-attempt hand-made set `sbcf<token>` under the REAL Baseball ›
// 2024 › Topps, `Insert` › `Base`, no marketplace id anywhere beneath it, and
// the team `Sbm<token>` from the card form's New team dialog (both registered
// in SET-REGISTRY.md). The collector writes only the signed-in user's own
// binder and copies. Self-cleaning: each binder is deleted (its card goes back
// to Main), both copies are removed, then both cards are deleted; the set and
// the team stand.
//
// R3: the set-builder drill is `drillToCustom` (R9), the cards
// `addCardViaForm` and `createTeamInCardForm`, the collector cascade
// `drillToCollectorChecklist`. `smart-binder-find-cards` owns Find cards'
// add / turn down / sorted-slots flow; this spec owns the feature line.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady, type CustomTarget } from "../../support/set-builder";
import {
  addCardViaForm,
  confirmDeleteCardButton,
  createTeamInCardForm,
  deleteCardButton,
  editCardButton,
  escapeRe,
} from "../../support/cards";
import { confirmRemoved, drillToCollectorChecklist } from "../../support/collection";

test(
  "Collection: a smart binder's Card feature line, Team cards, finds the set's team card and not its other card",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const set = `sbcf${env.ATTEMPT_TOKEN}`;
    const team = `Sbm${env.ATTEMPT_TOKEN}`;
    const binder = `Teams${env.ATTEMPT_TOKEN}`;
    const notBinder = `Others${env.ATTEMPT_TOKEN}`;
    const teamCard = "1";
    const otherCard = "2";
    const build: CustomTarget = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: "Base",
    };
    const setLabel = `2024 ${set}`;
    // A card's label outside its checklist: the set, the insert row it sits on, its number.
    const cardHead = (num: string) => `${escapeRe(setLabel)} Base #${num}\\b`;

    // --- Set builder: a team card and a card that is not one -----------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, build);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await addCardViaForm(page, {
      cardNumber: teamCard,
      playerName: "Roster",
      beforeSubmit: () => createTeamInCardForm(page, team),
    });
    await addCardViaForm(page, { cardNumber: otherCard, playerName: "Tally" });

    // --- Collector: both cards into Main -------------------------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Collection sections" });
    const checklist = await drillToCollectorChecklist(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      checklist: { type: "Insert", name: "Base" },
    });
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    for (const num of [teamCard, otherCard]) {
      const short = `#${num}`;
      await checklist.getByRole("button", { name: `Have ${short}`, exact: true }).click();
      await expect(checklist.getByRole("button", { name: new RegExp(`^Have ${escapeRe(short)}, `) })).toBeVisible();
      // The "Added … to Main" line can sit over the next row's Have: wait for it and close it.
      const added = page.getByRole("status").filter({ hasText: `Added ${short} to Main` });
      await expect(added).toBeVisible();
      await page.getByRole("button", { name: "Dismiss message", exact: true }).click();
      await expect(added).toHaveCount(0);
    }

    // --- The card detail names the card type in words ------------------------
    // The panel also has a "Type"/"Insert" term: match terms exactly.
    const detailsFor = (num: string) => checklist.getByRole("button", { name: `Details for #${num}`, exact: true });
    const detailOf = (num: string) => page.getByRole("dialog", { name: new RegExp(`#${escapeRe(num)}\\b`) });
    const cardTypeTerm = (d: ReturnType<typeof detailOf>) => d.getByRole("term").filter({ hasText: /^Card type$/ });
    const checklistUrl = page.url();
    await detailsFor(teamCard).click();
    const teamDetail = detailOf(teamCard);
    await expect(teamDetail).toBeVisible();
    await expect(cardTypeTerm(teamDetail)).toBeVisible();
    await expect(teamDetail.getByRole("definition").filter({ hasText: /^Team Card$/ })).toBeVisible();
    await expectAccessible(page, { within: teamDetail, label: "Collection card detail, a team card's Card type row" });
    // The detail is a history step: Back closes it onto the checklist.
    await page.goBack();
    await expect(teamDetail).toBeHidden();
    expect(page.url(), "Back returns to the checklist's own address").toBe(checklistUrl);
    await expect(detailsFor(teamCard)).toBeVisible();
    // #2 has no card type: positive first (R2), the detail has drawn its rows.
    await detailsFor(otherCard).click();
    const otherDetail = detailOf(otherCard);
    await expect(otherDetail).toBeVisible();
    await expect(otherDetail.getByRole("term").filter({ hasText: /^Set$/ })).toBeVisible();
    await expect(cardTypeTerm(otherDetail)).toHaveCount(0);
    await expect(otherDetail.getByText("Team Card")).toHaveCount(0);
    await otherDetail.getByRole("button", { name: "Close card detail" }).click();
    await expect(otherDetail).toBeHidden();

    // --- A smart binder: this set, and Team cards -----------------------------
    await tabs.getByRole("link", { name: "My Binders", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=binders/);
    const shelf = page.getByRole("list", { name: "Your binders" });
    const newDialog = page.getByRole("dialog", { name: "New binder", exact: true });
    // A smart binder "this set, and <Team cards line>"; `leaveOut` turns the
    // feature line around. Returns the line's "Which" picker.
    const startFeatureBinder = async (name: string, leaveOut: boolean) => {
      await shelf.getByRole("button", { name: "New binder", exact: true }).click();
      await newDialog.getByRole("textbox", { name: "Binder name" }).fill(name);
      await newDialog.getByRole("radio", { name: /^Smart: a rule helps fill it/ }).check();
      await newDialog.getByRole("combobox", { name: "Line 1" }).selectOption({ label: "Set" });
      await newDialog.getByRole("combobox", { name: "Sets" }).fill(setLabel);
      await newDialog.getByRole("option", { name: setLabel, exact: true }).click();
      await expect(newDialog.getByRole("button", { name: `Remove ${setLabel}`, exact: true })).toBeVisible();
      await newDialog.getByRole("button", { name: "Add a line", exact: true }).click();
      await newDialog.getByRole("combobox", { name: "Line 2" }).selectOption({ label: "Card feature" });
      const which = newDialog.getByRole("combobox", { name: "Which", exact: true });
      await which.selectOption({ label: "Team cards" });
      await expect(which.getByRole("option", { name: "Team cards", exact: true })).toHaveJSProperty("selected", true);
      // Each line has its own "Leave these out": scope to line 2's item.
      const line2 = newDialog
        .getByRole("list", { name: "Rule lines" })
        .getByRole("listitem")
        .filter({ has: page.getByRole("combobox", { name: "Line 2" }) });
      const leave = line2.getByRole("checkbox", { name: "Leave these out" });
      if (leaveOut) await leave.check();
      await expect(leave).toBeChecked({ checked: leaveOut });
      return which;
    };
    const deleteBinder = async (name: string) => {
      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      await page.getByRole("button", { name: `Rename or delete ${name}`, exact: true }).click();
      await page
        .getByRole("dialog", { name: `Rename or delete ${name}`, exact: true })
        .getByRole("button", { name: "Delete this binder" })
        .click();
      const confirm = page.getByRole("dialog", { name: `Delete ${name}?`, exact: true });
      await expect(confirm.getByText("Its 1 card goes back to Main. You can't undo this.")).toBeVisible();
      await confirm.getByRole("button", { name: "Yes, delete it" }).click();
      await expect(confirm).toBeHidden();
      // The confirm and the binder leave with the optimistic removal; the notice
      // is the server's answer. Wait for it before the next press: a New binder
      // dialog opened before the answer is shut by it.
      await expect(
        page.getByRole("status").filter({ hasText: `${name} is off the shelf. Its card went back to Main.` }),
      ).toBeVisible();
      await expect(shelf.getByRole("button", { name: new RegExp(`^${escapeRe(name)},`) })).toHaveCount(0);
    };

    const which = await startFeatureBinder(binder, false);
    // Every card feature is offered, in the picker's order.
    const features = which.getByRole("option");
    await expect(features).toHaveCount(26);
    await expect(features.first()).toHaveText("Rookie cards");
    await expect(features.last()).toHaveText("1st cards (first card)");
    // Two groups: what's on the card, then its card type. In a closed select
    // Playwright exposes the options but not their optgroups (includeHidden),
    // and it does not name an optgroup from its label as Chromium does, so the
    // label, the text shown over each group, is read off the group.
    const groups = which.getByRole("group", { includeHidden: true });
    await expect(groups).toHaveCount(2);
    await expect(groups.first()).toHaveAttribute("label", "What's on it");
    await expect(groups.first().getByRole("option")).toHaveCount(13);
    await expect(groups.last()).toHaveAttribute("label", "Card type");
    await expect(groups.last().getByRole("option")).toHaveCount(13);
    await expect(groups.last().getByRole("option").first()).toHaveText("Team cards");
    // IR and PB (NEO-743) follow Draft picks, before the 1st label.
    await expect(groups.last().getByRole("option").nth(9)).toHaveText("Draft picks");
    await expect(groups.last().getByRole("option").nth(10)).toHaveText("Instant replays");
    await expect(groups.last().getByRole("option").nth(11)).toHaveText("Pro Bowl cards");
    await expectAccessible(page, { within: newDialog, label: "New smart binder, a Team cards line" });
    await newDialog.getByRole("button", { name: "Put it on the shelf" }).click();
    await expect(newDialog).toBeHidden();

    // --- Find cards opens by itself: the team card, never the other ----------
    const find = page.getByRole("dialog", { name: `Find cards for ${binder}`, exact: true });
    const addTeamCard = find.getByRole("button", {
      name: new RegExp(`^Add ${cardHead(teamCard)}.* from Main$`),
    });
    const addOtherCard = find.getByRole("button", {
      name: new RegExp(`^Add ${cardHead(otherCard)}.* from Main$`),
    });
    // The rule said in words names the feature line.
    await expect(find.getByText(`Cards you already have that fit: 2024 Topps ${set}, and team cards.`, { exact: true })).toBeVisible();
    await expect(addTeamCard).toBeVisible();
    await expect(addOtherCard).toHaveCount(0);
    await expectAccessible(page, { within: find, label: "Find cards for a Team cards binder" });
    await addTeamCard.click();
    await expect(addTeamCard).toHaveCount(0);
    await find.getByRole("button", { name: "Done" }).click();
    await expect(find).toBeHidden();

    // The team card sits in the binder.
    await expect(page.getByRole("heading", { level: 2, name: binder, exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: new RegExp(`^${cardHead(teamCard)}`) }),
    ).toBeVisible();

    // --- The line turned around: this set, and not Team cards ---------------
    // Deleting the first binder puts #1 back in Main, so its absence below is
    // the rule's doing, not the card being elsewhere.
    await deleteBinder(binder);
    await startFeatureBinder(notBinder, true);
    await newDialog.getByRole("button", { name: "Put it on the shelf" }).click();
    await expect(newDialog).toBeHidden();
    const findNot = page.getByRole("dialog", { name: `Find cards for ${notBinder}`, exact: true });
    const addOther = findNot.getByRole("button", {
      name: new RegExp(`^Add ${cardHead(otherCard)}.* from Main$`),
    });
    const addTeam = findNot.getByRole("button", {
      name: new RegExp(`^Add ${cardHead(teamCard)}.* from Main$`),
    });
    await expect(
      findNot.getByText(`Cards you already have that fit: 2024 Topps ${set}, and not team cards.`, { exact: true }),
    ).toBeVisible();
    await expect(addOther).toBeVisible();
    await expect(addTeam).toHaveCount(0);
    await addOther.click();
    await expect(addOther).toHaveCount(0);
    await findNot.getByRole("button", { name: "Done" }).click();
    await expect(findNot).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: notBinder, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^${cardHead(otherCard)}`) })).toBeVisible();

    // --- Cleanup: delete the binder, remove both copies, delete both cards ---
    await deleteBinder(notBinder);

    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "All" });
    for (const num of [teamCard, otherCard]) {
      const short = `#${num}`;
      await checklist.getByRole("button", { name: new RegExp(`^Have ${escapeRe(short)}, `) }).click();
      await expect(checklist.getByRole("button", { name: `Have ${short}`, exact: true })).toBeVisible();
      // The un-Have flips optimistically: the server's notice is the proof (NEO-603).
      await confirmRemoved(page.getByRole("main"), `Removed ${short}, Raw, Excellent`);
    }

    await drillToCustom(page, build);
    for (const num of [teamCard, otherCard]) {
      await deleteCardButton(page, num).click();
      await confirmDeleteCardButton(page, num).click();
      await expect(editCardButton(page, num)).toHaveCount(0);
    }
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
