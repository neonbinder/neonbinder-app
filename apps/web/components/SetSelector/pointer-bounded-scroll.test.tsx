import { describe, expect, it } from "vitest";
import {
  dragPointerX,
  isDocumentScroller,
} from "../../lib/dnd/pointer-bounded-scroll";

// Lives here because the lib/ vitest project has no DOM; covers the event-dependent cases of lib/dnd/pointer-bounded-scroll.ts (NEO-685).
describe("dragPointerX with real events", () => {
  it("adds the drag's delta to a mouse activator's x", () => {
    const e = new MouseEvent("mousedown", { clientX: 120, clientY: 30 });
    expect(dragPointerX(e, { x: 80, y: 5 })).toBe(200);
  });

  it("follows the delta left of the start", () => {
    const e = new MouseEvent("mousedown", { clientX: 120, clientY: 30 });
    expect(dragPointerX(e, { x: -150, y: 0 })).toBe(-30);
  });

  it("is null for a keyboard activator, so dnd-kit's defaults apply", () => {
    const e = new KeyboardEvent("keydown", { key: " " });
    expect(dragPointerX(e, { x: 80, y: 5 })).toBeNull();
  });
});

describe("isDocumentScroller", () => {
  it("is true for the page's scrollers and false for a pane", () => {
    expect(isDocumentScroller(document.documentElement)).toBe(true);
    expect(isDocumentScroller(document.body)).toBe(true);
    expect(isDocumentScroller(document.createElement("div"))).toBe(false);
  });
});
