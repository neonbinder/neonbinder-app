/**
 * NEO-743 — the pure half of the card-tag vocabulary: normalising a token and
 * a name, the map built from the table's rows, and what is unknown.
 */
import { describe, expect, test } from "vitest";
import { isCodeAttributeToken } from "./cardAttributes";
import {
  ATTRIBUTE_TAG_NAME_MAX,
  ATTRIBUTE_TAG_TOKEN_MAX,
  MAX_ATTRIBUTE_TAGS,
  chipTargetProblem,
  normalizeTagName,
  normalizeTagToken,
  tagMapForTokens,
  tagMapFromRows,
  tagMeaningOf,
  tagTokenProblem,
  unknownTagTokens,
  withTagMeaning,
} from "./attributeTags";

const named = (name: string) => ({ kind: "named" as const, name });
const dropped = { kind: "dropped" as const };

describe("normalizeTagToken", () => {
  test("trims and upper-cases, nothing else", () => {
    expect(normalizeTagToken("  xyz ")).toBe("XYZ");
    expect(normalizeTagToken("a-b/c")).toBe("A-B/C");
  });
});

describe("tagTokenProblem", () => {
  test("1-32 characters, no control characters", () => {
    expect(tagTokenProblem("X")).toBeNull();
    expect(tagTokenProblem("x".repeat(ATTRIBUTE_TAG_TOKEN_MAX))).toBeNull();
    expect(tagTokenProblem("x".repeat(ATTRIBUTE_TAG_TOKEN_MAX + 1))).not.toBeNull();
    expect(tagTokenProblem("   ")).not.toBeNull();
    expect(tagTokenProblem("a\nb")).not.toBeNull();
    expect(tagTokenProblem("a\u0007b")).not.toBeNull();
    expect(tagTokenProblem("a b")).not.toBeNull();
  });
});

