/**
 * NEO-645 — a card's own name is in its title.
 *
 * Jason, 2026-11-22: "the title generation should use the name and then the
 * cameo if it fits". 2026 Topps Base #118 is named "Hopping to It CPC" (not a
 * player) and pictures Ronald Acuña Jr.; its title says the name where a
 * player's would go, and the cameo after it.
 *
 * Jason, 2026-11-23: "Whatever name we put on a card should always show up,
 * whether that is checklist, Team Card, Boston Red Sox or just cool card. If
 * there is a name we include it in title." So no cameo is needed, a player card
 * with a name of its own shows it, and only a placeholder adds nothing (NEO-742
 * dropped the old "name merely repeats the players" exception: the name stands
 * where the players go). Never said twice: a team the name already says is not
 * added.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  leftOutOfTitle,
  preNeo1099Inputs,
  titleSubjectParts,
  type ListingCardInputs,
} from "./generateListing";

const NAME = "Hopping to It CPC";
const CAMEO = "Ronald Acuña Jr.";

const hopping: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps",
  titleLevels: [{ name: "Base", base: true }],
  cardNumber: "118",
  playerNames: [],
  cameoNames: [CAMEO],
  subjectName: NAME,
  teamNames: ["Atlanta Braves"],
  sport: "Baseball",
};

describe("a non-player card with a cameo", () => {
  test("the variant, then the name, then the cameo", () => {
    const a = assessListingTitle(hopping);
    expect(a.title).toBe("2026 Topps Base Hopping to It CPC Ronald Acuña Jr. #118 Atlanta Braves Baseball");
    expect(a.fits).toBe(true);
    expect(a.dropped).toEqual([]);
  });

  test("a Base type name is treated as for any card: the level shows, and the type word is cut like Base", () => {
    const a = assessListingTitle({
      ...hopping,
      titleLevels: [{ name: "Gold", typeName: "Base" }],
    });
    // NEO-711 (2026-12-01): the trims come before step 2 (Base), but "#" (1)
    // and periods (2) alone do not fit, so the type word "Base" goes. ("Jr"
    // was trim 5 and kept "Base"; it is step 13 now, after Base.)
    expect(a.title).toBe("2026 Topps Gold Hopping to It CPC Ronald Acuña Jr. #118 Atlanta Braves Baseball");
  });

  test("just over the cap the trims go before Base, and the cameo stays", () => {
    const fits = assessListingTitle({ ...hopping, teamNames: ["Atlanta Braves Sq"] });
    const withBase = "2026 Topps Base Hopping to It CPC Ronald Acuña Jr. #118 Atlanta Braves Sq Baseball";
    expect(withBase.length).toBeGreaterThan(80);
    // NEO-711: trims 1 ("#") and 2 (periods) are tried before step 2 (Base)
    // and fit. It was "2026 Topps Hopping to It CPC Ronald Acuña Jr. #118
    // Atlanta Braves Sq Baseball", Base cut.
    expect(fits.title).toBe("2026 Topps Base Hopping to It CPC Ronald Acuña Jr 118 Atlanta Braves Sq Baseball");
    expect(fits.dropped).toEqual([]);
  });

  test("over the cap the cameo goes first, the name stays, and the note names the cameo", () => {
    const long: ListingCardInputs = {
      ...hopping,
      teamNames: ["Atlanta Braves Spring Training Squad"],
    };
    const a = assessListingTitle(long);
    expect(`${hopping.year} ${NAME} ${CAMEO}`.length).toBeLessThan(80);
    // Without the cameo it fits; with it the full title is over 80.
    expect(assessListingTitle({ ...long, cameoNames: [] , subjectName: undefined }).title.length)
      .toBeLessThanOrEqual(80);
    expect(a.title).not.toContain("Acuña");
    expect(a.title).toContain(NAME);
    expect(a.title).toContain("Atlanta Braves Spring Training Squad");
    expect(a.title.length).toBeLessThanOrEqual(80);
    expect(a.dropped).toEqual([CAMEO]);
    expect(leftOutOfTitle(long, a.title)).toEqual([CAMEO]);
  });

  test("the name is never shortened like a first name", () => {
    const a = assessListingTitle({
      ...hopping,
      teamNames: ["Atlanta Braves Spring Training Squad Of Many Words"],
      setName: "Topps Chrome Update Series",
    });
    expect(a.title).toContain(NAME);
  });

  test("a name the cameo shares is said once, and with no other cameo the card is a plain one", () => {
    const a = assessListingTitle({ ...hopping, subjectName: CAMEO });
    expect(a.title).toBe("2026 Topps Base Ronald Acuña Jr. #118 Atlanta Braves Baseball");
  });
});

describe("every other card is as it was", () => {
  test("a placeholder name says Base and no name", () => {
    expect(assessListingTitle({ ...hopping, cameoNames: [], subjectName: "Card #118" }).title).toBe(
      "2026 Topps Base #118 Atlanta Braves Baseball",
    );
    expect(assessListingTitle({ ...hopping, cameoNames: [], subjectName: "Card #NNO" }).title).toBe(
      "2026 Topps Base #118 Atlanta Braves Baseball",
    );
    expect(assessListingTitle({ ...hopping, cameoNames: [], subjectName: "  " }).title).toBe(
      "2026 Topps Base #118 Atlanta Braves Baseball",
    );
  });

  test("no subject name: the same as before", () => {
    const a = assessListingTitle({ ...hopping, subjectName: undefined });
    expect(a.title).toBe("2026 Topps Base Ronald Acuña Jr. #118 Atlanta Braves Baseball");
  });

  test("a team that is the subject's own name is not said twice", () => {
    const a = assessListingTitle({
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps",
      titleLevels: [{ name: "Base", base: true }],
      cardNumber: "198",
      playerNames: [],
      cameoNames: ["Ceddanne Rafaela"],
      subjectName: "Boston Red Sox",
      teamNames: ["Boston Red Sox"],
      sport: "Baseball",
    });
    expect(a.title).toBe("2026 Topps Base Boston Red Sox Ceddanne Rafaela #198 Baseball");
  });

  test("a team that differs from the subject's name is kept", () => {
    const a = assessListingTitle({
      ...hopping,
      subjectName: "Boston Red Sox",
      cameoNames: ["Ceddanne Rafaela"],
      cardNumber: "198",
      teamNames: ["Atlanta Braves"],
    });
    expect(a.title).toBe(
      "2026 Topps Base Boston Red Sox Ceddanne Rafaela #198 Atlanta Braves Baseball",
    );
  });
});

describe("a name is in the title whether or not the card has a cameo (Jason, 2026-11-23)", () => {
  const card: ListingCardInputs = {
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps",
    titleLevels: [{ name: "Base", base: true }],
    cardNumber: "1",
    playerNames: [],
    teamNames: [],
    sport: "Baseball",
  };

  test("Checklist, with no team", () => {
    expect(assessListingTitle({ ...card, subjectName: "Checklist" }).title).toBe(
      "2026 Topps Base Checklist #1 Baseball",
    );
  });

  test("Team Card, with a team", () => {
    expect(
      assessListingTitle({
        ...card,
        subjectName: "Team Card",
        teamNames: ["Kansas City Royals"],
      }).title,
    ).toBe("2026 Topps Base Team Card #1 Kansas City Royals Baseball");
  });

  test("'Kansas City Royals' with the Royals team says the team once", () => {
    expect(
      assessListingTitle({
        ...card,
        subjectName: "Kansas City Royals",
        teamNames: ["Kansas City Royals"],
      }).title,
    ).toBe("2026 Topps Base Kansas City Royals #1 Baseball");
  });

  test("'Royals Team Card' with the Royals team: the name already says the team, so it is not added", () => {
    const a = assessListingTitle({
      ...card,
      subjectName: "Royals Team Card",
      teamNames: ["Kansas City Royals"],
    });
    expect(a.title).toBe("2026 Topps Base Royals Team Card #1 Baseball");
    expect(a.dropped).toEqual([]);
  });

  test("the nickname of a split team counts the same way", () => {
    expect(
      assessListingTitle({
        ...card,
        subjectName: "Red Sox Team Card",
        teamNames: ["Boston Red Sox"],
        teamSplits: [{ location: "Boston", name: "Red Sox" }],
      }).title,
    ).toBe("2026 Topps Base Red Sox Team Card #1 Baseball");
  });

  test("a place that is not the team's nickname does not hide the team", () => {
    expect(
      assessListingTitle({
        ...card,
        subjectName: "Kansas City Team Card",
        teamNames: ["Kansas City Royals"],
      }).title,
    ).toBe("2026 Topps Base Kansas City Team Card #1 Kansas City Royals Baseball");
  });

  test("a player card named for its player is titled as before (NEO-742: the name stands in for the player)", () => {
    const withPlayer = { ...card, playerNames: ["Mike Trout"], teamNames: ["Los Angeles Angels"] };
    const plain = assessListingTitle(withPlayer).title;
    expect(plain).toBe("2026 Topps Base Mike Trout #1 Los Angeles Angels Baseball");
    expect(assessListingTitle({ ...withPlayer, subjectName: "Mike Trout" }).title).toBe(plain);
    // The name as the card prints it is the name the title says: a last name
    // alone stands where the player would, as printed.
    expect(assessListingTitle({ ...withPlayer, subjectName: "Trout" }).title).toBe(
      "2026 Topps Base Trout #1 Los Angeles Angels Baseball",
    );
  });

  test("a player card with a name of its own shows the name where the player goes, and the player is not named again", () => {
    expect(
      assessListingTitle({
        ...card,
        playerNames: ["Mike Trout"],
        subjectName: "It Takes Two CPC",
      }).title,
    ).toBe("2026 Topps Base It Takes Two CPC #1 Baseball");
  });

  test("a name that contains the players stands in their place, once", () => {
    const withPlayer = { ...card, playerNames: ["Kyle Schwarber", "Pete Alonso"] };
    const a = assessListingTitle({
      ...withPlayer,
      subjectName: "National League Leaders RBI (Kyle Schwarber / Pete Alonso)",
    });
    expect(a.title).toBe(
      "2026 Topps National League Leaders RBI (Kyle Schwarber / Pete Alonso) 1 Baseball",
    );
    expect(a.title.match(/Kyle Schwarber/g)).toHaveLength(1);
  });

  test("a placeholder says no name, with or without a team", () => {
    expect(
      assessListingTitle({ ...card, subjectName: "Card #1", teamNames: ["Kansas City Royals"] }).title,
    ).toBe("2026 Topps Base #1 Kansas City Royals Baseball");
  });

  test("the name is never cut: over the cap the team goes before it", () => {
    const a = assessListingTitle({
      ...card,
      setName: "Topps Chrome Update Series Sapphire Edition",
      subjectName: "Checklist",
      teamNames: ["Kansas City Royals"],
    });
    expect(a.title).toContain("Checklist");
    expect(a.title.length).toBeLessThanOrEqual(80);
  });
});

/**
 * NEO-742 — with a card name, the name stands where the player names go and
 * the players are not named again. A name made only of people is shown as its
 * own parts, each a person to the cut steps; any other name is the subject and
 * is never cut.
 */
