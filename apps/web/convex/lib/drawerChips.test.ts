import { describe, expect, test } from "vitest";
import { startingTagMap, type AttributeTagMap } from "./attributeTags";
import { drawerChips, isDrawerChipOn, toggledDrawerChip } from "./drawerChips";

const sorted = (map: AttributeTagMap): AttributeTagMap =>
  [...map].sort((a, b) => (a.token < b.token ? -1 : a.token > b.token ? 1 : 0));
const withTags = (...extra: AttributeTagMap): AttributeTagMap =>
  sorted([...startingTagMap().filter((e) => !extra.some((x) => x.token === e.token)), ...extra]);

const THIRTEEN = ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1st"];

describe("drawerChips", () => {
  test("the starting tags give the thirteen in today's order, with today's words", () => {
    const chips = drawerChips(startingTagMap());
    expect(chips.map((c) => c.chip)).toEqual(THIRTEEN);
    expect(chips.map((c) => c.names)).toEqual([
      ["Team Card"],
      ["Checklist"],
      ["League Leaders"],
      ["All-Star"],
      ["Highlight"],
      ["Record Breaker"],
      ["Postseason"],
      ["Award Winner"],
      ["Coach"],
      ["Draft Pick"],
      ["Instant Replay"],
      ["Pro Bowl"],
      ["First Card"],
    ]);
  });

  test("no list yet is the starting list", () => {
    expect(drawerChips(undefined)).toEqual(drawerChips(startingTagMap()));
  });

  test("other chips follow, A to Z ignoring case; staff codes without a chip are not toggles", () => {
    const chips = drawerChips(
      withTags(
        { token: "ZED", meaning: { chip: "ZZ" } },
        { token: "ALPHA", meaning: { chip: "ab" } },
        { token: "HC", meaning: { chip: "HC", name: "Head Coach" } },
        { token: "NAMEONLY", meaning: { name: "Just a name" } },
      ),
    );
    expect(chips.map((c) => c.chip)).toEqual([...THIRTEEN, "ab", "HC", "ZZ"]);
  });

  test("one toggle per chip text, ignoring case, carrying every tag and name", () => {
    const chips = drawerChips(
      withTags(
        { token: "BC", meaning: { chip: "co", name: "Bench Coach" } },
        { token: "HC", meaning: { chip: "CO", name: "Coach" } },
      ),
    );
    const co = chips.filter((c) => c.key === "CO");
    expect(co).toHaveLength(1);
    expect(co[0]).toMatchObject({ chip: "co", tokens: ["BC", "CO", "HC"], names: ["Bench Coach", "Coach"] });
  });

  test("a chip of RC (or any text NeonBinder prints itself) is never a second toggle", () => {
    const chips = drawerChips(withTags({ token: "ROO", meaning: { chip: "RC" } }, { token: "X", meaning: { chip: "SP" } }));
    expect(chips.map((c) => c.chip)).toEqual(THIRTEEN);
  });

  test("a starting chip whose tag lost it, or was forgotten, is gone", () => {
    const list = withTags({ token: "TC", meaning: { chip: "TM", name: "Team Card" } }).filter((e) => e.token !== "CL");
    const chips = drawerChips(list).map((c) => c.chip);
    expect(chips).not.toContain("TC");
    expect(chips).not.toContain("CL");
    expect(chips).toContain("TM");
  });

  test("adds the tag spelled like the chip, else the first tag using it", () => {
    const chips = drawerChips(
      withTags(
        { token: "CO", meaning: { chip: "XX" } },
        { token: "ZETA", meaning: { chip: "CO" } },
        { token: "BETA", meaning: { chip: "CO" } },
        { token: "LEAD", meaning: { chip: "LL" } },
      ),
    );
    expect(chips.find((c) => c.key === "CO")?.addToken).toBe("BETA");
    expect(chips.find((c) => c.key === "LL")?.addToken).toBe("LL");
  });
});

describe("toggledDrawerChip / isDrawerChipOn", () => {
  const tags = withTags(
    { token: "HC", meaning: { chip: "CO", name: "Head Coach" } },
    { token: "BC", meaning: { chip: "co" } },
  );
  const co = drawerChips(tags).find((c) => c.key === "CO")!;

  test("off removes every tag on the card that has the chip, keeping the rest in order", () => {
    expect(isDrawerChipOn(co, ["RC", "HC", "bc", "AU", "CO"], tags)).toBe(true);
    expect(toggledDrawerChip(co, ["RC", "HC", "bc", "AU", "CO"], tags)).toEqual(["RC", "AU"]);
  });

  test("on adds the tag, once", () => {
    expect(isDrawerChipOn(co, ["RC"], tags)).toBe(false);
    expect(toggledDrawerChip(co, ["RC"], tags)).toEqual(["RC", co.addToken]);
    expect(co.addToken).toBe("CO");
  });

  test("a card with another chip's tag leaves it alone", () => {
    expect(toggledDrawerChip(co, ["LL", "CO"], tags)).toEqual(["LL"]);
  });
});
