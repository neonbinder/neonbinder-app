// R1 - ONE feature (NEO-709): on the Tidy Up walk, a card that reads "No team on this card." offers
// "+ Add new team" beside "+ Add team" on its Team tile. It opens the inline "New team" form in the
// tile with focus in "New team location (optional)"; "Create team <name>" makes the team AND puts it on the card,
// so the tile shows it as the card's team and the stored card holds it.
//
// The flow, on one hand-added teamless card: the walk opens on it pink ("To fix"); "No team on this
// card" answers it (the tile reads "No team on this card.", nothing pink, the card stays on
// screen), which is the state under test. Both add buttons are there (exact names); "+ Add new team"
// opens the group "New team: unnamed" with "New team location (optional)" focused; a single-token name, then
// "Create team <name>": the form closes, the tile shows the plain "Team <name>" row and the "No team
// on this card." line is gone.
//
// R2 - the write is proved where it lands: the tile's row right after Create, then the browser's
// Back (closes the walk; the card's mark is gone) and Forward (the walk's position is the address)
// reopens the card with the team still on it, and the card's
// drawer (`expectDrawerTeams`, read from the stored card) holds exactly that team.
//
// R3 - not here: "Other team…" / "+ Add team" search (`tidy-up-team-tile-other-team-links-…`),
// "No team on this card" itself and the walk's moves (`tidy-up-walk-one-card-at-a-time`), the New
// team dialog from the card form (`createTeamInCardForm` users).
//
// Desktop and mobile - the walk is full-screen on a phone with the same controls; nothing branches.
// axe (light and dark) on the tile with the New team form open.
//
// R7a / data isolation - a PER-ATTEMPT hand-made set `ant<token>` under the REAL Baseball > 2024 >
// Topps (a real sport, so the tile has a sport to file the team under), `Insert` > `Base`, no
// marketplace id anywhere beneath it (SET-REGISTRY.md, prefix `ant`); one hand-added card and one
// minted team `Antn<token>t`, single tokens made in the UI. Teams are not looked up on creation
// (GUIDE "Enrichment fixtures"), so the spec re-runs on the same seed. Nothing is deleted: the set
// is this attempt's alone and no other spec reads it.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { expectDrawerTeams } from "../../support/also-pictured";
import {
  openTidyWalk,
  pinkTile,
  saveForLater,
  tidyCardHeader,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

test(
  "Tidy Up Team tile — + Add new team on a card with no team creates the team and puts it on the card",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const token = env.ATTEMPT_TOKEN;
    const set = `ant${token}`;
    // A trailing letter: Convex search reads the last term as a prefix, so a bare token could be the
    // prefix of a longer attempt's team.
    const TEAM = `Antn${token}t`;
    // NEO-831: the sticker caption keeps "Base <card name>"; 2 + a 12-character token keeps it
    // within 20 ("AntOne<token>" made it pink, a second walk stop beside the team).
    const card = { number: "1", name: `Ao${token}` };
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set, variantType: "Insert", variant: "Base" };
    const header = `#${card.number} · ${card.name}`;
    const noTeamMark = page.getByRole("img", {
      name: new RegExp(`^Card ${escapeRe(card.number)}(, .*)? needs attention: no team on this card yet$`),
    });
    const team = tidyTile(page, "Team");
    const noTeamLine = team.getByText("No team on this card.", { exact: true });
    const addTeam = team.getByRole("button", { name: "+ Add team", exact: true });
    const addNewTeam = team.getByRole("button", { name: "+ Add new team", exact: true });
    const newTeamForm = team.getByRole("group", { name: /^New team/ });
    const savedRow = team.getByRole("group", { name: `Team ${TEAM}`, exact: true });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, target);
    await addCardViaForm(page, { cardNumber: card.number, playerName: card.name });
    // The precondition: the card is flagged for its missing team.
    await expect(noTeamMark).toBeVisible();

    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set }) });
    await expect(tidyCardHeader(page, header)).toBeVisible();
    await expect(team).toHaveAccessibleDescription("To fix");
    // While the tile is pink it asks; neither add button is offered yet.
    await expect(addNewTeam).toHaveCount(0);

    // ── The state under test: "No team on this card." (the card stays on screen) ──
    await team.getByRole("button", { name: "No team on this card", exact: true }).click();
    await expect(noTeamLine).toBeVisible();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await expect(tidyCardHeader(page, header)).toBeVisible();
    await expect(addTeam).toBeVisible();
    await expect(addNewTeam).toBeVisible();
    await expect(newTeamForm).toHaveCount(0);

    // ── + Add new team: the inline form, focus in its location field (first in the form) ──
    await addNewTeam.click();
    await expect(newTeamForm).toBeVisible();
    const locationField = newTeamForm.getByRole("textbox", { name: "New team location (optional)", exact: true });
    await expect(locationField).toBeFocused();
    const nameField = newTeamForm.getByRole("textbox", { name: "New team name", exact: true });
    // The form takes the buttons' place while it is open.
    await expect(addNewTeam).toHaveCount(0);
    await nameField.fill(TEAM);
    const create = newTeamForm.getByRole("button", { name: `Create team ${TEAM}`, exact: true });
    await expect(create).toBeEnabled();
    await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up Team tile, New team form open" });
    await create.click();

    // ── Created AND on the card: the form closes on the team's own row ──
    await expect(savedRow).toBeVisible();
    await expect(newTeamForm).toHaveCount(0);
    await expect(noTeamLine).toHaveCount(0);
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    // A card with a team offers "+ Another team", not "+ Add team".
    await expect(team.getByRole("button", { name: "+ Another team", exact: true })).toBeVisible();
    await expect(addTeam).toHaveCount(0);

    // Back: the walk's position is the address. The browser's Back closes the walk onto the
    // checklist, where the card has lost its mark; Forward reopens the card, read again, with the
    // created team on it.
    await page.goBack();
    await expect(tidyWalk(page)).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]tidy=/);
    await expect(page.getByText(card.name, { exact: true })).toBeVisible();
    await expect(noTeamMark).toHaveCount(0);
    await page.goForward();
    await expect(tidyCardHeader(page, header)).toBeVisible();
    await expect(savedRow).toBeVisible();
    await expect(noTeamLine).toHaveCount(0);
    await saveForLater(page);

    // The stored card holds exactly the created team.
    await expect(page.getByText(card.name, { exact: true })).toBeVisible();
    await expectDrawerTeams(page, card.number, [TEAM]);
  },
);
