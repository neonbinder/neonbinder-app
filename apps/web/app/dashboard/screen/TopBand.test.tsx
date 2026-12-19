/**
 * NEO-853, NEO-912 — the top band: whatever leads (Out the Door, the boards, the
 * all-shipped tile) beside the actions and the stat widgets that FIT. happy-dom has no layout, so the boxes' sizes
 * are stand-ins: the lead's and the actions' heights are set per test, and each
 * probe widget is a fixed height with a fixed gap, laid out top to bottom.
 */

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TopBand from "./TopBand";
import { statsFit, type StatWidget } from "./stats";

const COLUMNS = "lg:grid-cols-[minmax(0,1fr)_22rem]";
const WIDGET_H = 100;
const GAP = 12;

let leadHeight = 0;
let actionsHeight = 0;
let observers: Array<{ callback: () => void; observed: Element[]; disconnected: boolean }> = [];

class FakeObserver {
  record: { callback: () => void; observed: Element[]; disconnected: boolean };
  constructor(callback: () => void) {
    this.record = { callback, observed: [], disconnected: false };
    observers.push(this.record);
  }
  observe(el: Element) {
    this.record.observed.push(el);
  }
  disconnect() {
    this.record.disconnected = true;
  }
}

function box(top: number, height: number) {
  return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

function stubLayout(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width: 1024px"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.firstElementChild?.hasAttribute("data-lead")) return box(0, leadHeight);
    if (this.firstElementChild?.hasAttribute("data-actions")) return box(0, actionsHeight);
    if (this.hasAttribute("inert")) return box(0, 0);
    if (this.parentElement?.hasAttribute("inert")) {
      const i = Array.from(this.parentElement.children).indexOf(this);
      return box(i * (WIDGET_H + GAP), WIDGET_H);
    }
    return box(0, 0);
  });
}

const STATS: StatWidget[] = [
  { key: "salesToday", value: "$42.50", words: "3 orders sold today", tone: "green" },
  { key: "salesWeek", value: "$310.00", words: "11 orders sold this week", tone: "green" },
  { key: "runsWeek", value: "6", words: "runs sorted this week", tone: "blue" },
  { key: "runsToday", value: "2", words: "runs sorted today", tone: "blue" },
];

function band(actions: boolean, stats: readonly StatWidget[] = STATS, hold = false) {
  return (
    <TopBand
      lead={<section data-lead>Out the Door</section>}
      columns={COLUMNS}
      actions={actions ? <section data-actions>In the Hopper</section> : null}
      stats={stats}
      hold={hold}
    />
  );
}

/** The widgets as drawn, as text. */
const drawn = () => {
  const list = screen.queryByRole("list", { name: "Totals" });
  return list ? within(list).getAllByRole("listitem").map((li) => li.textContent) : [];
};

