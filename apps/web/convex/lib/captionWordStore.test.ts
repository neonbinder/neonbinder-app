import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  cardCaptionPlayers,
  captionWordRows,
  captionWordsForNewCard,
  captionWordsFromRows,
  newCaptionWordRowsCache,
  shortCaptionNames,
  type CaptionWordReadCtx,
  type CaptionWordRow,
} from "./captionWordStore";

/**
 * NEO-856 — the rows of the caption word table as the generator takes them.
 * A player's short name is the player record's own, found by the player's id,
 * never by name.
 */
const id = (n: string) => n as Id<"players">;
const rows: CaptionWordRow[] = [
  { kind: "abbreviation", key: "diamond king", short: "DK" },
  { kind: "droppable", key: "dual", short: undefined },
];
const withShort = (playerId: string, names: Array<string | undefined>, short?: string) => ({ playerId, names, short });

describe("captionWordsFromRows", () => {
  test("an empty table is no words", () => {
    const words = captionWordsFromRows([], []);
    expect(words.abbreviations).toEqual([]);
    expect([...words.droppable]).toEqual([]);
    expect(words.playerShortNames.size).toBe(0);
  });

  test("a player with a short name still gets it from an empty table", () => {
    const words = captionWordsFromRows([], [withShort("player-a", ["Pete Crow-Armstrong"], "PCA")]);
    expect([...words.playerShortNames]).toEqual([["Pete Crow-Armstrong", "PCA"]]);
  });

  test("abbreviations and droppable words come from their kinds", () => {
    const words = captionWordsFromRows(rows, []);
    expect(words.abbreviations).toEqual([{ key: "diamond king", short: "DK" }]);
    expect([...words.droppable]).toEqual(["dual"]);
  });

  test("one reading of the rows gives every card the same abbreviation list, so the generator compiles its pattern once", () => {
    const first = captionWordsFromRows(rows, [withShort("player-a", ["One"], "PCA")]);
    const second = captionWordsFromRows(rows, [withShort("player-a", ["Two"], "PCA")]);
    expect(second.abbreviations).toBe(first.abbreviations);
    expect(second.droppable).toBe(first.droppable);
    // A later reading (a new rows array) is a new list.
    expect(captionWordsFromRows([...rows], []).abbreviations).not.toBe(first.abbreviations);
  });

  test("the card's player with a short name is keyed by every name the card carries for them", () => {
    const words = captionWordsFromRows(rows, [
      withShort("player-a", ["Pete Crow-Armstrong", undefined, "P. Crow-Armstrong"], "PCA"),
    ]);
    expect([...words.playerShortNames]).toEqual([
      ["Pete Crow-Armstrong", "PCA"],
      ["P. Crow-Armstrong", "PCA"],
    ]);
  });

  test("a namesake whose record has no short name is never shortened, whatever the name", () => {
    const words = captionWordsFromRows(rows, [withShort("player-b", ["Pete Crow-Armstrong"])]);
    expect(words.playerShortNames.size).toBe(0);
  });

  test("a name that differs from the other player's only in case or spacing is shared too, in either order", () => {
    const a = withShort("player-a", ["Ken Griffey"], "KG");
    const b = withShort("player-b", ["KEN  GRIFFEY"]);
    expect(captionWordsFromRows(rows, [a, b]).playerShortNames.size).toBe(0);
    expect(captionWordsFromRows(rows, [b, a]).playerShortNames.size).toBe(0);
    expect(captionWordsFromRows(rows, [a]).playerShortNames.get("Ken Griffey")).toBe("KG");
  });

  test("a name another player of the card also carries gets no short name, from the NB or the printed side", () => {
    // Player A (with a short name) is printed "Ken Griffey"; the card's other player (none) is NB "Ken Griffey".
    const players = [
      withShort("player-a", ["Kenneth Griffey", "Ken Griffey"], "KG"),
      withShort("player-b", ["Ken Griffey"]),
    ];
    const words = captionWordsFromRows(rows, players);
    expect([...words.playerShortNames]).toEqual([["Kenneth Griffey", "KG"]]);
    // The same two the other way round: the clash is the other player's printed name.
    const reversed = captionWordsFromRows(rows, [
      withShort("player-a", ["Ken Griffey"], "KG"),
      withShort("player-b", ["Ken Griffey Jr", "Ken Griffey"]),
    ]);
    expect(reversed.playerShortNames.size).toBe(0);
  });

  test("two players with short names and one name: neither is shortened by it", () => {
    const words = captionWordsFromRows(rows, [
      withShort("player-a", ["Ken Griffey", "Ken A"], "KA"),
      withShort("player-b", ["Ken Griffey", "Ken B"], "KB"),
    ]);
    expect([...words.playerShortNames]).toEqual([
      ["Ken A", "KA"],
      ["Ken B", "KB"],
    ]);
  });

  test("a player's own NB and printed name being the same is not a clash", () => {
    const words = captionWordsFromRows(rows, [withShort("player-a", ["Pete", "Pete"], "PCA")]);
    expect([...words.playerShortNames]).toEqual([["Pete", "PCA"]]);
  });
});

