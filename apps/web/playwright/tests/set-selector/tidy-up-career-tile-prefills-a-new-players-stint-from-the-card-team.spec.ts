// ONE FEATURE (NEO-657, the Tidy Up walk's Career tile): after "Add as new player" on a card that
// names exactly one team NeonBinder holds, in a set with a year, the Career tile opens its career
// form already filled with that team and the set's year as From and To (Jason, 2026-11-23: "When adding
// a new player IF we know the team on the card we should automatically create a new stint for the
// player for the year of the card. It should be open and editable so that if that is not the right
// years the admin can fix it."). "+ Add", or Enter on a year, adds it at once; Save & next with the
// form still open adds what it shows (years the operator edited included); Esc closes it and adds
// nothing, and "Add to career" (NEO-842: it replaces "+ Add stint" on a gap row, and opens the same
// form prefilled; Clear empties it) brings it back. A card with no team opens no form. The stint form's team suggestions name each saved
// team's era ("Use <full name> <from>–<to|present>"). Players admin reads every career back.
// NEO-656: the Career tile is the live career gap, so it is up only while the new player's career
// lacks the card's team, and it is gone the moment "+ Add" (or Enter, or Save & next) writes the
// stint. A card with no team has no gap, so no Career tile. The prefill is only for a player made
// on the open card ("Add as new player" in this sitting).
// NEO-738 (Jason, 2026-12-05: manager stints "should be treated the same as player"): a MANAGER
// stint counts like a playing one (#4, after its Esc checks). A career holding only a manager stint
// that misses the card's team reads "No <team> in the career by <year>." beside its
// "<team> · <years> · Manager" chip ("No playing career on file yet." is gone), and a manager stint
// on the card's team for the set's year closes the gap: the Career tile goes, and Save & next then
// writes no default stint (read back in Players admin).
// NEO-842 (Jason, 2026-12-15: "a clear button that would clear out the form, because I've found a few
// cases (non-players/admins/celebrities) that are pictured in the team's uniform but are not actually
// part of the team so just the team on the card without a stint is appropriate in those cases"): on the
// form that opened by itself, Clear empties it, the Career tile says "Save & next leaves the career as it
// is.", Save & next writes no stint, the walk moves on and the card keeps its team (#6, read back in
// Players admin: no stint); Back to the card in the same sitting shows the clear held and the form shut.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `tcs`): ONE hand-made set per attempt, `tcs<token>`, under
// the REAL Baseball › 2024 › Topps (the cards' teams resolve against Baseball's catalogue teams),
// `Insert` › `Base`, no marketplace id anywhere: a pasted six-row checklist is the one source (no
// Match Cards, no BSC). Each card is a different NEW player, because the prefill is the card the
// player is made on. The first five are real people from the retired 1996 Line Up Venezuelan Winter
// League fixture, whose Baseball lookup answers no match (four recorded `result: null`), in no
// pool of support/recorded-names.ts, on no committed checklist, and not in the catalogue (probed
// 2026-11-24 by a run: each stayed a pending name; Alex Speas, also recorded, is a catalogue player
// and was dropped). #5 drops the "CO" (coach) the Venezuelan set printed after his name: NEO-743
// reads a trailing chip token out of a checklist name cell, so "Jesus Tiamo" is not in the
// recording and his lookup is refused as a no-match (`enrichment_fixture_live_refused`), the same
// empty answer. Each Add as new player sends nothing to Wikidata and leaves
// the career empty ("No career from Wikidata."), so the only stint is the one this spec adds.
//   #1 Jose G. Urdaneta · Seattle Mariners   prefilled, "+ Add" as shown       -> Mariners 2024
//   #2 Carlos Alvarez · Colorado Rockies     From edited to 2022, Enter        -> Rockies 2022–2024
//   #3 Cristobal Colon · Chicago Cubs        years edited, Save & next         -> Cubs 2021–2023
//   #4 Antonio Armas Jr. · San Diego Padres  Esc, the era suggestion, a Manager
//                                            stint on the Mariners 2020-2021
//                                            (gap stays), a Manager stint on
//                                            the Padres 2024 (gap closes),
//                                            Save & next                       -> the two manager stints only
//   #5 Jesus Tiamo · No Team                 no form opens                     -> no stint
//   #6 Ruben Amaro Sr · Houston Astros       prefilled, Clear, a part-way refill,
//                                            Save & next, Back to the card     -> no stint, the card keeps its team
// #6's name is the one remaining recorded Baseball no-match (`result: null`, a Wikidata miss) that no
// pool of support/recorded-names.ts and no other spec or checklist uses; every other recorded one is in
// a per-worker pool. Like the first five it is a fixed name, not a pool's (this spec's names are not
// per worker), so it is FRESH-ONLY with them. It is not probed against the catalogue: a first run that
// finds him already linked (no pending Player tile) means the catalogue holds him, and #6 needs another
// recorded no-match.
// The walk's card order follows each card's lookups, so the spec answers whichever card is up.
// FRESH-ONLY: the six players are global rows with real names, so a second run on the same seed
// links to them. CI reseeds each pass. Nothing is deleted (R7): the set, its cards and the players
// stand; no team is created and no catalogue row is written (catalogue teams are only linked to).
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { usePastedChecklist } from "../../support/published-checklist";
import { expectPlayersLoaded, PLAYERS_MATCHES, playersCounter } from "../../support/players";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  createPlayerOnOpenRow,
  expectCardSettled,
  expectWalkProgress,
  finishTidyWalk,
  pinkTile,
  saveAndNext,
  settleWalkAfterCommit,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";
