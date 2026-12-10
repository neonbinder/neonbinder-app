/**
 * NEO-779 — which marketplace sides a set WITH cards could still be linked on
 * (`linkableSides`, D2a): not paused, the set resolves on the side, and some part
 * holds cards its own checklist fetch would skip.
 */

import { describe, expect, test } from "vitest";
import { linkableSides, type LinkableLeaf } from "./setUpLinkable";

type Row = {
  level: string;
  value: string;
  platformData: { bsc?: Record<string, string>; sportlots?: Record<string, string> };
  platformFacets?: { bsc?: Record<string, "variant" | "setName" | "sport" | "year" | "variantName"> };
};

const sport: Row = {
  level: "sport",
  value: "Baseball",
  platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
};
const year: Row = {
  level: "year",
  value: "2024",
  platformData: { bsc: { b0: "2024" }, sportlots: { s0: "2024" } },
};
const set: Row = { level: "setName", value: "Bowman", platformData: { bsc: { b0: "bowman" } } };
const setChain = [sport, year, set];

/** A Base that carries BSC's `variant` tag: its own checklist fetch resolves on BSC. */
const mappedBase: Row = {
  level: "variantType",
  value: "Base",
  platformData: { bsc: { b0: "base" } },
  platformFacets: { bsc: { b0: "variant" } },
};
const bareBase: Row = { level: "variantType", value: "Base", platformData: {} };
const inserts: Row = { level: "variantType", value: "Inserts", platformData: {} };
/** An Inserts type BSC knows (its `variant` tag), so an insert's own source id alone decides its fetch. */
const mappedInserts: Row = {
  level: "variantType",
  value: "Inserts",
  platformData: { bsc: { b0: "inserts" } },
  platformFacets: { bsc: { b0: "variant" } },
};
const insert = (platformData: Row["platformData"] = {}): Row => ({ level: "insert", value: "Aces", platformData });

const NONE = new Set<"bsc" | "sportlots">();
const leaf = (rows: Row[], hasCards: boolean, isBase = false): LinkableLeaf => ({
  chain: [...setChain, ...rows],
  hasCards,
  ...(isBase ? { isBase: true } : {}),
});

describe("linkableSides", () => {
  test("a Base with cards and no BSC variant tag is linkable on BSC (the set resolves, the Base's own fetch skips)", () => {
    expect(linkableSides(setChain, [leaf([bareBase], true, true)], NONE)).toContain("bsc");
  });

  test("a Base that already resolves on BSC has nothing left to link there", () => {
    expect(linkableSides(setChain, [leaf([mappedBase], true, true)], NONE)).not.toContain("bsc");
  });

  test("an insert with cards and no id of its own is linkable, though its set is mapped", () => {
    const sides = linkableSides(
      setChain,
      [leaf([mappedBase], false, true), leaf([inserts, insert()], true)],
      NONE,
    );
    expect(sides).toEqual(["bsc", "sportlots"]);
  });

  test("an insert that holds its own BSC source id is not linkable on BSC", () => {
    const own = insert({ bsc: { b0: "aces" } });
    const sides = linkableSides(setChain, [leaf([mappedBase], false, true), leaf([mappedInserts, own], true)], NONE);
    expect(sides).not.toContain("bsc");
    // The same insert with no id of its own is linkable.
    expect(
      linkableSides(setChain, [leaf([mappedBase], false, true), leaf([mappedInserts, insert()], true)], NONE),
    ).toContain("bsc");
  });

  test("a part with no cards is never linkable", () => {
    expect(linkableSides(setChain, [leaf([bareBase], false, true), leaf([inserts, insert()], false)], NONE)).toEqual([]);
  });

  test("a paused side is left out", () => {
    const leaves = [leaf([mappedBase], false, true), leaf([inserts, insert()], true)];
    expect(linkableSides(setChain, leaves, new Set(["sportlots"]))).toEqual(["bsc"]);
    expect(linkableSides(setChain, leaves, new Set(["bsc"]))).toEqual(["sportlots"]);
    expect(linkableSides(setChain, leaves, new Set(["bsc", "sportlots"]))).toEqual([]);
  });

  test("a set with no BSC set id (on the set or the Base) gets no BSC", () => {
    const noSet: Row = { level: "setName", value: "Bowman", platformData: {} };
    const chain = [sport, year, noSet];
    const leaves: LinkableLeaf[] = [
      { chain: [...chain, bareBase], hasCards: true, isBase: true },
      { chain: [...chain, inserts, insert()], hasCards: true },
    ];
    expect(linkableSides(chain, leaves, NONE)).toEqual(["sportlots"]);
  });

  test("a set id carried by the Base (the NEO-189 split) counts as the set resolving on BSC", () => {
    const noSet: Row = { level: "setName", value: "Bowman", platformData: {} };
    const chain = [sport, year, noSet];
    const splitBase: Row = {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "series-1", b1: "base" } },
      platformFacets: { bsc: { b0: "setName", b1: "variant" } },
    };
    const leaves: LinkableLeaf[] = [
      { chain: [...chain, splitBase], hasCards: false, isBase: true },
      { chain: [...chain, inserts, insert()], hasCards: true },
    ];
    expect(linkableSides(chain, leaves, NONE)).toContain("bsc");
  });

  test("a set with no sport or year ids resolves on neither side", () => {
    const bare = [
      { level: "sport", value: "Baseball", platformData: {} },
      { level: "year", value: "2024", platformData: {} },
      { level: "setName", value: "Bowman", platformData: {} },
    ] as Row[];
    const leaves: LinkableLeaf[] = [
      { chain: [...bare, bareBase], hasCards: true, isBase: true },
      { chain: [...bare, inserts, insert()], hasCards: true },
    ];
    expect(linkableSides(bare, leaves, NONE)).toEqual([]);
  });

  test("a set with no Base has nothing to link", () => {
    expect(linkableSides(setChain, [leaf([inserts, insert()], true)], NONE)).toEqual([]);
  });
});
