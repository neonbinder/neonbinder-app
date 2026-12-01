// R1 - ONE feature (NEO-711): in the Tidy Up walk, a card whose listing title
// had to give up its whole team (cut step 14) shows "Drop Team when necessary
// (N cards)" on its Listing title tile, and one that gave up its number (step
// 15) shows "Drop Number when necessary (N cards)". Each is a toggle held only
// while the walk is open: on, the walk stops waiting on the cards cut for that
// reason alone (a card that lost both leaves only with both on); off, they come
// back. No title is rewritten, nothing is stored, and the checklist's pill does
// not move.
//
// The operator meets it like this, on four blue cards (T1, T2 lost only their
// team; N1 only its number; B both):
//   1. The pill ("4 need you") opens the walk on T1. Its tile is "To check" and
//      shows only "Drop Team when necessary (2 cards)", not pressed.
//   2. Pressing it: pressed, same count (on, N = the cards it is releasing), the
//      open card stays (same address, same title text) and its tile turns
//      plain; the pill still says 4.
//   3. Save & next skips the released T2 and lands on B (the bar: 1 of 3, where
//      T2 still waiting would read 1 of 4). B shows both toggles: Team pressed
//      "(2 cards)", Number "(2 cards)" (N1 and B, with Team on). Back returns to
//      T1 with Drop Team still pressed; Forward to B.
//   4. Drop Number by keyboard (Space): B leaves too (bar 1 of 1), Team reads
//      "(3 cards)", Number "(2 cards)".
//   5. Drop Team off by keyboard (Enter): T2 and B come back (bar 1 of 3, B's
//      tile "To check" again), Team "(3 cards)" not pressed, Number "(1 card)".
//      Save & next goes to T2 (back in the walk), then past the still-released
//      N1 to the end screen.
//   6. Done, then the pill again: a new walk starts with both toggles off and
//      the counts as at the start (T1: Team "(2 cards)"; B: Team "(2 cards)",
//      Number "(1 card)"). Save for later closes it.
//
// R2 - every chip is asserted by its WHOLE accessible name (count and plural
// included) and its pressed state, so a wrong count rule (D7), a missing chip
// or one shown for the wrong step fails by name. A release that did not happen
// fails on the bar's percent and on where Save & next lands (T2 instead of B,
// N1 instead of the end screen); a release that rewrote anything fails on the
// tile's title text and the unchanged pill; a toggle that was stored fails
// after the reopen.
//
// R3 - `card-title-level-type-name-cut-quietly-tidy-up-cuts-are-a-listing-title-check`
// owns the blue cut-short tile itself; `card-title-cut-order-and-set-name-in-titles-from-the-listing-title-tile`
// owns the cut order. This spec owns the two toggles.
//
// Desktop and mobile - the walk renders the same tile and controls with the
// same names at phone width; nothing branches.
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `tdn<token>` (SET-REGISTRY.md,
// prefix `tdn`) under the REAL Baseball › 2024 › Topps, `Insert` › `Wide`, no
// marketplace id anywhere beneath it. Four hand-added cards, each with a card
// name and NO player (so no career gap, no player lookup) and a team minted in
// the New team dialog with no Location (it can only go whole). The walk writes
// nothing (Save & next on a blue card writes no title). Nothing is deleted.
//
// Fixture arithmetic - exact on every runner (computed with `assessListingTitle`).
// The token is padded to 12 characters, so every name below has a fixed length:
//   description "2024 Topps <set 15> Wide" = 31; the type name " Insert" (7)
//               and the sport " Baseball" (9) are the quiet cuts 7 and 9.
//   T1/T2  31 + 7 + " <name 24>" 25 + " #1" 3 + " <team 24>" 25 + 9 = 100. The
//          type name (93), the sport (84), the "#" trim (83) do not fit; the
//          team (step 14) does (59). The refill: the team (84) no, the sport
//          and the type name yes: 75. Steps out: 14.
//   N1     31 + 7 + 25 + " #<number 26>" 28 + " <team 14>" 15 + 9 = 115. The
//          type name, the sport, the team (84, 83 trimmed), then the number:
//          56. The refill: the number (84, bare 83) no, the team (71) and the
//          sport (80) yes, the type name (87) no: 80. Steps out: 15.
//   B      the same with a 24-character team: 125. Both the team and the number
//          go and neither fits back (the number 84 / bare 83, the team 81): 72
//          with the type name and the sport. Steps out: 14 and 15.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, createTeamInCardForm } from "../../support/cards";
import {
  expectCardSettled,
  expectCardsNeedingYou,
  expectWalkProgress,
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

const ROW = "Wide";

test(
  "Tidy Up - Drop Team and Drop Number when necessary release the cards whose title lost only that, while the walk is open, and toggling off brings them back",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    // One token length on every runner, so the title arithmetic above is exact.
    const token = env.ATTEMPT_TOKEN.padEnd(12, "x");
    const set = `tdn${token}`;
    const description = `2024 Topps ${set} ${ROW}`;
    const long = (prefix: string) => `${prefix}${token}`.padEnd(24, "x");
    const t1 = { number: "1", name: long("Ka"), team: long("Ta") };
    const t2 = { number: "2", name: long("Kb"), team: long("Tb") };
    const b = { number: `B${token}`.padEnd(26, "0"), name: long("Kd"), team: long("Td") };
    const n1 = { number: `N${token}`.padEnd(26, "0"), name: long("Kc"), team: `Tc${token}` };
    const titleT1 = `${description} Insert ${t1.name} #1 Baseball`;
    const titleB = `${description} Insert ${b.name} Baseball`;
    expect([set.length, description.length, n1.team.length, b.number.length]).toEqual([15, 31, 14, 26]);
    expect([titleT1.length, titleB.length]).toEqual([75, 72]);

    const walk = tidyWalk(page);
    const titleTile = tidyTile(page, "Listing title");
    const face = (number: string) => walk.getByRole("img", { name: new RegExp(`^Card #${escapeRe(number)}, `) });
    // The two toggles, found by the words they always start with; each assert
    // pins the whole name (the count) and the pressed state.
    const dropTeam = titleTile.getByRole("button", { name: /^Drop Team when necessary/ });
    const dropNumber = titleTile.getByRole("button", { name: /^Drop Number when necessary/ });
    const expectChip = async (chip: typeof dropTeam, name: string, pressed: boolean) => {
      await expect(chip).toHaveAccessibleName(name);
      await expect(chip).toHaveAttribute("aria-pressed", String(pressed));
    };
    const toCheck = async () => expect(titleTile).toHaveAccessibleDescription("To check");
    const plain = async () => expect(titleTile).not.toHaveAccessibleDescription(/To (check|fix)/);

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
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set, variant: ROW }) });
    await expect(face("1")).toBeVisible();
    await toCheck();
    await expect(titleTile.getByText(titleT1, { exact: true })).toBeVisible();
    // The chip waits for the walk's one-off answer about why the card was cut.
    await expectChip(dropTeam, "Drop Team when necessary (2 cards)", false);
    await expect(dropNumber).toHaveCount(0);
    await expectWalkProgress(page, 0, 4);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Drop Team when necessary off" });

    // ── 2: Drop Team on: T1 stays on screen, plain; nothing rewritten ──
    const atT1 = page.url();
    await dropTeam.click();
    await expectChip(dropTeam, "Drop Team when necessary (2 cards)", true);
    await plain();
    await expect(face("1")).toBeVisible();
    await expect(page).toHaveURL(atT1);
    await expect(titleTile.getByText(titleT1, { exact: true })).toBeVisible();
    await expect(dropNumber).toHaveCount(0);
    // The checklist's pill reads the stored cards: unchanged.
    await expectCardsNeedingYou(page, 4);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Drop Team when necessary on" });

    // ── 3: Save & next skips the released T2 and lands on B, which lost both ──
    await saveAndNext(page);
    await expect(face(b.number)).toBeVisible();
    await expect(face("2")).toHaveCount(0);
    // T1 passed; B and N1 still planned (T2 released): 1 of 3.
    await expectWalkProgress(page, 1, 3);
    await toCheck();
    await expect(titleTile.getByText(titleB, { exact: true })).toBeVisible();
    await expectChip(dropTeam, "Drop Team when necessary (2 cards)", true);
    await expectChip(dropNumber, "Drop Number when necessary (2 cards)", false);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, both drop toggles on a card that lost both" });

    // Back is the previous card, the toggle still held; Forward is B again.
    await page.goBack();
    await expect(face("1")).toBeVisible();
    await expectCardSettled(page);
    await expectChip(dropTeam, "Drop Team when necessary (2 cards)", true);
    await page.goForward();
    await expect(face(b.number)).toBeVisible();
    await expectCardSettled(page);

    // ── 4: Drop Number on (Space): B leaves too ──
    const atB = page.url();
    await dropNumber.focus();
    await page.keyboard.press("Space");
    await expectChip(dropNumber, "Drop Number when necessary (2 cards)", true);
    await expectChip(dropTeam, "Drop Team when necessary (3 cards)", true);
    await plain();
    await expect(face(b.number)).toBeVisible();
    await expect(page).toHaveURL(atB);
    // Every card but the one passed is released: 1 of 1.
    await expectWalkProgress(page, 1, 1);

    // ── 5: Drop Team off (Enter): T1, T2 and B wait again ──
    await dropTeam.focus();
    await page.keyboard.press("Enter");
    await expectChip(dropTeam, "Drop Team when necessary (3 cards)", false);
    await expectChip(dropNumber, "Drop Number when necessary (1 card)", true);
    await toCheck();
    await expect(face(b.number)).toBeVisible();
    await expect(page).toHaveURL(atB);
    // T1 passed; T2 and B planned again (N1 still released): 1 of 3.
    await expectWalkProgress(page, 1, 3);
    await expectCardsNeedingYou(page, 4);
    // Save & next goes back to T2 ...
    await saveAndNext(page);
    await expect(face("2")).toBeVisible();
    await expectWalkProgress(page, 2, 3);
    await expectChip(dropTeam, "Drop Team when necessary (3 cards)", false);
    await expect(dropNumber).toHaveCount(0);
    // ... and past the still-released N1 to the end screen.
    await saveAndNext(page);
    await expect(tidyFooterButton(page, "done")).toBeVisible();
    await expect(face(n1.number)).toHaveCount(0);
    await finishTidyWalk(page);

    // ── 6: a new walk starts with both off; nothing was stored ──
    await expectCardsNeedingYou(page, 4);
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set, variant: ROW }) });
    await expect(face("1")).toBeVisible();
    await toCheck();
    await expectChip(dropTeam, "Drop Team when necessary (2 cards)", false);
    await expectWalkProgress(page, 0, 4);
    await skipCard(page);
    await expect(face("2")).toBeVisible();
    await skipCard(page);
    await expect(face(b.number)).toBeVisible();
    await expectChip(dropTeam, "Drop Team when necessary (2 cards)", false);
    await expectChip(dropNumber, "Drop Number when necessary (1 card)", false);
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("4 need you");
  },
);
