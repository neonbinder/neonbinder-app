/**
 * NEO-681 — the Attributes step: Build it opens the Build step at once (that
 * step starts the queue, `setUp.go`), once however often it is pressed, and
 * writes each row's offered Total Cards first; the footer holds Build it while
 * the attributes drawer is open.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import AttributesStep from "./AttributesStep";

const hoisted = vi.hoisted(() => ({
  gridProps: [] as Array<Record<string, unknown>>,
  setEditing: undefined as undefined | ((editing: boolean) => void),
  jobs: undefined as undefined | Array<{ status: string }>,
}));

vi.mock("@/components/SetUp/setUpApi", () => ({
  useSetUpJobStatuses: () => hoisted.jobs,
}));

vi.mock("@/components/SetUp/AttributesGrid", () => ({
  default: (props: { onEditingChange: (editing: boolean) => void }) => {
    hoisted.gridProps.push(props);
    hoisted.setEditing = props.onEditingChange;
    return <div>grid</div>;
  },
}));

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
const id = (s: string) => s as Id<"selectorOptions">;
const facts = { base: { _id: id("base") }, insertType: { _id: id("ins") }, parallelType: undefined } as never;

function renderStep() {
  return render(<AttributesStep setId={id("set1")} facts={facts} go={go} />);
}

beforeEach(() => {
  hoisted.gridProps = [];
  hoisted.jobs = [];
  go.next.mockClear();
});

describe("Attributes step", () => {
  it("gives the grid the set's variant types", () => {
    renderStep();
    expect(hoisted.gridProps.at(-1)).toMatchObject({ setId: "set1", baseId: "base", insertTypeId: "ins", parallelTypeId: undefined });
  });

  it("Build it opens the Build step at once", () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("a second press (Enter held, a double click) does not open the Build step twice", () => {
    renderStep();
    const button = screen.getByRole("button", { name: "Build it" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("writes each row's offered Total Cards on Build it, not on Next", () => {
    const fill = vi.fn();
    renderStep();
    const props = hoisted.gridProps.at(-1) as { suggestTotals?: boolean; fillTotalsRef: { current: (() => void) | null } };
    expect(props.suggestTotals).toBe(true);
    props.fillTotalsRef.current = fill;
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(fill).toHaveBeenCalledTimes(1);
    expect(fill.mock.invocationCallOrder[0]).toBeLessThan(go.next.mock.invocationCallOrder[0]);
  });

  it("holds Build it while the attributes drawer is open", async () => {
    renderStep();
    hoisted.setEditing?.(true);
    expect(await screen.findByText("Close the attributes first.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(go.next).not.toHaveBeenCalled();
  });

  it("reads Next, and only goes on, once the build has finished", () => {
    hoisted.jobs = [{ status: "built" }, { status: "built" }];
    renderStep();
    expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("still reads Build it while any job is unbuilt", () => {
    hoisted.jobs = [{ status: "built" }, { status: "building" }];
    renderStep();
    expect(screen.getByRole("button", { name: "Build it" })).toBeTruthy();
  });
});
