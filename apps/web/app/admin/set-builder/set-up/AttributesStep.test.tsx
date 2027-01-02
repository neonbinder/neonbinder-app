/**
 * NEO-681 — the Attributes step: Build it opens the Build step at once (that
 * step starts the queue, `setUp.go`), once however often it is pressed, and
 * asks the server to write each row's offered Total Cards (`setUpTotals.fillOfferedTotals`,
 * NEO-940); the footer holds Build it while the attributes drawer is open.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import AttributesStep from "./AttributesStep";

const hoisted = vi.hoisted(() => ({
  gridProps: [] as Array<Record<string, unknown>>,
  setEditing: undefined as undefined | ((editing: boolean) => void),
  jobs: undefined as undefined | Array<{ status: string }>,
  mutations: [] as Array<{ name: string; args: unknown }>,
  fillResult: undefined as undefined | Promise<unknown>,
  order: [] as string[],
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  return {
    useMutation: (ref: Parameters<typeof nameOf>[0]) => (args: unknown) => {
      hoisted.mutations.push({ name: nameOf(ref), args });
      hoisted.order.push("fill");
      return hoisted.fillResult ?? Promise.resolve({ offered: 0 });
    },
  };
});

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
const otherTypes = [{ _id: id("mail") }];
const facts = { base: { _id: id("base") }, insertType: { _id: id("ins") }, parallelType: undefined, otherTypes } as never;

function renderStep() {
  return render(<AttributesStep setId={id("set1")} facts={facts} go={go} />);
}

beforeEach(() => {
  hoisted.gridProps = [];
  hoisted.jobs = [];
  hoisted.mutations = [];
  hoisted.fillResult = undefined;
  hoisted.order = [];
  go.next.mockReset();
  go.next.mockImplementation(() => void hoisted.order.push("next"));
});

describe("Attributes step", () => {
  it("gives the grid the set's variant types", () => {
    renderStep();
    expect(hoisted.gridProps.at(-1)).toMatchObject({ setId: "set1", baseId: "base", insertTypeId: "ins", parallelTypeId: undefined, otherTypes });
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

  it("asks the server to fill each row's offered Total Cards on Build it, before the Build step opens", () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(hoisted.mutations).toEqual([
      { name: getFunctionName(api.setUpTotals.fillOfferedTotals), args: { setId: "set1" } },
    ]);
    expect(hoisted.order).toEqual(["fill", "next"]);
  });

  it("gives the grid no totals to offer or fill: the server does it", () => {
    renderStep();
    expect(hoisted.gridProps.at(-1)).not.toHaveProperty("suggestTotals");
    expect(hoisted.gridProps.at(-1)).not.toHaveProperty("fillTotalsRef");
  });

  it("a fill that fails changes nothing: the Build step still opens and nothing is thrown", async () => {
    hoisted.fillResult = Promise.reject(new Error("no"));
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    await Promise.resolve();
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("does not fill on Next, once the build has finished", () => {
    hoisted.jobs = [{ status: "built" }];
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(hoisted.mutations).toEqual([]);
    expect(go.next).toHaveBeenCalledTimes(1);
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
