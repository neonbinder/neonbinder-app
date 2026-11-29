// ONE FEATURE (R1, NEO-681): in the signed-in Set Up wizard, the Build ledger's pink "Tidy Up All"
// walks every row that is waiting on Tidy Up in ONE dialog, row after row in ledger order, then
// closes. The run is in the address (`tidyAll=1` beside the row being walked), the browser's Back
// from the second row's first card returns to the first row's last card, Esc ends the whole run,
// and each row's own "Tidy Up for <row>" is pink too.
//
// This is the wizard's own wiring (BuildStep: `useTidyAll`, `openTidyAll`, `TidyWalkHost` keyed by
// the row, `onFinished`, the focus hand-back's `switchingRef`), separate from the demo's
// (`set-up-demo-tidy-up-all-walks-every-tidy-row-in-one-dialog`), on real built rows.
//
// R2: the run is proved by the dialog's own name (each row's title), the walk's bar, which spans
// the whole run (NEO-681, Jason 2026-11-28: "it should include all cards that need to be tidy'd
// up"; 2 + 2 cards: 0%, 25%, 50% on the second row's first card, 75%; Back across the rows moves
// no card back, as Back within a row moves none, so it holds at 50%), the card on screen and the
// address; the crossing by the second row's title in the SAME single
// dialog; Back by the first row's title, row and last card's number. Focus never falls to the page
// between rows: the run's Esc is the dialog's own key handler, so an Esc pressed on the second
// row's first card, with nothing clicked since the crossing, ends the run only if focus is inside
// the dialog (on the page it does nothing and the dialog stays). The walk also repairs focus it
// loses by itself, so a broken BuildStep `switchingRef` alone stays green here (planted, NEO-681).
// The Esc's own result: the dialog gone, the address clean, focus back on Tidy Up All. A second
// Tidy Up All is a new run: it starts again on the Base's first card, whatever the first run
// skipped (production's Set Builder opens every walk as a new sitting). The end: after the second
// row's last card the dialog closes with nothing after it. Skip writes nothing, so both rows stay
// tidy and the buttons stay (paired with the negatives).
//
// Planted-break proof (NEO-681, BuildStep.tsx, in a HEAD snapshot): a throw in `openTidyAll` reds
// at the Base's title; TidyWalkHost's `onFinished` cut reds at the second row's title.
//
// NOT COVERED HERE (said in the report): the wizard's settle-on-read (a card whose waiting player
// name its linked team settles does not count on the row) needs two same-name players with stints
// staged after the build; it is not staged in this spec.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sut`): ONE hand-made set per attempt, `sut<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps`, made and built by `buildTwoTidyRowsInSetUp`: an empty
// `Insert` type and a `Base` type, the checklist pasted in the wizard with `BASE CARDS` (#1, #2)
// and `ROOKIE STARS` (#RS-1, #RS-2), every card naming a player nobody has (minted from the
// attempt token, in a sport with no lookup) and no team, so all four cards are pink. Reconcile
// inserts makes `Rookie Stars` from the second section; Build it COMMITS the four cards. Nothing is
// deleted: the set, its rows, its cards and its run are this attempt's alone, read by no other
// spec. Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { setBuilderReady } from "../../support/set-builder";
import {
  buildTwoTidyRowsInSetUp,
  setUpFooter,
  setUpNext,
  tidyUpRowButton,
} from "../../support/set-up-wizard";
import {
  expectWalkProgress,
  skipCard,
  tidyCardIdentity,
  tidyFooterButton,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

// NeonButton "negative": the --neon-pink-text role, dark (#ff40a3) or light (#c40068).
const PINK_TEXT = /^rgb\((255, 64, 163|196, 0, 104)\)$/;

test(
  "Set Up wizard — Tidy Up All walks both tidy rows' cards in one dialog, Back crosses rows, Esc ends the run (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `sut${T}`;
    const BASE = [
      { number: "1", player: `Ada Sutbase${T}` },
      { number: "2", player: `Bo Sutbase${T}` },
    ];
    const INSERT = {
      section: "ROOKIE STARS",
      name: "Rookie Stars",
      cards: [
        { number: "RS-1", player: `Cy Sutrookie${T}` },
        { number: "RS-2", player: `Di Sutrookie${T}` },
      ],
    };
    /** Every card the run walks, both rows (the bar's denominator from the first card on). */
    const RUN_CARDS = BASE.length + INSERT.cards.length;
    const BASE_TITLE = tidyUpName({ year: "2026", set: SET });
    const INSERT_TITLE = tidyUpName({ year: "2026", set: SET, variant: INSERT.name });
    const rowParam = () => new URL(page.url()).searchParams.get("row");

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE LEDGER: two built rows waiting on Tidy Up ══
    await buildTwoTidyRowsInSetUp(page, env, { set: SET, base: BASE, insert: INSERT });
    const tidyBase = tidyUpRowButton(page, "Base");
    const tidyInsert = tidyUpRowButton(page, INSERT.name);
    const all = page.getByRole("button", { name: "Tidy Up All", exact: true });
    await expect(all).toBeVisible();
    await expect(all).toHaveText("Tidy Up All");
    // Pink, all three: Tidy Up is a must-fix, never the blue of Match Cards or Try again.
    await expect(all).toHaveCSS("color", PINK_TEXT);
    await expect(tidyBase).toHaveCSS("color", PINK_TEXT);
    await expect(tidyInsert).toHaveCSS("color", PINK_TEXT);
    // Both rows need the admin, so Done is held and says so.
    await expect(setUpNext(page, "Done")).toHaveAttribute("aria-disabled", "true");
    await expect(setUpFooter(page).getByText("2 still need you.")).toBeVisible();
    await expectAccessible(page, { label: "Set Up wizard: Build ledger with Tidy Up All" });

    const walk = tidyWalk(page);
    const dialogs = page.getByRole("dialog");

    // ══ ROW 1: Tidy Up All opens ONE dialog on the Base, the run in the address ══
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=[^&]+/);
    const baseRow = rowParam();
    // The bar spans the run from its first card: both rows' cards are planned.
    await expectWalkProgress(page, 0, RUN_CARDS);
    await skipCard(page);
    await expectWalkProgress(page, 1, RUN_CARDS);
    // The Base's last card: remember it, then Skip moves the SAME dialog on to the next tidy row.
    const lastBase = await tidyCardIdentity(page).allTextContents();
    expect(lastBase.length, "the Base's last card is on screen").toBeGreaterThan(0);
    await tidyFooterButton(page, "skip", { usable: true }).click();

    // ══ ROW 2: Rookie Stars' first card, in the same one dialog, still a run ══
    await expect(walk).toHaveAccessibleName(INSERT_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=[^&]+/);
    const insertRow = rowParam();
    expect(insertRow, "the run moved to another row").not.toBe(baseRow);
    // The bar did not reset at the row switch: the Base's cards are done, of the run's four.
    await expectWalkProgress(page, BASE.length, RUN_CARDS);
    await expect(walk.getByRole("img", { name: /^Card #RS-/ })).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Set Up wizard: Tidy Up All on the second row's first card" });

    // ══ BACK from row 2's first card lands on row 1's last card ══
    await page.goBack();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    expect(rowParam(), "Back returned to the Base's row").toBe(baseRow);
    await expect(tidyCardIdentity(page)).toHaveText(lastBase);
    // Back moves no card back (as within a row): still the Base's two of four, never counted twice.
    await expectWalkProgress(page, BASE.length, RUN_CARDS);

    // ══ ESC ends the run, pressed on row 2 with nothing clicked since the crossing ══
    await tidyFooterButton(page, "skip", { usable: true }).click();
    await expect(walk).toHaveAccessibleName(INSERT_TITLE);
    await expectWalkProgress(page, BASE.length, RUN_CARDS);
    // The run's Esc is the dialog's own key handler: it reaches the run only from focus inside it.
    await page.keyboard.press("Escape");
    await expect(walk).toHaveCount(0);
    await expect(dialogs).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&](tidyAll|tidy)=/);
    await expect(all).toBeFocused();

    // ══ THE WHOLE RUN: row 1 to its end, row 2 to its end, then the dialog closes ══
    // A new run offers the Base's two skipped cards again (a new sitting, as production opens one).
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    // A new run, a new bar: 0, 25, 50, 75 across both rows.
    await expectWalkProgress(page, 0, RUN_CARDS);
    await skipCard(page);
    await expectWalkProgress(page, 1, RUN_CARDS);
    await tidyFooterButton(page, "skip", { usable: true }).click();
    await expect(walk).toHaveAccessibleName(INSERT_TITLE);
    await expectWalkProgress(page, 2, RUN_CARDS);
    await skipCard(page);
    await expectWalkProgress(page, 3, RUN_CARDS);
    await expect(walk.getByRole("img", { name: /^Card #RS-/ })).toBeVisible();
    await tidyFooterButton(page, "skip", { usable: true }).click();
    await expect(walk).toHaveCount(0);
    await expect(dialogs).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&](tidyAll|tidy)=/);
    // Skip wrote nothing: both rows still wait on Tidy Up, so every button is still offered.
    await expect(tidyBase).toBeVisible();
    await expect(tidyInsert).toBeVisible();
    await expect(all).toBeVisible();
  },
);
