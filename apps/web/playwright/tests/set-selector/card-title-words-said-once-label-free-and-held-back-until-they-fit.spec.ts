// R1 - ONE feature (NEO-1099): which words a listing title says, when the set, the maker, the insert
// and the card's own facts overlap (convex/features/generateListing.ts):
//   * a maker's own name is not the title's autograph word: a signed card of "Historic Autographs"
//     says AUTO, unless the card itself says Signature; an insert keeps its own "Autographs", and
//     that is then the one the card needs (NEO-1025);
//   * the set's year inside an insert's name stays: "Best of 2026 Autographs" (NEO-1023);
//   * an insert whose name only repeats the set's words prints when there is room, takes the place
//     of "Insert" when there is not, and never of anything else (NEO-1031);
//   * a print run that is not numbered is left out when it equals the /N, and printed beside a
//     different one (NEO-1028);
//   * a variation whose name says "Variation" has no "Variation:" or "VAR:" label (NEO-1015).
//
// R2 - every title is a whole-value match with nothing listed as left out. Before NEO-1099 no card
// here said AUTO, "Vault" was never said twice, the insert read "Best of", and #5 said "VAR: Image
// Variation": each title below fails on any of them.
//
// Title arithmetic - computed with the builder itself (`assessListingTitle`) and exact on every
// runner: the set's minted word is padded to 15. The maker and the set are 46 characters; the
// insert "Vault" repeats the set's last word. The sport is a quiet cut, and no title below has room
// for it whether it ends in one digit or two.
//   #1 "Homecoming"            78 with "Vault" and "Insert" both in
//      "Homecoming Captain"    73 without either: "Vault" fits (79), "Insert" beside it does not
//      "Homecoming Night Ace"  75 without either: "Vault" would fit only without the "#", so both
//                              stay out and the "#" stays
//      "Signature Moment"      AUTO is not said, and both are in (79)
//   #4 77, "Insert" has no room
//   #5 73, and 79 with "Vault"; "PR 500" makes it 80, in the place of "Vault"
//
// R7a / data isolation - everything is this attempt's own and stands afterwards (SET-REGISTRY.md,
// `twr`): the set under the worker's custom sport > 2026 > "Historic Autographs", a maker row made
// by hand there and shared only by this worker's runs. No player and no team is made.
//
// Desktop and mobile - the same controls on both; nothing branches.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCardViaForm } from "../../support/cards";
import { customSport, drillToCustom, setBuilderReady, type CustomTarget } from "../../support/set-builder";
import { titleDrawer } from "../../support/title-drawer";

const MAKER = "Historic Autographs";
const YEAR_INSERT = "Best of 2026 Autographs";

test(
  "Listing titles - a maker's name is not the autograph word, a year inside an insert's name stays, a name the set already says prints only where it fits, and equal print runs and a Variation label are said once",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `${`twr${env.ATTEMPT_TOKEN}`.padEnd(15, "x")} Vault`;
    const head = `2026 ${MAKER} ${SET}`;
    expect(head, "the maker and the set are 46 characters on every runner").toHaveLength(46);
    const titles = {
      both: `${head} Vault Insert Homecoming #1 AUTO`,
      inPlaceOfInsert: `${head} Vault Homecoming Captain #1 AUTO`,
      neverForTheHash: `${head} Homecoming Night Ace #1 AUTO`,
      signature: `${head} Vault Insert Signature Moment #1`,
      yearInside: `${head} ${YEAR_INSERT} Ace #4`,
      equalRuns: `${head} Vault Ace #5 /25 Image Variation`,
      differentRuns: `${head} Ace #5 /25 PR 500 Image Variation`,
    };
    expect(Object.values(titles).map((title) => title.length)).toEqual([78, 79, 75, 79, 77, 79, 80]);

    const target: CustomTarget = {
      sport: customSport(env),
      year: "2026",
      manufacturer: MAKER,
      set: SET,
      variantType: "Insert",
    };
    const card = titleDrawer(page);

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { ...target, variant: "Vault" });

    // ── #1: signed, under a maker called "Autographs" and an insert the set already names ──
    await addCardViaForm(page, { cardNumber: "1", playerName: "Homecoming" });
    await card.open("1");
    await card.turnOn("AU", "AUTO");
    await card.regenerate();
    await card.expectTitle(titles.both);
    await expectAccessible(page, { within: card.drawer, label: "Card drawer, a signed card of a maker named Autographs" });
    for (const [name, title] of [
      ["Homecoming Captain", titles.inPlaceOfInsert],
      ["Homecoming Night Ace", titles.neverForTheHash],
      ["Signature Moment", titles.signature],
    ]) {
      await card.setName(name);
      await card.regenerate();
      await card.expectTitle(title);
    }
    await card.close();

    // ── #5: a variation, numbered to 25 with a print run of 25, then of 500 ──
    await addCardViaForm(page, { cardNumber: "5", playerName: "Ace" });
    await card.open("5");
    const printRun = card.drawer.getByRole("spinbutton", { name: "Print run", exact: true });
    const unnumbered = card.drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true });
    await card.setField(
      card.drawer.getByRole("textbox", { name: "Card variation", exact: true }),
      "Image Variation",
      "Variation",
      "Image Variation",
    );
    await card.setField(printRun, "25", "Print run", "/25");
    // Equal to /25, so the title does not use it: its save notice is the proof it is on the card.
    await card.setField(unnumbered, "25", "Print run (not numbered)");
    await card.regenerate();
    await card.expectTitle(titles.equalRuns);
    // The run is on the card all the same: the title is what says it once.
    await expect(unnumbered).toHaveValue("25");
    await expectAccessible(page, { within: card.drawer, label: "Card drawer, a named variation with equal print runs" });
    await card.setField(unnumbered, "500", "Print run (not numbered)", "PR 500");
    await card.regenerate();
    await card.expectTitle(titles.differentRuns);
    await card.close();
    // Regenerate saved it, not only showed it.
    await card.open("5");
    await card.expectTitle(titles.differentRuns);
    await card.close();

    // ── #4: an insert with the set's year and its own "Autographs" inside its name ──
    await drillToCustom(page, { ...target, variant: YEAR_INSERT });
    await addCardViaForm(page, { cardNumber: "4", playerName: "Ace" });
    await card.open("4");
    await card.turnOn("AU", "AUTO");
    await card.regenerate();
    await card.expectTitle(titles.yearInside);
    await card.close();
  },
);
