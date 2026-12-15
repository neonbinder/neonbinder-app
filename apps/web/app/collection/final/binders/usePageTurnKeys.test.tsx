import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { usePageTurnKeys } from "./BinderDesk";

/**
 * NEO-829 — PageUp / PageDown turn the pages from the page body or from inside the binder. `fromBody: false` is the
 * profile's embedded binder, where those keys scroll the page, so they count only from inside it.
 */

function Harness({ onTurn, fromBody, active = true }: { onTurn: (delta: -1 | 1) => void; fromBody?: boolean; active?: boolean }) {
  const root = createRef<HTMLDivElement>();
  usePageTurnKeys(active, root, onTurn, fromBody);
  return (
    <>
      <button type="button">outside</button>
      <input aria-label="field" />
      <div ref={root}>
        <button type="button">inside</button>
        <input aria-label="inner field" />
      </div>
    </>
  );
}

describe("usePageTurnKeys", () => {
  test("by default PageDown and PageUp from the page body turn the page", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} />);
    fireEvent.keyDown(document.body, { key: "PageDown" });
    fireEvent.keyDown(document.body, { key: "PageUp" });
    expect(onTurn.mock.calls).toEqual([[1], [-1]]);
  });

  test("by default a key from inside the root turns the page and a key from another control does not", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "inside" }), { key: "PageDown" });
    expect(onTurn).toHaveBeenCalledExactlyOnceWith(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "outside" }), { key: "PageDown" });
    expect(onTurn).toHaveBeenCalledTimes(1);
  });

  test("with fromBody false, PageDown from the body does nothing and is left to scroll the page", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} fromBody={false} />);
    const notCancelled = fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(onTurn).not.toHaveBeenCalled();
    expect(notCancelled).toBe(true);
  });

  test("with fromBody false, PageDown and PageUp from inside the root turn the page and are cancelled", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} fromBody={false} />);
    const inside = screen.getByRole("button", { name: "inside" });
    const notCancelled = fireEvent.keyDown(inside, { key: "PageDown" });
    fireEvent.keyDown(inside, { key: "PageUp" });
    expect(onTurn.mock.calls).toEqual([[1], [-1]]);
    expect(notCancelled).toBe(false);
  });

  test("with fromBody false, a key from outside the root does nothing", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} fromBody={false} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "outside" }), { key: "PageDown" });
    expect(onTurn).not.toHaveBeenCalled();
  });

  test.each([false, true])("a field never turns the page (fromBody %s)", (fromBody) => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} fromBody={fromBody} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "inner field" }), { key: "PageDown" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "field" }), { key: "PageDown" });
    expect(onTurn).not.toHaveBeenCalled();
  });

  test("an inactive hook turns nothing", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} active={false} />);
    fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(onTurn).not.toHaveBeenCalled();
  });

  test("other keys are ignored", () => {
    const onTurn = vi.fn();
    render(<Harness onTurn={onTurn} />);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onTurn).not.toHaveBeenCalled();
  });
});
