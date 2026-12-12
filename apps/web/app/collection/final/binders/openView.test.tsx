import { describe, expect, it } from "vitest";
import { openView, type OpenInput } from "./openView";
import type { Container } from "../data/types";

/**
 * NEO-765 — the cover blurb of a box and of the Unsorted box: a box sorted by
 * set has no rows, so it never tells the collector to drag a card between them.
 *
 * NEO-804 — "Everything in here is for sale." is gone (the tally says
 * "N Cards for Sale"), a box's settings leave the cover for one Box settings
 * button, and a box the collector made gets Share (never Unsorted, never Up
 * for Trade drawn as a box).
 */

const MOVE_LINE = "Drag a card between rows, or pick its row.";

const viewOf = (container: Container, share: OpenInput["share"] = null) =>
  openView({
    view: { kind: "binder", binderId: container.id },
    container,
    set: null,
    mode: "stack",
    tally: { have: null, need: null, cards: 0 },
    label: {} as OpenInput["label"],
    share,
    side: "inventory",
  });
const blurbOf = (container: Container) => viewOf(container).blurb;

const box = (over: Partial<Container> = {}): Container => ({ id: "box1", kind: "box", name: "Show box", count: null, ...over });
const unsorted = (over: Partial<Container> = {}): Container =>
  ({ id: "box-unsorted", kind: "box", name: "Unsorted", system: "unsorted", count: null, ...over }) as Container;
const trade = (): Container => ({ id: "trade", kind: "binder", name: "Up for Trade", system: "trade", count: null }) as Container;

describe("a box's cover blurb", () => {
  it("an unsorted box says to drag a card between rows or pick its row", () => {
    expect(blurbOf(box())).toEqual([MOVE_LINE]);
    expect(blurbOf(box({ sortBySet: undefined }))).toEqual([MOVE_LINE]);
  });

  it("keeps the box's own description ahead of the line about rows", () => {
    expect(blurbOf(box({ description: "Dupes for the card show" }))).toEqual(["Dupes for the card show", MOVE_LINE]);
  });

  it("a box sorted by set leaves the rows out", () => {
    expect(blurbOf(box({ sortBySet: true }))).toEqual([]);
  });

  it("never says everything is for sale (the tally does)", () => {
    for (const c of [box(), box({ sortBySet: true }), unsorted(), unsorted({ sortBySet: true })]) {
      expect(blurbOf(c).join(" ")).not.toContain("for sale");
    }
  });
});

describe("the Unsorted box's cover blurb", () => {
  it("keeps the line about rows when it is not sorted", () => {
    expect(blurbOf(unsorted())).toEqual(["A card lands here when you don't pick a box.", MOVE_LINE]);
    expect(blurbOf(unsorted({ sortBySet: undefined }))).toContain(MOVE_LINE);
  });

  it("drops the line about rows when it is sorted by set", () => {
    expect(blurbOf(unsorted({ sortBySet: true }))).toEqual(["A card lands here when you don't pick a box."]);
  });
});

describe("a box's tally and settings button", () => {
  it("a box and Unsorted tally as for sale and get Box settings", () => {
    for (const c of [box(), unsorted()]) {
      const open = viewOf(c);
      expect(open.forSale).toBe(true);
      expect(open.boxSettings).toBe(true);
    }
  });

  it("Up for Trade drawn as a box keeps its own controls: no for-sale tally, no Box settings", () => {
    const open = viewOf(trade());
    expect(open.box).toBe(true);
    expect(open.forSale).toBe(false);
    expect(open.boxSettings).toBe(false);
  });

  it("a binder is neither", () => {
    const open = openView({
      view: { kind: "binder", binderId: "b1" },
      container: { id: "b1", kind: "binder", name: "Reggie", count: null } as Container,
      set: null,
      mode: "pockets",
      tally: { have: null, need: null, cards: 0 },
      label: {} as OpenInput["label"],
      share: null,
    });
    expect(open.forSale).toBe(false);
    expect(open.boxSettings).toBe(false);
  });
});

describe("a box's Share", () => {
  it("a box the collector made gets Share, live or as the demo's example", () => {
    for (const share of ["live", "example"] as const) {
      const target = viewOf(box(), share).share;
      expect(target?.what).toBe("Show box");
      expect(target?.path).toBe("boxes/show-box");
      expect(target?.subject.kind).toBe("box");
    }
  });

  it("Unsorted and Up for Trade (as a box) get no Share", () => {
    for (const share of ["live", "example"] as const) {
      expect(viewOf(unsorted(), share).share).toBeNull();
      expect(viewOf(trade(), share).share).toBeNull();
    }
  });

  it("a store with no Share gives a box none", () => {
    expect(viewOf(box(), null).share).toBeNull();
  });
});
