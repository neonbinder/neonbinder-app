import { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCrossingFocus } from "./useCrossingFocus";

/**
 * NEO-815 (D2) — a box crossing the big-box line while it is open swaps its desk, and the keyboard that was in the old
 * desk goes to the held row's toggle in the big desk, else to the box heading.
 */

afterEach(cleanup);

/** The small desk is one tile in Row 3; the big desk is a group per row in `rows`, each with a toggle. */
function Page({ big, built, rows }: { big: boolean; built: boolean; rows: number[] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const crossing = useCrossingFocus({ big, built, rootRef, headingRef });
  return (
    <div>
      <h1 ref={headingRef} tabIndex={-1}>
        Show box
      </h1>
      <button>Search the box</button>
      <div ref={rootRef} onFocus={crossing.onFocus} onBlur={crossing.onBlur}>
        {big ? (
          rows.map((n) => (
            <div key={n} role="group" aria-label={`Row ${n}, 1,000 cards`}>
              <button aria-expanded="false">Spread row {n}</button>
            </div>
          ))
        ) : (
          <div role="group" aria-label="Row 3, 40 cards">
            <button>A tile in row 3</button>
          </div>
        )}
      </div>
    </div>
  );
}

const draw = (big: boolean, built: boolean, rows = [1, 2, 3, 4, 5]) => <Page big={big} built={built} rows={rows} />;

describe("crossing the big-box line with the keyboard in the desk", () => {
  it("moves focus to the toggle of the row that held it", () => {
    const { rerender } = render(draw(false, false));
    act(() => screen.getByRole("button", { name: "A tile in row 3" }).focus());
    rerender(draw(true, true));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Spread row 3" }));
  });

  it("moves focus to the heading when the big desk has no toggle for that row and its counts are built", () => {
    const { rerender } = render(draw(false, false));
    act(() => screen.getByRole("button", { name: "A tile in row 3" }).focus());
    rerender(draw(true, true, [1, 2, 4]));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Show box" }));
  });

  it("waits for a toggle that is not drawn yet while the counts are still building, then takes it", () => {
    const { rerender } = render(draw(false, false));
    act(() => screen.getByRole("button", { name: "A tile in row 3" }).focus());
    rerender(draw(true, false, []));
    expect(document.activeElement).not.toBe(screen.getByRole("heading", { name: "Show box" }));
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    rerender(draw(true, false, [1, 2, 3]));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Spread row 3" }));
  });

  it("leaves a keyboard that was elsewhere on the page alone", () => {
    const { rerender } = render(draw(false, false));
    act(() => screen.getByRole("button", { name: "A tile in row 3" }).focus());
    const search = screen.getByRole("button", { name: "Search the box" });
    // The tile lets go with no next target (the hook keeps what it held), then the keyboard lands outside the desk.
    act(() => screen.getByRole("button", { name: "A tile in row 3" }).blur());
    act(() => search.focus());
    rerender(draw(true, true));
    expect(document.activeElement).toBe(search);
  });

  it("does nothing when the keyboard was never in the desk", () => {
    const { rerender } = render(draw(false, false));
    rerender(draw(true, true));
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
  });

  it("crossing back down moves nothing, and a later crossing starts from a clean slate", () => {
    const { rerender } = render(draw(false, false));
    act(() => screen.getByRole("button", { name: "A tile in row 3" }).focus());
    rerender(draw(true, true));
    const toggle = screen.getByRole("button", { name: "Spread row 3" });
    expect(document.activeElement).toBe(toggle);
    rerender(draw(false, true));
    // The old desk is back and nobody pressed in it: nothing moves focus to it.
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "A tile in row 3" }));
    rerender(draw(true, true));
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Spread row 3" }));
  });
});
