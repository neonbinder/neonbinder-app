// NEO-693: a card's traits live in one record, the drawer's "Card attributes"
// chips. One feature (R1): a chip is the card's trait, so it drives the
// regenerated title (SP, AUTO, "Variation: <name>" with no "Base") and reveals
// the field that belongs to it (the autograph format with AU, the Card error
// field with ERR), the chips persist across a reload, and the features editor
// no longer carries a trait row of its own.
// A per-attempt hand-made set `ctc<token>` under the real Baseball › 2024 ›
// Topps (R7a, no marketplace ids anywhere beneath it), its card #1 sitting
// directly on the set's Base type (the Base KIND, NEO-609, so the title says
// "Base" until the card is a variation), so the card is this attempt's alone;
// it is deleted at the end (R7). The set, number and
// card name are kept short on purpose: every word the chips add must fit the
// 80-character title, or the builder cuts it ("Left out to fit").
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { columnSelection, drillToCustom, selectOrCreate, setBuilderReady, type CustomTarget } from "../../support/set-builder";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton, escapeRe } from "../../support/cards";

/** Every chip the drawer offers, by the name after "Toggle " (NEO-693 contract). */
const CHIPS = ["RC", "AU", "RELIC", "SP", "SSP", "#'d", "Reprint", "Case Hit", "Prospect", "VAR", "ERR", "UER", "EXCH"];

/** The trait rows the features editor carried before NEO-693, by their row labels. */
const RETIRED_FEATURE_ROWS = ["Rookie Card", "Short Print", "Memorabilia Relic", "Relic", "Reprint", "Case Hit", "Prospect Card", "Prospect"];

/** The drawer's save line says `text`, or `text` with the description rebuild a
 *  Regenerate press is still listening for (it appends when the rebuilt
 *  description lands after the save, NEO-535). */
function savedLine(text: string): RegExp {
  return new RegExp(`^${escapeRe(text)}(\\. Description rebuilt)?$`);
}

function cardDrawer(page: Page, cardNumber: string): Locator {
  return page.getByRole("dialog", { name: new RegExp(`^Card #${escapeRe(cardNumber)}$`) });
}

