/**
 * NEO-681 (Jason: "brand new sets only") — the wizard checks the set when it
 * opens. A set that already has cards and no run shows the refusal and the way
 * back instead of the steps; a set with a run under way keeps working.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SetUpPage from "./page";

const state = vi.hoisted(() => ({
  eligibility: undefined as { eligible: boolean; hasRun: boolean; linking?: boolean } | undefined,
  jobs: undefined as Array<{ status: string }> | undefined,
  status: undefined as unknown,
  /** `setUpFetch.start`, which the server's fetch driver answers (NEO-940); the tab asks no marketplace itself. */
  start: vi.fn((_options?: unknown) => Promise.resolve()),
  fetchLine: vi.fn((_cacheId: string) => Promise.resolve()),
  /** The driver's state on the run. */
  driver: { listsState: "done", asks: 0, settledAsk: 0, retrying: false } as {
    listsState: string;
    asks: number;
    settledAsk: number;
    retrying: boolean;
  },
  base: undefined as { _id: string } | undefined,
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
  useFetchActions: () => ({ fetchLine: state.fetchLine }),
  useFetchDriverState: (_setId: string, enabled: boolean) => (enabled ? state.driver : undefined),
  useStartFetch: () => state.start,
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
    base: state.base,
    insertType: undefined,
    parallelType: undefined,
    baseMapped: false,
    builderPath: "/catalog/set-builder?set=set1",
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
vi.mock("./BuildStep", () => ({
  default: ({ fetchSettled, onRelink }: { fetchSettled: boolean; onRelink: () => void }) => (
    <button onClick={onRelink}>{fetchSettled ? "Build it" : "Link remaining cards"}</button>
  ),
}));

const NOTHING_TO_SET_UP = "Nothing to set up here: this set's cards are already linked wherever they can be.";

function renderWizard() {
  return render(
    <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1"]}>
      <SetUpPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  state.eligibility = undefined;
  state.jobs = undefined;
  state.status = undefined;
  state.base = undefined;
  state.start.mockReset();
  state.start.mockImplementation(() => Promise.resolve());
  state.fetchLine.mockClear();
  state.driver = { listsState: "done", asks: 0, settledAsk: 0, retrying: false };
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
    expect(screen.getByRole("link", { name: "Back to the Set Builder" }).getAttribute("href")).toBe("/catalog/set-builder");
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
    expect(railItem("Checklist, skipped").textContent).toContain("Uses this set's cards");
    expect(state.start).toHaveBeenCalledTimes(1);
  });

  it("does not skip the Checklist step on a brand-new set", () => {
    state.eligibility = { eligible: true, hasRun: false, linking: false };
    renderWizard();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
    expect(railItem("Checklist, not done")).toBeTruthy();
  });

  it("keeps a finished run's Build unchecked while the set is eligible, and checked once it is not", () => {
    state.jobs = [{ status: "built" }, { status: "skipped" }];
    state.eligibility = { eligible: true, hasRun: true, linking: true };
    const { unmount } = renderWizard();
    expect(railItem("Build, not done")).toBeTruthy();
    unmount();
    state.eligibility = { eligible: false, hasRun: true, linking: true };
    renderWizard();
    expect(railItem("Build, done")).toBeTruthy();
  });
});

