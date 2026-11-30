// ONE FEATURE (R1, NEO-706): in the Set Builder card drawer, "Edit names" rewrites a linked card's own
// text, and the card takes it as its new names: a name one player answers to relinks by itself, a
// name nobody answers to waits (the card turns pink and counts in the Tidy Up pill), and the card's
// title and description are rebuilt from the new names.
//
// Jason (NEO-706): "Just raw edit of the text and process as if a new name was given. it could be a
// checklist or a player or both."
//
// The operator meets it like this:
//   1. A two-row checklist; the walk makes `Kai Cdp<t>` on #1 and `Lee Cdq<t>` on #2 (both team
//      cells blank: "No team on this card") and ends with nothing pink, so no pill.
//   2. #1's drawer: Kai is its player, its title and description name Kai. Under the Players picker
//      the card's text reads `Kai Cdp<t>` with an "Edit names" pencil; the "Names on this card" field
//      holds that text. The operator types `Lee Cdq<t> / Max Cdr<t>` and presses Enter.
//   3. The drawer says "Saved names. Linked Lee Cdq<t> to Lee Cdq<t>.", the pencil has focus again,
//      Lee is #1's player and Kai is gone, the Card name is the new text, and the title and
//      description name Lee and no longer Kai.
//   4. Closing the drawer, the pill counts #1: Max waits on the operator (pink).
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
  "Card drawer — Edit names saves the card's text as its new names: a name one player answers to relinks, a new name turns the card pink in the Tidy Up pill, and the title and description are rebuilt",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `cdn${T}`;
    const SET = `cdo${T}`;
    const KAI = `Kai Cdp${T}`;
    const LEE = `Lee Cdq${T}`;
    const MAX = `Max Cdr${T}`;
    const EDITED = `${LEE} / ${MAX}`;
    const names = (name: string) => new RegExp(escapeRe(name));
    /** The card's own text beside the pencil, a paragraph of its own (the player chip reads the same name). */
    const cardText = (scope: Locator, text: string) =>
      scope.getByRole("paragraph").filter({ hasText: new RegExp(`^${escapeRe(text)}$`) });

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
    await expect(playerChip(drawer, KAI)).toBeVisible();
    await expect(cardTitle(drawer)).toHaveValue(names(KAI));
    await expect(cardDescription(drawer)).toHaveValue(names(KAI));
    const editNames = drawer.getByRole("button", { name: "Edit names", exact: true });
    const field = drawer.getByRole("textbox", { name: "Names on this card", exact: true });
    const cardName = drawer.getByRole("textbox", { name: "Card name", exact: true });
    await expect(cardName).toHaveValue(KAI);
    await expect(cardText(drawer, KAI), "the card's text sits beside the pencil").toBeVisible();
    await editNames.click();
    await expect(field, "the field holds the card's text").toHaveValue(KAI);
    await expect(field).toBeFocused();
    await expectAccessible(page, { within: drawer, label: "Card drawer, Edit names field open" });

    // ── STEP 3: save the new text; Lee relinks, Kai goes, the title and description follow ──
    await field.fill(EDITED);
    await field.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: new RegExp(`^Saved names\\. Linked ${escapeRe(LEE)} to ${escapeRe(LEE)}\\.$`) }).first(),
      "the drawer says what the save did",
    ).toBeVisible();
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(editNames, "the pencil has focus again").toBeFocused();
    await expect(playerChip(drawer, LEE), "Lee, one player by that name, relinked by itself").toBeVisible();
    await expect(playerChip(drawer, KAI), "Kai is no longer on the card").toHaveCount(0);
    await expect(cardName).toHaveValue(EDITED);
    await expect(cardText(drawer, EDITED), "the new text sits beside the pencil").toBeVisible();
    await expect(cardTitle(drawer), "the title is rebuilt with Lee").toHaveValue(names(LEE));
    await expect(cardTitle(drawer), "the title no longer names Kai").not.toHaveValue(names(KAI));
    await expect(cardDescription(drawer), "the description is rebuilt with Lee").toHaveValue(names(LEE));
    await expect(cardDescription(drawer), "the description no longer names Kai").not.toHaveValue(names(KAI));
    await expectAccessible(page, { within: drawer, label: "Card drawer, names saved and relinked" });

    // ── STEP 4: Max waits on the operator: #1 counts in the pill, pink ──
    await closeCardDrawer(drawer);
    await expect(needsYouPill(page), "Max is a new name on #1").toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
