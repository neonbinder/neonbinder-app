// Origin: .maestro/flows/set-selector/drill-restores-from-url.yaml (Maestro suite retired in NEO-341; see git history)
// NEO-224: the drill lives in the URL. Back undoes the last pick, and coming
// back to the page restores the drill from the address with keyboard focus in
// the deepest open column. Typing here goes to whatever holds focus, never to
// a field the test clicked first: that IS the feature.
// NEO-781 (Jason, 2026-12-10): the restored deepest column opens with nothing
// highlighted (no aria-activedescendant), so Enter on its empty box picks
// nothing and the operator stays on the level they chose; the column is
// scrolled into view, on a phone too. Re-picking the selected sport with picks
// below it cuts the address to the sport in one push (Back brings the drill back);
// with nothing below it, a re-pick pushes nothing.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnHeading,
  columnOption,
  columnSearch,
  columnSelection,
  drillToSet,
  setBuilderReady,
} from "../../support/set-builder";

test(
  "Set Builder drill lives in the URL — Back undoes the last pick, and coming back to the page restores the drill from the address with focus in the deepest open column, nothing highlighted, so Enter there stays put, and re-picking the selected sport cuts the drill to it in one Back step (NEO-224, NEO-781)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToSet(page, env);
    await expect(columnSelection(page, "Sets", "Topps Chrome")).toBeVisible();

    // Back undoes the Set pick: the Sets column is open again, focused.
    await page.goBack();
    await expect(columnSearch(page, "Sets")).toBeFocused();
    await expect(columnSelection(page, "Manufacturers", "Topps")).toBeVisible();
    await expect(columnHeading(page, "Variant Types")).toBeHidden();
    await expectAccessible(page, { label: "Sets column re-opened by Back" });

    // Keyboard only: type goes to the focused search, Enter picks the match.
    await page.keyboard.type("Topps Chrome");
    await expect(columnSearch(page, "Sets")).toHaveValue("Topps Chrome");
    await expect(columnOption(page, "Sets", "Topps Chrome")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(columnHeading(page, "Variant Types")).toBeVisible();
    await expect(columnSelection(page, "Sets", "Topps Chrome")).toBeVisible();

    // Focus follows into Variant Types.
    await page.keyboard.type("Ins");
    await expect(columnSearch(page, "Variant Types")).toHaveValue("Ins");

    // Leave for another Catalog page and type there.
    await page.getByRole("navigation", { name: "Catalog sections" }).getByRole("link", { name: "Teams" }).click();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();
    // No axe here (NEO-628, GUIDE "Accessibility checks", one check per state): the Team Management
    // page is owned by admin/team-management-filter and its section tabs by
    // admin/admin-section-navigation, the same state this spec passes through.
    const filter = page.getByRole("textbox", { name: "Filter teams" });
    await filter.fill("zz");
    await expect(filter).toHaveValue("zz");

    // Coming back restores the drill from the address, focus in the deepest column.
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnSelection(page, "Sets", "Topps Chrome")).toBeVisible();
    await expect(columnHeading(page, "Variant Types")).toBeVisible();
    const vtSearch = columnSearch(page, "Variant Types");
    await expect(vtSearch).toHaveValue("");
    await expect(vtSearch).toHaveAttribute("placeholder", "Search variant types...");
    await expect(vtSearch).toBeFocused();
    // The deepest column is on screen (a phone's row scrolls sideways) ...
    await expect(vtSearch).toBeInViewport();
    // ... and opens with no row highlighted: nothing for Enter to take.
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(vtSearch).not.toHaveAttribute("aria-activedescendant");
    await expectAccessible(page, { label: "Drill restored from the address" });

    // Enter on the empty box picks nothing: the set stays the pick, the column
    // stays open on its rows with none chosen, and focus stays in its box.
    await page.keyboard.press("Enter");
    await expect(columnSelection(page, "Sets", "Topps Chrome")).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(columnSelection(page, "Variant Types", "Base")).toHaveCount(0);
    await expect(vtSearch).toBeFocused();
    await expect(vtSearch).not.toHaveAttribute("aria-activedescendant");

    // NEO-781 (cf40049b): re-picking the selected sport, with picks below it, is a
    // fresh pick of it: ONE push cuts the address to the sport, the Sports column
    // folds to its card, the caret goes to the empty Years box with nothing
    // highlighted, and the attributes panel is the sport's.
    const deeper = page.url();
    await columnSelection(page, "Sports", "Baseball").click();
    await expect(columnSearch(page, "Sports")).toBeVisible();
    await columnOption(page, "Sports", "Baseball").click();
    await expect(page).toHaveURL(/\?sport=[^&]+$/);
    await expect(columnSelection(page, "Sports", "Baseball")).toBeVisible();
    const yearsSearch = columnSearch(page, "Years");
    await expect(yearsSearch).toBeFocused();
    await expect(yearsSearch).not.toHaveAttribute("aria-activedescendant");
    await expect(columnOption(page, "Years", "2024")).toBeVisible();
    await expect(columnSelection(page, "Years", "2024")).toHaveCount(0);
    await expect(columnHeading(page, "Manufacturers")).toHaveCount(0);
    const panel = page.getByRole("region", { name: "Set attributes panel" });
    await expect(panel.getByRole("heading", { name: "Attributes for Baseball (Sport)", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Drill cut to the sport by re-picking it" });
    const cut = page.url();

    // With nothing below it, a re-pick moves nothing: no push, the address stays.
    await columnSelection(page, "Sports", "Baseball").click();
    await expect(columnSearch(page, "Sports")).toBeVisible();
    await columnOption(page, "Sports", "Baseball").click();
    await expect(columnSelection(page, "Sports", "Baseball")).toBeVisible();
    await expect(columnHeading(page, "Years")).toBeVisible();
    await expect(page).toHaveURL(cut);

    // One Back undoes the cut (so the no-op pushed nothing): the set drill returns.
    await page.goBack();
    await expect(page).toHaveURL(deeper);
    await expect(columnSelection(page, "Sets", "Topps Chrome")).toBeVisible();
    await expect(columnHeading(page, "Variant Types")).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Attributes for Topps Chrome (Set)", exact: true })).toBeVisible();

    // Where the caret sits after this Back is not this step's claim (the restore
    // above proves focus): the operator clicks into the Variant Types box to finish.
    await vtSearch.click();
    await expect(vtSearch).toBeFocused();
    await page.keyboard.type("Base");
    await expect(vtSearch).toHaveValue("Base");
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
  },
);
