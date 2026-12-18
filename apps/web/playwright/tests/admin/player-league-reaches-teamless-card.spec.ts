// R1 (NEO-792): a player in a sport with no teams carries his own Country, League and Career
// years on his admin panel, and a card with no team takes its league from him.
//   1. Country is on every player's panel; League and Career years only where the player's
//      home sport is flagged "No teams in this sport" (or the row already holds a value). The
//      worker's custom sport, flag OFF, is a team sport: Country shows, the other two do not.
//   2. Negative control, the same card before the flag goes on: a team-sport card with no team
//      and no league still says "It can't list until it has one." in its drawer.
//   3. Flag ON: the same player's panel now offers League ("— none —" and the sport's leagues,
//      "<name> (<abbreviation>)") and the "Career years" group. A career that ends before it
//      starts, or a year out of range, shows its message and holds Save; fixed, Save saves
//      ("Saved <name>.") and a reload reads all three back.
//   4. The teamless card whose only player now has that league reads it in "Card league"
//      (`cardLeague.recomputePlayerCards`).
//   5. Clearing every value on the player saves, survives a reload, and the card follows: no
//      league, and (the sport is teamless) no "can't list" line under the field.
// Desktop and mobile: the same controls on both; the one branch is the layout check (Country
// beside Short caption name on desktop, stacked in a single column on the phone). axe (light, then dark) on
// the panel with the fields open, with the invalid message showing, and on the drawer's league.
//
// FIXTURE (SET-REGISTRY.md, the `plt` custom-set prefix): a per-attempt hand-made set `plt<token>`
// under the worker's own `E2E Test Sport <w>` › 2026 › Topps, `Insert` › `Base` (R7a, R9
// `drillToCustom`), one quick-added card linked to the minted player. The custom sport has no
// Wikidata mapping, so the minted player and league make no lookup (GUIDE "Enrichment fixtures").
// The league `Plg<token>` and the player `Plp<token>` are this attempt's own (no delete
// affordance for a league; both stand, like `team-management-add-team-from-an-empty-league`).
// SOLE WRITER of the worker's custom sport's teamless flag for its length, as the `tls` specs
// are; self-cleaning (R7): the body turns the flag off and deletes the card, and the afterEach,
// on a second page, does both if the body did not.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton, escapeRe } from "../../support/cards";
import { addPlayerByHand, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, setBuilderReady, type CustomTarget } from "../../support/set-builder";
import { ensureSportHasTeams, openSportAttributes, pressTeamlessToggle } from "../../support/teamless-sport";

const CANT_LIST = /It can't list until it has one\./;

/** What the afterEach must undo, recorded the line after each write lands (before, for the flag). */
const written: { sport?: string; sportFlagged: boolean; build?: CustomTarget; cards: string[] } = {
  sportFlagged: false,
  cards: [],
};

async function deleteCard(p: Page, number: string): Promise<void> {
  await deleteCardButton(p, number).click();
  await confirmDeleteCardButton(p, number).click();
  await expect(editCardButton(p, number)).toBeHidden();
}

test.afterEach(async ({ page }) => {
  const leftovers: string[] = [];
  const tidyStep = async (what: string, step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      leftovers.push(`${what}: ${String(error)}`);
    }
  };
  if (!written.sportFlagged && written.cards.length === 0) return;
  // A page of its own, so a red body's screenshot and ARIA snapshot stay whole.
  const tidy = await page.context().newPage();
  try {
    if (written.sportFlagged && written.sport) {
      const sport = written.sport;
      await tidyStep("turn No teams in this sport off", async () => {
        await ensureSportHasTeams(tidy, sport);
        written.sportFlagged = false;
      });
    }
    if (written.build && written.cards.length > 0) {
      const build = written.build;
      await tidyStep("delete the card", async () => {
        await drillToCustom(tidy, build);
        for (const card of [...written.cards]) {
          const edit = editCardButton(tidy, card);
          const empty = tidy.getByText("No cards in this checklist yet.");
          await expect(edit.or(empty)).toBeVisible();
          if (await edit.isVisible()) await deleteCard(tidy, card);
          written.cards = written.cards.filter((c) => c !== card);
        }
      });
    }
  } finally {
    await tidy.close();
  }
  if (leftovers.length > 0) throw new Error(`afterEach left writes behind:\n${leftovers.join("\n")}`);
});

