/**
 * NEO-681 — the Build step on the queue: one row per job, each with its own
 * button that opens the real dialog right there (Match Cards, Tidy Up) or
 * builds again (Try again); a parallel says what it waits on; the headline and
 * the tab line follow the queue; the footer's Done is held until everything is
 * built; with no run the step offers Build it.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpJobView } from "@/components/SetUp/setUpApi";
import { loadSitting, saveSitting } from "@/components/SetSelector/tidy/walk-order";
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
  attention: {} as Record<string, { total: number; attention: number; blocking: boolean }>,
  walkCounts: {} as Record<string, number>,
  retry: vi.fn(async () => undefined),
  retryAll: vi.fn(async (): Promise<{ retried: number; hasMore: boolean }> => ({ retried: 2, hasMore: false })),
  skip: vi.fn(async () => true),
  start: vi.fn(async () => undefined),
  eligibility: { eligible: false, hasRun: true, linking: false } as { eligible: boolean; hasRun: boolean; linking: boolean },
  /** The wizard's signal: Fetch has run and settled since the run finished (nothing to fetch counts). */
  fetchSettled: false,
  onRelink: vi.fn(),
  walkInstances: 0,
  /** NEO-791: what `getParallelsForBuild` answers for a set with no Base (undefined: still loading). */
  plan: undefined as unknown,
  mutation: vi.fn(async (..._args: unknown[]) => undefined),
}));

// The rows the ledger shows Waiting while the run starts: read from the set's own tree.
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  // One client for the life of the test, as the real hook returns.
  const client = { mutation: (...args: unknown[]) => hoisted.mutation(...args) };
  return {
    useConvex: () => client,
    useQuery: (ref: never, args: unknown) => {
      if (args === "skip") return undefined;
      switch (getFunctionName(ref)) {
        case "selectorOptions:getInsertTreeByVariantType":
          return [{ insert: { _id: "i1", value: "Rookies" }, parallels: [{ _id: "p1", value: "Refractor" }] }];
        case "selectorOptions:getSelectorOptions":
          return [{ _id: "bp1", value: "Gold Foil" }];
        case "parallelChecklistBuild:getParallelsForBuild":
          return hoisted.plan;
        default:
          return undefined;
      }
    },
  };
});

vi.mock("@/components/SetUp/setUpApi", () => ({
  useSetUpEligibility: () => hoisted.eligibility,
  useSetUpJobStatuses: () => hoisted.jobs,
  useRetryJob: () => hoisted.retry,
  useRetryAllJobs: () => hoisted.retryAll,
  useSkipJob: () => hoisted.skip,
  useStartBuild: () => hoisted.start,
}));

vi.mock("@/components/SetUp/BuildDialogs", async () => {
  const { useEffect, useRef, useState } = await import("react");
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
    // NEO-811: what a row's walk would open. A row with none set reads as unread (the ledger's count stands in).
    TidyRunCountProbe: ({
      leafId,
      onChange,
    }: {
      leafId: string;
      onChange: (id: string, count: number | undefined) => void;
    }) => {
      const count = hoisted.walkCounts[leafId];
      useEffect(() => {
        onChange(leafId, count);
        return () => onChange(leafId, undefined);
      }, [leafId, count, onChange]);
      return null;
    },
    MatchCardsDialog: ({
      job: j,
      onClose,
      onRefused,
    }: {
      job: { name: string };
      onClose: () => void;
      onRefused?: (reason: string) => void;
    }) => (
      <div role="dialog" aria-label={`Match Cards dialog for ${j.name}`}>
        <button type="button" onClick={onClose}>
          Close dialog
        </button>
        <button
          type="button"
          onClick={() => {
            onRefused?.("An agent is confirming this row. It updates here when that finishes.");
            onClose();
          }}
        >
          Confirm refused
        </button>
      </div>
    ),
    // Like TidyUpWalk: focuses its own button when it opens, and gives focus back (in a frame) when it goes.
    TidyWalkHost: ({
      leafId,
      onClose,
      onFinished,
      run,
      restoreFocusRef,
    }: {
      leafId: string;
      onClose: () => void;
      onFinished?: (cleared: number) => void;
      run?: unknown;
      restoreFocusRef?: { current: HTMLElement | null };
    }) => {
      const [instance] = useState(() => ++hoisted.walkInstances);
      const saveRef = useRef<HTMLButtonElement | null>(null);
      useEffect(() => {
        const opener = restoreFocusRef?.current ?? (document.activeElement as HTMLElement | null);
        saveRef.current?.focus();
        return () => {
          requestAnimationFrame(() => {
            // eslint-disable-next-line react-hooks/exhaustive-deps -- read at close time on purpose, as TidyUpWalk does
            const target = restoreFocusRef?.current ?? opener;
            if (target && document.contains(target)) target.focus?.();
          });
        };
      }, [restoreFocusRef]);
      return (
        <div role="dialog" aria-label={`Tidy up walk for ${leafId}`} data-instance={instance}>
          <button ref={saveRef} type="button" onClick={onClose}>
            Save for later
          </button>
          <button type="button" onClick={() => (onFinished ? onFinished(1) : onClose())}>
            Finish walk
          </button>
          <output aria-label={`run for ${leafId}`}>{run ? JSON.stringify(run) : "none"}</output>
        </div>
      );
    },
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

const BUILDER_PATH = "/catalog/set-builder?sport=s1&year=y1&brand=b1&set=set1";
const props = {
  setId: "set1" as Id<"selectorOptions">,
  facts: {
    builderPath: BUILDER_PATH,
    base: { _id: "base1", value: "Base" },
    insertType: { _id: "ins1" },
    parallelType: { _id: "par1" },
  } as never,
  go: {} as never,
  onRelink: () => hoisted.onRelink(),
};

function Where() {
  const location = useLocation();
  return <output aria-label="where">{location.pathname + location.search}</output>;
}

function renderStep(url: string | { pathname: string; search: string; state?: unknown } = "/catalog/set-builder/set-up?set=set1&step=build") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
      <Where />
    </MemoryRouter>,
  );
}

