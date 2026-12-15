/**
 * NEO-779 — which marketplace sides a set WITH cards could still be linked on
 * (`linkableSides`, Jason's door rule): not paused, the set resolves on the side, and some part
 * holds cards none of which carries a ref on it.
 */

import { describe, expect, test, vi } from "vitest";
import {
  LINK_PROBE_CARD_BUDGET,
  linkableSides,
  type LinkableLeaf,
  type LinkProbe,
  type LinkProbeResult,
} from "./setUpLinkable";
import type { PlatformSide } from "../platformSlots";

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
/** A Base with a slot on both sides: only its cards can say whether it was ever linked. */
const slottedBase: Row = {
  level: "variantType",
  value: "Base",
  platformData: { bsc: { b0: "base" }, sportlots: { s0: "1234" } },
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

const NONE = new Set<PlatformSide>();
const leaf = (id: string, rows: Row[], hasCards: boolean, isBase = false): LinkableLeaf => ({
  id,
  chain: [...setChain, ...rows],
  hasCards,
  ...(isBase ? { isBase: true } : {}),
});

/** A probe over a table of leaf id -> sides on which one of its cards holds a ref; every card read costs 1. */
function probeOf(
  linkedOn: Record<string, PlatformSide[]> = {},
  cards = 3,
): LinkProbe & ReturnType<typeof vi.fn> {
  return vi.fn(async (leafId: string, sides: readonly PlatformSide[], limit: number): Promise<LinkProbeResult> => {
    // The ref sits on the last card, so a side is found only when the limit reaches it.
    const reached = cards <= limit;
    const linked = reached ? sides.filter((side) => (linkedOn[leafId] ?? []).includes(side)) : [];
    return { linked, read: Math.min(cards, limit), complete: reached || linked.length === sides.length };
  }) as LinkProbe & ReturnType<typeof vi.fn>;
}

describe("linkableSides", () => {
  test("a Base with cards and no slot on BSC is linkable there without reading a card", async () => {
    const probe = probeOf();
    expect(await linkableSides(setChain, [leaf("base", [bareBase], true, true)], NONE, probe)).toContain("bsc");
    expect(probe).not.toHaveBeenCalled();
  });

  test("a Base that holds a slot but whose cards were never linked still counts (the sync gave it the slot)", async () => {
    const probe = probeOf({});
    const sides = await linkableSides(setChain, [leaf("base", [slottedBase], true, true)], NONE, probe);
    expect(sides).toEqual(["bsc", "sportlots"]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("base", ["bsc", "sportlots"], LINK_PROBE_CARD_BUDGET);
  });

  test("a Base one of whose cards holds a ref on a side is linked there, and that side stops counting", async () => {
    const probe = probeOf({ base: ["bsc"] });
    expect(await linkableSides(setChain, [leaf("base", [slottedBase], true, true)], NONE, probe)).toEqual([
      "sportlots",
    ]);
    const both = probeOf({ base: ["bsc", "sportlots"] });
    expect(await linkableSides(setChain, [leaf("base", [slottedBase], true, true)], NONE, both)).toEqual([]);
  });

  test("an insert with cards and no slot of its own is skipped: it never brings a side back (NEO-828)", async () => {
    const probe = probeOf({ base: ["bsc", "sportlots"] });
    const sides = await linkableSides(
      setChain,
      [leaf("base", [slottedBase], true, true), leaf("aces", [inserts, insert()], true)],
      NONE,
      probe,
    );
    // The insert has no slot on either side, so it is neither counted nor probed; the Base is linked on both.
    expect(sides).toEqual([]);
    expect(probe.mock.calls.map((call) => call[0])).toEqual(["base"]);
  });

  test("NEO-828 (a): every slotted part linked, one checklist-only insert with cards has no BSC slot: BSC is not linkable", async () => {
    const slotted = insert({ bsc: { b0: "aces" }, sportlots: { s0: "99" } });
    const checklistOnly = { ...insert(), value: "Checklist Only" };
    const probe = probeOf({ base: ["bsc", "sportlots"], aces: ["bsc", "sportlots"] });
    const sides = await linkableSides(
      setChain,
      [
        leaf("base", [slottedBase], true, true),
        leaf("aces", [mappedInserts, slotted], true),
        leaf("only", [inserts, checklistOnly], true),
      ],
      NONE,
      probe,
    );
    expect(sides).toEqual([]);
    expect(probe.mock.calls.map((call) => call[0])).toEqual(["base", "aces"]);
  });

  test("NEO-828 (a) side by side: an insert slotted on SportLots only is skipped on BSC and probed on SportLots", async () => {
    const slOnly = insert({ sportlots: { s0: "99" } });
    const probe = probeOf({ base: ["bsc", "sportlots"] });
    const sides = await linkableSides(
      setChain,
      [leaf("base", [slottedBase], true, true), leaf("sl", [inserts, slOnly], true)],
      NONE,
      probe,
    );
    expect(sides).toEqual(["sportlots"]);
    expect(probe.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ["base", ["bsc", "sportlots"]],
      ["sl", ["sportlots"]],
    ]);
  });

  test("NEO-828 (b): a slotted insert whose cards hold no ref is still linkable beside a checklist-only insert", async () => {
    const slotted = insert({ bsc: { b0: "aces" }, sportlots: { s0: "99" } });
    const checklistOnly = { ...insert(), value: "Checklist Only" };
    const probe = probeOf({ base: ["bsc", "sportlots"] });
    const sides = await linkableSides(
      setChain,
      [
        leaf("base", [slottedBase], true, true),
        leaf("aces", [mappedInserts, slotted], true),
        leaf("only", [inserts, checklistOnly], true),
      ],
      NONE,
      probe,
    );
    expect(sides).toEqual(["bsc", "sportlots"]);
    expect(probe.mock.calls.map((call) => call[0])).toEqual(["base", "aces"]);
  });

  test("NEO-828: a Base with no BSC slot counts on BSC beside a slotless insert, and BSC is never probed", async () => {
    const probe = probeOf();
    const sides = await linkableSides(
      setChain,
      [leaf("base", [bareBase], true, true), leaf("aces", [inserts, insert()], true)],
      NONE,
      probe,
    );
    expect(sides).toContain("bsc");
    for (const call of probe.mock.calls) expect(call[1]).not.toContain("bsc");
  });

  test("NEO-828: a slotless parallel with cards beside a slotted, linked Base is skipped too", async () => {
    const parallels: Row = { level: "variantType", value: "Parallels", platformData: {} };
    const parallel: Row = { level: "parallel", value: "Gold", platformData: {} };
    const probe = probeOf({ base: ["bsc", "sportlots"] });
    const sides = await linkableSides(
      setChain,
      [leaf("base", [slottedBase], true, true), leaf("gold", [parallels, parallel], true)],
      NONE,
      probe,
    );
    expect(sides).toEqual([]);
    expect(probe.mock.calls.map((call) => call[0])).toEqual(["base"]);
  });

  test("NEO-828: a spent probe budget at a slotless leaf adds no side and logs no budget warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      // The Base read uses the whole budget (3 cards) and finds BSC linked (SportLots is paused); the slotless insert comes next.
      const probe = probeOf({ base: ["bsc"] }, 3);
      const sides = await linkableSides(
        setChain,
        [leaf("base", [mappedBase], true, true), leaf("aces", [inserts, insert()], true)],
        new Set<PlatformSide>(["sportlots"]),
        probe,
        3,
      );
      expect(sides).toEqual([]);
      expect(probe.mock.calls.map((call) => call[0])).toEqual(["base"]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a spent probe budget still counts each later slotted part's own sides", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      // The Base spends the whole budget (3 cards) and is linked on both sides; the insert slotted
      // on SportLots only and the insert slotted on BSC only are then counted unread, each on its own side.
      const probe = probeOf({ base: ["bsc", "sportlots"] }, 3);
      const sides = await linkableSides(
        setChain,
        [
          leaf("base", [slottedBase], true, true),
          leaf("slOnly", [inserts, insert({ sportlots: { s0: "99" } })], true),
          leaf("bscOnly", [mappedInserts, insert({ bsc: { b0: "aces" } })], true),
        ],
        NONE,
        probe,
        3,
      );
      expect(sides).toEqual(["bsc", "sportlots"]);
      expect(probe.mock.calls.map((call) => call[0])).toEqual(["base"]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("an insert that holds its own BSC slot counts only until a card of it holds a ref", async () => {
    const own = insert({ bsc: { b0: "aces" }, sportlots: { s0: "99" } });
    const leaves = [leaf("base", [slottedBase], false, true), leaf("aces", [mappedInserts, own], true)];
    expect(await linkableSides(setChain, leaves, NONE, probeOf({ aces: ["bsc", "sportlots"] }))).toEqual([]);
    expect(await linkableSides(setChain, leaves, NONE, probeOf({ aces: ["bsc"] }))).toEqual(["sportlots"]);
    expect(await linkableSides(setChain, leaves, NONE, probeOf({}))).toEqual(["bsc", "sportlots"]);
  });

  test("the Base is probed first, whatever the order of the leaves", async () => {
    const own = insert({ bsc: { b0: "aces" }, sportlots: { s0: "99" } });
    const probe = probeOf({});
    await linkableSides(
      setChain,
      [leaf("aces", [mappedInserts, own], true), leaf("base", [slottedBase], true, true)],
      NONE,
      probe,
    );
    // The Base was never linked on either side: both decided at once, the insert is not read.
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0][0]).toBe("base");
  });

  test("a side the first part linked is probed again on the next part", async () => {
    const own = insert({ bsc: { b0: "aces" } });
    const probe = probeOf({ base: ["bsc"] });
    const sides = await linkableSides(
      setChain,
      [leaf("base", [slottedBase], true, true), leaf("aces", [mappedInserts, own], true)],
      new Set(["sportlots"]),
      probe,
    );
    expect(sides).toEqual(["bsc"]);
    expect(probe.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ["base", ["bsc"]],
      ["aces", ["bsc"]],
    ]);
  });

  test("a part with no cards is never linkable and never read", async () => {
    const probe = probeOf();
    expect(
      await linkableSides(setChain, [leaf("base", [bareBase], false, true), leaf("aces", [inserts, insert()], false)], NONE, probe),
    ).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });

  test("a paused side is left out and never probed", async () => {
    const leaves = [leaf("base", [slottedBase], true, true)];
    const probe = probeOf({});
    expect(await linkableSides(setChain, leaves, new Set(["sportlots"]), probe)).toEqual(["bsc"]);
    expect(await linkableSides(setChain, leaves, new Set(["bsc"]), probe)).toEqual(["sportlots"]);
    expect(probe.mock.calls.map((call) => call[1])).toEqual([["bsc"], ["sportlots"]]);
    probe.mockClear();
    expect(await linkableSides(setChain, leaves, new Set(["bsc", "sportlots"]), probe)).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });

  test("when the probe budget runs out the unread sides count, and a warning is logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const own = insert({ bsc: { b0: "aces" }, sportlots: { s0: "99" } });
      // Each part's ref sits on its third card: the Base spends 3 of 5, the insert gets a limit of 2.
      const probe = probeOf({ base: ["bsc", "sportlots"], aces: ["bsc", "sportlots"] }, 3);
      const sides = await linkableSides(
        setChain,
        [leaf("base", [slottedBase], true, true), leaf("aces", [mappedInserts, own], true)],
        NONE,
        probe,
        5,
      );
      expect(sides).toEqual(["bsc", "sportlots"]);
      expect(probe.mock.calls[1][2]).toBe(2);
      expect(warn).toHaveBeenCalledTimes(1);
      // A budget already spent reads nothing more.
      warn.mockClear();
      probe.mockClear();
      expect(
        await linkableSides(
          setChain,
          [leaf("base", [slottedBase], true, true), leaf("aces", [mappedInserts, own], true)],
          NONE,
          probeOf({ base: ["bsc", "sportlots"] }, 3),
          3,
        ),
      ).toEqual(["bsc", "sportlots"]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("a set with no BSC set id (on the set or the Base) gets no BSC", async () => {
    const noSet: Row = { level: "setName", value: "Bowman", platformData: {} };
    const chain = [sport, year, noSet];
    const leaves: LinkableLeaf[] = [
      { id: "base", chain: [...chain, bareBase], hasCards: true, isBase: true },
      { id: "aces", chain: [...chain, inserts, insert()], hasCards: true },
    ];
    expect(await linkableSides(chain, leaves, NONE, probeOf())).toEqual(["sportlots"]);
  });

  test("a set id carried by the Base (the NEO-189 split) counts as the set resolving on BSC", async () => {
    const noSet: Row = { level: "setName", value: "Bowman", platformData: {} };
    const chain = [sport, year, noSet];
    const splitBase: Row = {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "series-1", b1: "base" } },
      platformFacets: { bsc: { b0: "setName", b1: "variant" } },
    };
    const leaves: LinkableLeaf[] = [
      { id: "base", chain: [...chain, splitBase], hasCards: false, isBase: true },
      { id: "aces", chain: [...chain, mappedInserts, insert({ bsc: { b0: "aces" } })], hasCards: true },
    ];
    // The insert holds a BSC slot and its cards no ref, so BSC counts once the set resolves there.
    expect(await linkableSides(chain, leaves, NONE, probeOf())).toContain("bsc");
  });

  test("a set with no sport or year ids resolves on neither side", async () => {
    const bare = [
      { level: "sport", value: "Baseball", platformData: {} },
      { level: "year", value: "2024", platformData: {} },
      { level: "setName", value: "Bowman", platformData: {} },
    ] as Row[];
    const leaves: LinkableLeaf[] = [
      { id: "base", chain: [...bare, bareBase], hasCards: true, isBase: true },
      { id: "aces", chain: [...bare, inserts, insert()], hasCards: true },
    ];
    expect(await linkableSides(bare, leaves, NONE, probeOf())).toEqual([]);
  });

  test("a set with no Base has nothing to link", async () => {
    expect(await linkableSides(setChain, [leaf("aces", [inserts, insert()], true)], NONE, probeOf())).toEqual([]);
  });
});
