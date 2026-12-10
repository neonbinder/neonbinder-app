/**
 * NEO-714 — the Checklist step offers Skip while no checklist is stored (a set
 * with no published checklist relies on the marketplaces), and Next stays held.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import ChecklistStep from "./ChecklistStep";

const hoisted = vi.hoisted(() => ({ stored: null as unknown }));

vi.mock("convex/react", () => ({ useQuery: () => hoisted.stored }));
vi.mock("@/convex/_generated/api", () => ({
  api: { publishedChecklists: { getForSet: "getForSet" } },
}));
vi.mock("@/components/SetSelector/PublishedChecklistPanel", () => ({ default: () => null }));
vi.mock("@/components/SetUp/footer-host", () => ({
  StepFooter: ({
    nextLabel,
    onNext,
    held,
    reason,
    skip,
  }: {
    nextLabel: string;
    onNext: () => void;
    held?: boolean;
    reason?: string;
    skip?: { label?: string; onSkip: () => void };
  }) => (
    <footer>
      {held && reason && <p>{reason}</p>}
      {skip && (
        <button type="button" onClick={skip.onSkip}>
          {skip.label ?? "Skip"}
        </button>
      )}
      <button type="button" aria-disabled={held || undefined} onClick={() => !held && onNext()}>
        {nextLabel}
      </button>
    </footer>
  ),
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const setId = "set1" as Id<"selectorOptions">;
const facts = { setName: "Now", year: "2024" } as never;

beforeEach(() => {
  go.next.mockClear();
});

describe("Checklist step Skip", () => {
  it("offers Skip right before Next with no checklist, moves on, and holds Next with no reason line", () => {
    hoisted.stored = null;
    render(<ChecklistStep setId={setId} facts={facts} go={go} />);
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual(["Skip", "Next"]);
    expect(screen.queryByText("Add your checklist to go on.")).toBeNull();
    const next = screen.getByRole("button", { name: "Next" });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    expect(go.next).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("has no Skip once a checklist is stored, and Next goes on", () => {
    hoisted.stored = { checklistId: "c1" };
    render(<ChecklistStep setId={setId} facts={facts} go={go} />);
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("does not flash Skip while the checklist is still loading", () => {
    hoisted.stored = undefined;
    render(<ChecklistStep setId={setId} facts={facts} go={go} />);
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
  });

  it("on a run that links the set's own cards, has nothing to upload or skip: Next goes straight on (NEO-779)", () => {
    hoisted.stored = null;
    render(<ChecklistStep setId={setId} facts={facts} go={go} linking />);
    expect(screen.getByRole("heading", { name: "Checklist" })).toBeTruthy();
    expect(screen.getByText("Uses this set's cards")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    const next = screen.getByRole("button", { name: "Next" });
    expect(next.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(next);
    expect(go.next).toHaveBeenCalledTimes(1);
  });
});
