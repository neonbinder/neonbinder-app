/**
 * NEO-712 — OverflowTextarea: the characters past the limit are pink behind a
 * transparent textarea, through an inert mirror that wraps and scrolls as the
 * field does. happy-dom runs no layout or CSS, so alignment is pinned by the
 * classes and attributes that make it hold, and verified by eye in the browser.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OverflowTextarea } from "./OverflowTextarea";

afterEach(cleanup);

const mirrorOf = (c: HTMLElement) => c.querySelector("[data-overflow-mirror]") as HTMLElement;

describe("OverflowTextarea", () => {
  it("marks exactly the characters after the limit, in the mirror and nowhere else", () => {
    const { container } = render(<OverflowTextarea aria-label="t" value="abcdefghij" limit={8} onChange={() => {}} />);
    const mirror = mirrorOf(container);
    expect(mirror.getAttribute("data-head")).toBe("abcdefgh");
    expect(mirror.querySelectorAll("mark")).toHaveLength(1);
    expect(mirror.querySelector("mark")?.textContent).toBe("ij");
    expect(mirror.textContent).toBe("ij");
    expect(mirror.querySelector("mark")?.className).toContain("bg-neon-pink");
  });

  it("marks nothing at or under the limit", () => {
    const { container } = render(<OverflowTextarea aria-label="t" value="abcdefgh" limit={8} onChange={() => {}} />);
    expect(mirrorOf(container).querySelector("mark")).toBeNull();
    expect(mirrorOf(container).getAttribute("data-head")).toBe("abcdefgh");
  });

  it("the mirror is inert paint: hidden from assistive tech, no pointer, no selection", () => {
    const { container } = render(<OverflowTextarea aria-label="t" value="abcdefghij" limit={8} onChange={() => {}} />);
    const mirror = mirrorOf(container);
    expect(mirror.getAttribute("aria-hidden")).toBe("true");
    for (const cls of ["pointer-events-none", "select-none", "absolute", "inset-0"]) expect(mirror.className).toContain(cls);
    // The mirror's own text is clear: only the mark's background shows.
    expect(mirror.className).toContain("text-transparent");
  });

  it("the mirror is hidden in forced-colors mode, where the real text would otherwise show twice", () => {
    const { container } = render(<OverflowTextarea aria-label="t" value="abcdefghij" limit={8} onChange={() => {}} />);
    expect(mirrorOf(container).className).toContain("forced-colors:hidden");
  });

  it("the mark is a lighter pink when the field is held (disabled or aria-disabled), over the neutral well", () => {
    const markOf = (extra: Record<string, unknown>) => {
      const { container, unmount } = render(
        <OverflowTextarea aria-label="t" value="abcdefghij" limit={8} onChange={() => {}} {...extra} />,
      );
      const cls = container.querySelector("mark")!.className;
      unmount();
      return cls;
    };
    expect(markOf({})).toContain("bg-neon-pink/50");
    expect(markOf({ disabled: true })).toContain("bg-neon-pink/40");
    expect(markOf({ "aria-disabled": true })).toContain("bg-neon-pink/40");
    expect(markOf({ "aria-disabled": true })).not.toContain("bg-neon-pink/50");
  });

  it("the mirror copies what moves text: border, padding, size, wrapping", () => {
    const { container } = render(<OverflowTextarea aria-label="t" value="x" limit={8} onChange={() => {}} />);
    const mirror = mirrorOf(container).className.split(/\s+/);
    const field = container.querySelector("textarea")!.className.split(/\s+/);
    for (const cls of ["p-1.5", "text-sm"]) {
      expect(mirror).toContain(cls);
      expect(field).toContain(cls);
    }
    // The field has Textarea's own 1px border; the mirror has the same width, clear.
    expect(field).toContain("border");
    expect(mirror).toContain("border");
    expect(mirror).toContain("border-transparent");
    for (const cls of ["whitespace-pre-wrap", "wrap-anywhere"]) expect(mirror).toContain(cls);
    expect(field).toContain("wrap-anywhere");
  });

  it("the textarea is see-through, keeps its own outline and carries what the caller passes", () => {
    const ref = createRef<HTMLTextAreaElement>();
    const { container } = render(
      <OverflowTextarea ref={ref} aria-label="Card title" aria-invalid rows={2} value="abc" limit={8} onChange={() => {}} />,
    );
    const field = container.querySelector("textarea")!;
    expect(ref.current).toBe(field);
    expect(field.className).toContain("bg-transparent!");
    expect(field.className).toContain("border-field-rule");
    expect(field.className).toContain("focus-outline");
    expect(field.className).toContain("[field-sizing:content]");
    expect(field.className).not.toContain("data-[over=true]");
    expect(field.getAttribute("aria-label")).toBe("Card title");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.hasAttribute("data-over")).toBe(false);
  });

  it("the well and its held look sit on the wrapper, since the field is see-through", () => {
    const { container } = render(<OverflowTextarea aria-label="t" value="abc" limit={8} onChange={() => {}} />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain("bg-field");
    expect(wrapper.className).toContain("has-[textarea[aria-disabled=true]]:bg-button-neutral");
    expect(wrapper.className).toContain("has-[textarea:disabled]:bg-button-neutral");
  });

  it("scrolling the field scrolls the mirror with it, and the caller's onScroll still runs", () => {
    const onScroll = vi.fn();
    const { container } = render(
      <OverflowTextarea aria-label="t" value="abcdefghij" limit={8} onChange={() => {}} onScroll={onScroll} />,
    );
    const field = container.querySelector("textarea")!;
    field.scrollTop = 24;
    fireEvent.scroll(field);
    expect(mirrorOf(container).scrollTop).toBe(24);
    expect(onScroll).toHaveBeenCalledTimes(1);
  });
});