describe("Set Up page, the marketplace fetch starts when the wizard opens (NEO-691)", () => {
  it("asks the marketplaces for their lists while the Checklist step is showing, once", () => {
    state.eligibility = { eligible: true, hasRun: false };
    const { rerender } = renderWizard();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
    expect(state.start).toHaveBeenCalledTimes(1);
    rerender(
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1"]}>
        <SetUpPage />
      </MemoryRouter>,
    );
    expect(state.start).toHaveBeenCalledTimes(1);
  });

  it("keeps a set with a run under way fetching", () => {
    state.eligibility = { eligible: false, hasRun: true };
    renderWizard();
    expect(state.start).toHaveBeenCalledTimes(1);
  });

  it("asks nothing before the set's eligibility is known, or for a set that cannot be set up", () => {
    renderWizard();
    expect(state.start).not.toHaveBeenCalled();
    cleanup();
    state.eligibility = { eligible: false, hasRun: false };
    renderWizard();
    expect(state.start).not.toHaveBeenCalled();
  });

  it("asks the server's driver to fetch while the Checklist step is showing, and asks no line itself", async () => {
    state.eligibility = { eligible: true, hasRun: false };
    state.status = { lines: [{ cacheId: "line1", kind: "checklist", status: "waiting" }] };
    renderWizard();
    expect(screen.getByRole("heading", { name: "Checklist step" })).toBeTruthy();
    await act(async () => {});
    expect(state.start).toHaveBeenCalledTimes(1);
    expect(state.fetchLine).not.toHaveBeenCalled();
  });
});

describe("Set Up page, Build after a finished run (NEO-779)", () => {
  const BUILD = "/catalog/set-builder/set-up?set=set1&step=build";
  const FETCH = "/catalog/set-builder/set-up?set=set1&step=fetch";
  function Forward() {
    const navigate = useNavigate();
    return <button onClick={() => void navigate(1)}>Go to Build</button>;
  }

  beforeEach(() => {
    state.eligibility = { eligible: true, hasRun: true, linking: true };
    state.jobs = [{ status: "built" }, { status: "skipped" }];
  });

  it("a reload on Build asks once on open, and once that has answered reads Build it (no lines: Nothing to fetch)", async () => {
    render(
      <MemoryRouter initialEntries={[BUILD]}>
        <SetUpPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Build it" })).toBeTruthy();
    expect(state.start).toHaveBeenCalledTimes(1);
  });

  it("the door path (open at Fetch, let it settle, go on to Build) reads Build it", async () => {
    render(
      <MemoryRouter initialEntries={[FETCH, BUILD]} initialIndex={0}>
        <SetUpPage />
        <Forward />
      </MemoryRouter>,
    );
    await waitFor(() => expect(state.start).toHaveBeenCalledTimes(1));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Go to Build" }));
    expect(await screen.findByRole("button", { name: "Build it" })).toBeTruthy();
  });

  it("while the ask is still out, Build still reads Link remaining cards", async () => {
    let answer: () => void = () => undefined;
    state.start.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    render(
      <MemoryRouter initialEntries={[BUILD]}>
        <SetUpPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Link remaining cards" })).toBeTruthy();
    await act(async () => answer());
    expect(await screen.findByRole("button", { name: "Build it" })).toBeTruthy();
  });

  it("a run seen to finish while the wizard is open needs a newer ask: Link remaining cards, and pressing it asks again", async () => {
    state.jobs = [{ status: "building" }];
    const view = render(
      <MemoryRouter initialEntries={[BUILD]}>
        <SetUpPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(state.start).toHaveBeenCalledTimes(1));
    await act(async () => {});
    state.jobs = [{ status: "built" }];
    view.rerender(
      <MemoryRouter initialEntries={[BUILD]}>
        <SetUpPage />
      </MemoryRouter>,
    );
    const button = await screen.findByRole("button", { name: "Link remaining cards" });
    fireEvent.click(button);
    await waitFor(() => expect(state.start).toHaveBeenCalledTimes(2));
    expect(state.start).toHaveBeenLastCalledWith({ listsOnly: true });
  });
});

describe("Set Up page, a set with no Base (NEO-791)", () => {
  const railItem = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });

  it("marks the Base step skipped and says it is not in this set", () => {
    state.eligibility = { eligible: true, hasRun: false, linking: false };
    renderWizard();
    expect(railItem("Map Base, skipped").textContent).toContain("Not in this set");
  });

  it("does not skip the Base step on a set that has one", () => {
    state.base = { _id: "base1" };
    state.eligibility = { eligible: true, hasRun: false, linking: false };
    renderWizard();
    expect(railItem("Map Base, not done")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Map Base, skipped/ })).toBeNull();
  });
});
