import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import { cardCaptionPlayers, captionWordsFromRows, type CaptionWordRow } from "./captionWordStore";

/**
 * NEO-856 — the rows of the caption word table as the generator takes them.
 * A player's short name is found by the player's id, never by name.
 */
const id = (n: string) => n as Id<"players">;
const rows: CaptionWordRow[] = [
  { kind: "abbreviation", key: "diamond king", short: "DK", playerId: undefined },
  { kind: "droppable", key: "dual", short: undefined, playerId: undefined },
  { kind: "player", key: "player-a", short: "PCA", playerId: id("player-a") },
];

describe("captionWordsFromRows", () => {
  test("an empty table is no words", () => {
    const words = captionWordsFromRows([], [{ playerId: "player-a", names: ["Pete Crow-Armstrong"] }]);
    expect(words.abbreviations).toEqual([]);
    expect([...words.droppable]).toEqual([]);
    expect(words.playerShortNames.size).toBe(0);
  });

  test("abbreviations and droppable words come from their kinds", () => {
    const words = captionWordsFromRows(rows, []);
    expect(words.abbreviations).toEqual([{ key: "diamond king", short: "DK" }]);
    expect([...words.droppable]).toEqual(["dual"]);
  });

  test("one reading of the rows gives every card the same abbreviation list, so the generator compiles its pattern once", () => {
    const first = captionWordsFromRows(rows, [{ playerId: "player-a", names: ["One"] }]);
    const second = captionWordsFromRows(rows, [{ playerId: "player-a", names: ["Two"] }]);
    expect(second.abbreviations).toBe(first.abbreviations);
    expect(second.droppable).toBe(first.droppable);
    // A later reading (a new rows array) is a new list.
    expect(captionWordsFromRows([...rows], []).abbreviations).not.toBe(first.abbreviations);
  });

  test("the card's player with a row is keyed by every name the card carries for them", () => {
    const words = captionWordsFromRows(rows, [{ playerId: "player-a", names: ["Pete Crow-Armstrong", undefined, "P. Crow-Armstrong"] }]);
    expect([...words.playerShortNames]).toEqual([
      ["Pete Crow-Armstrong", "PCA"],
      ["P. Crow-Armstrong", "PCA"],
    ]);
  });

  test("a namesake whose id has no row is never shortened, whatever the name", () => {
    const words = captionWordsFromRows(rows, [{ playerId: "player-b", names: ["Pete Crow-Armstrong"] }]);
    expect(words.playerShortNames.size).toBe(0);
  });

  test("a name that differs from the other player's only in case or spacing is shared too, in either order", () => {
    const a = { playerId: "player-a", names: ["Ken Griffey"] };
    const b = { playerId: "player-b", names: ["KEN  GRIFFEY"] };
    const rows = [{ kind: "player" as const, key: "player-a", short: "KG", playerId: "player-a" as Id<"players"> }];
    expect(captionWordsFromRows(rows, [a, b]).playerShortNames.size).toBe(0);
    expect(captionWordsFromRows(rows, [b, a]).playerShortNames.size).toBe(0);
    expect(captionWordsFromRows(rows, [a]).playerShortNames.get("Ken Griffey")).toBe("KG");
  });

  test("a name another player of the card also carries gets no short name, from the NB or the printed side", () => {
    // Player A (with a row) is printed "Ken Griffey"; the card's other player (no row) is NB "Ken Griffey".
    const withRow: CaptionWordRow[] = [{ kind: "player", key: "player-a", short: "KG", playerId: id("player-a") }];
    const players = [
      { playerId: "player-a", names: ["Kenneth Griffey", "Ken Griffey"] },
      { playerId: "player-b", names: ["Ken Griffey"] },
    ];
    const words = captionWordsFromRows(withRow, players);
    expect([...words.playerShortNames]).toEqual([["Kenneth Griffey", "KG"]]);
    // The same two the other way round: the clash is the other player's printed name.
    const reversed = captionWordsFromRows(withRow, [
      { playerId: "player-a", names: ["Ken Griffey"] },
      { playerId: "player-b", names: ["Ken Griffey Jr", "Ken Griffey"] },
    ]);
    expect(reversed.playerShortNames.size).toBe(0);
  });

  test("two players with rows and one name: neither is shortened by it", () => {
    const both: CaptionWordRow[] = [
      { kind: "player", key: "player-a", short: "KA", playerId: id("player-a") },
      { kind: "player", key: "player-b", short: "KB", playerId: id("player-b") },
    ];
    const words = captionWordsFromRows(both, [
      { playerId: "player-a", names: ["Ken Griffey", "Ken A"] },
      { playerId: "player-b", names: ["Ken Griffey", "Ken B"] },
    ]);
    expect([...words.playerShortNames]).toEqual([
      ["Ken A", "KA"],
      ["Ken B", "KB"],
    ]);
  });

  test("a player's own NB and printed name being the same is not a clash", () => {
    const words = captionWordsFromRows(rows, [{ playerId: "player-a", names: ["Pete", "Pete"] }]);
    expect([...words.playerShortNames]).toEqual([["Pete", "PCA"]]);
  });

  test("a row naming a player this card does not have is not read", () => {
    expect(captionWordsFromRows(rows, [{ playerId: "player-c", names: ["Somebody"] }]).playerShortNames.size).toBe(0);
  });
});

describe("cardCaptionPlayers", () => {
  test("pairs each id with its NB name (when the lists line up) and its printed names", () => {
    expect(
      cardCaptionPlayers({
        playerIds: [id("a"), id("b")],
        playerNames: ["Pete Crow-Armstrong", "Ian Happ"],
        playerLinks: [
          { playerId: id("a"), nameOnCard: "Pete C-A" },
          { playerId: id("b"), nameOnCard: "Ian Happ" },
        ],
      }),
    ).toEqual([
      { playerId: "a", names: ["Pete Crow-Armstrong", "Pete C-A"] },
      { playerId: "b", names: ["Ian Happ", "Ian Happ"] },
    ]);
  });

  test("a names list that does not line up with the ids is not trusted", () => {
    expect(cardCaptionPlayers({ playerIds: [id("a")], playerNames: ["One", "Two"] })).toEqual([
      { playerId: "a", names: [undefined] },
    ]);
  });

  test("no players is no list", () => {
    expect(cardCaptionPlayers({})).toEqual([]);
  });
});
