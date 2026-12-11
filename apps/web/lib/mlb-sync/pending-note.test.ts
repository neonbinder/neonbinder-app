import { describe, expect, it } from "vitest";
import { pendingGlyphTitle, pendingNote } from "./pending-note";
import { SOURCE_WORDS, sourceWordsOf } from "./source-words";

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

  it("names CFBD for a cfbd row, by its display words", () => {
    expect(pendingNote(["cfbd"])).toBe("CFBD has a suggestion.");
    expect(pendingGlyphTitle(["cfbd"])).toBe("CFBD has a suggestion");
  });

  it("joins nflverse and cfbd alphabetically with 'and' when MLB is absent", () => {
    expect(pendingNote(["nflverse", "cfbd"])).toBe("CFBD and nflverse have a suggestion.");
    expect(pendingNote(["cfbd", "nflverse"])).toBe("CFBD and nflverse have a suggestion.");
  });

  it("puts MLB first and comma-joins the rest when three sources ask", () => {
    expect(pendingNote(["nflverse", "cfbd", undefined])).toBe(
      "MLB, CFBD and nflverse have a suggestion.",
    );
  });

  it("reads no sources as MLB, the copy it always had", () => {
    expect(pendingNote([])).toBe("MLB has a suggestion.");
  });

  it("names a source by the suggestion block's display words, not its raw key", () => {
    expect(pendingGlyphTitle(["nflverse"])).toBe(`${SOURCE_WORDS.nflverse.name} has a suggestion`);
    expect(sourceWordsOf("nflverse")).toEqual({ name: "nflverse", sport: "football" });
    expect(sourceWordsOf(undefined)).toEqual({ name: "MLB", sport: "baseball" });
  });
});
