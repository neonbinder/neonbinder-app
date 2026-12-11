// NEO-743 (R1): a card-type chip says what kind of card it is (Team Card,
// League Leaders ...), so it is in the card's description and never in its
// listing title. A card hand-added with a team and no player is born a team
// card (TC pressed); turning on LL, IR and PB and pressing Regenerate leaves
// every chip out of the title while the description says "Team Card (TC).",
// "League Leaders (LL).", "Instant Replay (IR)." and "Pro Bowl (PB).". MGR is
// a toggle too. TC turned off leaves the description
// (LL stays); 1st turned on joins the description and not the title; each
// chip's long form is its accessible description; the chips are the stored
// record (a reload reads them back); the group's last chip fits on screen.
// The drawer's chips sit in three sections, in order: the "Card attributes"
// group (RC and the other traits, each named on hover), the "Subset
// attributes" group (MGR and the card-type chips) and the "Listable" list
// (where the card can be listed: BSC only with a BSC link, so off on this
// hand-made card; eBay and MySlabs always on. The chips read only their
// names; the state is colour plus screen-reader-only ", on" / ", off", NEO-793).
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

    // NEO-743: three chip sections, in reading order. The anchored regex takes
    // exactly the two groups, the list is the third, and `or` returns them in
    // document order, so nth(i) proves the order.
    const listable = drawer.getByRole("list", { name: "Listable", exact: true });
    const chipSections = drawer
      .getByRole("group", { name: /^(Card attributes|Subset attributes)$/ })
      .or(listable);
    await expect(chipSections).toHaveCount(3);
    await expect(chipSections.nth(0)).toHaveAccessibleName("Card attributes");
    await expect(chipSections.nth(1)).toHaveAccessibleName("Subset attributes");
    await expect(chipSections.nth(2)).toHaveAccessibleName("Listable");
    const cardChips = drawer.getByRole("group", { name: "Card attributes", exact: true });
    // The card-type chips (TC, LL, 1st) and MGR are Subset attributes.
    const chips = drawer.getByRole("group", { name: "Subset attributes", exact: true });
    const chip = (name: string) => chips.getByRole("button", { name: `Toggle ${name}`, exact: true });
    const saved = drawer.getByRole("status").getByText(/^Saved Attributes$/);
    // A toggle within 10 s of a Regenerate appends ". Description rebuilt" to
    // the save line (NEO-693 drawer).
    const savedAfterRegenerate = drawer
      .getByRole("status")
      .getByText(/^Saved Attributes(\. Description rebuilt)?$/);
    const regenerate = () =>
      drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    const title = drawer.getByRole("textbox", { name: "Card title" });
    const description = drawer.getByRole("textbox", { name: "Card description" });

    // Born a team card: TC pressed, the other card-type chips offered and off.
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "false");
    // Hovering a chip shows its long form (its title).
    await expect(chips.getByTitle("Team Card", { exact: true })).toHaveAccessibleName("Toggle TC");
    // MGR is a toggle now, not a read-only token, and a Subset attribute: it
    // is not among the Card attributes (whose RC is there, named on hover).
    await expect(chip("MGR")).toHaveAttribute("aria-pressed", "false");
    await expect(chip("MGR")).not.toHaveAttribute("aria-disabled", "true");
    await expect(cardChips.getByRole("button", { name: "Toggle RC", exact: true })).toBeVisible();
    await expect(cardChips.getByRole("button", { name: "Toggle MGR", exact: true })).toHaveCount(0);
    await expect(cardChips.getByTitle("Rookie Card", { exact: true })).toHaveAccessibleName("Toggle RC");
    // Listable: this hand-made card has no BSC link, so BSC is off; eBay and
    // MySlabs are always on. The chips show only their names (NEO-793); the
    // state is colour plus screen-reader-only text: each chip reads "<name>,
    // on|off", BSC with its long form between ("BSC (BuySportsCards), off").
    // The text matchers read the whole text, sr-only spans included.
    const listedChips = listable.getByRole("listitem");
    const listed = (re: RegExp) => listedChips.filter({ hasText: re });
    await expect(listed(/^BSC \(BuySportsCards\), off$/)).toBeVisible();
    await expect(listed(/^BSC \(BuySportsCards\), on$/)).toHaveCount(0);
    await expect(listed(/^eBay, on$/)).toBeVisible();
    await expect(listed(/^MySlabs, on$/)).toBeVisible();
    // Exactly three, in this order.
    await expect(listedChips).toHaveCount(3);
    await expect(listedChips).toHaveText(["BSC (BuySportsCards), off", "eBay, on", "MySlabs, on"]);
    // What a screen reader is told the BSC chip is: its name, long form and state.
    await expect(listed(/^BSC /)).toHaveAccessibleName("BSC (BuySportsCards), off");
    await expectAccessible(page, { within: chips, label: "Subset attributes with the card-type chips" });

    // LL on (the toggle waits out the row's busy state, QUICK gotchas).
    await chips.getByRole("button", { name: "Toggle LL", exact: true, disabled: false }).click();
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "true");
    await expect(saved).toBeVisible();
    // IR and PB on too, each named on hover by its long form. aria-pressed reads
    // the stored row, so its flip is each save's proof.
    for (const [abbr, long] of [
      ["IR", "Instant Replay"],
      ["PB", "Pro Bowl"],
    ] as const) {
      await expect(chips.getByTitle(long, { exact: true })).toHaveAccessibleName(`Toggle ${abbr}`);
      await expect(chip(abbr)).toHaveAttribute("aria-pressed", "false");
      await chips.getByRole("button", { name: `Toggle ${abbr}`, exact: true, disabled: false }).click();
      await expect(chip(abbr)).toHaveAttribute("aria-pressed", "true");
    }

    // Regenerate rebuilds the title and the description (NEO-535). The
    // description lines are the proof the rebuild landed; then the title,
    // rebuilt from the same chips, names neither.
    await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    await expect(description).toHaveValue(/^Team Card \(TC\)\.$/m);
    await expect(description).toHaveValue(/^League Leaders \(LL\)\.$/m);
    await expect(description).toHaveValue(/^Instant Replay \(IR\)\.$/m);
    await expect(description).toHaveValue(/^Pro Bowl \(PB\)\.$/m);
    await expect(title).toHaveValue(new RegExp(`#${escapeRe(num)}\\b`));
    await expect(title).toHaveValue(new RegExp(escapeRe(team)));
    await expect(title).not.toHaveValue(/\bTC\b/);
    await expect(title).not.toHaveValue(/\bLL\b/);
    await expect(title).not.toHaveValue(/\bIR\b/);
    await expect(title).not.toHaveValue(/\bPB\b/);
    await expect(drawer.getByRole("button", { name: "Regenerate card title", exact: true })).toBeVisible();
    // The whole drawer, so its three chip groups (Card, Subset, Listable) too.
    await expectAccessible(page, {
      within: drawer,
      label: "Card drawer with Card, Subset and Listable chips after Regenerate with TC, LL, IR and PB on",
    });

    // Each card-type chip's long form is its accessible description; the
    // visible text and the name stay the abbreviation.
    await expect(chip("TC")).toHaveAccessibleDescription("Team Card");

    // TC off: the next Regenerate drops its description line; LL's stays.
    // aria-pressed reads the stored row, so its flip is the save's proof.
    await chips.getByRole("button", { name: "Toggle TC", exact: true, disabled: false }).click();
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "false");
    await expect(savedAfterRegenerate).toBeVisible();
    await regenerate();
    await expect(description).not.toHaveValue(/^Team Card \(TC\)\.$/m);
    await expect(description).toHaveValue(/^League Leaders \(LL\)\.$/m);
    await expect(title).not.toHaveValue(/\bLL\b/);

    // One more card-type chip: 1st joins the description, never the title.
    await chips.getByRole("button", { name: "Toggle 1st", exact: true, disabled: false }).click();
    await expect(chip("1st")).toHaveAttribute("aria-pressed", "true");
    await expect(savedAfterRegenerate).toBeVisible();
    await regenerate();
    await expect(description).toHaveValue(/^First Card \(1st\)\.$/m);
    await expect(title).toHaveValue(new RegExp(escapeRe(team)));
    await expect(title).not.toHaveValue(/\b1st\b/i);
    // The title is unchanged by either press (no chip of these is in it), so
    // no "Saved Card title" is said; the description line is the landing proof
    // (Regenerate sets the title field before it writes the description).

    // Reload: the chips are the stored record, not drawer state.
    await page.reload();
    await expect(editCardButton(page, num)).toBeVisible({ timeout: LAUNCH_GATE });
    await editCardButton(page, num).click();
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toHaveValue(cardName);
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("1st")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("IR")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("PB")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "false");

    // The group's last chip (1st) wraps onto the screen, never clipped: fully
    // in the viewport once scrolled to, and inside the group's own box. Run
    // on both projects; the mobile width is the one that could clip it.
    const last = chip("1st");
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    const lastBox = await last.boundingBox();
    const groupBox = await chips.boundingBox();
    const viewport = page.viewportSize();
    expect(lastBox, "Toggle 1st has a box").not.toBeNull();
    expect(groupBox, "Subset attributes has a box").not.toBeNull();
    expect(viewport, "the page has a viewport").not.toBeNull();
    if (lastBox && groupBox && viewport) {
      expect(lastBox.x).toBeGreaterThanOrEqual(groupBox.x);
      expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(groupBox.x + groupBox.width);
      expect(lastBox.x).toBeGreaterThanOrEqual(0);
      expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(viewport.width);
    }

    // Close and clean up this attempt's card.
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();
    await deleteCardButton(page, num).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, num).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
