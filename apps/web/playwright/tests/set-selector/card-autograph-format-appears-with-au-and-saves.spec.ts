// Origin: .maestro/flows/set-selector/card-autograph-always-visible-saves.yaml (Maestro suite retired in NEO-341; see git history)
// NEO-693 (was card-autograph-always-visible-saves): the AU chip says a card
// is autographed, and only then does the drawer offer HOW it was signed. One
// feature (R1): with no AU the format choices are absent; AU puts them up and
// the title says AUTO; a format picked there is saved and survives a reload.
// Per-worker hand-made set `cag-<worker>` (R7a, no marketplace ids); the card
// is minted from env.ATTEMPT_TOKEN and deleted at the end (R7). Short card
// name and number so AUTO fits the 80-character title.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";
import { addCustomCard, confirmDeleteCardButton, deleteCardButton, editCardButton, escapeRe } from "../../support/cards";

test(
  "Card drawer: the autograph format appears only once the AU chip is on, and the format picked there saves",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const card = `778${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    await addCustomCard(page, env, {
      set: `cag-${env.WORKER_INDEX}`,
      variantType: "Insert",
      insertName: "Base",
      cardNumber: card,
      playerName: "Signed",
    });

    await editCardButton(page, card).click();
    const drawer = page.getByRole("dialog", { name: new RegExp(`^Card #${escapeRe(card)}$`) });
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();

    const au = drawer.getByRole("group", { name: "Card attributes" }).getByRole("button", { name: "Toggle AU", exact: true });
    const onCard = drawer.getByRole("button", { name: "Value for Autographed: Auto (On Card)" });
    const sticker = drawer.getByRole("button", { name: "Value for Autographed: Auto (Sticker)" });
    const saved = (text: string) => drawer.getByRole("status").getByText(text, { exact: true });
    const title = drawer.getByRole("textbox", { name: "Card title" });

    // No AU: the chip is offered unpressed and there is no format to pick.
    await expect(au).toHaveAttribute("aria-pressed", "false");
    await expect(onCard).toHaveCount(0);
    await expect(sticker).toHaveCount(0);
    await expect(title).not.toHaveValue(/\bAUTO\b/);
    await expectAccessible(page, { within: drawer, label: "Card drawer, no AU: no autograph format" });

    // AU on: the format choices appear, neither picked yet.
    await au.click();
    await expect(au).toHaveAttribute("aria-pressed", "true");
    await expect(saved("Saved Attributes. Autograph format choices added")).toBeVisible();
    await expect(onCard).toHaveAttribute("aria-pressed", "false");
    await expect(sticker).toHaveAttribute("aria-pressed", "false");

    // On Card saves.
    await onCard.click();
    await expect(onCard).toHaveAttribute("aria-pressed", "true");
    await expect(sticker).toHaveAttribute("aria-pressed", "false");
    await expect(saved("Saved Autographed")).toBeVisible();

    // The title says AUTO, and Regenerate stores it.
    await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    await expect(title).toHaveValue(/\bAUTO\b/);
    await expect(drawer.getByRole("status").getByText(/^Saved Card title(\. Description rebuilt)?$/)).toBeVisible();

    // Reload: the chip, the format and the title are stored, not drawer state.
    await page.reload();
    await expect(editCardButton(page, card)).toBeVisible({ timeout: LAUNCH_GATE });
    await editCardButton(page, card).click();
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await expect(au).toHaveAttribute("aria-pressed", "true");
    await expect(onCard).toHaveAttribute("aria-pressed", "true");
    await expect(sticker).toHaveAttribute("aria-pressed", "false");
    await expect(title).toHaveValue(/\bAUTO\b/);
    await expectAccessible(page, { within: drawer, label: "Card drawer, AU on: autograph format On Card" });

    // Close and clean up this attempt's card.
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();
    await deleteCardButton(page, card).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, card).click();
    await expect(editCardButton(page, card)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
  },
);