describe("the card name stands where the players go (NEO-742)", () => {
  const card: ListingCardInputs = {
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps",
    titleLevels: [{ name: "Base", base: true }],
    cardNumber: "1",
    playerNames: [],
    teamNames: [],
    sport: "Baseball",
  };
  const LONG_SET = "Topps Chrome Update Series Sapphire Edition Gold Refractor";

  describe("a name that says more than the players", () => {
    const buyback: ListingCardInputs = {
      ...card,
      cardNumber: "NNO",
      playerNames: ["Pete Rose"],
      teamNames: ["Cincinnati Reds"],
      subjectName: "1963 Topps Pete Rose #537 Graded",
    };

    test("Jason's buyback card: the name where Pete Rose goes, Pete Rose not said again", () => {
      const a = assessListingTitle(buyback);
      expect(a.title).toBe("2026 Topps Base 1963 Topps Pete Rose #537 Graded Cincinnati Reds Baseball");
      expect(a.title.match(/Pete Rose/g)).toHaveLength(1);
      expect(a.dropped).toEqual([]);
      expect(leftOutOfTitle(buyback, a.title)).toEqual([]);
    });

    test("over 80 the cut list runs and the name is never cut", () => {
      const long = { ...buyback, setName: LONG_SET };
      const a = assessListingTitle(long);
      expect(a.title).toBe(
        "2026 Topps Chrome Update Series Sapphire Edition Gold Refractor 1963 Topps Pete Rose #537 Graded",
      );
      // The name is the one thing the cut leaves whole; the team goes. NEO-1075:
      // an NNO card has no number to leave out.
      expect(a.dropped).toEqual(["Cincinnati Reds"]);
      expect(leftOutOfTitle(long, a.title)).toEqual(["Cincinnati Reds"]);
      expect(a.fits).toBe(false);
    });

    test("a card with no name is titled by its players, as before (placeholder or blank)", () => {
      for (const subjectName of ["Card #NNO", "Card #1", "  ", undefined]) {
        expect(assessListingTitle({ ...buyback, subjectName }).title).toBe(
          "2026 Topps Base Pete Rose Cincinnati Reds Baseball",
        );
      }
    });

    test("a manager's name is never cut: 'Jack McKeon MGR' keeps all three words", () => {
      const mckeon: ListingCardInputs = {
        ...card,
        setName: LONG_SET,
        playerNames: ["Jack McKeon"],
        teamNames: ["Cincinnati Reds Spring Squad"],
        subjectName: "Jack McKeon MGR",
      };
      const a = assessListingTitle(mckeon);
      expect(a.title).toBe("2026 Topps Chrome Update Series Sapphire Edition Gold Refractor Jack McKeon MGR");
      expect(a.title).toContain("Jack McKeon MGR");
      expect(a.dropped).toEqual(["Cincinnati Reds Spring Squad", "#1"]);
      // Said whole: nothing of the name is left out, and the player replaced by it is no loss.
      expect(leftOutOfTitle(mckeon, a.title)).toEqual(["Cincinnati Reds Spring Squad", "#1"]);
    });

    test("the substitution alone leaves nothing out", () => {
      for (const subjectName of ["Pete Rose Graded", "It Takes Two CPC", "Checklist"]) {
        const inputs = { ...buyback, playerNames: ["Pete Rose", "Johnny Bench"], subjectName };
        const a = assessListingTitle(inputs);
        expect(a.title).toContain(subjectName);
        expect(a.dropped).toEqual([]);
        expect(leftOutOfTitle(inputs, a.title)).toEqual([]);
      }
    });

    test("a cameo equal to a linked player is not named beside the name; another cameo follows it", () => {
      const a = assessListingTitle({
        ...buyback,
        cameoNames: ["Pete Rose", "Johnny Bench"],
        subjectName: "Big Red Machine",
      });
      expect(a.title).toBe("2026 Topps Base Big Red Machine Johnny Bench Cincinnati Reds Baseball");
    });
  });

  describe("a tag the card name already says is not added again", () => {
    test("'Mike Trout RC' with the RC attribute says RC once", () => {
      const a = assessListingTitle({
        ...card,
        playerNames: ["Mike Trout"],
        teamNames: ["Los Angeles Angels"],
        isRookie: true,
        subjectName: "Mike Trout RC",
      });
      expect(a.title.match(/\bRC\b/g)).toHaveLength(1);
      expect(a.title).toBe("2026 Topps Base Mike Trout RC #1 Los Angeles Angels Baseball");
    });

    test("with no RC in the name the attribute adds its RC, as before", () => {
      const a = assessListingTitle({
        ...card,
        playerNames: ["Mike Trout"],
        teamNames: ["Los Angeles Angels"],
        isRookie: true,
        subjectName: "Mike Trout",
      });
      expect(a.title).toBe("2026 Topps Base Mike Trout #1 RC Los Angeles Angels Rookie Baseball");
    });

    test("a name that says RC also stops the second spelling, Rookie", () => {
      const a = assessListingTitle({
        ...card,
        playerNames: ["Mike Trout"],
        teamNames: ["Los Angeles Angels"],
        isRookie: true,
        subjectName: "Mike Trout RC",
      });
      expect(a.title).toBe("2026 Topps Base Mike Trout RC #1 Los Angeles Angels Baseball");
      expect(a.title).not.toContain("Rookie");
    });

    test("AUTO, RELIC and the other chips the same way, by whole word and case aside", () => {
      const a = assessListingTitle({
        ...card,
        playerNames: ["Mike Trout"],
        isAutograph: true,
        isRelic: true,
        otherAttributes: ["ERR"],
        subjectName: "Mike Trout auto relic",
      });
      expect(a.title).toBe("2026 Topps Base Mike Trout auto relic #1 Baseball ERR");
      // A word that merely contains the tag does not say it.
      const b = assessListingTitle({
        ...card,
        playerNames: ["Mike Trout"],
        isAutograph: true,
        subjectName: "Mike Trout Automatic",
      });
      expect(b.title).toContain("AUTO");
      // NEO-904: the name says an autograph word in any of its forms (AU, AUTO,
      // Autograph, Autographed ...), so no second one is added.
      for (const word of ["Autographed", "Autographs", "AU", "Autos"]) {
        const c = assessListingTitle({
          ...card,
          playerNames: ["Mike Trout"],
          isAutograph: true,
          subjectName: `Mike Trout ${word}`,
        });
        expect(c.title, word).not.toMatch(/\bAUTO\b/);
      }
    });
  });

  describe("a name made only of people is its parts", () => {
    test("parts in card order, as printed, one run joined with &", () => {
      const a = assessListingTitle({
        ...card,
        playerNames: ["Johnny Bench", "Pete Rose"],
        subjectName: "Pete Rose / Johnny Bench",
      });
      expect(a.title).toBe("2026 Topps Base Pete Rose & Johnny Bench #1 Baseball");
    });

    test("the printed spelling stands: 'Trout' for Mike Trout is 'Trout'", () => {
      expect(
        assessListingTitle({ ...card, playerNames: ["Mike Trout"], subjectName: "Trout" }).title,
      ).toBe("2026 Topps Base Trout #1 Baseball");
    });

    test("step 24 takes a part's first name when its folded words equal a linked player's", () => {
      const inputs: ListingCardInputs = {
        ...card,
        setName: LONG_SET,
        cardNumber: "NNO",
        playerNames: ["Bartholomew Maximilian"],
        teamNames: ["Cincinnati Reds"],
        subjectName: "Bartholomew Maximilian",
      };
      const a = assessListingTitle(inputs);
      // NEO-1075: no "#NNO", so "Base" has room to come back.
      expect(a.title).toBe("2026 Topps Chrome Update Series Sapphire Edition Gold Refractor Base Maximilian");
      expect(a.dropped).toEqual(["Cincinnati Reds", "Bartholomew"]);
      expect(a.tidyUp).toBe(true);
      expect(leftOutOfTitle(inputs, a.title)).toEqual(["Cincinnati Reds", "Bartholomew"]);
    });

    test("a part that is not exactly a linked name keeps its first name, and the cut stops short", () => {
      // "Ronald Acuna" is Ronald Acuña Jr. without his suffix: not his NB name.
      const inputs: ListingCardInputs = {
        ...card,
        setName: `${LONG_SET} Autograph Variation`,
        cardNumber: "NNO",
        playerNames: ["Ronald Acuña Jr."],
        teamNames: ["Atlanta Braves"],
        subjectName: "Ronald Acuna",
      };
      const a = assessListingTitle(inputs);
      expect(a.title).toBe(
        "2026 Topps Chrome Update Series Sapphire Edition Gold Refractor Autograph Variation Ronald Acuna",
      );
      expect(a.dropped).toEqual(["Atlanta Braves"]);
      expect(a.fits).toBe(false);
      const exact = assessListingTitle({ ...inputs, subjectName: "Ronald Acuña Jr." });
      expect(exact.title).toBe(
        "2026 Topps Chrome Update Series Sapphire Edition Gold Refractor Autograph Variation Acuña",
      );
    });

    test("step 14 takes the parts' generational suffixes, never listed as left out", () => {
      const inputs: ListingCardInputs = {
        ...card,
        setName: "Topps Chrome Update Series S",
        playerNames: ["Ken Griffey Jr.", "Ken Griffey Sr."],
        teamNames: ["Cincinnati Reds"],
        subjectName: "Ken Griffey Sr. / Ken Griffey Jr.",
      };
      const a = assessListingTitle(inputs);
      expect(a.title).toBe("2026 Topps Chrome Update Series S Base Ken Griffey Ken Griffey 1 Cincinnati Reds");
      expect(leftOutOfTitle(inputs, a.title)).toEqual([]);
    });

    test("Jason's example: 'Gunnar Henderson & Ken Griffey Jr.' is two people, cut to 'Henderson & Griffey'", () => {
      const inputs: ListingCardInputs = {
        ...card,
        setName: "Topps Chrome Update Series Sapphire Edition Gold Refractor Autograph",
        cardNumber: "NNO",
        playerNames: ["Gunnar Henderson", "Ken Griffey Jr."],
        subjectName: "Gunnar Henderson & Ken Griffey Jr.",
      };
      // It fits whole: the " & " name is two parts, shown as the card has it.
      const whole = assessListingTitle({ ...inputs, setName: "Topps" });
      expect(whole.title).toBe("2026 Topps Base Gunnar Henderson & Ken Griffey Jr. Baseball");
      const a = assessListingTitle(inputs);
      expect(a.title).toContain("Henderson & Griffey");
      expect(a.title).not.toContain("Gunnar");
      expect(a.title).not.toContain("Ken");
      expect(a.title).not.toContain("Jr");
    });

    test("an ' and ' join splits the same way; a name with more than people in it stays whole", () => {
      const a = assessListingTitle({
        ...card,
        playerNames: ["Pete Rose", "Johnny Bench"],
        subjectName: "Pete Rose and Johnny Bench",
      });
      expect(a.title).toBe("2026 Topps Base Pete Rose & Johnny Bench #1 Baseball");
      const b = assessListingTitle({
        ...card,
        setName: "Topps Chrome Update Series Sapphire Edition Gold Refractor Autograph",
        cardNumber: "NNO",
        playerNames: ["Gunnar Henderson", "Ken Griffey Jr."],
        subjectName: "Gunnar Henderson & Ken Griffey Jr. Dual",
      });
      expect(b.title).toContain("Gunnar Henderson & Ken Griffey Jr. Dual");
    });

    test("the printed spelling counts as the card's people: 'Doc Gooden' on Dwight Gooden takes the first-name cut", () => {
      const inputs: ListingCardInputs = {
        ...card,
        setName: `${LONG_SET} Xyzzyxy`,
        cardNumber: "NNO",
        playerNames: ["Dwight Gooden"],
        printedPlayerNames: ["Doc Gooden"],
        teamNames: ["New York Mets"],
        subjectName: "Doc Gooden",
      };
      const a = assessListingTitle(inputs);
      expect(a.title).toBe("2026 Topps Chrome Update Series Sapphire Edition Gold Refractor Xyzzyxy Gooden");
      expect(a.dropped).toEqual(["New York Mets", "Doc"]);
      // Without the printed spelling the name is not people-only: it stands whole.
      const without = assessListingTitle({ ...inputs, printedPlayerNames: undefined });
      expect(without.title).toContain("Doc Gooden");
      expect(without.fits).toBe(false);
    });

    test("the card's name is said once: a cameo it names is not named again", () => {
      const a = assessListingTitle({
        ...card,
        cardNumber: "NNO",
        playerNames: ["Ronald Acuña Jr."],
        cameoNames: ["Mike Trout"],
        subjectName: "Ronald Acuna Jr / Mike Trout",
      });
      // NEO-1099 (ruling 6): the player's own spelling, accent and period.
      expect(a.title).toBe("2026 Topps Base Ronald Acuña Jr. & Mike Trout Baseball");
    });
  });
});

