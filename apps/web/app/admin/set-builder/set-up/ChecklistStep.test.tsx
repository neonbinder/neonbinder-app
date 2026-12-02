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
    children,
  }: {
    nextLabel: string;
    onNext: () => void;
    held?: boolean;
    reason?: string;
    children?: React.ReactNode;
  }) => (
    <footer>
      {children}
      {held && <p>{reason}</p>}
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
  it("offers Skip with no checklist, moves on, and leaves Next held for the same reason", () => {
    hoisted.stored = null;
    render(<ChecklistStep setId={setId} facts={facts} go={go} />);
    expect(screen.getByText("Add your checklist to go on.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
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
});
