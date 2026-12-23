// NEO-946 (R1): Change version from open to done on the keyboard alone, onto a card the
// collector already has an identical copy of. The copy joins that line instead of
// making a second one: the line reads ×2, the drawer says "It joined your matching
// line.", the keyboard is on that line's Change version, and the card it left has none.
//
// R7/R7a: writes a hand-made, per-attempt set (`cvr<token>`, SET-REGISTRY.md; no
// marketplace id beneath it) and the signed-in user's own `collectionCopies` on it.
// Self-cleaning: the joined line is removed through the drawer; the set stands, per attempt.
import {
  changeVersionButton,
  changeVersionDialog,
  versionDrawer,
  copiesOf,
  makeTwoVersionSet,
  removeLine,
  shelfCard,
} from "../../support/change-version";
import {
  checklistTitle,
  collectorCascade,
  drillToCollectorBase,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";

test(
  "Card drawer: Change version on the keyboard alone joins the matching line of the other version",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const LINE = "Raw, Excellent";

    // --- A set of our own: the same card in Base and in one parallel ------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    const { wave, base, parallel, short, baseChecklist, parallelChecklist } = await makeTwoVersionSet(page, env);
    const { set, number } = base;

    // --- One plain copy of each ---------------------------------------------------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    const checklist = await drillToCollectorBase(page, baseChecklist);
    const added = page.getByRole("status").filter({ hasText: `Added ${short} to Main` });
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false }).click();
    await expect(added).toBeVisible();
    await page.getByRole("button", { name: "Dismiss message", exact: true }).click();
    await expect(added).toHaveCount(0);

    const { cascade, drill } = collectorCascade(page);
    await cascade.getByRole("button", { name: "Variant Types: Base, change" }).click();
    await drill("Variant Types", "Parallel", "Parallel");
    await drill("Parallel", wave);
    const waveList = page.getByRole("region", { name: checklistTitle(parallelChecklist) });
    await waveList.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false }).click();
    await expect(added).toBeVisible();

    await page
      .getByRole("navigation", { name: "Collection sections" })
      .getByRole("link", { name: "My Cards", exact: true })
      .click();
    await expect(shelfCard(page, parallel)).toBeVisible();
    await shelfCard(page, base).click();
    const baseDrawer = versionDrawer(page, base);
    const opener = changeVersionButton(baseDrawer, short, LINE);
    await expect(opener).toBeVisible();

    // --- From here on, only keys ----------------------------------------------------------------
    const press = (key: string) => page.keyboard.press(key);
    const change = changeVersionDialog(page);
    await opener.focus();
    await press("Enter");
    await expect(change.dialog.getByRole("heading", { level: 2, name: "Change version" })).toBeFocused();
    // The field is there once the set's versions have loaded; a key press does not wait for it.
    await expect(change.version).toBeVisible();
    await press("Tab");
    await expect(change.version).toBeFocused();
    await expect(change.versions).toBeVisible();
    await page.keyboard.type("wave");
    await expect(change.versions.getByRole("option", { name: wave })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // Enter takes the highlighted version, and only that: the copy has not moved.
    await press("Enter");
    await expect(change.versions).toHaveCount(0);
    await expect(change.version).toHaveValue(wave);
    await expect(change.willBe).toContainText(short);
    const confirm = change.confirm(wave, number);
    await expect(confirm).toBeEnabled();
    await expectAccessible(page, { within: change.dialog, label: "Change version, picked on the keyboard" });
    await press("Tab");
    await expect(change.dialog.getByRole("button", { name: "Pick a different card", exact: true })).toBeFocused();
    await press("Tab");
    await expect(change.cancel).toBeFocused();
    await press("Tab");
    await expect(confirm).toBeFocused();
    await press("Enter");

    // --- One line of two, and the keyboard on it ---------------------------------------------------
    const parallelDrawer = versionDrawer(page, parallel);
    await expect(
      parallelDrawer.getByRole("status").filter({
        hasText: `Moved from 2024 ${set} Base #${number} to 2024 ${set} ${wave} #${number}. It joined your matching line.`,
      }),
    ).toBeVisible();
    await expect(change.dialog).toBeHidden();
    const joined = copiesOf(parallelDrawer, short);
    await expect(joined.getByRole("heading", { name: "Your copies (1 line)" })).toBeVisible();
    await expect(joined.getByText(`${LINE} ×2`, { exact: true })).toBeVisible();
    await expect(changeVersionButton(parallelDrawer, short, `${LINE} ×2`)).toBeFocused();
    await expect(parallelDrawer).toBeInViewport({ ratio: 0.99 });
    await expectAccessible(page, { within: parallelDrawer, label: "Card drawer, a copy joined its matching line" });

    // The Base card has no copy left.
    await page.goBack();
    await expect(parallelDrawer).toBeHidden();
    await expect(shelfCard(page, parallel)).toBeVisible();
    await expect(shelfCard(page, base)).toHaveCount(0);

    // --- Clean up (R7) ----------------------------------------------------------------------------
    await shelfCard(page, parallel).click();
    await removeLine(parallelDrawer, short, `${LINE} ×2`);
    await page.goBack();
    await expect(parallelDrawer).toBeHidden();
    await expect(shelfCard(page, parallel)).toHaveCount(0);
  },
);
