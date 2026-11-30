// ONE FEATURE (NEO-699, NEO-697): a player linked to MLB can have the link taken
// back from his panel. The header reads "Linked to MLB" with "Undo link"; the
// dialog ("Undo <name>'s MLB link?") lists what goes with the link (the link
// itself, the birth date and year it filled in, its one-season roster stint on
// an MLB club) and Escape leaves everything as it was. "Yes, take it back"
// takes exactly those away (every other stint stays), a focused status line
// says MLB's question follows, and MLB's "Who is this?" is asked again at once:
// this player and the player who answers to his name as an alias, each option
// described by its own career, beside MLB's summary (name, born, roster).
// Answering it with the other player links him: he gains the roster stint and
// the birth date.
//
// Fixtures (GUIDE "Fixtures come from the UI"): both players, both teams and
// every stint are made by hand in the worker's custom sport (`customSport(env)`:
// no lookup on create, so the spec re-runs on the same seed; every name carries
// the attempt token); Q also plays Baseball (added on his panel), because the
// re-asked question offers the players who answer to the name in baseball. An MLB link has no UI writer short of MLB's nightly sync,
// so `seedMlbFields` plants what a link writes (the player's birth date, year
// and a synthetic MLB id; the roster team's synthetic MLB club id) on rows found
// by exact name. Ids are minted per attempt in the synthetic range (>= 900000).
// The undo raises the one suggestion, which this spec settles (Link), and
// nothing is deleted (R7).
//
// The roster stint is `{S, S}` for S = the current UTC year: the season the
// undo rule takes back (convex/lib/mlbSync/undoLink.ts).
//
// Back (house rule): Players is a real navigation from the Set Builder; choosing
// a player replaces the URL by design, the Link's follow included, so Back
// leaves Player Management for the Set Builder.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCareerStint, addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedMlbFields, syntheticMlbamId } from "../../support/mlb-suggestions";

/** One line of the open player's "Career history" list (`<team> · <from>–<to>`). */
function careerLine(page: Page, team: string, from: number, to: number): Locator {
  return page
    .getByRole("list", { name: "Career history" })
    .getByRole("listitem")
    .filter({ hasText: `${team} · ${from}–${to}` });
}