test(
  "Card drawer: the trait chips drive the regenerated title, reveal the autograph format and Card error fields, and persist",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const num = "1";
    const cardName = "Slide";
    const variation = "Sliding";
    const build: CustomTarget = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `ctc${env.ATTEMPT_TOKEN}`,
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // R9: drillToCustom to the new set, then its Base type (a type, not an
    // insert under one, which drillToCustom's variant would add).
    await drillToCustom(page, build);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await addCardViaForm(page, { cardNumber: num, playerName: cardName });

    await editCardButton(page, num).click();
    const drawer = cardDrawer(page, num);
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();

    // The drawer's layout branch: a phone gets a full-width sheet, a desktop
    // a side panel that leaves the dimmed checklist beside it.
    const viewport = page.viewportSize();
    const box = await drawer.boundingBox();
    expect(viewport, "the project sets a viewport").not.toBeNull();
    expect(box, "the drawer is laid out").not.toBeNull();
    if (isMobile) {
      expect(box!.width, "on a phone the drawer takes the screen's width").toBeGreaterThanOrEqual(viewport!.width * 0.9);
    } else {
      expect(box!.width, "on a desktop the drawer is a side panel").toBeLessThan(viewport!.width * 0.8);
    }

    const chips = drawer.getByRole("group", { name: "Card attributes" });
    const chip = (name: string) => chips.getByRole("button", { name: `Toggle ${name}`, exact: true });
    // The drawer's one save line, in its footer.
    const saved = (text: string) => drawer.getByRole("status").getByText(savedLine(text));
    const title = drawer.getByRole("textbox", { name: "Card title" });
    const regenerate = drawer.getByRole("button", { name: "Regenerate card title", exact: true });
    const onCard = drawer.getByRole("button", { name: "Value for Autographed: On card" });
    const sticker = drawer.getByRole("button", { name: "Value for Autographed: Sticker" });
    const cardError = drawer.getByRole("textbox", { name: "Error on the card" });

    // A new card carries no trait: every chip is offered, none pressed.
    for (const name of CHIPS) {
      await expect(chip(name)).toHaveAttribute("aria-pressed", "false");
    }
    await expect(title).toHaveValue(new RegExp(`#${escapeRe(num)}`));
    await expectAccessible(page, { within: chips, label: "Card attributes chips" });

    // Toggles and Regenerate wait out the row's busy state (aria-disabled, QUICK gotchas).
    const toggle = async (name: string, announced: string, pressed: "true" | "false") => {
      await chips.getByRole("button", { name: `Toggle ${name}`, exact: true, disabled: false }).click();
      await expect(chip(name)).toHaveAttribute("aria-pressed", pressed);
      await expect(saved(announced)).toBeVisible();
    };
    const regenerateTitle = async () => {
      await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
      await expect(regenerate).toBeVisible();
    };

    // SP: the chip is the short print, and the title says so.
    await expect(title).not.toHaveValue(/\bSP\b/);
    await toggle("SP", "Saved Attributes", "true");
    await regenerateTitle();
    await expect(title).toHaveValue(/\bSP\b/);

    // AU: the format choices exist only while the chip is on; AUTO follows
    // the chip with no format picked.
    await expect(onCard).toHaveCount(0);
    await toggle("AU", "Saved Attributes. Autograph format choices added", "true");
    await expect(onCard).toBeVisible();
    await expect(sticker).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer with AU on and the autograph format choices" });
    await regenerateTitle();
    await expect(title).toHaveValue(/\bAUTO\b/);
    await expect(title).toHaveValue(/\bSP\b/);
    await toggle("AU", "Saved Attributes. Autograph format choices removed", "false");
    await expect(onCard).toHaveCount(0);
    await expect(sticker).toHaveCount(0);

    // ERR: the Card error field exists only while the chip is on; Enter
    // commits it, and an emptied field clears it.
    await expect(cardError).toHaveCount(0);
    await toggle("ERR", "Saved Attributes. Card error field added", "true");
    await expect(cardError).toBeVisible();
    await expect(cardError).toHaveAttribute("placeholder", "e.g. Wrong birth year");
    await expectAccessible(page, { within: drawer, label: "Card drawer with the Card error field open" });
    await cardError.fill("Wrong birth year");
    await cardError.press("Enter");
    await expect(saved("Saved Error")).toBeVisible();
    await cardError.fill("");
    await cardError.press("Enter");
    await expect(saved("Cleared Error")).toBeVisible();
    await expect(cardError).toHaveValue("");
    await toggle("ERR", "Saved Attributes. Card error field removed", "false");
    await expect(cardError).toHaveCount(0);

    // A variation: the title names it and never says Base.
    await regenerateTitle();
    await expect(title).toHaveValue(/\bBase\b/);
    const variationField = drawer.getByRole("textbox", { name: "Card variation" });
    await variationField.fill(variation);
    await variationField.press("Enter");
    await expect(saved("Saved Variation")).toBeVisible();
    // The name implies the VAR chip: shown on, read-only, and it says why.
    await expect(chip("VAR")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("VAR")).toHaveAttribute("aria-disabled", "true");
    await expect(chip("VAR")).toHaveAccessibleDescription("Set by the variation name");
    await regenerateTitle();
    await expect(title).toHaveValue(new RegExp(`Variation: ${variation}`));
    await expect(title).not.toHaveValue(/\bBase\b/);
    // Regenerate stores what it built (the reload below reads it back).
    await expect(saved("Saved Card title")).toBeVisible();

    // Reload: the chips are the stored record, not drawer state.
    await page.reload();
    await expect(editCardButton(page, num)).toBeVisible({ timeout: LAUNCH_GATE });
    await editCardButton(page, num).click();
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await expect(chip("SP")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("AU")).toHaveAttribute("aria-pressed", "false");
    await expect(chip("ERR")).toHaveAttribute("aria-pressed", "false");
    await expect(chip("VAR")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("VAR")).toHaveAccessibleDescription("Set by the variation name");
    await expect(title).toHaveValue(new RegExp(`Variation: ${variation}`));
    await expect(onCard).toHaveCount(0);
    await expect(cardError).toHaveCount(0);

    // The features editor carries no trait row: the chips are the only record.
    await drawer.getByRole("button", { name: "Show features editor" }).click();
    const editor = drawer.getByLabel("Card features editor", { exact: true });
    await expect(editor.getByText("Signed By", { exact: true })).toBeVisible();
    for (const row of RETIRED_FEATURE_ROWS) {
      await expect(editor.getByText(row, { exact: true })).toHaveCount(0);
      await expect(editor.getByLabel(`Value for ${row}`, { exact: true })).toHaveCount(0);
    }

    // Close and clean up this attempt's card.
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();
    await deleteCardButton(page, num).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, num).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
