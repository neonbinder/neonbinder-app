import { describe, expect, it } from "vitest";
import { problemSentence } from "./copy";

describe("legacy stored sync problems (NEO-719)", () => {
  it("a historical numberMismatch record still renders its held-back sentence, on both surfaces and both platforms", () => {
    // NEO-719 stopped producing numberMismatch, but old records carry it and the schema keeps it readable.
    expect(problemSentence({ reason: "numberMismatch" })).toBe(
      "BuySportsCards numbers this card differently. We held it back so the wrong card can't list.",
    );
    expect(problemSentence({ reason: "numberMismatch" }, true)).toBe(
      "BuySportsCards numbers this card differently. We held it back so the wrong card can't list.",
    );
    expect(problemSentence({ reason: "numberMismatch" }, false, "ebay")).toBe(
      "eBay numbers this card differently. We held it back so the wrong card can't list.",
    );
  });
});
