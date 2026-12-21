// NEO-743, NEO-915 (R1): a card-type chip says what kind of card it is (Team
// Card, League Leaders ...). It is a starting tag with a chip and a name, so its
// chip closes the card's listing title and its name is a line of the
// description. A card hand-added with a team and no player is born a team card
// (TC pressed, " TC" in the title); LL, IR and PB turned on and Regenerate
// pressed, the description says "Team Card (TC).", "League Leaders (LL).",
// "Instant Replay (IR)." and "Pro Bowl (PB).", and the title takes the chips it
// has room for, in the order they were put on. Chips are the first thing a title
// gives up: IR and PB do not fit, so the number, the team and the sport all stay
// and IR and PB are "Left out to fit". TC turned off leaves both texts and the
// room it held goes to IR. 1st turned on joins the description. MGR is a toggle
// too. Each chip's name is its accessible description; the chips are the stored
// record (a reload reads them back); the last of the thirteen fits on screen.
// The drawer's chips sit in three sections, in order: the "Card attributes"
// group (RC and the other traits, each named on hover), the "Subset
// attributes" group (MGR and the chips of the Tags list) and the "Listable" list
// (where the card can be listed: BSC only with a BSC link, so off on this
// hand-made card; eBay and MySlabs always on. The chips read only their
// names; the state is colour plus screen-reader-only ", on" / ", off", NEO-793).
//
// Jason (NEO-915): "All Chips get added to the title of the card".
//
// Title arithmetic, exact on every runner (`assessListingTitle`): the set and the
// team carry the token padded to 12 characters, so the title without a chip is
// 73. " TC" is 76, " TC LL" 79, and a third chip would be 82.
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
  "Card drawer: a team-only card is born TC, and the card-type chips go in the title while it has room and in the description always (NEO-915)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const num = "1";
    // A card name with no word of either chip's long form, so the description
    // asserts below can only pass on the chip lines.
    const cardName = "Roster";
    const token = env.ATTEMPT_TOKEN.padEnd(12, "x");
    const team = `Ckt${token}`;
    const set = `ctk${token}`;
    const plainTitle = `2024 Topps ${set} Base Insert ${cardName} #${num} ${team} Baseball`;
    expect(plainTitle, "the header's title arithmetic").toHaveLength(73);
    const build: CustomTarget = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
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
    // NEO-665: one pill per thing the title gave up; every pill but the last ends in an sr-only ", ".
    const leftOut = drawer.getByRole("list", { name: "Left out to fit", exact: true }).getByRole("listitem");
    const pill = (item: string) => new RegExp(`^${escapeRe(item)}(,\\s*)?$`);

    // Born a team card: TC pressed, the other card-type chips offered and off.
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "false");
    await expect(title, "a team card's title closes with TC").toHaveValue(`${plainTitle} TC`);
    await expect(leftOut).toHaveCount(0);
    // Hovering a chip shows its name (its title).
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

    // Regenerate rebuilds the title and the description (NEO-535): every chip's
    // line in the description, and in the title the chips that fit, after the
    // sport. The two that do not are left out, and nothing else is.
    await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    await expect(description).toHaveValue(/^Team Card \(TC\)\.$/m);
    await expect(description).toHaveValue(/^League Leaders \(LL\)\.$/m);
    await expect(description).toHaveValue(/^Instant Replay \(IR\)\.$/m);
    await expect(description).toHaveValue(/^Pro Bowl \(PB\)\.$/m);
    await expect(title).toHaveValue(`${plainTitle} TC LL`);
    await expect(leftOut).toHaveText([pill("IR"), pill("PB")]);
    await expect(drawer.getByRole("button", { name: "Regenerate card title", exact: true })).toBeVisible();
    // The whole drawer, so its three chip groups (Card, Subset, Listable) too.
    await expectAccessible(page, {
      within: drawer,
      label: "Card drawer with Card, Subset and Listable chips after Regenerate with TC, LL, IR and PB on",
    });

    // Each chip's name is its accessible description; the visible text and the
    // accessible name stay the chip.
    await expect(chip("TC")).toHaveAccessibleDescription("Team Card");

    // TC off: the next Regenerate drops its description line and its letters
    // from the title, where the room goes to IR; LL stays in both.
    // aria-pressed reads the stored row, so its flip is the save's proof.
    await chips.getByRole("button", { name: "Toggle TC", exact: true, disabled: false }).click();
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "false");
    await expect(savedAfterRegenerate).toBeVisible();
    await regenerate();
    await expect(description).not.toHaveValue(/^Team Card \(TC\)\.$/m);
    await expect(description).toHaveValue(/^League Leaders \(LL\)\.$/m);
    await expect(title).toHaveValue(`${plainTitle} LL IR`);
    await expect(leftOut).toHaveText([pill("PB")]);

    // One more card-type chip: 1st joins the description. The title is full, so
    // 1st, the last one put on, is left out of it beside PB.
    await chips.getByRole("button", { name: "Toggle 1st", exact: true, disabled: false }).click();
    await expect(chip("1st")).toHaveAttribute("aria-pressed", "true");
    await expect(savedAfterRegenerate).toBeVisible();
    await regenerate();
    await expect(description).toHaveValue(/^First Card \(1st\)\.$/m);
    await expect(title).toHaveValue(`${plainTitle} LL IR`);
    await expect(leftOut).toHaveText([pill("PB"), pill("1st")]);

    // Reload: the chips are the stored record, not drawer state.
    await page.reload();
    await expect(editCardButton(page, num)).toBeVisible({ timeout: LAUNCH_GATE });
    await editCardButton(page, num).click();
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toHaveValue(cardName);
    await expect(title).toHaveValue(`${plainTitle} LL IR`);
    await expect(chip("LL")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("1st")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("IR")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("PB")).toHaveAttribute("aria-pressed", "true");
    await expect(chip("TC")).toHaveAttribute("aria-pressed", "false");

    // The last of the thirteen (1st; another worker's own chip can sit after it)
    // wraps onto the screen, never clipped: fully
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
