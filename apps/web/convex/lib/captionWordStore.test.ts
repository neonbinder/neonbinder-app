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
