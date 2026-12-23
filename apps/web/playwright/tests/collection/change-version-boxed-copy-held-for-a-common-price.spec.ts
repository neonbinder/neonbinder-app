// NEO-946 (R1), NEO-844's rule on a version change: a copy for sale in a box can't go
// to a version that has no common price. The dialog holds the confirm with "Price tag
// first!" and the price choices; a press on the held confirm moves nothing and puts the
// keyboard on 18¢. Picking 99¢ lifts the hold, says "Price set." and what the copy will
// sell at (Base is at 25¢), and moves nothing by itself; the collector confirms, and the
// copy is for sale under the new version in the same box.
//
// The same hold on Add and Sell is inventory-common-price-held-in-the-drawer's.
//
// R7/R7a: writes a hand-made, per-attempt set (`cvr<token>`, SET-REGISTRY.md; no
// marketplace id beneath it, so nothing of it can list) and the signed-in user's own
// `collectionCopies` and `variantCommonPrices` on it. Self-cleaning: the copy is removed
// through the drawer; the set and its two common prices stand, per attempt.
import {
  changeVersionButton,
  changeVersionDialog,
  versionCardName,
  versionDrawer,
  copiesOf,
  makeTwoVersionSet,
  removeLine,
  type VersionCard,
} from "../../support/change-version";
import {
  checklistTitle,
  drillToCollectorBase,
  ensureCommonPrice,
  inventoryTabs,
  quantityField,
  quantityList,
  quickPrice,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";

test(
  "Card drawer: Change version holds a boxed copy until the version it goes to has a common price",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const LINE = "Raw, Excellent";

    // --- A set of our own: the same card in Base and in one parallel ------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    const { wave, base, parallel, short, baseChecklist, parallelChecklist } = await makeTwoVersionSet(page, env);
    const { set, number } = base;
    const waveTitle = checklistTitle(parallelChecklist);
    const holdText = `Price tag first! ${waveTitle} has no common price yet. Set one to keep it in the box.`;

    // --- Base gets a common price and a copy in Unsorted; the parallel has no price -----------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true })).toHaveText(
      "Unsorted",
    );
    const baseList = await drillToCollectorBase(page, baseChecklist);
    await ensureCommonPrice(page, baseList, checklistTitle(baseChecklist));
    const field = quantityField(quantityList(baseList), short);
    await expect(field).toHaveValue("0");
    await field.fill("1");
    await field.press(isMobile ? "Enter" : "Tab");
    await expect(
      page.getByRole("status").filter({ hasText: `Boxed 1 more of ${short}. 1 in Unsorted.` }),
    ).toBeVisible();

    // The Inventory tab has only what is for sale, so the drawer opens from there.
    const stock = page.getByRole("list", { name: /, \d+ cards?(, \d+ different)?$/ });
    const inStock = (card: VersionCard) =>
      stock.getByRole("button", { name: new RegExp(versionCardName(card).source.replace(/^\^/, "")) });
    await inventoryTabs(page).getByRole("link", { name: "Inventory", exact: true }).click();
    await inStock(base).click();
    const baseDrawer = versionDrawer(page, base);
    await changeVersionButton(baseDrawer, short, LINE).click();

    // --- The parallel picked: the right card, but no price, so no change -----------------------------
    const change = changeVersionDialog(page);
    await expect(change.filedAs).toContainText(`${LINE} · Unsorted`);
    await change.pick("wave", wave);
    await expect(change.willBe).toContainText(short);
    const hold = change.dialog.getByText(holdText, { exact: true });
    await expect(hold).toBeVisible();
    // The hold is brought on screen as it appears: its first price clear of the pinned buttons.
    const first = quickPrice(change.dialog, waveTitle, "18¢");
    await expect(first).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const [price, cancel] = await Promise.all([first.boundingBox(), change.cancel.boundingBox()]);
        return price!.y + price!.height <= cancel!.y;
      })
      .toBe(true);
    const confirm = change.confirm(wave, number);
    await expect(confirm).toBeDisabled();
    await expect(confirm).toHaveAccessibleDescription(holdText);
    await expectAccessible(page, { within: change.dialog, label: "Change version, held for want of a common price" });

    // Pressed anyway: nothing moves, and the keyboard lands on the first price.
    await confirm.focus();
    await page.keyboard.press("Enter");
    await expect(quickPrice(change.dialog, waveTitle, "18¢")).toBeFocused();
    await expect(change.dialog).toBeVisible();
    await expect(hold).toBeVisible();

    // --- 99¢ lifts the hold and moves nothing by itself ----------------------------------------------
    await quickPrice(change.dialog, waveTitle, "99¢").click();
    await expect(hold).toHaveCount(0);
    // Base is at 25¢, so the dialog says what the copy will sell at once it moves.
    const sellsAt = "It'll sell at your common price there, $0.99.";
    // Said twice over: the line on screen, then a status of its own for a price that lands late.
    await expect(change.dialog.getByText(sellsAt, { exact: true }).first()).toBeVisible();
    await expect(change.dialog.getByRole("status").filter({ hasText: /Price set\.$/ })).toBeAttached();
    await expect(change.dialog.getByRole("status").filter({ hasText: sellsAt })).toBeAttached();
    await expect(confirm).toHaveAccessibleDescription(sellsAt);
    await expect(confirm).toBeEnabled();
    await expect(confirm).toBeFocused();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expect(change.filedAs).toContainText(`${LINE} · Unsorted`);
    await expectAccessible(page, { within: change.dialog, label: "Change version, the common price set" });

    // --- Confirmed: for sale under the parallel, in the same box -------------------------------------------
    await confirm.click();
    const parallelDrawer = versionDrawer(page, parallel);
    await expect(
      parallelDrawer
        .getByRole("status")
        .filter({ hasText: `Moved from 2024 ${set} Base #${number} to 2024 ${set} ${wave} #${number}.` }),
    ).toBeVisible();
    await expect(change.dialog).toBeHidden();
    const moved = copiesOf(parallelDrawer, short);
    await expect(moved.getByText(LINE, { exact: true })).toBeVisible();
    await expect(moved.getByText("For sale · Unsorted", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(parallelDrawer).toBeHidden();
    await expect(inStock(parallel)).toBeVisible();
    await expect(inStock(base)).toHaveCount(0);

    // --- Clean up (R7) ---------------------------------------------------------------------------------
    await inStock(parallel).click();
    await removeLine(parallelDrawer, short, LINE);
    await page.goBack();
    await expect(parallelDrawer).toBeHidden();
    await expect(inStock(parallel)).toHaveCount(0);
  },
);
