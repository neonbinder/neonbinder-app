// Origin: .maestro/flows/set-selector/signed-by-autofills-from-players.yaml (Maestro suite retired in NEO-341; see git history)
// Signed By auto-fills from the card's players when Autographed flips
// None -> On Card (real Topps Chrome Base card #300; sole writer, SET-REGISTRY).
// NEO-693: the autograph format pills exist only while the card's AU chip is on,
// so the spec turns AU on first (unless the card already carries it), and turning
// it off takes the pills away again. The card ends with AU as it found it (R7).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToBaseVariant, setBuilderReady } from "../../support/set-builder";
import { editCardButton } from "../../support/cards";

test(
  "Signed By auto-fills from the card's players when Autographed flips None → On Card (real Topps Chrome Base, sole-writer)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SENTINEL = `SBSENT-${env.ATTEMPT_ID}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToBaseVariant(page, env);
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeVisible();

    await editCardButton(page, "300").click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await expect(drawer.getByText(/Card #300/)).toBeVisible();

    // Plant a sentinel in Signed By through the features editor.
    const showFeatures = drawer.getByRole("button", { name: "Show features editor" });
    const hideFeatures = drawer.getByRole("button", { name: "Hide features editor" });
    await showFeatures.click();
    await expect(drawer.getByLabel("Card features editor", { exact: true })).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer with the features editor" });
    const signedBy = drawer.getByRole("textbox", { name: "Value for Signed By" });
    await signedBy.fill(SENTINEL);
    await signedBy.press("Enter");
    await expect(signedBy).toHaveValue(SENTINEL);
    await hideFeatures.click();
    await expect(showFeatures).toBeVisible();

    // The format pills are there only while AU is on (NEO-693).
    const sticker = drawer.getByRole("button", { name: /Value for Autographed: Auto \(Sticker\)/ });
    const onCard = drawer.getByRole("button", { name: /Value for Autographed: Auto \(On Card\)/ });
    const au = drawer.getByRole("group", { name: "Card attributes", exact: true }).getByRole("button", {
      name: "Toggle AU",
      exact: true,
    });
    // The drawer's one footer toast; a chip's save names the control it adds or removes.
    const toast = drawer.getByRole("status").filter({ hasText: /^Saved Attributes/ });
    await expect(au).toHaveAttribute("aria-pressed", /^(true|false)$/);
    const startedWithAu = (await au.getAttribute("aria-pressed")) === "true";
    test.info().annotations.push({ type: "card #300 AU at start", description: String(startedWithAu) });
    if (startedWithAu) {
      // R2: the card already carries AU (from its source, or a run that ended before its restore).
      await expect(onCard).toBeVisible();
    } else {
      await expect(onCard).toHaveCount(0);
      await au.click();
      await expect(au).toHaveAttribute("aria-pressed", "true");
      await expect(toast).toHaveText("Saved Attributes. Autograph format choices added");
    }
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

    // Signed By now reads the card's player(s), and the sentinel is gone.
    await showFeatures.click();
    await expect(drawer.getByLabel("Card features editor", { exact: true })).toBeVisible();
    await expect(signedBy).toHaveValue(/Julio/);
    await expect(signedBy).not.toHaveValue(new RegExp(SENTINEL));
    await hideFeatures.click();
    await expect(showFeatures).toBeVisible();

    // AU off takes the format pills away, and the save says so.
    await au.click();
    await expect(au).toHaveAttribute("aria-pressed", "false");
    await expect(toast).toHaveText("Saved Attributes. Autograph format choices removed");
    await expect(onCard).toHaveCount(0);
    await expect(sticker).toHaveCount(0);
    // R7: a card that came with AU leaves with it.
    if (startedWithAu) {
      await au.click();
      await expect(au).toHaveAttribute("aria-pressed", "true");
      await expect(onCard).toBeVisible();
    }

    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeHidden();
  },
);
