/**
 * NEO-681 — the Attributes step: Build it starts the queue (`setUp.go`) and
 * only then opens the Build step; the server's own refusal is shown; the
 * footer holds Build it while the attributes drawer is open.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import AttributesStep from "./AttributesStep";

const hoisted = vi.hoisted(() => ({
  start: vi.fn(async () => undefined),
  gridProps: [] as Array<Record<string, unknown>>,
  setEditing: undefined as undefined | ((editing: boolean) => void),
  jobs: undefined as undefined | Array<{ status: string }>,
}));

vi.mock("@/components/SetUp/setUpApi", () => ({
  useStartBuild: () => hoisted.start,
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
  hoisted.start.mockReset();
  hoisted.start.mockResolvedValue(undefined);
  hoisted.gridProps = [];
  hoisted.jobs = [];
  go.next.mockClear();
});

describe("Attributes step", () => {
  it("gives the grid the set's variant types", () => {
    renderStep();
    expect(hoisted.gridProps.at(-1)).toMatchObject({ setId: "set1", baseId: "base", insertTypeId: "ins", parallelTypeId: undefined });
  });

  it("Build it starts the queue, then opens the Build step", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    await waitFor(() => expect(go.next).toHaveBeenCalledTimes(1));
    expect(hoisted.start).toHaveBeenCalledTimes(1);
    expect(hoisted.start.mock.invocationCallOrder[0]).toBeLessThan(go.next.mock.invocationCallOrder[0]);
  });

  it("stays here with the server's sentence when the build cannot start", async () => {
    hoisted.start.mockRejectedValueOnce(new ConvexError("Set Up is for a set with no cards yet."));
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Set Up is for a set with no cards yet.");
    // A refusal is pink, in the error role.
    expect(alert.className).toContain("text-neon-pink-text");
    expect(go.next).not.toHaveBeenCalled();
  });

  it("says the build didn't start when the failure has no sentence of its own", async () => {
    hoisted.start.mockRejectedValueOnce(new Error("network"));
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The build didn't start. Press Build it to try again.");
  });

  it("holds Build it while the attributes drawer is open", async () => {
    renderStep();
    hoisted.setEditing?.(true);
    expect(await screen.findByText("Close the attributes first.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(hoisted.start).not.toHaveBeenCalled();
  });

  it("reads Next, and only goes on, once the build has finished", () => {
    hoisted.jobs = [{ status: "built" }, { status: "built" }];
    renderStep();
    expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(go.next).toHaveBeenCalledTimes(1);
    expect(hoisted.start).not.toHaveBeenCalled();
  });

  it("still reads Build it while any job is unbuilt", () => {
    hoisted.jobs = [{ status: "built" }, { status: "building" }];
    renderStep();
    expect(screen.getByRole("button", { name: "Build it" })).toBeTruthy();
  });
});
