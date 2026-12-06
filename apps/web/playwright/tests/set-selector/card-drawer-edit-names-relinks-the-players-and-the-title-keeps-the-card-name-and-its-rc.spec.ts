// ONE FEATURE (R1, NEO-706, NEO-742): in the Set Builder card drawer the card's own name is the
// title's subject. "Edit names" rewrites only the players (it opens on their printed names; a name
// one player answers to relinks by itself, a name nobody answers to waits and turns the card pink in
// the Tidy Up pill), and leaves Card name alone, so the regenerated title keeps the card name where
// the players go. A tag the card name already says is not added again: a name ending "RC" on a
// rookie card titles RC once and no "Rookie"; the same card with a name that does not say it gets
// the RC chip's words. When an Edit names save respells a name the card name holds as whole words,
// the drawer offers "Apply to card name", which swaps just that part into Card name; any other save
// offers nothing.
//
// Jason (NEO-706): "Just raw edit of the text and process as if a new name was given." Jason
// (NEO-742): the card's name is its record; the pencil edits only players; the card name stands
// where the players go in the title, and a tag the name already says (e.g. "RC") is not added
// again, with no "Rookie" after it. Jason (NEO-742): "always use Card Name in generation"; the card
// name takes a fixed spelling only when the operator applies it.
//
// The operator meets it like this:
//   1. A two-row checklist; the walk makes `Kai Cdp<t>` on #1 and `Lee Cdq<t>` on #2 (both team
//      cells blank: "No team on this card") and ends with nothing pink, so no pill.
//   2. #1's drawer: Kai is its player, Card name `Kai Cdp<t>`, the title names Kai. Under the
//      Players picker Kai's printed name reads `Kai Cdp<t>` with an "Edit names" pencil; the
//      "Names on this card" field holds that printed name. The operator types
//      `Lee Cdq<t> / Max Crd<t>` (Max misspelt) and presses Enter.
//   3. The drawer says "Saved names. Linked Lee Cdq<t>.", the pencil has focus again, Lee is #1's
//      player and Kai's chip is gone, Card name is still `Kai Cdp<t>`, the players' line reads the
//      new text, Regenerate titles the card `… Kai Cdp<t> #1 …` (no Lee), and the description, which
//      lists the players, names Lee. One name became two, so no "Apply to card name". The pencil
//      reopens on the players' text.
//   4. Card name `Max Crd<t> MGR` (the misspelt player plus MGR). Edit names respells Lee only
//      (`Lee Cqd<t> / Max Crd<t>`): the card name never held Lee, so once the field closes there is
//      no "Apply to card name". Edit names again, `Lee Cdq<t> / Max Cdr<t>` (Lee back, Max fixed):
//      the card name holds Max's old spelling, so the blue "Apply to card name" appears (axe on the
//      drawer with it). Clicking it: "Saved Card name", Card name reads `Max Cdr<t> MGR` and has
//      focus, the button is gone, Regenerate titles the card `… Max Cdr<t> MGR #1 …`, and "Title
//      built from" shows that as a Card name chip.
//   5. Card name `Kai Cdp<t> RC`, the RC chip on, Regenerate: `… Kai Cdp<t> RC #1 …`, RC once, no
//      Rookie. Card name back to `Kai Cdp<t>`, Regenerate: `… Kai Cdp<t> #1 RC Rookie …`.
//   6. Closing the drawer, the pill counts #1: Max waits on the operator (pink).
//
// The expected titles come from `assessListingTitle` (convex/features/generateListing.ts) over
// token lengths 7-13: "Insert", "#" and the sport are length-dependent quiet cuts (optional groups);
// the card name (MGR included), RC and Rookie are kept at every length.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `cdn`/`cdo` prefixes; R7a): a per-attempt sport
// `cdn<token>` › 2026 › Topps › `cdo<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted two-row checklist, no Match Cards, no BSC) and no name
// reaches Wikidata (the sport has no mapping). Every name carries the attempt token, so it is not
// fresh-only. Nothing is deleted; the sport, its rows, the two cards and the two players stand.
import type { Locator } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { cardDescription, cardTitle, closeCardDrawer, openCardDrawer, playerChip } from "../../support/also-pictured";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  expectTidyEndScreen,
  finishTidyWalk,
  needsYouPill,
  settleWalkAfterCommit,
  tidyUpName,
  tidyWalk,
  walkAnsweringEverything,
} from "../../support/tidy-walk";

const YEAR = "2026";

