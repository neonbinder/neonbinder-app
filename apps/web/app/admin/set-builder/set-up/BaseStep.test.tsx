/**
 * NEO-681 — Close on the Base form moves on only when the Base is mapped.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import BaseStep from "./BaseStep";

const hoisted = vi.hoisted(() => ({ askAgain: vi.fn(), mounts: 0 }));

vi.mock("@/components/SetUp/footer-host", () => ({ StepFooter: () => null }));
vi.mock("@/components/SetSelector/BaseMappingForm", () => ({
  default: function MockForm({
    onClose,
    mode,
  }: {
    onClose: (reason: "mapped" | "dismissed") => void;
    mode: string;
  }) {
    // One id per mount, so a test can tell a remount from a re-render.
    const [instance] = useState(() => ++hoisted.mounts);
    return (
      <div data-testid="form" data-mode={mode} data-instance={instance}>
        <button type="button" onClick={() => onClose("dismissed")}>
          Form close
        </button>
        <button type="button" onClick={() => onClose("mapped")}>
          Form mapped
        </button>
      </div>
    );
  },
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const setId = "set1" as Id<"selectorOptions">;
const driver = { askAgain: hoisted.askAgain } as never;
const facts = (baseMapped: boolean) =>
  ({ base: { _id: "base1" }, baseMapped }) as never;

beforeEach(() => {
  go.next.mockClear();
  hoisted.askAgain.mockClear();
  hoisted.mounts = 0;
});

describe("Base step Close", () => {
  it("stays when nothing is mapped", () => {
    render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).not.toHaveBeenCalled();
    expect(hoisted.askAgain).not.toHaveBeenCalled();
  });

  it("goes on once a Base is mapped, asking the wizard's fetch driver for the Base's lines", () => {
    render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Form mapped" }));
    expect(hoisted.askAgain).toHaveBeenCalledTimes(1);
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("goes on from a re-map that is closed, because the Base is already mapped", () => {
    render(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("shows the mapping form for an already-mapped Base, not a summary", () => {
    render(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    expect(screen.getByRole("button", { name: "Form close" })).toBeTruthy();
    expect(screen.getByTestId("form").getAttribute("data-mode")).toBe("remap");
    expect(screen.queryByText("Base is mapped.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Re-map Base" })).toBeNull();
  });

  it("opens the form in initial mode when the Base is not mapped yet", () => {
    render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    expect(screen.getByTestId("form").getAttribute("data-mode")).toBe(
      "initial",
    );
  });

  it("keeps initial mode and the same form when the pick flips the Base to mapped", () => {
    const { rerender } = render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    const before = screen.getByTestId("form").getAttribute("data-instance");
    rerender(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    const form = screen.getByTestId("form");
    expect(form.getAttribute("data-mode")).toBe("initial");
    expect(form.getAttribute("data-instance")).toBe(before);
  });

  it("keeps remap mode and the same form when the Base turns unmapped", () => {
    const { rerender } = render(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    const before = screen.getByTestId("form").getAttribute("data-instance");
    rerender(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    const form = screen.getByTestId("form");
    expect(form.getAttribute("data-mode")).toBe("remap");
    expect(form.getAttribute("data-instance")).toBe(before);
  });
});
