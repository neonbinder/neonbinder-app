/**
 * NEO-773 — the unit-bearing numeric text control (Card Thickness, "pt").
 *
 * Jason: "change the thickness field to be an integer and just put "PT" next
 * to it ... requiring just a number will make it easier to enter."
 *
 * The control is pure props-in/props-out, so there is nothing to mock.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { EXPECTED_FEATURES } from "../../convex/features/expectedFeatures";
import { FeatureValueControl } from "./FeatureValueControl";

const thickness = EXPECTED_FEATURES.find((f) => f.key === "cardThickness")!;

function renderThickness(value: string, onSave = vi.fn().mockResolvedValue(null)) {
  render(
    <FeatureValueControl
      feat={thickness}
      value={value}
      compareBaseline={value}
      onSave={onSave}
      onEmptyCommit={() => onSave("")}
      ariaLabel="Value for Card Thickness"
      className="w-full"
    />,
  );
  return {
    onSave,
    input: screen.getByRole("textbox", { name: "Value for Card Thickness" }) as HTMLInputElement,
  };
}

describe("FeatureValueControl — unit-bearing numeric field", () => {
  it("shows a stored '20pt' as 20, with a numeric keyboard", () => {
    const { input } = renderThickness("20pt");
    expect(input.value).toBe("20");
    expect(input.type).toBe("text");
    expect(input.getAttribute("inputmode")).toBe("numeric");
  });

  it("shows unparseable stored text as it is", () => {
    const { input } = renderThickness("thick");
    expect(input.value).toBe("thick");
  });

  it("names the pt unit in the input's description, not its name", () => {
    const { input } = renderThickness("20");
    const ids = (input.getAttribute("aria-describedby") ?? "").split(" ");
    const described = ids.map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain("pt");
  });

  it("does not save a stored '20pt' against a typed 20", async () => {
    const { input, onSave } = renderThickness("20pt");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "20" } });
    fireEvent.blur(input);
    await Promise.resolve();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["35pt", "35 pt"])("saves a pasted '%s' as 35, and the box then shows 35", async (pasted) => {
    const { input, onSave } = renderThickness("20");
    fireEvent.focus(input);
    input.value = pasted;
    // Enter keeps focus in the field, so the box is rewritten by the save itself, not the echo.
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("35"));
    await waitFor(() => expect(input.value).toBe("35"));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("refuses 0 with the points sentence, marks the field invalid and does not save", async () => {
    const { input, onSave } = renderThickness("20");
    fireEvent.focus(input);
    input.value = "0";
    fireEvent.blur(input);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Card Thickness is a whole number of points, like 35.");
    expect(onSave).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const ids = (input.getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids).toContain(alert.id);
    // The accessible name does not change with the error.
    expect(screen.getByRole("textbox", { name: "Value for Card Thickness" })).toBe(input);
  });

  it("Escape on a refused value puts the saved value back and retires the error", async () => {
    const { input, onSave } = renderThickness("20pt");
    fireEvent.focus(input);
    input.value = "thick";
    fireEvent.blur(input);
    await screen.findByRole("alert");
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("20");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Escape with no error leaves what is typed alone", () => {
    const { input } = renderThickness("20");
    fireEvent.focus(input);
    input.value = "3";
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("3");
  });

  it("refuses decimals, negatives and words without calling onSave", async () => {
    const { input, onSave } = renderThickness("20");
    for (const bad of ["3.5", "-5", "thick"]) {
      fireEvent.focus(input);
      input.value = bad;
      fireEvent.blur(input);
      await screen.findByRole("alert");
    }
    expect(onSave).not.toHaveBeenCalled();
  });

  it("saves '35' as 35", async () => {
    const { input, onSave } = renderThickness("20");
    fireEvent.focus(input);
    input.value = "35";
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("35"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
