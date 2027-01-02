// R1 - ONE feature (NEO-1099): what a crowded listing title gives up first, and how it spells the
// person it keeps. In the cut order's own words (`planCuts` in convex/features/generateListing.ts):
//   * a team goes before "Rookie" shortens to "RC" (NEO-1042), so "RC" for "Rookie" is only ever
//     seen with the team already out;
//   * Jr/Sr/II/III goes before the team;
//   * a first name goes before AUTO, even under an insert that says "Signatures" (NEO-1025);
//   * a person's initials lose their periods together, "T.J." to "TJ", never "TJ." or "T.J"
//     (NEO-1046);
//   * a card name that differs from its linked player's only in punctuation is printed as the
//     player spells it, and any other name as typed (NEO-1081, NEO-1000).
//
// R2 - every title is a whole-value match, with its exact "Left out to fit" pills.
//   #2 with the order that shortened "Rookie" ahead of the team reads "RC ... <team>" at 80 and
//      fails; its longer name then does need "RC", which proves the shortening still happens.
//   #3 with AUTO given up first beside "Signatures" keeps "Bartholomew" and fails.
//   #8 needs two characters: periods trimmed one at a time take the "#" and leave "T.J" or "TJ.".
//   #6 printed as typed reads "TJ" and fails; "Doc" printed as the player's name fails too.
//
// Title arithmetic - computed with the builder itself (`assessListingTitle`) and exact on every
// runner: each minted word is padded to one length. "Insert" and the sport ("E2E Test Sport 8" or
// "... 12") are quiet cuts, and no title below has room for the sport at either length.
//   Under "Gridiron Glimmer" (the set and the insert are 43), the player "T.J. <13> III" is 22:
//     #6  76 with "Insert"; "Doc" is one shorter.
//     #8  its 14-character number makes 82 once "Insert" and the sport are out: "TJ" makes it 80.
//     #5  84 with its 14-character team, and the trims save 3: "III" goes, 80, nothing trimmed.
//   Under "Rookie Horizon Signatures" (52):
//     #2  "Harvest Night" and the team are 84, the trims save 2: the team goes (69) and "Insert"
//         fits again (76). "Harvest Night Grand Opening" is 83 without the team: "RC", 79.
//     #3  "Bartholomew <13>", AUTO and /25 are 90. "RC" and the number are not enough; without the
//         first name it is 71, and the number and "Rookie" both come back (78).
//
// R7a / data isolation - everything is this attempt's own and stands afterwards (SET-REGISTRY.md,
// `tco`): the set, two players and one team, all under the worker's custom sport, which has no
// Wikidata sport, so no name is looked up.
//
// Desktop and mobile - the same controls on both; nothing branches.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { createTeamInCardForm, editCardButton } from "../../support/cards";
import { drillToCustomSet, setBuilderReady } from "../../support/set-builder";
import { titleDrawer } from "../../support/title-drawer";

const GLIMMER = "Gridiron Glimmer";
const HORIZON = "Rookie Horizon Signatures";
/** 14 characters, so card #8's title is 82 with its "#". */
const LONG_NUMBER = "8-202600000008";

