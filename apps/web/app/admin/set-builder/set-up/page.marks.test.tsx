/**
 * NEO-724 (Jason, 2026-12-03: "Checked only when 0 pending") — the rail's marks on the two Reconcile
 * steps. A step is checked when it has rows (or a pass) AND the checklist sections its Pending list would hold
 * are all placed; Next goes past a checked step and stops at one that is not. Where the admin has
 * been (`passed`) never overrides a pending section.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SetUpPage from "./page";

const state = vi.hoisted(() => ({
  insertRows: [] as unknown[] | undefined,
  parallelRows: [] as unknown[] | undefined,
  pending: undefined as { inserts: number; parallels: number } | undefined,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(ref as never)) {
      case "selectorOptions:getSelectorOptions":
        return (args as { parentId: string }).parentId === "insertType" ? state.insertRows : state.parallelRows;
      case "setReconciliation:reconcilePending":
        return state.pending;
      case "publishedChecklists:getForSet":
        return null;
      default:
        return undefined;
    }
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ({ query: vi.fn() }),
}));
vi.mock("@/components/SetUp/SetUpCredentialsGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/SetUp/setUpApi", () => ({
  useFetchStatus: () => undefined,
  useFetchActions: () => ({ fetchOptions: vi.fn(() => Promise.resolve()), fetchLine: vi.fn(() => Promise.resolve()) }),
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
    builderPath: "/admin/set-builder?set=set1",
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

function pressNextFromBase() {
  render(
    <MemoryRouter initialEntries={["/admin/set-builder/set-up?set=set1&step=base"]}>
      <SetUpPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Press Next" }));
}

beforeEach(() => {
  cleanup();
  window.sessionStorage.clear();
  state.insertRows = ROWS;
  state.parallelRows = ROWS;
  state.pending = { inserts: 0, parallels: 0 };
});

describe("Set Up page, the Reconcile marks", () => {
  it("rows and nothing pending on either step: Next goes past both", () => {
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Group step" })).toBeTruthy();
  });

  it("rows with sections pending: Next stops at Reconcile inserts", () => {
    state.pending = { inserts: 2, parallels: 0 };
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("parallels with sections pending: Next goes past the inserts and stops at Reconcile parallels", () => {
    state.pending = { inserts: 0, parallels: 1 };
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile parallels step" })).toBeTruthy();
  });

  it("a step the admin already passed, with sections still pending, is not checked", () => {
    window.sessionStorage.setItem("nb.setUp.passed.set1", JSON.stringify(["inserts", "parallels"]));
    state.pending = { inserts: 3, parallels: 0 };
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("a step the admin already passed with nothing pending stays checked, rows or not", () => {
    window.sessionStorage.setItem("nb.setUp.passed.set1", JSON.stringify(["inserts", "parallels"]));
    state.insertRows = [];
    state.parallelRows = [];
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Group step" })).toBeTruthy();
  });

  it("no rows and not passed: not checked, though nothing is pending", () => {
    state.insertRows = [];
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });

  it("the pending count still loading: not checked", () => {
    state.pending = undefined;
    pressNextFromBase();
    expect(screen.getByRole("heading", { name: "Reconcile inserts step" })).toBeTruthy();
  });
});
