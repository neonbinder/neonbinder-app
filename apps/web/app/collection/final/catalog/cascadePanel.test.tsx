/**
 * NEO-781 — the Checklists cascade in a panel: it opens scrolled right with
 * the caret in the deepest column, a pick on a row that opens a checklist but
 * has rows beneath it moves on to the next column, and Enter on an empty
 * column box reports `onStop`.
 *
 * Catalog (a stub store, no Convex):
 *   Baseball > 2024 > Topps > Topps Series 1 > Inserts (type)
 *     > Pennant Flyers (variant, opens a checklist AND has parallels)
 *       > Gold (sub, leaf)
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { CollectionStoreContext } from "../data/store";
import type { DrillItem, DrillLevel, DrillParents, SetPath } from "../data/types";
import Cascade from "./Cascade";
import { EMPTY_DRILL, type Drill } from "./drill";
import { useDrillState } from "./useDrillState";

const item = (id: string, level: DrillLevel, name: string, extra: Partial<DrillItem> = {}): DrillItem => ({
  id,
  level,
  name,
  hasChildren: true,
  ...extra,
});

const COLUMNS: Record<string, DrillItem[]> = {
  "sport|": [item("s1", "sport", "Baseball")],
  "year|s1": [item("y1", "year", "2024"), item("y2", "year", "1990")],
  "brand|y1": [item("b1", "brand", "Topps")],
  // A set listed in place of a brand-unknown row (NEO-527): picked, it is itself the brand column's pick.
  "brand|y2": [item("setL", "set", "Loose Set", { brandId: "unk" })],
  "variantType|setL": [item("vtL", "variantType", "Base", { kind: "base", variantId: "vtL", hasChildren: false })],
  "set|b1": [item("st1", "set", "Topps Series 1")],
  "variantType|st1": [item("vt1", "variantType", "Inserts", { kind: "insert" })],
  "variant|vt1": [
    item("v1", "variant", "Pennant Flyers", { variantId: "v1" }),
    item("v2", "variant", "Plain Insert", { variantId: "v2", hasChildren: false }),
  ],
  "subVariant|v1": [item("sub1", "subVariant", "Gold", { variantId: "sub1", hasChildren: false })],
};

const PARENT_OF: Partial<Record<DrillLevel, DrillLevel>> = {
  year: "sport",
  brand: "year",
  set: "brand",
  variantType: "set",
  variant: "variantType",
  subVariant: "variant",
};

const PATH: SetPath = {
  sport: { id: "s1", name: "Baseball" },
  year: { id: "y1", name: "2024" },
  brand: { id: "b1", name: "Topps" },
  set: { id: "st1", name: "Topps Series 1" },
};

const LOOSE_PATH: SetPath = {
  sport: { id: "s1", name: "Baseball" },
  year: { id: "y2", name: "1990" },
  brand: { id: "unk", name: "" },
  set: { id: "setL", name: "Loose Set" },
};

const STUB = {
  kind: "convex",
  data: {
    useDrill(level: DrillLevel | null, parents: DrillParents) {
      if (!level) return undefined;
      const parent = PARENT_OF[level];
      return COLUMNS[`${level}|${parent ? (parents[parent] ?? "") : ""}`] ?? [];
    },
    useSetPath(setId: string | null) {
      return setId ? (setId === "setL" ? LOOSE_PATH : PATH) : null;
    },
  },
} as never;

const AT_TYPE: Drill = { ...EMPTY_DRILL, sport: "s1", year: "y1", brand: "b1", set: "st1", type: "vt1" };
const AT_VARIANT: Drill = { ...AT_TYPE, variant: "v1" };

function Harness(props: {
  start: Drill;
  inPanel?: boolean;
  onStop?: () => void;
  onReachedChecklist: () => boolean;
  onDrillSpy?: (next: Drill) => void;
}) {
  const [drill, setDrill] = useState<Drill>(props.start);
  const state = useDrillState(drill);
  return (
    <Cascade
      state={state}
      onDrill={(next) => {
        props.onDrillSpy?.(next);
        setDrill(next);
      }}
      label="Sport, year, brand and set"
      onReachedChecklist={props.onReachedChecklist}
      inPanel={props.inPanel}
      onStop={props.onStop}
    />
  );
}

function renderCascade(props: Omit<Parameters<typeof Harness>[0], "onReachedChecklist"> & { onReachedChecklist?: () => boolean }) {
  const onReachedChecklist = props.onReachedChecklist ?? vi.fn(() => true);
  render(
    <CollectionStoreContext.Provider value={STUB}>
      <Harness {...props} onReachedChecklist={onReachedChecklist} />
    </CollectionStoreContext.Provider>,
  );
  return { onReachedChecklist };
}

const boxOf = (level: string) =>
  document.querySelector<HTMLElement>(`[data-level="${level}"] [role="combobox"]`);
const row = () => screen.getByRole("group", { name: "Sport, year, brand and set" });

/** happy-dom has no layout: give the row a width to scroll to. */
const SCROLL_WIDTH = 900;
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
function giveRowAWidth() {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("role") === "group" ? SCROLL_WIDTH : 0;
    },
  });
}

afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(HTMLElement.prototype, "scrollWidth", original);
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
});

describe("Cascade — a pick with rows beneath it goes on to the next column (NEO-781)", () => {
  it("a variant that opens a checklist and has parallels moves focus into the Parallels box, not to the checklist", async () => {
    const { onReachedChecklist } = renderCascade({ start: AT_TYPE });
    fireEvent.click(screen.getByRole("option", { name: /Pennant Flyers/ }));

    await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));
    expect(boxOf("sub")).not.toBeNull();
    expect(onReachedChecklist).not.toHaveBeenCalled();
  });

  it("a variant with no rows beneath it still goes on to the checklist", async () => {
    const { onReachedChecklist } = renderCascade({ start: AT_TYPE });
    fireEvent.click(screen.getByRole("option", { name: /Plain Insert/ }));

    await waitFor(() => expect(onReachedChecklist).toHaveBeenCalled());
    expect(boxOf("sub")).toBeNull();
  });
});

describe("Cascade — collector-facing rows show the Display Name (NEO-816)", () => {
  it("lists a row by its Display Name when one is set, the full name when not; the pick still goes by id", async () => {
    const real = COLUMNS["variant|vt1"];
    COLUMNS["variant|vt1"] = [
      item("v1", "variant", "Pennant Flyers Series One Collection", { variantId: "v1", displayName: "Pennant Flyers" }),
      item("v2", "variant", "Plain Insert", { variantId: "v2", hasChildren: false }),
    ];
    try {
      const { onReachedChecklist } = renderCascade({ start: AT_TYPE });
      expect(screen.queryByRole("option", { name: /Series One Collection/ })).toBeNull();
      expect(screen.getByRole("option", { name: /Pennant Flyers/ })).toBeTruthy();
      expect(screen.getByRole("option", { name: /Plain Insert/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("option", { name: /Pennant Flyers/ }));
      await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));
      expect(onReachedChecklist).not.toHaveBeenCalled();
    } finally {
      COLUMNS["variant|vt1"] = real;
    }
  });
});

describe("Cascade — inPanel (NEO-781)", () => {
  it("scrolls fully right and focuses the deepest column's box once the drill has loaded", async () => {
    giveRowAWidth();
    renderCascade({ start: AT_VARIANT, inPanel: true });

    await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));
    expect(boxOf("sub")).not.toBeNull();
    expect(row().scrollLeft).toBe(SCROLL_WIDTH);
  });

  it("falls back to the last summary card when the deepest column holds no box", async () => {
    giveRowAWidth();
    renderCascade({ start: { ...AT_VARIANT, sub: "sub1" }, inPanel: true });

    const lastCard = () => {
      const cards = row().querySelectorAll<HTMLElement>("[data-level] button");
      return cards[cards.length - 1];
    };
    await waitFor(() => expect(document.activeElement).toBe(lastCard()));
    expect(row().querySelector('[role="combobox"]')).toBeNull();
    expect(row().scrollLeft).toBe(SCROLL_WIDTH);
  });

  it("takes the focus only once: a later pick is not pulled back to the deepest box", async () => {
    giveRowAWidth();
    renderCascade({ start: AT_VARIANT, inPanel: true });
    await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));

    const sports = row().querySelector<HTMLElement>('[data-level="sport"] button');
    act(() => sports!.focus());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(document.activeElement).toBe(sports);
  });

  it("does not take the focus when the collector has already moved it elsewhere, and never pulls it back", async () => {
    giveRowAWidth();
    const elsewhere = document.createElement("button");
    elsewhere.textContent = "Elsewhere";
    document.body.appendChild(elsewhere);
    try {
      elsewhere.focus();
      renderCascade({ start: AT_VARIANT, inPanel: true });
      await waitFor(() => expect(row().scrollLeft).toBe(SCROLL_WIDTH));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("takes the focus from the toggle that opened the panel", async () => {
    giveRowAWidth();
    const toggle = document.createElement("button");
    toggle.textContent = "Toggle";
    document.body.appendChild(toggle);
    try {
      toggle.focus();
      renderCascade({ start: AT_VARIANT, inPanel: true });
      // The harness panel carries no id, so the toggle is not recognised by it; give it one.
      const panel = row().parentElement!;
      panel.id = "panel-under-test";
      toggle.setAttribute("aria-controls", "panel-under-test");
      await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));
    } finally {
      toggle.remove();
    }
  });

  it("without inPanel the row is not scrolled and the caret is not moved", async () => {
    giveRowAWidth();
    renderCascade({ start: AT_VARIANT });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(row().scrollLeft).toBe(0);
    expect(document.activeElement).not.toBe(boxOf("sub"));
  });
});

