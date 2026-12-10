/**
 * NEO-681 (Jason: "brand new sets only") — the wizard checks the set when it
 * opens. A set that already has cards and no run shows the refusal and the way
 * back instead of the steps; a set with a run under way keeps working.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SetUpPage from "./page";

const state = vi.hoisted(() => ({
  eligibility: undefined as { eligible: boolean; hasRun: boolean; linking?: boolean } | undefined,
  jobs: undefined as Array<{ status: string }> | undefined,
  status: undefined as unknown,
  fetchOptions: vi.fn(() => Promise.resolve()),
  fetchLine: vi.fn((_cacheId: string) => Promise.resolve()),
}));

vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ({ query: vi.fn() }),
}));
vi.mock("@/components/SetUp/SetUpCredentialsGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/SetUp/setUpApi", () => ({
  useFetchStatus: () => state.status,
  useFetchActions: () => ({ fetchOptions: state.fetchOptions, fetchLine: state.fetchLine }),
  useSetUpJobStatuses: () => state.jobs,
  useSetUpEligibility: () => state.eligibility,
}));
vi.mock("./set-up-facts", () => ({
  useSetUpFacts: () => ({
    set: { _id: "set1" },
    ready: true,
    title: "Set up 2026 Chrome",
    setName: "Chrome",
    year: "2026",
    base: undefined,
    insertType: undefined,
    parallelType: undefined,
    baseMapped: false,
    builderPath: "/admin/set-builder?set=set1",
  }),
}));
vi.mock("./ChecklistStep", () => ({
  default: ({ linking }: { linking?: boolean }) => <h2>{linking ? "Checklist step (linking)" : "Checklist step"}</h2>,
}));
vi.mock("./FetchStep", () => ({ default: () => null }));
vi.mock("./BaseStep", () => ({ default: () => null }));
vi.mock("./ReconcileStep", () => ({ default: () => null }));
vi.mock("./GroupStep", () => ({ default: () => null }));
vi.mock("./AttributesStep", () => ({ default: () => null }));
vi.mock("./BuildStep", () => ({ default: () => null }));

const NOTHING_TO_SET_UP = "Nothing to set up here: this set's cards are already linked wherever they can be.";

function renderWizard() {
  return render(
    <MemoryRouter initialEntries={["/admin/set-builder/set-up?set=set1"]}>
      <SetUpPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  state.eligibility = undefined;
  state.jobs = undefined;
  state.status = undefined;
  state.fetchOptions.mockClear();
  state.fetchLine.mockClear();
});

describe("Set Up page, brand new sets only", () => {
  it("waits for the set's eligibility before drawing anything", () => {
    renderWizard();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "Set up 2026 Chrome" })).toBeNull();
  });

  it("shows the refusal and the way back for a set with cards and no run, and no steps", () => {
    state.eligibility = { eligible: false, hasRun: false };
    renderWizard();
    expect(screen.getByText(NOTHING_TO_SET_UP)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the Set Builder" }).getAttribute("href")).toBe("/admin/set-builder");
    expect(screen.queryByRole("navigation", { name: "Set up steps" })).toBeNull();
  });

  it("opens the steps for a brand-new set", () => {
    state.eligibility = { eligible: true, hasRun: false };
    renderWizard();
    expect(screen.getByRole("heading", { level: 2, name: "Set up 2026 Chrome" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
  });

  it("keeps a set with a run under way working, though it now has cards", () => {
    state.eligibility = { eligible: false, hasRun: true };
    renderWizard();
    expect(screen.getByRole("heading", { level: 2, name: "Set up 2026 Chrome" })).toBeTruthy();
    expect(screen.queryByText(NOTHING_TO_SET_UP)).toBeNull();
  });
});

describe("Set Up page, a set with cards to link (NEO-779)", () => {
  const railItem = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });

  it("opens the steps on an eligible set that has cards, with the Checklist step skipped and told so", () => {
    state.eligibility = { eligible: true, hasRun: false, linking: true };
    renderWizard();
    expect(screen.getByRole("heading", { level: 2, name: "Set up 2026 Chrome" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Checklist step (linking)" })).toBeTruthy();
    expect(railItem("Checklist").textContent).toBe("Checklist, skippedUses this set's cards");
    expect(state.fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("does not skip the Checklist step on a brand-new set", () => {
    state.eligibility = { eligible: true, hasRun: false, linking: false };
    renderWizard();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
    expect(railItem("Checklist").textContent).toBe("Checklist, not done");
  });

  it("keeps a finished run's Build unchecked while the set is eligible, and checked once it is not", () => {
    state.jobs = [{ status: "built" }, { status: "skipped" }];
    state.eligibility = { eligible: true, hasRun: true, linking: true };
    const { unmount } = renderWizard();
    expect(railItem("Build").textContent).toBe("Build, not done");
    unmount();
    state.eligibility = { eligible: false, hasRun: true, linking: true };
    renderWizard();
    expect(railItem("Build").textContent).toBe("Build, done");
  });
});

describe("Set Up page, the marketplace fetch starts when the wizard opens (NEO-691)", () => {
  it("asks the marketplaces for their lists while the Checklist step is showing, once", () => {
    state.eligibility = { eligible: true, hasRun: false };
    const { rerender } = renderWizard();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
    expect(state.fetchOptions).toHaveBeenCalledTimes(1);
    rerender(
      <MemoryRouter initialEntries={["/admin/set-builder/set-up?set=set1"]}>
        <SetUpPage />
      </MemoryRouter>,
    );
    expect(state.fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("keeps a set with a run under way fetching", () => {
    state.eligibility = { eligible: false, hasRun: true };
    renderWizard();
    expect(state.fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("asks nothing before the set's eligibility is known, or for a set that cannot be set up", () => {
    renderWizard();
    expect(state.fetchOptions).not.toHaveBeenCalled();
    cleanup();
    state.eligibility = { eligible: false, hasRun: false };
    renderWizard();
    expect(state.fetchOptions).not.toHaveBeenCalled();
  });

  it("asks for a waiting checklist line while the Checklist step is showing, with no Next pressed", async () => {
    state.eligibility = { eligible: true, hasRun: false };
    state.status = { lines: [{ cacheId: "line1", kind: "checklist", status: "waiting" }] };
    renderWizard();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
    await waitFor(() => expect(state.fetchLine).toHaveBeenCalledWith("line1"));
    expect(state.fetchLine).toHaveBeenCalledTimes(1);
  });
});
