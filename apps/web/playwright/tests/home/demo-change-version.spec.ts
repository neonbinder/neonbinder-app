// NEO-946 (R1): a logged-out visitor tries Change version in the collection demo. The
// demo's 2024 Score Red #1 Patrick Mahomes copy really is the Lava: the dialog lists the
// demo set's versions, shows the Lava card with the same number, and the copy moves
// there, details and all, with the drawer and the keyboard on it.
//
// Fake data only: no Convex, no account (R7 read-only; the move lives in this tab's
// demo). The signed-in dialog, with its search, warnings, price hold and Cancel, is
// proven by collection/change-version-*.
//
// Desktop and mobile alike: the drawer and the dialog have the same controls and names
// on a phone.
import { changeVersionButton, changeVersionDialog, copiesOf } from "../../support/change-version";
import { test, expect, expectAccessible } from "../../support/fixtures";

test("Demo: Change version files a copy under another version of its card", { tag: ["@home"] }, async ({ page }) => {
  await page.goto("/demo/collection?tab=checklists");
  await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search every card" }).fill("mahomes red");

  // --- The copy, on its Red card ------------------------------------------------------------
  const short = "#1 Patrick Mahomes";
  await page.getByRole("button", { name: /^Details for 2024 Score #1 Patrick Mahomes, Chiefs, Red\b/ }).click();
  const red = page.getByRole("dialog", { name: /^2024 Score #1 Patrick Mahomes, Chiefs, Red\b/ });
  const LINE = "Raw, Mint";
  await expect(copiesOf(red, short).getByRole("heading", { name: "Your copies (1 line)" })).toBeVisible();
  await changeVersionButton(red, short, LINE).click();

  // --- The dialog: what it is now, then the version it should be -------------------------------
  const change = changeVersionDialog(page);
  await expect(change.dialog.getByRole("heading", { level: 2, name: "Change version" })).toBeFocused();
  await expect(change.filedAs).toContainText("2024 Score Red");
  await expect(change.notReady).toBeDisabled();
  await expectAccessible(page, { within: change.dialog, label: "Demo Change version, nothing picked yet" });
  await change.version.click();
  await expect(change.versions.getByRole("option", { name: /^Red.*Filed here$/ })).toBeVisible();
  await expectAccessible(page, { within: change.dialog, label: "Demo Change version, the versions listed" });
  await change.pick("lava", "Lava");
  await expect(change.willBe).toContainText(short);
  await expect(change.willBe).toContainText("2024 Score Lava");
  await expect(change.warning).toHaveCount(0);
  const confirm = change.confirm("Lava", "1");
  await expect(confirm).toBeEnabled();
  await expectAccessible(page, { within: change.dialog, label: "Demo Change version, ready to change" });

  // --- Arrowed onto another player's card on a short screen: its row stays clear of the warning -----
  const screen = page.viewportSize()!;
  await page.setViewportSize({ width: screen.width, height: 560 });
  await change.willBe.getByRole("button", { name: "Pick a different card" }).click();
  const cards = change.picker.getByRole("radio");
  await cards.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(change.warning).toBeVisible();
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(1)).toBeInViewport({ ratio: 1 });
  const row = change.picker.getByRole("listitem").nth(1);
  await expect
    .poll(async () => {
      const [card, warning] = await Promise.all([row.boundingBox(), change.warning.boundingBox()]);
      return card!.y + card!.height <= warning!.y;
    })
    .toBe(true);
  await page.keyboard.press("ArrowUp");
  await expect(change.warning).toHaveCount(0);
  await page.setViewportSize(screen);

  // --- Moved: the drawer is the Lava card's, with the copy on it -----------------------------------
  await confirm.click();
  const lava = page.getByRole("dialog", { name: /^2024 Score #1 Patrick Mahomes, Chiefs, Lava\b/ });
  await expect(
    lava.getByRole("status").filter({ hasText: "Moved from 2024 Score Red #1 to 2024 Score Lava #1." }),
  ).toBeVisible();
  await expect(change.dialog).toBeHidden();
  await expect(red).toHaveCount(0);
  // The demo already owns one Lava, in another condition, so the copy stands beside it.
  await expect(copiesOf(lava, short).getByRole("heading", { name: "Your copies (2 lines)" })).toBeVisible();
  await expect(changeVersionButton(lava, short, LINE)).toBeFocused();
  await expect(lava).toBeInViewport({ ratio: 0.99 });
  await expectAccessible(page, { within: lava, label: "Demo card drawer, the copy under its new version" });

  // Back closes the drawer, and the Red card has no copy left.
  await page.goBack();
  await expect(lava).toBeHidden();
  await page.getByRole("button", { name: /^Details for 2024 Score #1 Patrick Mahomes, Chiefs, Red\b/ }).click();
  await expect(red.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
});
