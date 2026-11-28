// ONE FEATURE (R1, NEO-681): the Set Up wizard's Build ledger offers a pink-outline "Tidy Up All"
// in its headline while any row is waiting on Tidy Up, and it walks every such row's cards in ONE
// dialog, row after row in ledger order, then closes. The run is in the address (`tidyAll=1`
// beside the row being walked), Esc ends the whole run, and the browser's Back from the second
// row's first card returns to the first row's last card. Each row's own "Tidy Up for <row>" is
// pink too.
//
// WHERE (said in the report): the logged-out demo at /demo/set-up, not the signed-in wizard. The
// demo mounts the same BuildLedger, `useTidyAll`, TidyUpWalk and `useTidyWalkUrl` restart as the
// wizard's BuildStep; reaching two built rows with pink cards in the signed-in wizard needs a
// hand-made set with a reconciled insert section, which no existing spec or helper reaches.
// The demo's Build step starts its run on open: Base needs Match Cards once, then Base (6 cards
// with no team) and Chrome Prospect Autographs (4 autographs with no format) end on Tidy Up; no
// other row has a card to tidy.
//
// R2: the run is proved by the dialog's own name (each row's title), the walk's bar, which spans
// the whole run (NEO-681, Jason 2026-11-28: "it should include all cards that need to be tidy'd
// up"): every tidy row's cards are planned from the start and each Skip moves it one card on, row
// switch included (6 + 4 = 10 cards: 0%, 10%, ... 60% on row 2's first card), the card on screen,
// and the address. Back across the row switch moves no card back, as Back within a row moves
// none, so the bar holds at 6 of 10; Esc by the dialog gone, the address clean and focus back on
// the button; the end by the dialog gone with nothing after it. Skip writes nothing, so both rows
// stay tidy and the button stays.
//
// FIXTURE: none. The demo is in-memory and public (no sign-in, no Convex write); every run starts
// from the same fixture. Re-runnable.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  expectWalkProgress,
  skipCard,
  tidyCardIdentity,
  tidyFooterButton,
  tidyWalk,
} from "../../support/tidy-walk";

// NeonButton "negative": the --neon-pink-text role, dark (#ff40a3) or light (#c40068).
const PINK_TEXT = /^rgb\((255, 64, 163|196, 0, 104)\)$/;
const BASE_TITLE = /^Tidy up 2026 .*Bowman Chrome$/;
const AUTOS_TITLE = /^Tidy up 2026 .*Bowman Chrome.* Chrome Prospect Autographs$/;
const BASE_CARDS = 6;
const AUTOS_CARDS = 4;
/** Every card the run walks, both rows (the bar's denominator from the first card on). */
const RUN_CARDS = BASE_CARDS + AUTOS_CARDS;

test(
  "Set Up wizard (demo) — Tidy Up All walks every tidy row's cards in one dialog, Esc ends the run, Back crosses rows (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page }) => {
    await page.goto("/demo/set-up?step=build");
    await expect(page.getByRole("heading", { name: "Build", exact: true, level: 2 })).toBeVisible({ timeout: LAUNCH_GATE });

    // ── The run: Base stops on Match Cards once; confirmed, it builds on to Tidy Up ──
    const matchBase = page.getByRole("button", { name: "Match Cards for Base", exact: true });
    await expect(matchBase).toBeVisible();
    await matchBase.click();
    const match = page.getByRole("dialog", { name: /^Match Cards/ });
    await match.getByRole("button", { name: "Confirm card matches", disabled: false }).click();
    await expect(match).toBeHidden();

    const tidyBase = page.getByRole("button", { name: "Tidy Up for Base", exact: true });
    const tidyAutos = page.getByRole("button", { name: "Tidy Up for Chrome Prospect Autographs", exact: true });
    const all = page.getByRole("button", { name: "Tidy Up All", exact: true });
    await expect(tidyBase).toBeVisible();
    await expect(tidyAutos).toBeVisible();
    await expect(all).toBeVisible();
    await expect(all).toHaveText("Tidy Up All");
    // Pink, all three: Tidy Up is a must-fix, never the blue of Match Cards or Try again.
    await expect(all).toHaveCSS("color", PINK_TEXT);
    await expect(tidyBase).toHaveCSS("color", PINK_TEXT);
    await expect(tidyAutos).toHaveCSS("color", PINK_TEXT);
    await expectAccessible(page, { label: "Set Up demo: Build ledger with Tidy Up All" });

    const walk = tidyWalk(page);

    // ── Esc ends the run: no second row opens, the address is clean, focus is back on the button ──
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=base(&|$)/);
    await expectWalkProgress(page, 0, RUN_CARDS);
    await page.keyboard.press("Escape");
    await expect(walk).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&](tidyAll|tidy)=/);
    await expect(all).toBeFocused();

    // ── Tidy Up All again: Base's cards first, in one dialog ──
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expectWalkProgress(page, 0, RUN_CARDS);
    // No axe pass inside the walk here: the demo page has no app banner, so with the walk open the
    // only banner is the dialog's own header and `expectAccessible` cannot read the page's mode. The
    // walk is production's TidyUpWalk, checked by axe in the signed-in Tidy Up specs.
    for (let i = 1; i < BASE_CARDS; i++) {
      await skipCard(page);
      await expectWalkProgress(page, i, RUN_CARDS);
    }
    // Base's last card: remember it, then Skip moves the SAME dialog on to the next tidy row.
    const lastBase = await tidyCardIdentity(page).allTextContents();
    expect(lastBase.length, "Base's last card is on screen").toBeGreaterThan(0);
    await tidyFooterButton(page, "skip", { usable: true }).click();

    // ── Row 2: Chrome Prospect Autographs, its first card, in the address with tidyAll=1 ──
    await expect(walk).toHaveAccessibleName(AUTOS_TITLE);
    await expect(walk).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=autos(&|$)/);
    // The bar did not reset: Base's six cards are done, of the run's ten.
    await expectWalkProgress(page, BASE_CARDS, RUN_CARDS);
    await expect(walk.getByRole("img", { name: /^Card #CPA-/ })).toBeVisible();

    // ── Back from row 2's first card lands on row 1's last card ──
    await page.goBack();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=base(&|$)/);
    await expect(tidyCardIdentity(page)).toHaveText(lastBase);
    // Back moves no card back (as within a row): still Base's six of the run's ten, never counted twice.
    await expectWalkProgress(page, BASE_CARDS, RUN_CARDS);

    // ── On again, through row 2 to its end: nothing tidy follows, so the run closes ──
    await tidyFooterButton(page, "skip", { usable: true }).click();
    await expect(walk).toHaveAccessibleName(AUTOS_TITLE);
    await expectWalkProgress(page, BASE_CARDS, RUN_CARDS);
    for (let i = 1; i < AUTOS_CARDS; i++) {
      await skipCard(page);
      await expectWalkProgress(page, BASE_CARDS + i, RUN_CARDS);
    }
    await expect(walk.getByRole("img", { name: /^Card #CPA-/ })).toBeVisible();
    await tidyFooterButton(page, "skip", { usable: true }).click();
    await expect(walk).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&](tidyAll|tidy)=/);
    // Skip wrote nothing: both rows still wait on Tidy Up, so the button is still offered.
    await expect(tidyBase).toBeVisible();
    await expect(tidyAutos).toBeVisible();
    await expect(all).toBeVisible();
  },
);
