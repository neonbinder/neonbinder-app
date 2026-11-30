// Origin: .maestro/flows/set-selector/signed-by-autofills-from-players.yaml (Maestro suite retired in NEO-341; see git history)
// ONE FEATURE (R1): Signed By auto-fills from the card's players when Autographed flips
// None -> a format (Sticker, then None again, then On Card).
// NEO-693: the autograph format pills exist only while the card's AU chip is on, so the spec
// turns AU on first, and turning it off takes the pills away again.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sbf`): a per-attempt hand-made set `sbf<token>` under
// the REAL Baseball › 2024 › Topps (the quick-add player picker searches the set's sport, where
// the catalogue's Baseball rows live), `Insert` › `Base`, ONE card `1` linked to the catalogue's
// George Brett (only READ). No marketplace id anywhere beneath it, so every wait is the 7 s
// budget. The card is DELETED at the end (R7); the set stands.
// Before NEO-693 this spec wrote card #300 of the shared 2024 Topps Chrome Base. Turning AU on
// there left #300 an AU card with no format (pink) for a few seconds, and a parallel build in
// another shard refuses a Base source with any pink card (NEO-661), so the spec moved onto its
// own set: no other flow can see its card.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";

const PLAYER = "George Brett";

test(
  "Signed By auto-fills from the card's players when Autographed flips None → On Card (hand-made card, its AU chip on)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SENTINEL = `SBSENT-${env.ATTEMPT_ID}`;
    const num = "1";

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `sbf${env.ATTEMPT_TOKEN}`,
      variantType: "Insert",
      variant: "Base",
    });
    // The set is this attempt's: its checklist starts empty.
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // Quick-add card 1, linked to the catalogue's George Brett (picked by its full name).
    await page.getByRole("button", { name: "Open add card form" }).click();
    const formName = page.getByRole("textbox", { name: "Card name", exact: true });
    await expect(formName).toBeVisible();
    await page.getByRole("textbox", { name: "Card number", exact: true }).fill(num);
    await page.getByRole("button", { name: "Add a player to the new card" }).click();
    const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
    await findPlayer.fill(PLAYER);
    await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
    // Close the player popover (it covers Submit) by focusing another field.
    await formName.click();
    await expect(findPlayer).toBeHidden();
    await page.getByRole("button", { name: "Submit new card" }).click();
    await expect(formName).toBeHidden();

    await editCardButton(page, num).click();
    const drawer = page.getByRole("dialog", { name: `Card #${num}`, exact: true });
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();

    // Plant a sentinel in Signed By through the features editor.
    const showFeatures = drawer.getByRole("button", { name: "Show features editor" });
    const hideFeatures = drawer.getByRole("button", { name: "Hide features editor" });
    // The editor remembers whether it was left open, so open it only if needed.
    await expect(showFeatures.or(hideFeatures)).toBeVisible();
    if (await showFeatures.isVisible()) await showFeatures.click();
    await expect(drawer.getByLabel("Card features editor", { exact: true })).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer with the features editor" });
    const signedBy = drawer.getByRole("textbox", { name: "Value for Signed By" });
    await signedBy.fill(SENTINEL);
    await signedBy.press("Enter");
    await expect(signedBy).toHaveValue(SENTINEL);
    await hideFeatures.click();
    await expect(showFeatures).toBeVisible();

    // The format pills are there only while AU is on (NEO-693). A hand-added card starts without it.
    const sticker = drawer.getByRole("button", { name: "Value for Autographed: Sticker", exact: true });
    const onCard = drawer.getByRole("button", { name: "Value for Autographed: On card", exact: true });
    const au = drawer.getByRole("group", { name: "Card attributes", exact: true }).getByRole("button", {
      name: "Toggle AU",
      exact: true,
    });
    // The drawer's one footer toast; a chip's save names the control it adds or removes.
    const toast = drawer.getByRole("status").filter({ hasText: /^Saved Attributes/ });
    await expect(au).toHaveAttribute("aria-pressed", "false");
    await expect(onCard).toHaveCount(0);
    await expect(sticker).toHaveCount(0);
    await au.click();
    await expect(au).toHaveAttribute("aria-pressed", "true");
    await expect(toast).toHaveText("Saved Attributes. Autograph format choices added");
    await expect(sticker).toBeVisible();
    await expect(onCard).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer with AU on and its autograph format choices" });

    // Autographed: Sticker on, Sticker off (None), then On Card.
    // Each press is proved before the next, so the second Sticker press reads the stored Sticker.
    await sticker.click();
    await expect(sticker).toHaveAttribute("aria-pressed", "true");
    await sticker.click();
    await expect(sticker).toHaveAttribute("aria-pressed", "false");
    await expect(onCard).toHaveAttribute("aria-pressed", "false");
    await onCard.click();
    await expect(onCard).toHaveAttribute("aria-pressed", "true");

    // Signed By now reads the card's player, and the sentinel is gone.
    await showFeatures.click();
    await expect(drawer.getByLabel("Card features editor", { exact: true })).toBeVisible();
    await expect(signedBy).toHaveValue(PLAYER);
    await hideFeatures.click();
    await expect(showFeatures).toBeVisible();

    // AU off takes the format pills away, and the save says so.
    await au.click();
    await expect(au).toHaveAttribute("aria-pressed", "false");
    await expect(toast).toHaveText("Saved Attributes. Autograph format choices removed");
    await expect(onCard).toHaveCount(0);
    await expect(sticker).toHaveCount(0);

    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();

    // R7: the attempt's card goes; the set stands.
    await deleteCardButton(page, num).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, num).click();
    await expect(editCardButton(page, num)).toHaveCount(0);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
