import { describe, expect, it } from "vitest";
import { openView, type OpenInput } from "./openView";
import type { Container } from "../data/types";

/**
 * NEO-765 — the cover blurb of a box and of the Unsorted box: a box sorted by
 * set has no rows, so it never tells the collector to drag a card between them.
 */

const MOVE_LINE = "Drag a card between rows, or pick its row.";

const blurbOf = (container: Container) =>
  openView({
    view: { kind: "binder", binderId: container.id },
    container,
    set: null,
    mode: "stack",
    tally: { have: null, need: null, cards: 0 },
    label: {} as OpenInput["label"],
    share: null,
    side: "inventory",
  }).blurb;

const box = (over: Partial<Container> = {}): Container => ({ id: "box1", kind: "box", name: "Show box", count: null, ...over });
const unsorted = (over: Partial<Container> = {}): Container =>
  ({ id: "box-unsorted", kind: "box", name: "Unsorted", system: "unsorted", count: null, ...over }) as Container;

describe("a box's cover blurb", () => {
  it("an unsorted box says to drag a card between rows or pick its row", () => {
    expect(blurbOf(box())).toEqual([`Everything in here is for sale. ${MOVE_LINE}`]);
    expect(blurbOf(box({ sortBySet: false }))).toEqual([`Everything in here is for sale. ${MOVE_LINE}`]);
  });

  it("a box sorted by set leaves the rows out", () => {
    expect(blurbOf(box({ sortBySet: true }))).toEqual(["Everything in here is for sale."]);
  });
});

describe("the Unsorted box's cover blurb", () => {
  it("keeps the line about rows when it is not sorted", () => {
    expect(blurbOf(unsorted())).toEqual([
      "Everything in here is for sale. A card lands here when you don't pick a box.",
      MOVE_LINE,
    ]);
    expect(blurbOf(unsorted({ sortBySet: false }))).toContain(MOVE_LINE);
  });

  it("drops the line about rows when it is sorted by set", () => {
    expect(blurbOf(unsorted({ sortBySet: true }))).toEqual([
      "Everything in here is for sale. A card lands here when you don't pick a box.",
    ]);
  });
});