describe("Cascade — onStop (NEO-781)", () => {
  it("Enter on an empty box with nothing highlighted calls onStop", () => {
    const onStop = vi.fn();
    renderCascade({ start: AT_VARIANT, onStop });

    fireEvent.keyDown(boxOf("sub")!, { key: "Enter" });

    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe("Cascade — re-picking the row that is already selected (NEO-781)", () => {
  const cardOf = (level: string) => document.querySelector<HTMLElement>(`[data-level="${level}"] button`);

  it("with picks below it, cuts the drill to that row and opens the next column empty with the caret in its box", async () => {
    const onDrillSpy = vi.fn();
    renderCascade({ start: { ...AT_VARIANT, sub: "sub1" }, onDrillSpy });
    expect(cardOf("sub")?.textContent).toContain("Gold");

    fireEvent.click(cardOf("variant")!);
    fireEvent.click(await screen.findByRole("option", { name: /Pennant Flyers/ }));

    // The same row, a fresh pick: everything below it is cleared.
    expect(onDrillSpy).toHaveBeenCalledTimes(1);
    expect(onDrillSpy.mock.calls[0][0]).toMatchObject({ variant: "v1", sub: null });
    expect(cardOf("variant")?.textContent).toContain("Pennant Flyers");
    // Gold is no longer picked: the sub column is open and empty, nothing highlighted.
    await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));
    expect(document.querySelector('[data-level="sub"] button[aria-expanded="false"]')).toBeNull();
    expect(boxOf("sub")?.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("a row high in the drill clears every pick below it", async () => {
    const onDrillSpy = vi.fn();
    renderCascade({ start: { ...AT_VARIANT, sub: "sub1" }, onDrillSpy });

    fireEvent.click(cardOf("sport")!);
    fireEvent.click(await screen.findByRole("option", { name: /Baseball/ }));

    expect(onDrillSpy).toHaveBeenCalledTimes(1);
    expect(onDrillSpy.mock.calls[0][0]).toEqual({ ...EMPTY_DRILL, sport: "s1" });
    await waitFor(() => expect(document.activeElement).toBe(boxOf("year")));
    expect(document.querySelector('[data-level="set"]')).toBeNull();
  });

  it("with nothing picked below it, moves nothing: no new drill, and the caret moves on", async () => {
    const onDrillSpy = vi.fn();
    const { onReachedChecklist } = renderCascade({ start: AT_VARIANT, onDrillSpy });

    fireEvent.click(cardOf("variant")!);
    fireEvent.click(await screen.findByRole("option", { name: /Pennant Flyers/ }));

    expect(onDrillSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(boxOf("sub")));
    expect(onReachedChecklist).not.toHaveBeenCalled();
  });

  it("on a leaf, reports the checklist as a pick would, still without moving the drill", async () => {
    const onDrillSpy = vi.fn();
    const { onReachedChecklist } = renderCascade({ start: { ...AT_TYPE, variant: "v2" }, onDrillSpy });

    fireEvent.click(cardOf("variant")!);
    fireEvent.click(await screen.findByRole("option", { name: /Plain Insert/ }));

    expect(onDrillSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(onReachedChecklist).toHaveBeenCalled());
  });

  it("a set listed in the brand column with nothing below it moves nothing: no new drill", async () => {
    const onDrillSpy = vi.fn();
    renderCascade({
      start: { ...EMPTY_DRILL, sport: "s1", year: "y2", brand: "unk", set: "setL" },
      onDrillSpy,
    });

    fireEvent.click(cardOf("brand")!);
    fireEvent.click(await screen.findByRole("option", { name: /Loose Set/ }));

    expect(onDrillSpy).not.toHaveBeenCalled();
  });

  it("a set listed in the brand column with a pick below it cuts the drill to the set", async () => {
    const onDrillSpy = vi.fn();
    renderCascade({
      start: { ...EMPTY_DRILL, sport: "s1", year: "y2", brand: "unk", set: "setL", type: "vtL" },
      onDrillSpy,
    });

    fireEvent.click(cardOf("brand")!);
    fireEvent.click(await screen.findByRole("option", { name: /Loose Set/ }));

    expect(onDrillSpy).toHaveBeenCalledTimes(1);
    expect(onDrillSpy.mock.calls[0][0]).toEqual({ ...EMPTY_DRILL, sport: "s1", year: "y2", brand: "unk", set: "setL" });
  });

  it("a different row still moves the drill", async () => {
    const onDrillSpy = vi.fn();
    renderCascade({ start: AT_VARIANT, onDrillSpy });

    fireEvent.click(cardOf("variant")!);
    fireEvent.click(await screen.findByRole("option", { name: /Plain Insert/ }));

    expect(onDrillSpy).toHaveBeenCalledTimes(1);
    expect(onDrillSpy.mock.calls[0][0]).toMatchObject({ variant: "v2", sub: null });
  });
});
