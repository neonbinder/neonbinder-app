/**
 * NEO-743 / NEO-915 — the pure half of the card-tag vocabulary: normalising a
 * token, a name and a chip, reading a stored row of any kind as `{chip?, name?}`,
 * the starting-tag overlay, the map built from the rows, what is unknown and the
 * chips a card shows.
 */
import { describe, expect, test } from "vitest";
import { isCodeAttributeToken } from "./cardAttributes";
import {
  ATTRIBUTE_TAG_CHIP_MAX,
  ATTRIBUTE_TAG_NAME_MAX,
  ATTRIBUTE_TAG_RANGE,
  ATTRIBUTE_TAG_TOKEN_MAX,
  MAX_ATTRIBUTE_TAGS,
  cardChips,
  isTagLeftOut,
  namedTagDescriptionLine,
  normalizeTagChip,
  normalizeTagName,
  normalizeTagToken,
  readTagMeaning,
  sameTagMeaning,
  startingTagMap,
  storedTagMeaning,
  tagMapForTokens,
  tagMapFromRows,
  tagMeaningBeforeWrite,
  tagMeaningOf,
  tagsInForce,
  tagTokenProblem,
  unknownTagTokens,
  withTagMeaning,
  type StoredAttributeTagMeaning,
} from "./attributeTags";
import { STARTING_TAGS } from "../../lib/cards/staff-code-tokens";

