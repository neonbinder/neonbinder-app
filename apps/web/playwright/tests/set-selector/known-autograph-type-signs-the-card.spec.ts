// NEO-978 (R1): a card whose autograph type is known (On Card or Sticker) is a
// signed card. The type set on an insert's attributes panel puts the AU chip on
// a card added under it and, through Update Cards, on a card already there, each
// with AUTO in its title; taking AU off a card clears its type.
//
// The flow, on one hand-made insert:
//   1. card #1 is added while the insert says nothing about autographs: no AU,
//      no AUTO in its title;
//   2. Autographed is set to Sticker on the insert's panel; card #1 is still
//      unsigned (a row edit never touches a card) and card #2, added now, is
//      born with AU pressed, Sticker picked and AUTO in its title;
//   3. Update Cards: "Update 1 card?" (the confirm counts only cards that would
//      change; card #2 already matches) ends "Updated 1 card" and card #1 now
//      has AU, Sticker and AUTO; pressed again there is nothing to update;
//   4. AU off on card #1 takes the choices away; AU on again offers them with
//      neither picked, and a reload says the same: the type went with the chip.
//
// What turns this red: a build or an Update Cards run that saves the type with
// no AU; a title built before the chip went on; a second run that finds work; an
// AU-off that leaves the type behind.
//
// R7a: per-attempt hand-made set `kat<token>` under the REAL Baseball › 2024 ›
// Topps, `Insert` › `Base`, no marketplace id beneath it (SET-REGISTRY.md). R7:
// both cards are deleted at the end; the set stands. Names are kept short so
// AUTO fits the 80-character title. The flow is the same on desktop and mobile.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, openAttributesPanel, setBuilderReady } from "../../support/set-builder";
import {
  addCardViaForm,
  confirmDeleteCardButton,
  deleteCardButton,
  editCardButton,
  escapeRe,
} from "../../support/cards";

/** One card's drawer, opened from its row. */
async function openCard(page: Page, cardNumber: string) {
  await editCardButton(page, cardNumber).click();
  const drawer = page.getByRole("dialog", { name: new RegExp(`^Card #${escapeRe(cardNumber)}$`) });
  await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toBeVisible();
  return {
    drawer,
    au: drawer
      .getByRole("group", { name: "Card attributes", exact: true })
      .getByRole("button", { name: "Toggle AU", exact: true }),
    sticker: drawer.getByRole("button", { name: "Value for Autographed: Sticker", exact: true }),
    onCard: drawer.getByRole("button", { name: "Value for Autographed: On card", exact: true }),
    title: drawer.getByRole("textbox", { name: "Card title", exact: true }),
  };
}

async function closeCard(drawer: Locator): Promise<void> {
  await drawer.getByRole("button", { name: "Done editing card" }).click();
  await expect(drawer).toBeHidden();
}

async function expectUnsigned(page: Page, cardNumber: string): Promise<void> {
  const { drawer, au, sticker, onCard, title } = await openCard(page, cardNumber);
  await expect(au).toHaveAttribute("aria-pressed", "false");
  await expect(sticker).toHaveCount(0);
  await expect(onCard).toHaveCount(0);
  await expect(title).toHaveValue(new RegExp(`#${escapeRe(cardNumber)}\\b`));
  await expect(title).not.toHaveValue(/\bAUTO\b/);
  await closeCard(drawer);
}

async function expectSignedSticker(page: Page, cardNumber: string, label: string): Promise<void> {
  const { drawer, au, sticker, onCard, title } = await openCard(page, cardNumber);
  await expect(au).toHaveAttribute("aria-pressed", "true");
  await expect(sticker).toHaveAttribute("aria-pressed", "true");
  await expect(onCard).toHaveAttribute("aria-pressed", "false");
  await expect(title).toHaveValue(/\bAUTO\b/);
  await expectAccessible(page, { within: drawer, label });
  await closeCard(drawer);
}

test(
  "A known autograph type signs the card: an insert set to Sticker gives AU and AUTO to a new card and, through Update Cards, to an old one, and AU off clears the type",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `kat${env.ATTEMPT_TOKEN}`,
      variantType: "Insert",
      variant: "Base",
    });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ══ 1. A card from before anyone said how these are signed ══
    await addCardViaForm(page, { cardNumber: "1", playerName: "Ink" });
    await expectUnsigned(page, "1");

    // ══ 2. The insert is set to Sticker: a new card is born signed ══
    await openAttributesPanel(page);
    const rowSticker = page
      .getByLabel("Set feature Autographed", { exact: true })
      .getByRole("button", { name: "Value for Autographed: Sticker", exact: true });
    await rowSticker.click();
    await expect(rowSticker).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("status").getByText("Saved Autographed", { exact: true })).toBeVisible();
    await expectUnsigned(page, "1");
    await addCardViaForm(page, { cardNumber: "2", playerName: "Pen" });
    await expectSignedSticker(page, "2", "Card drawer: a card born signed by its insert's autograph type");

    // ══ 3. Update Cards signs the card that was already there, once ══
    const updateCards = page.getByRole("button", { name: "Update Cards", exact: true });
    await updateCards.click();
    const confirm = page.getByRole("dialog", { name: "Update 1 card?", exact: true });
    await confirm.getByRole("button", { name: "Yes, update", exact: true }).click();
    const ledger = page.getByRole("region", { name: "Updated 1 card", exact: true });
    await expect(ledger).toBeVisible();
    await ledger.getByRole("button", { name: "Dismiss the update run", exact: true }).click();
    await expectSignedSticker(page, "1", "Card drawer: a card signed by Update Cards");
    await updateCards.click();
    await expect(page.getByText("Every card already has these. Nothing to update.", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // ══ 4. AU off clears the type ══
    const first = await openCard(page, "1");
    const saved = (text: string) => first.drawer.getByRole("status").getByText(text, { exact: true });
    await first.au.click();
    // The save's own line, before AU is pressed again: a chip press during a save is dropped.
    await expect(saved("Saved Attributes. Autograph format choices removed")).toBeVisible();
    await expect(first.au).toHaveAttribute("aria-pressed", "false");
    await expect(first.sticker).toHaveCount(0);
    await first.au.click();
    await expect(saved("Saved Attributes. Autograph format choices added")).toBeVisible();
    await expect(first.au).toHaveAttribute("aria-pressed", "true");
    await expect(first.sticker).toHaveAttribute("aria-pressed", "false");
    await expect(first.onCard).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await expect(editCardButton(page, "1")).toBeVisible({ timeout: LAUNCH_GATE });
    const again = await openCard(page, "1");
    await expect(again.au).toHaveAttribute("aria-pressed", "true");
    await expect(again.sticker).toHaveAttribute("aria-pressed", "false");
    await expect(again.onCard).toHaveAttribute("aria-pressed", "false");
    await expectAccessible(page, { within: again.drawer, label: "Card drawer: AU on, no autograph type picked" });
    await closeCard(again.drawer);

    // R7: this attempt's cards go; the set stands.
    for (const cardNumber of ["1", "2"]) {
      await deleteCardButton(page, cardNumber).click();
      await expect(page.getByText("Confirm?")).toBeVisible();
      await confirmDeleteCardButton(page, cardNumber).click();
      await expect(editCardButton(page, cardNumber)).toHaveCount(0);
    }
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
