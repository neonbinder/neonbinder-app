// R1, NEO-915: a tag added on Catalog -> Tags comes off the end of a name typed after that and is
// stored on the card, and its chip and name are what the card says; a card saved before it keeps the
// tag in its name. Jason, 2026-12-19: "If a tag has a chip then we show it in the attributes under
// that chip", "If a tag has a name then it is printed in the description", "All Chips get added to
// the title of the card".
//   1. Two cards are added by hand. #1's drawer, Edit names: `Ana Stp<5> <TAG>` is saved, and
//      the players' line reads it whole: <TAG> is not a tag yet.
//   2. <TAG> is added on the screen and given a chip and a name of its own.
//   3. Back to the set (the drill is in the URL): #2 is given the very same text and reads
//      `Ana Stp<5>`. Its <CHIP> toggle is pressed (named on hover by the tag's name, no pill beside
//      it), its title closes with <CHIP> and its description has the line "<name> (<TAG>).". #1
//      still reads what it read in step 1 with <CHIP> off (saved cards are never rewritten).
//   4. The chip is changed on the screen: #2's drawer shows the new chip pressed and the old one
//      gone at once, its title still says the old one, and Regenerate puts the new one in.
//
// R2: the two cards get the same text through the same field, so only the list can tell them apart.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sfc`): ONE hand-made set per attempt, `sfc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet), no marketplace id beneath it. The
// names wait on a player and none is made, so nothing is looked up. The name carries the token's last
// five characters (the set is this attempt's alone), so on every runner the title without its chip
// is 73 characters at most and the chip fits (`assessListingTitle`).
// PARALLEL SAFETY (SET-REGISTRY.md "Tags"): the list is global; the tag and its chips are this
// attempt's own letters, so it can end no other worker's name and share no other worker's toggle, and
// it goes in a finally.
//
// NOT PROVED HERE: the starting tags and MGR on a pasted checklist
// (checklist-chip-claims-born-on-new-cards-..., checklist-junk-and-accent-names-...); chips left out
// of a full title (card-type-chips-team-card-born-tc-...); the BSC and SportLots fetches reading the
// list (convex unit tests); the Edit names field's axe states
// (card-drawer-edit-names-relinks-... owns them).
import type { Locator } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { cardDescription, cardTitle, closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { addCardViaForm, editCardButton } from "../../support/cards";
import { drillToCustomSet, escapeRe, setBuilderReady } from "../../support/set-builder";
import { addTag, cardTagPill, openTagsTab, ownChip, ownTag, setTag, subsetChip, withTagCleanup } from "../../support/tags";

test(
  "Tags — a tag added on the Admin screen comes off a name typed after that and onto the card: its chip pressed in the drawer and in the title, its name in the description; a changed chip shows at once and reaches the title on Regenerate (NEO-915)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const TAG = ownTag(env);
    const CHIP = ownChip(env);
    const NEW_CHIP = ownChip(env, 1);
    const TAG_NAME = `Bench ${TAG}`;
    const NAME = `Ana Stp${env.ATTEMPT_TOKEN.slice(-5)}`;
    const TYPED = `${NAME} ${TAG}`;
    /** A title whose last word is `chip` (chips close it, after the sport). */
    const endsWith = (chip: string) => new RegExp(` ${chip}$`);

    /** The players' line beside the pencil in an open drawer reads `text`, whole. */
    const expectNameLine = async (drawer: Locator, text: string, why: string) => {
      await expect(drawer.getByRole("paragraph").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) }), why).toBeVisible();
    };
    /** Type `TYPED` into an open drawer's Edit names, and save it with Enter. */
    const typeNames = async (drawer: Locator) => {
      await drawer.getByRole("button", { name: "Edit names", exact: true }).click();
      const field = drawer.getByRole("textbox", { name: "Names on this card", exact: true });
      await field.fill(TYPED);
      await field.press("Enter");
      await expect(field, "the save closed the field").toHaveCount(0);
    };

    await withTagCleanup(page, [TAG], async () => {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ── 1. BEFORE: the name keeps its last word ──
      await drillToCustomSet(page, env, { set: `sfc${env.ATTEMPT_TOKEN}`, variant: "Base" });
      await addCardViaForm(page, { cardNumber: "1", playerName: "Staff One" });
      await addCardViaForm(page, { cardNumber: "2", playerName: "Staff Two" });
      let drawer = await openCardDrawer(page, "1");
      await typeNames(drawer);
      await expectNameLine(drawer, TYPED, `${TAG} is not a tag yet, so it stays`);
      await closeCardDrawer(drawer);

      // ── 2. THE TAG, ITS CHIP AND ITS NAME, ON THE SCREEN ──
      await openTagsTab(page);
      await addTag(page, TAG);
      await setTag(page, TAG, { chip: CHIP, name: TAG_NAME });

      // ── 3. AFTER: the same text loses it and the card gains it; the card saved before does neither ──
      await page.goBack();
      await expect(editCardButton(page, "2"), "Back restores the drill").toBeVisible();
      drawer = await openCardDrawer(page, "2");
      await expect(subsetChip(drawer, CHIP), "offered, and off before the name is typed").toHaveAttribute("aria-pressed", "false");
      await typeNames(drawer);
      await expectNameLine(drawer, NAME, `${TAG} came off the name`);
      await expect(subsetChip(drawer, CHIP), `#2 carries ${TAG}, so its chip is pressed`).toHaveAttribute("aria-pressed", "true");
      await expect(subsetChip(drawer, CHIP)).toHaveAccessibleDescription(TAG_NAME);
      await expect(cardTagPill(drawer, TAG), "a tag with a chip is its toggle, not a pill").toHaveCount(0);
      await expect(cardTitle(drawer), "the chip closes the title").toHaveValue(endsWith(CHIP));
      await expect(cardTitle(drawer), "the tag's own letters do not").not.toHaveValue(new RegExp(`\\b${TAG}\\b`));
      await expect(cardDescription(drawer), "the name is a description line").toHaveValue(
        new RegExp(`^${TAG_NAME} \\(${TAG}\\)\\.$`, "m"),
      );
      await expectAccessible(page, { within: drawer, label: "Card drawer, an admin's own chip pressed" });
      await closeCardDrawer(drawer);
      drawer = await openCardDrawer(page, "1");
      await expectNameLine(drawer, TYPED, "a saved card keeps its name");
      await expect(subsetChip(drawer, CHIP), `#1 does not carry ${TAG}`).toHaveAttribute("aria-pressed", "false");
      await closeCardDrawer(drawer);

      // ── 4. A NEW CHIP: in the drawer at once, in the title on the next rebuild ──
      await openTagsTab(page);
      await setTag(page, TAG, { chip: NEW_CHIP, name: TAG_NAME });
      await page.goBack();
      await expect(editCardButton(page, "2"), "Back restores the drill").toBeVisible();
      drawer = await openCardDrawer(page, "2");
      await expect(subsetChip(drawer, NEW_CHIP), "the same stored tag, under its new chip").toHaveAttribute("aria-pressed", "true");
      await expect(subsetChip(drawer, CHIP), "the old chip is nobody's now").toHaveCount(0);
      await expect(cardTitle(drawer), "the stored title waits for a rebuild").toHaveValue(endsWith(CHIP));
      await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
      await expect(cardTitle(drawer)).toHaveValue(endsWith(NEW_CHIP));
      await expect(cardTitle(drawer)).not.toHaveValue(new RegExp(`\\b${CHIP}\\b`));
      await closeCardDrawer(drawer);
    });
  },
);
