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
// up"), the card on screen and the address; the crossing by the second row's title in the SAME single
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
// THE BAR'S TOTAL IS FIXED FOR THE RUN (NEO-811, Jason 2026-12-13: "count the total possible cards
// up front and fix that and then just fill it ... as long as it is reasonably accurate and is
// every increasing"). Each row walks its pink cards AND its blue ones, so each row has a blue card
// (a career gap) besides its pink ones: 3 + 3 = 6 cards, counted from the run's first card. The
// bar reads done of 6 at every step: 0%, 17%, 33% on the Base's blue card, 50% on the second row's
// first card (the same total either side of the switch, and done only goes up), 50% after Back
// across the rows (Back moves no card back), and in the second run 0, 17, 33, 50, 67, 83% on the
// second row's blue card. The second row's blue card is what the run's up-front count must see
// before that row opens: were the later row counted pink-only, as the ledger counts it, the Base's
// bar would read of 5 (1 of 5 = 20%, not 17%) and its total would jump to 6 at the switch.
//
// Planted-break proof (NEO-681, BuildStep.tsx, in a HEAD snapshot): a throw in `openTidyAll` reds
// at the Base's title; TidyWalkHost's `onFinished` cut reds at the second row's title. NEO-811:
// useBuildTidyAll's `runCounts.get(...) ?? tidyCount` -> `tidyCount` (rows counted pink-only) reds
// at the Base's second card ("1 of 6 cards (17%)", received 20).
//
// NOT COVERED HERE (said in the report): the wizard's settle-on-read (a card whose waiting player
// name its linked team settles does not count on the row) needs two same-name players with stints
// staged after the build; it is not staged in this spec.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sut`): first, in Player Management (the product's admin
// screen), the player `Pat Sc<token>` is added by hand in `E2E Test Sport <worker>` and the
// team `Sutclub<token>` is made in his career editor with NO stint (`createTeamInCareerEditor`).
// Then ONE hand-made set per attempt, `sut<token>`, under `E2E Test Sport <worker>` › 2026 ›
// `Topps`, made and built by `buildTwoTidyRowsInSetUp`: an empty `Insert` type and a `Base` type,
// the checklist pasted in the wizard with `BASE CARDS` (#1, #2, #3) and `STARS` (#RS-1,
// #RS-2, #RS-3). #1, #2, #RS-1 and #RS-2 name a player nobody has (minted from the attempt token, in
// a sport with no lookup) and no team, so they are pink. #3 and #RS-3 name Pat and his club: the
// build links both (exact names), and his career has no stint covering the club in 2026, so each
// is blue (a career gap, read live) and nothing else. Reconcile inserts makes `Stars` from
// the second section; Build it COMMITS the six cards. Skip writes nothing, so Pat's career stays
// empty. Nothing is deleted: the set, its rows, its cards, its run, Pat and his club are this
// attempt's alone, read by no other spec. Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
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
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

// NeonButton "negative": the --neon-pink-text role, dark (#ff40a3) or light (#c40068).
const PINK_TEXT = /^rgb\((255, 64, 163|196, 0, 104)\)$/;

