import { describe, expect, it } from "vitest";
import { DEFAULT_MANAGING_STINT_LABEL, inSentence, managingStintLabel } from "./managing-stint-label";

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
