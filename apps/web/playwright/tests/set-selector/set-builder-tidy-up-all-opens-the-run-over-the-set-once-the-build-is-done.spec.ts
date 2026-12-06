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
import { skipCard, tidyCardIdentity, tidyFooterButton, tidyUpName, tidyWalk } from "../../support/tidy-walk";

test(
  "Set Builder — Tidy Up All on a fully built set opens the run over the set, survives a reload, Esc hands focus back (NEO-739)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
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
        { number: "RS-1", player: `Cy Sbtrookie${T}` },
        { number: "RS-2", player: `Di Sbtrookie${T}` },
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
  },
);
