/**
 * NEO-710 — "Print run": a blue tile that says what the set says and what the
 * card says, with one action, "Use /N", that writes the card and nothing else.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: { tidyCards: { usePrintRun: "usePrintRun" } },
}));
const mockUsePrintRun = vi.fn();
vi.mock("convex/react", () => ({
  useMutation: (ref: string) => (ref === "usePrintRun" ? mockUsePrintRun : vi.fn()),
}));

import { AnsweredProvider } from "../answered";
import PrintRunTile from "./PrintRunTile";
import type { TidyAttention, TidyRow, TidyTileProps } from "../tile-types";

const row = { _id: "card-1", cardNumber: "7", cardName: "x" } as unknown as TidyRow;

const withItem = (card: number[], set = 99): TidyAttention =>
  ({ level: "check", items: [{ level: "check", kind: "printRun", set, card }] }) as TidyAttention;
const none: TidyAttention = { level: "none", items: [] };

function renderTile(attention: TidyAttention, onAnswered: (message?: string) => void = () => {}) {
  const props: TidyTileProps = {
    row,
    context: undefined,
    attention,
    leafId: "leaf-1" as never,
    sportId: undefined,
    leafCards: [row],
    setName: "Set",
  };
  return render(
    <AnsweredProvider value={onAnswered}>
      <PrintRunTile {...props} />
    </AnsweredProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUsePrintRun.mockResolvedValue(null);
});

describe("PrintRunTile", () => {
  it("renders nothing without a printRun item", () => {
    const { container } = renderTile(none);
    expect(container.textContent).toBe("");
  });

  it("is a blue check that says both runs", () => {
    renderTile(withItem([50]));
    const tile = screen.getByRole("group", { name: "Print run" });
    expect(tile.getAttribute("data-tidy-level")).toBe("check");
    expect(screen.getByText("The set says /99. This card says /50.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use /99" })).toBeTruthy();
  });

  it("names every run the card carries once", () => {
    renderTile(withItem([50, 75]));
    expect(screen.getByText("The set says /99. This card says /50 and /75.")).toBeTruthy();
  });

  it("Use /99 writes the card with only its id, then hands focus on", async () => {
    const onAnswered = vi.fn();
    renderTile(withItem([50]), onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use /99" })));
    expect(mockUsePrintRun).toHaveBeenCalledTimes(1);
    expect(mockUsePrintRun).toHaveBeenCalledWith({ cardId: "card-1" });
    expect(onAnswered).toHaveBeenCalledWith("Print run set to /99.");
  });

  it("is a plain button, so Tab reaches it and Enter or Space press it", () => {
    renderTile(withItem([50]));
    const button = screen.getByRole("button", { name: "Use /99" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("tabindex")).not.toBe("-1");
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
  });

  it("shows the refusal in an alert and does not hand focus on", async () => {
    mockUsePrintRun.mockRejectedValue(Object.assign(new Error("Server Error"), { data: "This row has no Print run to use." }));
    const onAnswered = vi.fn();
    renderTile(withItem([50]), onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use /99" })));
    expect(screen.getByRole("alert").textContent).toBe("This row has no Print run to use.");
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("a second press while one is in flight writes once", async () => {
    let release: (v: null) => void = () => {};
    mockUsePrintRun.mockReturnValue(new Promise((r) => (release = r)));
    renderTile(withItem([50]));
    const button = screen.getByRole("button", { name: "Use /99" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mockUsePrintRun).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await act(async () => release(null));
  });
});
