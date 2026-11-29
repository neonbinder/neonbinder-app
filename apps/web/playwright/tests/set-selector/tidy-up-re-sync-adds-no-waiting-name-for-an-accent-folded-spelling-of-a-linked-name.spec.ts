// NEO-694 (R1): a checklist re-sync never adds a waiting player name that is the accent- and
// case-folded same name as one the card already has linked. Before the fix a card linked to
// "Wikelman González" gained a waiting "Wikelman Gonzalez" on a re-sync, and showed a further
// Player row for a name it had already answered.
//
// The operator meets it like this:
//   1. In Player Management two players share the accented name `Zéphyr Tzr<token>` (the second
//      told apart by a birth year, 1975), so the exactly-one rule cannot link the name.
//   2. First fetch: #1 and #3 print `Zéphyr Tzr<token>`, #2 prints `Bea Tzr<token>`. In the walk the
//      same-name pick links #1 to the b. 1975 player and #3 to the other one, and #2's name is added
//      as a new player. Save for later; no pill. Two cards linking the name to two different
//      players is what keeps set history (NEO-424 rule A: a name the set linked to exactly one
//      player IS that player) from settling the unaccented spelling on the re-sync.
//   3. Re-sync: #1 now prints `Zephyr Tzr<token>` (no accent), #2 prints `Cal Tzr<token>`, a
//      genuinely different name (the control), and #3 is unchanged. Two players answer to the
//      unaccented spelling and the set links it to both, so the commit cannot settle it: before
//      the fix it was stamped waiting beside #1's link.
//   4. The walk opens on #2 alone: its new name waits (a pink Player row), while #1, whose linked
//      name already covers the unaccented spelling, has nothing waiting and is not counted.
//
// FIXTURE (SET-REGISTRY.md, the `tzr`/`tzs` prefixes; R7a): a per-attempt sport `tzr<token>` with
// year 2026, brand Topps and ONE set `tzs<token>` with `Insert` › `Base`, all hand-made with no
// marketplace id anywhere, so each Sync is checklist-only (a pasted three-row checklist is the one
// source: no Match Cards, no BSC) and nothing is looked up on Wikidata (a hand-made sport has no
// mapping). Every team cell reads "No Team" (a claim of none). Minted names are per attempt, so
// the spec is not fresh-only. Nothing is deleted: the sport, its rows, the three cards and the four
// players stand.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, expectPlayersLoaded } from "../../support/players";
import { publishersChecklistButton, publishersChecklistChip, usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  createPlayerOnOpenRow,
  needsYouPill,
  pinkTile,
  saveAndNext,
  saveForLater,
  settleWalkAfterCommit,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";

test(
  "Tidy Up — a re-sync adds no waiting name for an accent-folded spelling of a name the card has linked, and still adds a different one",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `tzr${T}`;
    const SET = `tzs${T}`;
    const ACCENTED = `Zéphyr Tzr${T}`;
    const PLAIN = `Zephyr Tzr${T}`;
    const FIRST = `Bea Tzr${T}`;
    const DIFFERENT = `Cal Tzr${T}`;
    const title = tidyUpName({ year: YEAR, set: SET });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf, then two players sharing the accented name ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, ACCENTED, SPORT);
    // The second is told apart by a birth year nobody carries, so "Create anyway" forks it.
    await page.getByRole("button", { name: "Add player" }).click();
    await expect(page.getByRole("heading", { name: "Add a player" })).toBeVisible();
    await page.getByRole("textbox", { name: "New player name" }).fill(ACCENTED);
    await page.getByLabel(/^Birth year \(optional\)/).fill("1975");
    await page.getByRole("button", { name: `Create player ${ACCENTED} anyway`, exact: true }).click();
    await expect(page.getByText(`Added ${ACCENTED}`)).toBeVisible();
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    await usePastedChecklist(page, `number,player,team\n1,${ACCENTED},No Team\n2,${FIRST},No Team\n3,${ACCENTED},No Team\n`, 3);
    await syncChecklistButton(page).click();

    // ── STEP 1: the same-name pick links #1 and #3 to different players; #2's name is added ──
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 3 cards\./).first(), { opens: true });
    expect(opened, "three cards with names the commit could not link, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(title);
    const header = (number: string, who: string) => walk.getByText(`#${number} · ${who}`, { exact: true });
    const accentedRow = tidyTile(page, "Player").getByRole("group", { name: `Player ${ACCENTED}`, exact: true });
    const pickList = accentedRow.getByRole("list", { name: "Players already filed under this name" });
    const born1975 = pickList.getByRole("button", { name: `Link to ${ACCENTED}, born 1975`, exact: true });
    const undated = pickList.getByRole("button", { name: new RegExp(`^Link to ${ACCENTED}, (?!born 1975)`) });
    const linked = accentedRow.getByRole("button", { name: `Edit ${ACCENTED}`, exact: true });
    await expect(header("1", ACCENTED)).toBeVisible();
    await expect(accentedRow.getByText(`Which ${ACCENTED} is this?`, { exact: true })).toBeVisible();
    await expect(pickList.getByRole("button")).toHaveCount(2);
    await born1975.click();
    await expect(linked, "#1 is linked to the b. 1975 player").toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(0);
    await saveAndNext(page);
    await expect(header("2", FIRST)).toBeVisible();
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${FIRST}`);
    await saveAndNext(page);
    await expect(header("3", ACCENTED)).toBeVisible();
    await expect(pickList.getByRole("button")).toHaveCount(2);
    await undated.click();
    await expect(linked, "#3 is linked to the other player").toBeVisible();
    await saveForLater(page);
    // Every name linked and No Team on each: no card needs anyone.
    await expect(page.getByText(ACCENTED).first()).toBeVisible();
    await expect(needsYouPill(page)).toHaveCount(0);

    // ── STEP 2: re-sync with the unaccented spelling on #1 and a different name on #2 ──
    // The first paste is replaced (removed, then pasted again), so the re-sync reads the new one.
    await page.getByRole("button", { name: "Remove the official checklist" }).click();
    await expect(publishersChecklistChip(page, 3)).toBeHidden();
    await expect(publishersChecklistButton(page)).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${PLAIN},No Team\n2,${DIFFERENT},No Team\n3,${ACCENTED},No Team\n`, 3);
    await syncChecklistButton(page).click();
    // A re-sync of saved cards first offers what the checklist says differently: #2's new name as
    // a content change, #1's spelling as formatting only (pre-ticked). Skip applies none of it, so
    // #1 keeps its link, and goes on to the save, as a plain re-fetch does; the stored names are
    // merged with what the checklist now prints, which is where the folded duplicate came from.
    const review = page.getByRole("dialog", { name: "Review Changes — Base" });
    await expect(review).toBeVisible();
    await expect(review.getByRole("region", { name: "Content changes (1)" })).toBeVisible();
    await review.getByRole("button", { name: "Skip reviewing changes and continue", exact: true }).click();
    await page.getByRole("button", { name: "Skip anyway", exact: true }).click();
    await expect(review).toBeHidden();
    const reopened = await settleWalkAfterCommit(page, page.getByText(/Saved 3 cards\./).first(), { opens: true });
    expect(reopened, "#2's new name waits, so the walk opened").toBe(true);

    // ── STEP 3: only #2 waits; #1's linked name covers the unaccented spelling ──
    await expect(walk).toHaveAccessibleName(title);
    const differentRow = tidyTile(page, "Player").getByRole("group", { name: `Player ${DIFFERENT}`, exact: true });
    await expect(walk.getByText(/^#2 · /), "the walk opens on #2, the one card with a name waiting").toBeVisible();
    await expect(differentRow, "the control: a different name on the re-sync waits").toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(walk.getByText(/^#1 · /), "#1 has nothing waiting, so the walk never opens it").toHaveCount(0);
    await expect(
      tidyTile(page, "Player").getByRole("group", { name: `Player ${PLAIN}`, exact: true }),
      "no waiting row for the unaccented spelling",
    ).toHaveCount(0);
    await expect(needsYouPill(page), "only #2 is counted").toHaveAccessibleName("1 needs you, 1 to fix");
    await expectAccessible(page, { within: walk, label: "Tidy Up walk reopened after a re-sync" });

    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