const ROOKIES = job({ name: "Rookies", leafId: "i1" });
const PARALLEL = job({ name: "Refractor", leafId: "p1", kind: "parallel", level: "parallel", status: "queued", sourceLeafId: "i1" as Id<"selectorOptions"> });

beforeEach(() => {
  hoisted.jobs = [ROOKIES, PARALLEL];
  hoisted.attention = { i1: { total: 20, attention: 0, blocking: false } };
  hoisted.walkCounts = {};
  hoisted.retry.mockClear();
  hoisted.retryAll.mockReset();
  hoisted.retryAll.mockResolvedValue({ retried: 2, hasMore: false });
  hoisted.skip.mockClear();
  hoisted.start.mockClear();
  hoisted.onRelink.mockClear();
  hoisted.fetchSettled = false;
  hoisted.eligibility = { eligible: false, hasRun: true, linking: false };
  // The set has a Base that counts: nothing to pick (NEO-1138 asks the server even so).
  hoisted.plan = { source: { id: "base1", value: "Base", kind: "base", hasCards: true }, sourcePickable: false, parallels: [], truncated: false };
  hoisted.mutation.mockReset();
  hoisted.mutation.mockResolvedValue(undefined);
});

describe("Build step", () => {
  // NEO-940: the server runs the queue (setUpExecutor); the step only asks it to look again.
  const kicks = () =>
    hoisted.mutation.mock.calls.filter(([ref]) => getFunctionName(ref as never) === "setUp:kick");

  it("asks the server to look at the queue when it opens, and never runs a job itself", () => {
    renderStep();
    expect(kicks()).toEqual([[expect.anything(), { setId: "set1" }]]);
    // The tab-closing prompt and the "keep this tab open" line went with the browser runner.
    expect(screen.queryByText(/keep this tab open/i)).toBeNull();
    const claimed = hoisted.mutation.mock.calls.filter(([ref]) => /^setUp:(claim|renew|report)$/.test(getFunctionName(ref as never)));
    expect(claimed).toEqual([]);
  });

  it("adds no beforeunload listener: closing the tab loses nothing, the server keeps building", () => {
    const added = vi.spyOn(window, "addEventListener");
    try {
      const view = renderStep();
      expect(added.mock.calls.map(([type]) => type)).not.toContain("beforeunload");
      view.unmount();
    } finally {
      added.mockRestore();
    }
  });

  it("does not ask before there is a queue", () => {
    hoisted.jobs = [];
    renderStep();
    expect(kicks()).toEqual([]);
  });

  it("a kick the server refuses changes nothing on screen", async () => {
    hoisted.mutation.mockRejectedValue(new Error("nope"));
    renderStep();
    await waitFor(() => expect(kicks()).toHaveLength(1));
    expect(screen.getByRole("list", { name: "Build results" }).textContent).toContain("Rookies: Built 20 cards");
  });

  it("asks again the moment a held parallel's source stops holding it back (production's watchHold)", () => {
    hoisted.attention = { i1: { total: 20, attention: 4, blocking: true } };
    const stepElement = () => (
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
        <Where />
      </MemoryRouter>
    );
    const view = render(stepElement());
    expect(screen.getByRole("list", { name: "Build results" }).textContent).toContain("Refractor: Waiting on Rookies");
    expect(kicks()).toHaveLength(1); // the open
    // The pink cards are tidied: the source no longer holds the parallel back.
    hoisted.attention = { i1: { total: 20, attention: 0, blocking: false } };
    view.rerender(stepElement());
    expect(screen.getByRole("list", { name: "Build results" }).textContent).toContain("Refractor: Waiting");
    expect(kicks()).toHaveLength(2);
    // Nothing else changes: no third ask on a plain re-render.
    view.rerender(stepElement());
    expect(kicks()).toHaveLength(2);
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

  it("holds Match Cards on a parked row an agent is confirming (aria-disabled, still focusable), described by its reason", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1", confirming: "agent" })];
    renderStep();
    const button = screen.getByRole("button", { name: "Match Cards for Rookies" });
    // aria-disabled, never native `disabled`: a disabled button drops focus, and a refused Confirm hands focus back to it.
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect((button as HTMLButtonElement).disabled).toBe(false);
    const list = screen.getByRole("list", { name: "Build results" });
    expect(list.textContent).toContain("Rookies: Needs matching");
    const reason = within(list).getByText("An agent is confirming this row.");
    expect(button.getAttribute("aria-describedby")).toBe(reason.id);
    expect(reason.id).toBe("job-i1-reason");
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the admin's own other tab, never an agent, when that tab holds the row", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1", confirming: "browser", heldByYou: true })];
    renderStep();
    const list = screen.getByRole("list", { name: "Build results" });
    expect(within(list).getByText("Match Cards is saving this row in another tab.")).toBeTruthy();
    expect(list.textContent).not.toContain("An agent");
    expect(screen.getByRole("button", { name: "Match Cards for Rookies" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("the \"N need you\" shortcut focuses the held Match Cards button, whose reason it is described by", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1", confirming: "agent" })];
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "1 need you" }));
    const button = screen.getByRole("button", { name: "Match Cards for Rookies" });
    expect(document.activeElement).toBe(button);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("An agent is confirming this row.");
  });

  it("offers Match Cards again once the confirm lets go of the row", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1", confirming: "agent" })];
    const view = renderStep();
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1" })];
    view.rerender(
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
    const button = screen.getByRole("button", { name: "Match Cards for Rookies" });
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByText("An agent is confirming this row.")).toBeNull();
  });

  it("says which row a refused Match Cards Confirm did not save, and why, until the next try", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1" })];
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm refused" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(
      "Match Cards for Rookies wasn't saved. An agent is confirming this row. It updates here when that finishes.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    expect(screen.queryByRole("alert")).toBeNull();
    // The same refusal again is announced again: a fresh alert, not the old one.
    fireEvent.click(screen.getByRole("button", { name: "Confirm refused" }));
    expect(screen.getByRole("alert").textContent).toContain("Match Cards for Rookies wasn't saved.");
  });

  it("keeps the refusal alert when the row's hold lets go or the row leaves Match Cards; the next Match Cards press clears it", () => {
    const rerenderWith = (view: ReturnType<typeof renderStep>, ...rows: Parameters<typeof job>[0][]) => {
      hoisted.jobs = rows.map((r) => job(r));
      view.rerender(
        <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
          <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
        </MemoryRouter>,
      );
    };
    const parked = { name: "Rookies", leafId: "i1", status: "parked" as const, candidateBatchId: "b1" };
    hoisted.jobs = [job(parked)];
    const view = renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm refused" }));
    const alert = screen.getByRole("alert");
    // The hold shows on the row, then lets go: the alert a screen reader was told about is never taken away.
    rerenderWith(view, { ...parked, confirming: "agent" });
    expect(screen.getByRole("alert")).toBe(alert);
    rerenderWith(view, parked);
    expect(screen.getByRole("alert")).toBe(alert);
    // Nor when the row leaves Match Cards (built).
    rerenderWith(view, { name: "Rookies", leafId: "i1", status: "built" });
    expect(screen.getByRole("alert")).toBe(alert);
    // Back on Match Cards, the next press on a row is what clears it.
    rerenderWith(view, parked);
    expect(screen.getByRole("alert")).toBe(alert);
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names another admin's hold on a row without \"another tab\"; only the run's own admin is told it is another tab", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1", confirming: "browser" })];
    const view = renderStep();
    const list = screen.getByRole("list", { name: "Build results" });
    expect(within(list).getByText("Match Cards is saving this row.")).toBeTruthy();
    expect(list.textContent).not.toContain("another tab");
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1", confirming: "browser", heldByYou: true })];
    view.rerender(
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
    expect(within(screen.getByRole("list", { name: "Build results" })).getByText("Match Cards is saving this row in another tab.")).toBeTruthy();
  });

  it("closes Match Cards by itself when the row moves on", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "parked", candidateBatchId: "b1" })];
    const view = renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "built" })];
    view.rerender(
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens Tidy Up's walk for that row from the URL, and Back out of it closes it", async () => {
    hoisted.attention = { i1: { total: 20, attention: 3, blocking: false } };
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up for Rookies" }));
    expect(screen.getByRole("button", { name: "Tidy Up for Rookies" }).textContent).toBe("Tidy Up");
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Tidy up walk for i1" })).toBeTruthy());
    expect(screen.getByLabelText("where").textContent).toContain("row=i1");
    expect(screen.getByLabelText("where").textContent).toContain("tidy=");
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens Tidy Up as a new sitting: cards skipped last time are offered again", async () => {
    hoisted.attention = { i1: { total: 20, attention: 3, blocking: false } };
    saveSitting("i1", { passed: ["c1", "c2"], trail: ["c1", "c2"], reviewing: [] });
    saveSitting("p1", { passed: ["c9"], trail: ["c9"], reviewing: [] });
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up for Rookies" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Tidy up walk for i1" })).toBeTruthy());
    expect(loadSitting("i1").passed).toEqual([]);
    expect(loadSitting("i1").trail).toEqual([]);
    // Only the row being opened is a new sitting.
    expect(loadSitting("p1").passed).toEqual(["c9"]);
  });

  it("ignores a pasted row that is not one of this run's built rows", () => {
    renderStep("/catalog/set-builder/set-up?set=set1&step=build&tidy=first&row=nonsense");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Try again builds a failed row once more", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "failed", failure: "Cards didn't save." })];
    renderStep();
    expect(screen.getByRole("list", { name: "Build results" }).textContent).toContain("Rookies: Didn't finish. Cards didn't save.");
    fireEvent.click(screen.getByRole("button", { name: "Try again for Rookies" }));
    expect(hoisted.retry).toHaveBeenCalledWith("job-i1");
  });

  it("Skip sits beside Try again on a failed row, and sets that job aside", () => {
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "failed", failure: "Cards didn't save." }), PARALLEL];
    renderStep();
    const item = screen.getByRole("button", { name: "Skip Rookies" }).closest("li")!;
    expect([...item.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Try again for Rookies",
      "Skip Rookies",
    ]);
    // Only a failed row has one.
    expect(screen.getAllByRole("button", { name: /^Skip / })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Skip Rookies" }));
    expect(hoisted.skip).toHaveBeenCalledWith("job-i1");
    expect(hoisted.retry).not.toHaveBeenCalled();
  });

  it("a skipped row reads Skipped with no button, is not counted as needing you, and Done opens", () => {
    hoisted.jobs = [
      job({ name: "Base", leafId: "b1", level: "variantType" }),
      job({ name: "Rookies", leafId: "i1", status: "skipped" }),
      job({ name: "Refractor", leafId: "p1", kind: "parallel", level: "parallel", status: "skipped", sourceLeafId: "i1" as Id<"selectorOptions"> }),
    ];
    hoisted.attention = { b1: { total: 200, attention: 0, blocking: false } };
    renderStep();
    const list = screen.getByRole("list", { name: "Build results" });
    expect(list.textContent).toContain("Rookies: Skipped");
    expect(list.textContent).toContain("Refractor: Skipped");
    expect(screen.getByRole("region").textContent).toContain("Built 1 of 3 · 2 skipped");
    expect(screen.queryByText(/need you|needs you/)).toBeNull();
    expect(screen.queryByText("Still building.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toBe(BUILDER_PATH);
  });

  it("after Skip, focus goes to the next row that needs you, else the headline", () => {
    const failed = (name: string, leafId: string) => job({ name, leafId, status: "failed" });
    hoisted.jobs = [failed("Rookies", "i1"), failed("Stars", "i2")];
    const view = renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Skip Rookies" }));
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "skipped" }), failed("Stars", "i2")];
    view.rerender(
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again for Stars" }));

    fireEvent.click(screen.getByRole("button", { name: "Skip Stars" }));
    hoisted.jobs = [job({ name: "Rookies", leafId: "i1", status: "skipped" }), job({ name: "Stars", leafId: "i2", status: "skipped" })];
    view.rerender(
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
    const headline = screen.getByRole("region").querySelector("p[tabindex='-1']");
    expect(headline?.textContent).toContain("Built 0 of 2");
    expect(document.activeElement).toBe(headline);
  });

  it("Done is held until every row is built, then leaves for the Set Builder", () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toContain("/catalog/set-builder/set-up");
    expect(screen.getByText("Still building.")).toBeTruthy();
  });

  it("Done leaves for the Set Builder, on the set's own drill path, once everything is built", () => {
    hoisted.jobs = [ROOKIES];
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toBe(BUILDER_PATH);
  });

  it("Done returns to Sets to Build when the wizard was opened from it, with the same sport (NEO-872)", () => {
    hoisted.jobs = [ROOKIES];
    renderStep("/catalog/set-builder/set-up?set=set1&step=build&from=sets-to-build&sport=sp1");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toBe("/catalog/sets-to-build?sport=sp1");
  });

  it("Done returns to Sets to Build with no sport when none was selected (NEO-872)", () => {
    hoisted.jobs = [ROOKIES];
    renderStep("/catalog/set-builder/set-up?set=set1&step=build&from=sets-to-build");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toBe("/catalog/sets-to-build");
  });

  it("Done never follows a path named in the URL (NEO-872)", () => {
    hoisted.jobs = [ROOKIES];
    renderStep("/catalog/set-builder/set-up?set=set1&step=build&from=%2Fadmin%2Fusers");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByLabelText("where").textContent).toBe(BUILDER_PATH);
  });

  describe("a finished run on a set that still has cards to link (NEO-779)", () => {
    it("with the fetch cache purged, offers Link remaining cards, not Done, and sends the admin back through Fetch", async () => {
      hoisted.jobs = [ROOKIES, { ...ROOKIES, jobId: "job-skipped" as Id<"setUpJobs">, status: "skipped" }];
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      renderStep();
      expect(screen.getByText("Some cards still need linking.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
      // The finished ledger stays: the built rows are still there to tidy.
      expect(screen.getByRole("region")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Link remaining cards" }));
      expect(hoisted.onRelink).toHaveBeenCalledTimes(1);
      expect(hoisted.start).not.toHaveBeenCalled();
    });

    it("Fetch never run since the run finished (no lines, nothing settled) still offers Link remaining cards", () => {
      hoisted.jobs = [ROOKIES];
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.fetchSettled = false;
      renderStep();
      expect(screen.getByRole("button", { name: "Link remaining cards" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
    });

    it("Fetch still running is not settled: no Build it", () => {
      hoisted.jobs = [ROOKIES];
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.fetchSettled = false; // the wizard clears it while lists or lines are still out
      renderStep();
      expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
    });

    it("Fetch settled with no checklist lines at all (a Base-only set, Nothing to fetch) offers Build it", async () => {
      hoisted.jobs = [ROOKIES];
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.fetchSettled = true;
      renderStep();
      expect(screen.queryByRole("button", { name: "Link remaining cards" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Build it" }));
      await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
      expect(hoisted.onRelink).not.toHaveBeenCalled();
    });

    it("with Fetch settled, offers Build it and presses go again", async () => {
      hoisted.jobs = [ROOKIES, { ...ROOKIES, jobId: "job-skipped" as Id<"setUpJobs">, status: "skipped" }];
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.fetchSettled = true;
      renderStep();
      expect(screen.getByText("Some cards still need linking.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Link remaining cards" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Build it" }));
      await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
      expect(hoisted.onRelink).not.toHaveBeenCalled();
    });

    it("keeps Done once the set has nothing left to link", () => {
      hoisted.jobs = [ROOKIES];
      hoisted.eligibility = { eligible: false, hasRun: true, linking: true };
      renderStep();
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Link remaining cards" })).toBeNull();
      expect(screen.queryByText("Some cards still need linking.")).toBeNull();
    });

    it("keeps Done, held, while a row is still open even though the set is eligible", () => {
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      renderStep();
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Build it" })).toBeNull();
    });

    it("shows the server's refusal beside Build it", async () => {
      hoisted.jobs = [ROOKIES];
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.fetchSettled = true;
      hoisted.start.mockRejectedValueOnce(new ConvexError("Nothing to set up here."));
      renderStep();
      fireEvent.click(screen.getByRole("button", { name: "Build it" }));
      expect((await screen.findByRole("alert")).textContent).toBe("Nothing to set up here.");
    });
  });

  it("offers Build it when no run has started, and shows the server's own refusal", async () => {
    hoisted.jobs = [];
    hoisted.start.mockRejectedValueOnce(new ConvexError("Set Up is for a set with no cards yet."));
    renderStep();
    expect(screen.getByText("Nothing is building yet. Press Build it to start.")).toBeTruthy();
    // A brand-new set has no cards to link: the linking line is not for it.
    expect(screen.queryByText("Some cards still need linking.")).toBeNull();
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
    renderStep({ pathname: "/catalog/set-builder/set-up", search: "?set=set1&step=build", state: { from: "attributes" } });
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
    renderStep({ pathname: "/catalog/set-builder/set-up", search: "?set=set1&step=build", state: { from: "attributes" } });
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
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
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

describe("Tidy Up All (NEO-681, Jason 2026-11-28)", () => {
  const A = job({ name: "Rookies", leafId: "i1" });
  const B = job({ name: "Stars", leafId: "i2" });
  const C = job({ name: "Legends", leafId: "i3" });
  const pink = (attention = 2) => ({ total: 10, attention, blocking: false });
  const BUILD_URL = "/catalog/set-builder/set-up?set=set1&step=build";
  const where = () => screen.getByLabelText("where").textContent ?? "";
  const dialog = (leafId: string) => screen.getByRole("dialog", { name: `Tidy up walk for ${leafId}` });
  const frames = (n = 3) =>
    act(async () => {
      for (let i = 0; i < n; i++) await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

  beforeEach(() => {
    hoisted.walkInstances = 0;
    hoisted.jobs = [A, B, C];
    hoisted.attention = { i1: pink(), i2: pink(), i3: pink() };
  });

  it("shows Tidy Up All only while a row is waiting on Tidy Up", () => {
    hoisted.attention = { i1: pink(0), i2: pink(0), i3: pink(0) };
    const view = renderStep();
    expect(screen.queryByRole("button", { name: "Tidy Up All" })).toBeNull();
    hoisted.attention = { i1: pink(0), i2: pink(1), i3: pink(0) };
    view.rerender(
      <MemoryRouter initialEntries={[BUILD_URL]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
        <Where />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Tidy Up All" })).toBeTruthy();
  });

  it("starts a new sitting for every row when the run starts, and not on the row switch", async () => {
    hoisted.attention = { i1: pink(), i2: pink(0), i3: pink() };
    for (const id of ["i1", "i2", "i3"]) saveSitting(id, { passed: ["c1"], trail: ["c1"], reviewing: [] });
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    // Every row is reset up front: one with nothing to tidy yet may have by the time the run gets there.
    expect(loadSitting("i1").passed).toEqual([]);
    expect(loadSitting("i3").passed).toEqual([]);
    expect(loadSitting("i2").passed).toEqual([]);
    // Progress made in row 1 survives the switch to row 3.
    saveSitting("i3", { passed: ["c7"], trail: ["c7"], reviewing: [] });
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i3")).toBeTruthy());
    expect(loadSitting("i3").passed).toEqual(["c7"]);
  });

  it("hands each row the run's progress: cards finished before it, and the cards still to tidy in the rows after it, read live", async () => {
    const runOf = (leafId: string) => JSON.parse(screen.getByLabelText(`run for ${leafId}`).textContent ?? "null");
    hoisted.attention = { i1: pink(2), i2: pink(3), i3: pink(4) };
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    expect(runOf("i1")).toEqual({ before: 0, own: 0, here: 2, after: 7, total: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    // The first row moved past one card; row 3 is all that is left after row 2.
    expect(runOf("i2")).toEqual({ before: 1, own: 0, here: 3, after: 4, total: 0 });
  });

  it("counts each row the way its walk does (NEO-811): the walk's count, not the ledger's pink count, once read", async () => {
    const runOf = (leafId: string) => JSON.parse(screen.getByLabelText(`run for ${leafId}`).textContent ?? "null");
    // The ledger says 2, 3 and 4 pink cards; each row's walk would open the pink and the blue ones.
    hoisted.attention = { i1: pink(2), i2: pink(3), i3: pink(4) };
    hoisted.walkCounts = { i1: 5, i2: 8, i3: 6 };
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    expect(runOf("i1")).toMatchObject({ before: 0, own: 0, here: 5, after: 14 });
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    expect(runOf("i2")).toMatchObject({ before: 1, own: 0, here: 8, after: 6 });
  });

  it("keeps the run's count per row: Back to the finished row and finishing it again never counts its cards twice", async () => {
    const runOf = (leafId: string) => JSON.parse(screen.getByLabelText(`run for ${leafId}`).textContent ?? "null");
    hoisted.attention = { i1: pink(2), i2: pink(3), i3: pink(4) };
    // The real walk pushes one entry per card; the row switch replaces, so Back from row 2's
    // first card lands on row 1's last card. The mock walk pushes none, so this does.
    function GoBack() {
      const navigate = useNavigate();
      const location = useLocation();
      return (
        <>
          <button type="button" onClick={() => navigate(location.pathname + location.search)}>
            Move to next card
          </button>
          <button type="button" onClick={() => navigate(-1)}>
            History back
          </button>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={[BUILD_URL]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
        <Where />
        <GoBack />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Move to next card" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    expect(runOf("i2")).toMatchObject({ before: 1, own: 0 });
    // Back from row 2 reopens row 1: its card is its own now, not a "before" card.
    fireEvent.click(screen.getByRole("button", { name: "History back" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    expect(runOf("i1")).toMatchObject({ before: 0, own: 1 });
    // Finishing row 1 again reports its sitting again: row 2 still sees one, not two.
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    expect(runOf("i2")).toMatchObject({ before: 1, own: 0 });
  });

  it("gives a single row's Tidy Up no run: its bar is its own", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up for Rookies" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    expect(screen.getByLabelText("run for i1").textContent).toBe("none");
  });

  it("opens the first tidy row with one history entry, row and tidyAll in the URL", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    expect(where()).toContain("row=i1");
    expect(where()).toContain("tidyAll=1");
    expect(where()).toContain("tidy=first");
  });

  it("walks row 1, then row 2 with a fresh walk, then closes at the end of the last", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    const first = dialog("i1").getAttribute("data-instance");
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    expect(screen.queryByRole("dialog", { name: "Tidy up walk for i1" })).toBeNull();
    expect(dialog("i2").getAttribute("data-instance")).not.toBe(first);
    expect(where()).toContain("row=i2");
    expect(where()).toContain("tidyAll=1");
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i3")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(BUILD_URL);
    await frames();
    // The run opened from the Tidy Up All button; it is where focus comes back to.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Tidy Up All" }));
  });

  it("skips a row that is not tidy and only goes forward", async () => {
    hoisted.attention = { i1: pink(), i2: pink(0), i3: pink() };
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i3")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts at the first tidy row in ledger order, not at row 1", async () => {
    hoisted.attention = { i1: pink(0), i2: pink(), i3: pink() };
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
  });

  it("reads the next row live: a row that stopped being tidy mid-run is passed over", async () => {
    const view = renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    hoisted.attention = { i1: pink(), i2: pink(0), i3: pink() };
    view.rerender(
      <MemoryRouter initialEntries={[BUILD_URL]}>
        <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
        <Where />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i3")).toBeTruthy());
  });

  it("Save for later mid-run ends the whole run, back at the ledger", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(BUILD_URL);
  });

  it("a refresh with tidyAll=1 restores the run: the row it was on, and the rows after it", async () => {
    renderStep(`${BUILD_URL}&row=i2&tidy=first&tidyAll=1`);
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i3")).toBeTruthy());
  });

  it("a single row's Tidy Up is not a run, even over a stale tidyAll flag", async () => {
    renderStep(`${BUILD_URL}&tidyAll=1`);
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up for Rookies" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    expect(where()).not.toContain("tidyAll");
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ignores a pasted tidyAll on a row that is not a built row of this run", () => {
    renderStep(`${BUILD_URL}&tidy=first&row=nonsense&tidyAll=1`);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Risk 1: the row that goes away hands focus back a frame later, which would land on the ledger
  // while (or after) the next row's dialog has taken it.
  it("does not let the finished row take focus back from the next row's dialog", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Finish walk" }));
    await waitFor(() => expect(dialog("i2")).toBeTruthy());
    expect(document.activeElement).toBe(within(dialog("i2")).getByRole("button", { name: "Save for later" }));
    await frames(4);
    expect(document.activeElement).toBe(within(dialog("i2")).getByRole("button", { name: "Save for later" }));
  });

  it("hands focus to the headline when the run ends with no Tidy Up All left", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
    await waitFor(() => expect(dialog("i1")).toBeTruthy());
    hoisted.attention = { i1: pink(0), i2: pink(0), i3: pink(0) };
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await frames();
    expect(document.activeElement).toBe(screen.getByRole("region").querySelector("p"));
  });
});


// NEO-791 — a set with no Base: the pick, the held Build it, the auto-start after the pick.
describe("a set with no Base (NEO-791)", () => {
  const NO_BASE_FACTS = {
    builderPath: BUILDER_PATH,
    base: undefined,
    insertType: undefined,
    parallelType: { _id: "par1" },
  } as never;
  const FROM_ATTRIBUTES = { pathname: "/catalog/set-builder/set-up", search: "?set=set1&step=build", state: { from: "attributes" } };
  const entry = (id: string, value: string) => ({ _id: id, value });
  const PICKABLE = { parallels: [entry("pa", "Silver Wave"), entry("pb", "Bronze Wave")], truncated: false, sourcePickable: true };
  const PICKED = {
    parallels: [entry("pb", "Bronze Wave")],
    truncated: false,
    source: { id: "pa", value: "Silver Wave", kind: "chosenParallel" },
    sourcePickable: true,
  };

  function renderNoBase(url: string | typeof FROM_ATTRIBUTES = "/catalog/set-builder/set-up?set=set1&step=build", facts: unknown = NO_BASE_FACTS) {
    return render(
      <MemoryRouter initialEntries={[url]}>
        <BuildStep {...props} facts={facts as never} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
  }
  const buildIt = () => screen.getByRole("button", { name: "Build it" });

  beforeEach(() => {
    hoisted.jobs = [];
  });

  it("asks which parallel the others copy from, with every parallel offered and nothing preselected", () => {
    hoisted.plan = PICKABLE;
    renderNoBase();
    const group = screen.getByRole("radiogroup", { name: /Which parallel do the others copy from\?/ });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios.some((r) => r.getAttribute("aria-checked") === "true" || (r as HTMLInputElement).checked)).toBe(false);
    expect(within(group).getByText("Silver Wave")).toBeTruthy();
    expect(within(group).getByText("Bronze Wave")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy from…" })).toBeTruthy();
  });

  it("holds Build it with the reason, and pressing it starts nothing", () => {
    hoisted.plan = PICKABLE;
    renderNoBase();
    expect(buildIt().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Pick a parallel to copy from first.")).toBeTruthy();
    fireEvent.click(buildIt());
    expect(hoisted.start).not.toHaveBeenCalled();
  });

  it("saves the choice through setParallelTypeSource for the Parallel type, and the button names it", async () => {
    hoisted.plan = PICKABLE;
    renderNoBase();
    fireEvent.click(screen.getByRole("radio", { name: "Bronze Wave" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy from Bronze Wave" }));
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(1));
    expect(hoisted.mutation.mock.calls[0][1]).toEqual({ parallelTypeId: "par1", sourceId: "pb" });
  });

  it("pressing Copy from with nothing chosen saves nothing", () => {
    hoisted.plan = PICKABLE;
    renderNoBase();
    fireEvent.click(screen.getByRole("button", { name: "Copy from…" }));
    expect(hoisted.mutation).not.toHaveBeenCalled();
  });

  it("shows a refused save in the alert role and keeps the pick", async () => {
    hoisted.plan = PICKABLE;
    hoisted.mutation.mockRejectedValueOnce(new Error("boom"));
    renderNoBase();
    fireEvent.click(screen.getByRole("radio", { name: "Silver Wave" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy from Silver Wave" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/\S/);
    expect(screen.getByRole("radiogroup")).toBeTruthy();
  });

  it("once the pick stands, the question goes, the status names it and Build it is open", () => {
    hoisted.plan = PICKED;
    renderNoBase();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Copying from Silver Wave");
    expect(buildIt().getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText("Pick a parallel to copy from first.")).toBeNull();
    fireEvent.click(buildIt());
    expect(hoisted.start).toHaveBeenCalledTimes(1);
  });

  // NEO-1138: whether a Base counts is the server's answer, not the screen's.
  it("asks beside a Base row too when the server says a pick is owed, and holds Build it", () => {
    hoisted.plan = PICKABLE;
    renderNoBase(FROM_ATTRIBUTES, props.facts);
    expect(screen.getByRole("radiogroup", { name: /Which parallel do the others copy from\?/ })).toBeTruthy();
    expect(buildIt().getAttribute("aria-disabled")).toBe("true");
    expect(hoisted.start).not.toHaveBeenCalled();
  });

  it("shows no pick for a set whose Base the server counts", () => {
    renderNoBase(undefined, props.facts);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(buildIt().getAttribute("aria-disabled")).toBeNull();
  });

  it("offers the pick above the ledger when a row of the run failed and it is still owed", () => {
    hoisted.plan = PICKABLE;
    hoisted.jobs = [{ ...ROOKIES, status: "failed" }];
    renderNoBase(undefined, props.facts);
    const group = screen.getByRole("radiogroup", { name: /Which parallel do the others copy from\?/ });
    const ledger = screen.getByRole("list", { name: "Build results" });
    expect(group.compareDocumentPosition(ledger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("describes a failed row's Try again by the question while the pick is owed, and by nothing after", () => {
    hoisted.plan = PICKABLE;
    hoisted.jobs = [{ ...ROOKIES, status: "failed" }];
    const ui = () => (
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} facts={props.facts} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>
    );
    const view = render(ui());
    const describedBy = () =>
      screen.getByRole("button", { name: `Try again for ${ROOKIES.name}` }).getAttribute("aria-describedby");
    expect(document.getElementById(describedBy()!)?.textContent).toBe("Which parallel do the others copy from?");
    expect(screen.getByRole("radiogroup").getAttribute("aria-labelledby")).toBe(describedBy());
    hoisted.plan = PICKED;
    view.rerender(ui());
    expect(describedBy()).toBeNull();
  });

  it("names the picked parallel beside a failed row, in a status region that was there before the words", () => {
    hoisted.plan = PICKABLE;
    hoisted.jobs = [{ ...ROOKIES, status: "failed" }];
    const ui = () => (
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} facts={props.facts} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>
    );
    const view = render(ui());
    const empty = screen.getAllByRole("status").filter((el) => el.textContent === "");
    expect(empty).toHaveLength(1);
    hoisted.plan = PICKED;
    view.rerender(ui());
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(empty[0].isConnected).toBe(true);
    expect(empty[0].textContent).toBe("Copying from Silver Wave");
  });

  it("holds Retry all while the pick is owed, with Build it's reason", () => {
    hoisted.plan = PICKABLE;
    hoisted.jobs = [
      { ...ROOKIES, status: "failed" },
      { ...PARALLEL, status: "failed" },
    ];
    const ui = () => (
      <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
        <BuildStep {...props} facts={props.facts} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>
    );
    const view = render(ui());
    const button = () => screen.getByRole("button", { name: "Retry all" });
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button().getAttribute("aria-describedby")!)?.textContent).toBe(
      "Pick a parallel to copy from first.",
    );
    fireEvent.click(button());
    expect(hoisted.retryAll).not.toHaveBeenCalled();
    // Each row keeps its own Try again.
    expect(screen.getByRole("button", { name: "Try again for Rookies" }).getAttribute("aria-disabled")).toBeNull();
    hoisted.plan = PICKED;
    view.rerender(ui());
    expect(button().getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText("Pick a parallel to copy from first.")).toBeNull();
  });

  it("shows no pick for a no-Base set with no Parallel type rows to choose from", () => {
    hoisted.plan = { parallels: [], truncated: false, sourcePickable: false };
    renderNoBase();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(buildIt().getAttribute("aria-disabled")).toBeNull();
  });

  it("shows no pick for a no-Base set without a Parallel type at all", () => {
    renderNoBase(undefined, { ...(NO_BASE_FACTS as object), parallelType: undefined });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(buildIt().getAttribute("aria-disabled")).toBeNull();
  });

  it("shows no pick once a run exists", () => {
    hoisted.plan = PICKABLE;
    hoisted.jobs = [ROOKIES];
    renderNoBase();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("opened by Attributes with the pick owed, does not start the run on its own", async () => {
    hoisted.plan = PICKABLE;
    renderNoBase(FROM_ATTRIBUTES);
    await act(async () => {});
    expect(hoisted.start).not.toHaveBeenCalled();
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(buildIt().getAttribute("aria-disabled")).toBe("true");
  });

  it("opened by Attributes while the plan is still loading, does not start until it arrives", async () => {
    hoisted.plan = undefined;
    const view = renderNoBase(FROM_ATTRIBUTES);
    await act(async () => {});
    expect(hoisted.start).not.toHaveBeenCalled();
    hoisted.plan = PICKED;
    view.rerender(
      <MemoryRouter initialEntries={[FROM_ATTRIBUTES]}>
        <BuildStep {...props} facts={NO_BASE_FACTS} fetchSettled={hoisted.fetchSettled} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
  });

  it("opened by Attributes, starts by itself once the pick is made, and only once", async () => {
    hoisted.plan = PICKABLE;
    const view = renderNoBase(FROM_ATTRIBUTES);
    await act(async () => {});
    expect(hoisted.start).not.toHaveBeenCalled();
    hoisted.plan = PICKED;
    for (let i = 0; i < 2; i++) {
      view.rerender(
        <MemoryRouter initialEntries={[FROM_ATTRIBUTES]}>
          <BuildStep {...props} facts={NO_BASE_FACTS} fetchSettled={hoisted.fetchSettled} />
        </MemoryRouter>,
      );
    }
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
  });

  it("while the run starts, the ledger lists the picked parallel unindented and the others indented", async () => {
    hoisted.plan = PICKED;
    let finish: () => void = () => {};
    hoisted.start.mockImplementationOnce(() => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
    renderNoBase(FROM_ATTRIBUTES);
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
    const items = Array.from(screen.getByRole("list", { name: "Build results" }).querySelectorAll("li"));
    expect(items.map((li) => li.textContent)).toEqual(["Silver Wave: Waiting", "Bronze Wave: Waiting"]);
    const indented = (li: Element) => li.querySelector(".pl-3") !== null;
    expect(items.map(indented)).toEqual([false, true]);
    finish();
  });
});

describe("Retry all (NEO-1115)", () => {
  const failedRows = () => [
    { ...ROOKIES, status: "failed" as const },
    { ...PARALLEL, status: "failed" as const },
  ];
  const queuedRows = () => failedRows().map((row) => ({ ...row, status: "queued" as const }));
  const ui = () => (
    <MemoryRouter initialEntries={["/catalog/set-builder/set-up?set=set1&step=build"]}>
      <BuildStep {...props} fetchSettled={hoisted.fetchSettled} />
    </MemoryRouter>
  );
  const button = () => screen.getByRole("button", { name: "Retry all" });
  const said = () => screen.queryAllByRole("status").map((el) => el.textContent);
  /** A press whose answer the test hands back when it likes. */
  const held = () => {
    let answer: (value: { retried: number; hasMore: boolean }) => void = () => {};
    hoisted.retryAll.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    return (value: { retried: number; hasMore: boolean }) => act(async () => answer(value));
  };

  it("is not offered for one failed row", () => {
    hoisted.jobs = [{ ...ROOKIES, status: "failed" }];
    render(ui());
    expect(screen.queryByRole("button", { name: "Retry all" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again for Rookies" })).toBeTruthy();
  });

  it("asks once however often it is pressed, and is busy while it runs", async () => {
    hoisted.jobs = failedRows();
    const answer = held();
    render(ui());
    fireEvent.click(button());
    fireEvent.click(button());
    expect(hoisted.retryAll).toHaveBeenCalledTimes(1);
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().getAttribute("aria-disabled")).toBe("true");
    await answer({ retried: 2, hasMore: false });
    expect(button().getAttribute("aria-busy")).toBeNull();
    expect(hoisted.retry).not.toHaveBeenCalled();
  });

  it("announces the result, and puts focus on the headline when the button goes", async () => {
    hoisted.jobs = failedRows();
    const answer = held();
    const view = render(ui());
    // The region is there, empty, before the words arrive.
    const region = screen.getAllByRole("status").find((el) => el.textContent === "")!;
    button().focus();
    fireEvent.click(button());
    hoisted.jobs = queuedRows();
    view.rerender(ui());
    expect(screen.queryByRole("button", { name: "Retry all" })).toBeNull();
    expect(document.activeElement?.textContent).toBe("Building 0 of 2");
    // The rows are Waiting before the press has answered: the same region must still take the words.
    await answer({ retried: 2, hasMore: false });
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe("Trying 2 rows again.");
  });

  it("leaves focus alone when the admin has moved it somewhere else", () => {
    hoisted.jobs = failedRows();
    held();
    const view = render(ui());
    fireEvent.click(button());
    const done = screen.getByRole("button", { name: "Done" });
    done.focus();
    hoisted.jobs = queuedRows();
    view.rerender(ui());
    expect(document.activeElement).toBe(done);
  });

  it.each([
    [{ retried: 1, hasMore: false }, "Trying 1 row again."],
    [{ retried: 0, hasMore: false }, "No rows left to try again."],
    [{ retried: 300, hasMore: true }, "Trying every failed row again."],
  ])("says %o as %s", async (result, words) => {
    hoisted.jobs = failedRows();
    hoisted.retryAll.mockResolvedValue(result);
    render(ui());
    await act(async () => {
      fireEvent.click(button());
    });
    expect(said()).toContain(words);
  });

  it("shows a press that failed, keeps the button, and clears the words on the next press", async () => {
    hoisted.jobs = failedRows();
    hoisted.retryAll.mockRejectedValueOnce(new Error("nope"));
    render(ui());
    await act(async () => {
      fireEvent.click(button());
    });
    expect(screen.getByRole("alert").textContent).toBe("Retry all didn't go through. Press Retry all to try again.");
    // Under the headline, by its button: never below a long ledger, off screen.
    const results = screen.getByRole("list", { name: "Build results" });
    expect(screen.getByRole("alert").compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button().getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(button());
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(hoisted.retryAll).toHaveBeenCalledTimes(2);
  });
});
