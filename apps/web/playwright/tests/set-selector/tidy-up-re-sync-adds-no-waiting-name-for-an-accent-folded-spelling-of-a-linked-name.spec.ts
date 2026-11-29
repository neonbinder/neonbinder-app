// NEO-694 (R1): a checklist re-sync never adds a waiting player name that is the accent- and
// case-folded same name as one the card already has linked. Before the fix a card linked to
// "Wikelman González" gained a waiting "Wikelman Gonzalez" on a re-sync, and showed a further
// Player row for a name it had already answered.
//
// The operator meets it like this:
//   1. First fetch: #1 prints `Zéphyr Tzr<token>` and #2 `Bea Tzr<token>`; in the walk each is
//      added as a new player, so neither card needs anyone. Save for later; no pill.
//   2. In Player Management a second player, `Zan Tzr<token>`, is given the alias
//      `Zephyr Tzr<token>`, so two players answer to the unaccented spelling and the re-sync cannot
//      link it by itself (the commit's exactly-one rule): it stays unresolved, the case the fix is
//      about.
//   3. Re-sync: #1 now prints `Zephyr Tzr<token>` (no accent) and #2 prints `Cal Tzr<token>`, a
//      genuinely different name (the control).
//   4. The walk opens on #2 alone: its new name waits (a pink Player row), while #1, whose linked
//      name already covers the unaccented spelling, has nothing waiting and is not counted.
//
// FIXTURE (SET-REGISTRY.md, the `tzr`/`tzs` prefixes; R7a): a per-attempt sport `tzr<token>` with
// year 2026, brand Topps and ONE set `tzs<token>` with `Insert` › `Base`, all hand-made with no
// marketplace id anywhere, so each Sync is checklist-only (a pasted two-row checklist is the one
// source: no Match Cards, no BSC) and nothing is looked up on Wikidata (a hand-made sport has no
// mapping). Every team cell reads "No Team" (a claim of none). Minted names are per attempt, so
// the spec is not fresh-only. Nothing is deleted: the sport, its rows, the two cards and the three
// players stand.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, expectPlayersLoaded } from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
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
    const HOLDER = `Zan Tzr${T}`;
    const title = tidyUpName({ year: YEAR, set: SET });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf and its two-row checklist ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${ACCENTED},No Team\n2,${FIRST},No Team\n`, 2);
    await syncChecklistButton(page).click();

    // ── STEP 1: link both names in the walk ──
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 2 cards\./).first(), { opens: true });
    expect(opened, "two cards with unknown names, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(title);
    const header = (number: string, who: string) => walk.getByText(`#${number} · ${who}`, { exact: true });
    await expect(header("1", ACCENTED)).toBeVisible();
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${ACCENTED}`);
    await saveAndNext(page);
    await expect(header("2", FIRST)).toBeVisible();
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${FIRST}`);
    await saveForLater(page);
    // Both names linked and No Team on each: no card needs anyone.
    await expect(page.getByText(ACCENTED).first()).toBeVisible();
    await expect(needsYouPill(page)).toHaveCount(0);

    // ── STEP 2: a second player answers to the unaccented spelling, so a re-sync can't link it ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, HOLDER, SPORT);
    await page.getByRole("textbox", { name: "Aliases", exact: true }).fill(PLAIN);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: `Saved ${HOLDER}.` })).toBeVisible();
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(page.getByText(ACCENTED).first()).toBeVisible();

    // ── STEP 3: re-sync with the unaccented spelling on #1 and a different name on #2 ──
    await usePastedChecklist(page, `number,player,team\n1,${PLAIN},No Team\n2,${DIFFERENT},No Team\n`, 2);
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
    const reopened = await settleWalkAfterCommit(page, page.getByText(/Saved 2 cards\./).first(), { opens: true });
    expect(reopened, "#2's new name waits, so the walk opened").toBe(true);

    // ── STEP 4: only #2 waits; #1's linked name covers the unaccented spelling ──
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
