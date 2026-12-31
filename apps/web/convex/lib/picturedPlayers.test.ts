/** NEO-1052, NEO-1107 — does a variation picture its plain card's player(s)? */

import { describe, expect, test } from "vitest";
import { picturesSamePlayers, type PicturedPlayers } from "./picturedPlayers";

const card = (over: Partial<PicturedPlayers> = {}): PicturedPlayers => ({
  linkedIds: [],
  names: [],
  pending: false,
  ...over,
});

describe("picturesSamePlayers", () => {
  test("wholly linked cards compare the linked players, in any order", () => {
    const one = card({ linkedIds: ["a", "b"], names: ["Al Ash", "Bo Birch"] });
    expect(picturesSamePlayers(one, card({ linkedIds: ["b", "a"], names: ["Other"] }))).toBe(true);
    expect(picturesSamePlayers(one, card({ linkedIds: ["a"], names: ["Al Ash", "Bo Birch"] }))).toBe(false);
  });

  test("a pending or unlinked side compares the printed names", () => {
    const linked = card({ linkedIds: ["a"], names: ["Al Ash"] });
    expect(picturesSamePlayers(linked, card({ names: ["Al Ash"], pending: true }))).toBe(true);
    expect(picturesSamePlayers(linked, card({ linkedIds: ["a"], names: ["Cy Cole"], pending: true }))).toBe(false);
  });

  test("a card naming nobody pictures no one", () => {
    expect(picturesSamePlayers(card(), card())).toBe(false);
  });
});
