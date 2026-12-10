// Origin: .maestro/flows/set-selector/card-features-editor-toggle.yaml (Maestro suite retired in NEO-341; see git history)
// The card drawer's features toggle: one button directly below the "Card
// attributes" group (above the "Card title" box) that flips between "Show
// features editor" and "Hide features editor", says so in aria-expanded, keeps
// focus across a keyboard toggle (NEO-773), refuses a text feature over 200
// characters, then the card deletes cleanly. Per-worker custom subtree; no
// marketplace call.
//
// What turns this red: the toggle moved above the attributes or below the
// title; two buttons swapped in place of one (focus drops to the page on
// Enter); aria-expanded missing or stuck; a 201-character feature value saved
// without the refusal.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";
import { addCustomCard, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";

const TOO_LONG = "Keep this to 200 characters or fewer.";

test(
  "Regression — the features toggle sits under Card attributes, is one aria-expanded button that keeps focus, and the card deletes cleanly",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const A = env.ATTEMPT_ID;
    const number = `991-${A}`;
    const player = `FeaturesTogglePlayer${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    await addCustomCard(page, env, {
      set: `cft-${env.WORKER_INDEX}`,
      cardNumber: number,
      playerName: player,
    });

    await editCardButton(page, number).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();

    const show = drawer.getByRole("button", { name: "Show features editor", exact: true });
    const hide = drawer.getByRole("button", { name: "Hide features editor", exact: true });
    // The one button under either name, so focus is followed across a flip.
    const toggle = drawer.getByRole("button", { name: /^(Show|Hide) features editor$/ });
    const editor = page.getByLabel("Card features editor");

    // Placement: below the "Card attributes" group, above the "Card title" box.
    const attributes = drawer.getByRole("group", { name: "Card attributes", exact: true });
    const title = drawer.getByRole("textbox", { name: "Card title", exact: true });
    await expect(attributes).toBeVisible();
    await expect(show).toBeVisible();
    await expect(title).toBeVisible();
    const attributesBox = await attributes.boundingBox();
    const toggleBox = await show.boundingBox();
    const titleBox = await title.boundingBox();
    expect(attributesBox && toggleBox && titleBox, "all three are laid out").toBeTruthy();
    expect(toggleBox!.y, "toggle starts below the Card attributes group").toBeGreaterThanOrEqual(
      attributesBox!.y + attributesBox!.height,
    );
    expect(toggleBox!.y + toggleBox!.height, "toggle ends above the Card title box").toBeLessThanOrEqual(
      titleBox!.y,
    );

    // Collapsed by default; a click expands it and says so.
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await expect(editor).toBeHidden();
    await show.click();
    await expect(editor).toBeVisible();
    await expect(hide).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveCount(1);
    await expectAccessible(page, { within: drawer, label: "Card detail drawer with features editor open" });

    // Keyboard: Enter on the focused toggle flips the panel, and focus stays.
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor).toBeHidden();
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor).toBeVisible();
    await expect(hide).toHaveAttribute("aria-expanded", "true");
    await expect(hide).toBeFocused();

    // A text feature over 200 characters is refused (NEO-773 security).
    const language = editor
      .getByLabel("Feature Language", { exact: true })
      .getByRole("textbox", { name: "Value for Language", exact: true });
    // The card's resolved Language (the set's default), put back afterwards.
    await expect(language).toBeVisible();
    const before = await language.inputValue();
    await language.fill("x".repeat(201));
    await language.press("Enter");
    await expect(editor.getByRole("alert").filter({ hasText: TOO_LONG })).toBeVisible();
    // R7: the card keeps the value it had; the refusal clears with it.
    await language.fill(before);
    await language.press("Enter");
    await expect(editor.getByRole("alert")).toHaveCount(0);
    await expect(language).toHaveValue(before);

    // Collapse hides it and the Show button returns.
    await hide.click();
    await expect(editor).toBeHidden();
    await expect(show).toBeVisible();

    // Close the drawer and delete this attempt's card.
    await page.getByRole("button", { name: "Done editing card" }).click();
    await deleteCardButton(page, number).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, number).click();
    await expect(page.getByText(player)).toBeHidden();
  },
);
