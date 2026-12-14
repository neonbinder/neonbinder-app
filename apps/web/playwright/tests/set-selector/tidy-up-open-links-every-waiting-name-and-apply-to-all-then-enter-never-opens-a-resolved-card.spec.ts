// NEO-694 (R1): when Tidy Up opens it links every waiting name a lone player answers to, on every
// card at once, so a card whose names all link is out of the walk before the walk reaches it; and
// Enter never opens a card that an answer just resolved, whether "Apply to all" wrote it or the
// answer made its name a lone match.
//
// Jason's case: he linked a name on one card, pressed "Apply to all", then Enter, and the other
// card printing that name opened already fully resolved. "It must never open." Save & next moves at
// once; when the next card may still be resolving (an Apply to all is writing it, or its waiting
// names have not been checked since the walk's last write) the walk shows a skeleton in place of
// the card, with nothing that names it, and if the card resolves the walk silently replaces it
// with the next one (a history replace, so Back never lands on it). The skeleton itself has no
// role or name to assert on (it is aria-busy and says nothing), so the spec proves the outcome:
// a resolved card's `#N · name` header never shows, and Back steps over it.
//
// The operator meets it like this:
//   1. The commit opens the walk; nobody answers to any name yet, so all seven cards wait. Save
//      for later.
//   2. In Player Management a player is added by hand with an alias that only card #5 prints (a
//      lone alias match, NEO-680). Nothing outside the walk links it: the pill still counts seven.
//   3. The pill reopens the walk. #5 is linked as the walk opens, before the walk reaches it: the
//      pill counts six while card #1 is open.
//   4. On #1, "Add as new player" for the shared name, "Apply to all" (reaching #2 and #3), and
//      Enter once focus is back on Save & next, with no wait on the count. The walk lands on #4;
//      #2 and #3 never open.
//   5. On #4, "Add as new player" for its name and Enter at once, no Apply to all: #6 prints the
//      same name, now a lone match, so the walk checks it and it drops out; the walk lands on #7,
//      the one card still pink, and #6 never opens.
//   6. The browser's Back walks back to #4 (never #6), and again to #1 (never #2 or #3): the
//      silent steps off resolved cards are replaces. Save for later leaves one card (#7)
//      needing a person.
//
// FIXTURE (SET-REGISTRY.md, the `tpo`/`tpp` prefixes; R7a): a per-attempt sport `tpo<token>` with
// year 2026, brand Topps and ONE set `tpp<token>` with `Insert` › `Base`, all hand-made with no
// marketplace id anywhere, so the Sync is checklist-only (a pasted seven-row checklist is the one
// source: no Match Cards, no BSC) and nothing is looked up on Wikidata (a hand-made sport has no
// mapping). Every team cell reads "No Team" (a claim of none), so a linked name leaves nothing
// pink or blue on its card. The player `Pat Tpo<token>` (alias `Yax Tpo<token>`) is added by hand
// in that sport. Minted names are per attempt, so the spec is not fresh-only. Nothing is deleted.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, expectPlayersLoaded } from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  createPlayerOnOpenRow,
  expectWalkLeft,
  needsYouPill,
  openTidyWalk,
  pinkTile,
  saveForLater,
  settleWalkAfterCommit,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";

