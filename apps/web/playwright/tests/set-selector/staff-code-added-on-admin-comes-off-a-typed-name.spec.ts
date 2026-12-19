// R1, NEO-915: a code added on Admin -> Staff Codes comes off the end of a name typed after that;
// a card saved before it keeps the code in its name.
//   1. Two cards are added by hand. #1's drawer, Edit names: `Ana Stp<token> <CODE>` is saved, and
//      the players' line reads it whole: <CODE> is not a staff code yet.
//   2. <CODE> is added on the screen.
//   3. Back to the set (the drill is in the URL): #2 is given the very same text and reads
//      `Ana Stp<token>`. #1 still reads what it read in step 1 (saved cards are never rewritten).
//
// R2: the two cards get the same text through the same field, so only the list can tell them apart.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sfc`): ONE hand-made set per attempt, `sfc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet), no marketplace id beneath it. The
// names wait on a player and none is made, so nothing is looked up.
// PARALLEL SAFETY (SET-REGISTRY.md "Staff codes"): the list is global; the code is this attempt's
// own six letters, so it can end no other worker's name, and it goes in a finally.
//
// NOT PROVED HERE: MGR and the other starting codes coming off a pasted checklist
// (checklist-junk-and-accent-names-pair-as-the-same-player); the BSC and SportLots fetches reading
// the table (convex/staffCodes.callers.test.ts); the drawer's axe states
// (card-drawer-edit-names-relinks-... owns them).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { addCardViaForm, editCardButton } from "../../support/cards";
import { drillToCustomSet, escapeRe, setBuilderReady } from "../../support/set-builder";
import { addStaffCode, openStaffCodesTab, ownStaffCode, withStaffCodeCleanup } from "../../support/staff-codes";

test(
  "Staff Codes — a code added on the Admin screen comes off a name typed after that, and a card saved before keeps it (NEO-915)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const CODE = ownStaffCode(env);
    const NAME = `Ana Stp${env.ATTEMPT_TOKEN}`;
    const TYPED = `${NAME} ${CODE}`;

    /** In card `number`'s drawer: the players' line beside the "Edit names" pencil reads `text`, whole. */
    const expectNames = async (number: string, text: string, why: string, typed?: string) => {
      const drawer = await openCardDrawer(page, number);
      if (typed !== undefined) {
        await drawer.getByRole("button", { name: "Edit names", exact: true }).click();
        const field = drawer.getByRole("textbox", { name: "Names on this card", exact: true });
        await field.fill(typed);
        await field.press("Enter");
        await expect(field, "the save closed the field").toHaveCount(0);
      }
      await expect(
        drawer.getByRole("paragraph").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) }),
        why,
      ).toBeVisible();
      await closeCardDrawer(drawer);
    };

    await withStaffCodeCleanup(page, CODE, async () => {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ── 1. BEFORE: the name keeps its last word ──
      await drillToCustomSet(page, env, { set: `sfc${env.ATTEMPT_TOKEN}`, variant: "Base" });
      await addCardViaForm(page, { cardNumber: "1", playerName: "Staff One" });
      await addCardViaForm(page, { cardNumber: "2", playerName: "Staff Two" });
      await expectNames("1", TYPED, `${CODE} is not a code yet, so it stays`, TYPED);

      // ── 2. THE CODE, ADDED ON THE SCREEN ──
      await openStaffCodesTab(page);
      await addStaffCode(page, CODE);

      // ── 3. AFTER: the same text loses it; the card saved before does not ──
      await page.goBack();
      await expect(editCardButton(page, "2"), "Back restores the drill").toBeVisible();
      await expectNames("2", NAME, `${CODE} came off the name`, TYPED);
      await expectNames("1", TYPED, "a saved card keeps its name");
    });
  },
);
