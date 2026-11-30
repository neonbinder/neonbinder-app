/**
 * NEO-681 — Close on the Base form moves on only when the Base is mapped.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import BaseStep from "./BaseStep";

const hoisted = vi.hoisted(() => ({ askAgain: vi.fn() }));

vi.mock("@/components/SetUp/footer-host", () => ({ StepFooter: () => null }));
vi.mock("@/components/SetSelector/BaseMappingForm", () => ({
  default: ({ onClose }: { onClose: (reason: "mapped" | "dismissed") => void }) => (
    <div>
      <button type="button" onClick={() => onClose("dismissed")}>
        Form close
      </button>
      <button type="button" onClick={() => onClose("mapped")}>
        Form mapped
      </button>
    </div>
  ),
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const setId = "set1" as Id<"selectorOptions">;
const driver = { askAgain: hoisted.askAgain } as never;
const facts = (baseMapped: boolean) => ({ base: { _id: "base1" }, baseMapped }) as never;

beforeEach(() => {
  go.next.mockClear();
  hoisted.askAgain.mockClear();
});

describe("Base step Close", () => {
  it("stays when nothing is mapped", () => {
    render(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />);
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).not.toHaveBeenCalled();
    expect(hoisted.askAgain).not.toHaveBeenCalled();
  });

  it("goes on once a Base is mapped, asking the wizard's fetch driver for the Base's lines", () => {
    render(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />);
    fireEvent.click(screen.getByRole("button", { name: "Form mapped" }));
    expect(hoisted.askAgain).toHaveBeenCalledTimes(1);
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("goes on from a re-map that is closed, because the Base is already mapped", () => {
    render(<BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />);
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("shows the mapping form for an already-mapped Base, not a summary", () => {
    render(<BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />);
    expect(screen.getByRole("button", { name: "Form close" })).toBeTruthy();
    expect(screen.queryByText("Base is mapped.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Re-map Base" })).toBeNull();
  });
});