import { LOOKUPS } from "../../support/recorded-names";

/** The gap row's line for a player whose career is empty (CareerGapRow). */
const NO_CAREER = "No career on file yet.";
/** NEO-678's line for a managing-only career, retired by NEO-738: asserted absent. */
const NO_PLAYING_CAREER = "No playing career on file yet.";
/** What Save & next does with the gap (CareerGapRow's live hint), before and after Clear. */
const WILL_ADD = "Save & next adds it to the career.";
const WILL_LEAVE = "Save & next leaves the career as it is.";
/** The gap row's line for a player with a career that misses the card's team (copy.ts noStintText). */
const noTeamLine = (team: string) => `No ${team} in the career by ${YEAR}.`;

const YEAR = "2024";
/** The cards, by number: each a new player (see the header) and the team the checklist prints. */
const CARDS = {
  added: { n: "1", player: "Jose G. Urdaneta", team: "Seattle Mariners" },
  entered: { n: "2", player: "Carlos Alvarez", team: "Colorado Rockies" },
  saved: { n: "3", player: "Cristobal Colon", team: "Chicago Cubs" },
  escaped: { n: "4", player: "Antonio Armas Jr.", team: "San Diego Padres" },
  teamless: { n: "5", player: "Jesus Tiamo", team: "No Team" },
  cleared: { n: "6", player: "Ruben Amaro Sr", team: "Houston Astros" },
} as const;
type CardKey = keyof typeof CARDS;
/** The catalogue's Baseball Seattle Mariners era (read only), as a team suggestion names it. */
const MARINERS_ERA = "1977–present";

