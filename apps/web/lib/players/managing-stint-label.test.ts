import { describe, expect, it } from "vitest";
import { DEFAULT_MANAGING_STINT_LABEL, aOrAn, inSentence, managingStintLabel } from "./managing-stint-label";

describe("managingStintLabel (NEO-771)", () => {
  it("reads the sport row's label", () => {
    expect(managingStintLabel({ sportConfig: { managingStintLabel: "Head coach" } })).toBe("Head coach");
  });

  it("reads Manager when the sport has no label, no config, or is not loaded", () => {
    expect(managingStintLabel({ sportConfig: {} })).toBe(DEFAULT_MANAGING_STINT_LABEL);
    expect(managingStintLabel({})).toBe("Manager");
    expect(managingStintLabel(undefined)).toBe("Manager");
    expect(managingStintLabel(null)).toBe("Manager");
  });

  it("treats a blank label as none", () => {
    expect(managingStintLabel({ sportConfig: { managingStintLabel: "   " } })).toBe("Manager");
  });

  it("lowers only the first letter inside a sentence", () => {
    expect(inSentence("Head coach")).toBe("head coach");
    expect(inSentence("Manager")).toBe("manager");
    expect(inSentence("")).toBe("");
  });
});

describe("aOrAn (NEO-771)", () => {
  it("reads an before a vowel letter and a otherwise", () => {
    expect(aOrAn("owner")).toBe("an");
    expect(aOrAn("Assistant coach")).toBe("an");
    expect(aOrAn("head coach")).toBe("a");
    expect(aOrAn("manager")).toBe("a");
    expect(aOrAn("2024 manager")).toBe("a");
    expect(aOrAn("")).toBe("a");
  });
});
