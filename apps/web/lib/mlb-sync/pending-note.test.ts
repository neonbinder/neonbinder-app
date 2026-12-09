import { describe, expect, it } from "vitest";
import { pendingGlyphTitle, pendingNote } from "./pending-note";

describe("pendingNote (NEO-771)", () => {
  it("names MLB when the row has no syncSource", () => {
    expect(pendingNote([undefined])).toBe("MLB has a suggestion.");
    expect(pendingGlyphTitle([undefined])).toBe("MLB has a suggestion");
  });

  it("names nflverse for an nflverse row", () => {
    expect(pendingNote(["nflverse"])).toBe("nflverse has a suggestion.");
    expect(pendingGlyphTitle(["nflverse"])).toBe("nflverse has a suggestion");
  });

  it("names both, MLB first, when a target has both", () => {
    expect(pendingNote(["nflverse", undefined])).toBe("MLB and nflverse have a suggestion.");
    expect(pendingGlyphTitle([undefined, "nflverse", "nflverse"])).toBe(
      "MLB and nflverse have a suggestion",
    );
  });

  it("reads no sources as MLB, the copy it always had", () => {
    expect(pendingNote([])).toBe("MLB has a suggestion.");
  });
});