/** Players admin, one Baseball player's detail open; returns his career lines. */
async function openPlayer(page: Page, name: string): Promise<Locator> {
  await page.goto("/admin/players");
  // A mid-flow reload, the flow's 30 s.
  await expectPlayersLoaded(page, 30_000);
  await page.getByRole("textbox", { name: "Filter players" }).fill(name);
  await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^${escapeRe(name)} Baseball\\b`) }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return page.getByRole("list", { name: "Career history" }).getByRole("listitem");
}

test(
  "Tidy Up — a new player's Career tile opens its stint form prefilled with the card's one team and the set's year: + Add or Enter adds it, Save & next adds it as edited, Esc adds nothing, a manager stint on the card's team closes the gap, no team opens nothing, Clear empties it so Save & next leaves the career as it is",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `tcs${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf and its six-row checklist; the commit opens the walk ──
    await drillToCustom(page, { sport: "Baseball", year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    // R2 precondition: a fresh per-attempt checklist with no card.
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const rows = Object.values(CARDS).map(({ n, player, team }) => `${n},${player},${team}`);
    await usePastedChecklist(page, `number,player,team\n${rows.join("\n")}\n`, rows.length);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 6 cards\./).first());
    expect(opened, "six new names to answer, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    await expectWalkProgress(page, 0, rows.length);

    const header = (k: CardKey) => walk.getByText(`#${CARDS[k].n} · ${CARDS[k].player}`, { exact: true });
    const career = tidyTile(page, "Career");
    /** The new player's row on the Career tile, and its stint form's controls (CareerTeamEntry, `label` = the player). */
    const stint = (k: CardKey) => {
      const who = CARDS[k].player;
      const row = career.getByRole("group", { name: `Career ${who}`, exact: true });
      return {
        row,
        teamName: row.getByRole("combobox", { name: `Career team name for ${who}`, exact: true }),
        from: row.getByRole("spinbutton", { name: `From year for ${who}`, exact: true }),
        to: row.getByRole("spinbutton", { name: `To year (optional) for ${who}`, exact: true }),
        add: row.getByRole("button", { name: `Add career team for ${who}`, exact: true }),
        addStint: row.getByRole("button", { name: `+ Add stint for ${who}`, exact: true }),
        /** NEO-842: the closed form's one button on a gap row: it opens the form prefilled. */
        addToCareer: row.getByRole("button", { name: "Add to career", exact: true }),
        clear: row.getByRole("button", { name: `Clear career team for ${who}`, exact: true }),
        /** NEO-842: what Save & next does with the gap, read on the row (a live region). */
        hint: (text: string) => row.getByText(text, { exact: true }),
        /** The auto-opened form, named for where its values came from (the plain form is unnamed). */
        prefilled: row.getByRole("group", { name: `New stint for ${who}, prefilled from the card`, exact: true }),
      };
    };

    /** Make the card's player new, then the Career tile is up with his empty Wikidata career. */
    async function makeNewPlayer(k: CardKey) {
      const who = CARDS[k].player;
      await expect(pinkTile(page, "Player")).toHaveCount(1);
      const row = tidyTile(page, "Player").getByRole("group", { name: `Player ${who}`, exact: true });
      // His lookup has answered (a recorded no-match, but it waits in the deployment-wide
      // enrichment pool behind every other run's lookups: the batch-lookup ceiling, LOOKUPS). Its
      // answer offers him as new, or first offers a same-name player of another sport on file
      // (NEO-424; a Soccer Carlos Alvarez is), which the spec declines with "... anyway". Usable
      // only: the aria-disabled "Add as new player" shown while the near-matches load is no answer.
      const create = row.getByRole("button", { name: "Add as new player", exact: true, disabled: false });
      const anyway = row.getByRole("button", { name: "Add as new player anyway", exact: true, disabled: false });
      await expect(create.or(anyway).first()).toBeVisible({ timeout: LOOKUPS });
      if (await anyway.isVisible()) {
        await anyway.click();
        await expect(anyway).toHaveCount(0);
      }
      expect(await createPlayerOnOpenRow(page)).toBe(`Player ${who}`);
      await expect(pinkTile(page, "Player")).toHaveCount(0);
      // A card with no team has no career gap, so no Career tile (#5).
      if (CARDS[k].team === "No Team") return;
      await expect(career).toHaveAccessibleDescription("To check");
      await expect(stint(k).row.getByText(NO_CAREER, { exact: true })).toBeVisible();
    }

    /** The prefilled form is open: the card's team, the set's year as From and To, no "Add to career". */
    async function expectPrefilled(k: CardKey) {
      const f = stint(k);
      await expect(f.prefilled).toBeVisible();
      await expect(f.teamName).toHaveValue(CARDS[k].team);
      await expect(f.from).toHaveValue(YEAR);
      await expect(f.to).toHaveValue(YEAR);
      await expect(f.add).toBeEnabled();
      await expect(f.addToCareer, "the form stands in for Add to career while it is open").toHaveCount(0);
      await expect(f.addStint).toHaveCount(0);
      await expect(f.clear).toBeEnabled();
      // Blue never holds the card.
      await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    }

    /** The form wrote the stint, so the career covers the card's team: the gap, and its tile, are gone. */
    async function expectStintAdded() {
      await expect(career, "the stint covers the card's team, so the card has no career question left").toHaveCount(0);
    }

    /** The form closed without writing; the gap stays, and "Add to career" is back, empty-handed. */
    async function expectFormClosed(k: CardKey) {
      const f = stint(k);
      await expect(f.addToCareer).toBeVisible();
      await expect(f.prefilled).toHaveCount(0);
      await expect(f.teamName).toHaveCount(0);
      await expect(f.from).toHaveCount(0);
    }

    // ── #1: "+ Add" adds the stint as shown ──
    async function addedCard() {
      await makeNewPlayer("added");
      await expectPrefilled("added");
      await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career tile with a prefilled stint from the card's team" });
      await stint("added").add.click();
      await expectStintAdded();
      await expect(header("added"), "a tile answer never moves the walk").toBeVisible();
      await expectAccessible(page, { within: walk, label: "Tidy Up walk, card after the prefilled stint was added" });
    }

    // ── #2: an edited From year, then Enter on it, adds the edited range ──
    async function enteredCard() {
      await makeNewPlayer("entered");
      await expectPrefilled("entered");
      const f = stint("entered");
      // The form opens with focus on From year, so the keyboard edits it and Enter adds.
      await expect(f.from).toBeFocused();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("2022");
      await expect(f.from).toHaveValue("2022");
      await page.keyboard.press("Enter");
      await expectStintAdded();
    }

    // ── #3: years edited, the form left open, Save & next adds what it shows ──
    async function savedCard() {
      await makeNewPlayer("saved");
      await expectPrefilled("saved");
      const f = stint("saved");
      await f.from.fill("2021");
      await f.to.fill("2023");
      await expect(f.from).toHaveValue("2021");
      await expect(f.to).toHaveValue("2023");
      await expect(f.add).toBeEnabled();
      // The card moves on in the caller's saveAndNext; Players admin reads the stint back.
    }

    // ── #4: Esc closes the prefilled form and adds nothing; a team suggestion names its era ──
    async function escapedCard() {
      await makeNewPlayer("escaped");
      await expectPrefilled("escaped");
      const f = stint("escaped");
      // Esc from inside the form (a year field), as the operator would.
      await f.from.click();
      await page.keyboard.press("Escape");
      await expectFormClosed("escaped");
      await expect(header("escaped"), "Esc closed the form, never the card").toBeVisible();

      // "Add to career" brings the prefilled form back (NEO-842); Clear empties it, and the form stays
      // open with focus on the team box. A saved team's suggestion carries its era in its name and on screen.
      await f.addToCareer.click();
      await expect(f.prefilled).toBeVisible();
      await expect(f.teamName).toHaveValue(CARDS.escaped.team);
      await expect(f.from).toHaveValue(YEAR);
      await f.clear.click();
      await expect(f.prefilled, "Clear leaves the form open").toBeVisible();
      await expect(f.teamName).toHaveValue("");
      await expect(f.teamName, "focus is on the team box").toBeFocused();
      await expect(f.from).toHaveValue("");
      // Part of the name: a box that already holds a team's whole name offers no list.
      await f.teamName.fill("Seattle Mar");
      const suggestion = f.row
        .getByRole("listbox", { name: "Existing team suggestions" })
        // The era is part of the option's name: two rows can share one full name.
        .getByRole("option", { name: `Use ${CARDS.added.team} ${MARINERS_ERA}`, exact: true });
      await expect(suggestion).toBeVisible();
      const era = suggestion.getByText(MARINERS_ERA, { exact: true });
      await expect(era).toBeVisible();
      // Wrapped, never clipped off the side of the list (a phone's width included): once scrolled
      // to, all of it is on screen (the intersection is cut by any clipping ancestor).
      await era.scrollIntoViewIfNeeded();
      await expect(era).toBeInViewport({ ratio: 1 });
      await expectAccessible(page, { within: walk, label: `Tidy Up walk, stint team suggestions with eras${isMobile ? " (mobile)" : ""}` });
      // Close the list (Esc in the name field), then the form (Esc from a year field): nothing added.
      await f.teamName.press("Escape");
      await expect(suggestion).toHaveCount(0);
      await f.from.click();
      await page.keyboard.press("Escape");
      await expectFormClosed("escaped");

      // NEO-738: a MANAGER stint is a career like any other. First one that misses the card's team
      // (another club, years before the set's): his career is managing-only, and the row reads the
      // ordinary gap line beside the Manager chip, never "No playing career on file yet.".
      const who = CARDS.escaped.player;
      const managerBox = f.row.getByRole("checkbox", { name: `Manager for ${who}`, exact: true });
      const addCareerTeam = f.row.getByRole("button", { name: `Add career team for ${who}`, exact: true, disabled: false });
      await expect(f.row.getByText(NO_CAREER, { exact: true }), "R2 precondition: an empty career").toBeVisible();
      await f.addToCareer.click();
      await f.clear.click();
      await expect(f.from).toHaveValue("");
      // The Mariners by their saved era's suggestion (above), so the stint names that one row.
      await f.teamName.fill("Seattle Mar");
      await suggestion.click();
      await expect(suggestion).toHaveCount(0);
      await f.from.fill("2020");
      await f.to.fill("2021");
      await managerBox.check();
      await expect(managerBox).toBeChecked();
      await addCareerTeam.click();
      await expectFormClosed("escaped");
      await expect(
        f.row.getByRole("list", { name: `Career on file for ${who}`, exact: true }).getByRole("listitem"),
        "the manager stint is his one chip",
      ).toHaveText([`${CARDS.added.team} · 2020–2021 · Manager`]);
      await expect(
        f.row.getByText(noTeamLine(CARDS.escaped.team), { exact: true }),
        "a managing-only career is a career: the ordinary gap line",
      ).toBeVisible();
      await expect(f.row.getByText(NO_PLAYING_CAREER, { exact: true }), "NEO-738 retired the managing-only line").toHaveCount(0);
      await expect(f.row.getByText(NO_CAREER, { exact: true })).toHaveCount(0);
      await expect(career, "the Mariners stint misses the Padres card: the gap stays").toHaveAccessibleDescription("To check");
      await expect(header("escaped"), "a tile answer never moves the walk").toBeVisible();
      await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career tile for a managing-only career with a gap" });

      // Then a manager stint on the card's own team for the set's year: it covers the card like a
      // playing stint would, so the gap, and the Career tile with it, are gone; the card stays up.
      await f.addToCareer.click();
      await expect(f.teamName, "Add to career holds the card's own team").toHaveValue(CARDS.escaped.team);
      await expect(f.from).toHaveValue(YEAR);
      await expect(f.to).toHaveValue(YEAR);
      await expect(managerBox, "a playing card: Manager starts unticked").not.toBeChecked();
      await managerBox.check();
      await expect(managerBox).toBeChecked();
      // The catalogue's one San Diego Padres: the typed name resolves it, so + Add is usable.
      await addCareerTeam.click();
      await expect(career, "a manager stint on the card's team covers it: no career gap").toHaveCount(0);
      await expect(header("escaped"), "a tile answer never moves the walk").toBeVisible();
      await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    }

    // ── #6: Clear on the form that opened by itself: Save & next leaves the career as it is ──
    async function clearedCard() {
      await makeNewPlayer("cleared");
      await expectPrefilled("cleared");
      const f = stint("cleared");
      await expect(f.hint(WILL_ADD), "before the clear, Save & next adds the stint").toBeVisible();
      await f.clear.click();
      await expect(f.prefilled, "Clear leaves the form open").toBeVisible();
      await expect(f.teamName).toHaveValue("");
      await expect(f.teamName, "focus is on the team box").toBeFocused();
      await expect(f.hint(WILL_LEAVE)).toBeVisible();
      await expect(f.hint(WILL_ADD)).toHaveCount(0);
      // A part-way refill is not a stint: the clear still holds.
      await f.teamName.fill("Hou");
      await expect(f.teamName).toHaveValue("Hou");
      await expect(f.hint(WILL_LEAVE), "a part-typed team does not undo the clear").toBeVisible();
      await f.clear.click();
      await expect(f.teamName).toHaveValue("");
      await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career tile after Clear" });
      // Save & next, in the caller: it writes no stint and the walk moves on.
    }

    // ── #5: a card with no team opens no form ──
    async function teamlessCard() {
      await makeNewPlayer("teamless");
      await expect(career, "no team on the card, so no career gap and no form").toHaveCount(0);
    }

    const handlers: Record<CardKey, () => Promise<void>> = {
      added: addedCard,
      entered: enteredCard,
      saved: savedCard,
      escaped: escapedCard,
      teamless: teamlessCard,
      cleared: clearedCard,
    };
    const keys = Object.keys(CARDS) as CardKey[];
    const anyHeader = keys.map(header).reduce((a, b) => a.or(b));

    // Whichever card is up (the order follows the cards' lookups), once per card.
    const done: CardKey[] = [];
    for (let left = keys.length; left > 0; left--) {
      await expect(anyHeader.first()).toBeVisible();
      await expectCardSettled(page);
      let up: CardKey | undefined;
      for (const k of keys) if (!done.includes(k) && (await header(k).isVisible())) up = k;
      expect(up, "the card up is one this spec has not answered yet").toBeDefined();
      const k = up as CardKey;
      // The cards moved past, of the six (every card is flagged until the walk passes it).
      await expectWalkProgress(page, done.length, keys.length);
      await handlers[k]();
      // #4's gap was closed by its manager stint, so Save & next has no default stint to add
      // (NEO-656 adds one only for an open gap): the read-back proves it wrote nothing.
      await saveAndNext(page);
      await expect(header(k), "Save & next moved off the card").toHaveCount(0);
      done.push(k);
      if (done.length === 1 || k === "cleared") {
        // The browser's Back walks back to the card just passed, its player still answered; Forward returns.
        await page.goBack();
        await expect(header(k)).toBeVisible();
        await expectCardSettled(page);
        await expect(pinkTile(page, "Player")).toHaveCount(0);
        if (k === "cleared") {
          // NEO-842: the card kept its team, and the clear holds in the same sitting: the form is shut
          // and the gap still says Save & next leaves the career alone.
          const f = stint(k);
          await expect(
            tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #${CARDS[k].n}, .*${escapeRe(CARDS[k].team)}`) }),
            "the card keeps its team",
          ).toBeVisible();
          await expect(f.addToCareer, "the form does not open by itself again").toBeVisible();
          await expect(f.prefilled).toHaveCount(0);
          await expect(f.hint(WILL_LEAVE)).toBeVisible();
        }
        await page.goForward();
        await expect(header(k)).toHaveCount(0);
      }
    }
    await expect(tidyFooterButton(page, "done")).toBeVisible();
    await finishTidyWalk(page);

    // ── READ BACK: each career holds exactly the stint the walk added, and nothing else ──
    const added = await openPlayer(page, CARDS.added.player);
    await expect(added.filter({ hasText: `${CARDS.added.team} · ${YEAR}` }), "+ Add wrote the prefilled stint").toHaveCount(1);
    await expect(added).toHaveCount(1);
    await expectAccessible(page, { label: "Players admin, a new player's career from the card's prefilled stint" });

    const entered = await openPlayer(page, CARDS.entered.player);
    await expect(entered.filter({ hasText: `${CARDS.entered.team} · 2022–${YEAR}` }), "Enter wrote the edited years").toHaveCount(1);
    await expect(entered).toHaveCount(1);

    const saved = await openPlayer(page, CARDS.saved.player);
    await expect(saved.filter({ hasText: `${CARDS.saved.team} · 2021–2023` }), "Save & next wrote the form as edited").toHaveCount(1);
    await expect(saved).toHaveCount(1);

    // Esc wrote nothing, and Save & next on the covered card wrote no default stint (NEO-738): his
    // career is exactly the two managing stints the ticked box added.
    const escaped = await openPlayer(page, CARDS.escaped.player);
    await expect(escaped.filter({ hasText: `${CARDS.added.team} · 2020–2021 · Manager` })).toHaveCount(1);
    // Admin spells a one-season stint "2024–2024".
    await expect(escaped.filter({ hasText: `${CARDS.escaped.team} · ${YEAR}–${YEAR} · Manager` })).toHaveCount(1);
    await expect(escaped, "no playing Padres stint beside them").toHaveCount(2);

    // openPlayer asserts his detail is up (the positive), so an empty career is a real empty.
    const teamless = await openPlayer(page, CARDS.teamless.player);
    await expect(teamless, `${CARDS.teamless.player}: nothing was added`).toHaveCount(0);

    // Clear on the form that opened by itself: Save & next left the career as it is.
    const cleared = await openPlayer(page, CARDS.cleared.player);
    await expect(cleared, `${CARDS.cleared.player}: Clear left the career with no ${CARDS.cleared.team} stint`).toHaveCount(0);
  },
);
