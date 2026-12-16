import { describe, expect, it } from "vitest";
import {
  DEFAULT_MANAGING_STINT_LABEL,
  aOrAn,
  inSentence,
  managingStintLabel,
  stintRoleLabel,
} from "./managing-stint-label";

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

describe("stintRoleLabel (NEO-858)", () => {
  const football = { sportConfig: { managingStintLabel: "Head coach" } };

  it("reads the sport's managing label for a manager and Coach for a coach, in every sport", () => {
    expect(stintRoleLabel("manager", football)).toBe("Head coach");
    expect(stintRoleLabel("manager", {})).toBe("Manager");
    expect(stintRoleLabel("coach", football)).toBe("Coach");
    expect(stintRoleLabel("coach", {})).toBe("Coach");
    expect(stintRoleLabel("coach", undefined)).toBe("Coach");
  });

  it("has no label for a playing stint", () => {
    expect(stintRoleLabel(undefined, football)).toBeUndefined();
  });
});