describe("cardCaptionPlayers", () => {
  const none = new Map<string, string>();

  test("pairs each id with its NB name (when the lists line up), its printed names and its short name", () => {
    expect(
      cardCaptionPlayers(
        {
          playerIds: [id("a"), id("b")],
          playerNames: ["Pete Crow-Armstrong", "Ian Happ"],
          playerLinks: [
            { playerId: id("a"), nameOnCard: "Pete C-A" },
            { playerId: id("b"), nameOnCard: "Ian Happ" },
          ],
        },
        new Map([["a", "PCA"]]),
      ),
    ).toEqual([
      { playerId: "a", names: ["Pete Crow-Armstrong", "Pete C-A"], short: "PCA" },
      { playerId: "b", names: ["Ian Happ", "Ian Happ"], short: undefined },
    ]);
  });

  test("a names list that does not line up with the ids is not trusted", () => {
    expect(cardCaptionPlayers({ playerIds: [id("a")], playerNames: ["One", "Two"] }, none)).toEqual([
      { playerId: "a", names: [undefined], short: undefined },
    ]);
  });

  test("no players is no list", () => {
    expect(cardCaptionPlayers({}, none)).toEqual([]);
  });
});

/** A reader over fixed players and rows that counts what it is asked. */
function fakeCtx(players: Record<string, { name: string; shortCaptionName?: string } | null>) {
  const reads = { get: 0, query: 0 };
  const ctx = {
    db: {
      get: async (playerId: string) => {
        reads.get += 1;
        return players[playerId] ?? null;
      },
      query: () => {
        reads.query += 1;
        return { withIndex: () => ({ take: async () => rows }) };
      },
    },
  } as unknown as CaptionWordReadCtx;
  return { ctx, reads };
}

describe("shortCaptionNames", () => {
  test("reads each player once through the cache, with a short name or without", async () => {
    const { ctx, reads } = fakeCtx({ a: { name: "A", shortCaptionName: "PCA" }, b: { name: "B" } });
    const cache = newCaptionWordRowsCache();
    expect([...(await shortCaptionNames(ctx, [id("a"), id("b"), id("a")], cache))]).toEqual([["a", "PCA"]]);
    expect([...(await shortCaptionNames(ctx, [id("b"), id("a")], cache))]).toEqual([["a", "PCA"]]);
    expect(reads.get).toBe(2);
  });

  test("a player that is gone has no short name", async () => {
    const { ctx } = fakeCtx({ a: null });
    expect((await shortCaptionNames(ctx, [id("a")])).size).toBe(0);
  });
});

describe("captionWordsForNewCard", () => {
  test("the table's words and the card's players' short names, one read of each per cache", async () => {
    const { ctx, reads } = fakeCtx({
      a: { name: "Pete Crow-Armstrong", shortCaptionName: "PCA" },
      b: { name: "Ian Happ" },
    });
    const cache = newCaptionWordRowsCache();
    const card = {
      playerIds: [id("a"), id("b")],
      playerNames: ["Pete Crow-Armstrong", "Ian Happ"],
      playerLinks: [{ playerId: id("a"), nameOnCard: "Pete C-A" }],
    };
    const words = await captionWordsForNewCard(ctx, card, cache);
    expect(words.abbreviations).toEqual([{ key: "diamond king", short: "DK" }]);
    expect([...words.playerShortNames]).toEqual([
      ["Pete Crow-Armstrong", "PCA"],
      ["Pete C-A", "PCA"],
    ]);
    await captionWordsForNewCard(ctx, card, cache);
    expect(reads).toEqual({ get: 2, query: 1 });
    expect((await captionWordRows(ctx, cache)).length).toBe(2);
  });

  test("a card with no players reads no player", async () => {
    const { ctx, reads } = fakeCtx({});
    expect((await captionWordsForNewCard(ctx, {})).playerShortNames.size).toBe(0);
    expect(reads.get).toBe(0);
  });
});
