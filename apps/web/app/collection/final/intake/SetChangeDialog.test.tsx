/**
 * NEO-795 — the question a set change asks while scans are matched but not
 * saved: what it says, which button holds focus, and which callback each
 * way out calls.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SetChangeDialog, { setChangeBody } from "./SetChangeDialog";

afterEach(cleanup);

const show = () => {
  const handlers = { onKeep: vi.fn(), onAgain: vi.fn(), onCancel: vi.fn() };
  render(<SetChangeDialog count={2} fromTitle="1988 Topps Base" toTitle="1989 Topps Base" {...handlers} />);
  return handlers;
};

describe("SetChangeDialog", () => {
  it("is named for the set being switched to", () => {
    show();
    expect(screen.getByRole("dialog", { name: "Switch to 1989 Topps Base?" })).toBeTruthy();
  });

  it("says how many cards are matched in the old set, singular and plural", () => {
    expect(setChangeBody(1, "A")).toBe("1 card matched in A isn't saved yet.");
    expect(setChangeBody(3, "A")).toBe("3 cards matched in A aren't saved yet.");
    show();
    expect(screen.getByText("2 cards matched in 1988 Topps Base aren't saved yet.")).toBeTruthy();
  });

  it("opens with focus on Cancel, so a stray Enter backs out", () => {
    show();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("Keep my matches calls only onKeep", () => {
    const h = show();
    fireEvent.click(screen.getByRole("button", { name: "Keep my matches" }));
    expect(h.onKeep).toHaveBeenCalledTimes(1);
    expect(h.onAgain).not.toHaveBeenCalled();
    expect(h.onCancel).not.toHaveBeenCalled();
  });

  it("Match them again calls only onAgain", () => {
    const h = show();
    fireEvent.click(screen.getByRole("button", { name: "Match them again" }));
    expect(h.onAgain).toHaveBeenCalledTimes(1);
    expect(h.onKeep).not.toHaveBeenCalled();
    expect(h.onCancel).not.toHaveBeenCalled();
  });

  it("Cancel and Escape both call onCancel and nothing else", () => {
    const h = show();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(h.onCancel).toHaveBeenCalledTimes(2);
    expect(h.onKeep).not.toHaveBeenCalled();
    expect(h.onAgain).not.toHaveBeenCalled();
  });
});
