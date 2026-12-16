// R1 - ONE feature (NEO-609, the listing title names every level from NB's own
// rows; NEO-645, where a cut title is asked about): a level says its own name
// and then its variant type's name in the singular ("Proofs" reads "Proof"),
// the type name is a quiet cut that is never reported, and a title that has to
// give up a whole team, its number or a first name (the cuts past the Tidy Up
// line) makes the card worth a check: a BLUE "Listing title" tile in the Tidy
// Up walk. /N and the level's own name are never cut.
//
// The flow, on one hand-made card under a custom "Proofs" variant type:
//   * Born (quick-add, no print run): the stored title gave up the type name,
//     the sport, the team (no Location, so it can only go whole) and the first
//     name, and the number came back bare; the drawer's "Left out to fit" list
//     holds two purple pills, "<team>" then "Bartholomew" (never the type name
//     or the sport; NEO-665), and the "Title built from" chip for the level is
//     labelled "Proof".
//   * With a print run of 25 saved, the drawer's Regenerate keeps "/25" and
//     the level's name, gives up the team, the number and the first name, and
//     the list holds all three pills. A generated title still past the Tidy Up line
//     keeps its flag, so the checklist still badges the card "is worth a check"
//     and the header pill counts it. Blue reads live data (NEO-656 J5, B22):
//     the new player has no career yet, so the badge also says "team is missing
//     from the player's career", the commit-free live career check.
//   * NEO-831: the card's sticker caption is pink too. It keeps two pieces at
//     least, and the level's own name with "/25" ("Pre-Production Proof Lazer
//     Red /25", 34) is over 20, and so is the number and name ("PP-LR7" and a
//     14-character surname, 21), so the badge "needs attention" and the pill
//     says ", 1 to fix". Jason: pink stays pink and is fixed by hand, so the
//     walk shortens the caption on its pink Caption tile first; after that
//     nothing on the card is pink.
//   * The pill opens the walk on that card. Its Listing title tile is "To
//     check" (blue, not pink): the title is shown as text with its meter and the
//     same "Left out to fit" pills, it does not open for editing, and Save &
//     next is usable. The Career tile beside it is blue too. The walk's place
//     is in the address (Back closes it, Forward reopens it on the card).
//   * Save & next adds the default stint for the career gap it shows (D14) and
//     writes no title. Nothing records the card as seen (J4): the cut title is
//     still data, so the walk ends "1 card still to check", the badge keeps the
//     title reason alone (the career reason went with the stint, live) and the
//     pill still counts the card. The drawer still holds the title.
//
// R2 - every title is a full-string match computed with the generator
// (`assessListingTitle`), so a type name that is not singular, not cut, cut
// before a quieter token or reported left out, a /N that is cut, or a card that
// never reaches Tidy Up each fail. A cut title that turned pink (an over-cap
// editor, Save & next held) fails on the tile's description, the textbox count
// and the usable Save & next; a Save & next that hid the cut (a stored "seen")
// fails on the end screen, the badge and the pill; a career reason that stayed
// after the stint fails on the badge's exact name. The "Left out to fit"
// absences of the type name and the sport are proved by the exact pill list:
// every pill, in order, and no other (NEO-665).
//
// Fixture arithmetic - exact on every runner. ATTEMPT_TOKEN is 12 characters at
// most, so the set name, the surname and the team are padded to fixed lengths;
// the custom sport ("E2E Test Sport <w>", 16 or 17 characters) is cut and never
// fits back, so its length never reaches a title:
//   description "2026 Topps <set 15> <LEVEL 31>" = 58, never cut.
//   born        58 + " Proof" 6 + " Bartholomew <surname 14>" 27 + " #PP-LR7" 8
//               + " <team 20>" 21 + " <sport>" 17-18 = 137-138. Cuts: the type
//               name, the sport, the team, the number, the first name: 73. The
//               refill: the first name (85) does not fit, the number with its
//               "#" (81) does not, bare (80) does. 80.
//   print run   the same with " /25" 4: after the cuts 77; neither the first
//               name (89), the number (85 / 84), the team, the sport nor the type
//               name (83) fits back. 77.
//
// Desktop and mobile - the drawer and the walk render the same controls with
// the same names at phone width; nothing branches.
//
// R3 - `card-title-cut-order-and-set-name-in-titles-from-the-listing-title-tile` owns the cut order through the
// Insert type's name, the "#" rule and the box; this spec owns a custom type's
// name as the title says it and the Tidy Up line on a hand-made card. The
// over-cap (pink) tile is `checklist-title-length-refused-and-trimmed-on-the-
// listing-title-tile`'s.
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `prf<token>…` under the
// worker's custom sport › 2026 › Topps (SET-REGISTRY.md, prefix `prf`), its own
// variant type "Proofs" and level, a minted player (no lookup in the custom
// sport) and a minted team with no Location, all made in the UI for this
// attempt. Nothing is deleted: the set is this attempt's alone. The stint
// Save & next writes lands on that minted player, never a catalogue one.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustomSet, setBuilderReady } from "../../support/set-builder";
import { editCardButton, escapeRe } from "../../support/cards";
import {
  expectCardSettled,
  expectTidyWalkOpen,
  expectTidyEndScreen,
  finishTidyWalk,
  mustFixLine,
  answerPinkCaptionTile,
  pinkTile,
  saveAndNext,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

/** The custom variant type, named in the plural: the title says it in the singular. */
const TYPE = "Proofs";
const TYPE_AS_SAID = "Proof";
/** The level under it: 31 characters, its own name, never cut. */
const LEVEL = "Pre-Production Proofs Lazer Red";
const FIRST = "Bartholomew";
const NUMBER = "PP-LR7";
const PRINT_RUN = 25;

test(
  "Listing titles - a level names its variant type in the singular and that name is cut quietly, while a team, the number and a first name cut to fit make the walk's Listing title tile a check (NEO-609, NEO-645)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const set = `prf${env.ATTEMPT_TOKEN}`.padEnd(15, "x");
    const surname = `Qz${env.ATTEMPT_TOKEN}`.padEnd(14, "x");
    const player = `${FIRST} ${surname}`;
    const team = `Tm${env.ATTEMPT_TOKEN}`.padEnd(20, "x");
    const description = `2026 Topps ${set} ${LEVEL}`;
    const bornTitle = `${description} ${surname} ${NUMBER}`;
    const listedTitle = `${description} ${surname} /${PRINT_RUN}`;
    expect([set.length, surname.length, team.length], "padded to fixed lengths on every runner").toEqual([15, 14, 20]);
    expect([description.length, bornTitle.length, listedTitle.length]).toEqual([58, 80, 77]);

    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    const cardTitle = drawer.getByRole("textbox", { name: "Card title", exact: true });
    const builtFrom = drawer.getByRole("list", { name: "Title built from" });
    // NEO-665: the visible "Left out to fit" label names a list of one purple
    // pill per item. Every pill but the last ends in a screen-reader-only ", ",
    // so a pill's text is matched whole with that separator optional.
    const pillText = (text: string) => new RegExp(`^${escapeRe(text)},?\\s*$`);
    const leftOutPills = drawer.getByRole("list", { name: "Left out to fit" }).getByRole("listitem");
    const allCut = [pillText(team), pillText(`#${NUMBER}`), pillText(FIRST)];
    const doneEditing = page.getByRole("button", { name: "Done editing card" });
    const cardName = page.getByRole("textbox", { name: "Card name", exact: true });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // R9: <custom sport> > 2026 > Topps > prf… > Proofs > LEVEL, checklist open.
    await drillToCustomSet(page, env, { set, variantType: TYPE, variant: LEVEL });

    // ── STEP 1: one card, a minted player and a team with no Location ──
    await page.getByRole("button", { name: "Open add card form" }).click();
    await expect(cardName).toBeVisible();
    await page.getByRole("textbox", { name: "Card number", exact: true }).fill(NUMBER);
    await page.getByRole("button", { name: "Add a player to the new card" }).click();
    const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
    await findPlayer.fill(player);
    await page.getByRole("option", { name: `Create player ${player}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Remove player ${player}` })).toBeVisible();
    // Close the player popover (it covers Submit) by focusing another field.
    await cardName.click();
    await expect(findPlayer).toBeHidden();
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(team);
    // NEO-331: "No matches." is this query's verdict; Enter is dropped before it.
    await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
    await teamSearch.press("Enter");
    const newTeam = page.getByRole("dialog", { name: `New team: ${team}` });
    await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
    // No Location: the team has no city to give up, so it can only go whole.
    await expect(newTeam.getByRole("textbox", { name: "New team location (optional)" })).toHaveValue("");
    await newTeam.getByRole("button", { name: `Create team ${team}` }).click();
    await expect(newTeam).toBeHidden();
    await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
    await cardName.click();
    await expect(teamSearch).toBeHidden();
    await page.getByRole("button", { name: "Submit new card" }).click();
    await expect(cardName).toBeHidden();
    await expect(editCardButton(page, NUMBER)).toBeVisible();

    // ── STEP 2: the title it was born with ──
    // The type name and the sport went quietly; the team and the first name are
    // Tidy Up cuts, and only those two are reported. The number came back bare.
    await editCardButton(page, NUMBER).click();
    await expect(cardTitle).toHaveValue(bornTitle);
    await expect(leftOutPills).toHaveText([pillText(team), pillText(FIRST)]);
    // The level's chip carries its type's name, said in the singular.
    const levelChip = builtFrom.getByRole("listitem").filter({ hasText: LEVEL });
    await expect(levelChip.getByText(TYPE_AS_SAID, { exact: true })).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer, a title that left out a team and a first name" });

    // A print run, saved: the stored title stays as it was until it is rebuilt.
    const printRun = drawer.getByRole("spinbutton", { name: "Print run", exact: true });
    await printRun.fill(String(PRINT_RUN));
    await printRun.press("Enter");
    // Exact, so "Saved Print run (not numbered)" never answers it; the drawer appends
    // ". Description rebuilt" once the row brings the rebuilt description.
    await expect(page.getByText(/^Saved Print run(\. Description rebuilt)?$/).first()).toBeVisible();
    await expect(cardTitle).toHaveValue(bornTitle);

    // The drawer's Regenerate, with the print run in hand: /25 is never cut, so
    // the number goes too, and the pills name the team, the number and the
    // first name. Saved, as a title the generator built.
    await drawer.getByRole("button", { name: "Regenerate card title" }).click();
    await expect(cardTitle).toHaveValue(listedTitle);
    await expect(page.getByText(/Saved Card title/).first()).toBeVisible();
    await expect(leftOutPills).toHaveText(allCut);
    await expect(cardTitle).not.toHaveAttribute("aria-invalid", "true");
    await expect(levelChip.getByText(TYPE_AS_SAID, { exact: true })).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer, a rebuilt title that keeps its print run" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 3: still in Tidy Up, as a check ──
    // A generated title still past the Tidy Up line keeps the flag: the
    // drawer's Regenerate is not the operator's answer. The minted player has no
    // stint with the team, so the live career check (B22) is the badge's first
    // reason. NEO-831: the over-20 caption is pink, so until the walk shortens
    // it the badge "needs attention" and the pill counts one to fix.
    const badgeOf = (reasons: string) =>
      page.getByRole("img", { name: new RegExp(`^Card ${NUMBER}(, .*)? is worth a check: ${reasons}$`) });
    const badge = badgeOf("team is missing from the player's career; listing title was cut short");
    const titleBadge = badgeOf("listing title was cut short");
    const pinkBadge = page.getByRole("img", {
      name: new RegExp(
        `^Card ${NUMBER}(, .*)? needs attention: team is missing from the player's career; listing title was cut short; caption is over the 20-character limit$`,
      ),
    });
    await expect(pinkBadge).toBeVisible();
    await expect(page.getByRole("button", { name: "1 needs you, 1 to fix", exact: true })).toBeVisible();
    // Once the caption fits, blue only: the pill has no ", N to fix" (its whole name is the count).
    const pill = page.getByRole("button", { name: "1 needs you", exact: true });
    await page.getByRole("button", { name: "1 needs you, 1 to fix", exact: true }).click();
    const walkName = tidyUpName({ year: "2026", set, variant: LEVEL });
    await expectTidyWalkOpen(page, { title: walkName });
    const walk = tidyWalk(page);
    await expect(page).toHaveURL(/[?&]tidy=/);

    // The Listing title tile: blue ("To check"), the title as text with its
    // meter and the generated title's "Left out to fit" pills. A cut that fits
    // is not opened for editing (that is the over-cap pink tile).
    const titleTile = tidyTile(page, "Listing title");
    await expect(titleTile).toHaveAccessibleDescription(/To check/);
    await expect(pinkTile(page, "Listing title")).toHaveCount(0);
    await expect(titleTile.getByText(listedTitle, { exact: true })).toBeVisible();
    await expect(titleTile.getByText(`${listedTitle.length}/80`, { exact: true })).toBeVisible();
    await expect(titleTile.getByRole("list", { name: "Left out to fit" }).getByRole("listitem")).toHaveText(allCut);
    await expect(titleTile.getByRole("button", { name: "Edit title", exact: true })).toBeVisible();
    await expect(titleTile.getByRole("textbox")).toHaveCount(0);
    // The live career gap is its own blue tile, and Save & next says what it does.
    const careerTile = tidyTile(page, "Career");
    await expect(careerTile).toHaveAccessibleDescription(/To check/);
    await expect(careerTile.getByRole("group", { name: `Career ${player}`, exact: true })).toBeVisible();
    await expect(careerTile.getByText("Save & next adds it to the career.", { exact: true })).toBeVisible();
    // NEO-831: the pink Caption tile, shortened by hand ("Stay pink, fix by hand").
    await expect(pinkTile(page, "Caption")).toBeVisible();
    expect(await answerPinkCaptionTile(page), "the walk shortened the over-20 caption").toBeDefined();
    // Nothing on the card is pink now: Save & next is usable and no "to fix" line shows.
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expect(mustFixLine(page)).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a cut title on a blue Listing title tile" });

    // The walk's place is in the address: Back closes it with nothing more
    // written (the pill still counts the card, blue only now that the caption
    // fits), Forward opens it on the same card.
    await page.goBack();
    await expect(walk).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]tidy=/);
    await expect(pill).toBeVisible();
    await page.goForward();
    await expectTidyWalkOpen(page, { title: walkName });
    await expectCardSettled(page);
    await expect(titleTile.getByText(listedTitle, { exact: true })).toBeVisible();
    await expect(titleTile).toHaveAccessibleDescription(/To check/);

    // Save & next adds the career's default stint and writes no title. Nothing
    // marks the card seen (J4): the cut title is still data, so it ends blue.
    await saveAndNext(page);
    await expectTidyEndScreen(page, { fixed: 0, stillToCheck: 1 });
    await finishTidyWalk(page);

    // ── STEP 4: out of Tidy Up, the title unchanged and still a check ──
    // The stint covers the team, so the career reason is gone (live); the
    // title reason stays until the title is fixed, and the pill still counts it.
    await expect(editCardButton(page, NUMBER)).toBeVisible();
    await expect(titleBadge).toBeVisible();
    await expect(badge).toHaveCount(0);
    await expect(pinkBadge).toHaveCount(0);
    await expect(pill).toBeVisible();
    await editCardButton(page, NUMBER).click();
    await expect(cardTitle).toHaveValue(listedTitle);
    await expect(leftOutPills).toHaveText(allCut);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
  },
);
