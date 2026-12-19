// R1, NEO-915: a tag added on Admin -> Tags comes off the end of a name typed after that and is
// stored on the card; a card saved before it keeps the tag in its name.
//   1. Two cards are added by hand. #1's drawer, Edit names: `Ana Stp<token> <TAG>` is saved, and
//      the players' line reads it whole: <TAG> is not a tag yet, and #1 has no <TAG> pill.
//   2. <TAG> is added on the screen.
//   3. Back to the set (the drill is in the URL): #2 is given the very same text and reads
//      `Ana Stp<token>`, with <TAG> among its Card attributes, dropped from listings. #1 still reads
//      what it read in step 1, with no <TAG> pill (saved cards are never rewritten).
//
// R2: the two cards get the same text through the same field, so only the list can tell them apart.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sfc`): ONE hand-made set per attempt, `sfc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet), no marketplace id beneath it. The
// names wait on a player and none is made, so nothing is looked up.
// PARALLEL SAFETY (SET-REGISTRY.md "Tags"): the list is global; the tag is this attempt's own six
// letters, so it can end no other worker's name, and it goes in a finally.
//
// NOT PROVED HERE: the starting tags and MGR on a pasted checklist
// (checklist-chip-claims-born-on-new-cards-..., checklist-junk-and-accent-names-...); the BSC and
// SportLots fetches reading the list (convex unit tests); the drawer's axe states
// (card-drawer-edit-names-relinks-... owns them).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { addCardViaForm, editCardButton } from "../../support/cards";
import { drillToCustomSet, escapeRe, setBuilderReady } from "../../support/set-builder";
import { addTag, cardTagPill, openTagsTab, ownTag, withTagCleanup } from "../../support/tags";

test(
  "Tags — a tag added on the Admin screen comes off a name typed after that and is stored on the card, and a card saved before keeps it in its name (NEO-915)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const TAG = ownTag(env);
    const NAME = `Ana Stp${env.ATTEMPT_TOKEN}`;
    const TYPED = `${NAME} ${TAG}`;

    /**
     * In card `number`'s drawer (after typing `typed` into Edit names, when given): the players' line
     * beside the pencil reads `text`, whole, and the card carries <TAG> or it does not.
     */
    const expectCard = async (
      number: string,
      { text, tagged, why, typed }: { text: string; tagged: boolean; why: string; typed?: string },
    ) => {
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
      // The name and the tag are one write, so the line above settles the pill too.
      const pill = cardTagPill(drawer, TAG);
      if (tagged) await expect(pill, `#${number} carries ${TAG}`).toHaveText(`${TAG} (dropped from listings)`);
      else await expect(pill, `#${number} does not carry ${TAG}`).toHaveCount(0);
      await closeCardDrawer(drawer);
    };

    await withTagCleanup(page, TAG, async () => {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ── 1. BEFORE: the name keeps its last word ──
      await drillToCustomSet(page, env, { set: `sfc${env.ATTEMPT_TOKEN}`, variant: "Base" });
      await addCardViaForm(page, { cardNumber: "1", playerName: "Staff One" });
      await addCardViaForm(page, { cardNumber: "2", playerName: "Staff Two" });
      await expectCard("1", { text: TYPED, tagged: false, why: `${TAG} is not a tag yet, so it stays`, typed: TYPED });

      // ── 2. THE TAG, ADDED ON THE SCREEN ──
      await openTagsTab(page);
      await addTag(page, TAG);

      // ── 3. AFTER: the same text loses it and the card gains it; the card saved before does neither ──
      await page.goBack();
      await expect(editCardButton(page, "2"), "Back restores the drill").toBeVisible();
      await expectCard("2", { text: NAME, tagged: true, why: `${TAG} came off the name`, typed: TYPED });
      await expectCard("1", { text: TYPED, tagged: false, why: "a saved card keeps its name" });
    });
  },
);