describe("titleSubjectParts (NEO-742 \"Title built from\" chips)", () => {
  test("a name with extra information is the subject, names no people, and is by name", () => {
    expect(titleSubjectParts({ ...hopping, playerNames: ["Ronald Acuña Jr."] })).toEqual({
      subject: NAME,
      people: [],
      byName: true,
    });
  });

  test("a people-only name gives its parts as the people, with no subject", () => {
    const parts = titleSubjectParts({
      ...hopping,
      playerNames: ["Ronald Acuña Jr."],
      cameoNames: ["Mike Trout"],
      subjectName: "Ronald Acuna Jr / Mike Trout",
    });
    expect(parts.subject).toBeUndefined();
    expect(parts.byName).toBe(true);
    expect(parts.people).toEqual(["Ronald Acuña Jr.", "Mike Trout"]);
  });

  test.each([
    ["no name", undefined],
    ["a Card #N placeholder", "Card #118"],
  ])("%s is not by name and names the players", (_label, subjectName) => {
    expect(
      titleSubjectParts({ ...hopping, playerNames: ["Ronald Acuña Jr."], cameoNames: [], subjectName }),
    ).toEqual({ people: ["Ronald Acuña Jr."], byName: false });
  });
});

/**
 * NEO-1099 (ruling 6). Jason: "Ideally the wording in the title matches what is
 * printed on the card": only punctuation, spacing, capitals and accents take
 * the linked player's spelling.
 */
