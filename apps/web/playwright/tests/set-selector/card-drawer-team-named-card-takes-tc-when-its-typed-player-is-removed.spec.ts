// NEO-923 (R1): a saved card named after its team becomes a team card the moment its
// player comes off. Card #1 is hand-added with the name of its own team and a player on
// it: not a team card (TC off). Its player is removed in the card drawer: TC is pressed,
// the description gains the line "Team Card (TC).", and the stored title is what it was
// (the re-check adds the chip only; Jason, 2026-12-21: "Do not rebuild saved titles").
// Card #2, named "<word> Stadium" with no player and no team, is born with STAD.
//
// Jason, 2026-12-21: "yes lets automate what we can there and update the old cards with
// the automation", "Stadiums typically have a tag too". The server re-check is
// `autoChipsForPatch`, folded into `updateCard`'s patch (the drawer's Players save).
//
// STAD is not a starting tag and an E2E deployment starts with an empty Tags list
// (schema `attributeTags`), so the drawer shows it as a read-only tag pill in "Card
// attributes" (`cardTagPill`), not as a Subset toggle.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `trp`): ONE hand-made set per attempt,
// `trp<token>`, under `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, R9),
// `Insert` › `Base`, no marketplace id beneath it. The team `Trt<token>` (no Location) is
// made in the card form's New team dialog; the player `Ann Trp<token>` is created in the
// form's player picker. Both live in the worker's custom sport, which has no Wikidata
// config, so nothing is looked up and the spec is not fresh-only. R7: both cards are
// deleted at the end; the set, the team and the player stand.
//
// R3: the drill is `drillToCustomSet`, the card form `addCardViaForm` with
// `createTeamInCardForm`, the drawer `openCardDrawer` / `playerChip` / `cardTitle` /
// `cardDescription`, the tag pill `cardTagPill`. The chip contract is the NEO-743
// drawer's (card-type-chips-team-card-born-tc-... owns a team card born TC).
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustomSet, setBuilderReady } from "../../support/set-builder";
import {
  addCardViaForm,
  confirmDeleteCardButton,
  createTeamInCardForm,
  deleteCardButton,
} from "../../support/cards";
import {
  anyPlayerChip,
  cardDescription,
  cardTitle,
  closeCardDrawer,
  openCardDrawer,
  playerChip,
} from "../../support/also-pictured";
import { cardTagPill } from "../../support/tags";

/** The drawer's toggle for a card-type chip (a Subset attribute). */
function typeChip(drawer: Locator, chip: string): Locator {
  return drawer
    .getByRole("group", { name: "Subset attributes", exact: true })
    .getByRole("button", { name: `Toggle ${chip}`, exact: true });
}

/**
 * In the open add-card form, create `name` as a new player through the form's own
 * picker and leave the chip on the card; ends with the picker closed (it covers Submit).
 */
async function createPlayerInCardForm(page: Page, name: string): Promise<void> {
  const trigger = page.getByRole("button", { name: "Add a player to the new card", exact: true });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const find = page.getByRole("textbox", { name: "Find a player for the new card" });
  await find.fill(name);
  await page.getByRole("option", { name: `Create player ${name}`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove player ${name}`, exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Card name", exact: true }).click();
  await expect(find).toBeHidden();
}

test(
  "Card drawer: a card named after its team takes the TC chip when its player is removed, in its description but not its saved title; a stadium card is born STAD (NEO-923)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const token = env.ATTEMPT_TOKEN;
    const set = `trp${token}`;
    const team = `Trt${token}`;
    const player = `Ann Trp${token}`;
    const stadium = `Trs${token} Stadium`;
    const tcLine = /^Team Card \(TC\)\.$/m;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustomSet(page, env, { set, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // #1: named after its team, with a player on it.
    await addCardViaForm(page, {
      cardNumber: "1",
      playerName: team,
      beforeSubmit: async () => {
        await createTeamInCardForm(page, team);
        await createPlayerInCardForm(page, player);
      },
    });

    let drawer = await openCardDrawer(page, "1");
    const title = cardTitle(drawer);
    const description = cardDescription(drawer);
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue(team);
    await expect(playerChip(drawer, player)).toBeVisible();
    await expect(drawer.getByRole("button", { name: `Remove team ${team}`, exact: true })).toBeVisible();
    // A player on the card: not a team card.
    await expect(typeChip(drawer, "TC"), "a card with a player is not a team card").toHaveAttribute("aria-pressed", "false");
    await expect(description).not.toHaveValue(tcLine);
    // The saved title (written at birth, before any TC) is the text the re-check must
    // leave alone: a rebuild would close it with the chip (" TC", NEO-915).
    await expect(title).toHaveValue(new RegExp(`^2026 Topps ${set} .* #1 `));
    await expect(title).not.toHaveValue(/ TC$/);
    const savedTitle = await title.inputValue();

    // The player comes off: the card is now its team's card.
    await playerChip(drawer, player).click();
    await expect(drawer.getByRole("status").getByText(/^Saved Players$/)).toBeVisible();
    await expect(anyPlayerChip(drawer)).toHaveCount(0);
    // aria-pressed reads the stored row, so its flip is the server re-check's proof.
    await expect(typeChip(drawer, "TC"), "TC added by the re-check").toHaveAttribute("aria-pressed", "true");
    await expect(description, "the description says it is a team card").toHaveValue(tcLine);
    await expect(title, "the saved title is not rebuilt").toHaveValue(savedTitle);
    await expectAccessible(page, {
      within: drawer,
      label: "Card drawer after the player came off a team-named card (TC pressed)",
    });

    // Read back from the stored card after a reload.
    await page.reload();
    await expect(page.getByRole("searchbox", { name: "Search cards" })).toBeVisible({ timeout: LAUNCH_GATE });
    drawer = await openCardDrawer(page, "1");
    await expect(typeChip(drawer, "TC")).toHaveAttribute("aria-pressed", "true");
    await expect(cardDescription(drawer)).toHaveValue(tcLine);
    await expect(cardTitle(drawer)).toHaveValue(savedTitle);
    await closeCardDrawer(drawer);

    // #2: a stadium with no player and no team is born STAD.
    await page.getByRole("searchbox", { name: "Search cards" }).fill("");
    await addCardViaForm(page, { cardNumber: "2", playerName: stadium });
    drawer = await openCardDrawer(page, "2");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue(stadium);
    await expect(anyPlayerChip(drawer)).toHaveCount(0);
    await expect(cardTagPill(drawer, "STAD"), "a stadium card is born STAD").toHaveText("STAD");
    // Not a team card: it has no team.
    await expect(typeChip(drawer, "TC")).toHaveAttribute("aria-pressed", "false");
    await expectAccessible(page, { within: drawer, label: "Card drawer of a stadium card born STAD" });
    await closeCardDrawer(drawer);

    // R7: this attempt's two cards go.
    await page.getByRole("searchbox", { name: "Search cards" }).fill("");
    for (const num of ["1", "2"]) {
      await deleteCardButton(page, num).click();
      await confirmDeleteCardButton(page, num).click();
      await expect(deleteCardButton(page, num)).toHaveCount(0);
    }
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
