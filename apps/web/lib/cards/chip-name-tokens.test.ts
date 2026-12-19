import { describe, expect, test } from "vitest";
import { CARD_TYPE_CHIP_TOKENS } from "../../convex/lib/cardAttributes";
import {
  CHIP_ORDER,
  chipClaimsOf,
  dropChipTokens,
  inChipOrder,
  takeTrailingChipTokens,
  withoutCardTypeLetters,
} from "./chip-name-tokens";
import { STARTING_NAME_TAGS, nameTagSetOf } from "./staff-code-tokens";

const TAGS = STARTING_NAME_TAGS;
/** The starting tags with some forgotten. */
const without = (...gone: string[]) => nameTagSetOf([...TAGS].filter((token) => !gone.includes(token)));

describe("CHIP_ORDER (NEO-743)", () => {
  test("is the server's card-type chip catalogue, in the same order", () => {
    expect([...CHIP_ORDER]).toEqual([...CARD_TYPE_CHIP_TOKENS]);
  });
});

describe("chipClaimsOf and dropChipTokens read IR and PB (NEO-743)", () => {
  test("claims them as whole capitals tokens, in catalogue order", () => {
    expect(chipClaimsOf("Joe Montana IR", TAGS)).toEqual(["IR"]);
    expect(chipClaimsOf("Smith (PB), IR", TAGS)).toEqual(["IR", "PB"]);
    expect(chipClaimsOf("PPR-IR", TAGS)).toEqual([]);
    expect(chipClaimsOf("Irving Fryar", TAGS)).toEqual([]);
  });

  test("drops them from a name", () => {
    expect(dropChipTokens("Joe Montana IR", TAGS)).toBe("Joe Montana");
    expect(dropChipTokens("Dan Marino PB", TAGS)).toBe("Dan Marino");
  });
});

describe("takeTrailingChipTokens (NEO-743)", () => {
  test.each([
    ["Steve Bartkowski LL", "Steve Bartkowski", ["LL"]],
    ["Checklist 1-132 CL", "Checklist 1-132", ["CL"]],
    ["National League Leaders RBI LL", "National League Leaders RBI", ["LL"]],
    ["Dan Marino, LL", "Dan Marino", ["LL"]],
    ["Dan Marino LL, ", "Dan Marino", ["LL"]],
    ["Smith AS TC", "Smith", ["TC", "AS"]],
    ["Smith ASR", "Smith", ["AS"]],
    ["Joe Montana IR", "Joe Montana", ["IR"]],
    ["Dan Marino PB", "Dan Marino", ["PB"]],
    ["Smith PB IR", "Smith", ["IR", "PB"]],
    ["AS Roma LL", "AS Roma", ["LL"]],
    ["LL", "", ["LL"]],
  ])("%s -> %s", (raw, name, chips) => {
    expect(takeTrailingChipTokens(raw, TAGS)).toEqual({ name, chips });
  });

  test("a leading or middle token stays and claims nothing", () => {
    for (const raw of [
      "AS Roma",
      "AS Monaco",
      "CO Smith",
      "Pat CO Smith",
      "Alassan Ouattara",
      "Smith Cl",
      "PPR-LL",
      "Smith 1st",
      "Smith FBC",
      "IR Smith",
      "Pat PB Smith",
      "Smith Ir",
      "Smith pb",
    ]) {
      expect(takeTrailingChipTokens(raw, TAGS)).toEqual({ name: raw, chips: [] });
    }
  });

  test("a long run of tokens is read in linear time", () => {
    const start = Date.now();
    const out = takeTrailingChipTokens(`Smith${" LL".repeat(200_000)}`, TAGS);
    expect(out).toEqual({ name: "Smith", chips: ["LL"] });
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe("the readers take only the chips on the list (NEO-915)", () => {
  test("a forgotten chip is not claimed, not dropped and not taken off a name's end", () => {
    const noLl = without("LL");
    expect(chipClaimsOf("Steve Bartkowski LL AS", noLl)).toEqual(["AS"]);
    expect(dropChipTokens("Steve Bartkowski LL", noLl)).toBe("Steve Bartkowski LL");
    expect(dropChipTokens("Steve Bartkowski LL AS", noLl)).toBe("Steve Bartkowski LL");
    expect(takeTrailingChipTokens("Steve Bartkowski LL", noLl)).toEqual({ name: "Steve Bartkowski LL", chips: [] });
    expect(takeTrailingChipTokens("Smith LL AS", noLl)).toEqual({ name: "Smith LL", chips: ["AS"] });
  });

  test("ASR follows AS, and FBC and 1st follow 1ST", () => {
    expect(chipClaimsOf("Smith ASR", without("AS"))).toEqual([]);
    expect(dropChipTokens("Smith ASR", without("AS"))).toBe("Smith ASR");
    expect(takeTrailingChipTokens("Smith ASR", without("AS"))).toEqual({ name: "Smith ASR", chips: [] });
    expect(chipClaimsOf("Smith FBC", without("1ST"))).toEqual([]);
    expect(chipClaimsOf("Smith 1st", without("1ST"))).toEqual([]);
    expect(chipClaimsOf("Smith 1st FBC", TAGS)).toEqual(["1ST"]);
  });

  test("an empty list reads nothing", () => {
    const none = nameTagSetOf([]);
    expect(chipClaimsOf("Smith LL 1st", none)).toEqual([]);
    expect(dropChipTokens("Smith LL", none)).toBe("Smith LL");
    expect(takeTrailingChipTokens("Smith LL", none)).toEqual({ name: "Smith LL", chips: [] });
  });

  test("withoutCardTypeLetters is the list as the name rule had it: CO stays, the eleven letters go", () => {
    const staffOnly = withoutCardTypeLetters(nameTagSetOf(["HC", "TC", "LL", "CO", "ZZ", "MGR"]));
    expect([...staffOnly].sort()).toEqual(["CO", "HC", "MGR", "ZZ"]);
  });

  test("inChipOrder: the chips in catalogue order, then the other tags as met, each once", () => {
    expect(inChipOrder(["HC", "CO", "LL", "TA", "HC", "1ST"])).toEqual(["LL", "CO", "1ST", "HC", "TA"]);
  });
});