beforeEach(() => {
  leadHeight = 0;
  actionsHeight = 0;
  observers = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("statsFit: whole widgets from the first, never clipped", () => {
  // Four widgets of 100 with a 12 gap: bottoms 100, 212, 324, 436.
  const bottoms = [100, 212, 324, 436];

  it("takes the longest run that fits", () => {
    expect(statsFit(436, bottoms)).toBe(4);
    expect(statsFit(435, bottoms)).toBe(3);
    expect(statsFit(324, bottoms)).toBe(3);
    expect(statsFit(323.9, bottoms)).toBe(2);
    expect(statsFit(100, bottoms)).toBe(1);
    expect(statsFit(99, bottoms)).toBe(0);
  });

  it("drops from the end of the order, never a middle one: a fit stops at the first that does not", () => {
    // A tall second widget: the third would fit alone, but it follows the second.
    expect(statsFit(300, [100, 400, 450])).toBe(1);
  });

  it("room for nothing, or nothing to place", () => {
    expect(statsFit(-20, bottoms)).toBe(0);
    expect(statsFit(0, bottoms)).toBe(0);
    expect(statsFit(500, [])).toBe(0);
  });

  it("a fraction of a pixel over is a miss, so the band never grows past its lead", () => {
    expect(statsFit(99.4, [99.6])).toBe(0);
    expect(statsFit(100.4, [99.6])).toBe(1);
  });
});

describe("TopBand beside its lead (lg and up)", () => {
  it("draws the widgets that fit under the actions, and no others, before anything is read back", () => {
    stubLayout(true);
    leadHeight = 500;
    actionsHeight = 150;
    render(band(true));
    // 500 - (150 + 32) = 318: bottoms 100, 212 fit; 324 does not.
    expect(drawn()).toEqual(["$42.50 3 orders sold today", "$310.00 11 orders sold this week"]);
    // The widgets that do not fit are not in the document at all: not in the tree, not in the tab order.
    expect(screen.queryByText("runs sorted this week")).toBeNull();
    expect(screen.queryByText("runs sorted today")).toBeNull();
  });

  it("with no actions the widgets start at the column's top", () => {
    stubLayout(true);
    leadHeight = 340;
    render(band(false));
    // 340: bottoms 100, 212, 324 fit.
    expect(drawn()).toHaveLength(3);
  });

  it("measures a probe that no reader or key can reach, its words painted rather than written", () => {
    stubLayout(true);
    leadHeight = 500;
    actionsHeight = 150;
    const { container } = render(band(true));
    const probe = container.querySelector("ul[inert]")!;
    expect(probe).toBeTruthy();
    expect(probe.closest("[aria-hidden='true']")).toBeTruthy();
    expect(probe.querySelectorAll("li")).toHaveLength(4);
    // Each widget's words are written once (the drawn ones); the probe's are attributes.
    expect(container.textContent).not.toContain("runs sorted today");
    expect(probe.textContent?.trim()).toBe("");
    expect(probe.querySelector("[data-text='runs sorted today']")).toBeTruthy();
    expect(probe.querySelector("a, button, input")).toBeNull();
  });

  it("re-measures when the lead grows or shrinks, and when the column resizes", () => {
    stubLayout(true);
    leadHeight = 300;
    actionsHeight = 100;
    render(band(true));
    // 300 - 132 = 168: one widget.
    expect(drawn()).toHaveLength(1);
    // An order opens ("Show all N cards"), or a board gains a row: the lead grows; its observer fires.
    leadHeight = 700;
    act(() => observers.forEach((o) => o.callback()));
    expect(drawn()).toHaveLength(4);
    // It closes again.
    leadHeight = 350;
    act(() => observers.forEach((o) => o.callback()));
    expect(drawn()).toHaveLength(2);
    // The actions grow (a second run to finish): fewer fit.
    actionsHeight = 250;
    act(() => observers.forEach((o) => o.callback()));
    expect(drawn()).toHaveLength(0);
    expect(screen.queryByRole("list", { name: "Totals" })).toBeNull();
  });

  it("watches the lead, the actions, the column and the probe, and lets go on unmount", () => {
    stubLayout(true);
    leadHeight = 500;
    const { unmount } = render(band(true));
    expect(observers).toHaveLength(1);
    expect(observers[0].observed).toHaveLength(4);
    unmount();
    expect(observers.every((o) => o.disconnected)).toBe(true);
  });

  it("keeps the actions always, even when no widget fits", () => {
    stubLayout(true);
    leadHeight = 100;
    actionsHeight = 400;
    render(band(true));
    expect(screen.getByText("In the Hopper")).toBeTruthy();
    expect(drawn()).toEqual([]);
  });

  it("is only the lead when there is nothing beside it", () => {
    stubLayout(true);
    leadHeight = 400;
    const { container } = render(band(false, []));
    expect(screen.getByText("Out the Door")).toBeTruthy();
    expect(container.firstElementChild?.className).not.toContain("grid-cols");
    expect(observers).toHaveLength(0);
  });

  it("the lead's columns come with a side column, and only then", () => {
    stubLayout(true);
    leadHeight = 400;
    const { container, rerender } = render(band(true));
    expect(container.firstElementChild?.className).toContain(COLUMNS);
    // Only widgets that fit is still a side column; neither is none.
    rerender(band(false, [STATS[0]]));
    expect(container.firstElementChild?.className).toContain(COLUMNS);
    rerender(band(false, []));
    expect(container.firstElementChild?.className).not.toContain(COLUMNS);
  });

  it("widgets on offer, none fitting and no actions: the lead takes the full width, and the probe is still there measuring", () => {
    stubLayout(true);
    leadHeight = 50;
    const { container, rerender } = render(band(false));
    expect(drawn()).toEqual([]);
    expect(container.firstElementChild?.className).not.toContain(COLUMNS);
    // The probe stays mounted, on the columns' own grid, so it measures at the side column's real width.
    const probe = container.querySelector("ul[inert]")!;
    expect(probe).toBeTruthy();
    expect(probe.parentElement?.className).toContain(COLUMNS);
    expect(probe.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(probe.querySelectorAll("li")).toHaveLength(4);
    // The lead grows (it is re-measured): the first widget fits, and the column comes back.
    leadHeight = 150;
    act(() => observers.forEach((o) => o.callback()));
    expect(drawn()).toHaveLength(1);
    expect(container.firstElementChild?.className).toContain(COLUMNS);
    // And shrinks again: back to the full width, no swing in between.
    leadHeight = 50;
    act(() => observers.forEach((o) => o.callback()));
    expect(drawn()).toEqual([]);
    expect(container.firstElementChild?.className).not.toContain(COLUMNS);
    // With an action beside it the column is kept whatever the fit.
    rerender(band(true));
    expect(container.firstElementChild?.className).toContain(COLUMNS);
  });

  it("hold keeps the column reserved while what sits in it is still to come, with nothing in it yet", () => {
    stubLayout(true);
    leadHeight = 400;
    const { container, rerender } = render(band(false, [], true));
    expect(container.firstElementChild?.className).toContain(COLUMNS);
    expect(screen.queryByRole("list", { name: "Totals" })).toBeNull();
    // The hold ends with nothing to draw: the lead widens.
    rerender(band(false, [], false));
    expect(container.firstElementChild?.className).not.toContain(COLUMNS);
  });

  it("does not loop: a re-measure that finds the same fit changes nothing", () => {
    stubLayout(true);
    leadHeight = 500;
    actionsHeight = 150;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect");
    render(band(true));
    const after = spy.mock.calls.length;
    act(() => observers.forEach((o) => o.callback()));
    // One more measure: lead, actions, probe and four widgets, and no re-render storm after it.
    expect(spy.mock.calls.length - after).toBeLessThan(10);
    expect(drawn()).toHaveLength(2);
  });
});

describe("TopBand with no lead", () => {
  it("is the narrow column of actions, no grid columns, and its actions keep their place when a lead arrives or goes", () => {
    stubLayout(true);
    const bare = (lead: boolean) => (
      <TopBand
        lead={lead ? <section data-lead>Out the Door</section> : null}
        columns={COLUMNS}
        actions={<section data-actions>In the Hopper</section>}
        stats={[]}
        hold
      />
    );
    const { container, rerender } = render(bare(true));
    const actions = screen.getByText("In the Hopper");
    expect(container.firstElementChild?.className).toContain(COLUMNS);
    rerender(bare(false));
    expect(screen.getByText("In the Hopper")).toBe(actions);
    expect(container.firstElementChild?.className).toContain("max-w-2xl");
    expect(container.firstElementChild?.className).not.toContain("grid-cols");
    expect(screen.queryByText("Out the Door")).toBeNull();
    rerender(bare(true));
    expect(screen.getByText("In the Hopper")).toBe(actions);
  });
});

describe("TopBand stacked (below lg)", () => {
  it("draws every widget, two across under the actions, with nothing to measure", () => {
    stubLayout(false);
    const { container } = render(band(true));
    expect(drawn()).toHaveLength(4);
    expect(screen.getByRole("list", { name: "Totals" }).className).toContain("grid-cols-2");
    expect(container.querySelector("ul[inert]")).toBeNull();
    expect(observers).toHaveLength(0);
    expect(screen.getByText("In the Hopper")).toBeTruthy();
  });

  it("a widget reads its number and its words as one phrase", () => {
    stubLayout(false);
    render(band(false, [STATS[0]]));
    const p = screen.getByText("$42.50").closest("p")!;
    expect(p.textContent).toBe("$42.50 3 orders sold today");
  });
});
