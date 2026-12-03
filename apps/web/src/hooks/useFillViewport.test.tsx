/**
 * `useFillViewport` (NEO-724): the card is at least as tall as the room from its top to the bottom
 * of the screen, measured from the top of the document, and measured again when the page's height
 * or the window changes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { useFillViewport } from "./useFillViewport";

function Card() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useFillViewport(el);
  return <section ref={setEl} aria-label="Card" />;
}

describe("useFillViewport", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sets min-height to the screen less the card's top, follows the page, and clears on unmount", () => {
    let top = 120;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => ({ top }) as DOMRect);
    const observers: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const { unmount } = render(<Card />);
    const card = screen.getByRole("region", { name: "Card" });
    expect(card.style.minHeight).toBe("calc(100dvh - 120px)");

    // A line above the card wraps: the page's height changes and the card's top moves down.
    top = 152.6;
    act(() => observers.forEach((cb) => cb()));
    expect(card.style.minHeight).toBe("calc(100dvh - 152px)");

    // Scrolling moves the rect but not the document offset the hook measures.
    vi.stubGlobal("scrollY", 40);
    top = 112.6;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(card.style.minHeight).toBe("calc(100dvh - 152px)");

    unmount();
    expect(card.style.minHeight).toBe("");
  });

  it("takes off what sits below the card (the page's bottom padding, a spacer), read with the card a screen tall", () => {
    // The document is 1,400px tall with the card a screen tall and ends 24px below the card's bottom edge.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ top: 120, bottom: 1376 }) as DOMRect,
    );
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(1400);
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    render(<Card />);
    expect(screen.getByRole("region", { name: "Card" }).style.minHeight).toBe("calc(100dvh - 120px - 24px)");
  });
});
