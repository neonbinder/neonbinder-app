/**
 * NEO-781 — a column that opens on nothing rests on nothing, and Enter on an
 * empty box with nothing highlighted is the collector's "stay where I am",
 * handed to the caller through `onEnterEmpty`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import StaticColumn from "./StaticColumn";

const ITEMS = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];

function column(props: { selectedId?: string | null; onEnterEmpty?: () => void; onSelect?: (id: string) => void }) {
  return render(
    <StaticColumn
      title="Things"
      items={ITEMS}
      selectedId={props.selectedId ?? null}
      onSelect={props.onSelect ?? vi.fn()}
      expanded={true}
      setExpanded={vi.fn()}
      selectedColor="bg-pink-100"
      onEnterEmpty={props.onEnterEmpty}
    />,
  );
}

const box = () => screen.getByRole("combobox") as HTMLInputElement;
const highlightedText = () => {
  const id = box().getAttribute("aria-activedescendant");
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
};

afterEach(cleanup);

describe("StaticColumn — nothing highlighted on open (NEO-781)", () => {
  it("highlights nothing when there is no selection, and Down lands on the first row", () => {
    column({});
    expect(highlightedText()).toBeNull();

    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(highlightedText()).toBe("Alpha");
  });

  it("rests on the selected row when it is listed", () => {
    column({ selectedId: "b" });
    expect(highlightedText()).toBe("Beta");
  });

  it("highlights nothing when the selection is not listed", () => {
    column({ selectedId: "gone" });
    expect(highlightedText()).toBeNull();
  });

  it("typing highlights the top match", () => {
    column({});
    fireEvent.change(box(), { target: { value: "be" } });
    expect(highlightedText()).toBe("Beta");
  });
});

describe("StaticColumn — Enter on an empty box (NEO-781)", () => {
  it("calls onEnterEmpty and consumes the key when the filter is empty and nothing is highlighted", () => {
    const onEnterEmpty = vi.fn();
    const onSelect = vi.fn();
    column({ onEnterEmpty, onSelect });

    const notPrevented = fireEvent.keyDown(box(), { key: "Enter", cancelable: true });

    expect(onEnterEmpty).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(notPrevented).toBe(false);
  });

  it("does nothing without onEnterEmpty, and does not consume the key", () => {
    const onSelect = vi.fn();
    column({ onSelect });

    const notPrevented = fireEvent.keyDown(box(), { key: "Enter", cancelable: true });

    expect(onSelect).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
  });

  it("selects the highlighted row instead of calling onEnterEmpty", () => {
    const onEnterEmpty = vi.fn();
    const onSelect = vi.fn();
    column({ onEnterEmpty, onSelect });
    fireEvent.keyDown(box(), { key: "ArrowDown" });

    fireEvent.keyDown(box(), { key: "Enter" });

    expect(onSelect).toHaveBeenCalledWith("a");
    expect(onEnterEmpty).not.toHaveBeenCalled();
  });

  it("selects the selected row on open rather than calling onEnterEmpty", () => {
    const onEnterEmpty = vi.fn();
    const onSelect = vi.fn();
    column({ selectedId: "b", onEnterEmpty, onSelect });

    fireEvent.keyDown(box(), { key: "Enter" });

    expect(onSelect).toHaveBeenCalledWith("b");
    expect(onEnterEmpty).not.toHaveBeenCalled();
  });

  it("does not call onEnterEmpty when a filter matches nothing", () => {
    const onEnterEmpty = vi.fn();
    column({ onEnterEmpty });
    fireEvent.change(box(), { target: { value: "zzz" } });

    fireEvent.keyDown(box(), { key: "Enter" });

    expect(onEnterEmpty).not.toHaveBeenCalled();
  });

  it("does not call onEnterEmpty when a filter has a top match (that row is taken)", () => {
    const onEnterEmpty = vi.fn();
    const onSelect = vi.fn();
    column({ onEnterEmpty, onSelect });
    fireEvent.change(box(), { target: { value: "al" } });

    fireEvent.keyDown(box(), { key: "Enter" });

    expect(onSelect).toHaveBeenCalledWith("a");
    expect(onEnterEmpty).not.toHaveBeenCalled();
  });
});
