// Origin: .maestro/flows/set-selector/card-autopopulates-features.yaml (Maestro suite retired in NEO-341; see git history)
// A freshly created card row carries the inherited physical/production
// defaults from its ancestor chain, read in the card drawer's features editor.
// NEO-773: Card Thickness is a whole number of points with "pt" printed beside
// the field (stored as plain digits, "20" by default). A pasted "35pt" saves as
// 35 and the box then reads 35; a value that is not a whole number of points
// ("0") is refused in words, the field is marked invalid, and nothing saves.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";
import { addCustomCard, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";

test(
  "Write-once feature snapshots — a freshly-created CARD ROW auto-populates its own features with the inherited physical/production defaults from its ancestor chain",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const A = env.ATTEMPT_ID;
    const number = `777-${A}`;
    const player = `AutopopPlayer${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    await addCustomCard(page, env, {
      set: `cap-${env.WORKER_INDEX}`,
      cardNumber: number,
      playerName: player,
    });

    await editCardButton(page, number).click();
    await expect(page.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await page.getByRole("button", { name: "Show features editor" }).click();
    await expect(page.getByLabel("Card features editor")).toBeVisible();

    // Season / country / size / material / thickness / language, all
    // inherited from the ancestors; each control shows its value.
    const defaults: Record<string, string> = {
      Season: "2026",
      "Country of Origin": "USA",
      "Card Size": "Standard",
      Material: "Card Stock",
      "Card Thickness": "20",
      Language: "English",
    };
    for (const [feature, value] of Object.entries(defaults)) {
      const field = page.getByLabel(`Value for ${feature}`);
      await expect(field).toBeVisible();
      await expect(field).toHaveValue(value);
    }
    // NEO-773: the unit is printed beside the field, not in it, and the field is described by it.
    const thicknessRow = page.getByLabel("Feature Card Thickness", { exact: true });
    const thickness = page.getByRole("textbox", { name: "Value for Card Thickness", exact: true });
    await expect(thicknessRow.getByText("pt", { exact: true })).toBeVisible();
    await expect(thickness).toHaveAccessibleDescription(/(^|\s)pt$/);
    await expectAccessible(page, { within: page.getByRole("dialog"), label: "Card detail drawer with features editor open" });

    // A pasted "35pt" saves as 35: the unit is dropped, the digits saved, and the box reads 35.
    const refusal = thicknessRow.getByRole("alert");
    const saved = page.getByText(/Saved Card Thickness/);
    await expect(saved).toHaveCount(0);
    await thickness.fill("35pt");
    await thickness.press("Enter");
    await expect(saved).toBeVisible();
    await expect(thickness).toHaveValue("35");
    await expect(refusal).toHaveCount(0);
    await expect(thickness).not.toHaveAttribute("aria-invalid", "true");

    // "0" is not a whole number of points: refused in words, the field marked invalid.
    // (Nothing saves: the read-back below still holds 35.)
    await thickness.fill("0");
    await thickness.press("Enter");
    await expect(refusal).toHaveText("Card Thickness is a whole number of points, like 35.");
    await expect(thickness).toHaveAttribute("aria-invalid", "true");
    await expectAccessible(page, { within: page.getByRole("dialog"), label: "Card detail drawer, Card Thickness refused" });

    // Read back: the drawer closed and opened again shows the card's 35 (the refused 0 never saved),
    // still with "pt" beside it and no refusal standing.
    const doneEditing = page.getByRole("button", { name: "Done editing card" });
    await doneEditing.click();
    await expect(thickness).toBeHidden();
    await editCardButton(page, number).click();
    await page.getByRole("button", { name: "Show features editor" }).click();
    await expect(thickness).toHaveValue("35");
    await expect(thicknessRow.getByText("pt", { exact: true })).toBeVisible();
    await expect(refusal).toHaveCount(0);

    await doneEditing.click();
    await deleteCardButton(page, number).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, number).click();
    await expect(page.getByText(player)).toBeHidden();
  },
);
