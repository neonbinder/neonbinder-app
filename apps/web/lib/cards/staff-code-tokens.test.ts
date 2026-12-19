/**
 * NEO-871 - `takeTrailingStaffCodes`: the staff role codes a minor-league staff
 * card prints after the name come off before the name is split into people.
 * NEO-915: the codes are the Tags list (`nameTagSetOf`); each is stored with the
 * card, so what the rule hands back is what the callers keep.
 */
import { describe, expect, it } from "vitest";
import {
  ALWAYS_NAME_TAGS,
  MAX_NAME_TAGS_PER_NAME,
  STARTING_NAME_TAGS,
  STARTING_TAGS,
  STARTING_TAG_TOKENS,
  nameTagSetOf,
  startingTagOf,
  takeTrailingStaffCodes,
} from "./staff-code-tokens";

const taken = (name: string, codes: ReadonlySet<string> = STARTING_NAME_TAGS) =>
  takeTrailingStaffCodes(name, codes);

describe("takeTrailingStaffCodes", () => {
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
    ["Smith HC N N"],
    // Codes in the middle or at the start stay.
    ["HC Smith"],
    ["Pat HC Smith"],
    ["MAS Smith Jones"],
    // Capitals only, whole tokens.
    ["Pat Mas"],
    ["Pat Ga"],
    ["Pat hc"],
    ["Pat Smith Hc"],
    ["Pat SmithHC"],
    ["Pat HCS"],
    ["Pat HC-TA"],
    // Not read here: "1ST" is on the list (the chip reader needs it) but is not capitals only, so it never comes off a name's end.
    ["Pat Smith 1ST"],
    ["Pat Smith Xyz"],
    // A value that is only codes has no name for them to follow.
    ["HC"],
    ["HC / TA"],
    ["MP / N"],
    ["N"],
    [" HC "],
    [""],
  ])("leaves %j untouched", (input) => {
    expect(taken(input)).toEqual({ name: input, codes: [] });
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

  it("only MGR is always read; the starting names are the staff codes, the twelve letter chips and 1ST", () => {
    expect([...ALWAYS_NAME_TAGS]).toEqual(["MGR"]);
    expect([...STARTING_NAME_TAGS].sort()).toEqual([...STARTING_TAG_TOKENS, "MGR"].sort());
  });

  describe("nameTagSetOf (NEO-915)", () => {
    it("keeps capitals of two or more, and N, upper-cased; always adds MGR", () => {
      const set = nameTagSetOf(["hc", " pc ", "N", "R/C", "A", "1ST", "AB1", "TRAINER", ""]);
      expect([...set].sort()).toEqual(["1ST", "HC", "MGR", "N", "PC", "TRAINER"]);
    });

    it("an empty list still reads MGR", () => {
      expect([...nameTagSetOf([])].sort()).toEqual(["MGR"]);
    });

    it("takes a starting-tag record as its token", () => {
      expect([...nameTagSetOf([{ token: "HC" }, { token: "1ST", chip: "1st" }, "pc"])].sort()).toEqual([
        "1ST",
        "HC",
        "MGR",
        "PC",
      ]);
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
      expect(taken("Pat Smith PC / HC", codes)).toEqual({ name: "Pat Smith PC / HC", codes: [] });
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
      // Off the list, N stays on the name, and so does the run it ends.
      const withoutN = nameTagSetOf(["HC"]);
      expect(taken("Pat Smith HC / N", withoutN)).toEqual({ name: "Pat Smith HC / N", codes: [] });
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
