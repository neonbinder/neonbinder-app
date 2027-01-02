// Origin: .maestro/flows/set-selector/card-title-uses-short-name-for-titles.yaml (Maestro suite retired in NEO-341; see git history)
//
// R1 - ONE feature (NEO-535, NEO-609, NEO-711, the listing-title cut order): a
// card's title is built to fit eBay's 80 characters by small trims first and
// then cuts in a fixed order of whole-numbered steps, never a word of the set's
// description, and what it had to leave out is said
// under the field, read from the text the field holds now. A title that cannot
// fit after every cut takes the set's "Set name in titles" verbatim, and so does
// one that says it left something out (NEO-637); a title that left nothing out
// keeps the builder's own description. The collector's card search reads the
// description, which keeps everything.
//   * NEO-609: each level names itself and then its variant type's name, in the
//     singular ("<row> Insert"); the type name is a quiet cut (step 7).
//   * NEO-711: before every step the small trims are tried: the number's "#",
//     periods, " & " between players, that comma, plurals (a name's "Jr" is
//     step 13, not a trim). A trim is never reported left out. Card Q is 81
//     without its type name: the "#" alone makes it fit, so the sport (step 9)
//     stays. Card H is 82 there: the "#" leaves it at 81 and the period in its
//     number at 80; the drawer lists nothing left out, though the title's
//     number now reads differently.
//   * NEO-1099 (Jason, 2026-12-31: "Yes, filler never costs"): "Insert" and
//     "Parallel" stay in, or go back in, only when the title fits with nothing
//     trimmed for them. Card F is 81 in full and its "#" alone would make it
//     fit, but "Insert" goes and the "#" stays. Card K has room for "Insert"
//     again only without its "#", so it stays out. Cards CH, E and B have the
//     room, so theirs says "Insert".
//   * NEO-713: the trims are chosen per instance, the combination that saves
//     the FEWEST characters and still fits; among equal savings the fewest
//     changes, then "#", periods, ", ", " ", plurals. Card P (under the
//     insert "Patches") is 82 without its type name and holds a "#", two
//     periods in its number and the plural: "Patches" -> "Patch" alone
//     saves the 2 in one change, so the "#" and both periods stay. (The cumulative NEO-711 rule took the
//     "#", then every period, and kept "Patches".)
//   * NEO-713, the refill: a cut piece put back that makes the title over 80
//     stays when the fewest trims for that longer title bring it to 80. Card D
//     gets its sport back at the cost of the number's "#" (a real word may
//     cost a trim, filler never does).
//   * Card A is 81 once the quiet cuts before it are made (the type name, step
//     7; the sport, step 9): trim 1, its "#", then fits, and nothing is
//     reported left out.
//   * Card B's longer number cannot come back even bare: the number goes, the
//     player's full name stays, and the drawer's "Left out to fit" list holds
//     one pill, "#<num>" (NEO-665). Typing the number back into the field takes
//     the list away at once (it is read from the field's text, not from the
//     generated assessment: the NEO-535 stale-note fix), and Regenerate brings
//     both back.
//   * NEO-746 (Jason, 2026-12-06: "we should move 21, 25 and 26 to right after
//     14 so they are above the tidy up line"): a cut of Case Hit, SP / SSP or RC
//     never sends a card to Tidy Up. Case Hit (step 14) still goes before the
//     cameos, the team and the number. Card CH, given the Case Hit chip in its
//     drawer, keeps its number and gives up "Case Hit": the drawer lists that one pill,
//     and its checklist mark never says "listing title was cut short".
//   * NEO-1099 (NEO-1042): SP / SSP (step 19) and RC (20) go only after the
//     whole team (16) and the number (18). Card R's team has no location. Born
//     with no chips, its title holds the team; given RC and SP in its drawer
//     it is over 80 with the team however it is trimmed, and would fit without
//     RC and SP. The team goes, "RC" and "SP" stay, the drawer's one pill is
//     the team, and a team cut whole is a Tidy Up step: the card's mark says
//     "listing title was cut short" and the walk stops on it, its Listing title
//     tile "To check" with the same pill.
//   * Card C sits under an insert whose name never fits: its stored title is
//     over 80 after every cut, so the Tidy Up walk (NEO-645) shows its
//     "Listing title" tile PINK and open for editing. The tile's "Shorten the
//     set name for every card" writes the insert row's "Set name in titles"
//     (the same value the Attributes panel shows, placeholder the builder's own
//     description), and card C's title then opens with it VERBATIM, nothing
//     prepended. That title fits only because the set name was shortened and
//     leaves nothing out, so the tile is plain and says "Set name shortened to
//     fit." in a purple note, never the blue "cut short" check (NEO-645, Jason
//     2026-11-23).
//   * NEO-712, on card C's tile: over 80 the box keeps its ordinary edge and
//     only the characters past 80 are on pink; the "Left out to fit" pills
//     stay and are buttons ("Put back <item>"). A pill puts its piece back
//     where the full generated title has it, as a draft in the open (or
//     opened) box with the focus in it; only Enter saves. A word cut by hand
//     and put back gives the generated title exactly; a put-back past 80
//     moves the highlight to the new tail.
//   * /collection's "Find a card" finds card B by its number, a word only its
//     DESCRIPTION holds now that the title dropped it.
//   * NEO-606, teams (cut step 12): card D's team has a Location and a Name, and
//     dropping the location is the cut that makes the title fit, so its STORED
//     title (written at creation, no Regenerate) names the team by its
//     nickname and nothing is reported left out (its sport comes back on the
//     "#", the refill above). Card E's team has the same
//     length and no location: it can only go whole (step 16), and the "Left out
//     to fit" list names it in full, one pill.
//   * NEO-852, short names (the same step 12): card E's team is then given
//     three short names in Team Management, in an order the panel keeps over a
//     reload. Saving them leaves card E's stored title as it was; the Listing
//     title tile's own Regenerate tries them in that order: the first is too
//     long, the second and the shorter third both fit, so the title names the
//     team by the second (the first that fits, not the shortest) and leaves
//     nothing out. On the way there a name over 80 characters is refused under
//     the box, which alone is marked invalid.
//   * NEO-711, college: card K's team is card D's shape, filed in the
//     catalogue's NCAA league (level College, read only). At the same step 12 a
//     college team keeps its Location (the school) and drops its Name (the
//     mascot): card K's stored title ends in the location, nothing left out.
//   * NEO-637: once the row holds a "Set name in titles", a card added under it
//     takes the box only when its own title would show "Left out to fit". Card F
//     loses only its type name, which is no loss, and is stored with the
//     builder's description; card G (card B's shape) would leave its number out, so it is
//     stored from the box, the number back and no pills. Built from the box with
//     nothing left out, card G carries no "listing title was cut short" in its
//     checklist mark, while card B (its number left out) does (NEO-645).
//
// R2 - what makes it fail if the feature breaks:
//   * Every title is a full-string match computed from the cut rules (below),
//     so a different cut order, a trim not tried before the sport's step
//     (card Q would lose "Baseball"), a lost period trim (card H would), a
//     cut description word or a prepended year/maker each fail on the value.
//   * Filler that costs a trim (before NEO-1099) keeps "Insert" on cards F, K,
//     H and P at the cost of a "#", a period or a plural, and fails on each
//     value.
//   * Card R: the order before NEO-1099 cuts SP and RC and keeps the team
//     ("... #R1 <team>", the title it was born with), and fails on the value,
//     on its one pill, on the mark (which would not say "cut short") and on
//     the walk's tile. Its Regenerate runs once the "Title built from" list
//     holds both chips.
//   * Card P's value holds "#", both periods and "Patch": the old cumulative
//     trims (its "#" and periods gone, "Patches" kept) fail on the value.
//   * Card CH's Regenerate runs once the "Title built from" list holds its
//     Case Hit chip (the preview has the trait), so the value is the title
//     built with Case Hit: an order with the number cut before Case Hit reads "... George Brett Case Hit Baseball" and fails on the
//     value, its one pill ("#<num>", not "Case Hit") and its mark, which would
//     say "listing title was cut short". Its absence of that reason is
//     paired with the mark itself (the card has no team, so it has one).
//   * Card H's and card Q's absences of "Left out to fit" are paired with the
//     "Title built from" chip of the number, so a trim listed as a loss fails.
//   * The "Left out to fit" list (NEO-665: a list named by its visible label,
//     one purple pill per item) is asserted pill by pill, so a pill dropped,
//     added or reordered fails. Its absences are paired with the "Title built
//     from" chips, which render only once Regenerate's preview has answered, so
//     a list that never loaded cannot pass for "nothing left out".
//   * Card C's stored title, read back in the drawer after the walk, is the
//     full-string box title: a set name the tile kept to itself, or one the
//     server prefixed with the year and maker, fails there; the panel's value
//     fails if the tile wrote anywhere but the row's "Set name in titles".
//   * The search asserts the one hit by its accessible name, which ends in the
//     card's number: a title-only search finds nothing for that word.
//   * Card D's title holds the nickname and not the location, and card E's
//     holds no team at all: a team dropped whole where its location would do
//     (or a location dropped where the team has none) fails on the value.
//     Card K's holds the location and not the mascot: a college team cut like
//     any other (the nickname kept) fails on the value. Card D holds the sport
//     and a bare number: a refill that does not re-pick the trims for the
//     longer title (the sport left out, the "#" kept) fails on the value.
//   * NEO-852: the box and the "Current short names" list are read after a
//     reload, in order, so a list sorted or lost on the way to the server
//     fails. Card E's title is read before Regenerate (the old value, the team
//     still its one pill: a save that retitles fails) and after it, on the tile
//     and again in the drawer (the second short name: a list the generator
//     never got keeps the old value, one that takes the first name whatever
//     its length is over 80, and one that takes the shortest name that fits
//     reads "Wharf Crew").
//   * NEO-852, the refusal: its whole sentence is matched, in an alert and as
//     the box's own description, with Location and Name read as not invalid. A
//     refusal shown as a panel-wide save error marks those two and fails; one
//     that outlives the next edit of the box fails on the alert's absence,
//     which is paired with the save that follows it.
//   * Card F's value opens with the description, not the box (a box applied to a
//     title that left nothing out fails there), and card G's opens with the box
//     and holds the number (a box held back from a title with pills fails).
//   * NEO-712: the highlight is matched by its exact characters, compared raw
//     (`value.slice(80)`, leading space included), so a highlight on the wrong
//     characters, a pink edge back on the box, pills hidden while over, a
//     put-back in the wrong place or as the pill's label, one that saves, or
//     one that leaves the focus elsewhere each fail. "Nothing saved" is read
//     off the tile after Esc drops the draft: the stored title is still the
//     one before the put-back.
//
// Desktop and mobile - CardDetailPanel and the Attributes panel render the
// same controls with the same names at phone width; only widths change (the
// drawer is 95vw on a phone and a 45rem side panel on a desktop, the panel's
// grid one column instead of two). STEP 3 asserts that one difference with
// `isMobile`; nothing else branches.
//
// R3 - `checklist-title-length-refused-and-trimmed-on-the-listing-title-tile`
// owns the 80-character refusal of a TYPED title (the over-cap editor's lines,
// Regenerate in the tile) and the variation cap;
// `tidy-up-long-set-name-shortened-for-every-card-title` owns the tile's live
// set-name preview and the retitle of the OTHER cards. This spec owns the cut
// order through Regenerate, the drawer's note, the tile's set name landing on
// the row's "Set name in titles" (panel and stored title), and the
// description search.
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `ttl<token>…` under the
// REAL Baseball / 2024 / Topps (SET-REGISTRY.md, prefix `ttl`): the quick-add
// PlayerPicker searches the set's sport, where the reference catalogue's
// Baseball rows live. `Insert` > `Rw<token>…` (every card not named here) and
// `Insert` > the long insert (card C) beneath it, all hand-made, so no
// marketplace call fires. The row is a minted token, not the reserved-looking
// "Base" the spec used before NEO-609, and `Insert` > `Patches` (card P,
// NEO-713: a listed plural in a level's own name). A single-token row keeps the level's
// own name and its "Insert" type name apart in every assertion (R7a).
// The player is the catalogue's George Brett (one Baseball row, read only; the
// same row `tidy-up-team-tile-offers-the-whole-career-unpicked-when-no-stint-covers-the-year`
// reads). Nothing is deleted: the set is this attempt's alone. Cards Q, A, B
// and C carry no team (the walk records card C as "No team on this card", its own card only);
// D, E, K and R carry one each, made in the New team dialog for this attempt
// (minted single tokens, GUIDE "Minted names"; a team is never looked up). K's
// is filed in the reference catalogue's Baseball NCAA league, which is only
// read.
//
// Fixture arithmetic - exact on every runner (computed with the generator,
// `assessListingTitle`). ATTEMPT_TOKEN is 12 characters at most and varies with
// the worker and the random tail, so the set name and the row are that token
// padded to SET_LEN / ROW_LEN characters, and every length below is fixed:
//   description  "2024 Topps <set> <row>" = 11 + 15 + 1 + 14 = 41; the row
//                sits under the "Insert" type, so the title says "<row>
//                Insert" (the type name, cut step 7).
//   The filler "Insert" goes before any trim is made for it (NEO-1099).
//   card Q       41 + " Insert" 7 + " George Brett" 13 + " #<Q>" 18 +
//                " Baseball" 9 = 88. The type name (81), then the "#": 80.
//   card H       the same with a 17-character number holding a period
//                ("H.9-…"): 89. The type name (82), the "#" (81), the period:
//                80.
//   card P       "2024 Topps <set> Patches" 34 + " Insert" 7 + 13 +
//                " #<P>" 26 + " Baseball" 9 = 89. The type name (82), need 2.
//                "Patches" -> "Patch" saves 2 in one change; "#" + a period or
//                both periods save 2 in two: the plural alone, 80. The number's
//                two periods stand apart ("P.9-P.1…"), so they are two
//                changes, not one run of initials ("T.J.", NEO-1099).
//   card A       the same with a 25-character number: 97. The type name (90)
//                and the sport (81) go, then the "#": 80.
//   card B       the same with a 31-character number: 103. The type name
//                (96), the sport (87), the number (54); the refill tries the
//                number first, but even bare it makes 86, so it stays out
//                and the sport and the type name come back: 70, full name.
//   card CH      41 + " Insert" 7 + 13 + " #<CH>" 19 + " Case Hit" 9 +
//                " Baseball" 9 = 98 (NEO-746). The type name (91), the
//                sport (82), then Case Hit (step 14): 73. The
//                refill: the sport (82, 81 bare) no, the type name (80)
//                yes: 80, "#" kept, "Case Hit" left out, no Tidy Up step.
//                (Born before the chip, the same 80 with nothing left out.)
//   card C       "2024 Topps <set> <60-character insert> Brett" is 93 after
//                every cut (the description, the surname): STOP, kept over
//                the cap. With the box (42 characters) it is 68.
//                NEO-712: characters 81-93 are " Series Brett"; the tile's
//                pills are "#C1" and "George". "Hologram" cut by hand (84)
//                adds a "Hologram" pill, and putting it back gives the 93
//                again; "#C1" put back makes 97, " Series Brett #C1" past
//                80. On the box title, "#C1" cut by hand and put back is
//                the 68 again.
//   card D       41 + " Insert" 7 + 13 + " #D1" 4 + " <17-character location>
//                <13-character nickname>" 32 + " Baseball" 9 = 106. Cuts: the
//                type name (99), the sport (90), the team's location (72): it
//                fits. The refill: the sport (81) comes back with the "#"
//                trimmed (NEO-713), 80; the type name does not.
//   card E       the same, with ONE 31-character team name and no location:
//                the type name, the sport, then the team whole (58); the
//                refill puts the sport and the type name back: 74.
//   card E, with its team's short names "Wharfside Rowing Company" (24),
//                "Wharf Rowers" (12) and "Wharf Crew" (10), NEO-852: the type
//                name, the sport, then the team cut to the shortest name: 69.
//                The refill: the sport (78) yes, the type name (85) no; then
//                the team whole (99) no, the first short name (92) no, the
//                second (80) yes, "#" kept. The third would fit too (78): the
//                order decides, not the length.
//   card K       a college team, 15-character location and 15-character
//                mascot: the type name (99), the sport (90), the mascot (74).
//                The refill: the sport (83, 82 bare) no; the type name (81)
//                would cost the "#", so no (NEO-1099): 74, "#" kept.
//   card R       a 20-character team with no location, first with no chips:
//                41 + 7 + 13 + " #R1" 4 + 21 + 9 = 95; the type name (88), the
//                sport (79): 79 with the team. With " RC" 3, " SP" 3 and the
//                second " Rookie" 7 it is 108: the type name (101), the sport
//                (92), the second "Rookie" (85, 84 bare), then the team (step
//                16): 64. The refill: the team no, "Rookie" (71) and the sport
//                (80) yes, the type name no: 80. (SP and RC cut first would
//                have made 79 with the team.)
//   card F       41 + 7 + 13 + " #<F>" 11 + 9 = 81, added once the row's box
//                is "2024 Topps <set>" (26): the type name goes and the "#"
//                stays, 74; a type name is no loss, so the box is not used.
//   card G       card B's shape (a 31-character number): without the box 70
//                with the number left out; with it 26 + 13 + 33 + 9 = 81,
//                trim 1: 80, nothing left out.
// Card B's number leads with `NB<token>`, a single token (GUIDE, minted names)
// the search index splits off at the hyphen; no other card holds it.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe, openAttributesPanel, setBuilderReady } from "../../support/set-builder";
import { cardAttentionMark, editCardButton } from "../../support/cards";
import { goViaShell } from "../../support/collection";
import { expectTeamsLoaded, teamsCounter } from "../../support/players";
import { expectOverLimitTail, overLimitTail } from "../../support/theme";
import {
  answerPinkTeamTiles,
  expectTidyWalkOpen,
  finishTidyWalk,
  mustFixLine,
  openTidyWalk,
  pinkTile,
  saveAndNext,
  saveForLater,
  skipUntil,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";
import type { Page } from "@playwright/test";

const SET_LEN = 15;
const ROW_LEN = 14;
const PLAYER = "George Brett";
const LONG_INSERT = "Commemorative Anniversary Collectors Edition Hologram Series";
const NUM_Q = "Q9-1234567890123"; // 16 characters
const NUM_H = "H.9-1234567890123"; // 17 characters, a period a trim takes
const NUM_H_TRIMMED = "H9-1234567890123";
const NUM_A = "91A-AA1234567890123456789"; // 25 characters
const NUM_CH = "CH9-1234567890123"; // 17 characters (NEO-746, card CH)
const NUM_C = "C1";
const NUM_D = "D1";
const NUM_E = "E1";
const NUM_K = "K1";
const NUM_R = "R1"; // NEO-1099, card R: RC and SP kept, the team cut
/**
 * NEO-852: the short names card E's team is given, in the operator's order. The
 * first never fits card E's title; the second and the third both do, and the
 * second is the longer, so only the order can pick it. They belong to that
 * attempt's own team row, so they need no token.
 */
const SHORT_NAME_LONG = "Wharfside Rowing Company"; // 24 characters
const SHORT_NAME_FITS = "Wharf Rowers"; // 12 characters
const SHORT_NAME_SHORTEST = "Wharf Crew"; // 10 characters
const SHORT_NAMES = [SHORT_NAME_LONG, SHORT_NAME_FITS, SHORT_NAME_SHORTEST];
/** NEO-852: one character over the 80 a short name may have, so never stored. */
const SHORT_NAME_TOO_LONG = "Wharf".padEnd(81, "x");
/** The reference catalogue's Baseball college league (level College), read only. */
const COLLEGE_LEAGUE = "NCAA";
const NUM_F = "F9-123456"; // 9 characters: 81 in full, "Insert" goes and the "#" stays
/** NEO-713: a level name holding a listed plural that drops 2 letters. */
const PLURAL_INSERT = "Patches";
const NUM_P = "P.9-P.123456789012345678"; // 24 characters, two separate periods a trim could take

/**
 * A team made in the New team dialog: `location` set only when the team has
 * one, `league` (an existing league's exact name) only when one is picked.
 */
type NewTeam = { name: string; location?: string; league?: string };

/**
 * Quick-add one card under the open checklist, linked to the catalogue's
 * George Brett and, when `team` is given, to a team made for it in the New
 * team dialog.
 */
async function addBrettCard(page: Page, number: string, team?: NewTeam): Promise<void> {
  await page.getByRole("button", { name: "Open add card form" }).click();
  const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
  await expect(cardName).toBeVisible();
  await page.getByRole("textbox", { name: "Card number", exact: true }).fill(number);
  await page.getByRole("button", { name: "Add a player to the new card" }).click();
  const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
  await findPlayer.fill(PLAYER);
  // The catalogue row, picked ("Add <name>", full match).
  await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
  // Close the player popover (it covers Submit) by focusing another field.
  await cardName.click();
  await expect(findPlayer).toBeHidden();
  if (team) {
    const fullName = team.location ? `${team.location} ${team.name}` : team.name;
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(team.name);
    // NEO-331: the create row shows while the rows of an earlier query are still
    // held, and Enter is dropped then; "No matches." is this query's verdict.
    await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
    await teamSearch.press("Enter");
    const newTeam = page.getByRole("dialog", { name: `New team: ${team.name}` });
    await expect(newTeam).toBeVisible();
    await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team.name);
    if (team.location) {
      await newTeam.getByRole("textbox", { name: "New team location (optional)" }).fill(team.location);
    }
    if (team.league) {
      const leagueField = newTeam.getByRole("combobox", { name: "League", exact: true });
      await leagueField.fill(team.league);
      await newTeam.getByRole("option", { name: new RegExp(`^${escapeRe(team.league)}\\b`) }).click();
      await expect(leagueField).toHaveValue(team.league);
    }
    await newTeam.getByRole("button", { name: `Create team ${fullName}` }).click();
    await expect(newTeam).toBeHidden();
    await expect(page.getByRole("button", { name: `Remove team ${fullName}` })).toBeVisible();
    // Focusing another field closes the team search.
    await cardName.click();
    await expect(teamSearch).toBeHidden();
  }
  await page.getByRole("button", { name: "Submit new card" }).click();
  await expect(cardName).toBeHidden();
  await expect(editCardButton(page, number)).toBeVisible();
}

