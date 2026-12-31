/**
 * NEO-871 / NEO-1109 - `takeNameTags`: the tags a name prints come off before
 * the name is split into people. NEO-915: they are the Tags list
 * (`nameTagSetOf`) and are stored with the card, so what the rule hands back is
 * what the callers keep. NEO-1109 (Jason): "we should just look for all
 * tags/chips/attributes, whatever we called them, everywhere in the title", a
 * standalone word, except a tag word that starts a person's name: one the
 * name needs to have two words, so exactly one ordinary word is left without it.
 */
import { describe, expect, it } from "vitest";
import {
  CODE_NAME_TAGS,
  MAX_NAME_TAGS_PER_NAME,
  STARTING_NAME_TAGS,
  STARTING_TAGS,
  STARTING_TAG_TOKENS,
  isOnlyNameTags,
  nameTagSetOf,
  startingTagOf,
  tagWordsIn,
  takeNameTags,
} from "./staff-code-tokens";

const taken = (name: string, codes: ReadonlySet<string> = STARTING_NAME_TAGS) =>
  takeNameTags(name, codes);

describe("takeNameTags", () => {
  it.each([
    ["Brett Kennedy PC", "Brett Kennedy", ["PC"]],
    ["Jacoby Dale HC / TA", "Jacoby Dale", ["HC", "TA"]],
    ["Caitlin Haworth MP / N", "Caitlin Haworth", ["MP", "N"]],
    ["Mar-Kun / Rine-Chan / Zu-Chan MAS", "Mar-Kun / Rine-Chan / Zu-Chan", ["MAS"]],
    ["Jose Caceres / Brett Kennedy PC", "Jose Caceres / Brett Kennedy", ["PC"]],
    ["Brian Pozos CO", "Brian Pozos", ["CO"]],
    ["Brian Pozos HC / CO", "Brian Pozos", ["HC", "CO"]],
    ["Smith HC, TA", "Smith", ["HC", "TA"]],
    ["Smith HC,TA", "Smith", ["HC", "TA"]],
    ["Smith  HC  /  TA  ", "Smith", ["HC", "TA"]],
    ["Smith/HC", "Smith", ["HC"]],
    ["Smith / HC", "Smith", ["HC"]],
    ["Smith SAGM / SCO / ACO / INH / GA / KYU / GM / CM / BC / AT / SC", "Smith", [
      "SAGM", "SCO", "ACO", "INH", "GA", "KYU", "GM", "CM", "BC", "AT", "SC",
    ]],
    // NEO-915: MGR always comes off (it is a code-table chip); CO is a starting tag.
    ["Lena Valenzuela MGR / SAGM", "Lena Valenzuela", ["MGR", "SAGM"]],
    // NEO-915 (Jason: the 13 card-type chips "work the same"): the twelve that are
    // capitals come off a name's end like any tag.
    ["Pat Smith LL", "Pat Smith", ["LL"]],
    ["Pat Smith LL HC", "Pat Smith", ["LL", "HC"]],
    ["Pat Smith TC", "Pat Smith", ["TC"]],
    ["Pat Smith MGR", "Pat Smith", ["MGR"]],
    // A code in the middle of the run is part of it; one before a name is not.
    ["Pete Rose MGR / HC", "Pete Rose", ["MGR", "HC"]],
  ])("%j -> %j, taking %j", (input, name, codes) => {
    expect(taken(input)).toEqual({ name, codes });
  });

  it("takes each code once, in the order printed", () => {
    expect(taken("Smith HC / HC / TA")).toEqual({ name: "Smith", codes: ["HC", "TA"] });
  });

  it.each([
    ["Mike Trout"],
    // "N" alone is never a code.
    ["Pat N"],
    ["Pat Smith N"],
    // NEO-1109: a tag word that starts a person's name stays.
    ["HC Smith"],
    ["CM Punk"],
    ["John Cena / CM Punk"],
    ["John Cena & CM Punk"],
    ["AS Roma"],
    ["John Cena & AS Roma"],
    ["CM Punk Jr."],
    ["CM Punk III"],
    ["CM Punk, Jr."],
    ["CM Punk - Raw Is War"],
    ["CM Punk & John Cena"],
    // Capitals at the end of a name are not ordinary words.
    ["CM Punk WC"],
    ["LL Cool J"],
    ["AS Monaco FC"],
    ["CM PUNK"],
    // Capitals only, whole words.
    ["Pat Mas"],
    ["Pat Ga"],
    ["Pat hc"],
    ["Pat Smith Hc"],
    ["Pat SmithHC"],
    ["Pat HCS"],
    ["Pat HC-TA"],
    ["Pat Smith Xyz"],
    // Words that are not on the Tags list stay.
    ["Pat Smith WC"],
    ["Pat Smith VC"],
    ["Pat Smith ALDS"],
    // A value that is only tags has no name for them to follow.
    ["HC / TA"],
    ["MP / N"],
    ["SP, VAR"],
    ["HC"],
    ["TC CO"],
    ["N"],
    [" HC "],
    [""],
  ])("leaves %j untouched", (input) => {
    expect(taken(input)).toEqual({ name: input, codes: [] });
  });

  // NEO-1109: anywhere as a standalone word, not only at the end.
  it.each([
    ["Pat HC Smith", "Pat Smith", ["HC"]],
    ["Manny Machado SP, VAR", "Manny Machado", ["SP", "VAR"]],
    ["Fernando Tatis Jr., Manny Machado WC, SP, VAR", "Fernando Tatis Jr., Manny Machado WC", ["SP", "VAR"]],
    ["Pat Smith RC / John Doe AU", "Pat Smith / John Doe", ["RC", "AU"]],
    ["Pat Smith ERR, John Doe", "Pat Smith, John Doe", ["ERR"]],
    ["Pat Smith (RC)", "Pat Smith", ["RC"]],
    ["Pat Smith [UER] (Action)", "Pat Smith (Action)", ["UER"]],
    ["Pat Smith/ERR", "Pat Smith", ["ERR"]],
    ["Pat Smith 1ST", "Pat Smith", ["1ST"]],
    ["1ST Pat Smith", "Pat Smith", ["1ST"]],
    ["SP Pat Smith", "Pat Smith", ["SP"]],
    ["Pat Smith / SP, VAR", "Pat Smith", ["SP", "VAR"]],
    ["Pat Smith SP & John Doe", "Pat Smith & John Doe", ["SP"]],
    ["John Doe & SP", "John Doe", ["SP"]],
    ["CM Punk SP", "CM Punk", ["SP"]],
    ["Pat Smith EXCH FY RELIC SSP MGR", "Pat Smith", ["EXCH", "FY", "RELIC", "SSP", "MGR"]],
    ["Pat Smith ASR", "Pat Smith", ["AS"]],
    ["Pat Smith FBC", "Pat Smith", ["1ST"]],
  ])("%j -> %j, taking %j", (input, name, codes) => {
    expect(taken(input)).toEqual({ name, codes });
  });

  // Two or more ordinary words are left without it, so the name never needed it.
  it.each([
    ["AS Aaron Judge", "Aaron Judge", ["AS"]],
    ["LL Batting Leaders", "Batting Leaders", ["LL"]],
    // Capitals before the last lowercase-bearing word are initials, and count.
    ["AS J.D. Davis", "J.D. Davis", ["AS"]],
    ["LL JT Realmuto", "JT Realmuto", ["LL"]],
    ["AS Aaron Judge WC", "Aaron Judge WC", ["AS"]],
    // All capitals: every word counts.
    ["AS AARON JUDGE", "AARON JUDGE", ["AS"]],
    ["MAS Smith Jones", "Smith Jones", ["MAS"]],
    ["AS Aaron Judge Jr.", "Aaron Judge Jr.", ["AS"]],
    ["Pat Smith / AS Aaron Judge", "Pat Smith / Aaron Judge", ["AS"]],
    ["LL Batting Leaders / CM Punk", "Batting Leaders / CM Punk", ["LL"]],
  ])("a leading tag the name does not need comes off: %j -> %j", (input, name, codes) => {
    expect(taken(input)).toEqual({ name, codes });
  });

  it.each([
    ["CM Punk RC", "CM Punk", ["RC"]],
    ["CM Punk (RC)", "CM Punk", ["RC"]],
    ["CM Punk HC / TA", "CM Punk", ["HC", "TA"]],
    ["CM Punk HC N", "CM Punk", ["HC", "N"]],
    ["AS Roma LL", "AS Roma", ["LL"]],
  ])("other tags are not ordinary words: %j -> %j", (input, name, codes) => {
    expect(taken(input)).toEqual({ name, codes });
  });

  it.each(["CM Punk HOF", "CM Punk Exchange"])("a checklist marker word is not one either: %j", (name) => {
    expect(tagWordsIn(name, STARTING_NAME_TAGS)).toEqual([]);
  });

  it("tagWordsIn claims what a text prints, a text that is only tags included", () => {
    expect(tagWordsIn("(SP) VAR", STARTING_NAME_TAGS)).toEqual(["SP", "VAR"]);
    expect(tagWordsIn("AS Roma", STARTING_NAME_TAGS)).toEqual([]);
    expect(tagWordsIn("HC", STARTING_NAME_TAGS)).toEqual(["HC"]);
    expect(isOnlyNameTags("TC CO", STARTING_NAME_TAGS)).toBe(true);
    expect(isOnlyNameTags("Mets TC", STARTING_NAME_TAGS)).toBe(false);
  });

  it("does not take an N that follows a non-code, even beside a real run", () => {
    expect(taken("Smith N HC / TA")).toEqual({ name: "Smith N", codes: ["HC", "TA"] });
  });

  it("takes an N after each code it follows", () => {
    expect(taken("Smith HC / N / MP / N")).toEqual({ name: "Smith", codes: ["HC", "N", "MP"] });
  });

  it("leaves a team's name alone", () => {
    for (const team of ["Kansas City Royals", "Dallas Stars", "Sacramento Kings", "Mets"]) {
      expect(taken(team)).toEqual({ name: team, codes: [] });
    }
  });

  it("starts with the 17 staff codes (neither chip nor name) and the 13 card-type chips (both)", () => {
    const staff = [
      "AT", "SCO", "HC", "PC", "BC", "CM", "GM", "ACO", "MP", "TA", "MAS", "SC", "INH", "GA", "KYU", "SAGM", "N",
    ];
    const cardTypes: Array<[string, string, string]> = [
      ["TC", "TC", "Team Card"],
      ["CL", "CL", "Checklist"],
      ["LL", "LL", "League Leaders"],
      ["AS", "AS", "All-Star"],
      ["HL", "HL", "Highlight"],
      ["RB", "RB", "Record Breaker"],
      ["PS", "PS", "Postseason"],
      ["AW", "AW", "Award Winner"],
      ["CO", "CO", "Coach"],
      ["DP", "DP", "Draft Pick"],
      ["IR", "IR", "Instant Replay"],
      ["PB", "PB", "Pro Bowl"],
      ["1ST", "1st", "First Card"],
    ];
    expect(STARTING_TAGS.slice(0, 17)).toEqual(staff.map((token) => ({ token })));
    expect(STARTING_TAGS.slice(17)).toEqual(cardTypes.map(([token, chip, name]) => ({ token, chip, name })));
    expect(STARTING_TAGS).toHaveLength(30);
    expect(STARTING_TAG_TOKENS).toEqual([...staff, ...cardTypes.map(([token]) => token)]);
    // No chip over the 4-character limit.
    for (const tag of STARTING_TAGS) expect((tag.chip ?? "").length).toBeLessThanOrEqual(4);
  });

  it("startingTagOf finds a starting tag by token, ignoring case and padding", () => {
    expect(startingTagOf(" ll ")).toEqual({ token: "LL", chip: "LL", name: "League Leaders" });
    expect(startingTagOf("1st")).toEqual({ token: "1ST", chip: "1st", name: "First Card" });
    expect(startingTagOf("HC")).toEqual({ token: "HC" });
    expect(startingTagOf("XYZ")).toBeUndefined();
  });

  it("the code-table letters are always read, beside the staff codes, the twelve letter chips and 1ST", () => {
    expect([...CODE_NAME_TAGS]).toEqual([
      "RC", "AU", "SP", "SSP", "VAR", "ERR", "UER", "EXCH", "FY", "MGR", "RELIC",
    ]);
    expect([...STARTING_NAME_TAGS].sort()).toEqual([...STARTING_TAG_TOKENS, ...CODE_NAME_TAGS].sort());
  });

  describe("nameTagSetOf (NEO-915)", () => {
    it("keeps capitals of two or more, and N, upper-cased; always adds the code letters", () => {
      const set = nameTagSetOf(["hc", " pc ", "N", "R/C", "A", "1ST", "AB1", "TRAINER", ""]);
      expect([...set].sort()).toEqual(["1ST", "HC", "N", "PC", "TRAINER", ...CODE_NAME_TAGS].sort());
    });

    it("an empty list still reads the code letters", () => {
      expect([...nameTagSetOf([])].sort()).toEqual([...CODE_NAME_TAGS].sort());
    });

    it("takes a starting-tag record as its token", () => {
      expect([...nameTagSetOf([{ token: "HC" }, { token: "1ST", chip: "1st" }, "pc"])].sort()).toEqual(
        ["1ST", "HC", "PC", ...CODE_NAME_TAGS].sort(),
      );
    });
  });

  describe("with a tag set of its own (NEO-915)", () => {
    it("takes a code that was added, one longer than any starting code", () => {
      const codes = nameTagSetOf([...STARTING_TAGS, "TRAINER"]);
      expect(taken("Pat Smith TRAINER", codes)).toEqual({ name: "Pat Smith", codes: ["TRAINER"] });
      expect(taken("Pat Smith HC / TRAINER / N", codes)).toEqual({
        name: "Pat Smith",
        codes: ["HC", "TRAINER", "N"],
      });
      // Without it in the set the same name is left alone.
      expect(taken("Pat Smith TRAINER")).toEqual({ name: "Pat Smith TRAINER", codes: [] });
    });

    it("takes a short added code", () => {
      expect(taken("Pat Smith ZZ", nameTagSetOf(["ZZ"]))).toEqual({ name: "Pat Smith", codes: ["ZZ"] });
    });

    it("leaves a code that was removed", () => {
      const codes = nameTagSetOf(STARTING_TAG_TOKENS.filter((c) => c !== "HC"));
      expect(taken("Pat Smith HC", codes)).toEqual({ name: "Pat Smith HC", codes: [] });
      expect(taken("Pat Smith PC / HC", codes)).toEqual({ name: "Pat Smith / HC", codes: ["PC"] });
      expect(taken("Pat Smith HC / PC", codes)).toEqual({ name: "Pat Smith HC", codes: ["PC"] });
    });

    it("reads a token only as long as the longest code in the set", () => {
      const short = nameTagSetOf(["HC"]);
      // "SCOUTS" is not in the set and is longer than every code in it: never a token.
      expect(taken("Pat Smith SCOUTS", short)).toEqual({ name: "Pat Smith SCOUTS", codes: [] });
      const long = nameTagSetOf(["HC", "SCOUTS"]);
      expect(taken("Pat Smith SCOUTS", long)).toEqual({ name: "Pat Smith", codes: ["SCOUTS"] });
      // A token longer than the longest code never matches, whatever follows it.
      expect(taken("Pat Smith SCOUTSS / HC", long)).toEqual({ name: "Pat Smith SCOUTSS", codes: ["HC"] });
    });

    it("reads N only while it is on the list, and only right after a code", () => {
      const withN = nameTagSetOf(["HC", "N"]);
      expect(taken("Pat Smith HC / N", withN)).toEqual({ name: "Pat Smith", codes: ["HC", "N"] });
      expect(taken("Pat Smith N", withN)).toEqual({ name: "Pat Smith N", codes: [] });
      // Off the list, N stays on the name.
      const withoutN = nameTagSetOf(["HC"]);
      expect(taken("Pat Smith HC / N", withoutN)).toEqual({ name: "Pat Smith / N", codes: ["HC"] });
      expect(taken("Pat Smith HC", withoutN)).toEqual({ name: "Pat Smith", codes: ["HC"] });
    });

    it("leaves a run of more than 24 distinct codes on the name", () => {
      const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
      const many = letters.slice(0, MAX_NAME_TAGS_PER_NAME + 1).map((c) => `${c}Z`);
      const set = nameTagSetOf(many);
      const name = `Pat Smith ${many.join(" / ")}`;
      expect(many).toHaveLength(25);
      expect(taken(name, set)).toEqual({ name, codes: [] });
      // 24 distinct codes still come off.
      const fits = many.slice(0, MAX_NAME_TAGS_PER_NAME);
      expect(taken(`Pat Smith ${fits.join(" / ")}`, set)).toEqual({ name: "Pat Smith", codes: fits });
      // Repeats are not distinct.
      expect(taken(`Pat Smith ${fits.join(" / ")} / ${fits[0]}`, set).codes).toEqual(fits);
    });

    it("takes nothing from an empty set", () => {
      expect(taken("Pat Smith HC", new Set())).toEqual({ name: "Pat Smith HC", codes: [] });
    });
  });

  it("reads a huge input in one linear pass", () => {
    const run = `Smith${" HC /".repeat(200_000)}`;
    const noRun = `${"a ".repeat(500_000)}HC`;
    const longToken = `${"HC".repeat(500_000)}`;
    const commas = `Smith${" , ".repeat(300_000)}HC`;
    expect(taken(run).name).toBe("Smith");
    expect(taken(noRun).codes).toEqual(["HC"]);
    expect(taken(longToken)).toEqual({ name: longToken, codes: [] });
    expect(taken(commas)).toEqual({ name: `Smith`, codes: ["HC"] });
  });
});

