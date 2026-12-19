// R1, NEO-915: a card tag can be added on Admin -> Tags, above the list Tidy Up fills: the starting
// tags are listed, one is added, named and forgotten there, and a tag that can't be added says why.
//   1. The "Tags" tab lists the 17 starting tags, each "Dropped from listings".
//   2. A tag typed in lower case is added in upper case, dropped from listings, and is still there
//      after a fresh load. Enter adds too: the refusals below are sent with it.
//   3. Refused, each in its own words under the field, which keeps what was typed and has focus: a
//      starting tag ("hc"), the tag just added, and MGR, a chip NeonBinder already has.
//   4. Add name names it; Forget takes it off the list, and the starting tags stand.
//
// R2: a refusal is read from the alert AND from the field it describes.
//
// PARALLEL SAFETY (SET-REGISTRY.md "Tags"): the list is global, so the spec adds and forgets one tag
// of its own (`ownTag`), never touches a starting tag, never counts the list, and its tag goes in a
// finally.
//
// NOT PROVED HERE: rename, its refusal, Match chip, Drop, and a tag's effect on titles (the NEO-743
// phase of tests/set-selector/tidy-up-set-history-links-a-player-across-variants.spec.ts); a
// forgotten STARTING tag staying off the list, the 500-tag cap and the other refusals (unit tests:
// forgetting a starting tag here would change other workers' names). That the list reaches real
// names: tests/set-selector/tag-added-on-admin-comes-off-a-typed-name-and-onto-the-card.spec.ts.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addTag, forgetTag, openTagsTab, ownTag, tagField, tagNotice, tagRow, tagsList, withTagCleanup } from "../../support/tags";

/** Spelled out, not imported from the product: a tag dropped from the starting list is a red here. */
const STARTING = [
  "ACO", "AT", "BC", "CM", "GA", "GM", "HC", "INH", "KYU", "MAS", "MP", "N", "PC", "SAGM", "SC", "SCO", "TA",
];

test(
  "Tags — the starting tags are listed, a tag is added, named and forgotten, and a refused one says why (NEO-915)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const TAG = ownTag(env);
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

    await withTagCleanup(page, TAG, async () => {
      // ── 1. THE TAB AND THE STARTING TAGS ──
      await signIn("/admin");
      await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible({ timeout: LAUNCH_GATE });
      await openTagsTab(page);
      for (const tag of STARTING) {
        await expect(
          tagRow(page, tag).getByText("Dropped from listings", { exact: true }),
          `${tag} is a starting tag, left out of listings`,
        ).toBeVisible();
      }
      await expect(tagRow(page, TAG)).toHaveCount(0);

      // ── 2. ADD, TYPED IN LOWER CASE ──
      await addTag(page, TAG.toLowerCase());
      await expect(tagNotice(page, `Added ${TAG}.`)).toBeAttached();
      await expect(field, "ready for the next one").toHaveValue("");
      await expect(field).toBeFocused();
      await expectAccessible(page, { label: "Admin Tags, the add form and the list" });
      await page.goto("/admin/tags");
      await expect(tagsList(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tagRow(page, TAG).getByText("Dropped from listings", { exact: true }), "stored").toBeVisible();

      // ── 3. REFUSED ──
      await expectRefused("hc", "HC is already on the list.");
      await expectAccessible(page, { label: "Admin Tags, a refused add" });
      await expectRefused(TAG.toLowerCase(), `${TAG} is already on the list.`);
      await expectRefused("MGR", "NeonBinder already knows that tag, so it can't be added.");
      await expect(tagRow(page, "HC"), "HC is listed once").toHaveCount(1);
      await expect(tagRow(page, TAG)).toHaveCount(1);
      await expect(tagRow(page, "MGR"), "MGR was not added").toHaveCount(0);

      // ── 4. NAME IT, THEN FORGET IT ──
      await tagRow(page, TAG).getByRole("button", { name: `Add name to tag ${TAG}`, exact: true }).click();
      const nameBox = tagRow(page, TAG).getByRole("textbox", { name: `Name for tag ${TAG}`, exact: true });
      await expect(nameBox).toBeFocused();
      await nameBox.fill(NAME);
      await nameBox.press("Enter");
      await expect(tagRow(page, TAG).getByText(`Named: ${NAME}`, { exact: true })).toBeVisible();
      await expect(tagNotice(page, `Named ${TAG}: ${NAME}.`)).toBeAttached();
      await forgetTag(page, TAG);
      await expect(tagNotice(page, `Forgot ${TAG}.`)).toBeAttached();
      await expect(tagRow(page, "HC"), "the starting tags stand").toBeVisible();
    });
  },
);