// What a reader sees (NEO-915): `{chip?, name?}`. A tag with neither is left out.
const named = (name: string) => ({ name });
const dropped = {};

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

  test("refuses invisible, bidirectional, soft-hyphen and lone-surrogate characters", () => {
    for (const bad of ["a\u200bb", "a\u202eb", "a\u00adb", "ab\ud800", "\u200bab", "a\u2029b"]) {
      expect(normalizeTagName(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(normalizeTagName("a\u200bb")).toEqual({
      ok: false,
      message: "A name can't hold zero-width or invisible characters.",
    });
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
      { token: "AU", meaning: named("Not an autograph") },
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
    const rogue = [{ token: "AU", meaning: dropped }];
    expect(tagMeaningOf(rogue, "AU")).toBeUndefined();
    expect(tagMapForTokens(rogue, ["AU"])).toEqual([]);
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
    expect(unknownTagTokens(["RC", "AU", "SP", "FY", "MGR", "UNMATCHED-1", "SN25", "1/1", "ERR"], [])).toEqual([]);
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
  test.each(["RC", "rc", "AU", "RELIC", "SP", "SSP", "NUM", "REPRINT", "CASEHIT", "PROSPECT", "VAR", "MGR", "ERR", "UER", "EXCH", "FY", "unmatched-foo", "SN25", "SN 25", "1/1"])(
    "%s is a code token",
    (token) => {
      expect(isCodeAttributeToken(token)).toBe(true);
    },
  );

  // NEO-915: the thirteen card-type chips are starting tags, not code chips.
  test.each(["XYZ", "IA", "FOO", "TCX", "TC", "LL", "CO", "1ST"])("%s is not", (token) => {
    expect(isCodeAttributeToken(token)).toBe(false);
  });
});

describe("normalizeTagChip (NEO-915)", () => {
  test("trims, keeps the case as typed, 1 to 4 characters", () => {
    expect(normalizeTagChip("  Hc ")).toEqual({ ok: true, chip: "Hc" });
    expect(normalizeTagChip("a")).toEqual({ ok: true, chip: "a" });
    expect(normalizeTagChip("1st")).toEqual({ ok: true, chip: "1st" });
    expect(normalizeTagChip("A B")).toEqual({ ok: true, chip: "A B" });
    expect(normalizeTagChip("ABCD")).toEqual({ ok: true, chip: "ABCD" });
    expect(ATTRIBUTE_TAG_CHIP_MAX).toBe(4);
  });

  test("counts characters, not UTF-16 units", () => {
    expect(normalizeTagChip("⚾⚾⚾⚾")).toEqual({ ok: true, chip: "⚾⚾⚾⚾" });
    expect(normalizeTagChip("⚾⚾⚾⚾⚾").ok).toBe(false);
  });

  test("refuses blank, over 4, brackets, angle brackets and control characters", () => {
    for (const bad of ["", "   ", "ABCDE", "a(b", "a)", "[a]", "{a}", "a<b", "a>b", "a\nb", "a\tb", "a\u0000", "x".repeat(500)]) {
      expect(normalizeTagChip(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(normalizeTagChip("A\nB")).toEqual({
      ok: false,
      message: "A chip can't hold line breaks or control characters.",
    });
    expect(normalizeTagChip("ABCDE")).toEqual({ ok: false, message: "A chip is at most 4 characters." });
  });

  test("refuses invisible, bidirectional, soft-hyphen and lone-surrogate characters", () => {
    for (const bad of ["A\u200bB", "A\u202eB", "A\u00adB", "A\ud800", "\u200bAB", "A\u2028B"]) {
      expect(normalizeTagChip(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(normalizeTagChip("A\u200bB")).toEqual({
      ok: false,
      message: "A chip can't hold zero-width or invisible characters.",
    });
  });

  test("duplicates of another tag's chip are fine: the card-type chips are not built in", () => {
    for (const chip of ["LL", "ll", "TC", "CO", "HC", "1st", "1ST"]) {
      expect(normalizeTagChip(chip).ok, chip).toBe(true);
    }
  });

  test("RC keeps today's alias, in any case", () => {
    expect(normalizeTagChip("RC")).toEqual({ ok: true, chip: "RC" });
    expect(normalizeTagChip(" rc ")).toEqual({ ok: true, chip: "rc" });
  });

  test("any other built-in's text is refused, naming what was typed", () => {
    for (const chip of ["SP", "sp", "AU", "AUTO", "NUM", "#'d", "MGR", "SSP", "VAR", "ERR", "UER", "EXCH", "FY", "SN", "1/1"]) {
      expect(normalizeTagChip(chip), chip).toEqual({
        ok: false,
        message: `NeonBinder already uses ${chip} for its own chip. Pick different letters.`,
      });
    }
    expect(normalizeTagChip("  sp ")).toEqual({
      ok: false,
      message: "NeonBinder already uses sp for its own chip. Pick different letters.",
    });
  });
});

describe("readTagMeaning (NEO-915): a row of any kind reads as {chip?, name?}", () => {
  test("a tag row", () => {
    expect(readTagMeaning({ kind: "tag", chip: "LL", name: "League Leaders" })).toEqual({
      chip: "LL",
      name: "League Leaders",
    });
    expect(readTagMeaning({ kind: "tag", chip: "ABC" })).toEqual({ chip: "ABC" });
    expect(readTagMeaning({ kind: "tag", name: "Cross Zone" })).toEqual({ name: "Cross Zone" });
    expect(readTagMeaning({ kind: "tag" })).toEqual({});
    // A blank field says nothing.
    expect(readTagMeaning({ kind: "tag", chip: "  ", name: "" })).toEqual({});
  });

  test("an old named row is a name only", () => {
    expect(readTagMeaning({ kind: "named", name: "Head Coach" })).toEqual({ name: "Head Coach" });
  });

  test("an old dropped row is neither: left out", () => {
    expect(readTagMeaning({ kind: "dropped" })).toEqual({});
    expect(isTagLeftOut(readTagMeaning({ kind: "dropped" }))).toBe(true);
  });

  test("an old chip row reads as that chip with its starting name; RC as the chip RC", () => {
    expect(readTagMeaning({ kind: "chip", chip: "CO" })).toEqual({ chip: "CO", name: "Coach" });
    expect(readTagMeaning({ kind: "chip", chip: " co " })).toEqual({ chip: "CO", name: "Coach" });
    expect(readTagMeaning({ kind: "chip", chip: "1ST" })).toEqual({ chip: "1st", name: "First Card" });
    expect(readTagMeaning({ kind: "chip", chip: "RC" })).toEqual({ chip: "RC" });
    // Every target the old code offered reads as its starting tag.
    for (const tag of STARTING_TAGS.filter((t) => t.chip !== undefined)) {
      expect(readTagMeaning({ kind: "chip", chip: tag.token })).toEqual({ chip: tag.chip, name: tag.name });
    }
    // A target the old code never offered reads as neither.
    expect(readTagMeaning({ kind: "chip", chip: "AU" })).toEqual({});
  });

  test("storedTagMeaning writes only the tag kind, and reads back the same", () => {
    expect(storedTagMeaning({})).toEqual({ kind: "tag" });
    expect(storedTagMeaning({ chip: "LL", name: "League Leaders" })).toEqual({
      kind: "tag",
      chip: "LL",
      name: "League Leaders",
    });
    for (const meaning of [{}, { chip: "X" }, { name: "N" }, { chip: "X", name: "N" }]) {
      expect(readTagMeaning(storedTagMeaning(meaning))).toEqual(meaning);
    }
  });

  test("sameTagMeaning compares chip and name", () => {
    expect(sameTagMeaning({ chip: "A", name: "B" }, { chip: "A", name: "B" })).toBe(true);
    expect(sameTagMeaning({ chip: "A" }, { chip: "a" })).toBe(false);
    expect(sameTagMeaning({}, { name: "B" })).toBe(false);
    expect(sameTagMeaning({}, {})).toBe(true);
  });
});

describe("tagsInForce: the starting overlay (NEO-915)", () => {
  const row = (token: string, meaning: StoredAttributeTagMeaning, extra: { forgotten?: boolean } = {}) => ({
    token,
    meaning,
    lastUpdated: 5,
    ...extra,
  });

  test("with no rows, every starting tag reads as its record", () => {
    const force = tagsInForce([]);
    expect(force).toHaveLength(STARTING_TAGS.length);
    expect(force.find((t) => t.token === "HC")).toEqual({ token: "HC", meaning: {}, lastUpdated: 0 });
    expect(force.find((t) => t.token === "LL")).toEqual({
      token: "LL",
      meaning: { chip: "LL", name: "League Leaders" },
      lastUpdated: 0,
    });
    expect(force.find((t) => t.token === "1ST")?.meaning).toEqual({ chip: "1st", name: "First Card" });
    expect(force.map((t) => t.token)).toEqual([...force.map((t) => t.token)].sort());
    expect(ATTRIBUTE_TAG_RANGE).toBe(MAX_ATTRIBUTE_TAGS + STARTING_TAGS.length);
  });

  test("a stored row always wins over the starting record, whatever its kind", () => {
    const force = tagsInForce([
      row("LL", { kind: "tag", chip: "LDR", name: "League Leader" }),
      row("HC", { kind: "named", name: "Head Coach" }),
      row("PC", { kind: "dropped" }),
      row("TC", { kind: "chip", chip: "CO" }),
    ]);
    const by = (token: string) => force.find((t) => t.token === token);
    expect(by("LL")).toEqual({ token: "LL", meaning: { chip: "LDR", name: "League Leader" }, lastUpdated: 5 });
    expect(by("HC")?.meaning).toEqual({ name: "Head Coach" });
    expect(by("PC")?.meaning).toEqual({});
    expect(by("TC")?.meaning).toEqual({ chip: "CO", name: "Coach" });
    // The rest are still the starting records.
    expect(by("CL")?.meaning).toEqual({ chip: "CL", name: "Checklist" });
  });

  test("a forgotten starting tag is hidden, and its token does not come back", () => {
    const force = tagsInForce([row("LL", { kind: "tag" }, { forgotten: true })]);
    expect(force.some((t) => t.token === "LL")).toBe(false);
    expect(force).toHaveLength(STARTING_TAGS.length - 1);
  });

  test("a row of a token the code owns is not in force; a duplicate keeps its first row", () => {
    const force = tagsInForce([
      row("au", { kind: "named", name: "x" }),
      row("zzz", { kind: "tag", name: "First" }),
      row("ZZZ", { kind: "tag", name: "Second" }),
    ]);
    expect(force.some((t) => t.token === "AU")).toBe(false);
    expect(force.filter((t) => t.token === "ZZZ")).toEqual([
      { token: "ZZZ", meaning: { name: "First" }, lastUpdated: 5 },
    ]);
  });

  test("tagMeaningBeforeWrite: the row, or a starting tag's record, or nothing", () => {
    expect(tagMeaningBeforeWrite(null, "ll")).toEqual({ chip: "LL", name: "League Leaders" });
    expect(tagMeaningBeforeWrite(null, "HC")).toEqual({});
    expect(tagMeaningBeforeWrite(null, "ZZZ")).toBeUndefined();
    expect(tagMeaningBeforeWrite({ meaning: { kind: "named", name: "N" } }, "ZZZ")).toEqual({ name: "N" });
    // A forgotten row reads as absent, even for a starting tag.
    expect(tagMeaningBeforeWrite({ meaning: { kind: "tag" }, forgotten: true }, "LL")).toBeUndefined();
  });

  test("startingTagMap is the starting tags as a map, fresh each call", () => {
    const map = startingTagMap();
    expect(map).toHaveLength(STARTING_TAGS.length);
    expect(tagMeaningOf(map, "ll")).toEqual({ chip: "LL", name: "League Leaders" });
    expect(tagMeaningOf(map, "HC")).toEqual({});
    expect(startingTagMap()).not.toBe(map);
    // So a reader with no database does not print "Attribute: LL".
    expect(unknownTagTokens(["LL", "HC", "Foo"], map)).toEqual(["Foo"]);
  });
});

describe("a row's name and chip in the map (NEO-915)", () => {
  test("a tag with a chip and a name, a chip only and a name only all stay in the map", () => {
    const map = tagMapFromRows([
      { token: "HC", meaning: { chip: "CO", name: "Coach" } },
      { token: "QQ", meaning: { chip: "Q" } },
      { token: "ZZ", meaning: { name: "Zed" } },
    ]);
    expect(tagMeaningOf(map, "hc")).toEqual({ chip: "CO", name: "Coach" });
    expect(tagMapForTokens(map, ["qq", "zz"])).toEqual([
      { token: "QQ", meaning: { chip: "Q" } },
      { token: "ZZ", meaning: { name: "Zed" } },
    ]);
  });

  test("a tag with a chip is not unknown, even next to one that is", () => {
    const map = tagMapFromRows([{ token: "HC", meaning: { chip: "CO" } }]);
    expect(unknownTagTokens(["HC", "Foo", "CO"], map)).toEqual(["Foo", "CO"]);
    expect(unknownTagTokens(["HC"], undefined)).toEqual(["HC"]);
  });

  test("withTagMeaning swaps a token between a chip and a name", () => {
    const map = withTagMeaning([{ token: "HC", meaning: { chip: "CO" } }], "hc", named("Head Coach"));
    expect(map).toEqual([{ token: "HC", meaning: { name: "Head Coach" } }]);
    expect(withTagMeaning(map, "HC", { chip: "TC" })).toEqual([{ token: "HC", meaning: { chip: "TC" } }]);
  });

  test("the description line says the name and the token's shown text", () => {
    expect(namedTagDescriptionLine("League Leaders", "LL")).toBe("League Leaders (LL).");
    expect(namedTagDescriptionLine("First Card", "1ST")).toBe("First Card (1st).");
    expect(namedTagDescriptionLine("Head Coach", "HC")).toBe("Head Coach (HC).");
  });
});

describe("cardChips (NEO-915): one entry per chip text", () => {
  const tags = [
    { token: "LL", meaning: { chip: "LL", name: "League Leaders" } },
    { token: "LDR", meaning: { chip: "ll", name: "Leader" } },
    { token: "HC", meaning: { chip: "CO", name: "Coach" } },
    { token: "CO", meaning: { chip: "CO", name: "Coach" } },
    { token: "NAME", meaning: { name: "Only a name" } },
    { token: "GONE", meaning: {} },
    { token: "ROO", meaning: { chip: "RC" } },
    { token: "1ST", meaning: { chip: "1st", name: "First Card" } },
  ];

  test("two tags with one chip show it once, ignoring case, in card order", () => {
    expect(cardChips(["LDR", "HC", "LL", "CO"], tags)).toEqual([
      { chip: "ll", tokens: ["LDR", "LL"], names: ["Leader", "League Leaders"] },
      { chip: "CO", tokens: ["HC", "CO"], names: ["Coach"] },
    ]);
  });

  test("a name-only tag, a left-out tag, an unknown token and a code chip have no chip", () => {
    expect(cardChips(["NAME", "GONE", "Foo", "AU", "SP", "UNMATCHED-1"], tags)).toEqual([]);
  });

  test("a tag with the chip RC is the rookie trait, not a chip entry", () => {
    expect(cardChips(["ROO", "LL"], tags)).toEqual([
      { chip: "LL", tokens: ["LL"], names: ["League Leaders"] },
    ]);
  });

  test("a token is read as stored, once; its case does not matter to the lookup", () => {
    expect(cardChips(["ll", "LL"], tags)).toEqual([{ chip: "LL", tokens: ["ll"], names: ["League Leaders"] }]);
    expect(cardChips(["1st"], tags)).toEqual([{ chip: "1st", tokens: ["1st"], names: ["First Card"] }]);
  });

  test("no attributes or no vocabulary: none", () => {
    expect(cardChips(undefined, tags)).toEqual([]);
    expect(cardChips(null, tags)).toEqual([]);
    expect(cardChips([], tags)).toEqual([]);
    expect(cardChips(["LL"], undefined)).toEqual([]);
    expect(cardChips(["LL"], [])).toEqual([]);
  });

  test("editing a tag's chip changes the card's chips at once (the card stores the tag)", () => {
    const before = cardChips(["LL"], tags);
    const after = cardChips(["LL"], withTagMeaning(tags, "LL", { chip: "LEAD", name: "League Leaders" }));
    expect(before[0].chip).toBe("LL");
    expect(after[0].chip).toBe("LEAD");
  });
});
