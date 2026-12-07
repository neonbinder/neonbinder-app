// Origin: .maestro/flows/set-selector/checklist-renders-rich-fields.yaml (Maestro suite retired in NEO-341; see git history)
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToBaseVariant, setBuilderReady } from "../../support/set-builder";
import { editCardButton } from "../../support/cards";

test(
  "Checklist — card rows render card number, sub-line, attribute badges, and platform badges",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // The seed pre-synced the 2024 Topps Chrome Base checklist.
    await drillToBaseVariant(page, env);

    // A card row's number cell: "#123" on its own (a column's twin notice
    // reads "Anime (SportLots #378117, #378118)", which is not a card row).
    await expect(page.getByText(/^#\d\S*$/).first()).toBeVisible();

    // The BSC platform badge is on marketplace-sourced rows. (The SL badge is
    // deliberately not asserted: the list opens on the SL-less tail.)
    await expect(page.getByText("BSC", { exact: true }).first()).toBeVisible();

    // A rookie badge exists somewhere in the base checklist.
    await expect(page.getByText("RC", { exact: true }).first()).toBeVisible();

    // The populated checklist is a new state: check it, rows and badges included.
    await expectAccessible(page, { label: "Base checklist with rich card rows" });

    // NEO-345: BSC's RC token is read into NB's vocabulary at the sync (it stays
    // "RC", and the card is a rookie), so a rookie card's drawer shows the RC chip
    // pressed. The search box narrows the virtualised list to the rookie cards
    // (client-side, writes nothing); opening the drawer and leaving it writes
    // nothing either, so the set stays read-only here.
    await page.getByRole("searchbox", { name: "Search cards" }).fill("rookie");
    await expect(page.getByText(/^[0-9]+ of [0-9]+ cards?$/)).toBeVisible();
    await page.getByRole("button", { name: /^Edit card / }).first().click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Toggle RC" })).toHaveAttribute("aria-pressed", "true");
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeHidden();

    // NEO-693: a card BSC marks as a variation (its VAR token, with the variation's name) is born
    // a variation: the seed's real fetch-and-build gave #300b (BSC's own "#300b", "Image
    // Variation; Wearing sunglasses"; the publisher's checklist names no variation) the VAR chip,
    // pressed, and the name in Card variation. Read-only, like the RC check above.
    await page.getByRole("searchbox", { name: "Search cards" }).fill("300b");
    await editCardButton(page, "300b").click();
    const variationDrawer = page.getByRole("dialog", { name: "Card #300b", exact: true });
    await expect(variationDrawer.getByRole("textbox", { name: "Card name" })).toBeVisible();
    await expect(
      variationDrawer
        .getByRole("group", { name: "Card attributes", exact: true })
        .getByRole("button", { name: "Toggle VAR", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(variationDrawer.getByRole("textbox", { name: "Card variation", exact: true })).toHaveValue(
      "Image Variation; Wearing sunglasses",
    );
    // NEO-743: BSC marks #300b with no ASR, so it is no All-Star (the pair of the #36 check below).
    // AS is a Subset attribute (the card-type chips); VAR above stays a Card attribute.
    await expect(
      variationDrawer
        .getByRole("group", { name: "Subset attributes", exact: true })
        .getByRole("button", { name: "Toggle AS", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await variationDrawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(variationDrawer).toBeHidden();

    // NEO-743: BSC's ASR (All-Star Rookie) is read as NB's AS chip at the sync (Jason: "AS |
    // All-Star (also BSC's ASR, All-Star Rookie)"). The seed's real fetch gave #36 (Gunnar
    // Henderson, BSC "ASR" in the recorded results) the AS chip, pressed, and BSC's own spelling
    // is not kept as a chip of its own. Read-only, like the checks above.
    await page.getByRole("searchbox", { name: "Search cards" }).fill("36");
    await editCardButton(page, "36").click();
    const allStarDrawer = page.getByRole("dialog", { name: "Card #36", exact: true });
    await expect(allStarDrawer.getByRole("textbox", { name: "Card name" })).toHaveValue("Gunnar Henderson");
    const allStarChips = allStarDrawer.getByRole("group", { name: "Subset attributes", exact: true });
    await expect(allStarChips.getByRole("button", { name: "Toggle AS", exact: true })).toHaveAttribute("aria-pressed", "true");
    // No "ASR" anywhere in the drawer: not a toggle, and not a read-only pill
    // (those sit among the Card attributes).
    await expect(allStarDrawer.getByText("ASR", { exact: true })).toHaveCount(0);
    await allStarDrawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(allStarDrawer).toBeHidden();
  },
);
