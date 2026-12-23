// R1, NEO-915: on Catalog -> Tags a tag is given a chip and a name (Jason, 2026-12-19): the starting
// tags are listed with theirs, one is added, given both, cleared and forgotten there, and an answer
// that can't be taken says why.
//   1. The "Tags" tab lists the starting tags: the 17 staff codes "Dropped from listings", the 13 card
//      types with a chip and a name ("LL · League Leaders").
//   2. A tag typed in lower case is added in upper case, left out of listings. Enter adds too: the
//      refusals below are sent with it.
//   3. Refused, each in its own words under the field, which keeps what was typed and has focus: a
//      starting tag ("hc"), the tag just added, and MGR, a chip NeonBinder already has.
//   4. Edit, a chip and a name, one Save: the row reads both, and still does after a fresh load.
//   5. A second tag is given the first one's chip, typed in lower case. The list under the field says
//      which tag has it; Enter keeps the letters as typed (never the suggestion's capitals), so two
//      tags have one chip. An arrow and Enter take the suggestion instead.
//   6. Refused under the Chip field: five characters, and SP, a chip NeonBinder prints itself.
//      Discard keeps what was saved.
//   7. Both fields cleared and saved: left out of listings again. Then both tags are forgotten, and
//      the starting tags stand.
//
// R2: a refusal is read from the alert AND from the field it describes; step 5's two spellings of one
// chip are what tell "kept as typed" from "took the suggestion".
//
// PARALLEL SAFETY (SET-REGISTRY.md "Tags"): the list is global, so the spec adds and forgets two tags
// of its own (`ownTag`) with a chip of its own (`ownChip`), never edits a starting tag, never counts
// the list, and its tags go in a finally.
//
// NOT PROVED HERE: what a chip and a name do to a card
// (tests/set-selector/tag-added-on-admin-comes-off-a-typed-name-and-onto-the-card.spec.ts); an
// unknown tag answered in Tidy Up (tests/set-selector/tidy-up-set-history-links-a-player-across-
// variants.spec.ts); a forgotten STARTING tag staying off the list, the 500-tag cap and the other
// refusals (unit tests: forgetting a starting tag here would change other workers' names).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addTag,
  chipField,
  forgetTag,
  LEFT_OUT,
  nameField,
  openTagEdit,
  openTagsTab,
  ownChip,
  ownTag,
  saveTagButton,
  setTag,
  tagField,
  tagNotice,
  tagRow,
  tagSays,
  tagsList,
  withTagCleanup,
} from "../../support/tags";

/** Spelled out, not imported from the product: a tag gone from the starting list is a red here. */
const STAFF_CODES = [
  "ACO", "AT", "BC", "CM", "GA", "GM", "HC", "INH", "KYU", "MAS", "MP", "N", "PC", "SAGM", "SC", "SCO", "TA",
];
/** The starting tags with a chip and a name: the tag, then what its row says. */
const CARD_TYPES: ReadonlyArray<readonly [string, string]> = [
  ["TC", "TC · Team Card"],
  ["CL", "CL · Checklist"],
  ["LL", "LL · League Leaders"],
  ["AS", "AS · All-Star"],
  ["HL", "HL · Highlight"],
  ["RB", "RB · Record Breaker"],
  ["PS", "PS · Postseason"],
  ["AW", "AW · Award Winner"],
  ["CO", "CO · Coach"],
  ["DP", "DP · Draft Pick"],
  ["IR", "IR · Instant Replay"],
  ["PB", "PB · Pro Bowl"],
  ["1ST", "1st · First Card"],
];

