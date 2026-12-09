import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import BoxSortToggle from "./BoxSortToggle";
import type { Container } from "../data/types";

/**
 * NEO-765 — a box's "Sort by set": shows the new state at once, ignores
 * presses while the write is out, and puts itself back when the write is refused.
 */

const BOX: Container = { id: "box1", kind: "box", name: "Show box", count: null };

function draw(onChange: (on: boolean) => Promise<unknown>, box: Container = BOX) {
  render(
    <Theme>
      <BoxSortToggle box={box} onChange={onChange} />
    </Theme>,
  );
}
const toggle = () => screen.getByRole("checkbox", { name: "Sort by set" }) as HTMLInputElement;
const flush = () => act(async () => {});

afterEach(cleanup);

describe("a box's Sort by set", () => {
  it("reads off for a box with no setting, and on for a sorted one", () => {
    draw(vi.fn(async () => {}));
    expect(toggle().checked).toBe(false);
    cleanup();
    draw(vi.fn(async () => {}), { ...BOX, sortBySet: true });
    expect(toggle().checked).toBe(true);
  });

  it("shows the new state at once, while the write is still out", () => {
    const onChange = vi.fn(() => new Promise<void>(() => {}));
    draw(onChange);
    fireEvent.click(toggle());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(toggle().checked).toBe(true);
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
  });

  it("ignores a second press while the first is still saving", () => {
    const onChange = vi.fn(() => new Promise<void>(() => {}));
    draw(onChange);
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(toggle().checked).toBe(true);
  });

  it("takes presses again once the write lands", async () => {
    let resolve!: () => void;
    const onChange = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    draw(onChange);
    fireEvent.click(toggle());
    await act(async () => resolve());
    expect(toggle().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(toggle());
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("puts the checkbox back when the write is refused", async () => {
    let reject!: (e: Error) => void;
    const onChange = vi.fn(() => new Promise<void>((_, r) => (reject = r)));
    draw(onChange);
    fireEvent.click(toggle());
    expect(toggle().checked).toBe(true);
    await act(async () => reject(new Error("refused")));
    await flush();
    expect(toggle().checked).toBe(false);
    expect(toggle().getAttribute("aria-disabled")).toBeNull();
  });
});
