// NEO-946 (R1): a collector files a saved copy under the version it really is. On a
// Base card's copy (Near Mint, with a note) the drawer's Change version opens a dialog
// that says what the copy is filed as, lists the set's versions, and once the parallel is
// picked shows the one card there with the same number. The copy then leaves the Base
// card and sits under the parallel with its details, the drawer and the keyboard on it.
//
// Nothing moves before the confirm: a version half typed is not a pick, so Enter in
// the field moves nothing even with an earlier pick still standing, Escape shuts the
// open list and brings that pick back, and Cancel leaves the copy where it was.
//
// The other sides of the dialog have specs of their own:
// change-version-joins-a-matching-line-by-keyboard, change-version-finds-the-card-by-search,
// change-version-boxed-copy-held-for-a-common-price, and home/demo-change-version.
//
// R7/R7a: writes a hand-made, per-attempt set (`cvr<token>`, SET-REGISTRY.md; no
// marketplace id beneath it) and the signed-in user's own `collectionCopies` on it. Not
// 2024 Topps Chrome: SET-REGISTRY.md lets no spec collect a card of its parallels.
// Self-cleaning: the copy is removed through the drawer; the set stands, per attempt.
import {
  changeVersionButton,
  changeVersionDialog,
  versionDrawer,
  copiesOf,
  makeTwoVersionSet,
  removeLine,
  shelfCard,
} from "../../support/change-version";
import { drillToCollectorBase } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";

