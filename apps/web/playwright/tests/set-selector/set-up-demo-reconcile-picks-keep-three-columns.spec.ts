// ONE FEATURE (R1, NEO-716): on Reconcile Inserts, with three columns to pick from (BSC, SportLots,
// the checklist), the operator takes ONE pick per column, keeps fewer than all of them as one set
// with "Keep picks as one set", or makes a set at once by picking every column; and Ready, stacked
// over Pending, starts folded behind its "Ready (N)" toggle, while the empty Pending below it is folded
// to a "Pending (0)" toggle until an item comes back to it (NEO-724).
//
// WHERE: the logged-out demo at /demo/set-up?step=inserts. It mounts the real ReconciliationModal
// inline (presentation "embedded", as the wizard's step does) with all three sources, every insert
// auto-paired in Ready. The signed-in wizard reaches three columns only on a real set with BSC and
// SportLots ids and a checklist, which R7a keeps read-only.
//
// R2, what proves each claim (all perceivable):
// - Fold: the toggle's `aria-expanded` and the "Filter NeonBinder sets" box hidden, then shown.
// - Empty Pending folded (NEO-724): its heading reads "Pending (0)" and holds a toggle with
//   `aria-expanded="false"`; the explainer is hidden and (lg up) the three column regions are gone; on
//   desktop, with Ready folded too, the toggle is in the viewport (both headers sit at the top). The
//   first Ready set removed un-folds it: a plain heading (no button) and the three regions back.
// - A pick: the row's `aria-pressed`, and the Ready rows' "Add <pick> to this set, <set>" buttons
//   (the attach offer exists only while something is picked).
// - Two picks short of every column: the "Picked items" group naming both, Ready's count unchanged.
// - Keep / every column picked: Ready's count up one, the picks' rows gone from Pending, no group.
// - Click-off and Clear: the group gone, no attach offer, Ready's count unchanged, the rows still in
//   Pending. Unpick: the group gone with the OTHER pick still offered.
// - Focus never moves on a pick: the clicked row keeps focus while the picks bar appears.
// Removing a Ready set ("Remove set <title>") is how the spec fills Pending; its rows coming back is
// asserted too.
//
// MOBILE: below lg the columns are not scrolling panes, so they are not regions; rows are found on
// the page by their exact badge-prefixed names, which are unique across columns. The fold toggle is
// there at every width (NEO-716 fix), so both projects assert it.
//
// NOT COVERED: dragging a pending row onto another to pick both. There is no drag helper in
// support/ (R3), and a dnd-kit pointer drag hand-built here would test the drag sensor more than the
// picks; the unit suite (ReconciliationModal.picks.test.tsx) covers drag-picks.
//
// No page.goBack(): nothing here changes the address (the fold and the picks are local state).
//
// FIXTURE: none. The demo is in-memory and public (no sign-in, no Convex write); every run starts
// from the same fixture. Re-runnable.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expandReady } from "../../support/set-up-wizard";

type Column = "BSC" | "SL" | "Checklist";
const REGION: Record<Column, string> = {
  BSC: "BSC items",
  SL: "SportLots items",
  Checklist: "Checklist sections",
};

/** One demo insert: its Ready title, its marketplace sets' name and its checklist section. */
interface Insert {
  title: string;
  market: string;
  section: string;
}
const insert = (title: string): Insert => ({ title, market: `2026 Bowman Chrome ${title}`, section: title });
const RETRO = insert("Retro Futures");
const HEROES = insert("Home Field Heroes");
const REPORTS = insert("Scouting Reports");
/** A Ready set the spec never touches: its attach button proves a pick is held. */
const KEPT_SET = "Chrome Prospects";