describe("NEO-1109: all-capitals text, typed names, \"1st\" and the cap", () => {
  it.each(["SUNSET AT WRIGLEY", "AARON JUDGE AS CAPTAIN", "AARON JUDGE AS CAPTAIN (image variation)"])(
    "all capitals: a tag word an ordinary word follows stays: %j",
    (name) => {
      expect(taken(name)).toEqual({ name, codes: [] });
      expect(tagWordsIn(name, STARTING_NAME_TAGS)).toEqual([]);
    },
  );

  it.each([
    ["BRETT KENNEDY PC", "BRETT KENNEDY", ["PC"]],
    ["BRETT KENNEDY PC JR.", "BRETT KENNEDY JR.", ["PC"]],
    ["AARON JUDGE, SP, VAR", "AARON JUDGE", ["SP", "VAR"]],
    ["AARON JUDGE SP CAPTAIN", "AARON JUDGE CAPTAIN", ["SP"]],
    ["AS AARON JUDGE", "AARON JUDGE", ["AS"]],
    ["JACOBY DALE HC / TA", "JACOBY DALE", ["HC", "TA"]],
  ])("all capitals: %j -> %j", (raw, name, codes) => {
    expect(taken(raw)).toEqual({ name, codes });
  });

  it("all capitals: a first word the name needs stays", () => {
    expect(taken("CM PUNK")).toEqual({ name: "CM PUNK", codes: [] });
  });

  it("mixed case still takes a tag inside a name", () => {
    expect(taken("Sunset AT Wrigley")).toEqual({ name: "Sunset Wrigley", codes: ["AT"] });
  });

  it.each(["BC Place Stadium", "RB St. Clair", "Sunset AT Wrigley", "AS Aaron Judge"])(
    "typed: a tag word an ordinary word follows stays: %j",
    (name) => {
      expect(takeNameTags(name, STARTING_NAME_TAGS, { typed: true })).toEqual({ name, codes: [] });
    },
  );

  it.each([
    ["Brett Kennedy PC", "Brett Kennedy", ["PC"]],
    ["Pat Smith, LL, Juan Soto", "Pat Smith, Juan Soto", ["LL"]],
    ["Pat Smith MP / N", "Pat Smith", ["MP", "N"]],
    ["RC Pat Smith", "Pat Smith", ["RC"]],
  ])("typed: %j -> %j", (raw, name, codes) => {
    expect(takeNameTags(raw, STARTING_NAME_TAGS, { typed: true })).toEqual({ name, codes });
  });

  it.each(["Aaron Judge 1st Home Run", "1st Base", "Aaron Judge 1st"])("\"1st\" is a word of the name: %j", (name) => {
    expect(taken(name)).toEqual({ name, codes: [] });
  });

  it("1ST and FBC are the first-card tag", () => {
    expect(taken("Aaron Judge 1ST")).toEqual({ name: "Aaron Judge", codes: ["1ST"] });
    expect(taken("Aaron Judge FBC")).toEqual({ name: "Aaron Judge", codes: ["1ST"] });
  });

  it("reads a huge all-capitals input in one linear pass", () => {
    const run = `SMITH${" AT BAT /".repeat(100_000)}`;
    expect(taken(run).codes).toEqual([]);
    expect(takeNameTags(`${"(".repeat(200_000)}PC`, STARTING_NAME_TAGS, { typed: true }).codes).toEqual([]);
  });

  it("claims none past the cap, as none is taken", () => {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    const many = letters.slice(0, MAX_NAME_TAGS_PER_NAME + 1).map((c) => `${c}Z`);
    const set = nameTagSetOf(many);
    expect(tagWordsIn(`Pat Smith ${many.join(" / ")}`, set)).toEqual([]);
    const fits = many.slice(0, MAX_NAME_TAGS_PER_NAME);
    expect(tagWordsIn(`Pat Smith ${fits.join(" / ")}`, set)).toEqual(fits);
  });
});
