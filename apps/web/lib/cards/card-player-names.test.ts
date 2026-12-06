import { describe, expect, it } from "vitest";
import { cardPlayerNamesText } from "./card-player-names";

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

  it("is empty for a card with no players", () => {
    expect(cardPlayerNamesText({})).toBe("");
    expect(cardPlayerNamesText({ playerLinks: [], pendingPlayerNames: [] })).toBe("");
  });
});
