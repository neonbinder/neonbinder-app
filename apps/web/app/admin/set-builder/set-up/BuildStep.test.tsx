/**
 * NEO-681 — the Build step on the queue: one row per job, each with its own
 * button that opens the real dialog right there (Match Cards, Tidy Up) or
 * builds again (Try again); a parallel says what it waits on; the headline and
 * the tab line follow the queue; the footer's Done is held until everything is
 * built; with no run the step offers Build it.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpJobView } from "@/components/SetUp/setUpApi";
import BuildStep from "./BuildStep";

const job = (over: Omit<Partial<SetUpJobView>, "leafId"> & { name: string; leafId: string }): SetUpJobView =>
  ({
    jobId: `job-${over.leafId}` as Id<"setUpJobs">,
    level: "insert",
    kind: "checklist",
    status: "built",
    attempts: 1,
    ...over,
    leafId: over.leafId as Id<"selectorOptions">,
  }) as SetUpJobView;

const hoisted = vi.hoisted(() => ({
  jobs: undefined as unknown,
  running: false,
  attention: {} as Record<string, { total: number; attention: number; blocking: boolean }>,
  retry: vi.fn(async () => undefined),
  start: vi.fn(async () => undefined),
  runnerArgs: [] as unknown[],
}));

// The rows the ledger shows Waiting while the run starts: read from the set's own tree.
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => {
      if (args === "skip") return undefined;
      switch (getFunctionName(ref)) {
        case "selectorOptions:getInsertTreeByVariantType":
          return [{ insert: { _id: "i1", value: "Rookies" }, parallels: [{ _id: "p1", value: "Refractor" }] }];
        case "selectorOptions:getSelectorOptions":
          return [{ _id: "bp1", value: "Gold Foil" }];
        default:
          return undefined;
      }
    },
  };
});

vi.mock("@/components/SetUp/setUpApi", () => ({
  useSetUpJobStatuses: () => hoisted.jobs,
  useRetryJob: () => hoisted.retry,
  useStartBuild: () => hoisted.start,
}));

vi.mock("@/components/SetUp/useSetUpRunner", () => ({
  useSetUpRunner: (setId: string, options: unknown) => {
    hoisted.runnerArgs.push([setId, options]);
    return { running: hoisted.running, inFlight: new Set() };
  },
}));

vi.mock("@/components/SetUp/BuildDialogs", async () => {
  const { useEffect } = await import("react");
  return {
    LeafAttentionProbe: ({
      leafId,
      onChange,
    }: {
      leafId: string;
      onChange: (id: string, facts: unknown) => void;
    }) => {
      const facts = hoisted.attention[leafId];
      useEffect(() => {
        onChange(leafId, facts);
      }, [leafId, facts, onChange]);
      return null;
    },
    MatchCardsDialog: ({ job: j, onClose }: { job: { name: string }; onClose: () => void }) => (
      <div role="dialog" aria-label={`Match Cards dialog for ${j.name}`}>
        <button type="button" onClick={onClose}>
          Close dialog
        </button>
      </div>
    ),
    TidyWalkHost: ({ leafId, onClose }: { leafId: string; onClose: () => void }) => (
      <div role="dialog" aria-label={`Tidy up walk for ${leafId}`}>
        <button type="button" onClick={onClose}>
          Save for later
        </button>
      </div>
    ),
  };
});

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
      {held && reason && <p>{reason}</p>}
      <button type="button" aria-disabled={held || undefined} onClick={() => !held && onNext()}>
        {nextLabel}
      </button>
    </footer>
  ),
}));

const BUILDER_PATH = "/admin/set-builder?sport=s1&year=y1&brand=b1&set=set1";
const props = {
  setId: "set1" as Id<"selectorOptions">,
  facts: {
    builderPath: BUILDER_PATH,
    base: { _id: "base1", value: "Base" },
    insertType: { _id: "ins1" },
    parallelType: { _id: "par1" },
  } as never,
  go: {} as never,
};

function Where() {
  const location = useLocation();
  return <output aria-label="where">{location.pathname + location.search}</output>;
}

function renderStep(url: string | { pathname: string; search: string; state?: unknown } = "/admin/set-builder/set-up?set=set1&step=build") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <BuildStep {...props} />
      <Where />
    </MemoryRouter>,
  );
}

const ROOKIES = job({ name: "Rookies", leafId: "i1" });
const PARALLEL = job({ name: "Refractor", leafId: "p1", kind: "parallel", level: "parallel", status: "queued", sourceLeafId: "i1" as Id<"selectorOptions"> });

beforeEach(() => {
  hoisted.jobs = [ROOKIES, PARALLEL];
  hoisted.running = false;
  hoisted.attention = { i1: { total: 20, attention: 0, blocking: false } };
  hoisted.retry.mockClear();
  hoisted.start.mockClear();
  hoisted.runnerArgs = [];
});

describe("Build step", () => {
  it("runs the queue while there are jobs, and says so only while this tab is building", () => {
    const { unmount } = renderStep();
    expect(hoisted.runnerArgs.at(-1)).toEqual(["set1", { enabled: true }]);
    expect(screen.queryByText("Keep this tab open while it builds.")).toBeNull();
    unmount();
    hoisted.running = true;
    renderStep();
    expect(screen.getByText("Keep this tab open while it builds.")).toBeTruthy();
  });

  it("does not run the queue before there is one", () => {
    hoisted.jobs = [];
    renderStep();
    expect(hoisted.runnerArgs.at(-1)).toEqual(["set1", { enabled: false }]);
  });

  it("draws a row per job with its state, and the headline", () => {
    renderStep();
    const list = screen.getByRole("list", { name: "Build results" });
    expect(list.textContent).toContain("Rookies: Built 20 cards");
    expect(list.textContent).toContain("Refractor: Waiting");
    expect(screen.getByRole("region").textContent).toContain("Building 1 of 2");
  });

  it("holds a parallel whose source still has cards that hold the build back", () => {
    hoisted.attention = { i1: { total: 20, attention: 4, blocking: true } };
    renderStep();
    const list = screen.getByRole("list", { name: "Build results" });
    expect(list.textContent).toContain("Rookies: Built · 4 cards left");
    expect(list.textContent).toContain("Refractor: Waiting on Rookies");
    expect(screen.getByRole("region").textContent).toContain("1 need you");
    expect(screen.getByText("1 still needs you.")).toBeTruthy();
  });

  it("opens Match Cards for a parked row right there, and closing leaves it parked", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1" })];
    renderStep();
    expect(screen.getByRole("list", { name: "Build results" }).textContent).toContain("Rookies: Needs matching");
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    expect(screen.getByRole("dialog", { name: "Match Cards dialog for Rookies" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Match Cards for Rookies" })).toBeTruthy();
    expect(hoisted.retry).not.toHaveBeenCalled();
  });

  it("closes Match Cards by itself when the row moves on", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1" })];
    const view = renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "built" })];
    view.rerender(
      <MemoryRouter initialEntries={["/admin/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens Tidy Up's walk for that row from the URL, and Back out of it closes it", async () => {
    hoisted.attention = { i1: { total: 20, attention: 3, blocking: false } };
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up (3) for Rookies" }));
    expect(screen.getByRole("button", { name: "Tidy Up (3) for Rookies" }).textContent).toBe("Tidy Up (3)");
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Tidy up walk for i1" })).toBeTruthy());
    expect(screen.getByLabelText("where").textContent).toContain("row=i1");
    expect(screen.getByLabelText("where").textContent).toContain("tidy=");
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ignores a pasted row that is not one of this run's built rows", () => {
    renderStep("/admin/set-builder/set-up?set=set1&step=build&tidy=first&row=nonsense");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Try again builds a failed row once more", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "failed", failure: "Cards didn't save." })];
    renderStep();
    expect(screen.getByRole("list", { name: "Build results" }).textContent).toContain("Rookies: Didn't finish. Cards didn't save.");
    fireEvent.click(screen.getByRole("button", { name: "Try again for Rookies" }));
    expect(hoisted.retry).toHaveBeenCalledWith("job-i1");
  });

  it("Done is held until every row is built, then leaves for the Set Builder", () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toContain("/admin/set-builder/set-up");
    expect(screen.getByText("Still building.")).toBeTruthy();
  });

  it("Done leaves for the Set Builder, on the set's own drill path, once everything is built", () => {
    hoisted.jobs = [ROOKIES];
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toBe(BUILDER_PATH);
  });

  it("offers Build it when no run has started, and shows the server's own refusal", async () => {
    hoisted.jobs = [];
    hoisted.start.mockRejectedValueOnce(new ConvexError("Set Up is for a set with no cards yet."));
    renderStep();
    expect(screen.getByText("Nothing is building yet. Press Build it to start.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Set Up is for a set with no cards yet.");
    // A refusal is pink, in the error role.
    expect(alert.className).toContain("text-neon-pink-text");
  });

  it("opened by Attributes' Build it, starts the run itself and shows every row Waiting until the first job arrives", async () => {
    hoisted.jobs = [];
    let finish: () => void = () => {};
    hoisted.start.mockImplementationOnce(() => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
    renderStep({ pathname: "/admin/set-builder/set-up", search: "?set=set1&step=build", state: { from: "attributes" } });
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
    const list = screen.getByRole("list", { name: "Build results" });
    expect(Array.from(list.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "Base: Waiting",
      "Rookies: Waiting",
      "Refractor: Waiting",
      "Gold Foil: Waiting",
    ]);
    expect(screen.queryByText("Nothing is building yet. Press Build it to start.")).toBeNull();
    // The one Build it is held while it starts, so a second press cannot start it twice.
    expect(screen.getByText("Starting…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(hoisted.start).toHaveBeenCalledTimes(1);
    finish();
  });

  it("does not start a run on its own when the step is opened any other way", () => {
    hoisted.jobs = [];
    renderStep();
    expect(hoisted.start).not.toHaveBeenCalled();
    expect(screen.getByText("Nothing is building yet. Press Build it to start.")).toBeTruthy();
  });

  it("opened by Attributes, a refused start falls back to Build it with the server's sentence", async () => {
    hoisted.jobs = [];
    hoisted.start.mockRejectedValueOnce(new ConvexError("Set Up is for a set with no cards yet."));
    renderStep({ pathname: "/admin/set-builder/set-up", search: "?set=set1&step=build", state: { from: "attributes" } });
    expect((await screen.findByRole("alert")).textContent).toBe("Set Up is for a set with no cards yet.");
    expect(screen.getByText("Nothing is building yet. Press Build it to start.")).toBeTruthy();
  });

  it("keeps the one footer button (so focus stays on it) when the jobs arrive and Build it becomes Done", () => {
    hoisted.jobs = [];
    const view = renderStep();
    const button = screen.getByRole("button", { name: "Build it" });
    button.focus();
    hoisted.jobs = [ROOKIES];
    view.rerender(
      <MemoryRouter initialEntries={["/admin/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} />
        <Where />
      </MemoryRouter>,
    );
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it("waits quietly for the queue to load", () => {
    hoisted.jobs = undefined;
    renderStep();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Build results" })).toBeNull();
  });
});
