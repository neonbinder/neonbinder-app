/**
 * NEO-831 — Profile → Settings → Price stickers: the minimum price to print a QR.
 *
 *   - the saved amount shows in dollars (90 cents until the dealer picks one);
 *   - Enter saves the typed dollars as cents and says so; blur saves nothing;
 *   - a "Save minimum" button shows while the draft is unsaved (the iPhone decimal pad has no Return);
 *   - a negative or non-amount draft is refused in the field and never sent;
 *   - Escape puts the saved amount back; a failed save says the old one is back.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let current: number | null | undefined = 90;
const save = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: () => current,
  useMutation: () => save,
}));

import MinimumPrintPriceSection, {
  centsFromDollars,
  MIN_PRINT_PRICE_LABEL,
  MIN_PRINT_PRICE_NEGATIVE,
  MIN_PRINT_PRICE_NOT_AMOUNT,
  MIN_PRINT_PRICE_NOT_SAVED,
  MIN_PRINT_PRICE_SAVE,
  MIN_PRINT_PRICE_SAVED,
} from "./MinimumPrintPriceSection";

const field = () => screen.getByRole("textbox", { name: MIN_PRINT_PRICE_LABEL }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const enter = async () => {
  await act(async () => {
    fireEvent.keyDown(field(), { key: "Enter" });
  });
};

beforeEach(() => {
  current = 90;
  save.mockReset();
  save.mockResolvedValue(null);
});

describe("centsFromDollars", () => {
  it("reads dollars as whole cents", () => {
    expect(centsFromDollars("0.90")).toEqual({ ok: true, cents: 90 });
    expect(centsFromDollars(" $1.5 ")).toEqual({ ok: true, cents: 150 });
    expect(centsFromDollars(".25")).toEqual({ ok: true, cents: 25 });
    expect(centsFromDollars("0")).toEqual({ ok: true, cents: 0 });
    expect(centsFromDollars("2")).toEqual({ ok: true, cents: 200 });
  });

  it("refuses a negative amount, and anything that is not dollars and cents", () => {
    expect(centsFromDollars("-1")).toEqual({ ok: false, reason: MIN_PRINT_PRICE_NEGATIVE });
    expect(centsFromDollars("-0.50")).toEqual({ ok: false, reason: MIN_PRINT_PRICE_NEGATIVE });
    for (const bad of ["", "abc", "1.234", "1,5", "1e3"]) {
      expect(centsFromDollars(bad), bad).toEqual({ ok: false, reason: MIN_PRINT_PRICE_NOT_AMOUNT });
    }
  });
});

describe("Settings → Price stickers", () => {
  it("shows the saved minimum in dollars under its own heading", () => {
    render(<MinimumPrintPriceSection />);
    expect(screen.getByRole("heading", { level: 2, name: "Price stickers" })).toBeTruthy();
    expect(field().value).toBe("0.90");
  });

  it("shows nothing to type while it loads", () => {
    current = undefined;
    render(<MinimumPrintPriceSection />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Loading your minimum…")).toBeTruthy();
  });

  it("Enter saves the typed dollars as cents and says so; blur saves nothing", async () => {
    render(<MinimumPrintPriceSection />);
    type("1.25");
    fireEvent.blur(field());
    expect(save).not.toHaveBeenCalled();
    await enter();
    expect(save).toHaveBeenCalledWith({ cents: 125 });
    expect(screen.getByRole("status").textContent).toBe(MIN_PRINT_PRICE_SAVED);
  });

  it("shows Save minimum only while the draft is unsaved, and it saves and returns focus to the field", async () => {
    render(<MinimumPrintPriceSection />);
    expect(screen.queryByRole("button", { name: MIN_PRINT_PRICE_SAVE })).toBeNull();
    type("1.25");
    const button = screen.getByRole("button", { name: MIN_PRINT_PRICE_SAVE });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(save).toHaveBeenCalledWith({ cents: 125 });
    expect(screen.getByRole("status").textContent).toBe(MIN_PRINT_PRICE_SAVED);
    expect(screen.queryByRole("button", { name: MIN_PRINT_PRICE_SAVE })).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("refuses a negative amount in the field and never sends it", async () => {
    render(<MinimumPrintPriceSection />);
    type("-1");
    await enter();
    // The field's own line, and the live region that says it (the field's line is not live).
    const lines = screen.getAllByText(MIN_PRINT_PRICE_NEGATIVE);
    expect(lines).toHaveLength(2);
    expect(lines.filter((el) => el.getAttribute("aria-live") === "assertive")).toHaveLength(1);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(save).not.toHaveBeenCalled();
  });

  it("has no always-on description under the heading", () => {
    render(<MinimumPrintPriceSection />);
    expect(screen.queryByText(/A batch print leaves out/)).toBeNull();
  });

  it("Escape puts the saved amount back", () => {
    render(<MinimumPrintPriceSection />);
    type("5");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("0.90");
  });

  it("says the old minimum is back when a save fails", async () => {
    save.mockRejectedValue(new Error("nope"));
    render(<MinimumPrintPriceSection />);
    type("2");
    await enter();
    expect(screen.getByRole("alert").textContent).toBe(MIN_PRINT_PRICE_NOT_SAVED);
    expect(field().value).toBe("0.90");
  });
});
