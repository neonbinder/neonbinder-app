// ONE FEATURE (R1, NEO-862): in Tidy Up All, the operator's pick between same-name players carries.
// Once "Which <name> is this?" is answered on one card, a later card of the same group and the
// cards of the next group printing that name are linked to the same player and never ask, while a
// card whose team belongs to ANOTHER player of that name still asks. Jason, 2026-12-16: "once a
// player is answered it should get picked up automatically on subsequent cards".
//
//   Base   #1    NAME at CLUB     -> asks (A and B both played there in 2026); the operator picks A.
//   Base   #2    NAME at CLUB     -> same group: A carries, the card never opens.
//   Base   #3    an unknown name  -> still pink: where Save & next from #1 lands.
//   Stars  #RS-1 NAME at CLUB     -> next group: A carries, the walk does not stay on it.
//   Stars  #RS-2 NAME at OLDCLUB  -> B played there and A never did: the team is a claim, so it asks.
//   Stars  #RS-3 an unknown name  -> still pink; keeps the group's walk open behind RS-2.
//
// WHY EVERY NAME CARD WAITS UNTIL THE PICK (nothing but the pick may link #2 and #RS-1). Three
// players answer to NAME: A (CLUB 2026), B (CLUB 2026, OLDCLUB 2010-2012) and C (no career).
//   - At CLUB, A and B both have a stint covering the set's year, so the card's team settles nobody.
//   - At OLDCLUB nobody has a stint covering 2026, and the career-team tie-break (rule 6b of
//     `narrowSameNamePlayersByCardYear`: the one namesake who ever played there) needs a career on
//     file for every other namesake. C has none, so it names nobody. Without C the BUILD would link
//     #RS-2 to B, and the set would hold two players for NAME.
// The precondition is asserted (R2): #1 asks with nothing suggested, and the run's bar counts all
// six cards as it opens.
//
// A carried link is silent, so it is proved by where the walk settles and, at the end, by the
// players' own card lists: A's holds #1, #2 and #RS-1 and nothing else, B and C have no card. The
// group's first card, #RS-1, may be on screen while the group's facts are still loading and is then
// stepped past, so the spec waits for #RS-2, never for the moment in between. The browser's Back
// from #RS-2 returns to the Base's #3 (the step past #RS-1 is a replace), and going on again lands
// on #RS-2, still asking.
//
// Planted break (NEO-862): in `walk-memory.tsx`, both client calls to `linkSetPicks` (the card on
// screen and the group's opening pass) made to do nothing reds at "the pick carried to #2, so the
// walk goes from #1 to #3": #2 opens, still asking which NAME it is.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `stc`): in Player Management, three players `Sy<token> Cam`
// (b. 1990, 1991 and 1992; a different birth year forks each) in `E2E Test Sport <worker>` and two
// teams, `Stn<token>` (CLUB) and `Sto<token>` (OLDCLUB), made in A's career editor. Then ONE
// hand-made set per attempt, `stc<token>`, made and built by `buildTwoTidyRowsInSetUp`, no
// marketplace id anywhere. A linked card must have nothing else to tidy, pink or blue, or the walk
// rightly stays on it: the token is in the FIRST name, so the sticker caption ("Star #RS-1 Cam") stays
// within the 15 characters that print full size, and the names are short enough for the title to
// keep its team in 80. Until #RS-1 links, its caption prints the whole name ("Star Sy<token> Cam",
// 22) and is pink, with its box open and focused by the walk itself. That is on purpose: only the
// operator's own hand may keep a card on screen, so once the pick links #RS-1 (caption 14) the walk
// must still step past it. Do not shorten NAME to avoid it. Nothing is deleted: the set, its cards, its run, the players and the teams
// are this attempt's alone, read by no other spec. Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import {
  addCareerStint,
  addNamesake,
  createTeamInCareerEditor,
  expectPlayersLoaded,
  PLAYERS_MATCHES,
  playersCounter,
} from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { buildTwoTidyRowsInSetUp } from "../../support/set-up-wizard";
import {
  expectCardSettled,
  expectWalkLeft,
  expectWalkProgress,
  pinkTile,
  saveForLater,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";
const A = { birthYear: "1990" } as const;
const B = { birthYear: "1991" } as const;
const C = { birthYear: "1992" } as const;

test(
  "Set Up wizard — in Tidy Up All a same-name pick carries to later cards and to the next group, and a card on another namesake's team still asks (NEO-862)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = customSport(env);
    const SET = `stc${T}`;
    // The token is the FIRST name: the sticker caption prints the last one (see FIXTURE).
    const NAME = `Sy${T} Cam`;
    const CLUB = `Stn${T}`;
    const OLDCLUB = `Sto${T}`;
    const BASE = [
      { number: "1", player: NAME, team: CLUB },
      { number: "2", player: NAME, team: CLUB },
      { number: "3", player: `Ada Stbase${T}` },
    ];
    const INSERT = {
      section: "STARS",
      name: "Stars",
      cards: [
        { number: "RS-1", player: NAME, team: CLUB },
        { number: "RS-2", player: NAME, team: OLDCLUB },
        { number: "RS-3", player: `Bo Ststar${T}` },
      ],
    };
    const RUN_CARDS = BASE.length + INSERT.cards.length;
    const BASE_TITLE = tidyUpName({ year: YEAR, set: SET });
    const INSERT_TITLE = tidyUpName({ year: YEAR, set: SET, variant: INSERT.name });

    const rowOf = (who: { birthYear: string }) =>
      page.getByRole("main").getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${who.birthYear}`) });
    const savePlayer = async () => {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(`Saved ${NAME}`)).toBeVisible();
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ FIXTURE: three players named NAME, on file before the build (R9: the drill makes the sport) ══
    await drillToCustom(page, { sport: SPORT });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addNamesake(page, NAME, SPORT, A.birthYear);
    await createTeamInCareerEditor(page, { search: CLUB });
    await createTeamInCareerEditor(page, { search: OLDCLUB });
    await addCareerStint(page, { search: CLUB, full: CLUB, from: YEAR, to: YEAR });
    await savePlayer();
    await addNamesake(page, NAME, SPORT, B.birthYear);
    await addCareerStint(page, { search: CLUB, full: CLUB, from: YEAR, to: YEAR });
    await addCareerStint(page, { search: OLDCLUB, full: OLDCLUB, from: "2010", to: "2012" });
    await savePlayer();
    await addNamesake(page, NAME, SPORT, C.birthYear);

    // ══ The set, built: Base and Stars both wait on Tidy Up ══
    await buildTwoTidyRowsInSetUp(page, env, { set: SET, base: BASE, insert: INSERT });

    const walk = tidyWalk(page);
    const face = (number: string) => walk.getByRole("img", { name: new RegExp(`^Card #${number}, `) });
    const row = tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true });
    const question = row.getByText(`Which ${NAME} is this?`, { exact: true });
    const pickList = row.getByRole("list", { name: "Players already filed under this name" });
    const linkTo = (who: { birthYear: string }) =>
      pickList.getByRole("button", { name: new RegExp(`^Link to ${escapeRe(NAME)}, .*born ${who.birthYear}`) });
    /** The open card asks which NAME it is: all three offered, none suggested, nothing linked. */
    const expectAsks = async () => {
      await expect(question).toBeVisible();
      await expect(pickList.getByRole("button")).toHaveCount(3);
      await expect(pickList.getByRole("button", { name: /\bsuggested\b/ })).toHaveCount(0);
      await expect(pinkTile(page, "Player")).toHaveCount(1);
      await expect(row.getByRole("button", { name: `Edit ${NAME}`, exact: true })).toHaveCount(0);
    };

    // ══ STEP 1: the run opens on #1, which asks; every one of the six cards waits ══
    await page.getByRole("button", { name: "Tidy Up All", exact: true }).click();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(face("1")).toBeVisible();
    await expectAsks();
    await expectWalkProgress(page, 0, RUN_CARDS);

    // ══ STEP 2: pick A on #1; Save & next lands on #3, never on #2 ══
    await linkTo(A).click();
    await expect(row.getByRole("button", { name: `Edit ${NAME}`, exact: true })).toBeVisible();
    await expect(row.getByText(/b\. 1990/)).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(0);
    // Pressed directly: `saveAndNext` accepts any next card, and which card is next is the point.
    await tidyFooterButton(page, "saveAndNext", { usable: true }).click();
    await expect(face("3"), "the pick carried to #2, so the walk goes from #1 to #3").toBeVisible();
    await expect(face("2")).toHaveCount(0);
    await expectCardSettled(page);
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    // #1 passed and #2 linked: #3 and Stars' three cards are left.
    await expectWalkLeft(page, 4, RUN_CARDS);

    // ══ STEP 3: the next group. The pick carried to #RS-1; #RS-2's team is B's, so it asks ══
    const toStars = async () => {
      await tidyFooterButton(page, "skip", { usable: true }).click();
      await expect(walk).toHaveAccessibleName(INSERT_TITLE);
      await expect(face("RS-2"), "the pick carried to #RS-1, so the group settles on #RS-2").toBeVisible();
      await expect(face("RS-1")).toHaveCount(0);
      await expectCardSettled(page);
      await expectAsks();
    };
    await toStars();
    await expectAccessible(page, { within: walk, label: "Tidy Up All, a carried name still asking on another namesake's team" });

    // ══ STEP 4: Back crosses to the Base's #3, never to #RS-1; going on asks again on #RS-2 ══
    await page.goBack();
    await expect(walk).toHaveAccessibleName(BASE_TITLE);
    await expect(face("3"), "Back from #RS-2 returns to #3: #RS-1 was stepped past by a replace").toBeVisible();
    await toStars();
    await saveForLater(page);

    // ══ STEP 5: A's card list is #1, #2 and #RS-1; B and C have no card ══
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    const cards = page.getByRole("list", { name: `Cards for ${NAME}` }).getByRole("listitem");
    const none = page.getByText(`No cards link to ${NAME} yet. Link them from a set's checklist.`);
    await rowOf(A).click();
    await expect(cards).toHaveCount(3);
    await expect(cards.filter({ hasText: /#1(?!\d)/ })).toHaveCount(1);
    await expect(cards.filter({ hasText: /#2(?!\d)/ })).toHaveCount(1);
    await expect(cards.filter({ hasText: "#RS-1" })).toHaveCount(1);
    await rowOf(B).click();
    await expect(page.getByRole("button", { name: `${OLDCLUB} · 2010–2012` }), "B's detail is open").toBeVisible();
    await expect(none).toBeVisible();
    await expect(cards).toHaveCount(0);
    await rowOf(C).click();
    await expect(page.getByText("No stints recorded yet."), "C's detail is open").toBeVisible();
    await expect(none).toBeVisible();
    await expect(cards).toHaveCount(0);
  },
);
