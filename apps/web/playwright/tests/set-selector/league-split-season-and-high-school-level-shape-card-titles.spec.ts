// R1 - ONE feature (NEO-1099: NEO-1080, NEO-1039): what a league says about itself shapes the
// titles of the cards under it. A league whose season runs over two years gives its set's cards
// "2026-27", and "-27" goes when the title has no room for it; a team in a "High School" league
// shortens to its school, as a college team does.
//
// Jason, 2026-12-28: "I think it should generate 2026-27 and drop the 27 if it doesn't fit within
// our specifications."
//
// The flow: two leagues made on League Management under the worker's custom sport, one of them
// made with Level "Other" and moved to "High School" in its edit panel (Save, then a reload reads
// it back); a hand-made 2026 set whose Attributes panel gets the other league.
//   * Card #1, no team: its title says "2026". The league is then flagged split-season (no screen
//     writes that flag, so `seedMlbFields` plants it). The saved title does not change by itself
//     (nothing rewrites a stored title); Regenerate makes it "2026-27".
//   * Card #2 is named so that its title is exactly 80 with "2026": "-27" has no room and is the
//     piece cut, with "Insert", the "#", the number, the team and the sport all still there. Its
//     name three letters shorter and Regenerate, and "-27" is back: the room decided it.
//   * Card #3's team is in the high school league. Its long name leaves room for part of the team
//     only: the title keeps the school and drops the mascot, and lists nothing about the team as
//     left out. With a short name and Regenerate the whole team is back.
//
// R2 - every title is a whole-value match. With the flag not planted, card #1 stays "2026" after
// Regenerate and fails; an order that cuts "-27" later costs card #2 its "Insert" or "#" and fails;
// a high school team cut like any other keeps the mascot and drops the school, and fails: so does an
// edit panel whose Save loses the level, as the league was made "Other".
//
// Title arithmetic - exact on every runner, computed with the generator (`assessListingTitle`).
// Every token is padded to a fixed length; the sport's name ("E2E Test Sport 8" or "... 12") varies
// by one, and card #2's name takes up the difference. A card with a team and no player is born a
// Team Card (NEO-915): its TC chip is the first cut (step 1), then "-27" (step 3); "Base" is an
// insert's own name here, never cut.
//   card #1  "2026 Topps <set 15> Base Insert Ace #1 <sport>": 62 or 63, and 3 more with "-27".
//   card #2  "2026 Topps <set 15> Base Insert <name> #2 <team 13> <sport>": 80; 83 with "-27", where
//            the "#" alone saves one, so no trim makes it fit and "-27" goes.
//   card #3  "2026 Topps <set 15> Base Homecoming Senior Night #3 <school 14> <mascot 13>" is 87
//            without TC, "-27", "Insert" and the sport: the mascot goes (73), and "Insert" comes back
//            with nothing trimmed for it (80). Named "Captain": 71 with the whole team, then "-27"
//            and TC come back (77).
//
// R7a / data isolation - everything is this attempt's own and stands afterwards: the set
// `lsy<token>`, the leagues `Ly<token>s` and `Lh<token>s`, the teams (SET-REGISTRY.md). All of it is
// under `customSport(env)`, which has no Wikidata sport, so no league is looked up. The flag is only
// ever planted on this attempt's league, never on the NBA's or the NHL's, which every shard reads.
//
// Desktop and mobile - the same controls on both; nothing branches.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCardViaForm, createTeamInCardForm, editCardButton, escapeRe } from "../../support/cards";
import { seedMlbFields } from "../../support/mlb-suggestions";
import { customSport, drillToCustom, openAttributesPanel, setBuilderReady, type CustomTarget } from "../../support/set-builder";