test(
  "Player Management — Undo link takes back what an MLB link filled in (the id, the birth date and year, the roster stint) and asks MLB's who-is-this again, which another player can then answer",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear();
    // P: linked to MLB; Q: answers to P's name as an alias.
    const P = `Hal Und${T}`;
    const Q = `Hank Und${T}`;
    // X: an old stint of P's (and Q's) that the undo leaves alone; R: the MLB club of the link's roster stint.
    const X = `Xtm${T}`;
    const R = `Rtm${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // ── Fixtures: P with an old X stint and the season's R stint; Q with an X stint and P's name as an alias ──
    await addPlayerByHand(page, P, sport);
    await createTeamInCareerEditor(page, { search: X });
    await createTeamInCareerEditor(page, { search: R });
    await addCareerStint(page, { search: X, full: X, from: "2020", to: "2021" });
    await addCareerStint(page, { search: R, full: R, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${P}.`)).toBeVisible();
    await addPlayerByHand(page, Q, sport);
    // The undo asks among the players who answer to P's name in baseball (as the nightly does),
    // so Q plays baseball too; his alias is indexed in every sport he plays (saved after this).
    await page.getByRole("button", { name: "Add sport", exact: true }).click();
    await page.getByRole("button", { name: "Add sport Baseball" }).click();
    await expect(page.getByText("Added Baseball.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove sport Baseball" })).toBeVisible();
    await page.getByRole("textbox", { name: "Aliases", exact: true }).fill(P);
    await addCareerStint(page, { search: X, full: X, from: "2015", to: "2016" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${Q}.`)).toBeVisible();
    // What MLB's link wrote: P's birth date, year and MLB id; R's MLB club id.
    await seedMlbFields(page, {
      player: { name: P, birthDate: "2001-09-18", birthYear: 2001, mlbamId: syntheticMlbamId(`${T}Und`) },
    });
    await seedMlbFields(page, { team: { name: R, mlbamId: syntheticMlbamId(`${T}Rtm`) } });

    // ── 1. P's panel: linked ──
    // Rows read "<name> <sport> ..."; Q answers to P's name too, so P's row is the one whose name ends at the sport.
    await page.getByRole("textbox", { name: "Filter players" }).fill(P);
    await page
      .getByRole("main")
      .getByRole("button", { name: new RegExp(`^${escapeRe(P)}\\s*${escapeRe(sport)}`) })
      .click();
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    const linkedTo = page.getByText("Linked to MLB", { exact: true });
    await expect(linkedTo).toBeVisible();
    const birthDate = page.getByText("Birth date: September 18, 2001", { exact: true });
    await expect(birthDate).toBeVisible();
    const birthYear = page.getByRole("spinbutton", { name: "Birth year", exact: true });
    await expect(birthYear).toHaveValue("2001");
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // ── 2. Undo link: the dialog lists what goes with the link ──
    const undo = page.getByRole("button", { name: "Undo link", exact: true });
    await undo.click();
    const dialog = page.getByRole("dialog", { name: `Undo ${P}'s MLB link?` });
    await expect(dialog).toBeVisible();
    const goes = dialog.getByRole("group", { name: "What goes with the link" });
    const items = goes.getByRole("listitem");
    const expected = ["The link to MLB", "Birth date: September 18, 2001", "Birth year: 2001", `${R} · ${S}–${S}`];
    await expect(items).toHaveText(expected);
    // The X stint is not the link's, so it is not listed.
    await expect(goes.getByText(X)).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Yes, take it back", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();

    // ── 3. The dialog is accessible ──
    await expectAccessible(page, { within: dialog, label: "Player Management, Undo MLB link dialog" });

    // ── 4. Escape: nothing changes ──
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(undo).toBeFocused();
    await expect(linkedTo).toBeVisible();
    await expect(birthDate).toBeVisible();
    await expect(birthYear).toHaveValue("2001");
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // ── 5. Undo, confirmed: the link's details go, the X stint stays ──
    await undo.click();
    await expect(dialog).toBeVisible();
    await expect(items).toHaveText(expected);
    await dialog.getByRole("button", { name: "Yes, take it back", exact: true }).click();
    const undoneNote = page.getByText("Link undone. MLB's question about who this is appears below.", { exact: true });
    await expect(undoneNote).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    await expect(linkedTo).toHaveCount(0);
    await expect(undo).toHaveCount(0);
    await expect(page.getByText(/^Birth date: /)).toHaveCount(0);
    await expect(birthYear).toHaveValue("");
    await expect(careerLine(page, R, S, S)).toHaveCount(0);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // ── 6. MLB's question again: P and Q, each with his stints, beside MLB's summary ──
    const who = page.getByRole("group", { name: `MLB suggestion: which player for ${P}` });
    await expect(
      who.getByText(`MLB's ${S} roster has ${P} (born September 18, 2001) on the ${R} roster. Who is this?`, {
        exact: true,
      }),
    ).toBeVisible();
    const choices = who.getByRole("radiogroup", { name: `Who is ${P}` });
    const himself = choices.getByRole("radio", { name: `${P} (this player)`, exact: true });
    const other = choices.getByRole("radio", { name: Q, exact: true });
    await expect(choices.getByRole("radio")).toHaveCount(3);
    await expect(himself).not.toBeChecked();
    await expect(other).not.toBeChecked();
    await expect(choices.getByRole("radio", { name: "A new player", exact: true })).not.toBeChecked();
    // Each choice is described by its own career: P keeps only the X stint, Q has his.
    await expect(himself).toHaveAccessibleDescription(`${X} 2020–2021`);
    await expect(other).toHaveAccessibleDescription(`${X} 2015–2016`);
    // MLB's side, the summary beside the choices: each label and value is its own text (the lead
    // sentence above holds the same words inside one longer line, so exact text tells them apart).
    // It is matched by its visible text: it repeats the lead sentence for the eye, so the
    // accessibility tree may leave it out.
    for (const text of ["MLB name", P, "Born", "September 18, 2001", "Roster", `${R} ${S}`]) {
      await expect(who.getByText(text, { exact: true })).toBeVisible();
    }
    await expectAccessible(page, { label: "Player Management, MLB which-player question after Undo link" });

    // ── 7. Q is the one: Link opens him with the roster stint and the birth date ──
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText(Q, { exact: true }).click();
    await expect(other).toBeChecked();
    await who.getByRole("button", { name: `Link ${P}`, exact: true }).click();
    await expect(page.getByRole("heading", { name: Q, exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `Linked ${P}.` })).toBeVisible();
    await expect(who).toHaveCount(0);
    // The question is answered, so the note that pointed at it is gone.
    await expect(undoneNote).toHaveCount(0);
    await expect(page.getByText("Linked to MLB", { exact: true })).toBeVisible();
    await expect(page.getByText("Birth date: September 18, 2001", { exact: true })).toBeVisible();
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2015, 2016)).toHaveCount(1);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