test(
  "Card drawer — Edit names relinks only the players and the regenerated title keeps the card's own name in their place, saying a tag the name already says once",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `cdn${T}`;
    const SET = `cdo${T}`;
    const KAI = `Kai Cdp${T}`;
    const LEE = `Lee Cdq${T}`;
    const MAX = `Max Cdr${T}`;
    // Max as first typed, misspelt; the card name is later given that spelling plus MGR.
    const MAX_TYPO = `Max Crd${T}`;
    const TYPED = `${LEE} / ${MAX_TYPO}`;
    const CARD_TYPO = `${MAX_TYPO} MGR`;
    const CARD_FIXED = `${MAX} MGR`;
    // A same-count respelling of Lee only, a name the card name never held.
    const LEE_RESPELT = `Lee Cqd${T} / ${MAX_TYPO}`;
    // Lee back, Max's spelling fixed: the players' final text.
    const EDITED = `${LEE} / ${MAX}`;
    const names = (name: string) => new RegExp(escapeRe(name));
    /** The whole title with `middle` between the type word and the sport (assessListingTitle). */
    const titleWith = (middle: string) =>
      new RegExp(`^${YEAR} Topps ${escapeRe(SET)} Base (Insert )?${middle}( ${escapeRe(SPORT)})?$`);
    /** The players' printed names beside the pencil, a paragraph of its own (the player chip reads the same name). */
    const namesLine = (scope: Locator, text: string) =>
      scope.getByRole("paragraph").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) });
    /** The drawer's save line, or it with the description rebuild a Regenerate is still listening for. */
    const savedLine = (text: string) => new RegExp(`^${escapeRe(text)}(\\. Description rebuilt)?$`);

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── STEP 1 (FIXTURE): the hand-made leaf, its two cards, both players made in the walk ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${KAI},\n2,${LEE},\n`, 2);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/^Saved 2 cards\./).first(), { opens: true });
    expect(opened, "both names are new, so the walk opened").toBe(true);
    await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    const tally = await walkAnsweringEverything(page, { noTeam: "noTeamOnCard" });
    expect(tally.players, "the walk made Kai and Lee").toBe(2);
    await expectTidyEndScreen(page, { fixed: 2 });
    await finishTidyWalk(page);
    // R2: the pill's absence is paired with the open checklist's own card below.
    await expect(needsYouPill(page), "nothing is left to fix").toHaveCount(0);

    // ── STEP 2: #1's drawer, linked to Kai; open Edit names ──
    const drawer = await openCardDrawer(page, "1");
    const editNames = drawer.getByRole("button", { name: "Edit names", exact: true });
    const field = drawer.getByRole("textbox", { name: "Names on this card", exact: true });
    const cardName = drawer.getByRole("textbox", { name: "Card name", exact: true });
    const chip = (name: string) =>
      drawer.getByRole("group", { name: "Card attributes" }).getByRole("button", { name: `Toggle ${name}`, exact: true });
    const saved = (text: string) => drawer.getByRole("status").getByText(savedLine(text));
    const applyToCardName = drawer.getByRole("button", { name: "Apply to card name", exact: true });
    const builtFrom = drawer.getByRole("list", { name: "Title built from", exact: true }).getByRole("listitem");
    const regenerate = async () => {
      // Waits out the row's busy state (aria-disabled, QUICK gotchas).
      await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    };
    await expect(playerChip(drawer, KAI)).toBeVisible();
    await expect(cardName).toHaveValue(KAI);
    await expect(cardTitle(drawer)).toHaveValue(titleWith(`${escapeRe(KAI)} #?1`));
    await expect(namesLine(drawer, KAI), "Kai's printed name sits beside the pencil").toBeVisible();
    await editNames.click();
    await expect(field, "the field holds the player's printed name").toHaveValue(KAI);
    await expect(field).toBeFocused();
    await expectAccessible(page, { within: drawer, label: "Card drawer, Edit names field open" });

    // ── STEP 3: save the new names; Lee relinks, Kai's chip goes, the card name stays ──
    await field.fill(TYPED);
    await field.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: new RegExp(`^Saved names\\. Linked ${escapeRe(LEE)}\\.$`) }).first(),
      "the drawer says what the save did",
    ).toBeVisible();
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(editNames, "the pencil has focus again").toBeFocused();
    await expect(playerChip(drawer, LEE), "Lee, one player by that name, relinked by itself").toBeVisible();
    await expect(playerChip(drawer, KAI), "Kai is no longer the card's player").toHaveCount(0);
    await expect(namesLine(drawer, TYPED), "the players' new names sit beside the pencil").toBeVisible();
    // One name became two: no spelling to swap (the field closed only after the save recorded it).
    await expect(applyToCardName, "a split is no respelling").toHaveCount(0);
    await expect(cardName, "Edit names never writes the card name").toHaveValue(KAI);
    await expect(cardDescription(drawer), "the description lists the new player").toHaveValue(names(LEE));
    await regenerate();
    await expect(cardTitle(drawer), "the title keeps the card name where the players go, and names no Lee").toHaveValue(
      titleWith(`${escapeRe(KAI)} #?1`),
    );
    await expect(cardTitle(drawer)).not.toHaveValue(names(LEE));
    await expectAccessible(page, { within: drawer, label: "Card drawer, names saved and relinked" });
    // The pencil reopens on the players' text, not on the card name.
    await editNames.click();
    await expect(field, "the field holds the players' printed names, not the card name").toHaveValue(TYPED);
    await field.press("Escape");
    await expect(field).toHaveCount(0);

    // ── STEP 4: the card name holds Max's misspelling; fixing it offers Apply to card name, which swaps just that part ──
    await cardName.fill(CARD_TYPO);
    await cardName.press("Enter");
    await expect(saved("Saved Card name")).toBeVisible();
    // The negative: a same-count respelling of a name the card name never held offers nothing.
    await editNames.click();
    await expect(field).toHaveValue(TYPED);
    await field.fill(LEE_RESPELT);
    await field.press("Enter");
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(namesLine(drawer, LEE_RESPELT), "the players' line reads Lee's new spelling").toBeVisible();
    // The field closes only after the save recorded before and after, so an offer would be on screen now.
    await expect(applyToCardName, "the card name never held Lee's old spelling").toHaveCount(0);
    await expect(cardName).toHaveValue(CARD_TYPO);
    // The positive: Lee back as he was, Max's spelling fixed. The card name holds Max's old spelling.
    await editNames.click();
    await expect(field, "the field opens on the players' text, in the order the swap reads it").toHaveValue(LEE_RESPELT);
    await field.fill(EDITED);
    await field.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: new RegExp(`^Saved names\\. Linked ${escapeRe(LEE)}\\.$`) }).first(),
      "Lee relinked by himself",
    ).toBeVisible();
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(applyToCardName, "the card name holds Max's old spelling: Apply to card name").toBeVisible();
    await expect(cardName, "Edit names alone leaves the card name").toHaveValue(CARD_TYPO);
    await expectAccessible(page, { within: drawer, label: "Card drawer, Apply to card name offered" });
    await applyToCardName.click();
    await expect(saved("Saved Card name"), "the click saves through the Card name field's own write").toBeVisible();
    await expect(cardName, "only Max's spelling changed; MGR is kept").toHaveValue(CARD_FIXED);
    await expect(cardName, "focus goes to the field the click changed").toBeFocused();
    await expect(applyToCardName, "the offer goes once applied").toHaveCount(0);
    await regenerate();
    await expect(cardTitle(drawer), "the title carries the fixed card name").toHaveValue(titleWith(`${escapeRe(CARD_FIXED)} #?1`));
    await expect(cardTitle(drawer), "the old spelling is gone from the title").not.toHaveValue(names(MAX_TYPO));
    await expect(
      builtFrom.filter({ hasText: new RegExp(`^Card name\\s*${escapeRe(CARD_FIXED)}$`) }),
      "the title's chips show the fixed card name",
    ).toHaveCount(1);

    // ── STEP 5: a card name that says RC, on a rookie card: RC once, no Rookie ──
    await cardName.fill(`${KAI} RC`);
    await cardName.press("Enter");
    await expect(saved("Saved Card name")).toBeVisible();
    await expect(chip("RC")).toHaveAttribute("aria-pressed", "false");
    await drawer.getByRole("group", { name: "Card attributes" }).getByRole("button", { name: "Toggle RC", exact: true, disabled: false }).click();
    await expect(chip("RC")).toHaveAttribute("aria-pressed", "true");
    await expect(saved("Saved Attributes")).toBeVisible();
    await regenerate();
    await expect(cardTitle(drawer), "the name's RC stands for the chip: said once").toHaveValue(
      titleWith(`${escapeRe(KAI)} RC #?1`),
    );
    await expect(cardTitle(drawer), "no Rookie after a name that says RC").not.toHaveValue(/Rookie/);
    await expect(namesLine(drawer, EDITED), "the card name is not the players' line").toBeVisible();
    // A card name that does not say it: the RC chip's own words come back.
    await cardName.fill(KAI);
    await cardName.press("Enter");
    await expect(saved("Saved Card name")).toBeVisible();
    await regenerate();
    await expect(cardTitle(drawer), "a name without RC gets the chip's RC").toHaveValue(
      titleWith(`${escapeRe(KAI)} #?1 RC Rookie`),
    );

    // ── STEP 6: Max waits on the operator: #1 counts in the pill, pink ──
    await closeCardDrawer(drawer);
    await expect(needsYouPill(page), "Max is a new name on #1").toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
