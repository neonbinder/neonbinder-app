// ONE FEATURE (R1, NEO-739): once every job of a set's Set Up run is built and a built row still has
// a pink card, the Set Builder's set row carries "Tidy Up All" in the tab where "Continue set up" was,
// and it opens the Build step's run over the Set Builder itself.
//
// Jason, 2026-12-06: "add the Tidy Up All button to the set screen if there is anything that needs to
// be tidy'd up ... it should open right there over the set screen as it is a dialog."
//
// R2: the button's place is proved by "Continue set up" gone and "Tidy Up All" shown on the set's own
// row (its Base listed, no drill). The dialog's place is the address: still `/admin/set-builder`
// (never the wizard's `/set-up`), the run's `tidyAll=1`, the row and the set in the drill's params.
// The run is proved by the dialog's own name (each row's title) and its crossing from the Base's last
// card to the insert's first, in the SAME single dialog. A reload is a cold launch: the run, the row
// and the very card come back from the address alone. Esc ends it: the dialog gone, no `tidy` in the
// address, focus on Tidy Up All (the run's Esc is the dialog's own key handler, so it reaches the run
// only from focus inside the dialog). Skip writes nothing, so the button is still offered after.
// THE CLEAR: a second Tidy Up All answers every pink card for real (each card's own new player,
// "No team on this card"; each tile saves when answered), then Save & next on each; after the
// run's last card the dialog closes by itself, the button is gone (count 0, beside the set row's
// Base still listed), the sr-only status reads "Everything's tidy." (it read nothing while the
// button showed: silent on first load), and focus parks on the "Set Selector columns" group.
// On a phone the walk's footer Skip is on screen.
// Back within the walk is the wizard spec's proof (the same `useBuildTidyAll` run); the Set Builder
// view is never left here, so no other view needs a Back.
//
// Planted-break proof (NEO-739): `SetTidyUpAll`'s `startTidyAll()` cut from the button's click reds
// at the Base's title.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sbt`): ONE hand-made set per attempt, `sbt<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps`, made and built by `buildTwoTidyRowsInSetUp`: an empty
// `Insert` type and a `Base` type, the checklist pasted in the wizard with `BASE CARDS` (#1, #2) and
// `ROOKIE STARS` (#RS-1, #RS-2), every card naming a player nobody has (minted from the attempt
// token, in a sport with no lookup) and no team, so all four cards are pink. Reconcile inserts makes
// `Rookie Stars`; Build it COMMITS the four cards. Tidy Up All only Skips (writes nothing). Nothing is
// deleted: the set, its rows, its cards and its run are this attempt's alone, read by no other spec.
// Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { columnOption, setBuilderReady } from "../../support/set-builder";
import { buildTwoTidyRowsInSetUp } from "../../support/set-up-wizard";
import {
  answerPinkCaptionTile,
  answerPinkPlayerTiles,
  answerPinkTeamTiles,
  expectCardSettled,
  pinkTile,
  saveAndNext,
  skipCard,
  tidyCardIdentity,
  tidyFooterButton,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

test(
  "Set Builder — Tidy Up All on a fully built set opens the run over the set, survives a reload, Esc hands focus back, and goes once everything is tidy (NEO-739)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `sbt${T}`;
    const BASE = [
      { number: "1", player: `Ada Sbtbase${T}` },
      { number: "2", player: `Bo Sbtbase${T}` },
    ];
    const INSERT = {
      section: "ROOKIE STARS",
      name: "Rookie Stars",
      cards: [
        { number: "RS-1", player: `Cy Sbtrookiestar${T}` },
        { number: "RS-2", player: `Di Sbtrookiestar${T}` },
      ],
    };
    const BASE_TITLE = tidyUpName({ year: "2026", set: SET });
    const INSERT_TITLE = tidyUpName({ year: "2026", set: SET, variant: INSERT.name });
    const rowParam = () => new URL(page.url()).searchParams.get("row");
    /** The run is over the Set Builder: its path, never the wizard's, with the run and the set. */
    const expectRunOverTheSetBuilder = async () => {
      await expect(page).toHaveURL(/\/admin\/set-builder\?/);
      await expect(page).not.toHaveURL(/\/set-up(\?|\/|$)/);
      await expect(page).toHaveURL(/[?&]tidyAll=1(&|$)/);
      await expect(page).toHaveURL(/[?&]row=[^&]+/);
      await expect(page).toHaveURL(/[?&]set=[^&]+/);
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ A FINISHED RUN: both rows built, both waiting on Tidy Up ══
    await buildTwoTidyRowsInSetUp(page, env, { set: SET, base: BASE, insert: INSERT });
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();

    // ══ THE SET'S OWN ROW: nothing to continue, Tidy Up All in its place ══
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/set-builder\?.*set=/);
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    const all = page.getByRole("button", { name: "Tidy Up All", exact: true });
    await expect(all).toBeVisible();
    await expect(all).toHaveText("Tidy Up All");
    await expect(page.getByRole("link", { name: "Continue set up", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toHaveCount(0);
    // The status is silent while the button shows (first load is never announced), paired with the
    // button visible above.
    const tidyStatus = page.getByRole("status").filter({ hasText: /^Everything's tidy\.$/ });
    await expect(tidyStatus).toHaveCount(0);
    await expectAccessible(page, { label: "Set Builder: set row with the Tidy Up All tab" });

    const walk = tidyWalk(page);
    const dialogs = page.getByRole("dialog");

    // ══ ROW 1: ONE dialog on the Base, over the Set Builder ══
    await all.click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expectRunOverTheSetBuilder();
    const baseRow = rowParam();
    await expectAccessible(page, { within: walk, label: "Set Builder: Tidy Up All on the Base's first card" });
    if (isMobile) {
      // Mobile: the walk's footer move is reachable without scrolling the page.
      await expect(tidyFooterButton(page, "skip")).toBeInViewport({ ratio: 1 });
    }
    await skipCard(page);
    // The Base's last card: Skip moves the SAME dialog on to the next tidy row.
    await tidyFooterButton(page, "skip", { usable: true }).click();

    // ══ ROW 2: Rookie Stars' first card, in the same one dialog, still over the Set Builder ══
    await expect(walk).toHaveAccessibleName(INSERT_TITLE);
    await expect(dialogs).toHaveCount(1);
    await expectRunOverTheSetBuilder();
    const insertRow = rowParam();
    expect(insertRow, "the run moved to another row").not.toBe(baseRow);
    await expect(walk.getByRole("img", { name: /^Card #RS-/ })).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Set Builder: Tidy Up All on the insert's first card" });
    const insertCard = await tidyCardIdentity(page).allTextContents();
    expect(insertCard.length, "the insert's first card is on screen").toBeGreaterThan(0);

    // ══ RELOAD: the run, the row and the same card come back from the address ══
    const before = page.url();
    await page.reload();
    // A reload is a cold launch, like the sign-in's first page (LAUNCH_GATE, R4).
    await expect(walk).toHaveAccessibleName(INSERT_TITLE, { timeout: LAUNCH_GATE });
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(before);
    expect(rowParam(), "the reload kept the insert's row").toBe(insertRow);
    await expect(tidyCardIdentity(page)).toHaveText(insertCard);

    // ══ ESC ends the run: the dialog gone, the address clean, focus back on Tidy Up All ══
    await page.keyboard.press("Escape");
    await expect(walk).toHaveCount(0);
    await expect(dialogs).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&](tidyAll|tidy)=/);
    await expect(page).toHaveURL(/\/admin\/set-builder\?.*set=/);
    // Skip wrote nothing: both rows still hold pink cards, so the button is still offered.
    await expect(all).toBeFocused();
    await expect(page.getByRole("link", { name: "Continue set up", exact: true })).toHaveCount(0);
    await expect(tidyStatus).toHaveCount(0);

    // ══ THE CLEAR: a new run answers every pink card for real, row after row ══
    // Each card names its own minted player (no lookup in this sport) and no team: its own new
    // player and "No team on this card" (and, on the insert, a shorter caption) leave nothing pink,
    // and Save & next is then usable.
    // Save & next over a Career gap adds a stint to that card's player, which is this attempt's own.
    await all.click();
    const rows = [
      { title: BASE_TITLE, cards: BASE.length },
      { title: INSERT_TITLE, cards: INSERT.cards.length },
    ];
    for (const [r, row] of rows.entries()) {
      for (let c = 0; c < row.cards; c++) {
        await expect(walk).toHaveAccessibleName(row.title);
        await expect(dialogs).toHaveCount(1);
        await expectCardSettled(page);
        expect(await answerPinkPlayerTiles(page), "the card's player was answered here").toBeGreaterThan(0);
        expect(
          await answerPinkTeamTiles(page, { noTeam: "noTeamOnCard" }),
          "the card's team was answered here",
        ).toBeGreaterThan(0);
        // NEO-831: an insert card's minted name is so long that even the number and name
        // ("RS-1 Sbtrookiestar<token>") is over 20: pink, fixed by hand (Jason: "Stay pink, fix
        // by hand"), so it is answered here too. A Base card's fits ("<number> Sbtbase<token>").
        const shortened = await answerPinkCaptionTile(page);
        if (row.title === INSERT_TITLE) expect(shortened, "the insert card's over-20 caption was shortened").toBeDefined();
        await expect(pinkTile(page, "Player")).toHaveCount(0);
        await expect(pinkTile(page, "Team")).toHaveCount(0);
        await expect(pinkTile(page, "Caption")).toHaveCount(0);
        if (c < row.cards - 1) {
          await saveAndNext(page);
        } else {
          // A row's last card: Save & next ends the row, so the SAME dialog moves on to the next
          // tidy row (the next pass's title proves it) or, after the last row, closes by itself.
          // Clicked directly, as on the Base's last card above: the row's end passes through the
          // walk's `tidy=done` on its way to the next row, which `saveAndNext` reads as an end screen.
          await tidyFooterButton(page, "saveAndNext", { usable: true }).click();
        }
      }
      if (r < rows.length - 1) await expect(walk).toHaveAccessibleName(rows[r + 1].title);
    }

    // ══ EVERYTHING'S TIDY: no button, the status says so, focus on the columns ══
    await expect(walk).toHaveCount(0);
    await expect(dialogs).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&](tidyAll|tidy)=/);
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(all).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Continue set up", exact: true })).toHaveCount(0);
    await expect(tidyStatus).toHaveCount(1);
    await expect(page.getByRole("group", { name: "Set Selector columns", exact: true })).toBeFocused();
    await expectAccessible(page, { label: "Set Builder: set row once everything is tidy" });
  },
);
