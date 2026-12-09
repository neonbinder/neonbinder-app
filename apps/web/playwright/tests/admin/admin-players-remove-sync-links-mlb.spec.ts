// ONE FEATURE (NEO-771, after NEO-699): a player linked to MLB has his sync
// links taken off from his panel with one button. "Remove Sync Links" sits in
// the heading row only while he holds a link, and no per-link control or text
// is left on the panel (no "Linked to MLB", "Undo link", "Take off …", header
// Wikidata link or "Wikidata id" field). Its dialog ("Remove sync links from
// <name>?") opens on Cancel and lists under "What goes with the links" what the
// link filled in (the birth date, the birth year, the roster stint on an MLB
// club); Escape leaves everything as it was. "Yes, remove them" takes exactly
// those away (every other stint stays), a focused status line says the
// question follows, the button goes, and MLB's "Who is this?" is asked again
// at once: this player and the player who answers to his name as an alias,
// each option described by its own career, beside MLB's summary (name, born,
// roster). Answering it with the other player links him: he gains the roster
// stint, the birth date and the button.
//
// Fixtures (GUIDE "Fixtures come from the UI"): both players, both teams and
// every stint are made by hand in the worker's custom sport (`customSport(env)`:
// no lookup on create, so the spec re-runs on the same seed; every name carries
// the attempt token); Q also plays Baseball (added on his panel), because the
// re-asked question offers the players who answer to the name in baseball. An
// MLB link has no UI writer short of MLB's nightly sync, so `seedMlbFields`
// plants what a link writes (the player's birth date, year and a synthetic MLB
// id; the roster team's synthetic MLB club id) on rows found by exact name. Ids
// are minted per attempt in the synthetic range (>= 900000). The removal raises
// the one suggestion, which this spec settles (Link), and nothing is deleted
// (R7).
//
// The roster stint is `{S, S}` for S = the current UTC year: the season the
// removal takes back for the MLB link (convex/lib/mlbSync/undoLink.ts).
//
// Back (house rule): Players is a real navigation from the Set Builder; choosing
// a player replaces the URL by design, the Link's follow included, so Back
// leaves Player Management for the Set Builder.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  careerLine,
  createTeamInCareerEditor,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedMlbFields, syntheticMlbamId } from "../../support/mlb-suggestions";

test(
  "Player Management — Remove Sync Links takes off an MLB link and what it filled in (the birth date and year, the roster stint) and asks MLB's who-is-this again, which another player can then answer",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear();
    // P: linked to MLB; Q: answers to P's name as an alias.
    const P = `Hal Und${T}`;
    const Q = `Hank Und${T}`;
    // X: an old stint of P's (and Q's) that the removal leaves alone; R: the MLB club of the link's roster stint.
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
    // The removal asks among the players who answer to P's name in baseball (as the nightly does),
    // so Q plays baseball too; his alias is indexed in every sport he plays (saved after this).
    await page.getByRole("button", { name: "Add sport", exact: true }).click();
    await page.getByRole("button", { name: "Add sport Baseball" }).click();
    await expect(page.getByText("Added Baseball.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove sport Baseball" })).toBeVisible();
    await page.getByRole("textbox", { name: "Aliases", exact: true }).fill(P);
    await addCareerStint(page, { search: X, full: X, from: "2015", to: "2016" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${Q}.`)).toBeVisible();
    // Q holds no link, so his panel has no Remove Sync Links (the button is the link's, R2 pair below).
    await expect(page.getByRole("heading", { name: Q, exact: true })).toBeVisible();
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    await expect(removeLinks).toHaveCount(0);
    // What MLB's link wrote: P's birth date, year and MLB id; R's MLB club id.
    await seedMlbFields(page, {
      player: { name: P, birthDate: "2001-09-18", birthYear: 2001, mlbamId: syntheticMlbamId(`${T}Und`) },
    });
    await seedMlbFields(page, { team: { name: R, mlbamId: syntheticMlbamId(`${T}Rtm`) } });

    // ── 1. P's panel: linked, one button and no per-link control ──
    // Rows read "<name> <sport> ..."; Q answers to P's name too, so P's row is the one whose name ends at the sport.
    await page.getByRole("textbox", { name: "Filter players" }).fill(P);
    await page
      .getByRole("main")
      .getByRole("button", { name: new RegExp(`^${escapeRe(P)}\\s*${escapeRe(sport)}`) })
      .click();
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    const birthDate = page.getByText("Birth date: September 18, 2001", { exact: true });
    await expect(birthDate).toBeVisible();
    const birthYear = page.getByRole("spinbutton", { name: "Birth year", exact: true });
    await expect(birthYear).toHaveValue("2001");
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);
    // The per-link controls Remove Sync Links replaced are gone (paired with the button above, R2).
    await expect(page.getByText("Linked to MLB", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^Linked: /)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo link", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Take off / })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Wikidata Q/ })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Wikidata id" })).toHaveCount(0);

    // ── 2. The dialog: opens on Cancel and lists what goes with the links ──
    await removeLinks.click();
    const dialog = page.getByRole("dialog", { name: `Remove sync links from ${P}?` });
    await expect(dialog).toBeVisible();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeFocused();
    await expect(
      dialog.getByText("The links come off, along with the details they filled in. No cards change.", { exact: true }),
    ).toBeVisible();
    const goes = dialog.getByRole("group", { name: "What goes with the links" });
    const items = goes.getByRole("listitem");
    const expected = ["Birth date: September 18, 2001", "Birth year: 2001", `${R} · ${S}–${S}`];
    await expect(items).toHaveText(expected);
    // The X stint is not the link's, so it is not listed.
    await expect(goes.getByText(X)).toHaveCount(0);
    const yes = dialog.getByRole("button", { name: "Yes, remove them", exact: true });
    await expect(yes).toBeVisible();

    // ── 3. The dialog is accessible ──
    await expectAccessible(page, { within: dialog, label: "Player Management, Remove Sync Links dialog (MLB)" });

    // ── 4. Escape: nothing changes, focus back on the button ──
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(removeLinks).toBeFocused();
    await expect(birthDate).toBeVisible();
    await expect(birthYear).toHaveValue("2001");
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // ── 5. Confirmed: the link's details go, the X stint stays, the button goes ──
    await removeLinks.click();
    await expect(dialog).toBeVisible();
    await expect(items).toHaveText(expected);
    await yes.click();
    const removedNote = page
      .getByRole("status")
      .filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ });
    await expect(removedNote).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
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
    await expectAccessible(page, { label: "Player Management, MLB which-player question after Remove Sync Links" });

    // ── 7. Q is the one: Link opens him with the roster stint, the birth date and the button ──
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText(Q, { exact: true }).click();
    await expect(other).toBeChecked();
    await who.getByRole("button", { name: `Link ${P}`, exact: true }).click();
    await expect(page.getByRole("heading", { name: Q, exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `Linked ${P}.` })).toBeVisible();
    await expect(who).toHaveCount(0);
    // The question is answered, so the note that pointed at it is gone.
    await expect(removedNote).toHaveCount(0);
    await expect(removeLinks).toBeVisible();
    await expect(page.getByText("Birth date: September 18, 2001", { exact: true })).toBeVisible();
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2015, 2016)).toHaveCount(1);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
