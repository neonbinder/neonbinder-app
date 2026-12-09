import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import DemoReport from "./DemoReport";

/** NEO-759 — the demo's Report: sends nothing, flips to "Reported to our crew", and focus follows it. */
afterEach(cleanup);

describe("DemoReport", () => {
  it("flips to a status line and moves focus onto it when pressed", () => {
    render(<DemoReport setLabel="1993 Topps Finest Base" marketplace="BuySportsCards" />);
    const button = screen.getByRole("button", { name: "Report to our crew about 1993 Topps Finest Base on BuySportsCards" });
    button.focus();
    fireEvent.click(button);
    expect(screen.queryByRole("button")).toBeNull();
    const line = screen.getByRole("status");
    expect(line.textContent).toBe("Reported to our crew about 1993 Topps Finest Base on BuySportsCards");
    expect(line.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(line);
  });

  it("takes no focus on first draw", () => {
    render(<DemoReport setLabel="1993 Topps Finest Base" marketplace="BuySportsCards" />);
    expect(document.activeElement).toBe(document.body);
  });
});
