/**
 * NEO-724 (Jason, 2026-12-03: "Checked only when 0 pending") — the rail's marks on the two Reconcile
 * steps. A step is checked when it has rows (or a pass) AND the checklist sections its Pending list would hold
 * are all placed; Next goes past a checked step and stops at one that is not. Where the admin has
 * been (`passed`) never overrides a pending section.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SetUpPage from "./page";

const state = vi.hoisted(() => ({
  insertRows: [] as unknown[] | undefined,
  parallelRows: [] as unknown[] | undefined,
  pending: undefined as { inserts: number; parallels: number } | undefined,
  /** Every on-demand read of the pending count, in order. */
  reads: [] as string[],
  /** Set, a read fails with it. */
  readError: undefined as Error | undefined,
}));

// NEO-724: the pending count is read on demand through the client, never subscribed.
const convexClient = vi.hoisted(() => ({
  query: (ref: unknown) => {
    if (state.readError) return Promise.reject(state.readError);
    state.reads.push(getFunctionName(ref as never));
    return Promise.resolve(state.pending);
  },
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(ref as never)) {
      case "selectorOptions:getSelectorOptions":
        return (args as { parentId: string }).parentId === "insertType" ? state.insertRows : state.parallelRows;
      case "publishedChecklists:getForSet":
        return null;
      default:
        return undefined;
    }
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => convexClient,
}));
vi.mock("@/components/SetUp/SetUpCredentialsGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/SetUp/setUpApi", () => ({
  useFetchStatus: () => undefined,
  useFetchActions: () => ({ fetchLine: vi.fn(() => Promise.resolve()) }),
  useFetchDriverState: () => undefined,
  useStartFetch: () => vi.fn(() => Promise.resolve()),
  useSetUpJobStatuses: () => undefined,
  useSetUpEligibility: () => ({ eligible: true, hasRun: false }),
}));
vi.mock("./set-up-facts", () => ({
  useSetUpFacts: () => ({
    set: { _id: "set1" },
    ready: true,
    title: "Set up 2026 Chrome",
    setName: "Chrome",
    year: "2026",
    base: undefined,
    insertType: { _id: "insertType" },
    parallelType: { _id: "parallelType" },
    baseMapped: true,
    builderPath: "/catalog/set-builder?set=set1",
  }),
}));
vi.mock("./ChecklistStep", () => ({ default: () => null }));
vi.mock("./FetchStep", () => ({ default: () => null }));
vi.mock("./BaseStep", () => ({
  default: ({ go }: { go: { next: () => void } }) => (
    <button type="button" onClick={() => go.next()}>
      Press Next
    </button>
  ),
}));
vi.mock("./ReconcileStep", () => ({ default: ({ which }: { which: string }) => <h3>Reconcile {which} step</h3> }));
vi.mock("./GroupStep", () => ({ default: () => <h3>Group step</h3> }));
vi.mock("./AttributesStep", () => ({ default: () => null }));
vi.mock("./BuildStep", () => ({ default: () => null }));

const ROWS = [{ _id: "row1" }];

async function renderAtBase() {
  render(
    <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=base"]}>
      <SetUpPage />
    </MemoryRouter>,
  );
  await act(async () => {});
}

async function pressNextFromBase() {
  await renderAtBase();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Press Next" }));
  });
}

beforeEach(() => {
  cleanup();
  window.sessionStorage.clear();
  state.insertRows = ROWS;
  state.parallelRows = ROWS;
  state.pending = { inserts: 0, parallels: 0 };
  state.reads = [];
  state.readError = undefined;
});

describe("Set Up page, the Reconcile marks", () => {
  it("rows and nothing pending on either step: Next goes past both", async () => {
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Group step" })).toBeTruthy();
  });

  it("rows with sections pending: Next stops at Reconcile inserts", async () => {
    state.pending = { inserts: 2, parallels: 0 };
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("parallels with sections pending: Next goes past the inserts and stops at Reconcile parallels", async () => {
    state.pending = { inserts: 0, parallels: 1 };
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile parallels step" })).toBeTruthy();
  });

  it("a step the admin already passed, with sections still pending, is not checked", async () => {
    window.sessionStorage.setItem("nb.setUp.passed.set1", JSON.stringify(["inserts", "parallels"]));
    state.pending = { inserts: 3, parallels: 0 };
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("a step the admin already passed with nothing pending stays checked, rows or not", async () => {
    window.sessionStorage.setItem("nb.setUp.passed.set1", JSON.stringify(["inserts", "parallels"]));
    state.insertRows = [];
    state.parallelRows = [];
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Group step" })).toBeTruthy();
  });

  it("no rows and not passed: not checked, though nothing is pending", async () => {
    state.insertRows = [];
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("the pending count not answered: not checked", async () => {
    state.pending = undefined;
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("the pending read failing: not checked (fails closed)", async () => {
    state.readError = new Error("offline");
    await pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("reads the count when the wizard opens, and again on a step change", async () => {
    await renderAtBase();
    expect(state.reads).toEqual(["setReconciliation:reconcilePending"]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Press Next" }));
    });
    // Next's own read (before it picks its target), then the new step's.
    expect(state.reads.length).toBe(3);
  });

  it("Next uses a count read at press time, not the one from when the step opened", async () => {
    state.pending = { inserts: 2, parallels: 0 };
    await renderAtBase();
    // The step's own save finished since: nothing is pending any more.
    state.pending = { inserts: 0, parallels: 0 };
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Press Next" }));
    });
    expect(screen.getByRole("heading", { name: "Group step" })).toBeTruthy();
  });
});