test(
  "Set Up wizard (demo) — Reconcile Inserts: Ready starts folded; one pick per column, Keep makes a set of fewer, every column makes one at once (NEO-716)",
  { tag: ["@set-selector"] },
  async ({ page, isMobile }) => {
    await page.goto("/demo/set-up?step=inserts");
    await expect(page.getByRole("heading", { name: "Reconcile Inserts", level: 2 })).toBeVisible({
      timeout: LAUNCH_GATE,
    });

    const readyHeading = page.getByRole("heading", { name: /^Ready \(\d+\)$/, level: 3 });
    const pendingHeading = page.getByRole("heading", { name: /^Pending \(\d+\)$/, level: 3 });
    const readyToggle = readyHeading.getByRole("button", { name: /^Ready \(\d+\)$/ });
    const readyFilter = page.getByLabel("Filter NeonBinder sets");
    const bar = page.getByRole("group", { name: "Picked items" });
    const keep = bar.getByRole("button", { name: "Keep picks as one set", exact: true });
    const clear = bar.getByRole("button", { name: "Clear picks", exact: true });
    const removeSet = (title: string) => page.getByRole("button", { name: `Remove set ${title}`, exact: true });

    // A column's list: a named region while it scrolls on its own (lg and up), else the page.
    const column = (c: Column): Page | Locator => (isMobile ? page : page.getByRole("region", { name: REGION[c] }));
    const row = (c: Column, name: string) =>
      column(c).getByRole("button", { name: `${c} ${name}`, exact: true });
    const rowsOf = (i: Insert) => ({
      bsc: row("BSC", i.market),
      sl: row("SL", i.market),
      checklist: row("Checklist", i.section),
    });
    /** A Ready row's offer to take what is picked: only there while `label` is the whole pick. */
    const attachOffer = (label: string) =>
      page.getByRole("button", { name: `Add ${label} to this set, ${KEPT_SET}`, exact: true });
    const anyAttachOffer = page.getByRole("button", { name: new RegExp(`^Add .+ to this set, ${KEPT_SET}$`) });

    async function count(heading: Locator): Promise<number> {
      const text = (await heading.textContent()) ?? "";
      const n = Number(/\((\d+)\)/.exec(text)?.[1]);
      expect(Number.isInteger(n), `a count in "${text}"`).toBe(true);
      return n;
    }
    const readyIs = (n: number) => expect(readyHeading).toHaveAccessibleName(`Ready (${n})`);

    // ── Ready starts folded at every width: the toggle says so and its body is hidden ──
    await expect(readyToggle).toHaveCount(1);
    await expect(readyToggle).toHaveAttribute("aria-expanded", "false");
    await expect(readyFilter).toBeHidden();
    await expect(removeSet(RETRO.title)).toBeHidden();
    // ...and Pending, below it, is empty (every insert is paired), so it is folded too (NEO-724): its
    // heading is a "Pending (0)" toggle and its columns and explainer are hidden.
    const pendingToggle = pendingHeading.getByRole("button", { name: "Pending (0)", exact: true });
    await expect(pendingHeading).toHaveAccessibleName("Pending (0)");
    await expect(pendingToggle).toBeVisible();
    await expect(pendingToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText(/^Pick one from each column to make a set/)).toBeHidden();
    if (!isMobile) {
      for (const c of ["BSC", "SL", "Checklist"] as const) {
        await expect(page.getByRole("region", { name: REGION[c] })).toHaveCount(0);
      }
      // Both folded, both headers sit at the top of the step: Pending's is on screen without a scroll,
      // right under Ready's (a folded Ready no longer stretches over the box and pushes it down).
      // Measured 2026-12-03 at the desktop project's size: 22 px; a stretched Ready put it 353 px down.
      await expect(pendingToggle).toBeInViewport();
      const readyBox = (await readyToggle.boundingBox())!;
      const pendingBox = (await pendingToggle.boundingBox())!;
      const gap = pendingBox.y - (readyBox.y + readyBox.height);
      expect(gap, `Pending's header ${gap}px under Ready's`).toBeGreaterThanOrEqual(0);
      expect(gap, `Pending's header ${gap}px under Ready's`).toBeLessThan(48);
    }

    // ── Unfold it (the shared helper requires the toggle) ──
    await expandReady(page);
    await expect(readyToggle).toHaveAttribute("aria-expanded", "true");
    await expect(readyFilter).toBeVisible();
    await expect(removeSet(RETRO.title)).toBeVisible();
    await expect(removeSet(KEPT_SET)).toBeVisible();

    const ready0 = await count(readyHeading);
    const pending0 = await count(pendingHeading);

    // ── Fill Pending: three Ready sets sent back, three rows each ──
    for (const [n, i] of [RETRO, HEROES, REPORTS].entries()) {
      await removeSet(i.title).click();
      await expect(removeSet(i.title)).toHaveCount(0);
      if (n === 0) {
        // The first item back un-folds Pending: the plain heading returns and the columns show.
        await expect(pendingHeading).toHaveAccessibleName(`Pending (${pending0 + 3})`);
        await expect(pendingHeading.getByRole("button")).toHaveCount(0);
        if (!isMobile) {
          for (const c of ["BSC", "SL", "Checklist"] as const) {
            await expect(page.getByRole("region", { name: REGION[c] })).toBeVisible();
          }
        }
      }
      const rows = rowsOf(i);
      await expect(rows.bsc).toBeVisible();
      await expect(rows.sl).toBeVisible();
      await expect(rows.checklist).toBeVisible();
    }
    await readyIs(ready0 - 3);
    await expect(pendingHeading).toHaveAccessibleName(`Pending (${pending0 + 9})`);

    const retro = rowsOf(RETRO);
    const heroes = rowsOf(HEROES);
    const reports = rowsOf(REPORTS);

    // ── One pick: held (pressed, offered to Ready sets), no bar yet; focus stays on the row ──
    await retro.bsc.click();
    await expect(retro.bsc).toHaveAttribute("aria-pressed", "true");
    await expect(retro.bsc).toBeFocused();
    await expect(attachOffer(RETRO.market)).toBeVisible();
    await expect(bar).toHaveCount(0);

    // ── One pick per column: another BSC row swaps the BSC pick ──
    await heroes.bsc.click();
    await expect(heroes.bsc).toHaveAttribute("aria-pressed", "true");
    await expect(retro.bsc).not.toHaveAttribute("aria-pressed", "true");
    await expect(attachOffer(HEROES.market)).toBeVisible();
    await expect(attachOffer(RETRO.market)).toHaveCount(0);
    await retro.bsc.click();
    await expect(attachOffer(RETRO.market)).toBeVisible();

    // ── BSC + Checklist, short of SportLots: the picks bar names both; no set is made ──
    await retro.checklist.click();
    await expect(retro.checklist).toHaveAttribute("aria-pressed", "true");
    // Focus is where the operator clicked: the bar appearing did not take it.
    await expect(retro.checklist).toBeFocused();
    await expect(bar).toBeVisible();
    await expect(bar).toContainText(RETRO.market);
    await expect(bar).toContainText(RETRO.section);
    await expect(attachOffer(`${RETRO.market} + ${RETRO.section}`)).toBeVisible();
    await readyIs(ready0 - 3);
    // Axe in light and dark, ending dark (GUIDE "Accessibility checks"). The demo page has no banner,
    // so expectAccessible cannot flip it through the OS; the demo's own "Demo theme" switch does,
    // and each mode is proven by what is painted: the page title in that mode's ink (the `ink` role
    // of app/theme.css, as support/theme.ts LOOKS mirrors it). Switching mode keeps the picks.
    const demoTheme = page.getByRole("radiogroup", { name: "Demo theme" });
    const pageTitle = page.getByRole("heading", { level: 1, name: "Set up 2026 Bowman Chrome" });
    const INK = { light: "rgb(24, 18, 43)", dark: "rgb(255, 255, 255)" } as const;
    for (const mode of ["light", "dark"] as const) {
      const radio = demoTheme.getByRole("radio", { name: mode === "light" ? "Light" : "Dark", exact: true });
      await radio.check();
      await expect(radio).toBeChecked();
      await expect(pageTitle).toHaveCSS("color", INK[mode]);
      await expect(bar).toBeVisible();
      await expect(retro.bsc).toHaveAttribute("aria-pressed", "true");
      await expect(retro.checklist).toHaveAttribute("aria-pressed", "true");
      await expectAccessible(page, {
        label: `Set Up demo: Reconcile Inserts, Ready open, picks bar showing (${mode})`,
      });
    }

    // ── Keep: the two picks become one set; SportLots' row stays in Pending ──
    await keep.click();
    await readyIs(ready0 - 2);
    await expect(bar).toHaveCount(0);
    await expect(retro.bsc).toHaveCount(0);
    await expect(retro.checklist).toHaveCount(0);
    await expect(retro.sl).toBeVisible();
    await expect(anyAttachOffer).toHaveCount(0);

    // ── Every column picked: the set is made at once, no bar, no Keep ──
    await heroes.bsc.click();
    await heroes.sl.click();
    await expect(bar).toBeVisible();
    await expect(bar).toContainText(HEROES.market);
    await heroes.checklist.click();
    await readyIs(ready0 - 1);
    await expect(heroes.bsc).toHaveCount(0);
    await expect(heroes.sl).toHaveCount(0);
    await expect(heroes.checklist).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await expect(anyAttachOffer).toHaveCount(0);
    await expect(reports.bsc).toBeVisible();

    // ── Click-off: two picks, then a click on the Pending heading puts them down; no set made ──
    await reports.bsc.click();
    await reports.sl.click();
    await expect(bar).toBeVisible();
    await pendingHeading.click();
    await expect(bar).toHaveCount(0);
    await expect(anyAttachOffer).toHaveCount(0);
    await expect(reports.bsc).not.toHaveAttribute("aria-pressed", "true");
    await expect(reports.sl).not.toHaveAttribute("aria-pressed", "true");
    await readyIs(ready0 - 1);
    await expect(reports.bsc).toBeVisible();
    await expect(reports.sl).toBeVisible();

    // ── Unpick: clicking a pick again drops that one pick only ──
    await reports.bsc.click();
    await reports.checklist.click();
    await expect(bar).toBeVisible();
    await reports.bsc.click();
    await expect(reports.bsc).not.toHaveAttribute("aria-pressed", "true");
    await expect(bar).toHaveCount(0);
    await expect(attachOffer(REPORTS.section)).toBeVisible();

    // ── Clear: the bar's own way to put every pick down ──
    await reports.sl.click();
    await expect(bar).toBeVisible();
    await expect(bar).toContainText(REPORTS.market);
    await expect(bar).toContainText(REPORTS.section);
    await clear.click();
    await expect(bar).toHaveCount(0);
    await expect(anyAttachOffer).toHaveCount(0);
    await expect(reports.sl).not.toHaveAttribute("aria-pressed", "true");
    await expect(reports.checklist).not.toHaveAttribute("aria-pressed", "true");
    await readyIs(ready0 - 1);
    await expect(reports.bsc).toBeVisible();
    await expect(reports.checklist).toBeVisible();
  },
);