test(
  "Card drawer: Change version files a saved copy under another version of its card, and nothing moves before the confirm",
  { tag: ["@smoke", "@collection"] },
  async ({ page, signIn, env }) => {
    const LINE = "Raw, Near Mint";
    const NOTE = "Pulled at the show";

    // --- A set of our own: the same card in Base and in one parallel ------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    const { wave, base, parallel, short, baseChecklist } = await makeTwoVersionSet(page, env);
    const { set, number } = base;

    // --- A copy of the Base card, with details that must travel with it ---------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    const checklist = await drillToCollectorBase(page, baseChecklist);
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    const baseDrawer = versionDrawer(page, base);
    await expect(baseDrawer.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    const addForm = baseDrawer.getByRole("form", { name: "Add a copy", exact: true });
    await addForm.getByRole("combobox", { name: "Condition" }).selectOption("Near Mint");
    await addForm.getByRole("textbox", { name: "Notes" }).fill(NOTE);
    await addForm.getByRole("button", { name: "Add to collection" }).click();
    await expect(baseDrawer.getByRole("status").filter({ hasText: `Added ${short}, ${LINE}` })).toBeVisible();
    await page.goBack();
    await expect(baseDrawer).toBeHidden();

    // My Cards has only the cards owned, so the rest opens the drawer from there.
    await page
      .getByRole("navigation", { name: "Collection sections" })
      .getByRole("link", { name: "My Cards", exact: true })
      .click();
    await shelfCard(page, base).click();
    await expect(copiesOf(baseDrawer, short).getByText(LINE, { exact: true })).toBeVisible();

    // --- The dialog opens on what the copy is filed as, with nothing picked ----------------
    const change = changeVersionDialog(page);
    const opener = changeVersionButton(baseDrawer, short, LINE);
    await opener.click();
    await expect(change.dialog.getByRole("heading", { level: 2, name: "Change version" })).toBeFocused();
    await expect(change.filedAs).toContainText(short);
    await expect(change.filedAs).toContainText(`2024 ${set} Base`);
    await expect(change.filedAs).toContainText(`${LINE} · Main`);
    await expect(change.version).toHaveValue("");
    await expect(change.notReady).toBeDisabled();
    await expect(change.willBe).toHaveCount(0);
    await expectAccessible(page, { within: change.dialog, label: "Change version, nothing picked yet" });

    // The list has every version of the set, and says where the copy is now.
    await change.version.click();
    await expect(change.versions.getByRole("option", { name: /^Base.*Filed here$/ })).toBeVisible();
    await expect(change.versions.getByRole("option", { name: wave })).toBeVisible();
    await expect(change.versions.getByRole("option")).toHaveCount(2);
    await expectAccessible(page, { within: change.dialog, label: "Change version, the versions listed" });

    // The one it's on already: the dialog says so, and offers only its other cards.
    await change.pick("base", "Base");
    await expect(
      change.picker.getByText("Already in Base. Pick a different card if yours is a variation.", { exact: true }),
    ).toBeVisible();
    await expect(change.willBe).toHaveCount(0);
    await expectAccessible(page, { within: change.dialog, label: "Change version, already in the version picked" });

    // --- The parallel: the same number, the same name, ready to confirm ------------
    await change.pick("wave", wave);
    const confirm = change.confirm(wave, number);
    await expect(change.willBe).toContainText(short);
    await expect(change.willBe).toContainText(`2024 ${set} ${wave}`);
    await expect(change.warning).toHaveCount(0);
    await expect(confirm).toBeEnabled();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expectAccessible(page, { within: change.dialog, label: "Change version, ready to change" });

    // --- A version half typed is no pick: Enter moves nothing, Escape brings the pick back ----
    await change.version.fill("wavy");
    await expect(change.versions.getByText("No version by that name", { exact: true })).toBeVisible();
    await change.version.press("Enter");
    await expect(change.dialog).toBeVisible();
    await expect(change.version).toBeFocused();
    await expect(change.version).toHaveValue("wavy");
    await expectAccessible(page, { within: change.dialog, label: "Change version, no version by that name" });
    await change.version.press("Escape");
    await expect(change.versions).toHaveCount(0);
    await expect(change.dialog).toBeVisible();
    await expect(change.version).toHaveValue(wave);
    await expect(confirm).toBeEnabled();

    // --- Cancel: the keyboard is back on the button and the copy is where it was --------------
    await change.cancel.click();
    await expect(change.dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(copiesOf(baseDrawer, short).getByText(LINE, { exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /Moved from / })).toHaveCount(0);
    // The server's word on it: a fresh load still has the copy on the Base card, and only there.
    await page.reload();
    await expect(copiesOf(baseDrawer, short).getByText(LINE, { exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await baseDrawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(baseDrawer).toBeHidden();
    await expect(shelfCard(page, base)).toBeVisible();
    await expect(shelfCard(page, parallel)).toHaveCount(0);

    // --- Confirmed: the drawer turns to the parallel's card, the copy and its details with it ----
    await shelfCard(page, base).click();
    await opener.click();
    await change.pick("wave", wave);
    await confirm.click();
    const parallelDrawer = versionDrawer(page, parallel);
    await expect(
      parallelDrawer
        .getByRole("status")
        .filter({ hasText: `Moved from 2024 ${set} Base #${number} to 2024 ${set} ${wave} #${number}.` }),
    ).toBeVisible();
    await expect(change.dialog).toBeHidden();
    await expect(baseDrawer).toHaveCount(0);
    const moved = copiesOf(parallelDrawer, short);
    await expect(moved.getByRole("heading", { name: "Your copies (1 line)" })).toBeVisible();
    await expect(moved.getByText(LINE, { exact: true })).toBeVisible();
    await expect(moved.getByText(new RegExp(NOTE))).toBeVisible();
    await expect(changeVersionButton(parallelDrawer, short, LINE)).toBeFocused();

    // Back closes the drawer: My Cards has the parallel's card and no longer the Base one.
    await page.goBack();
    await expect(parallelDrawer).toBeHidden();
    await expect(shelfCard(page, parallel)).toBeVisible();
    await expect(shelfCard(page, base)).toHaveCount(0);

    // --- Clean up (R7) -------------------------------------------------------------------------
    await shelfCard(page, parallel).click();
    await removeLine(parallelDrawer, short, LINE);
    await page.goBack();
    await expect(parallelDrawer).toBeHidden();
    await expect(shelfCard(page, parallel)).toHaveCount(0);
  },
);