test(
  "Tidy Up — opening the walk links every waiting name a lone player answers to, and Enter never opens a card an answer just resolved",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `tpo${T}`;
    const SET = `tpp${T}`;
    const SHARED = `Xan Tpo${T}`;
    const SECOND = `Wes Tpo${T}`;
    const STAYS = `Zed Tpo${T}`;
    const PLAYER = `Pat Tpo${T}`;
    const ALIAS = `Yax Tpo${T}`;
    const title = tidyUpName({ year: YEAR, set: SET });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf and its seven-row checklist ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const checklist =
      `number,player,team\n` +
      `1,${SHARED},No Team\n2,${SHARED},No Team\n3,${SHARED},No Team\n` +
      `4,${SECOND},No Team\n5,${ALIAS},No Team\n6,${SECOND},No Team\n7,${STAYS},No Team\n`;
    await usePastedChecklist(page, checklist, 7);
    await syncChecklistButton(page).click();

    // ── STEP 1: the commit opens the walk; no one answers to any name yet ──
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 7 cards\./).first(), { opens: true });
    expect(opened, "seven cards with unknown names, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(title);
    const header = (number: string, who: string) => walk.getByText(`#${number} · ${who}`, { exact: true });
    await expect(header("1", SHARED)).toBeVisible();
    await expect(needsYouPill(page), "every card waits on a name nobody answers to").toHaveAccessibleName(
      "7 need you, 7 to fix",
    );
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("7 need you, 7 to fix");

    // ── STEP 2: a player answering to #5's printed name, by alias only ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, PLAYER, SPORT);
    await page.getByRole("textbox", { name: "Aliases", exact: true }).fill(ALIAS);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: `Saved ${PLAYER}.` })).toBeVisible();
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    // Precondition (R2): nothing outside the walk links a lone alias match (NEO-680 links it when
    // the walk opens the card), so #5 still waits.
    await expect(needsYouPill(page), "#5 still waits until the walk opens").toHaveAccessibleName("7 need you, 7 to fix");

    // ── STEP 3: opening the walk links #5 before the walk reaches it ──
    await openTidyWalk(page, { title });
    await expect(header("1", SHARED)).toBeVisible();
    await expect(needsYouPill(page), "#5 linked as the walk opened, so six cards wait").toHaveAccessibleName(
      "6 need you, 6 to fix",
    );
    // The walk counted all seven cards as it opened; #5 linking at once fills one of them.
    await expectWalkLeft(page, 6, 7);
    // The open card's names are looked up first: the check clears within the budget.
    const sharedRow = tidyTile(page, "Player").getByRole("group", { name: `Player ${SHARED}`, exact: true });
    await expect(sharedRow.getByText("Printed on #1, #2, #3", { exact: true })).toBeVisible();
    await expect(sharedRow.getByText("Checking for players by that name…")).toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, first card after the open linked the rest" });

    // ── STEP 4: Add as new player, Apply to all, then Enter at once ──
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${SHARED}`);
    const playerTile = tidyTile(page, "Player");
    await playerTile
      .getByRole("button", { name: `Apply to all cards printing “${SHARED}”`, exact: true, disabled: false })
      .click();
    // The Apply to all reports and hands focus back to Save & next; the keyboard user presses Enter
    // right then. No wait on the pill or the bar: the walk must not need one.
    await expect(playerTile.getByRole("status").filter({ hasText: "Linked 2 more cards." })).toBeVisible();
    await expect(tidyFooterButton(page, "saveAndNext")).toBeFocused();
    await page.keyboard.press("Enter");

    // The walk lands on #4; #2 and #3 were resolved and never open.
    await expect(header("4", SECOND)).toBeVisible();
    await expect(walk.getByText(/^#2 · /), "#2 was resolved by Apply to all, so the walk never opens it").toHaveCount(0);
    await expect(walk.getByText(/^#3 · /), "#3 was resolved by Apply to all, so the walk never opens it").toHaveCount(0);
    // #1 passed; #4, #6 and #7 wait: three left of the seven counted at the start.
    await expectWalkLeft(page, 3, 7);

    // ── STEP 5: an answer, then Enter at once: the card the answer made a lone match never opens ──
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${SECOND}`);
    await expect(tidyFooterButton(page, "saveAndNext")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(header("7", STAYS)).toBeVisible();
    await expect(walk.getByText(/^#6 · /), "#6's name links once the walk checks it, so it never opens").toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    // #1 and #4 passed, #7 open: one left of the seven counted at the start.
    await expectWalkLeft(page, 1, 7);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, the card after an answer then Enter" });

    // ── STEP 6: Back steps over every resolved card; Save for later leaves #7 alone needing a person ──
    // The walk left #6 (and #2, #3) by a replace, so Back's trail is #1, #4, #7.
    await page.goBack();
    await expect(header("4", SECOND)).toBeVisible();
    await expect(header("7", STAYS)).toHaveCount(0);
    await expect(walk.getByText(/^#6 · /), "Back from #7 never lands on #6, which the walk replaced").toHaveCount(0);
    await page.goBack();
    await expect(header("1", SHARED)).toBeVisible();
    await expect(header("4", SECOND)).toHaveCount(0);
    await expect(walk.getByText(/^#[23] · /), "Back from #4 never lands on #2 or #3, which the walk replaced").toHaveCount(0);
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
