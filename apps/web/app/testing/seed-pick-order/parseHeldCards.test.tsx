import { describe, expect, test } from "vitest";
import { parseHeldCards } from "./parseHeldCards";

describe("parseHeldCards", () => {
  test("reads a card id and a quantity per entry", () => {
    expect(parseHeldCards(["abc123:2", "def456:1"])).toEqual([
      { cardId: "abc123", quantity: 2 },
      { cardId: "def456", quantity: 1 },
    ]);
  });

  test("an empty list is an empty order of held cards", () => {
    expect(parseHeldCards([])).toEqual([]);
  });

  test.each([["no colon"], [":2"], ["abc:"], ["abc:x"], ["abc:1.5"], ["  :2"]])("rejects %s", (raw) => {
    expect(parseHeldCards([raw])).toBeNull();
  });

  test("one bad entry rejects the list", () => {
    expect(parseHeldCards(["abc:1", "oops"])).toBeNull();
  });
});