test(
  "Listing titles - a set in a league whose season spans two years says 2026-27 until a full title drops the -27, and a high school team shortens to its school",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const SET = `lsy${T}`.padEnd(15, "x");
    // A trailing letter, so a bare token is never the prefix of another attempt's name.
    const splitLeague = `Ly${T}s`;
    const newSchoolLeague = `Ln${T}s`;
    const schoolLeague = `Lh${T}s`;
    const team = `Q${T}`.padEnd(13, "x");
    const school = `Sc${T}`.padEnd(14, "x");
    const mascot = `M${T}`.padEnd(13, "x");
    expect([SET, team, school, mascot].map((s) => s.length), "every name is one length on every runner").toEqual([
      15, 13, 14, 13,
    ]);

    const ace = (year: string) => `${year} Topps ${SET} Base Insert Ace #1 ${sport}`;
    // Card #2's name fills its title to exactly 80 with "2026".
    const second = (year: string, name: string) => `${year} Topps ${SET} Base Insert ${name} #2 ${team} ${sport}`;
    const fullName = "Longshot".slice(0, 80 - second("2026", "").length);
    const shortName = fullName.slice(0, -3);
    expect(shortName.length, "three letters off still leaves a name").toBeGreaterThan(1);
    expect(second("2026", fullName)).toHaveLength(80);
    expect(second("2026-27", shortName)).toHaveLength(80);
    const longSchoolName = "Homecoming Senior Night";
    const shortSchoolName = "Captain";
    const titleSchoolOnly = `2026 Topps ${SET} Base Insert ${longSchoolName} #3 ${school}`;
    const titleWholeTeam = `2026-27 Topps ${SET} Base ${shortSchoolName} #3 ${school} ${mascot} TC`;
    expect([titleSchoolOnly.length, titleWholeTeam.length]).toEqual([80, 77]);

    const leaguesCount = page.getByRole("status").filter({ hasText: / of .* leagues/ });
    const levelOf = (level: string) =>
      page.getByRole("radiogroup", { name: "Level" }).getByRole("radio", { name: level, exact: true });
    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    const cardTitle = drawer.getByRole("textbox", { name: "Card title", exact: true });
    const cardName = drawer.getByRole("textbox", { name: "Card name", exact: true });
    const regenerate = drawer.getByRole("button", { name: "Regenerate card title" });
    // NEO-665: one pill per piece left out; all but the last end in a screen-reader-only ", ".
    const leftOutPills = drawer.getByRole("list", { name: "Left out to fit" }).getByRole("listitem");
    const pill = (item: string) => new RegExp(`^${escapeRe(item)}(,\\s*)?$`);
    const openCard = async (number: string) => {
      await editCardButton(page, number).click();
      await expect(cardTitle).toBeVisible();
    };
    const closeCard = async () => {
      await drawer.getByRole("button", { name: "Done editing card" }).click();
      await expect(drawer).toBeHidden();
    };
    // A name edit leaves the stored title alone; Regenerate rebuilds it from the saved name.
    const renameAndRegenerate = async (name: string) => {
      await cardName.fill(name);
      await cardName.press("Enter");
      await expect(drawer.getByRole("status").filter({ hasText: "Saved Card name" })).toBeVisible();
      await regenerate.click();
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so League Management's Sport select offers it.
    await drillToCustom(page, { sport });

    // ── Three leagues of this attempt's own; one is made as a high school league, one becomes one ──
    await page.getByRole("link", { name: "Leagues", exact: true }).click();
    await expect(leaguesCount).toBeVisible();
    await page.getByLabel("Sport", { exact: true }).selectOption({ label: sport });
    for (const [league, level] of [
      [splitLeague, "Major"],
      [newSchoolLeague, "High School"],
      [schoolLeague, "Other"],
    ]) {
      await page.getByRole("button", { name: "Add league" }).click();
      await expect(page.getByRole("heading", { name: "Add a league" })).toBeVisible();
      await page.getByLabel("New league name").fill(league);
      await levelOf(level).click();
      await expect(levelOf(level)).toBeChecked();
      await page.getByRole("button", { name: `Create league ${league}` }).click();
      await expect(page.getByText(new RegExp(`Added ${league}`))).toBeVisible();
      // The Add form gives way to the new league's panel, open on the level it was made with.
      await expect(page.getByRole("heading", { name: "Add a league" })).toBeHidden();
      await expect(levelOf(level)).toBeChecked();
    }
    // The last league's panel is still open, on "Other". High School is chosen
    // there and saved, which is how a league that already exists becomes one.
    await levelOf("High School").click();
    await expect(levelOf("High School")).toBeChecked();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${schoolLeague}.`, { exact: true })).toBeVisible();
    // Read back from the server: the reloaded panel opens on the saved level.
    await page.goto("/admin/leagues");
    await expect(leaguesCount).toBeVisible();
    await page.getByLabel("Filter leagues").fill(schoolLeague);
    await page.getByRole("button", { name: schoolLeague }).click();
    await expect(levelOf("High School")).toBeChecked();
    await expect(levelOf("Other")).not.toBeChecked();
    await expectAccessible(page, { label: "League Management, a league saved as High School" });

    // ── The set, with the split league put on it in the Attributes panel ──
    const setRow: CustomTarget = { sport, year: "2026", manufacturer: "Topps", set: SET };
    await drillToCustom(page, setRow);
    await openAttributesPanel(page);
    const attributes = page.getByRole("region", { name: "Set attributes panel" });
    const leagueRow = attributes.getByRole("group", { name: "League", exact: true });
    const addLeague = leagueRow.getByRole("combobox", { name: "Add league" });
    await addLeague.click();
    await addLeague.fill(splitLeague);
    await page
      .getByRole("listbox", { name: "Add league suggestions" })
      .getByRole("option", { name: new RegExp(`^${splitLeague}`) })
      .click();
    await expect(attributes.getByRole("status").filter({ hasText: "Saved League" })).toBeVisible();
    // Its only league: a second one that is not split would keep the title at "2026".
    await expect(leagueRow.getByRole("listitem")).toHaveCount(1);
    await expect(leagueRow.getByRole("button", { name: `Remove ${splitLeague}`, exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Set attributes panel, the attempt's own league" });

    // ── Card #1: "2026" until the league is flagged, and until Regenerate after it ──
    await drillToCustom(page, { ...setRow, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: "1", playerName: "Ace" });
    await openCard("1");
    await expect(cardTitle).toHaveValue(ace("2026"));
    await regenerate.click();
    await expect(drawer.getByRole("list", { name: "Title built from" })).toBeVisible();
    await expect(cardTitle).toHaveValue(ace("2026"));
    await closeCard();

    await seedMlbFields(page, { league: { name: splitLeague, splitSeason: true } });

    await openCard("1");
    // A saved title is never rewritten by a league's change.
    await expect(cardTitle).toHaveValue(ace("2026"));
    await regenerate.click();
    await expect(cardTitle).toHaveValue(ace("2026-27"));
    await expect(leftOutPills).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a title with a split season" });
    await closeCard();
    // It was saved, not only shown.
    await openCard("1");
    await expect(cardTitle).toHaveValue(ace("2026-27"));
    await closeCard();

    // ── Card #2: a full title gives up "-27" and nothing after it ──
    await addCardViaForm(page, {
      cardNumber: "2",
      playerName: fullName,
      beforeSubmit: () => createTeamInCardForm(page, team),
    });
    await openCard("2");
    await expect(cardTitle).toHaveValue(second("2026", fullName));
    // The TC chip is the one piece listed: a shortened season is not a loss.
    await expect(leftOutPills).toHaveText([pill("TC")]);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a full title with the split season cut" });
    // Three letters fewer is room for exactly "-27".
    await renameAndRegenerate(shortName);
    await expect(cardTitle).toHaveValue(second("2026-27", shortName));
    await closeCard();

    // ── Card #3: a high school team keeps its school and drops its mascot ──
    await addCardViaForm(page, {
      cardNumber: "3",
      playerName: longSchoolName,
      beforeSubmit: () => createTeamInCardForm(page, mascot, { location: school, league: schoolLeague }),
    });
    await openCard("3");
    await expect(cardTitle).toHaveValue(titleSchoolOnly);
    await expect(leftOutPills).toHaveText([pill("TC")]);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a high school team shortened to its school" });
    // With room for all of it, the whole team is named.
    await renameAndRegenerate(shortSchoolName);
    await expect(cardTitle).toHaveValue(titleWholeTeam);
    await expect(leftOutPills).toHaveCount(0);
    await closeCard();
  },
);
