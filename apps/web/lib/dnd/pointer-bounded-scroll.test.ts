import { describe, expect, it } from "vitest";
import { canPaneAutoScroll, dragPointerX } from "./pointer-bounded-scroll";

const left = { left: 0, right: 400 };

describe("canPaneAutoScroll", () => {
  it("scrolls while the pointer is horizontally inside the pane", () => {
    expect(canPaneAutoScroll(left, 200, false)).toBe(true);
    expect(canPaneAutoScroll(left, 0, false)).toBe(true);
    expect(canPaneAutoScroll(left, 400, false)).toBe(true);
  });

  it("holds still while the pointer is over the other pane", () => {
    expect(canPaneAutoScroll(left, 401, false)).toBe(false);
    expect(canPaneAutoScroll(left, -1, false)).toBe(false);
  });

  it("always lets the page scroller scroll", () => {
    expect(canPaneAutoScroll(left, 900, true)).toBe(true);
  });

  it("leaves a drag with no pointer (keyboard) at dnd-kit's default", () => {
    expect(canPaneAutoScroll(left, null, false)).toBe(true);
  });
});

describe("dragPointerX", () => {
  it("is null with no starting event", () => {
    expect(dragPointerX(null, { x: 5, y: 5 })).toBeNull();
  });
});
