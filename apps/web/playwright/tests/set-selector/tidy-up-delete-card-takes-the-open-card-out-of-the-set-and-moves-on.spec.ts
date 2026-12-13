// R1 - ONE feature (NEO-681, Jason 2026-11-28: "in Tidy Up we simply add a
// 'Delete Card' button that literally just deletes the card from NB. The admin
// can use it when BSC messes up."): the walk's footer "Delete card" deletes the
// open card in two presses and moves the walk on.
//
// The contract, each step proved here:
//   * "Delete card" sits in the footer directly after Back (Tab from Back lands
//     on it). Press 1 turns the SAME control into "Confirm delete" (focus stays
//     on it); press 2 calls the production delete (`selectorOptions.deleteCard`).
//   * Escape on the armed control disarms it and does NOT close the walk; so
//     does moving focus away (blur).
//   * A card a collector owns is refused in words, as an alert in the walk
//     ("Hold up! A collector has this card, so it stays in the catalog."): the
//     card stays on screen, the count does not move, focus is back on
//     "Delete card".
//   * After a delete the walk REPLACES its address with the next card (history
//     does not grow), says "Card #<n> deleted." to a screen reader, and "N cards
//     left" counts one fewer. Browser Back, and footer Back, land on the card
//     before the deleted one; browser Forward from there returns to the card that
//     took the deleted one's place (the deleted card's entry now holds it).
//   * The end screen has no "Delete card".
//   * After the walk closes, the checklist has no deleted card, and the pill
//     counts one fewer.
//
// The flow, on three hand-added cards, every one pink (no team on any; walk
// order is the card number):
//   #1 is owned by the worker's own account (marked Have through /collection,
//      as card-collectors-own-cannot-be-deleted does), so its delete is refused.
//      It also hosts the disarm checks (Escape, blur) and the axe on the armed
//      state. Then Skip.
//   #2 Delete card -> Confirm delete: the walk lands on #3 and its bar goes from
//      one card of three to one of two (NEO-681: a delete never marks a card
//      passed, so only the card leaving the plan can turn 1 of 3 into 1 of 2).
//   Browser Back -> #1; Forward -> #3; footer Back -> #1; Skip -> #3 (never #2);
//   Skip -> end screen ("0 cards fixed, 2 skipped"), no Delete card on it.
//
// R2 - every move is proved by the card that lands (its header line and the
// address); every negative (`toHaveCount(0)`, the walk still visible) sits beside
// a positive. The refusal is proved by the alert AND by #1 still on screen with
// the bar unmoved; the delete by the bar at one card of two, the sr-only line, the pill and
// the checklist row gone.
//
// Locators (GUIDE "Locators: names, substrings and scope"): the checklist rows
// behind the walk carry "Delete card <n>" / "Confirm delete card <n>"; every
// walk control is scoped to the walk dialog and named exactly.
//
// Desktop and mobile - the walk is full-screen on a phone with the same controls
// and names; nothing branches. axe (light and dark, `expectAccessible`) on the
// armed state and on the refused state (the alert on screen).
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `tdk<token>` under the REAL
// Baseball > 2024 > Topps, `Insert` > `Base`, no marketplace id anywhere beneath
// it (SET-REGISTRY.md, prefix `tdk`). Three hand-added cards; card #2 is DELETED
// by the feature under test (the set is this attempt's alone and no other spec
// reads it). Self-cleaning: the collector's copy of #1 is removed through the UI
// at the end; the set and its two other cards stand.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, editCardButton, escapeRe } from "../../support/cards";
import { collectorCascade, confirmRemoved } from "../../support/collection";
import {
  expectWalkLeft,
  expectTidyEndScreen,
  needsYouPill,
  openTidyWalk,
  skipCard,
  tidyCardHeader,
  tidyFooterButton,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

test(
  "Tidy Up's Delete card deletes the open card in two presses and moves on; Escape or blur disarms it; a collector's card is refused",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const token = env.ATTEMPT_TOKEN;
    const set = `tdk${token}`;
    const cardA = { number: "1", name: `DelA${token}` };
    const cardB = { number: "2", name: `DelB${token}` };
    const cardC = { number: "3", name: `DelC${token}` };
    const refusal = "Hold up! A collector has this card, so it stays in the catalog.";
    const header = (card: { number: string; name: string }) => `#${card.number} · ${card.name}`;
    const pinkBadge = (n: string) =>
      page.getByRole("img", { name: new RegExp(`^Card ${escapeRe(n)}(, .*)? needs attention: no team on this card yet$`) });
    const tidyAt = (id: string) => new RegExp(`[?&]tidy=${escapeRe(id)}(&|$)`);
    const tidyParam = () => new URL(page.url()).searchParams.get("tidy") ?? "";
    const walk = tidyWalk(page);
    const title = tidyUpName({ year: "2024", set });
    // The walk's own controls; the rows behind it say "Delete card <n>", so scope + exact.
    const deleteCard = walk.getByRole("button", { name: "Delete card", exact: true });
    const confirmDelete = walk.getByRole("button", { name: "Confirm delete", exact: true });
    const build = { sport: "Baseball", year: "2024", manufacturer: "Topps", set, variantType: "Insert", variant: "Base" };

    // ── The set: three hand-added cards, all pink ──
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, build);
    await addCardViaForm(page, { cardNumber: cardA.number, playerName: cardA.name });
    await addCardViaForm(page, { cardNumber: cardB.number, playerName: cardB.name });
    await addCardViaForm(page, { cardNumber: cardC.number, playerName: cardC.name });
    await expect(pinkBadge(cardA.number)).toBeVisible();
    await expect(pinkBadge(cardB.number)).toBeVisible();
    await expect(pinkBadge(cardC.number)).toBeVisible();
    await expect(needsYouPill(page)).toHaveText("3 need you, 3 to fix");

    // ── A collector owns #1: the worker's own account marks it Have in /collection ──
    const { cascade, drill } = collectorCascade(page);
    const checklist = page.getByRole("region", { name: `2024 ${set} Base`, exact: true });
    const shortA = `#${cardA.number}`;
    const openCollectorChecklist = async () => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
      await drill("Sports", "Baseball");
      await drill("Years", "2024");
      await drill("Brands", "Topps");
      await expect(
        cascade.getByRole("listbox", { name: "Sets" }).getByRole("option").filter({ has: page.getByText(set, { exact: true }) }),
      ).toBeVisible();
      await drill("Sets", set);
      await drill("Variant Types", "Insert");
      await drill("Insert", "Base");
    };
    await openCollectorChecklist();
    const haveOff = checklist.getByRole("button", { name: `Have ${shortA}`, exact: true, pressed: false });
    await expect(haveOff).toBeVisible();
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await haveOff.click();
    await expect(checklist.getByRole("button", { name: `Have ${shortA}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
    // The toggle flips optimistically; the notice is the server's answer (the copy is stored).
    await expect(page.getByRole("status").filter({ hasText: `Added ${shortA} to Main` })).toBeVisible();

    // ── Into the walk from the Set Builder's checklist ──
    await drillToCustom(page, build);
    await expect(needsYouPill(page)).toHaveText("3 need you, 3 to fix");
    await openTidyWalk(page, { title });
    await expect(tidyCardHeader(page, header(cardA))).toBeVisible();
    await expectWalkLeft(page, 3, 3);
    const idA = tidyParam();
    expect(idA, "the walk's position is in the address").not.toBe("");

    // Directly after Back: Tab from Back lands on Delete card.
    const back = tidyFooterButton(page, "back");
    await expect(back).toBeVisible();
    await back.focus();
    await page.keyboard.press("Tab");
    await expect(deleteCard, "Delete card is the next control after Back").toBeFocused();

    // ── Press 1 arms: the same control now reads "Confirm delete", focus still on it ──
    await deleteCard.click();
    await expect(confirmDelete).toBeFocused();
    await expect(deleteCard).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk with Delete card armed" });
    await expect(confirmDelete, "still armed after the axe pass").toBeFocused();

    // ── Escape on the armed control disarms it; the walk stays open on #1 ──
    await page.keyboard.press("Escape");
    await expect(deleteCard).toBeFocused();
    await expect(confirmDelete).toHaveCount(0);
    await expect(walk).toBeVisible();
    await expect(tidyCardHeader(page, header(cardA))).toBeVisible();
    await expect(page).toHaveURL(tidyAt(idA));

    // ── Blur disarms it too ──
    await deleteCard.click();
    await expect(confirmDelete).toBeVisible();
    await tidyCardHeader(page, header(cardA)).click();
    await expect(deleteCard).toBeVisible();
    await expect(confirmDelete).toHaveCount(0);

    // ── A collector's card is refused: said as an alert, the card stays, focus back on Delete card ──
    await deleteCard.click();
    await confirmDelete.click();
    const refused = walk.getByRole("alert").filter({ hasText: refusal });
    await expect(refused).toHaveText(refusal);
    await expect(deleteCard).toBeFocused();
    await expect(confirmDelete).toHaveCount(0);
    await expect(tidyCardHeader(page, header(cardA))).toBeVisible();
    await expect(page).toHaveURL(tidyAt(idA));
    await expectWalkLeft(page, 3, 3);
    // axe on the walk with the refusal said (the alert is the new state on screen).
    await expectAccessible(page, { within: walk, label: "Tidy Up walk with a collector's card refused" });
    await expect(refused).toHaveText(refusal);

    // ── Skip #1; on #2, Delete card -> Confirm delete lands on #3 and the deleted card's share fills the bar (the total stays three) ──
    await skipCard(page);
    await expect(tidyCardHeader(page, header(cardB))).toBeVisible();
    await expectWalkLeft(page, 2, 3);
    // A new card starts unarmed, with no refusal said about the one before.
    await expect(refused).toHaveCount(0);
    const idB = tidyParam();
    expect(idB).not.toBe(idA);
    await deleteCard.click();
    await confirmDelete.click();
    await expect(tidyCardHeader(page, header(cardC))).toBeVisible();
    await expect(tidyCardHeader(page, header(cardB))).toHaveCount(0);
    await expect(page).not.toHaveURL(tidyAt(idB));
    await expect(page).not.toHaveURL(tidyAt(idA));
    const idC = tidyParam();
    await expectWalkLeft(page, 1, 3);
    await expect(walk.getByRole("status").filter({ hasText: /^Card #2 deleted\.$/ })).toHaveCount(1);
    // The card that arrives is unarmed.
    await expect(deleteCard).toBeVisible();
    await expect(confirmDelete).toHaveCount(0);

    // ── History did not grow: browser Back lands on #1, Forward on #3 (#2's entry now holds #3) ──
    await page.goBack();
    await expect(tidyCardHeader(page, header(cardA))).toBeVisible();
    await expect(page).toHaveURL(tidyAt(idA));
    await page.goForward();
    await expect(tidyCardHeader(page, header(cardC))).toBeVisible();
    await expect(page).toHaveURL(tidyAt(idC));
    // ...and footer Back lands on #1 too.
    await tidyFooterButton(page, "back", { usable: true }).click();
    await expect(tidyCardHeader(page, header(cardA))).toBeVisible();
    await expect(page).toHaveURL(tidyAt(idA));

    // ── Skip goes past the deleted #2 to #3, then to the end screen: no Delete card there ──
    await skipCard(page);
    await expect(tidyCardHeader(page, header(cardC))).toBeVisible();
    await skipCard(page);
    await expectTidyEndScreen(page, { fixed: 0, skipped: 2 });
    await expect(tidyFooterButton(page, "done")).toBeVisible();
    await expect(deleteCard).toHaveCount(0);
    await expect(confirmDelete).toHaveCount(0);
    await tidyFooterButton(page, "done").click();
    await expect(walk).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]tidy=/);

    // ── The checklist: no #2, the pill counts the two cards left ──
    await expect(needsYouPill(page)).toHaveText("2 need you, 2 to fix");
    await expect(editCardButton(page, cardA.number)).toBeVisible();
    await expect(editCardButton(page, cardC.number)).toBeVisible();
    await expect(editCardButton(page, cardB.number)).toHaveCount(0);
    await expect(pinkBadge(cardB.number)).toHaveCount(0);

    // ── Clean up: the collector lets go of #1 ──
    await openCollectorChecklist();
    await checklist.getByRole("button", { name: `Details for ${shortA}`, exact: true }).click();
    const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(set)}.*#${escapeRe(cardA.number)}`) });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${shortA}` });
    await yourCopies.getByRole("button", { name: `Remove ${shortA}, Raw, Excellent`, exact: true }).click();
    await confirmRemoved(drawer, `Removed ${shortA}, Raw, Excellent`);
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
  },
);