describe("normalizeTagName", () => {
  test("trims and strips ONE trailing full stop", () => {
    expect(normalizeTagName("  Cross Zone ")).toEqual({ ok: true, name: "Cross Zone" });
    expect(normalizeTagName("Cross Zone.")).toEqual({ ok: true, name: "Cross Zone" });
    expect(normalizeTagName("Cross Zone . ")).toEqual({ ok: true, name: "Cross Zone" });
    expect(normalizeTagName("Cross Zone..")).toEqual({ ok: true, name: "Cross Zone." });
    expect(normalizeTagName("Jr. Edition")).toEqual({ ok: true, name: "Jr. Edition" });
  });

  test("refuses blank, over 40, control characters, newlines and brackets", () => {
    for (const bad of ["", "   ", ".", " . ", "x".repeat(ATTRIBUTE_TAG_NAME_MAX + 1), "a\nb", "a\tb", "a\u0000b", "a (b)", "a)", "(a"]) {
      expect(normalizeTagName(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(normalizeTagName("x".repeat(ATTRIBUTE_TAG_NAME_MAX)).ok).toBe(true);
  });

  test("refuses angle brackets with its own message (S4)", () => {
    for (const bad of ["a<b", "a>b", "<script>", "a > b"]) {
      expect(normalizeTagName(bad), JSON.stringify(bad)).toEqual({
        ok: false,
        message: "A name can't hold angle brackets.",
      });
    }
  });

  test("a refusal carries a message", () => {
    const r = normalizeTagName("");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message.length).toBeGreaterThan(0);
  });
});

describe("tagMapFromRows", () => {
  test("keeps order, normalises tokens, first row of a token wins, drops code tokens", () => {
    const map = tagMapFromRows([
      { token: "xyz", meaning: named("Cross Zone") },
      { token: "XYZ", meaning: dropped },
      { token: "QQQ", meaning: dropped },
      { token: "TC", meaning: named("Not a team card") },
      { token: "SN25", meaning: dropped },
      { token: "  ", meaning: dropped },
    ]);
    expect(map).toEqual([
      { token: "XYZ", meaning: named("Cross Zone") },
      { token: "QQQ", meaning: dropped },
    ]);
  });

  test("the cap is a constant the table is read to", () => {
    expect(MAX_ATTRIBUTE_TAGS).toBe(500);
  });
});

describe("tagMeaningOf / tagMapForTokens / withTagMeaning", () => {
  const map = tagMapFromRows([
    { token: "XYZ", meaning: named("Cross Zone") },
    { token: "QQQ", meaning: dropped },
  ]);

  test("a token reads its meaning case-insensitively; an unknown one reads nothing", () => {
    expect(tagMeaningOf(map, "xyz")).toEqual(named("Cross Zone"));
    expect(tagMeaningOf(map, " qqq ")).toEqual(dropped);
    expect(tagMeaningOf(map, "NOPE")).toBeUndefined();
    expect(tagMeaningOf(undefined, "XYZ")).toBeUndefined();
  });

  test("the code wins even when a row somehow names the token", () => {
    const rogue = [{ token: "TC", meaning: dropped }];
    expect(tagMeaningOf(rogue, "TC")).toBeUndefined();
    expect(tagMapForTokens(rogue, ["TC"])).toEqual([]);
  });

  test("a card's slice is the entries its tokens use, once each, in the tokens' order", () => {
    expect(tagMapForTokens(map, ["qqq", "NOPE", "xyz", "QQQ"])).toEqual([
      { token: "QQQ", meaning: dropped },
      { token: "XYZ", meaning: named("Cross Zone") },
    ]);
    expect(tagMapForTokens(map, [])).toEqual([]);
  });

  test("withTagMeaning sets, replaces and removes", () => {
    expect(withTagMeaning(map, "xyz", undefined)).toEqual([{ token: "QQQ", meaning: dropped }]);
    expect(tagMeaningOf(withTagMeaning(map, "xyz", dropped), "XYZ")).toEqual(dropped);
    expect(tagMeaningOf(withTagMeaning(undefined, "new", dropped), "NEW")).toEqual(dropped);
  });
});

describe("unknownTagTokens", () => {
  const map = tagMapFromRows([{ token: "XYZ", meaning: dropped }]);

  test("a stored bare SN is the #'d chip, never unknown (NEO-743)", () => {
    expect(unknownTagTokens(["SN", "sn", " SN ", "Foo"], [])).toEqual(["Foo"]);
  });

  test("a chip in no table and with no row is unknown, as stored, once each", () => {
    expect(unknownTagTokens(["xyz", "Foo", "foo", "bar"], map)).toEqual(["Foo", "bar"]);
  });

  test("code chips, unmatched markers and print runs are never unknown", () => {
    expect(unknownTagTokens(["RC", "AU", "SP", "FY", "TC", "MGR", "UNMATCHED-1", "SN25", "1/1", "ERR"], [])).toEqual([]);
  });

  test("no chips, no unknowns; an empty vocabulary leaves every other chip unknown", () => {
    expect(unknownTagTokens(undefined, map)).toEqual([]);
    expect(unknownTagTokens([], map)).toEqual([]);
    expect(unknownTagTokens(["Foo"], [])).toEqual(["Foo"]);
  });

  test("leaves out a chip no row could hold: over 32, or with a control character (S5)", () => {
    const long = "L".repeat(ATTRIBUTE_TAG_TOKEN_MAX + 1);
    expect(unknownTagTokens([long, "Foo", "a\u0001b", "x\u2028y"], [])).toEqual(["Foo"]);
    expect(unknownTagTokens(["L".repeat(ATTRIBUTE_TAG_TOKEN_MAX)], [])).toEqual(["L".repeat(ATTRIBUTE_TAG_TOKEN_MAX)]);
  });
});

describe("isCodeAttributeToken", () => {
  test.each(["RC", "rc", "AU", "RELIC", "SP", "SSP", "NUM", "REPRINT", "CASEHIT", "PROSPECT", "VAR", "MGR", "ERR", "UER", "EXCH", "FY", "TC", "1ST", "unmatched-foo", "SN25", "SN 25", "1/1"])(
    "%s is a code token",
    (token) => {
      expect(isCodeAttributeToken(token)).toBe(true);
    },
  );

  test.each(["XYZ", "IA", "FOO", "TCX"])("%s is not", (token) => {
    expect(isCodeAttributeToken(token)).toBe(false);
  });
});

describe("a tag mapped to a chip (NEO-743)", () => {
  const chip = (c: string) => ({ kind: "chip" as const, chip: c });

  test("chipTargetProblem refuses an argument past 16 characters before trimming it", () => {
    const refusal = chipTargetProblem("zz");
    expect(refusal).not.toBeNull();
    expect(chipTargetProblem(" ".repeat(17) + "CO")).toBe(refusal);
    expect(chipTargetProblem(" ".repeat(7) + "co" + " ".repeat(7))).toBeNull();
  });

  test("chipTargetProblem offers exactly the card-type chips and RC (Jason, 2026-12-08)", () => {
    for (const ok of ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST", " co ", "1st", "RC", " rc "]) {
      expect(chipTargetProblem(ok), ok).toBeNull();
    }
    expect(chipTargetProblem("AU")).toBe("Pick one of NeonBinder's card-type chips or Rookie Card for that tag.");
    for (const bad of ["AU", "RELIC", "SP", "SSP", "NUM", "REPRINT", "CASEHIT", "PROSPECT", "MGR", "VAR", "ERR", "UER", "EXCH", "FY", "HC", "", "UNMATCHED-BSC"]) {
      expect(chipTargetProblem(bad), bad).not.toBeNull();
    }
  });

  test("the map keeps a chip row, drops one whose chip is not offered", () => {
    const map = tagMapFromRows([
      { token: "HC", meaning: chip("CO") },
      { token: "BAD", meaning: chip("AU") },
    ]);
    expect(map).toEqual([{ token: "HC", meaning: chip("CO") }]);
    expect(tagMeaningOf(map, "hc")).toEqual(chip("CO"));
    expect(tagMapForTokens(map, ["hc", "BAD"])).toEqual([{ token: "HC", meaning: chip("CO") }]);
  });

  test("a mapped tag is not unknown, even next to one that is", () => {
    const map = tagMapFromRows([{ token: "HC", meaning: chip("CO") }]);
    expect(unknownTagTokens(["HC", "Foo", "CO"], map)).toEqual(["Foo"]);
    expect(unknownTagTokens(["HC"], undefined)).toEqual(["HC"]);
  });

  test("withTagMeaning swaps a token between a chip and a name", () => {
    const map = withTagMeaning([{ token: "HC", meaning: chip("CO") }], "hc", named("Head Coach"));
    expect(map).toEqual([{ token: "HC", meaning: named("Head Coach") }]);
    expect(withTagMeaning(map, "HC", chip("TC"))).toEqual([{ token: "HC", meaning: chip("TC") }]);
  });
});
