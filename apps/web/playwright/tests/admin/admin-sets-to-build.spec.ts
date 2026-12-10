// NEO-780 — an admin's way to this year's sets still to build: the dashboard's "N sets to build"
// tile opens /admin, whose "Sets to build" section lists each set with one door, and the Set
// Builder opens on a set from a bare `?set=<id>` link (the door a "Sync" row uses), rewriting the
// URL to the full drill so Back leaves it; a link to something that is not a set opens the plain
// Set Builder with a line saying so.
//
// The list is shared and read live (`convex/setsToBuild.ts`): the seed's year-wide current-year
// Sets sync alone leaves hundreds of BSC sets with no Base cards, and the section shows the 50
// newest. So no total is asserted (R2: the tile's count is only ">= 1"), and no row is followed:
// opening the Set Up wizard or the Set Builder on a listed set starts that set's marketplace
// fetch, a write to a real set this spec is not the registered writer of (R7a). The rows are read
// (name and where the link goes) and the deep link is proved on the seed's 2024 Topps Chrome,
// which the cascade opens read-only (its types are synced by the seed; R9 `drillToSet` finds it).
//
// Every wait is 7 s (R5): each step is one read of our own.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { columnSelection, columnHeading, drillToSet, setBuilderReady } from "../../support/set-builder";

const CURRENT_YEAR = new Date().getUTCFullYear();
const SECTION_NAME = /^Sets to build\s*,\s*\d[\d,]*\+?$/;
const GONE_LINE = "That set isn't around anymore. Pick one below.";

test(
  "Admin: the sets-to-build tile opens the hub's list, and a set link opens the Set Builder on that set",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    // ══ The dashboard tile: at least one set to build, a link to /admin ══
    await signIn("/dashboard");
    const tile = page.getByRole("link", { name: /^\d[\d,]*\+? sets? to build Open Admin$/ });
    await expect(tile).toBeVisible({ timeout: LAUNCH_GATE });
    await expectAccessible(page, { label: "Dashboard with the sets-to-build tile" });
    await tile.click();

    // ══ The hub: the section, its rows ══
    await expect(page).toHaveURL(/\/admin$/);
    const section = page.getByRole("region", { name: SECTION_NAME });
    await expect(section.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();
    const rows = section.getByRole("listitem");
    await expect(rows.first()).toBeVisible();
    // Every row names a set of this year by its label, and its one door says which kind.
    const doorName = new RegExp(`^(Set up|Sync) ${CURRENT_YEAR} \\S.*$`);
    const firstDoor = rows.first().getByRole("link");
    await expect(firstDoor).toHaveCount(1);
    await expect(firstDoor).toHaveAccessibleName(doorName);
    // A "Set up" door goes to the wizard on that set, a "Sync" door to the Set Builder on it.
    const setUpDoor = section.getByRole("link", { name: new RegExp(`^Set up ${CURRENT_YEAR} `) }).first();
    const syncDoor = section.getByRole("link", { name: new RegExp(`^Sync ${CURRENT_YEAR} `) }).first();
    await expect(setUpDoor.or(syncDoor).first()).toBeVisible();
    if ((await setUpDoor.count()) > 0) {
      await expect(setUpDoor).toHaveAttribute("href", /^\/admin\/set-builder\/set-up\?set=[^&]+$/);
    }
    if ((await syncDoor.count()) > 0) {
      await expect(syncDoor).toHaveAttribute("href", /^\/admin\/set-builder\?set=[^&]+$/);
    }
    if (isMobile) {
      // The first row's door sits inside the phone's width: nothing runs off the right edge.
      await firstDoor.scrollIntoViewIfNeeded();
      await expect(firstDoor).toBeInViewport();
      const box = await firstDoor.boundingBox();
      const viewport = page.viewportSize();
      expect(box, "the first row's door has a box").not.toBeNull();
      expect(viewport, "the phone viewport").not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
    }
    await expectAccessible(page, { label: "Admin hub with Sets to build" });

    // ══ A bare `?set=<id>` opens the Set Builder on that set, the drill written into the URL ══
    // The id is the seed's 2024 Topps Chrome, read from the drill's own URL (R9).
    await drillToSet(page, env);
    const setId = new URL(page.url()).searchParams.get("set");
    expect(setId, "the drill's URL names the set").toBeTruthy();
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();
    await page.goto(`/admin/set-builder?set=${encodeURIComponent(setId!)}`);
    await expect(page).toHaveURL(
      new RegExp(`/admin/set-builder\\?sport=[^&]+&year=[^&]+&brand=[^&]+&set=${setId}$`),
    );
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnSelection(page, "Sports", "Baseball")).toBeVisible();
    await expect(columnSelection(page, "Years", "2024")).toBeVisible();
    await expect(columnSelection(page, "Manufacturers", "Topps")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Sets: Topps Chrome( .*)? — change$/ })).toBeVisible();
    // The set opened: nothing says it is gone.
    await expect(page.getByText(GONE_LINE)).toHaveCount(0);
    await expectAccessible(page, { label: "Set Builder opened from a set link" });
    // The bare link was replaced, not stacked: Back leaves the Set Builder for the hub.
    await page.goBack();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();

    // ══ A link to something that is not a set: the plain Set Builder, `set` dropped, a line ══
    await page.goto("/admin/set-builder?set=notAnId");
    await expect(page.getByRole("status").filter({ hasText: GONE_LINE })).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/set-builder$/);
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnHeading(page, "Sports")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Sports: .+ — change$/ })).toHaveCount(0);
  },
);
