// R1 - ONE feature (NEO-645, was NEO-102's attention walker): on the Tidy Up walk, a card with no
// team takes EXISTING teams from the Team tile's "Other team…" search. A pick is a click on a team,
// so it SAVES at once: the tile shows the plain "Team <name>" row, goes quiet and Save & next is
// usable (there is no Save team button). A second team for the card is added after that with the
// tile's "+ Another team", through the same search. A search hit says which team it is: its league
// and years ("MLB · 1913–present") are the option's description.
//
// The flow, on four hand-added cards (walk order is the card number):
//   #1 makes both minted teams in the card form's New team dialog, so they exist, and keeps only
//      the first (the second is removed from the form before the card is added): one team, so its
//      title leaves nothing out and it needs nobody (no walk stop). With both teams on it, its name
//      and two token-named teams run the title past the cap, and #1 would be worth a check.
//   #2 no team -> pink. "Other team…" picks the first team (saved at once), "+ Another team" the
//      second: two rows. Its name and two token teams now run the title past the cap, so the
//      Listing title tile turns BLUE ("To check") on the live data (NEO-656 J5), and Save & next
//      does not clear it (B20): #2 stays "still to check".
//   #3 no team -> pink. "Other team…" picks one team: one row, and no row for the other.
//   #4 no team -> pink. The catalogue's New York Yankees (read only) is found by name; the hit
//      describes itself "MLB · 1913–present" (the minted teams, with no league or years, describe
//      themselves with nothing: the counter-fixture), and picking it links it.
//
// R2 - every move is proved by what lands: the tile's plain "Team <name>" rows right after the pick
// (and no Save team button), the negative for the team not picked, the walk's count, and after it
// the drawer's stored teams (#2 both, #3 one). The end screen reads "1 card still to check" (2 fixed,
// 0 skipped, 1 still to check; never "All tidy" while #2 is blue) and its button "Check the card
// still to check" goes back to #2, the blue card. On the checklist #3 and #4 lose their badges, #2
// keeps a blue "listing title was cut short" one, and the pill reads "1 needs you".
// Back: the browser's Back from #2 returns to the end screen, and from there lands on #4 again,
// showing its saved team.
//
// R3 - not here: Skip, Save for later, Enter/Esc, the pill's sitting and "No team on this card"
// (`tidy-up-walk-one-card-at-a-time`); "+ New team" from the tile (`tidy-up-team-apply-to-all-…`);
// career-chip preselects and "Not a team" (`checklist-prospect-and-place-team-cells-…`).
//
// Desktop and mobile - the walk is full-screen on a phone with the same controls and names; nothing
// branches. axe (light and dark) on a card with two teams saved and on the end screen.
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `cnw<token>` under the REAL Baseball > 2024 >
// Topps (a real sport is what lets the card form create a team), `Insert` > `Base`, no marketplace
// id anywhere beneath it (SET-REGISTRY.md, prefix `cnw`); four hand-added cards (#4 LINKS the
// catalogue's New York Yankees, which is read, never written) and two minted
// teams `Cnwa<token>t` / `Cnwb<token>t`, single tokens, all made in the UI. Nothing is deleted: the
// set is this attempt's alone and no other spec reads it.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, cardAttentionMark, createTeamInCardForm, escapeRe } from "../../support/cards";
import { expectDrawerTeams } from "../../support/also-pictured";
import {
  expectWalkProgress,
  expectTidyEndScreen,
  needsYouPill,
  openTidyWalk,
  pinkTile,
  saveAndNext,
  saveForLater,
  TIDY_ALL_CLEAR,
  tidyCardHeader,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

test(
  "Tidy Up Team tile — Other team… links existing teams to a teamless card; a pick is saved at once",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    // Every minted name carries the token, so the titles' lengths follow it, and ATTEMPT_TOKEN's
    // length is not fixed: `pw<worker><d|m>a<attempt><0-99999>` is 6 to 12 characters (the random
    // part is not zero-padded, so one attempt in ten has a 4-digit one). At 10 characters #2's two
    // teams fit in exactly 80 and the card never turns blue (CI's mobile red). Padded to 12, the
    // titles are the same length on every worker and attempt (assessListingTitle: #1 78 with one
    // team; #2 80 with one team, over the cap with two, so the second team is left out; #3 and #4
    // 80 after the quiet cuts). Trailing "x"s keep the names single tokens and distinct per attempt.
    const token = env.ATTEMPT_TOKEN.padEnd(12, "x");
    const set = `cnw${token}`;
    // A trailing letter: Convex search reads the last term as a prefix, so a bare token could be the
    // prefix of a longer attempt's team and turn the create's "No matches." into a match.
    const TEAM_A = `Cnwa${token}t`;
    const TEAM_B = `Cnwb${token}t`;
    // Short on purpose: #1's title carries its name and TEAM_A and must leave nothing out
    // (assessListingTitle: 78 characters at the 12-character token).
    // NEO-831: 15 characters, so each card's sticker caption "Base <card name>" is within 20 and
    // never pink (a second walk stop beside the team).
    const holder = { number: "1", name: `Cn1${token}` };
    const both = { number: "2", name: `Cn2${token}` };
    const one = { number: "3", name: `Cn3${token}` };
    const real = { number: "4", name: `Cn4${token}` };
    // A catalogue team the seed's reference data carries with its league and years (NEO-645
    // `teamDetailLine`: the league's abbreviation, then the era).
    const MLB_TEAM = "New York Yankees";
    const MLB_DETAIL = "MLB · 1913–present";
    const header = (card: { number: string; name: string }) => `#${card.number} · ${card.name}`;
    const anyMark = (n: string) =>
      page.getByRole("img", { name: new RegExp(`^Card ${escapeRe(n)}(, .*)? (needs attention|is worth a check): `) });
    const noTeamMark = (n: string) =>
      page.getByRole("img", { name: new RegExp(`^Card ${escapeRe(n)}(, .*)? needs attention: no team on this card yet$`) });
    const walk = tidyWalk(page);
    const team = tidyTile(page, "Team");
    const titleTile = tidyTile(page, "Listing title");
    const savedRow = (name: string) => team.getByRole("group", { name: `Team ${name}`, exact: true });
    const search = team.getByRole("textbox", { name: "Search existing teams" });

    /** `opener` ("Other team…" or "+ Another team"), type the team's one token, pick it: it is saved at once. */
    async function pickOtherTeam(name: string, opener: "Other team…" | "+ Another team"): Promise<void> {
      await team.getByRole("button", { name: opener, exact: true }).click();
      await expect(search).toBeVisible();
      await search.fill(name);
      const hit = team.getByRole("option", { name: `Link to ${name}`, exact: true });
      // A minted team has no league and no years, so its hit describes itself with nothing
      // (the counter-fixture to #4's "MLB · 1913–present").
      await expect(hit).toHaveAccessibleDescription("");
      await hit.click();
      await expect(search).toBeHidden();
      // The pick is the answer: the team's row is on the tile and there is no Save team to press.
      await expect(savedRow(name)).toBeVisible();
      await expect(team.getByRole("button", { name: /^Save teams?$/ })).toHaveCount(0);
    }

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: "Base",
    });

    // The two teams exist before the walk: both made on #1 in the card form's New team dialog. The
    // dialog writes the team; taking TEAM_B off the form only keeps it off #1.
    await addCardViaForm(page, {
      cardNumber: holder.number,
      playerName: holder.name,
      beforeSubmit: async () => {
        await createTeamInCardForm(page, TEAM_A);
        await createTeamInCardForm(page, TEAM_B);
        await page.getByRole("button", { name: `Remove team ${TEAM_B}`, exact: true }).click();
        await expect(page.getByRole("button", { name: `Remove team ${TEAM_B}`, exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: `Remove team ${TEAM_A}`, exact: true })).toBeVisible();
      },
    });
    await addCardViaForm(page, { cardNumber: both.number, playerName: both.name });
    await addCardViaForm(page, { cardNumber: one.number, playerName: one.name });
    await addCardViaForm(page, { cardNumber: real.number, playerName: real.name });
    // The precondition: #2, #3 and #4 are flagged for their team; #1 (one team, a title that leaves
    // nothing out) is not flagged at all.
    await expect(noTeamMark(both.number)).toBeVisible();
    await expect(noTeamMark(one.number)).toBeVisible();
    await expect(noTeamMark(real.number)).toBeVisible();
    await expect(page.getByText(holder.name, { exact: true })).toBeVisible();
    await expect(anyMark(holder.number)).toHaveCount(0);
    await expect(needsYouPill(page)).toHaveText("3 need you, 3 to fix");

    // ── #2: two teams picked, both saved ──
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set }) });
    await expect(tidyCardHeader(page, header(both))).toBeVisible();
    await expectWalkProgress(page, 0, 3);
    await expect(team).toHaveAccessibleDescription("To fix");
    // Nothing is written until a team is picked, and there is no Save team button at all.
    await expect(team.getByRole("button", { name: /^Save teams?$/ })).toHaveCount(0);
    await pickOtherTeam(TEAM_A, "Other team…");
    // Written: the tile is plain and the card can move on; a second team is one more pick.
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await pickOtherTeam(TEAM_B, "+ Another team");
    await expect(savedRow(TEAM_A)).toBeVisible();
    await expect(savedRow(TEAM_B)).toBeVisible();
    // Two token teams no longer fit the title: blue on the live data, which never holds the card.
    await expect(titleTile).toHaveAccessibleDescription("To check");
    await expect(pinkTile(page, "Listing title")).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up Team tile with two teams saved" });
    await saveAndNext(page);

    // ── #3: one team picked, so ONE is saved ──
    await expect(tidyCardHeader(page, header(one))).toBeVisible();
    await expectWalkProgress(page, 1, 3);
    await pickOtherTeam(TEAM_A, "Other team…");
    await expect(savedRow(TEAM_B)).toHaveCount(0);
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await saveAndNext(page);

    // ── #4: a catalogue team found by name, told apart by its league and years ──
    await expect(tidyCardHeader(page, header(real))).toBeVisible();
    await expectWalkProgress(page, 2, 3);
    await team.getByRole("button", { name: "Other team…", exact: true }).click();
    await search.fill(MLB_TEAM);
    // The name alone may answer for several rows (eras, other leagues): the detail line picks one,
    // and it is the option's description, so a screen reader hears it with the name.
    const mlbHit = team.getByRole("option", { name: `Link to ${MLB_TEAM}`, exact: true }).filter({ hasText: MLB_DETAIL });
    await expect(mlbHit).toBeVisible();
    await expect(mlbHit).toHaveAccessibleDescription(MLB_DETAIL);
    await expectAccessible(page, { within: team, label: "Tidy Up Team tile, team search hits with league and years" });
    await mlbHit.click();
    await expect(search).toBeHidden();
    await expect(savedRow(MLB_TEAM)).toBeVisible();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await saveAndNext(page);

    // ── The end screen: nothing left to walk, #2 still to check (blue stays after Save & next) ──
    await expectTidyEndScreen(page, { fixed: 2, stillToCheck: 1 });
    await expect(walk.getByText(TIDY_ALL_CLEAR, { exact: true })).toHaveCount(0);
    await expectWalkProgress(page, 3, 3);
    const checkBlue = walk.getByRole("button", { name: "Check the card still to check", exact: true });
    await expect(checkBlue).toBeVisible();
    await expect(walk.getByRole("button", { name: /^Review the / })).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk end screen after the Team tile answers" });

    // The button goes back to the blue card it names: #2, its title still to check.
    await checkBlue.click();
    await expect(tidyCardHeader(page, header(both))).toBeVisible();
    await expect(titleTile).toHaveAccessibleDescription("To check");
    await expect(savedRow(TEAM_B)).toBeVisible();
    // Back: the browser's Back returns to the end screen, then steps to #4, which shows the team it
    // saved (and none of the minted).
    await page.goBack();
    await expectTidyEndScreen(page, { fixed: 2, stillToCheck: 1 });
    await page.goBack();
    await expect(tidyCardHeader(page, header(real))).toBeVisible();
    await expect(savedRow(MLB_TEAM)).toBeVisible();
    await expect(savedRow(TEAM_A)).toHaveCount(0);
    await saveForLater(page);

    // The checklist: #3 and #4 lost their mark (each negative beside its row); #2 is blue for its
    // cut title, the only card the pill counts.
    await expect(page.getByText(both.name, { exact: true })).toBeVisible();
    await expect(cardAttentionMark(page, both.number, "listing title was cut short")).toBeVisible();
    await expect(anyMark(both.number)).toHaveAccessibleName(/ is worth a check: /);
    await expect(noTeamMark(both.number)).toHaveCount(0);
    await expect(page.getByText(one.name, { exact: true })).toBeVisible();
    await expect(anyMark(one.number)).toHaveCount(0);
    await expect(page.getByText(real.name, { exact: true })).toBeVisible();
    await expect(anyMark(real.number)).toHaveCount(0);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you");

    // A fresh drill reads the stored cards: #2 holds both teams, #3 only the one picked.
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: "Base",
    });
    await expectDrawerTeams(page, both.number, [TEAM_A, TEAM_B]);
    await expectDrawerTeams(page, one.number, [TEAM_A]);
    await expectDrawerTeams(page, holder.number, [TEAM_A]);
    await expectDrawerTeams(page, real.number, [MLB_TEAM]);
  },
);