test(
  "A teamless sport's player carries Country, League and Career years, and a card with no team takes his league and follows it when it is cleared (NEO-792)",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const SET = `plt${T}`;
    const PLAYER = `Plp${T}`;
    const LEAGUE = `Plg${T}`;
    const ABBR = `P${T}`.slice(0, 16);
    const LEAGUE_LABEL = `${LEAGUE} (${ABBR})`;
    const CARD = `792-${env.ATTEMPT_ID}`;
    const build: CustomTarget = { sport, year: "2026", manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" };
    const nextYear = new Date().getFullYear() + 1;

    // The player panel's own controls (the list beside it has no Country, League or Career).
    const heading = page.getByRole("heading", { name: PLAYER, exact: true });
    const country = page.getByRole("textbox", { name: "Country", exact: true });
    const league = page.getByRole("combobox", { name: "League", exact: true });
    const career = page.getByRole("group", { name: "Career years" });
    const from = career.getByRole("spinbutton", { name: "Career from year" });
    const to = career.getByRole("spinbutton", { name: "Career to year" });
    const save = page.getByRole("button", { name: "Save", exact: true });
    const saved = page.getByText(`Saved ${PLAYER}.`, { exact: true });
    const selectedLeague = league.getByRole("option", { selected: true });

    // The card drawer and its league row.
    const drawer = page.getByRole("dialog", { name: `Card #${CARD}`, exact: true });
    const cardLeague = drawer.getByRole("combobox", { name: "Card league" });
    const done = (d: Locator) => d.getByRole("button", { name: "Done editing card" });
    async function openDrawer(): Promise<void> {
      await editCardButton(page, CARD).click();
      await expect(drawer).toBeVisible();
      await expect(cardLeague).toBeVisible();
    }
    async function closeDrawer(): Promise<void> {
      await done(drawer).click();
      await expect(drawer).toBeHidden();
    }

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The custom sport exists once something is made under it, so League and Player Management offer it.
    await drillToCustom(page, build);
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
    const leafUrl = page.url();

    // ── A league of this attempt's own, in the custom sport ──
    await page.goto("/admin/leagues");
    await expect(page.getByRole("status").filter({ hasText: / of .* leagues/ })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel("Sport", { exact: true }).selectOption({ label: sport });
    await page.getByRole("button", { name: "Add league" }).click();
    await expect(page.getByRole("heading", { name: "Add a league" })).toBeVisible();
    await page.getByLabel("New league name").fill(LEAGUE);
    await page.getByLabel("Abbreviation").fill(ABBR);
    await page.getByRole("radiogroup", { name: "Level" }).getByRole("radio", { name: "Minor", exact: true }).click();
    await page.getByRole("button", { name: `Create league ${LEAGUE}` }).click();
    await expect(page.getByText(new RegExp(`Added ${LEAGUE}`))).toBeVisible();

    // ── 1. A team-sport player: Country, and no League or Career years ──
    await page.goto("/admin/players");
    await expectPlayersLoaded(page, LAUNCH_GATE);
    await addPlayerByHand(page, PLAYER, sport);
    const playerUrl = page.url();
    await expect(country).toBeVisible();
    await expect(country).toHaveValue("");
    await expect(league).toHaveCount(0);
    await expect(career).toHaveCount(0);

    // ── 2. Negative control: the card, still in a team sport, says it can't list ──
    await page.goto(leafUrl);
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
    // Navigation lives in the URL: Back is the player's panel again, Forward the checklist.
    await page.goBack();
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await page.goForward();
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible({ timeout: LAUNCH_GATE });
    await addCardViaForm(page, {
      cardNumber: CARD,
      playerName: PLAYER,
      beforeSubmit: async () => {
        // The results popover opens below the field and is fixed to the viewport, so lift the form
        // (as `sport-no-teams-stamps-no-team-so-the-card-makes-no-walk-stop` does).
        await page.getByRole("heading", { name: "Add Card" }).hover();
        await page.mouse.wheel(0, 250);
        await page.getByRole("button", { name: "Add a player to the new card" }).click();
        const find = page.getByRole("textbox", { name: "Find a player for the new card" });
        await find.fill(PLAYER);
        await page.getByRole("option", { name: new RegExp(`^Add ${escapeRe(PLAYER)}\\b`) }).click();
        await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
        await page.getByRole("textbox", { name: "Card name", exact: true }).click();
        await expect(find).toBeHidden();
      },
    });
    written.build = build;
    written.cards.push(CARD);
    await openDrawer();
    await expect(cardLeague).toHaveValue("");
    await expect(drawer.getByText("No team, so no league. Pick one. It can't list until it has one.")).toBeVisible();
    await closeDrawer();

    // ── 3. Flag ON: the same player now offers League and Career years ──
    await openSportAttributes(page, sport);
    written.sport = sport;
    written.sportFlagged = true; // recorded BEFORE the press: from here on it may be on
    await pressTeamlessToggle(page, false);

    await page.goto(playerUrl);
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(country).toBeVisible();
    await expect(league).toBeVisible();
    await expect(career).toBeVisible();
    await expect(selectedLeague).toHaveText("— none —");
    await expect(league.getByRole("option", { name: LEAGUE_LABEL, exact: true })).toBeAttached();
    await expect(career.getByPlaceholder("present")).toBeVisible();

    // The layout: one column on the phone; from the small breakpoint up Country sits beside Short
    // caption name (NEO-856), with League on the row below.
    const shortCaption = page.getByRole("textbox", { name: "Short caption name", exact: true });
    const [countryBox, shortBox, leagueBox, fromBox, toBox] = await Promise.all(
      [country, shortCaption, league, from, to].map((l) => l.boundingBox()),
    );
    expect(countryBox && shortBox && leagueBox && fromBox && toBox, "the five fields have boxes").toBeTruthy();
    expect(leagueBox!.y, "League sits below Country").toBeGreaterThanOrEqual(countryBox!.y + countryBox!.height);
    if (isMobile) {
      expect(shortBox!.y, "Short caption name sits below Country on the phone").toBeGreaterThanOrEqual(countryBox!.y + countryBox!.height);
      expect(leagueBox!.y, "League sits below Short caption name on the phone").toBeGreaterThanOrEqual(shortBox!.y + shortBox!.height);
      expect(toBox!.y, "Career to sits below Career from on the phone").toBeGreaterThanOrEqual(fromBox!.y + fromBox!.height);
    } else {
      expect(shortBox!.x, "Short caption name sits beside Country on desktop").toBeGreaterThanOrEqual(countryBox!.x + countryBox!.width);
      expect(toBox!.x, "Career to sits beside Career from on desktop").toBeGreaterThanOrEqual(fromBox!.x + fromBox!.width);
    }

    await country.fill("Spain");
    await league.selectOption({ label: LEAGUE_LABEL });
    await expect(selectedLeague).toHaveText(LEAGUE_LABEL);
    await from.fill("2001");
    // The group's one alert is always there and says nothing while every year is valid.
    const needsFix = career.getByRole("alert");
    await expect(needsFix).toHaveText("");
    await expectAccessible(page, { label: "Player panel, teamless sport, Country League and Career years open" });

    // A career that ends before it starts holds Save and says why.
    await to.fill("1999");
    const before = page.getByText("The to year can't be before the from year.", { exact: true });
    await expect(before).toBeVisible();
    await expect(needsFix).toHaveText("Career years need a fix.");
    await expect(save).toBeDisabled();
    await expectAccessible(page, { label: "Player panel, career to year before the from year" });
    // A year out of range does too.
    await to.fill("2015");
    await expect(before).toHaveCount(0);
    await expect(save).toBeEnabled();
    await from.fill("1800");
    const range = page.getByText(`Use a whole year between 1869 and ${nextYear}.`, { exact: true });
    await expect(range).toBeVisible();
    await expect(needsFix).toHaveText("Career years need a fix.");
    await expect(save).toBeDisabled();
    await from.fill("2001");
    await expect(range).toHaveCount(0);
    await expect(needsFix).toHaveText("");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(saved).toBeVisible();

    await page.reload();
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(country).toHaveValue("Spain");
    await expect(selectedLeague).toHaveText(LEAGUE_LABEL);
    await expect(from).toHaveValue("2001");
    await expect(to).toHaveValue("2015");

    // ── 4. The teamless card takes its only player's league ──
    await page.goto(leafUrl);
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await openDrawer();
    await expect(cardLeague).toHaveValue(LEAGUE);
    await expect(drawer.getByText(CANT_LIST)).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a teamless card's league from its player" });
    await closeDrawer();

    // ── 5. Clear every value: it saves, survives a reload, and the card follows ──
    await page.goto(playerUrl);
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(selectedLeague).toHaveText(LEAGUE_LABEL);
    await country.fill("");
    await league.selectOption({ label: "— none —" });
    await from.fill("");
    await to.fill("");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(saved).toBeVisible();
    await page.reload();
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    // The sport is still teamless, so the cleared fields stay on screen, empty.
    await expect(country).toHaveValue("");
    await expect(selectedLeague).toHaveText("— none —");
    await expect(from).toHaveValue("");
    await expect(to).toHaveValue("");

    await page.goto(leafUrl);
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await openDrawer();
    await expect(cardLeague).toHaveValue("");
    // A teamless sport's card lists without a league, so nothing says it can't.
    await expect(drawer.getByText(CANT_LIST)).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a teamless card with no league" });
    await closeDrawer();

    // ── Cleanup: the card goes, the sport asks for teams again ──
    await deleteCard(page, CARD);
    written.cards = [];
    await ensureSportHasTeams(page, sport);
    written.sportFlagged = false;
  },
);