describe("a card name takes its linked player's spelling in the title", () => {
  const named = (subjectName: string, playerNames: string[]): ListingCardInputs => ({
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps",
    cardNumber: "1",
    subjectName,
    playerNames,
  });
  const title = (inputs: ListingCardInputs) => assessListingTitle(inputs).title;

  test("a doubled apostrophe prints as one, and the old form keeps it", () => {
    const latson = named("Ta''Niya Latson", ["Ta'Niya Latson"]);
    expect(title(latson)).toBe("2026 Topps Ta'Niya Latson #1");
    expect(title(preNeo1099Inputs(latson))).toBe("2026 Topps Ta''Niya Latson #1");
    expect(latson.subjectName).toBe("Ta''Niya Latson");
  });

  test("a doubled apostrophe prints as one with no linked player to spell it", () => {
    expect(title(named("Ta''Niya Latson Highlights", []))).toBe(
      "2026 Topps Ta'Niya Latson Highlights #1",
    );
  });

  test("punctuation, spaces and capitals follow the player, one person or several", () => {
    expect(title(named("CJ STROUD", ["C.J. Stroud"]))).toBe("2026 Topps C.J. Stroud #1");
    expect(title(named("CJ Stroud & BO NIX", ["C.J. Stroud", "Bo Nix"]))).toBe(
      "2026 Topps C.J. Stroud & Bo Nix #1",
    );
  });

  test("a different printed name stays as printed", () => {
    const gooden = { ...named("Doc Gooden", ["Dwight Gooden"]), printedPlayerNames: ["Doc Gooden"] };
    expect(title(gooden)).toBe("2026 Topps Doc Gooden #1");
  });

  test("a name with extra words loses none of its characters", () => {
    const leaders = named("Leaders RBI (Kyle Schwarber / Pete Alonso)", [
      "Kyle Schwarber",
      "Pete Alonso",
    ]);
    expect(title(leaders)).toBe("2026 Topps Leaders RBI (Kyle Schwarber / Pete Alonso) #1");
  });
});
