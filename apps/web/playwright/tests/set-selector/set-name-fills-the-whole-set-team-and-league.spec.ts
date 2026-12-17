// NEO-859 (R1): a set whose name holds exactly one team's name, alone or with other words around it,
// gets that team as its whole-set team and the team's league as its league, read from the name once:
// when the set is created, and, for a set already on file with no cards and no team, when Set Up is
// first opened on it. Jason, 2026-12-17: the team may appear anywhere in the set's name; two teams,
// or none, fill nothing; and "brand words don't count" (words that are only the brand's own leading
// name never pick a team). The creation fill is a scheduled job that lands a moment after the set
// is made, so every "has the team" below is a web-first expect on the open panel (R5, 7 s), and
// every "fills nothing" for a set just made is read only AFTER a set made later has had its fill
// land (a negative read right after creation would pass before the job ran).
//
// The flow, all in the worker's custom sport (2026 › Topps, no marketplace id anywhere, so nothing
// is fetched or looked up):
// 1. `WNB<token>` is made as a set BEFORE any team of that name exists, with a Base: no team, no
//    league, and its row offers "Set up this set".
// 2. `WNA<token>` is made as a team (no location) from the set `wnm<token>`'s Team row, its league
//    `WNL<token>L` from the New Team dialog's own league form.
// 3. A set named exactly `WNA<token>` gets that team and that league, and its Base the same team
//    (its league reads as the set's). Browser Back returns to the set's row.
// 4. A set named `Deck WNA<token> Promos` (the team among other words, before and after it) gets
//    the same team and league.
// 5. `WNB<token>` is made as a team in the same league (Team Management, so no set's Team row writes
//    it anywhere). The set of that name still has neither: a new team changes no set by itself.
// 6. Opening the wizard from that set's door begins its first run, and the set and its Base now have
//    the team and the league.
// 7. With both teams on file: `WNA<token> WNB<token>` under Topps (two teams) and `WNA<token> Gold`
//    under a brand named `WNA<token>` (the team's name is only the brand's own words) are made, then
//    `WNA<token> Rookies WNB<token>` under that same brand, which gets `WNB<token>` (the brand's words
//    do not count, the other team does; its own name, as the product warns of a name already on file
//    under another brand). Once that later fill has landed, the two earlier sets still have
//    neither team nor league.
//
// R2: every "no team, no league" is read with the panel open on that set (its heading, its "Add set
// team" and its "Add league" are on screen), and the same two handles are asserted present on the
// sets that are filled. The sport has no default league, so a league here can only be the team's.
//
// R7/R7a: everything is per attempt and hand-made (SET-REGISTRY.md `WNA`, `WNB`, `wnm`, and the
// minted-names table), the brand `WNA<token>` included. No card is added; the sets, rows, brand,
// teams, league and the jobless run stand.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectTeamsLoaded } from "../../support/players";
import {
  columnOption,
  columnSelection,
  customSport,
  drillToCustom,
  openAttributesPanel,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";

test(
  "A set whose name holds exactly one team, alone or among other words, gets that team and its league, when it is created and when Set Up is first opened on a set already on file (NEO-859)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const TEAM_A = `WNA${T}`;
    const TEAM_B = `WNB${T}`;
    // The trailing letter keeps the typed text from sitting inside another attempt's league name.
    const LEAGUE = `WNL${T}L`;
    // The team among other words, with a word before and after it (Jason, 2026-12-17: "anywhere").
    const AMID = `Deck ${TEAM_A} Promos`;
    // Two teams in one name: fills nothing.
    const BOTH = `${TEAM_A} ${TEAM_B}`;
    // A brand whose own name is TEAM_A's (a hand-made brand's leading words are its value), and a set
    // under it whose only team word is that brand's: fills nothing.
    const TEAM_BRAND = TEAM_A;
    const BRAND_ONLY = `${TEAM_A} Gold`;
    // Under that brand, with the other team too: only TEAM_B counts, so it fills.
    const BRAND_AND_B = `${TEAM_A} Rookies ${TEAM_B}`;
    const brand = { sport: customSport(env), year: "2026", manufacturer: "Topps" };

    const panel = page.getByRole("region", { name: "Set attributes panel" });
    const leagueRow = panel.getByRole("group", { name: "League", exact: true });
    const leagueChip = leagueRow.getByRole("listitem").filter({ hasText: LEAGUE });
    const teamChip = (team: string) => panel.getByRole("button", { name: `Remove team ${team}`, exact: true });
    const setUp = page.getByRole("link", { name: "Set up this set", exact: true });

    /** Drill to the set (making it, and its brand, if new) and open its Attributes panel. */
    async function openSet(set: string, manufacturer = brand.manufacturer) {
      await drillToCustom(page, { ...brand, manufacturer, set });
      await expect(panel.getByRole("heading", { name: `Attributes for ${set} (Set)`, exact: true })).toBeVisible();
      await openAttributesPanel(page);
    }

    async function expectTeamAndLeague(team: string) {
      await expect(teamChip(team)).toBeVisible();
      await expect(leagueChip).toBeVisible();
      await expect(leagueRow.getByRole("listitem")).toHaveCount(1);
    }

    async function expectNoTeamNoLeague() {
      await expect(panel.getByRole("button", { name: "Add set team" })).toBeVisible();
      await expect(leagueRow.getByRole("combobox", { name: "Add league" })).toBeVisible();
      await expect(panel.getByRole("button", { name: /^Remove team / })).toHaveCount(0);
      await expect(leagueRow.getByRole("listitem")).toHaveCount(0);
    }

    /** From the set's row, open its Base and read the team and league it has from the set. */
    async function expectBaseHasTeamAndLeague(team: string) {
      await columnOption(page, "Variant Types", "Base").click();
      await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
      await expect(panel.getByRole("heading", { name: /^Attributes for Base / })).toBeVisible();
      await openAttributesPanel(page);
      await expect(teamChip(team)).toBeVisible();
      await expect(
        leagueRow.getByRole("list", { name: "Leagues from above" }).getByRole("listitem").filter({ hasText: LEAGUE }),
      ).toBeVisible();
    }

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ 1. A SET ON FILE BEFORE ITS TEAM: neither, and Set Up not begun ══
    await openSet(TEAM_B);
    await expectNoTeamNoLeague();
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();

    // ══ 2. THE TEAM, AND ITS LEAGUE, MADE IN THE NEW TEAM DIALOG (from another set's Team row) ══
    await openSet(`wnm${T}`);
    await panel.getByRole("button", { name: "Add set team" }).click();
    const find = page.getByRole("textbox", { name: "Find a team for the set" });
    await find.fill(TEAM_A);
    // NEO-331: "No matches." is the picker's verdict for THIS query; the create row may show before it.
    await expect(page.getByText("No matches.")).toBeVisible();
    await page.getByRole("button", { name: `New team ${TEAM_A}`, exact: true }).click();
    const fromSet = page.getByRole("dialog", { name: `New team: ${TEAM_A}` });
    await expect(fromSet.getByRole("textbox", { name: "New team name" })).toHaveValue(TEAM_A);
    await expect(fromSet.getByRole("textbox", { name: "New team location (optional)" })).toHaveValue("");
    const dialogLeague = fromSet.getByRole("combobox", { name: "League" });
    await dialogLeague.fill(LEAGUE);
    await fromSet.getByRole("option", { name: `Create “${LEAGUE}”` }).click();
    await expect(fromSet.getByRole("textbox", { name: "New league name" })).toHaveValue(LEAGUE);
    await fromSet.getByRole("radio", { name: "Other", exact: true }).click();
    await fromSet.getByRole("button", { name: "Add league" }).click();
    await expect(dialogLeague).toHaveValue(LEAGUE);
    await fromSet.getByRole("button", { name: `Create team ${TEAM_A}`, exact: true }).click();
    await expect(teamChip(TEAM_A)).toBeVisible();

    // ══ 3. A SET CREATED WITH THE TEAM'S NAME: the team and its league land on it ══
    await openSet(TEAM_A);
    await expectTeamAndLeague(TEAM_A);
    await expectAccessible(page, { label: "Set attributes panel, team and league filled from the set's name" });
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // The drill is in the URL: Back is the set's row, still filled, and its Base can be opened from it.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expectTeamAndLeague(TEAM_A);
    await expectBaseHasTeamAndLeague(TEAM_A);

    // ══ 4. THE TEAM AMONG OTHER WORDS IN THE NAME: the same team and league ══
    await openSet(AMID);
    await expectTeamAndLeague(TEAM_A);

    // ══ 5. THE SECOND TEAM, MADE AFTER ITS SET: the set is unchanged ══
    await page.goto("/admin/teams");
    await expectTeamsLoaded(page);
    await page.getByLabel("League", { exact: true }).selectOption({ label: LEAGUE });
    await page.getByRole("button", { name: "Add team", exact: true }).click();
    const fromTeams = page.getByRole("dialog", { name: "New team", exact: true });
    await expect(fromTeams.getByRole("combobox", { name: "League", exact: true })).toHaveValue(LEAGUE);
    await fromTeams.getByRole("textbox", { name: "New team name", exact: true }).fill(TEAM_B);
    await fromTeams.getByRole("button", { name: `Create team ${TEAM_B}`, exact: true }).click();
    await expect(page.getByRole("heading", { name: TEAM_B, exact: true })).toBeVisible();

    await openSet(TEAM_B);
    await expectNoTeamNoLeague();

    // ══ 6. SET UP FIRST OPENED ON IT: the run begins, and the set has the team and the league ══
    await setUp.click();
    await expect(page.getByRole("heading", { name: `Set up 2026 ${TEAM_B}`, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Checklist", exact: true, level: 2 })).toBeVisible();
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
    await expect(page.getByRole("link", { name: "Continue set up", exact: true })).toBeVisible();
    await expect(setUp).toHaveCount(0);
    await openAttributesPanel(page);
    await expectTeamAndLeague(TEAM_B);
    await expectBaseHasTeamAndLeague(TEAM_B);

    // ══ 7. TWO TEAMS, AND A TEAM THAT IS ONLY THE BRAND'S WORDS: nothing, read after a later fill landed ══
    // The two negatives are made first; their fill jobs are scheduled before the positive's below.
    await openSet(BOTH);
    await openSet(BRAND_ONLY, TEAM_BRAND);
    // Made last, under the same brand: the brand's own word is not counted, so the one team left fills.
    await openSet(BRAND_AND_B, TEAM_BRAND);
    await expectTeamAndLeague(TEAM_B);
    // That fill has landed, so the earlier sets' jobs have had their turn: still neither.
    await openSet(BOTH);
    await expectNoTeamNoLeague();
    await openSet(BRAND_ONLY, TEAM_BRAND);
    await expectNoTeamNoLeague();
  },
);
