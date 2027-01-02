import { describe, expect, it } from "vitest";
import { cardNameWithSpellingSwapped, cardPlayerNamesText } from "./card-player-names";

describe("cardPlayerNamesText", () => {
  it("reads each linked name on the card in stored order", () => {
    expect(
      cardPlayerNamesText({
        playerLinks: [{ nameOnCard: "Pete Rose" }, { nameOnCard: "Johnny Bench" }],
      }),
    ).toBe("Pete Rose / Johnny Bench");
  });

  it("puts the names still waiting after the linked ones", () => {
    expect(
      cardPlayerNamesText({
        playerLinks: [{ nameOnCard: "Pete Rose" }],
        pendingPlayerNames: ["Tony Perez"],
      }),
    ).toBe("Pete Rose / Tony Perez");
  });

  it("says a name once, however it is cased", () => {
    expect(
      cardPlayerNamesText({
        playerLinks: [{ nameOnCard: "Pete Rose" }],
        pendingPlayerNames: ["PETE ROSE", "pete rose", "Tony Perez"],
      }),
    ).toBe("Pete Rose / Tony Perez");
  });

  it("says a name once when only its accents differ", () => {
    expect(
      cardPlayerNamesText({
        playerLinks: [{ nameOnCard: "José Ramírez" }],
        pendingPlayerNames: ["Jose Ramirez"],
      }),
    ).toBe("José Ramírez");
  });

  it("is empty for a card with no players", () => {
    expect(cardPlayerNamesText({})).toBe("");
    expect(cardPlayerNamesText({ playerLinks: [], pendingPlayerNames: [] })).toBe("");
  });
});

describe("cardNameWithSpellingSwapped (NEO-742)", () => {
  it("swaps a saved doubled apostrophe for the single one typed over it (NEO-1109)", () => {
    expect(
      cardNameWithSpellingSwapped("Ta''Niya Latson MVP", "Ta''Niya Latson", "Ta'Niya Latson"),
    ).toBe("Ta'Niya Latson MVP");
  });

  it("leaves a player nobody edited as saved, quotes and all (NEO-1109)", () => {
    expect(
      cardNameWithSpellingSwapped('Jackson"Bo" & Bob Smth', 'Jackson"Bo" / Bob Smth', 'Jackson"Bo" / Bob Smith'),
    ).toBe('Jackson"Bo" & Bob Smith');
    expect(
      cardNameWithSpellingSwapped("Riley O''Brien MVP", "Riley O''Brien", "Riley O''Brien"),
    ).toBeNull();
  });

  it("swaps the fixed spelling and keeps the rest of the name", () => {
    expect(cardNameWithSpellingSwapped("Pete Rsoe MGR", "Pete Rsoe", "Pete Rose")).toBe(
      "Pete Rose MGR",
    );
  });

  it("swaps each name of a people-only card, paired by position", () => {
    expect(
      cardNameWithSpellingSwapped(
        "Pete Rsoe & Jonhny Bench",
        "Pete Rsoe / Jonhny Bench",
        "Pete Rose / Johnny Bench",
      ),
    ).toBe("Pete Rose & Johnny Bench");
  });

  it("swaps only the pairs that changed and match", () => {
    expect(
      cardNameWithSpellingSwapped(
        "Pete Rsoe & Johnny Bench",
        "Pete Rsoe / Johnny Bench",
        "Pete Rose / Johnny Bench",
      ),
    ).toBe("Pete Rose & Johnny Bench");
  });

  it("still offers the swap from a saved name that carries a staff code (NEO-871)", () => {
    // The staff-code run comes off at ingest and in the edit-names mutation, not
    // in the shared splitter, so a SAVED "Brett Kennedy PC" keeps its code here and
    // the offer to swap the spelling to "Brett Kennedy" stands.
    expect(
      cardNameWithSpellingSwapped("Brett Kennedy PC", "Brett Kennedy PC", "Brett Kennedy"),
    ).toBe("Brett Kennedy");
  });

  it("is null when the card name holds no old name", () => {
    expect(cardNameWithSpellingSwapped("Team Card", "Pete Rsoe", "Pete Rose")).toBeNull();
    expect(cardNameWithSpellingSwapped("Pete Rose MGR", "Pete Rsoe", "Pete Rose")).toBeNull();
  });

  it("is null when the old and new lists differ in length", () => {
    expect(
      cardNameWithSpellingSwapped("Pete Rsoe MGR", "Pete Rsoe", "Pete Rose / Johnny Bench"),
    ).toBeNull();
    expect(
      cardNameWithSpellingSwapped("Pete Rsoe & Johnny Bench", "Pete Rsoe / Johnny Bench", "Pete Rose"),
    ).toBeNull();
  });

  it("is null when nothing changed", () => {
    expect(cardNameWithSpellingSwapped("Pete Rose MGR", "Pete Rose", "Pete Rose")).toBeNull();
  });

  it("matches the old name whatever its case and accents, and writes the new spelling", () => {
    expect(cardNameWithSpellingSwapped("JOSE RAMIREZ RC", "José Ramírez", "Jose Ramirez Jr.")).toBe(
      "Jose Ramirez Jr. RC",
    );
    expect(cardNameWithSpellingSwapped("jose ramirez", "Jose Ramirez", "José Ramírez")).toBe(
      "José Ramírez",
    );
  });

  it("matches whole words only", () => {
    expect(cardNameWithSpellingSwapped("Roseboro Team Card", "Rose", "Rosa")).toBeNull();
    expect(cardNameWithSpellingSwapped("Pete Roseboro", "Pete Rose", "Pete Rosa")).toBeNull();
    expect(cardNameWithSpellingSwapped("Rose Roseboro", "Rose", "Rosa")).toBe("Rosa Roseboro");
  });
});
