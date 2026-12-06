// NEO-743 (R1): a card-type chip says what kind of card it is (Team Card,
// League Leaders ...), so it is in the card's description and never in its
// listing title. A card hand-added with a team and no player is born a team
// card (TC pressed); turning on LL and pressing Regenerate leaves both chips
// out of the title while the description says "Team Card (TC)." and "League
// Leaders (LL).". MGR is a toggle too.
//
// Jason (NEO-743): "These should not show up in the title, but in the details
// & description yes".
//
// R7a: a per-attempt hand-made set `ctk<token>` under the REAL Baseball ›
// 2024 › Topps, `Insert` › `Base`, no marketplace id anywhere beneath it
// (registered in SET-REGISTRY.md), so the card is this attempt's alone. The
// team `Ckt<token>` is made in the card form's New team dialog (the teams
// table is empty at the start of every run; registered under Team names).
// R7: the card is deleted at the end; the set and the team stand.
//
// R3: the drill is `drillToCustom` (R9), the card form `addCardViaForm` and
// the team `createTeamInCardForm`. The chip contract and the save line are the
// NEO-693 drawer's (`card-trait-chips-drive-title-and-reveal-fields` owns the
// trait chips; this spec owns the card-type chips).
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady, type CustomTarget } from "../../support/set-builder";
import {
  addCardViaForm,
  confirmDeleteCardButton,
  createTeamInCardForm,
  deleteCardButton,
  editCardButton,
  escapeRe,
} from "../../support/cards";

function cardDrawer(page: Page, cardNumber: string): Locator {
  return page.getByRole("dialog", { name: new RegExp(`^Card #${escapeRe(cardNumber)}$`) });
}

test(
  "Card drawer: a team-only card is born TC, and the card-type chips go in the description, never the title",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const num = "1";
    // A card name with no word of either chip's long form, so the description
    // asserts below can only pass on the chip lines.
    const cardName = "Roster";
    const team = `Ckt${env.ATTEMPT_TOKEN}`;
    const build: CustomTarget = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `ctk${env.ATTEMPT_TOKEN}`,
      variantType: "Insert",
      variant: "Base",
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, build);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // A team and no player: the shape of a team card.
    await addCardViaForm(page, {
      cardNumber: num,
      playerName: cardName,
      beforeSubmit: () => createTeamInCardForm(page, team),
    });

    await editCardButton(page, num).click();
    const drawer = cardDrawer(page, num);
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toHaveValue(cardName);

    const chips = drawer.getByRole("group", { name: "Card attributes" });
    const chip = (name: string) => chips.getByRole("button", { name: `Toggle ${name}`, exact: true });
    const saved = drawer.getByRole("status").getByText(/^Saved Attributes$/);
    const title = drawer.getByRole("textbox", { name: "Card title" });
    const description = drawer.getByRole("textbox", { name: "Card description" });

    // Born a team card: TC pressed, the other card-type chips offered and off.
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "false");
    // MGR is a toggle now, not a read-only token.
    await expect(chip("MGR")).toHaveAttribute("aria-pressed", "false");
    await expect(chip("MGR")).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { within: chips, label: "Card attributes with the card-type chips" });

    // LL on (the toggle waits out the row's busy state, QUICK gotchas).
    await chips.getByRole("button", { name: "Toggle LL", exact: true, disabled: false }).click();
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "true");
    await expect(saved).toBeVisible();

    // Regenerate rebuilds the title and the description (NEO-535). The
    // description lines are the proof the rebuild landed; then the title,
    // rebuilt from the same chips, names neither.
    await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    await expect(description).toHaveValue(/^Team Card \(TC\)\.$/m);
    await expect(description).toHaveValue(/^League Leaders \(LL\)\.$/m);
    await expect(title).toHaveValue(new RegExp(`#${escapeRe(num)}\\b`));
    await expect(title).toHaveValue(new RegExp(escapeRe(team)));
    await expect(title).not.toHaveValue(/\bTC\b/);
    await expect(title).not.toHaveValue(/\bLL\b/);
    await expect(drawer.getByRole("button", { name: "Regenerate card title", exact: true })).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer after Regenerate with TC and LL on" });

    // Close and clean up this attempt's card.
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();
    await deleteCardButton(page, num).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, num).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