test(
  "Listing titles - small trims come before every cut and are never left out, the cut order drops a whole team before RC and SP, the number before a first name and a college team's mascot before its school, names a team by the first of its short names that fits, says what it left out, and an over-cap card's Listing title tile sets the row's Set name in titles, used verbatim",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const set = `ttl${env.ATTEMPT_TOKEN}`.padEnd(SET_LEN, "x");
    expect(set, "the set name is exactly SET_LEN characters on every runner").toHaveLength(SET_LEN);
    const row = `Rw${env.ATTEMPT_TOKEN}`.padEnd(ROW_LEN, "x");
    expect(row, "the row is exactly ROW_LEN characters on every runner").toHaveLength(ROW_LEN);
    expect([NUM_Q.length, NUM_H.length, NUM_A.length, NUM_P.length, NUM_F.length]).toEqual([16, 17, 25, 24, 9]);
    const searchToken = `NB${env.ATTEMPT_TOKEN}`;
    const numB = `${searchToken}-`.padEnd(31, "0");
    expect(numB, "card B's number is 31 characters on every runner").toHaveLength(31);
    const box = `2024 Topps ${set} Hologram Series`;

    const description = `2024 Topps ${set} ${row}`;
    const head = `${description} Insert ${PLAYER}`;
    const titleQ = `${description} ${PLAYER} ${NUM_Q} Baseball`;
    const titleH = `${description} ${PLAYER} ${NUM_H_TRIMMED} Baseball`;
    const titleA = `${description} ${PLAYER} ${NUM_A}`;
    const titleB = `${head} Baseball`;
    const titleCOver = `2024 Topps ${set} ${LONG_INSERT} Brett`;
    const titleCBox = `${box} ${PLAYER} #${NUM_C} Baseball`;
    expect(description, "the description is 41 characters").toHaveLength(41);
    expect([titleQ.length, titleH.length, titleA.length, titleB.length, titleCOver.length, titleCBox.length]).toEqual([
      80, 80, 80, 70, 93, 68,
    ]);
    // NEO-746: card CH with its Case Hit chip, "Case Hit" (step 14) cut, the
    // number kept.
    const titleCH = `${head} #${NUM_CH}`;
    expect(titleCH).toHaveLength(80);
    // NEO-606: card D's team has a location to give up, card E's (the same
    // length, one name) has none. Single tokens padded to a fixed length.
    const teamD: NewTeam = {
      location: `Lc${env.ATTEMPT_TOKEN}`.padEnd(17, "x"),
      name: `N${env.ATTEMPT_TOKEN}`.padEnd(13, "x"),
    };
    const teamE: NewTeam = { name: `Wh${env.ATTEMPT_TOKEN}`.padEnd(31, "x") };
    const teamDFull = `${teamD.location} ${teamD.name}`;
    expect([teamDFull.length, teamE.name.length], "both teams are 31 characters on every runner").toEqual([31, 31]);
    expect(teamD.name, "card D's nickname is 13 characters on every runner").toHaveLength(13);
    // NEO-713: the refill brings the sport back for the number's "#".
    const titleD = `${description} ${PLAYER} ${NUM_D} ${teamD.name} Baseball`;
    const titleE = `${head} #${NUM_E} Baseball`;
    // NEO-852: the same card once its team has its three short names: 92 with
    // the first, 80 with the second, 78 with the third.
    const titleEWith = (shortName: string) => `${description} ${PLAYER} #${NUM_E} ${shortName} Baseball`;
    const titleEShort = titleEWith(SHORT_NAME_FITS);
    expect(SHORT_NAMES.map((shortName) => shortName.length)).toEqual([24, 12, 10]);
    expect(SHORT_NAMES.map((shortName) => titleEWith(shortName).length)).toEqual([92, 80, 78]);
    // NEO-711: card K's team has a location too, in a college league.
    const teamK: NewTeam = {
      location: `Sc${env.ATTEMPT_TOKEN}`.padEnd(15, "x"),
      name: `Ms${env.ATTEMPT_TOKEN}`.padEnd(15, "x"),
      league: COLLEGE_LEAGUE,
    };
    // NEO-1099: "Insert" would cost the "#", so it stays out and the "#" stays.
    const titleK = `${description} ${PLAYER} #${NUM_K} ${teamK.location}`;
    expect([titleD.length, titleE.length, titleK.length]).toEqual([80, 74, 74]);
    expect(`${head} ${NUM_K} ${teamK.location}`, "card K with Insert back and no # would fit").toHaveLength(80);
    // NEO-1099 (NEO-1042): card R, its team 20 characters and no location. Born
    // with no chips it names the team; with RC and SP it gives the team up.
    const teamR: NewTeam = { name: `Fa${env.ATTEMPT_TOKEN}`.padEnd(20, "x") };
    expect(teamR.name, "card R's team is 20 characters on every runner").toHaveLength(20);
    const titleRBorn = `${description} ${PLAYER} #${NUM_R} ${teamR.name}`;
    const titleR = `${description} ${PLAYER} #${NUM_R} RC SP Rookie Baseball`;
    expect([titleRBorn.length, titleR.length]).toEqual([79, 80]);
    // NEO-713: card P, 82 without its type name; only the plural goes.
    const titleP = `2024 Topps ${set} Patch ${PLAYER} #${NUM_P} Baseball`;
    expect(`2024 Topps ${set} ${PLURAL_INSERT} ${PLAYER} #${NUM_P} Baseball`).toHaveLength(82);
    expect(titleP).toHaveLength(80);
    // NEO-637: the Rw row's own box, and the two cards added under it.
    const rwBox = `2024 Topps ${set}`;
    const numG = `G${env.ATTEMPT_TOKEN}`.padEnd(31, "0");
    expect(numG, "card G's number is 31 characters on every runner").toHaveLength(31);
    const titleF = `${description} ${PLAYER} #${NUM_F} Baseball`;
    const titleG = `${rwBox} ${PLAYER} ${numG} Baseball`;
    expect([rwBox.length, titleF.length, titleG.length]).toEqual([26, 74, 80]);
    expect(`${head} ${NUM_F} Baseball`, "card F with Insert and no # would fit").toHaveLength(80);

    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    const cardTitle = drawer.getByRole("textbox", { name: "Card title", exact: true });
    const regenerate = drawer.getByRole("button", { name: "Regenerate card title" });
    const builtFrom = drawer.getByRole("list", { name: "Title built from" });
    // NEO-665: the visible "Left out to fit" label names a list of one purple
    // pill per item. Every pill but the last ends in a screen-reader-only ", ",
    // so a pill's text is matched whole with that separator optional.
    const leftOut = drawer.getByRole("list", { name: "Left out to fit" });
    const leftOutPills = leftOut.getByRole("listitem");
    const pillText = (text: string) => new RegExp(`^${escapeRe(text)},?\\s*$`);
    const overCap = drawer.getByRole("alert").filter({ hasText: /over the 80-character limit/ });
    const doneEditing = page.getByRole("button", { name: "Done editing card" });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // R9: Baseball > 2024 > Topps > ttl… > Insert > Rw…, checklist open.
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: row,
    });

    // ── STEP 1: cards Q, H, A and B, the same player under the same description ──
    await addBrettCard(page, NUM_Q);
    await addBrettCard(page, NUM_H);
    await addBrettCard(page, NUM_A);
    await addBrettCard(page, numB);

    // ── STEP 1b (NEO-711): card Q, 81 without its type name, gives up its "#", not its sport ──
    // Stored at creation. The trims are tried before every step, so the sport
    // (step 9) stays, and neither a trim nor the type name is reported left out.
    await editCardButton(page, NUM_Q).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleQ);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_Q}` })).toBeVisible();
    // The row's chip is labelled with its type's name in the singular.
    const rowChip = builtFrom.getByRole("listitem").filter({ hasText: row });
    await expect(rowChip.getByText("Insert", { exact: true })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 1c (NEO-711): card H, 82 there, gives up its "#" and its period and still leaves nothing out ──
    // Its number reads without the "#" and without its period, yet the drawer
    // lists nothing: a trim is no loss. The chip says the number in full.
    await editCardButton(page, NUM_H).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleH);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_H}` })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a title fitted by two small trims" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 2: card A, 81 after the quiet cuts, loses only its "#" ──
    await editCardButton(page, NUM_A).click();
    await expect(cardTitle).toBeVisible();
    await regenerate.click();
    await expect(cardTitle).toHaveValue(titleA);
    // The preview has answered (its chips are drawn from it), and nothing is
    // reported: the bare number is still the number, and a "#" removed on its
    // own is never listed.
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_A}` })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, title at 81 after the quiet cuts loses only its #" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 3: card B, the number goes and the full name stays ──
    await editCardButton(page, numB).click();
    await expect(cardTitle).toBeVisible();
    await regenerate.click();
    await expect(cardTitle).toHaveValue(titleB);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${numB}` })).toBeVisible();
    // Exactly the number: no first name, no sport, no label is reported.
    await expect(leftOutPills).toHaveText([pillText(`#${numB}`)]);
    await expectAccessible(page, { within: drawer, label: "Card drawer, number left out to fit" });
    // Phone vs desktop (the one layout difference in this flow): the drawer is
    // `w-full max-w-[95vw]` below the sm breakpoint and 45rem above it; the
    // Attributes panel only goes from one column to two. Same controls, same
    // names on both, so only the drawer's width is asserted per project, and
    // the pills must sit inside the viewport either way.
    const viewport = page.viewportSize();
    const drawerBox = await drawer.boundingBox();
    if (!viewport || !drawerBox) throw new Error("the drawer and the viewport must be measurable");
    if (isMobile) {
      expect(drawerBox.width, "on a phone the drawer takes the width (95vw)").toBeGreaterThan(viewport.width * 0.9);
    } else {
      expect(drawerBox.width, "on a desktop the drawer is a side panel").toBeLessThan(viewport.width * 0.8);
    }
    await leftOut.scrollIntoViewIfNeeded();
    await expect(leftOut).toBeInViewport();

    // The list follows the field: typing the number back takes it off at once
    // (the title is then over the cap, which the drawer says, and is not saved).
    await cardTitle.fill(`${titleB} #${numB}`);
    await expect(overCap).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, number typed back, note gone" });
    // Regenerate asks twice over typed text, then puts the generated title and
    // its pill back.
    await regenerate.click();
    await expect(drawer.getByText("Regenerate again to replace the title you have typed.")).toBeVisible();
    await regenerate.click();
    await expect(cardTitle).toHaveValue(titleB);
    await expect(leftOutPills).toHaveText([pillText(`#${numB}`)]);
    await expect(overCap).toHaveCount(0);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 3a (NEO-746): Case Hit is cut above the Tidy Up line ──
    // Card CH gets the Case Hit chip in its drawer. The live preview has the
    // trait once the "Title built from" list holds its chip; Regenerate then
    // gives up "Case Hit" (step 14) before the number (step 18): the number
    // stays, the one pill is "Case Hit", and the card's mark never says the
    // title was cut short (the card has no team, so it has a mark).
    await addBrettCard(page, NUM_CH);
    await editCardButton(page, NUM_CH).click();
    await expect(cardTitle).toBeVisible();
    const caseHitChip = drawer
      .getByRole("group", { name: "Card attributes" })
      .getByRole("button", { name: "Toggle Case Hit", exact: true, disabled: false });
    await caseHitChip.click();
    await expect(caseHitChip).toHaveAttribute("aria-pressed", "true");
    await expect(builtFrom.getByRole("listitem").filter({ hasText: "Case Hit" })).toBeVisible();
    await regenerate.click();
    await expect(cardTitle).toHaveValue(titleCH);
    await expect(leftOutPills).toHaveText([pillText("Case Hit")]);
    await expect(overCap).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, Case Hit left out to fit" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    const cutShort = "listing title was cut short";
    await expect(cardAttentionMark(page, NUM_CH)).toBeVisible();
    await expect(cardAttentionMark(page, NUM_CH, cutShort)).toHaveCount(0);

    // ── STEP 3b (NEO-606): a team gives up its location before it goes ──
    // Card D: the location is the cut that makes it fit, so the title it was
    // stored with at creation (no Regenerate here) names the team by its
    // nickname, and nothing is reported left out: a location is not a team,
    // the type name is a quiet cut and the "#" a trim (NEO-713: the sport
    // comes back on that trim).
    // The chips are drawn from the preview, so they prove the list has loaded.
    await addBrettCard(page, NUM_D, teamD);
    await editCardButton(page, NUM_D).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleD);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_D}` })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a team named by its nickname to fit" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // Card E: a team with no location can only be dropped whole (a Tidy Up
    // cut), and its one "Left out to fit" pill names it in full.
    await addBrettCard(page, NUM_E, teamE);
    await editCardButton(page, NUM_E).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleE);
    await expect(leftOutPills).toHaveText([pillText(teamE.name)]);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // Card K (NEO-711): the same step 12 on a college team keeps the school
    // (its Location) and drops the mascot, nothing reported left out. "Insert"
    // would fit again without the "#", and filler never costs (NEO-1099).
    await addBrettCard(page, NUM_K, teamK);
    await editCardButton(page, NUM_K).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleK);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_K}` })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a college team named by its school to fit" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 3b2 (NEO-1099): RC and SP outlast the whole team ──
    // Card R is born with its team in the title. Its drawer then gives it RC
    // and SP: with them the team no longer fits, and the team (step 16) goes
    // before SP (19) and RC (20). The one pill is the team, never "RC" or "SP".
    await addBrettCard(page, NUM_R, teamR);
    await editCardButton(page, NUM_R).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleRBorn);
    for (const [chip, source] of [["RC", "Rookie RC"], ["SP", "Short print SP"]]) {
      const toggle = drawer
        .getByRole("group", { name: "Card attributes" })
        .getByRole("button", { name: `Toggle ${chip}`, exact: true, disabled: false });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(builtFrom.getByRole("listitem").filter({ hasText: new RegExp(`^${source}$`) })).toBeVisible();
    }
    await regenerate.click();
    await expect(cardTitle).toHaveValue(titleR);
    await expect(leftOutPills).toHaveText([pillText(teamR.name)]);
    await expect(overCap).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, RC and SP kept and the team left out" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // A team cut whole is a Tidy Up step: the card waits for a person.
    await expect(cardAttentionMark(page, NUM_R, cutShort)).toBeVisible();

    // ── STEP 3c (NEO-852): card E's team gets short names, tried in the operator's order ──
    // The team is given three in Team Management: one that cannot fit, then two
    // that can, the longer of them first.
    const tileTitle = tidyTile(page, "Listing title");
    await expect(cardAttentionMark(page, NUM_E, cutShort)).toBeVisible();
    await page.goto("/admin/teams");
    await expectTeamsLoaded(page);
    await page.getByRole("textbox", { name: "Filter teams" }).fill(teamE.name);
    await expect(teamsCounter(page, "1 match")).toBeVisible();
    await page.getByRole("button", { name: teamE.name, exact: true }).click();
    // By role: the box sits inside its <label>, and a box mounted with a value
    // holds it as text, which getByLabel's exact match counts as label text.
    const shortNamesBox = page.getByRole("textbox", { name: "Short names for titles", exact: true });
    const shortNames = page.getByRole("list", { name: "Current short names", exact: true });
    const numberedShortNames = SHORT_NAMES.map((shortName, index) => `${index + 1}. ${shortName}`);
    await expect(shortNamesBox).toHaveValue("");
    await expect(shortNames).toHaveCount(0);
    // A name over the limit is refused under its own box, and only that box is
    // marked: Location and Name are fine.
    const saveTeam = page.getByRole("button", { name: "Save", exact: true });
    const tooLong = "A short name is 81 characters; the limit is 80.";
    const tooLongAlert = page.getByRole("alert").filter({ hasText: new RegExp(`^${escapeRe(tooLong)}$`) });
    expect(SHORT_NAME_TOO_LONG).toHaveLength(81);
    await shortNamesBox.fill(SHORT_NAME_TOO_LONG);
    await saveTeam.click();
    await expect(tooLongAlert).toBeVisible();
    await expect(shortNamesBox).toHaveAttribute("aria-invalid", "true");
    await expect(shortNamesBox).toHaveAccessibleDescription(tooLong);
    for (const name of ["Location", "Name"]) {
      const field = page.getByRole("textbox", { name, exact: true });
      await expect(field).toBeVisible();
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
    }
    await expectAccessible(page, { label: "Team Management, a short name refused for its length" });
    // Typing the real list in the same box clears the refusal, and it saves.
    await shortNamesBox.fill(SHORT_NAMES.join(", "));
    await expect(tooLongAlert).toHaveCount(0);
    await expect(shortNamesBox).not.toHaveAttribute("aria-invalid", "true");
    await saveTeam.click();
    await expect(page.getByText(`Saved ${teamE.name}.`, { exact: true })).toBeVisible();
    // Each chip leads with its visible ordinal (aria-hidden), in order.
    await expect(shortNames.getByRole("listitem")).toHaveText(numberedShortNames);
    // Checked while the list is filtered to this one team (GUIDE, axe cost).
    await expectAccessible(page, { label: "Team Management, a team with short names for titles" });
    // The order is the stored one: the address names the team, so a reload
    // reads it back from the server.
    await expect(page).toHaveURL(/[?&]team=/);
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: teamE.name })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(shortNamesBox).toHaveValue(SHORT_NAMES.join(", "));
    // Each chip leads with its visible ordinal (aria-hidden), in order.
    await expect(shortNames.getByRole("listitem")).toHaveText(numberedShortNames);
    // Back on the checklist: the save rewrote no title. Card E still reads as it
    // was stored, its team the one thing left out.
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await editCardButton(page, NUM_E).click();
    await expect(cardTitle).toHaveValue(titleE);
    await expect(leftOutPills).toHaveText([pillText(teamE.name)]);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // The Tidy Up walk shows the same title on card E, worth a check, until its
    // Listing title tile's own Regenerate: the first short name does not fit,
    // the second does (80) and is taken although the third is shorter, and
    // nothing is left out. The cards before it are skipped (a skip writes
    // nothing).
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set, variant: row }) });
    await skipUntil(page, tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #${NUM_E}, `) }));
    await expect(tileTitle.getByText(titleE, { exact: true })).toBeVisible();
    await expect(tileTitle).toHaveAccessibleDescription(/To check/);
    const tileLeftOutPills = tileTitle.getByRole("list", { name: "Left out to fit", exact: true });
    await expect(tileLeftOutPills.getByRole("listitem")).toHaveText([pillText(teamE.name)]);
    await tileTitle.getByRole("button", { name: "Regenerate card title", exact: true }).click();
    await expect(tileTitle.getByText(titleEShort, { exact: true })).toBeVisible();
    await expect(tileLeftOutPills).toHaveCount(0);
    await expect(tileTitle).not.toHaveAccessibleDescription(/To (check|fix)/);
    // NEO-1099: further on, the same walk stops on card R, whose title kept RC
    // and SP and lost its team.
    await skipUntil(page, tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #${NUM_R}, `) }));
    await expect(tileTitle.getByText(titleR, { exact: true })).toBeVisible();
    await expect(tileTitle).toHaveAccessibleDescription(/To check/);
    await expect(tileLeftOutPills.getByRole("listitem")).toHaveText([pillText(teamR.name)]);
    await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up walk, RC and SP kept and the team left out" });
    await saveForLater(page);
    // Stored: the drawer reads the same title, and the card's mark (if any)
    // no longer says it was cut short.
    await editCardButton(page, NUM_E).click();
    await expect(cardTitle).toHaveValue(titleEShort);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_E}` })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    await expect(cardAttentionMark(page, NUM_E, cutShort)).toHaveCount(0);

    // ── STEP 3d (NEO-713): card P, 82 without its type name, gives up only its plural ──
    // The fewest characters that fit, in the fewest changes: "Patches" ->
    // "Patch" (2, one change) beats "#" + a period or both periods (2, two
    // changes), so the "#" and both periods stay. Stored at creation; a trim
    // is never reported left out, and the level's chip names it in full.
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: PLURAL_INSERT,
    });
    await addBrettCard(page, NUM_P);
    await editCardButton(page, NUM_P).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleP);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_P}` })).toBeVisible();
    await expect(builtFrom.getByRole("listitem").filter({ hasText: PLURAL_INSERT })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 4: card C, under an insert whose name never fits ──
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: LONG_INSERT,
    });
    await addBrettCard(page, NUM_C);
    await editCardButton(page, NUM_C).click();
    await expect(cardTitle).toBeVisible();
    // Stored at creation: every cut made, still over 80, kept as it is (no
    // description word is cut to force a fit), and the drawer says so.
    await expect(cardTitle).toHaveValue(titleCOver);
    await expect(overCap).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer, title over 80 after every cut" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 4b (NEO-645): the walk's Listing title tile shortens the set name ──
    // Card C is pink (over the cap, and no team), the only card of this
    // checklist the pill counts. Its Listing title tile opens ready to edit.
    const setNameInTitles = page.getByRole("textbox", { name: "Value for Set name in titles" });
    const pill = page.getByRole("button", { name: "1 needs you, 1 to fix", exact: true });
    await expect(pill).toBeVisible();
    await pill.click();
    await expectTidyWalkOpen(page, { title: tidyUpName({ year: "2024", set, variant: LONG_INSERT }) });
    const walk = tidyWalk(page);
    const titleTile = tidyTile(page, "Listing title");
    const walkTitle = titleTile.getByRole("textbox", { name: `Card title for #${NUM_C}`, exact: true });
    const overLine = titleTile.getByText("Over the limit, so it opens ready to edit.", { exact: true });
    await expect(titleTile).toHaveAccessibleDescription(/To fix/);
    await expect(walkTitle).toHaveValue(titleCOver);
    await expect(titleTile.getByText(`${titleCOver.length}/80`, { exact: true })).toBeVisible();
    // NEO-606: the box is invalid to a screen reader, described by the line in
    // the error pink. NEO-712: the box keeps its ordinary edge; only the
    // characters past 80 are on pink.
    await expect(walkTitle).toHaveAttribute("aria-invalid", "true");
    await expect(walkTitle).toHaveAccessibleDescription("Over the limit, so it opens ready to edit.");
    await expectOverLimitTail(titleTile, walkTitle, overLine, titleCOver.slice(80));
    // NEO-712: over 80 the "Left out to fit" pills stay, each a button that
    // puts its piece back.
    const tileLeftOut = titleTile.getByRole("list", { name: "Left out to fit", exact: true });
    const tilePills = tileLeftOut.getByRole("listitem");
    const putBack = (item: string) => tileLeftOut.getByRole("button", { name: `Put back ${item}`, exact: true });
    await expect(tilePills).toHaveText([pillText(`#${NUM_C}`), pillText("George")]);
    await expect(putBack(`#${NUM_C}`)).toBeVisible();
    await expect(putBack("George")).toBeVisible();
    // Pink holds Save & next, and the footer says why.
    await expect(tidyFooterButton(page, "saveAndNext")).toBeDisabled();
    await expect(mustFixLine(page)).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a title over 80 after every cut" });

    // ── STEP 4a (NEO-712): put back what was cut, still over 80 ──
    // A description word cut by hand is listed, and its pill puts it back where
    // the generated title has it: the generated title exactly, the focus in the
    // box, the highlight on the same characters again.
    const handCut = titleCOver.replace(" Hologram", "");
    expect(handCut, "the hand cut leaves the title over 80").toHaveLength(84);
    await walkTitle.fill(handCut);
    await expect(tilePills).toHaveText([pillText("Hologram"), pillText(`#${NUM_C}`), pillText("George")]);
    await putBack("Hologram").click();
    await expect(walkTitle).toHaveValue(titleCOver);
    await expect(walkTitle).toBeFocused();
    await expect(tilePills).toHaveText([pillText(`#${NUM_C}`), pillText("George")]);
    await expectOverLimitTail(titleTile, walkTitle, overLine, titleCOver.slice(80));
    // By keyboard: the pills follow the box in the Tab order, and Enter on one
    // puts its piece back. "#C1" goes after the name, past 80, and the
    // highlight moves to the new tail.
    const withNumber = `${titleCOver} #${NUM_C}`;
    await walkTitle.press("Tab");
    await expect(putBack(`#${NUM_C}`)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(walkTitle).toHaveValue(withNumber);
    await expect(walkTitle).toBeFocused();
    await expect(titleTile.getByText(`${withNumber.length}/80`, { exact: true })).toBeVisible();
    await expectOverLimitTail(titleTile, walkTitle, overLine, withNumber.slice(80));
    await expect(overLimitTail(titleTile, titleCOver.slice(80))).toHaveCount(0);
    await expect(tilePills).toHaveText([pillText("George")]);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a piece put back past 80" });
    // Nothing was saved: Esc drops the draft and the tile shows the stored
    // title, then Edit title opens it again for the set name below.
    await walkTitle.press("Escape");
    await expect(walkTitle).toHaveCount(0);
    await expect(titleTile.getByText(titleCOver, { exact: true })).toBeVisible();
    await titleTile.getByRole("button", { name: "Edit title", exact: true }).click();
    await expect(walkTitle).toHaveValue(titleCOver);

    // "Shorten the set name for every card": the title box follows the name
    // typed, and the save writes it to this checklist's row.
    await titleTile.getByRole("button", { name: "Shorten the set name for every card", exact: true }).click();
    const setNameBox = titleTile.getByRole("textbox", { name: "Set name in titles", exact: true });
    await expect(setNameBox).toBeFocused();
    await setNameBox.fill(box);
    await expect(walkTitle).toHaveValue(titleCBox);
    await expect(walkTitle).not.toHaveAttribute("aria-invalid", "true");
    await titleTile.getByRole("button", { name: "Save and apply to all 1 card", exact: true }).click();
    await expect(titleTile.getByRole("status").filter({ hasText: /^Set name saved\./ })).toBeVisible();
    // The open card is retitled at once: no longer pink, shown as text, the
    // editor closed.
    await expect(titleTile.getByText(titleCBox, { exact: true })).toBeVisible();
    await expect(pinkTile(page, "Listing title")).toHaveCount(0);
    await expect(walkTitle).toHaveCount(0);
    await expect(titleTile.getByRole("button", { name: "Edit title", exact: true })).toBeVisible();
    // It fits only because the set name was shortened, with nothing left out: a
    // purple note on a plain tile, never the blue "cut short" check.
    const shortenedNote = titleTile.getByRole("note").filter({ hasText: /^Set name shortened to fit\.$/ });
    await expect(shortenedNote).toBeVisible();
    await expect(titleTile).not.toHaveAccessibleDescription(/To (check|fix)/);
    // Nothing was left out, so no "Left out to fit" list (NEO-665: nothing to
    // name means nothing shows).
    await expect(titleTile.getByRole("list", { name: "Left out to fit" })).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a title that fits on the shortened set name" });

    // ── STEP 4c (NEO-712): a put-back is a draft; only Enter saves it ──
    // "#C1" cut by hand and kept with Enter: the shown title is the stored one,
    // and its pill names the number.
    const editTitle = titleTile.getByRole("button", { name: "Edit title", exact: true });
    const boxCut = titleCBox.replace(` #${NUM_C}`, "");
    await editTitle.click();
    await expect(walkTitle).toBeFocused();
    await walkTitle.fill(boxCut);
    await walkTitle.press("Enter");
    await expect(walkTitle).toHaveCount(0);
    await expect(titleTile.getByText(boxCut, { exact: true })).toBeVisible();
    await expect(tilePills).toHaveText([pillText(`#${NUM_C}`)]);
    // The pill opens the closed editor with the number back where the generated
    // title has it, the focus in the box, and saves nothing: Esc drops the
    // draft and the stored title is still the one without the number.
    await putBack(`#${NUM_C}`).click();
    await expect(walkTitle).toHaveValue(titleCBox);
    await expect(walkTitle).toBeFocused();
    await expect(walkTitle).not.toHaveAttribute("aria-invalid", "true");
    await expect(tileLeftOut).toHaveCount(0);
    await walkTitle.press("Escape");
    await expect(walkTitle).toHaveCount(0);
    await expect(titleTile.getByText(boxCut, { exact: true })).toBeVisible();
    await expect(tilePills).toHaveText([pillText(`#${NUM_C}`)]);
    // By keyboard in the open editor (Tab from the box to the pill, Enter),
    // then Enter in the box saves the generated title again.
    await editTitle.click();
    await expect(walkTitle).toHaveValue(boxCut);
    await expect(walkTitle).toBeFocused();
    await walkTitle.press("Tab");
    await expect(putBack(`#${NUM_C}`)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(walkTitle).toHaveValue(titleCBox);
    await expect(walkTitle).toBeFocused();
    await walkTitle.press("Enter");
    await expect(walkTitle).toHaveCount(0);
    await expect(titleTile.getByText(titleCBox, { exact: true })).toBeVisible();
    await expect(tileLeftOut).toHaveCount(0);
    await expect(shortenedNote).toBeVisible();

    // The card has no team: say so, and the card is done. The answer
    // regenerates the title (NEO-645 C7), which keeps the row's new set name.
    await answerPinkTeamTiles(page, { noTeam: "noTeamOnCard" });
    await expect(titleTile.getByText(titleCBox, { exact: true })).toBeVisible();
    await expect(shortenedNote).toBeVisible();
    await saveAndNext(page);
    await expect(walk.getByText("All tidy. Nothing on this checklist needs you.", { exact: true })).toBeVisible();
    await finishTidyWalk(page);
    await expect(editCardButton(page, NUM_C)).toBeVisible();
    await expect(pill).toHaveCount(0);

    // ── STEP 5: the tile wrote the row's "Set name in titles" ──
    await expect(page.getByRole("heading", { name: `Attributes for ${LONG_INSERT}` })).toBeVisible();
    await openAttributesPanel(page);
    await expect(setNameInTitles).toHaveValue(box);
    // The placeholder is still the description this row's cards get without one.
    await expect(setNameInTitles).toHaveAttribute("placeholder", `2024 Topps ${set} ${LONG_INSERT}`);
    await expectAccessible(page, { label: "Set attributes panel, Set name in titles row" });

    // ── STEP 6: card C's stored title takes it verbatim ──
    // THE FEATURE: the box text opens the title as typed (a prepended year or
    // maker would read "2024 Topps 2024 Topps …"), and the card's own tokens
    // follow in full. The chips are a live read of the card's facts.
    await editCardButton(page, NUM_C).click();
    await expect(cardTitle).toHaveValue(titleCBox);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: box })).toBeVisible();
    await expect(overCap).toHaveCount(0);
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, title from Set name in titles" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // ── STEP 6b (NEO-637): the box reaches only a title that left something out ──
    // Back on the Rw row, give it a box of its own, then add two cards under it.
    // The insert reads the box through the same rule as Regenerate and the wizard.
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: row,
    });
    await expect(page.getByRole("heading", { name: `Attributes for ${row}` })).toBeVisible();
    await openAttributesPanel(page);
    await expect(setNameInTitles).toHaveValue("");
    await expect(setNameInTitles).toHaveAttribute("placeholder", description);
    await setNameInTitles.fill(rwBox);
    await setNameInTitles.press("Enter");
    await expect(page.getByText(/Saved Set name in titles/)).toBeVisible();
    await expect(setNameInTitles).toHaveValue(rwBox);
    // The save and the card writes below go from this tab in order, so the
    // cards are inserted with the box already stored.
    await addBrettCard(page, NUM_F);
    await addBrettCard(page, numG);
    // Card F gives up only its type name, though its "#" alone would have made
    // room for it (NEO-1099: filler never costs). A type name is no loss, so no
    // pills and no box: the builder's own description opens it.
    await editCardButton(page, NUM_F).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleF);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${NUM_F}` })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // Card G would leave its number out (a pill), so the box opens it and the
    // number is back: nothing is reported left out.
    await editCardButton(page, numG).click();
    await expect(cardTitle).toBeVisible();
    await expect(cardTitle).toHaveValue(titleG);
    await expect(builtFrom.getByRole("listitem").filter({ hasText: rwBox })).toBeVisible();
    await expect(leftOut).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a title that left something out takes the row's box" });
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // Card G fits on the box with nothing left out: its mark (it has no team, so
    // it has one) never says "cut short"; card B's, its number left out, does.
    await expect(cardAttentionMark(page, numB, cutShort)).toBeVisible();
    await expect(cardAttentionMark(page, numG)).toBeVisible();
    await expect(cardAttentionMark(page, numG, cutShort)).toHaveCount(0);

    // ── STEP 7: the collector's search reads the description ──
    // Card B's title dropped its number; its description keeps it.
    await goViaShell(page, isMobile, "Collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const find = page.getByRole("search").getByRole("textbox", { name: "Find a card" });
    await find.fill(searchToken);
    const search = page.getByRole("search");
    await expect(search.getByRole("status")).toHaveText("1 card matches. Enter opens them all in Checklists.");
    const hit = search.getByRole("button", {
      name: new RegExp(`^${escapeRe(PLAYER)}, .*, #${escapeRe(numB)}\\. Show it in Checklists$`),
    });
    await expect(hit).toBeVisible();
    await expectAccessible(page, { label: "My Cards, a card found by a word only its description holds" });

    // The hit opens the card in Checklists; Back returns to the search.
    await hit.click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    // The card's own checklist, named "<season> <set> <row>".
    await expect(page.getByRole("region", { name: `2024 ${set} ${row}` })).toBeVisible();
    await expect(find).toBeHidden();
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]tab=checklists/);
    await expect(find).toBeVisible();
  },
);
