// R1 - ONE feature (NEO-711): a checklist's two stored title settings, "Drop
// Team when necessary" and "Drop Number when necessary". A card whose listing
// title had to give up its whole team (cut step 19) shows the Team chip on its
// Tidy Up Listing title tile, one that gave up its number (step 20) the Number
// chip, each pressed when the checklist row holds the setting on. Pressing a
// chip writes the row: the cards cut for that reason alone stop waiting (a card
// that lost both leaves only with both on), live, in the walk and on the
// checklist's pill; the open card stays. The setting survives a reload, the
// Attributes panel shows it in a "Titles" cell of the same name, and turning it
// off there brings the warnings back. No title is rewritten.
//
// The operator meets it like this, on four blue cards (T1, T2 lost only their
// team; N1 only its number; B both):
//   1. The pill ("4 need you") opens the walk on T1. Its tile is "To check" and
//      shows only "Drop Team when necessary", not pressed.
//   2. Pressing it: pressed, the tile's status line says "Saved Drop Team when
//      necessary", the open card stays (same address, same title text) and its
//      tile turns plain; the pill drops to 2 (B and N1 wait).
//   3. Save & next skips the released T2 and lands on B (the bar: 1 of 3, where
//      T2 still waiting would read 1 of 4). B shows both chips, Team pressed,
//      Number not. Back returns to T1 with Team still pressed; Forward to B.
//   4. Drop Number by keyboard (Space): B leaves too (bar 1 of 1) and every card
//      is released, so the pill goes.
//   5. Drop Team off by keyboard (Enter): T1, T2 and B wait again (bar 1 of 3,
//      B's tile "To check"), the pill reads 3. Save & next goes to T2 (back in
//      the walk), then past the still-released N1 to the end screen.
//   6. Reload: the pill still reads 3. The walk reopens on T1 (Team chip off);
//      on B the Number chip is still pressed. Save for later closes it.
//   7. The Attributes panel: "Set feature Drop Number when necessary" holds its
//      button pressed, the Team cell's not. Pressing Number there clears it
//      ("Cleared Drop Number when necessary") and the pill is back to 4.
//
// R2 - every chip and cell button is asserted by its WHOLE accessible name and
// its pressed state, so a missing chip or one shown for the wrong step fails by
// name. A release that did not happen fails on the tile's level, the pill's
// count, the bar's percent and on where Save & next lands (T2 instead of B, N1
// instead of the end screen); a release that rewrote anything fails on the
// tile's title text. A setting held only in the page (not stored) fails after
// the reload (the pill back at 4, the Number chip off) and in the panel; a
// panel that writes nothing fails on the pill staying at 3.
//
// R3 - `card-title-level-type-name-cut-quietly-tidy-up-cuts-are-a-listing-title-check`
// owns the blue cut-short tile itself; `card-title-cut-order-and-set-name-in-titles-from-the-listing-title-tile`
// owns the cut order. This spec owns the two settings.
//
// Desktop and mobile - the walk and the Attributes panel render the same
// controls with the same names at phone width; nothing branches.
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `tdn<token>` (SET-REGISTRY.md,
// prefix `tdn`) under the REAL Baseball › 2024 › Topps, `Insert` › `Wide`, no
// marketplace id anywhere beneath it. Four hand-added cards, each with a card
// name and NO player (so no career gap, no player lookup) and a team minted in
// the New team dialog with no Location (it can only go whole). The settings are
// written to this attempt's own Wide row, and both end off (R7). The walk
// writes no card (Save & next on a blue card writes no title). Nothing is
// deleted.
//
// Fixture arithmetic - exact on every runner (computed with `assessListingTitle`).
// The token is padded to 12 characters, so every name below has a fixed length.
// Before every step the small trims are tried (here only the "#", which never
// fits on its own); they are not steps.
// NEO-831: a card's sticker caption keeps the row and the card name at least
// ("Wide <name>"), and over 20 it is pink and holds Save & next, so the card
// names are 15 characters (the caption 20: blue, a note on its field only,
// never a walk stop) and the set name takes the 9 characters they gave up.
//   description "2024 Topps <set 24> Wide" = 40; the type name " Insert" (7)
//               and the sport " Baseball" (9) are the quiet cuts 7 and 9.
//   T1/T2  40 + 7 + " <name 15>" 16 + " #1" 3 + " <team 24>" 25 + 9 = 100. The
//          type name (93), the sport (84), the "#" trim (83) do not fit; the
//          team (step 19) does (59). The refill: the team (84) no, the sport
//          and the type name yes: 75. Steps out: 19. A card with a team and no
//          player is born a Team Card (NEO-915): its TC chip is the first thing
//          cut and the last put back, and it fits: 78.
//   N1     40 + 7 + 16 + " #<number 26>" 28 + " <team 14>" 15 + 9 = 115. The
//          type name, the sport, the team (84, 83 trimmed), then the number:
//          56. The refill: the number (84, bare 83) no, the team (71) and the
//          sport (80) yes, the type name (87) no: 80, and TC has no room (a
//          chip left out is no step and no reason to check). Steps out: 20.
//   B      the same with a 24-character team: 125. Both the team and the number
//          go and neither fits back (the number 84 / bare 83, the team 81): 72
//          with the type name and the sport, 75 with TC. Steps out: 19 and 20.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe, openAttributesPanel, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, createTeamInCardForm } from "../../support/cards";
import {
  expectCardSettled,
  expectCardsNeedingYou,
  expectWalkLeft,
  finishTidyWalk,
  needsYouPill,
  openTidyWalk,
  saveAndNext,
  saveForLater,
  skipCard,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";
import type { Locator } from "@playwright/test";

const ROW = "Wide";
const DROP_TEAM = "Drop Team when necessary";
const DROP_NUMBER = "Drop Number when necessary";

test(
  "Tidy Up - Drop Team and Drop Number when necessary are the checklist's stored settings: a chip press releases the cards whose title lost only that, a reload keeps it, and turning it off in the Attributes panel brings the warnings back",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    // One token length on every runner, so the title arithmetic above is exact.
    const token = env.ATTEMPT_TOKEN.padEnd(12, "x");
    const set = `tdn${token}`.padEnd(24, "x");
    const description = `2024 Topps ${set} ${ROW}`;
    const long = (prefix: string) => `${prefix}${token}`.padEnd(24, "x");
    // NEO-831: 15, so the caption "Wide <name>" is 20 (blue), never over 20 (pink).
    const named = (prefix: string) => `${prefix}${token}`.padEnd(15, "x");
    const t1 = { number: "1", name: named("Ka"), team: long("Ta") };
    const t2 = { number: "2", name: named("Kb"), team: long("Tb") };
    const b = { number: `B${token}`.padEnd(26, "0"), name: named("Kd"), team: long("Td") };
    const n1 = { number: `N${token}`.padEnd(26, "0"), name: named("Kc"), team: `Tc${token}` };
    // A card with a team and no player is born a Team Card, so its title closes with that chip (NEO-915).
    const titleT1 = `${description} Insert ${t1.name} #1 Baseball TC`;
    const titleB = `${description} Insert ${b.name} Baseball TC`;
    expect([set.length, description.length, t1.name.length, n1.team.length, b.number.length]).toEqual([24, 40, 15, 14, 26]);
    expect([titleT1.length, titleB.length]).toEqual([78, 75]);
    const walkName = tidyUpName({ year: "2024", set, variant: ROW });

    const walk = tidyWalk(page);
    const titleTile = tidyTile(page, "Listing title");
    const face = (number: string) => walk.getByRole("img", { name: new RegExp(`^Card #${escapeRe(number)}, `) });
    // The walk's two chips, scoped to the Listing title tile (the Attributes
    // panel's cells carry the same names); each assert pins the pressed state.
    const dropTeam = titleTile.getByRole("button", { name: DROP_TEAM, exact: true });
    const dropNumber = titleTile.getByRole("button", { name: DROP_NUMBER, exact: true });
    const expectPressed = async (chip: Locator, pressed: boolean) => {
      await expect(chip).toBeVisible();
      await expect(chip).toHaveAttribute("aria-pressed", String(pressed));
    };
    const toCheck = async () => expect(titleTile).toHaveAccessibleDescription("To check");
    const plain = async () => expect(titleTile).not.toHaveAccessibleDescription(/To (check|fix)/);
    // The tile's own status line says what a chip press saved.
    const said = (line: string) => titleTile.getByRole("status").filter({ hasText: new RegExp(`^${escapeRe(line)}$`) });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // R9: Baseball > 2024 > Topps > tdn… > Insert > Wide, checklist open.
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set, variantType: "Insert", variant: ROW });
    for (const card of [t1, t2, b, n1]) {
      await addCardViaForm(page, {
        cardNumber: card.number,
        playerName: card.name,
        beforeSubmit: () => createTeamInCardForm(page, card.team),
      });
    }
    // Four blue cards (cut short), nothing pink.
    await expect(needsYouPill(page)).toHaveAccessibleName("4 need you");

    // ── 1: T1 lost only its team ──
    await openTidyWalk(page, { title: walkName });
    await expect(face("1")).toBeVisible();
    await toCheck();
    await expect(titleTile.getByText(titleT1, { exact: true })).toBeVisible();
    await expectPressed(dropTeam, false);
    await expect(dropNumber).toHaveCount(0);
    await expectWalkLeft(page, 4, 4);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Drop Team when necessary off" });

    // ── 2: Drop Team on: T1 stays on screen, plain; nothing rewritten ──
    const atT1 = page.url();
    await dropTeam.click();
    await expect(said(`Saved ${DROP_TEAM}`)).toBeVisible();
    await expectPressed(dropTeam, true);
    await plain();
    await expect(face("1")).toBeVisible();
    await expect(page).toHaveURL(atT1);
    await expect(titleTile.getByText(titleT1, { exact: true })).toBeVisible();
    await expect(dropNumber).toHaveCount(0);
    // The checklist's pill reads the stored setting live: only B and N1 wait.
    await expect(needsYouPill(page)).toHaveAccessibleName("2 need you");
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Drop Team when necessary on" });

    // ── 3: Save & next skips the released T2 and lands on B, which lost both ──
    await saveAndNext(page);
    await expect(face(b.number)).toBeVisible();
    await expect(face("2")).toHaveCount(0);
    // T1 passed; B and N1 still to do (T2 released): 2 left of the 4 counted at the start.
    await expectWalkLeft(page, 2, 4);
    await toCheck();
    await expect(titleTile.getByText(titleB, { exact: true })).toBeVisible();
    await expectPressed(dropTeam, true);
    await expectPressed(dropNumber, false);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, both drop chips on a card that lost both" });

    // Back is the previous card, the setting still on; Forward is B again.
    await page.goBack();
    await expect(face("1")).toBeVisible();
    await expectCardSettled(page);
    await expectPressed(dropTeam, true);
    await page.goForward();
    await expect(face(b.number)).toBeVisible();
    await expectCardSettled(page);

    // ── 4: Drop Number on (Space): B leaves too, and so does every card ──
    const atB = page.url();
    await dropNumber.focus();
    await page.keyboard.press("Space");
    await expect(said(`Saved ${DROP_NUMBER}`)).toBeVisible();
    await expectPressed(dropNumber, true);
    await expectPressed(dropTeam, true);
    await plain();
    await expect(face(b.number)).toBeVisible();
    await expect(page).toHaveURL(atB);
    // Every card but the one passed is released: nothing left of the 4, and no pill.
    await expectWalkLeft(page, 0, 4);
    await expect(needsYouPill(page)).toHaveCount(0);

    // ── 5: Drop Team off (Enter): T1, T2 and B wait again ──
    await dropTeam.focus();
    await page.keyboard.press("Enter");
    await expect(said(`Cleared ${DROP_TEAM}`)).toBeVisible();
    await expectPressed(dropTeam, false);
    await expectPressed(dropNumber, true);
    await toCheck();
    await expect(face(b.number)).toBeVisible();
    await expect(page).toHaveURL(atB);
    // T1 passed; T2 and B to do again (N1 still released): 2 left of the 4.
    await expectWalkLeft(page, 2, 4);
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you");
    // Save & next goes back to T2 ...
    await saveAndNext(page);
    await expect(face("2")).toBeVisible();
    await expectWalkLeft(page, 1, 4);
    await expectPressed(dropTeam, false);
    await expect(dropNumber).toHaveCount(0);
    // ... and past the still-released N1 to the end screen.
    await saveAndNext(page);
    await expect(tidyFooterButton(page, "done")).toBeVisible();
    await expect(face(n1.number)).toHaveCount(0);
    await finishTidyWalk(page);

    // ── 6: a reload keeps the setting: Drop Number is still on ──
    await expectCardsNeedingYou(page, 3);
    await page.reload();
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you", { timeout: LAUNCH_GATE });
    await openTidyWalk(page, { title: walkName });
    await expect(face("1")).toBeVisible();
    await toCheck();
    await expectPressed(dropTeam, false);
    await skipCard(page);
    await expect(face("2")).toBeVisible();
    await skipCard(page);
    await expect(face(b.number)).toBeVisible();
    await expectPressed(dropTeam, false);
    await expectPressed(dropNumber, true);
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you");

    // ── 7: the Attributes panel holds the same setting; off there, the warnings are back ──
    await openAttributesPanel(page);
    const cell = (which: string) => page.getByLabel(`Set feature ${which}`, { exact: true });
    const cellButton = (which: string) => cell(which).getByRole("button", { name: which, exact: true });
    await expect(cell(DROP_TEAM).getByText("Titles", { exact: true })).toBeVisible();
    await expect(cell(DROP_NUMBER).getByText("Titles", { exact: true })).toBeVisible();
    await expectPressed(cellButton(DROP_TEAM), false);
    await expectPressed(cellButton(DROP_NUMBER), true);
    await expectAccessible(page, { label: "Set attributes panel, Drop Number when necessary on" });
    await cellButton(DROP_NUMBER).click();
    await expect(page.getByText(`Cleared ${DROP_NUMBER}`, { exact: true })).toBeVisible();
    await expectPressed(cellButton(DROP_NUMBER), false);
    await expect(needsYouPill(page)).toHaveAccessibleName("4 need you");
  },
);
