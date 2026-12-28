// R1, NEO-710: a row's "Print run" is the default for its new cards, and Tidy Up flags a card whose
// own run differs from it, with one answer, "Use /N", that sets the card to the row's run.
//   - The insert's Attributes panel takes "Print run" 99 ("Value for Print run", shown on the rows
//     cards hang from). A card added by hand brings no run, so it is born /99, and no mark: it agrees.
//   - The card's own run is changed to 50 in its drawer. The row now carries ONE mark, blue ("is worth
//     a check": it never blocks), whose only reason is "print run differs from the set's", and the
//     pill reads "1 needs you" (blue only, so no ", N to fix").
//   - The pill opens the Tidy Up walk on the card. Its "Print run" tile is blue ("To check"), says
//     "The set says /99. This card says /50." and offers exactly "Use /99"; Save & next is not held.
//     The walk is in the URL: Back closes it onto the checklist, Forward reopens it on the card.
//   - "Use /99" by keyboard (Enter on the button): the walk says "Print run set to /99.", the tile
//     goes (the card stays on screen, membership is live), and focus moves on to Save & next.
//   - NEO-1056: the same card's Caption tile. "Numbered Refractor #1 /99" is 25 characters, over the
//     20 a sticker holds, so the card name goes first and then the level; the number stays, and the
//     serial number with it. The level doesn't fit again, the card name does: "#1 Serial /99" (13),
//     no check and no note (Jason, 2026-12-28: "Drop the insert name", "bring back to maximize usage";
//     2026-12-16: "Serial Number should always stay").
//   - Save for later: the row reads /99 with no mark, the pill is gone, and the drawer reads 99.
//
// R2: the level is read from the mark's accessible name and the tile's description (colour is never
// the only carrier); the mark's name is matched whole, so a second reason fails by name. Each
// absence (no mark, no pill, no tile) is paired with the row or the card face on screen.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `prt`): ONE hand-made set per attempt, `prt<token>` (a single
// token from ATTEMPT_TOKEN, so per worker and per attempt), under `E2E Test Sport <worker>` › 2026 ›
// `Topps` (drillToCustomSet), with `Insert` › `Numbered Refractors` (a caption says it in the
// singular, 18 characters, so with "#1 /99" it can't fit 20). No marketplace id anywhere beneath it,
// so nothing is fetched and every step is the 7 s budget. ONE hand-added card, `1`, card name
// `Serial`, no player and born "No Team" (the quick-add toggle), so nothing pink and no career check
// rides on it: the print run is its only possible stop. Its title ("2026 Topps prt<token> Numbered
// Refractors Serial #1 /99", plus the type's name and the sport while they fit) is 75 to 80
// characters for every worker and token, with nothing cut past the Tidy Up line, so no title check.
// Nothing is deleted; the set, its insert (Print run 99) and the card stand. Re-runnable without a
// re-seed.
//
// NOT PROVED HERE (unit tests are the proof): the server refusing "Use" on a row with no default
// (convex/tidyCards.usePrintRun.test.ts), a raw SN<n> token disagreeing with a /Y card
// (convex/features/cardAttention.tidy.test.ts), a cross-listed guest raising nothing
// (components/SetSelector/tidy/walk-order.test.tsx).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustomSet, openAttributesPanel, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, cardAttentionMark, editCardButton } from "../../support/cards";
import {
  expectTidyWalkOpen,
  needsYouPill,
  openTidyWalk,
  saveForLater,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const INSERT = "Numbered Refractors";
const NUMBER = "1";
const CARD_NAME = "Serial";
/** NEO-1056: the level doesn't fit 20 beside the number and the run; the card name then comes back. */
const CAPTION = `#${NUMBER} ${CARD_NAME} /99`;

test(
  "Tidy Up — a card whose print run differs from its row's Print run is a blue check, and the walk's Print run tile sets it to the row's with Use /N (NEO-710)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `prt${env.ATTEMPT_TOKEN}`;
    const walkName = tidyUpName({ year: "2026", set: SET, variant: INSERT });
    const card = editCardButton(page, NUMBER);
    // A checklist row is one run of text ("#1 Serial · No Team · /99 …"), matched up to the next "#".
    const rowSays = (text: string) => page.getByText(new RegExp(`#${NUMBER}[^#]*${text}`));
    const printRunMark = page.getByRole("img", {
      name: `Card ${NUMBER}, ${CARD_NAME} is worth a check: print run differs from the set's`,
      exact: true,
    });
    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    const drawerRun = drawer.getByRole("spinbutton", { name: "Print run", exact: true });
    const doneEditing = drawer.getByRole("button", { name: "Done editing card" });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── 1. THE ROW'S PRINT RUN: 99 on the insert (R9: drillToCustomSet) ──
    await drillToCustomSet(page, env, { set: SET, variantType: "Insert", variant: INSERT });
    // The new row's panel, not the previous selection's.
    await expect(page.getByRole("heading", { name: `Attributes for ${INSERT} (Insert)` })).toBeVisible();
    await openAttributesPanel(page);
    const rowRun = page.getByRole("textbox", { name: "Value for Print run", exact: true });
    await rowRun.fill("99");
    await rowRun.press("Enter");
    await expect(page.getByText(/Saved Print run/)).toBeVisible();
    await expectAccessible(page, { label: "Insert's Attributes panel with the new Print run field saved" });

    // ── 2. A CARD ADDED BY HAND IS BORN /99, and agrees, so no mark ──
    const noTeamToggle = (pressed: boolean) =>
      page.getByRole("button", { name: "No Team for the new card", exact: true, pressed });
    await addCardViaForm(page, {
      cardNumber: NUMBER,
      playerName: CARD_NAME,
      beforeSubmit: async () => {
        await noTeamToggle(false).click();
        await expect(noTeamToggle(true)).toBeVisible();
      },
    });
    await expect(card).toBeVisible();
    await expect(rowSays("/99")).toBeVisible();
    await expect(cardAttentionMark(page, NUMBER), "a card on its row's run raises nothing").toHaveCount(0);

    // ── 3. ITS OWN RUN CHANGED TO 50 IN THE DRAWER: a blue check ──
    await card.click();
    await expect(drawerRun, "the drawer reads the run the card was born with").toHaveValue("99");
    await drawerRun.fill("50");
    await drawerRun.press("Enter");
    await expect(drawer.getByText(/Saved Print run/)).toBeVisible();
    await doneEditing.click();
    await expect(drawer).toBeHidden();
    await expect(rowSays("/50")).toBeVisible();
    await expect(printRunMark, "one blue mark, for the print run alone").toBeVisible();
    await expect(cardAttentionMark(page, NUMBER)).toHaveCount(1);
    await expect(needsYouPill(page)).toHaveText("1 needs you");
    await expectAccessible(page, { label: "Checklist with the blue print-run mark and the 1 needs you pill" });

    // ── 4. THE WALK'S PRINT RUN TILE ──
    await openTidyWalk(page, { title: walkName });
    const walk = tidyWalk(page);
    const tile = walk.getByRole("group", { name: "Print run", exact: true });
    const useRowRun = tile.getByRole("button", { name: "Use /99", exact: true });
    await expect(tile).toBeVisible();
    await expect(tile, "blue: a check, never a fix").toHaveAccessibleDescription(/To check/);
    await expect(tile.getByText("The set says /99. This card says /50.", { exact: true })).toBeVisible();
    await expect(useRowRun).toBeVisible();
    // The only button the tile offers: keeping the card's run is no write.
    await expect(tile.getByRole("button")).toHaveCount(1);
    // Blue never holds the way on.
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expectAccessible(page, { within: tile, label: "Tidy Up walk, Print run tile" });

    // The walk is in the URL: Back closes it onto the checklist, Forward reopens it on the card.
    await page.goBack();
    await expect(walk).toBeHidden();
    await expect(needsYouPill(page)).toHaveText("1 needs you");
    await page.goForward();
    await expectTidyWalkOpen(page, { title: walkName });
    await expect(tile.getByText("The set says /99. This card says /50.", { exact: true })).toBeVisible();

    // ── 5. USE /99, by keyboard ──
    await useRowRun.focus();
    await page.keyboard.press("Enter");
    await expect(walk.getByRole("status").filter({ hasText: /^Print run set to \/99\.$/ })).toHaveCount(1);
    // The card stays on screen (the walk's face is the URL's card); its Print run stop is gone.
    await expect(walk.getByRole("img", { name: new RegExp(`^Card #${NUMBER}, ${CARD_NAME}`) })).toBeVisible();
    await expect(tile, "the runs agree: no Print run tile").toHaveCount(0);
    // An answer hands focus on: nothing pink is left, so to Save & next.
    await expect(tidyFooterButton(page, "saveAndNext")).toBeFocused();
    // NEO-1056: the sticker caption keeps the number, the card name and the serial number; it fits, so no check.
    const caption = tidyTile(page, "Caption");
    await expect(caption.getByText(CAPTION, { exact: true })).toBeVisible();
    await expect(caption.getByText("13/20", { exact: true })).toBeVisible();
    await expect(caption).not.toHaveAccessibleDescription(/To check|To fix/);

    // ── 6. BACK ON THE CHECKLIST: /99, no mark, no pill; the drawer reads 99 ──
    await saveForLater(page);
    await expect(card).toBeVisible();
    await expect(rowSays("/99")).toBeVisible();
    await expect(cardAttentionMark(page, NUMBER), "the runs agree: no mark").toHaveCount(0);
    await expect(needsYouPill(page), "no card needs a person").toHaveCount(0);
    await card.click();
    await expect(drawerRun).toHaveValue("99");
    await doneEditing.click();
    await expect(drawer).toBeHidden();
  },
);