test(
  "Listing titles - a crowded title gives up III before the team, the team before Rookie shortens to RC, and a first name before AUTO, and spells a player's initials whole",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `tco${T}`.padEnd(15, "x");
    const surname = `Q${T}`.padEnd(13, "x");
    const initials = `T.J. ${surname} III`;
    const firstNamed = { first: "Bartholomew", last: `R${T}`.padEnd(13, "x") };
    const longName = `${firstNamed.first} ${firstNamed.last}`;
    const team = `K${T}`.padEnd(14, "x");
    expect([SET, surname, firstNamed.last, team].map((s) => s.length), "one length on every runner").toEqual([
      15, 13, 13, 14,
    ]);

    const glimmer = `2026 Topps ${SET} ${GLIMMER}`;
    const horizon = (rookie: "Rookie" | "RC") => `2026 Topps ${SET} ${rookie} Horizon Signatures`;
    const titles = {
      spelledAsPlayer: `${glimmer} Insert T.J. ${surname} III #6`,
      spelledAsTyped: `${glimmer} Insert Doc ${surname} III #6`,
      initialsTogether: `${glimmer} TJ ${surname} III #${LONG_NUMBER}`,
      suffixBeforeTeam: `${glimmer} T.J. ${surname} #5 ${team}`,
      teamBeforeRc: `${horizon("Rookie")} Insert Harvest Night #2`,
      rcAfterTeam: `${horizon("RC")} Harvest Night Grand Opening #2`,
      firstNameBeforeAuto: `${horizon("Rookie")} ${firstNamed.last} #3 AUTO /25`,
    };
    expect(Object.values(titles).map((title) => title.length)).toEqual([76, 75, 80, 80, 76, 79, 78]);

    const card = titleDrawer(page);
    const nameBox = page.getByRole("textbox", { name: "Card name", exact: true });
    /** A card linked to `player`, minted by the first card that names them. No `name`: the player titles it. */
    const addCard = async (
      number: string,
      player: string,
      { isNew = false, name, onForm }: { isNew?: boolean; name?: string; onForm?: () => Promise<void> } = {},
    ) => {
      await page.getByRole("button", { name: "Open add card form" }).click();
      await expect(nameBox).toBeVisible();
      await page.getByRole("textbox", { name: "Card number", exact: true }).fill(number);
      await page.getByRole("button", { name: "Add a player to the new card" }).click();
      const find = page.getByRole("textbox", { name: "Find a player for the new card" });
      await find.fill(player);
      await page.getByRole("option", { name: `${isNew ? "Create player" : "Add"} ${player}`, exact: true }).click();
      await expect(page.getByRole("button", { name: `Remove player ${player}` })).toBeVisible();
      // Another field closes the player search, which covers the ones below it.
      await nameBox.click();
      await expect(find).toBeHidden();
      if (name) await nameBox.fill(name);
      if (onForm) await onForm();
      await page.getByRole("button", { name: "Submit new card" }).click();
      await expect(nameBox).toBeHidden();
      await expect(editCardButton(page, number)).toBeVisible();
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustomSet(page, env, { set: SET, variant: GLIMMER });

    // ── #6: the player's own spelling, unless the card's name is a different one ──
    await addCard("6", initials, { isNew: true, name: `TJ ${surname} III` });
    await card.open("6");
    await expect(nameBox).toHaveValue(`TJ ${surname} III`);
    await card.expectTitle(titles.spelledAsPlayer);
    await expectAccessible(page, { within: card.drawer, label: "Card drawer, a name spelled as its linked player" });
    await card.setName(`Doc ${surname} III`);
    await card.regenerate();
    await card.expectTitle(titles.spelledAsTyped);
    await card.close();

    // ── #8: two characters over, and the initials give both ──
    await addCard(LONG_NUMBER, initials);
    await card.open(LONG_NUMBER);
    await card.expectTitle(titles.initialsTogether);
    await card.close();

    // ── #5: "III" is what makes room for the whole team, and is not listed as left out ──
    await addCard("5", initials, { onForm: () => createTeamInCardForm(page, team) });
    await card.open("5");
    await card.expectTitle(titles.suffixBeforeTeam);
    await card.close();

    // ── #2: the team goes and "Rookie" stays; only a longer name then turns it into "RC" ──
    await drillToCustomSet(page, env, { set: SET, variant: HORIZON });
    await addCard("2", longName, {
      isNew: true,
      name: "Harvest Night",
      onForm: async () => {
        await page.getByRole("button", { name: "Add team" }).click();
        const search = page.getByRole("textbox", { name: "Search teams" });
        await search.fill(team);
        await page.getByRole("option", { name: `Add ${team}`, exact: true }).click();
        await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
        await nameBox.click();
        await expect(search).toBeHidden();
      },
    });
    await card.open("2");
    await card.expectTitle(titles.teamBeforeRc, [team]);
    await expectAccessible(page, { within: card.drawer, label: "Card drawer, the team left out and Rookie kept" });
    await card.setName("Harvest Night Grand Opening");
    await card.regenerate();
    await card.expectTitle(titles.rcAfterTeam, [team]);
    await card.close();

    // ── #3: a signed, numbered card gives up the first name and keeps AUTO ──
    await addCard("3", longName);
    await card.open("3");
    await card.turnOn("AU", "AUTO");
    await card.setField(card.drawer.getByRole("spinbutton", { name: "Print run", exact: true }), "25", "Print run", "/25");
    await card.regenerate();
    await card.expectTitle(titles.firstNameBeforeAuto, [firstNamed.first]);
    await expectAccessible(page, { within: card.drawer, label: "Card drawer, a first name left out and AUTO kept" });
    await card.close();
    // Regenerate saved it, not only showed it.
    await card.open("3");
    await card.expectTitle(titles.firstNameBeforeAuto, [firstNamed.first]);
    await card.close();
  },
);