test(
  "Set Up wizard — Tidy Up All walks both tidy rows' cards in one dialog on one fixed bar, Back crosses rows, Esc ends the run (NEO-681, NEO-811)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = customSport(env);
    const SET = `sut${T}`;
    // NEO-811: the blue cards' player and team, both on file before the build, no stint between them.
    // NEO-831: short enough that the blue cards' sticker captions fit 20 ("3 Sc<token>",
    // "Star Sc<token>"), so a career gap stays their one item; `Sutcareer<token>` made both pink.
    const PAT = `Pat Sc${T}`;
    const CLUB = `Sutclub${T}`;
    const BLUE_BASE = { number: "3", player: PAT, team: CLUB };
    const BLUE_INSERT = { number: "RS-3", player: PAT, team: CLUB };
    const BASE = [
      { number: "1", player: `Ada Sutbase${T}` },
      { number: "2", player: `Bo Sutbase${T}` },
      BLUE_BASE,
    ];
    const INSERT = {
      // NEO-831: a short insert name, so #RS-3's caption ("Star Sc<token>") fits 20.
      section: "STARS",
      name: "Stars",
      cards: [
        { number: "RS-1", player: `Cy Sutrookie${T}` },
        { number: "RS-2", player: `Di Sutrookie${T}` },
        BLUE_INSERT,
      ],
    };
    /**
     * Every card the run walks, both rows, pink and blue: the bar's total, fixed from the run's
     * first card (NEO-811). 3 + 3 = 6.
     */
    const RUN_CARDS = BASE.length + INSERT.cards.length;
    const BASE_TITLE = tidyUpName({ year: "2026", set: SET });
    const INSERT_TITLE = tidyUpName({ year: "2026", set: SET, variant: INSERT.name });
    const rowParam = () => new URL(page.url()).searchParams.get("row");

    const walk = tidyWalk(page);
    /**
     * The blue card is on screen: its face names Pat and his club (both linked by the build), and
     * its one stop is the Career tile, blue ("To check"), with no pink tile on the card.
     */
    const expectBlueCard = async (card: { number: string; player: string; team: string }) => {
      const face = walk.getByRole("img", { name: `Card #${card.number}, ${card.player}, ${card.team}`, exact: true });
      await expect(face).toBeVisible();
      await expect(tidyTile(page, "Career")).toHaveAccessibleDescription("To check");
      await expect(walk.getByText("To fix", { exact: true }), "nothing on the blue card is pink").toHaveCount(0);
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ FIXTURE: Pat and his club, on file before the build (R9: the drill makes the worker's sport) ══
    await drillToCustom(page, { sport: SPORT });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, PAT, SPORT);
    // The club exists and Pat has no stint on it (the helper takes its chip off again), so his cards
    // on it carry a career gap (blue); `expectBlueCard` proves it on each.
    await createTeamInCareerEditor(page, { search: CLUB });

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

    const dialogs = page.getByRole("dialog");

    // ══ ROW 1: Tidy Up All opens ONE dialog on the Base, the run in the address ══
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=[^&]+/);
    const baseRow = rowParam();
    // The bar spans the run from its first card: both rows' cards are planned, pink and blue
    // (NEO-811: 1 of 6 = 17%; the second row counted pink-only would read 1 of 5 = 20%).
    await expectWalkProgress(page, 0, RUN_CARDS);
    await skipCard(page);
    await expectWalkProgress(page, 1, RUN_CARDS);
    await skipCard(page);
    // The Base's last card is its blue one: the walk opens it, and it is in the total.
    await expectBlueCard(BLUE_BASE);
    await expectWalkProgress(page, 2, RUN_CARDS);
    // The Base's last card: remember it, then Skip moves the SAME dialog on to the next tidy row.
    const lastBase = await tidyCardIdentity(page).allTextContents();
    expect(lastBase.length, "the Base's last card is on screen").toBeGreaterThan(0);
    await tidyFooterButton(page, "skip", { usable: true }).click();

    // ══ ROW 2: Stars' first card, in the same one dialog, still a run ══
    await expect(walk).toHaveAccessibleName(INSERT_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
    await expect(page).toHaveURL(/[?&]row=[^&]+/);
    const insertRow = rowParam();
    expect(insertRow, "the run moved to another row").not.toBe(baseRow);
    // The bar did not reset at the row switch, and its total held (NEO-811): the Base's three
    // cards are done, of the run's same six (2 of 6 before the switch, 3 of 6 after: forward only).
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
    // Back moves no card back (as within a row): still the Base's three of six, never counted twice.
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
    // A new run offers the Base's three skipped cards again (a new sitting, as production opens one).
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    // A new run, a new bar of six: 0, 17, 33, 50, 67, 83 across both rows.
    await expectWalkProgress(page, 0, RUN_CARDS);
    await skipCard(page);
    await expectWalkProgress(page, 1, RUN_CARDS);
    await skipCard(page);
    await expectBlueCard(BLUE_BASE);
    await expectWalkProgress(page, 2, RUN_CARDS);
    await tidyFooterButton(page, "skip", { usable: true }).click();
    await expect(walk).toHaveAccessibleName(INSERT_TITLE);
    await expectWalkProgress(page, 3, RUN_CARDS);
    await skipCard(page);
    await expectWalkProgress(page, 4, RUN_CARDS);
    await skipCard(page);
    // The second row's blue card: the one the run counted up front, before this row opened.
    await expectBlueCard(BLUE_INSERT);
    await expectAccessible(page, { within: walk, label: "Set Up wizard: Tidy Up All on a blue (career gap) card" });
    await expectWalkProgress(page, 5, RUN_CARDS);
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