test(
  "Tags — the starting tags are listed with their chips and names, a tag is added, given a chip and a name, cleared and forgotten, and a refused answer says why (NEO-915)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const TAG = ownTag(env);
    const OTHER = ownTag(env, 1);
    const CHIP = ownChip(env);
    const TYPED = CHIP.toLowerCase();
    const NAME = `Bench ${TAG}`;
    const field = tagField(page);
    const refusal = page.getByRole("alert").filter({ hasText: /\S/ });

    /** `typed`, sent with Enter, is refused with `message`, and stays in the field. */
    const expectRefused = async (typed: string, message: string) => {
      await field.fill(typed);
      await expect(refusal, "typing clears the last refusal").toHaveCount(0);
      await field.press("Enter");
      await expect(refusal).toHaveText(message);
      await expect(field).toHaveAccessibleDescription(message);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field, "what was typed is kept").toHaveValue(typed);
      await expect(field, "a refused add goes back to its field").toBeFocused();
    };

    await withTagCleanup(page, [TAG, OTHER], async () => {
      // ── 1. THE TAB AND THE STARTING TAGS ──
      await signIn("/catalog");
      await expect(page.getByRole("navigation", { name: "Catalog sections" })).toBeVisible({ timeout: LAUNCH_GATE });
      await openTagsTab(page);
      for (const tag of STAFF_CODES) {
        await expect(tagSays(page, tag, LEFT_OUT), `${tag} is a starting tag, left out of listings`).toBeVisible();
      }
      for (const [tag, says] of CARD_TYPES) {
        await expect(tagSays(page, tag, says), `${tag} is a starting tag with a chip and a name`).toBeVisible();
      }
      await expect(tagRow(page, TAG)).toHaveCount(0);

      // ── 2. ADD, TYPED IN LOWER CASE ──
      await addTag(page, TAG.toLowerCase());
      await expect(tagNotice(page, `Added ${TAG}.`)).toBeAttached();
      await expect(field, "ready for the next one").toHaveValue("");
      await expect(field).toBeFocused();
      await expectAccessible(page, { label: "Admin Tags, the add form and the list" });

      // ── 3. REFUSED ──
      await expectRefused("hc", "HC is already on the list.");
      await expectAccessible(page, { label: "Admin Tags, a refused add" });
      await expectRefused(TAG.toLowerCase(), `${TAG} is already on the list.`);
      await expectRefused("MGR", "NeonBinder already knows that tag, so it can't be added.");
      await expect(tagRow(page, "HC"), "HC is listed once").toHaveCount(1);
      await expect(tagRow(page, TAG)).toHaveCount(1);
      await expect(tagRow(page, "MGR"), "MGR was not added").toHaveCount(0);

      // ── 4. A CHIP AND A NAME, ONE SAVE ──
      await setTag(page, TAG, { chip: CHIP, name: NAME });
      await expect(tagNotice(page, `Saved ${TAG}.`)).toBeAttached();
      await expect(
        tagRow(page, TAG).getByRole("button", { name: `Edit tag ${TAG}`, exact: true }),
        "a save hands focus back to Edit",
      ).toBeFocused();
      await page.goto("/catalog/tags");
      await expect(tagsList(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tagSays(page, TAG, `${CHIP} · ${NAME}`), "stored").toBeVisible();

      // ── 5. ANOTHER TAG'S CHIP: suggested with who has it, kept as typed ──
      await addTag(page, OTHER);
      const other = tagRow(page, OTHER);
      const chip = chipField(other, OTHER);
      const suggestion = page.getByRole("option", { name: `${CHIP} Used by ${TAG}`, exact: true });
      await openTagEdit(page, OTHER);
      await expect(suggestion, "nothing is suggested before a letter is typed").toHaveCount(0);
      await chip.fill(TYPED);
      await expect(suggestion).toBeVisible();
      await expect(suggestion, "a suggestion is only offered, never taken").toHaveAttribute("aria-selected", "false");
      await expect(page.getByText("1 suggestion. Use the arrow keys to pick one.", { exact: true })).toBeAttached();
      await expectAccessible(page, { label: "Admin Tags, a chip another tag uses" });
      await expect(suggestion).toBeVisible();
      await chip.press("Enter");
      await expect(tagSays(page, OTHER, `${TYPED} · No name`), "the letters as typed, not the suggestion's").toBeVisible();
      await expect(tagSays(page, TAG, `${CHIP} · ${NAME}`), "the first tag keeps its own").toBeVisible();
      // Arrow, then Enter, is how the suggestion is taken: into the field, and not yet saved.
      await openTagEdit(page, OTHER);
      await chip.fill(TYPED.slice(0, 3));
      await expect(suggestion).toBeVisible();
      await chip.press("ArrowDown");
      await expect(suggestion).toHaveAttribute("aria-selected", "true");
      await chip.press("Enter");
      await expect(chip).toHaveValue(CHIP);
      await expect(tagSays(page, OTHER, `${TYPED} · No name`), "a pick saves nothing").toBeVisible();

      // ── 6. REFUSED UNDER THE CHIP FIELD, WHICH KEEPS WHAT WAS TYPED ──
      for (const [typed, message] of [
        ["ABCDE", "A chip is at most 4 characters."],
        ["SP", "NeonBinder already uses SP for its own chip. Pick different letters."],
      ] as const) {
        await chip.fill(typed);
        await expect(refusal, "typing clears the last refusal").toHaveCount(0);
        await saveTagButton(other, OTHER).click();
        await expect(refusal).toHaveText(message);
        await expect(chip).toHaveAccessibleDescription(message);
        await expect(chip).toHaveAttribute("aria-invalid", "true");
        await expect(chip, "what was typed is kept").toHaveValue(typed);
        await expect(chip, "a refused chip goes back to its field").toBeFocused();
      }
      await expectAccessible(page, { label: "Admin Tags, a refused chip" });
      await other.getByRole("button", { name: `Discard changes to tag ${OTHER}`, exact: true }).click();
      await expect(chip).toHaveCount(0);
      await expect(tagSays(page, OTHER, `${TYPED} · No name`), "nothing was written").toBeVisible();

      // ── 7. NEITHER CHIP NOR NAME: LEFT OUT. THEN FORGET BOTH ──
      await openTagEdit(page, TAG);
      await expect(chipField(tagRow(page, TAG), TAG)).toHaveValue(CHIP);
      await expect(nameField(tagRow(page, TAG), TAG)).toHaveValue(NAME);
      await chipField(tagRow(page, TAG), TAG).fill("");
      await nameField(tagRow(page, TAG), TAG).fill("");
      await nameField(tagRow(page, TAG), TAG).press("Enter");
      await expect(tagSays(page, TAG, LEFT_OUT)).toBeVisible();
      await expect(tagNotice(page, `${TAG} is now dropped from listings.`)).toBeAttached();
      await forgetTag(page, TAG, "Admin Tags, the Forget dialog open");
      await expect(tagNotice(page, `Forgot ${TAG}.`)).toBeAttached();
      await forgetTag(page, OTHER);
      await expect(tagSays(page, "HC", LEFT_OUT), "the starting tags stand").toBeVisible();
      await expect(tagSays(page, "LL", "LL · League Leaders")).toBeVisible();
    });
  },
);
