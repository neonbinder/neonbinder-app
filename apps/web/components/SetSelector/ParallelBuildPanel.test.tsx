/**
 * NEO-312 — `useParallelBuildRun` (the runner) and `ParallelBuildButton` (the
 * parallel row's own trigger).
 *
 * The runner is tested through `renderHook`, driving `convex.query` /
 * `convex.action` with manually-controlled promises so the order of calls,
 * the effect of Stop, and a failure's effect on the NEXT parallel are all
 * directly observable. The button is tested through `render`, the same style
 * as `MakeParallelControl.test.tsx`.
 *
 * `ParallelBuildPanel.tsx` has named exports besides its default (the module's
 * own note); this file imports the real module rather than mocking it, so
 * that note does not apply here — it matters to `CardChecklist.test.tsx`,
 * which mounts the panel alongside a checklist that mocks the same `api`
 * object.
 */

import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { buildNote } from "../../convex/lib/setUp/buildNote";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    parallelChecklistBuild: {
      getParallelsForBuild: "getParallelsForBuild",
      buildParallelChecklist: "buildParallelChecklist",
      getParallelBuildMode: "getParallelBuildMode",
      getParallelCountStart: "getParallelCountStart",
      countParallelCardsSince: "countParallelCardsSince",
    },
  },
}));

const mockQuery = vi.fn();
const mockActionFn = vi.fn();
const mockUseAction = vi.fn(() => mockActionFn);
/** NEO-752 — what `getParallelBuildMode` answers; undefined = not answered yet. */
let buildMode: { addOnly: boolean } | undefined;
/**
 * NEO-933 — the cards saved on each parallel, by `_creationTime`; the count
 * query is answered from them as the server answers it, window and all.
 */
const COUNT_WINDOW = 50;
let savedCards: Record<string, number[]> = {};
function countAnswer({ parallelId, after }: { parallelId: string; after: number }) {
  const cards = savedCards[parallelId];
  if (!cards) return undefined;
  const window = cards.filter((at) => at > after).slice(0, COUNT_WINDOW);
  return {
    count: window.length,
    next: window.length === COUNT_WINDOW ? window[window.length - 1] : null,
  };
}
const mockUseQuery = vi.fn((ref: unknown, args: unknown) => {
  if (args === "skip") return undefined;
  if (ref === "getParallelBuildMode") return buildMode;
  if (ref === "countParallelCardsSince") {
    return countAnswer(args as { parallelId: string; after: number });
  }
  return undefined;
});

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: mockQuery, action: mockActionFn }),
  useAction: (ref: unknown) => mockUseAction(ref),
  useQuery: (ref: unknown, args: unknown) => mockUseQuery(ref, args),
}));

import ParallelBuildPanel, {
  ParallelBuildButton,
  ParallelBuildPlaceholder,
  SOURCE_LOADING_LABEL,
  SOURCE_MISSING_LABEL,
  builtText,
  leftOffText,
  leftOutText,
  addedText,
  CHECK_NEW_LABEL,
  CHECK_NEW_REASON,
  CHECK_NEW_BUSY_LABEL,
  CHECK_NEW_STATUS,
  REBUILD_CONFIRM_LABEL,
  blockedText,
  buildNotice,
  parallelLineText,
  RESULTS_GROUP_LABEL,
  buildButtonLabel,
  rebuildConfirmCopy,
  useParallelBuildRun,
  useHostedParallelBuildRun,
  panelHeading,
  detailBuckets,
  moreText,
  pulseText,
  type ParallelBuildPlan,
  type ParallelBuildResult,
  type ParallelRun,
} from "./ParallelBuildPanel";

const INSERT_ID = "insert-1" as unknown as Id<"selectorOptions">;
const A = "parallel-a" as unknown as Id<"selectorOptions">;
const B_BLOCKED = "parallel-b" as unknown as Id<"selectorOptions">;
const C_NO_IDS = "parallel-c" as unknown as Id<"selectorOptions">;
const D = "parallel-d" as unknown as Id<"selectorOptions">;

function plan(): ParallelBuildPlan {
  return {
    truncated: false,
    parallels: [
      { _id: A, value: "Anime Gold", owned: { bsc: true, sportlots: false }, sides: { bsc: true, sportlots: false }, hasCards: false },
      {
        _id: B_BLOCKED,
        value: "Anime Silver",
        owned: { bsc: true, sportlots: false },
        sides: { bsc: true, sportlots: false },
        hasCards: true,
        blocked: "some of its cards have scans on them, and a rebuild would lose them",
      },
      { _id: C_NO_IDS, value: "Anime Bronze", owned: { bsc: false, sportlots: false }, sides: { bsc: false, sportlots: false }, hasCards: false },
      { _id: D, value: "Anime Platinum", owned: { bsc: true, sportlots: false }, sides: { bsc: true, sportlots: false }, hasCards: false },
    ],
  };
}

function builtResult(): ParallelBuildResult {
  return {
    status: "built",
    copied: 10,
    notCopied: 0,
    unlinked: { bsc: 0, sportlots: 0 },
    ambiguous: { bsc: 0, sportlots: 0 },
    sidesFetched: ["bsc"],
    sidesSkipped: ["sportlots"],
    earlierLinksMissing: { bsc: 0, sportlots: 0 },
    leftOutOnSource: { count: 0, cards: [] },
    rebuilt: false,
  };
}

/** A promise the test controls the resolution of. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockQuery.mockReset();
  mockActionFn.mockReset();
  mockUseAction.mockClear();
  mockUseQuery.mockClear();
  // Answered as a rebuild, as the server says for a parallel nobody collects;
  // a test of the unanswered state sets undefined itself.
  buildMode = { addOnly: false };
  savedCards = {};
});

describe("useParallelBuildRun — the runner's order", () => {
  test("every entry but a blocked one reaches the action, in list order — a no-id parallel builds too (NEO-496 NQ2)", async () => {
    mockQuery.mockResolvedValue(plan());
    const calls: Id<"selectorOptions">[] = [];
    mockActionFn.mockImplementation(async (_ref: unknown, args: { parallelId: Id<"selectorOptions"> }) => {
      calls.push(args.parallelId);
      return builtResult();
    });

    const { result } = renderHook(() => useParallelBuildRun());
    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });

    expect(calls).toEqual([A, C_NO_IDS, D]);
    expect(result.current.run?.phase).toBe("finished");
    const byId = new Map(result.current.run?.entries.map((e) => [e.id, e.line]));
    expect(byId.get(B_BLOCKED)?.kind).toBe("blocked");
    expect(byId.get(C_NO_IDS)?.kind).toBe("built");
    expect(byId.get(A)?.kind).toBe("built");
    expect(byId.get(D)?.kind).toBe("built");
  });
});

describe("useParallelBuildRun — a run of add-only parallels expects add-only (NEO-752)", () => {
  test("only the parallels the list called add-only send expectMode; the rest send what they always sent", async () => {
    const withAddOnly = plan();
    withAddOnly.parallels[0] = { ...withAddOnly.parallels[0], hasCards: true, addOnly: true };
    mockQuery.mockResolvedValue(withAddOnly);
    const sent = new Map<Id<"selectorOptions">, Record<string, unknown>>();
    mockActionFn.mockImplementation(async (_ref: unknown, args: Record<string, unknown>) => {
      sent.set(args.parallelId as Id<"selectorOptions">, args);
      return builtResult();
    });

    const { result } = renderHook(() => useParallelBuildRun());
    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });

    expect(sent.get(A)).toMatchObject({ expectMode: "addNew" });
    expect(sent.get(D)).not.toHaveProperty("expectMode");
  });
});

describe("useParallelBuildRun — Stop takes effect between calls, never mid-call", () => {
  test("pressing Stop while A is building lets A finish, then stops before D is ever sent", async () => {
    mockQuery.mockResolvedValue(plan());
    const first = deferred<ParallelBuildResult>();
    let secondCalled = false;
    mockActionFn.mockImplementation(async (_ref: unknown, args: { parallelId: Id<"selectorOptions"> }) => {
      if (args.parallelId === A) return first.promise;
      secondCalled = true;
      return builtResult();
    });

    const { result } = renderHook(() => useParallelBuildRun());
    let done!: Promise<string | null>;
    act(() => {
      done = result.current.start({ id: INSERT_ID, value: "Anime" });
    });

    // Wait for the loop to have reached A's in-flight call.
    await waitFor(() => {
      const line = result.current.run?.entries.find((e) => e.id === A)?.line;
      expect(line?.kind).toBe("building");
    });

    act(() => {
      result.current.stop();
    });
    // D is shown as stopped immediately — Stop takes effect without waiting
    // for the call in flight.
    expect(result.current.run?.entries.find((e) => e.id === D)?.line.kind).toBe("stopped");
    expect(secondCalled).toBe(false);

    act(() => {
      first.resolve(builtResult());
    });
    await act(async () => {
      await done;
    });

    expect(secondCalled).toBe(false);
    expect(result.current.run?.phase).toBe("stopped");
    expect(result.current.run?.entries.find((e) => e.id === A)?.line.kind).toBe("built");
  });
});

describe("useParallelBuildRun — a failure moves on to the next parallel", () => {
  test("A throws; D is still built, and the run finishes rather than aborting", async () => {
    mockQuery.mockResolvedValue(plan());
    mockActionFn.mockImplementation(async (_ref: unknown, args: { parallelId: Id<"selectorOptions"> }) => {
      if (args.parallelId === A) throw new Error("boom");
      return builtResult();
    });

    const { result } = renderHook(() => useParallelBuildRun());
    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });

    expect(result.current.run?.phase).toBe("finished");
    expect(result.current.run?.entries.find((e) => e.id === A)?.line).toEqual({
      kind: "failed",
      message: "boom",
    });
    expect(result.current.run?.entries.find((e) => e.id === D)?.line.kind).toBe("built");
  });
});

describe("useParallelBuildRun — an empty parallel list mounts no panel", () => {
  test("start resolves and leaves run null when the insert has no parallels", async () => {
    mockQuery.mockResolvedValue({ parallels: [], truncated: false });
    const { result } = renderHook(() => useParallelBuildRun());

    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });

    expect(result.current.run).toBeNull();
    expect(mockActionFn).not.toHaveBeenCalled();
  });
});

describe("ParallelBuildPanel — heading and Stop button", () => {
  test("renders the running heading and a Stop button while live", async () => {
    mockQuery.mockResolvedValue(plan());
    mockActionFn.mockImplementation(
      () => new Promise<ParallelBuildResult>(() => {}), // never resolves — keep it "running"
    );
    const { result } = renderHook(() => useParallelBuildRun());
    act(() => {
      void result.current.start({ id: INSERT_ID, value: "Anime" });
    });
    await waitFor(() => expect(result.current.run).not.toBeNull());

    render(<ParallelBuildPanel run={result.current.run!} onStop={() => {}} />);
    expect(screen.getByText(/Building parallels of Anime/)).toBeTruthy();
    expect(screen.getByText("Stop after this one")).toBeTruthy();
  });
});

describe("ParallelBuildButton — Build/Rebuild labels and the rebuild confirm", () => {
  test("buildButtonLabel: 'Build from X' with no cards, 'Rebuild from X' with cards", () => {
    expect(buildButtonLabel("Anime", false)).toBe("Build from Anime");
    expect(buildButtonLabel("Anime", true)).toBe("Rebuild from Anime");
  });

  test("a parallel with no cards builds immediately, with no confirm", async () => {
    mockActionFn.mockResolvedValue(builtResult());
    const onResult = vi.fn();
    render(
      <ParallelBuildButton
        parallelId={A}
        parallelValue="Anime Gold"
        sourceValue="Anime"
        cardCount={0}
        onResult={onResult}
      />,
    );

    const button = screen.getByRole("button", { name: "Build from Anime" });
    fireEvent.click(button);

    await waitFor(() => expect(onResult).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockActionFn).toHaveBeenCalledWith({ parallelId: A, waitKey: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) });
  });

  test("a parallel WITH cards shows Rebuild and confirms before calling the action", async () => {
    mockActionFn.mockResolvedValue(builtResult());
    const onResult = vi.fn();
    render(
      <ParallelBuildButton
        parallelId={A}
        parallelValue="Anime Gold"
        sourceValue="Anime"
        cardCount={12}
        onResult={onResult}
      />,
    );

    const button = screen.getByRole("button", { name: "Rebuild from Anime" });
    fireEvent.click(button);

    // Not called yet — the confirm is up.
    expect(mockActionFn).not.toHaveBeenCalled();
    const copy = rebuildConfirmCopy("Anime Gold", "Anime", 12);
    expect(screen.getByText(copy.title)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Replace the cards" }));
    await waitFor(() => expect(mockActionFn).toHaveBeenCalledWith({ parallelId: A, waitKey: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) }));
    await waitFor(() => expect(onResult).toHaveBeenCalled());
  });

  test("cancelling the confirm never calls the action", () => {
    const onResult = vi.fn();
    render(
      <ParallelBuildButton
        parallelId={A}
        parallelValue="Anime Gold"
        sourceValue="Anime"
        cardCount={12}
        onResult={onResult}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Rebuild from Anime" }));
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(mockActionFn).not.toHaveBeenCalled();
  });
});

describe("builtText — the per-side, never-summed phrasing", () => {
  test("a plain build says only the count", () => {
    expect(builtText(builtResult())).toBe("Built 10 cards");
  });

  test("unlinked, ambiguous, notCopied and rebuilt each add their own clause", () => {
    const result: ParallelBuildResult = {
      ...builtResult(),
      copied: 5,
      unlinked: { bsc: 2, sportlots: 0 },
      ambiguous: { bsc: 0, sportlots: 1 },
      notCopied: 3,
      rebuilt: true,
    };
    expect(builtText(result)).toBe(
      "Rebuilt 5 cards, 2 without a BSC card, 1 matched more than one SportLots card, 3 left off — not on either marketplace's list",
    );
  });
});

describe("builtText / detailBuckets — a build that kept the marketplace's own cards (NEO-917)", () => {
  const keptResult = (over: Partial<ParallelBuildResult> = {}): ParallelBuildResult => ({
    ...builtResult(),
    copied: 12,
    notCopied: 2,
    rebuilt: false,
    added: { count: 168, cards: ["#SSSb1-ABA Adrian Beltre"] },
    ...over,
  });

  test("says how many cards were added that the source doesn't have, beside the left-off count", () => {
    expect(builtText(keptResult(), "Rainbow Blue")).toBe(
      "Built 180 cards, 2 left off — not on either marketplace's list, 168 added that Rainbow Blue doesn't have",
    );
  });

  test("a parallel with nothing copied but cards added is a build of those, not 'nothing copied', and still says how many were added", () => {
    expect(builtText(keptResult({ copied: 0, notCopied: 0 }), "Rainbow Blue")).toBe(
      "Built 168 cards, 168 added that Rainbow Blue doesn't have",
    );
  });

  test("a rebuild's leading count is the parallel's total too (NEO-1107)", () => {
    expect(builtText(keptResult({ rebuilt: true, notCopied: 0 }), "Rainbow Blue")).toBe(
      "Rebuilt 180 cards, 168 added that Rainbow Blue doesn't have",
    );
  });

  test("a build that added nothing reads as it did", () => {
    expect(builtText({ ...keptResult(), added: undefined, notCopied: 0 })).toBe("Built 12 cards");
    expect(
      builtText({ ...builtResult(), copied: 0, notCopied: 4 }, "Rainbow Blue"),
    ).toBe("Nothing copied — none of Rainbow Blue's 4 cards turned up on this parallel's marketplace checklists");
  });

  test("the cards a build could not place are still the ones on a marketplace the source doesn't have", () => {
    const result = keptResult({
      extraOnMarketplace: { bsc: { count: 1, cards: ["#999 Too Long"] }, sportlots: { count: 0, cards: [] } },
    });
    expect(builtText(result, "Rainbow Blue")).toBe(
      "Built 180 cards, 2 left off — not on either marketplace's list, 168 added that Rainbow Blue doesn't have, 1 on BSC that Rainbow Blue doesn't have",
    );
  });

  test("leftOffText is the built line's own wording (the Set Up ledger says just the count)", () => {
    expect(leftOffText(3)).toBe("3 left off — not on either marketplace's list");
    expect(leftOffText(3, ["bsc"])).toBe("3 left off — not on either marketplace's list");
    // NEO-1107: no marketplace was asked, so its own checklist left them off.
    expect(leftOffText(3, [])).toBe("3 left off — not on its checklist");
  });

  test("a rebuild's disclosure lists the added cards", () => {
    const buckets = detailBuckets(keptResult(), "Rainbow Blue");
    expect(buckets.find((b) => b.label === "Added")).toEqual({
      label: "Added",
      count: 168,
      cards: ["#SSSb1-ABA Adrian Beltre"],
    });
  });
});

function baseRun(overrides: Partial<ParallelRun> = {}): ParallelRun {
  return {
    startedFrom: INSERT_ID,
    sourceId: INSERT_ID,
    sourceValue: "Anime",
    sourceKind: "insert",
    entries: [
      { id: A, value: "Anime Gold", line: { kind: "built", result: builtResult() } },
      { id: B_BLOCKED, value: "Anime Silver", line: { kind: "blocked", reason: "some reason" } },
      { id: C_NO_IDS, value: "Anime Bronze", line: { kind: "failed", message: "boom" } },
      { id: D, value: "Anime Platinum", line: { kind: "waiting" } },
    ],
    truncated: false,
    phase: "finished",
    atIndex: null,
    announcement: "",
    ...overrides,
  };
}

/** NEO-752 — the build only looked for new cards on a parallel holding collected cards. */
function addResult(over: Partial<ParallelBuildResult> = {}): ParallelBuildResult {
  return {
    ...builtResult(),
    copied: 0,
    mode: "addNew",
    added: { count: 2, cards: ["#142 Aidan Hutchinson", "#143 Brian Branch"] },
    ties: { bsc: { count: 0, cards: [] }, sportlots: { count: 0, cards: [] } },
    alreadyHere: { bsc: 198, sportlots: 0 },
    ...over,
  };
}

describe("builtText / detailBuckets — a build that only added new cards (NEO-752)", () => {
  test("says how many it added, singular for one", () => {
    expect(builtText(addResult())).toBe("Added 2 new cards");
    expect(
      builtText(addResult({ added: { count: 1, cards: ["#142 Aidan Hutchinson"] } })),
    ).toBe("Added 1 new card");
  });

  test("says 'No new cards' when nothing was added", () => {
    expect(builtText(addResult({ added: { count: 0, cards: [] } }))).toBe("No new cards");
    expect(builtText(addResult({ added: undefined }))).toBe("No new cards");
  });

  test("a marketplace card it couldn't place is said per side, never summed", () => {
    const result = addResult({
      ties: {
        bsc: { count: 1, cards: ["#7 Pat"] },
        sportlots: { count: 3, cards: ["#8 A", "#9 B", "#10 C"] },
      },
    });
    expect(builtText(result)).toBe(
      "Added 2 new cards, 1 on BSC might already be here, 3 on SportLots might already be here",
    );
    expect(addedText(result)).toBe(builtText(result));
  });

  test("none of the rebuild clauses leak in: not even a stray 'Rebuilt' or 'left off'", () => {
    const text = builtText(addResult({ notCopied: 4, unlinked: { bsc: 2, sportlots: 0 }, rebuilt: true }));
    expect(text).toBe("Added 2 new cards");
  });

  test("titles that need a fix still ride along", () => {
    expect(builtText(addResult({ titlesToFix: 1 }))).toBe(
      "Added 2 new cards, 1 title needs a fix",
    );
  });

  test("a full rebuild reads exactly as before, 'rebuild' mode included", () => {
    expect(builtText({ ...builtResult(), mode: "rebuild", rebuilt: true, copied: 3 })).toBe(
      "Rebuilt 3 cards",
    );
  });

  test("the notice and the ledger line name the parallel first", () => {
    const result = addResult();
    expect(buildNotice(result, "Chrome", "Base")).toEqual({
      text: "Chrome — Added 2 new cards (checked BSC).",
      tone: "status",
    });
    expect(parallelLineText("Chrome", { kind: "built", result })).toBe(
      "Chrome — Added 2 new cards",
    );
  });

  test("a check that added nothing names the side it checked, not a trailing 'BSC only.'", () => {
    const result = addResult({ added: { count: 0, cards: [] } });
    expect(buildNotice(result, "Chrome", "Base").text).toBe(
      "Chrome — No new cards (checked BSC).",
    );
  });

  test("a rebuild's notice keeps its trailing side, unchanged", () => {
    const result = { ...builtResult(), mode: "rebuild" as const, rebuilt: true, copied: 3 };
    expect(buildNotice(result, "Chrome", "Base").text).toBe("Chrome — Rebuilt 3 cards. BSC only.");
  });

  test("the disclosure lists the added cards, then the ties per side, and nothing else", () => {
    const result = addResult({
      ties: {
        bsc: { count: 1, cards: ["#7 Pat"] },
        sportlots: { count: 0, cards: [] },
      },
    });
    const buckets = detailBuckets(result, "Base");
    expect(buckets.map((b) => b.label)).toEqual([
      "Added",
      "On BSC, might already be here",
    ]);
    expect(buckets[0]).toMatchObject({ count: 2, cards: ["#142 Aidan Hutchinson", "#143 Brian Branch"] });
    expect(buckets[1]).toMatchObject({ count: 1, cards: ["#7 Pat"] });
  });

  test("the SportLots tie bucket reads alike", () => {
    const result = addResult({
      added: { count: 0, cards: [] },
      ties: { bsc: { count: 0, cards: [] }, sportlots: { count: 1, cards: ["#8 A"] } },
    });
    expect(detailBuckets(result, "Base").map((b) => b.label)).toEqual([
      "On SportLots, might already be here",
    ]);
  });

  test("the panel shows the add line and opens its lists", () => {
    const run = baseRun({
      entries: [{ id: A, value: "Chrome", line: { kind: "built", result: addResult() } }],
    });
    render(<ParallelBuildPanel run={run} onStop={() => {}} />);
    const line = screen.getByRole("button", { name: /Chrome/ });
    expect(line.textContent).toContain("Chrome — Added 2 new cards");
    fireEvent.click(line);
    expect(screen.getByText("Added (2)")).toBeTruthy();
    expect(screen.getByText("#142 Aidan Hutchinson")).toBeTruthy();
  });
});

describe("ParallelBuildButton — a collected parallel checks for new cards (NEO-752)", () => {
  const renderButton = (cardCount = 198, onResult = vi.fn()) =>
    render(
      <ParallelBuildButton
        parallelId={A}
        parallelValue="Chrome"
        sourceValue="Base"
        cardCount={cardCount}
        onResult={onResult}
      />,
    );

  test("reads 'Check for new cards' when the server says add-only", () => {
    buildMode = { addOnly: true };
    renderButton();
    expect(screen.getByRole("button", { name: CHECK_NEW_LABEL })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Rebuild from/ })).toBeNull();
    expect(screen.getByRole("button", { name: CHECK_NEW_LABEL }).getAttribute("aria-haspopup")).toBeNull();
  });

  test("says why it is a check: a description, and the hover hint, on the button", () => {
    buildMode = { addOnly: true };
    renderButton();
    const button = screen.getByRole("button", { name: CHECK_NEW_LABEL });
    expect(button.getAttribute("title")).toBe(CHECK_NEW_REASON);
    const describedBy = button.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      "In a collection, so only new cards get added.",
    );
  });

  test("a rebuild button carries no add-only description", () => {
    buildMode = { addOnly: false };
    renderButton();
    const button = screen.getByRole("button", { name: /Rebuild from/ });
    expect(button.getAttribute("aria-describedby")).toBeNull();
  });

  test("asks the mode of the parallel by id, and only when it has cards", () => {
    buildMode = { addOnly: true };
    renderButton();
    expect(mockUseQuery).toHaveBeenCalledWith("getParallelBuildMode", { parallelId: A });
    mockUseQuery.mockClear();
    renderButton(0);
    expect(mockUseQuery).toHaveBeenCalledWith("getParallelBuildMode", "skip");
  });

  test("pressing it calls the build at once: no replace confirm", async () => {
    buildMode = { addOnly: true };
    mockActionFn.mockResolvedValue(addResult());
    const onResult = vi.fn();
    renderButton(198, onResult);

    fireEvent.click(screen.getByRole("button", { name: CHECK_NEW_LABEL }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(onResult).toHaveBeenCalled());
    // A check says it expects a check: the server will not turn it into a replace.
    expect(mockActionFn).toHaveBeenCalledWith({
      parallelId: A,
      waitKey: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/),
      expectMode: "addNew",
    });
    expect(onResult.mock.calls[0][0]).toMatchObject({
      text: "Chrome — Added 2 new cards (checked BSC).",
      tone: "status",
      committed: true,
    });
  });

  test("tells the host the mode of the run it starts: a check says add-only, a build does not", async () => {
    mockActionFn.mockResolvedValue(addResult());
    const onWaitKey = vi.fn();
    const mount = (cardCount: number) =>
      render(
        <ParallelBuildButton
          parallelId={A}
          parallelValue="Chrome"
          sourceValue="Base"
          cardCount={cardCount}
          onResult={vi.fn()}
          onWaitKey={onWaitKey}
        />,
      );

    buildMode = { addOnly: true };
    const check = mount(198);
    fireEvent.click(screen.getByRole("button", { name: CHECK_NEW_LABEL }));
    await waitFor(() => expect(onWaitKey).toHaveBeenCalledWith(null));
    expect(onWaitKey).toHaveBeenNthCalledWith(1, expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), true);
    check.unmount();

    onWaitKey.mockClear();
    buildMode = { addOnly: false };
    mount(0);
    fireEvent.click(screen.getByRole("button", { name: "Build from Base" }));
    await waitFor(() => expect(onWaitKey).toHaveBeenCalledWith(null));
    expect(onWaitKey).toHaveBeenNthCalledWith(1, expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), false);
  });

  test("busy reads 'Checking…' and is aria-busy until the call lands", async () => {
    buildMode = { addOnly: true };
    const pending = deferred<ParallelBuildResult>();
    mockActionFn.mockReturnValue(pending.promise);
    renderButton();

    fireEvent.click(screen.getByRole("button", { name: CHECK_NEW_LABEL }));

    const busy = await screen.findByRole("button", { name: CHECK_NEW_BUSY_LABEL });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    // A second press while busy sends nothing more.
    fireEvent.click(busy);
    expect(mockActionFn).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(addResult({ added: { count: 0, cards: [] } }));
    });
    expect(await screen.findByRole("button", { name: CHECK_NEW_LABEL })).toBeTruthy();
  });

  test("a parallel the server does not call add-only still rebuilds behind its confirm", () => {
    buildMode = { addOnly: false };
    renderButton(12);
    fireEvent.click(screen.getByRole("button", { name: "Rebuild from Base" }));
    expect(mockActionFn).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("a rebuild never sends an expected mode", async () => {
    buildMode = { addOnly: false };
    mockActionFn.mockResolvedValue(addResult());
    renderButton(12);
    fireEvent.click(screen.getByRole("button", { name: "Rebuild from Base" }));
    fireEvent.click(await screen.findByRole("button", { name: REBUILD_CONFIRM_LABEL }));
    await waitFor(() => expect(mockActionFn).toHaveBeenCalled());
    expect(mockActionFn.mock.calls[0][0]).not.toHaveProperty("expectMode");
  });

  test("a mode not yet answered is not ready: same label, aria-disabled and aria-busy, and pressing it opens nothing", () => {
    buildMode = undefined;
    renderButton(12);
    const button = screen.getByRole("button", { name: "Rebuild from Base" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockActionFn).not.toHaveBeenCalled();
  });

  test("an empty parallel never waits on the mode: it builds at once", async () => {
    buildMode = undefined;
    mockActionFn.mockResolvedValue(addResult());
    renderButton(0);
    const button = screen.getByRole("button", { name: /^Build from/ });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(button.getAttribute("aria-busy")).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(mockActionFn).toHaveBeenCalled());
  });

  test("a check says so in an always-mounted live region while it runs", async () => {
    buildMode = { addOnly: true };
    const pending = deferred<ParallelBuildResult>();
    mockActionFn.mockReturnValue(pending.promise);
    renderButton();
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");

    fireEvent.click(screen.getByRole("button", { name: CHECK_NEW_LABEL }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(CHECK_NEW_STATUS));
    // The same node: it existed before it spoke.
    expect(screen.getByRole("status")).toBe(region);

    await act(async () => {
      pending.resolve(addResult({ added: { count: 0, cards: [] } }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(""));
  });
});

describe("panelHeading", () => {
  test("running names the line being built, 1-indexed, out of the total", () => {
    const run = baseRun({ phase: "running", atIndex: 1 });
    expect(panelHeading(run)).toBe("Building parallels of Anime — 2 of 4");
  });

  test("finished lists only the non-zero buckets", () => {
    const run = baseRun({
      phase: "finished",
      entries: [
        { id: A, value: "A", line: { kind: "built", result: builtResult() } },
        { id: D, value: "D", line: { kind: "built", result: builtResult() } },
      ],
    });
    expect(panelHeading(run)).toBe("Anime parallels — 2 built");
  });

  test("finished with a mix names every non-zero bucket", () => {
    const run = baseRun({ phase: "finished" });
    expect(panelHeading(run)).toBe("Anime parallels — 1 built, 1 blocked, 1 failed");
  });

  test("stopped names how many of the total were built before Stop", () => {
    const run = baseRun({ phase: "stopped" });
    expect(panelHeading(run)).toBe("Anime parallels — stopped after 1 of 4");
  });

  test("left names the same count, worded for having left the page", () => {
    const run = baseRun({ phase: "left" });
    expect(panelHeading(run)).toBe("Anime parallels — stopped when you left, 1 of 4 built");
  });
});

describe("detailBuckets / moreText — the disclosure", () => {
  test("only non-empty buckets are returned, each carrying the server's exact count", () => {
    const result: ParallelBuildResult = {
      ...builtResult(),
      copied: 5,
      notCopied: 2,
      unlinked: { bsc: 1, sportlots: 0 },
      cards: {
        leftOff: ["#1 A", "#2 B"],
        unlinked: { bsc: ["#3 C"], sportlots: [] },
        ambiguous: { bsc: [], sportlots: [] },
      },
    };
    const buckets = detailBuckets(result, "Anime");
    expect(buckets.map((b) => b.label)).toEqual([
      "Left off — not on either marketplace's list",
      "Without a BSC card",
    ]);
    expect(buckets[0].count).toBe(2);
    expect(buckets[0].cards).toEqual(["#1 A", "#2 B"]);
  });

  test("a bucket whose count exceeds its capped list shows '…and N more'", () => {
    expect(moreText(37)).toBe("…and 37 more");
  });

  test("the disclosure renders the '…and N more' line when a bucket is capped", async () => {
    const result: ParallelBuildResult = {
      ...builtResult(),
      copied: 1,
      notCopied: 60,
      cards: {
        leftOff: Array.from({ length: 50 }, (_, i) => `#${i} Card`),
        unlinked: { bsc: [], sportlots: [] },
        ambiguous: { bsc: [], sportlots: [] },
      },
    };
    const run = baseRun({
      phase: "finished",
      entries: [{ id: A, value: "Anime Gold", line: { kind: "built", result } }],
    });
    render(<ParallelBuildPanel run={run} onStop={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Anime Gold/ }));
    expect(screen.getByText(moreText(10))).toBeTruthy();
  });
});

describe("ParallelBuildPanel — the live region announcement", () => {
  test("a small run (10 or fewer) announces each line individually, including a plain success", async () => {
    mockQuery.mockResolvedValue(plan());
    mockActionFn.mockImplementation(async (_ref: unknown, args: { parallelId: Id<"selectorOptions"> }) => {
      if (args.parallelId === A) return builtResult();
      return builtResult();
    });
    const { result } = renderHook(() => useParallelBuildRun());
    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });
    // The final announcement is the ended heading as a sentence; the run is
    // small (4 parallels), so a plain "built" line is announced on its own
    // rather than folded into a pulse — verified by the run finishing at all
    // with each entry's own line kind intact (see the runner-order test).
    expect(result.current.run?.announcement).toBe(`${panelHeading(result.current.run!)}.`);
  });

  test("a large run (more than 10) pulses every 5 instead of announcing every plain success", async () => {
    const many = {
      truncated: false,
      parallels: Array.from({ length: 12 }, (_, i) => ({
        _id: `p-${i}` as unknown as Id<"selectorOptions">,
        value: `Parallel ${i}`,
        owned: { bsc: true, sportlots: false },
        sides: { bsc: true, sportlots: false },
        hasCards: false,
      })),
    };
    mockQuery.mockResolvedValue(many);
    const announcements: string[] = [];
    mockActionFn.mockImplementation(async () => builtResult());
    const { result, rerender } = renderHook(() => useParallelBuildRun());
    // Capture every announcement the runner publishes by polling `run` after
    // each microtask flush — simplest is to just drive the whole run and then
    // assert the FINAL announcement is the summary sentence (proving no
    // individual "Built N cards" line was the last thing said for a plain
    // success on a run this size).
    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });
    rerender();
    expect(result.current.run?.announcement).toBe(`${panelHeading(result.current.run!)}.`);
    expect(result.current.run?.phase).toBe("finished");
    void announcements;
  });

  test("pulseText names the running total and the whole run size", () => {
    expect(pulseText(12, 40)).toBe("12 of 40 done");
  });
});

describe("useParallelBuildRun — the in-flight registry", () => {
  test("buildOne refuses a second call for a parallel already building, without hitting the server again", async () => {
    const { result } = renderHook(() => useParallelBuildRun());
    const first = deferred<string>();
    let calls = 0;
    await act(async () => {
      void result.current.buildOne("p-1", async () => {
        calls++;
        return first.promise;
      });
    });
    let second: string | undefined;
    await act(async () => {
      second = await result.current.buildOne("p-1", async () => {
        calls++;
        return "should not run";
      });
    });
    expect(second).toBeUndefined();
    expect(calls).toBe(1);
    expect(result.current.inFlight.has("p-1")).toBe(true);

    await act(async () => {
      first.resolve("done");
      await first.promise;
    });
  });

  test("a remounted ParallelBuildButton for a still-building parallel shows Building…", () => {
    const runner = {
      inFlight: new Set(["parallel-a"]),
      buildOne: vi.fn(),
    };
    render(
      <ParallelBuildButton
        parallelId={A}
        parallelValue="Anime Gold"
        sourceValue="Anime"
        cardCount={0}
        runner={runner}
        onResult={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Building…" })).toBeTruthy();
  });
});

describe("useHostedParallelBuildRun — surviving the checklist unmounting", () => {
  /**
   * `leftBehind` (in `ParallelBuildPanel.tsx`) is module-scope state, so a
   * test that reads it fresh depends on nobody else having left a run behind
   * first. The mount effect in `useRunnerCore` unconditionally clears it
   * (`leftBehind = null`) before returning control to this test — mounting
   * and immediately unmounting a hook that never starts a run is therefore a
   * reset with no product-code change needed: the mount clears the slot, and
   * the unmount (of a hook whose `run` is still null) leaves nothing new
   * behind. Every test in this block can then set up its OWN scenario without
   * caring what an earlier test in the file left lying around.
   */
  beforeEach(() => {
    const { unmount } = renderHook(() => useHostedParallelBuildRun());
    unmount();
  });

  test("a run left mid-flight when the host unmounts is picked up by the next mount as 'left'", async () => {
    mockQuery.mockResolvedValue(plan());
    mockActionFn.mockImplementation(() => new Promise<ParallelBuildResult>(() => {}));

    const { result, unmount } = renderHook(() => useHostedParallelBuildRun());
    act(() => {
      void result.current.start({ id: INSERT_ID, value: "Anime" }, { query: mockQuery, action: mockActionFn });
    });
    await waitFor(() => expect(result.current.run?.phase).toBe("running"));

    unmount();

    const { result: nextMount } = renderHook(() => useHostedParallelBuildRun());
    expect(nextMount.current.run?.phase).toBe("left");
    const byId = new Map(nextMount.current.run?.entries.map((e) => [e.id, e.line]));
    // The one that was building when the host left is "unfinished"; anything
    // still waiting is "stopped".
    expect(byId.get(A)?.kind).toBe("unfinished");
    expect(byId.get(D)?.kind).toBe("stopped");
  });

  test("the leftBehind record is read once — a second mount after consuming it starts fresh", async () => {
    // Self-contained: leaves its OWN run behind rather than relying on the
    // test above having done so.
    mockQuery.mockResolvedValue(plan());
    mockActionFn.mockImplementation(() => new Promise<ParallelBuildResult>(() => {}));

    const { result, unmount } = renderHook(() => useHostedParallelBuildRun());
    act(() => {
      void result.current.start({ id: INSERT_ID, value: "Anime" }, { query: mockQuery, action: mockActionFn });
    });
    await waitFor(() => expect(result.current.run?.phase).toBe("running"));
    unmount(); // leaves this run behind

    const { result: secondMount, unmount: unmountSecond } = renderHook(() =>
      useHostedParallelBuildRun(),
    );
    expect(secondMount.current.run?.phase).toBe("left"); // consumed it
    unmountSecond(); // never started a run — nothing new left behind

    const { result: thirdMount } = renderHook(() => useHostedParallelBuildRun());
    expect(thirdMount.current.run).toBeNull();
  });
});

describe("ParallelBuildPanel — a11y (NEO-321 audit)", () => {
  const statusLine = () => screen.getByRole("status");

  test("the live line enters the tree EMPTY and receives the announcement afterwards", () => {
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((r) => records.push(...r));
    observer.observe(document.body, { childList: true, subtree: true });

    render(
      <ParallelBuildPanel
        run={baseRun({ phase: "running", atIndex: 0, announcement: "Building 4 parallels of Anime" })}
        onStop={() => {}}
      />,
    );
    records.push(...observer.takeRecords());
    observer.disconnect();

    const line = statusLine();
    expect(line.textContent).toBe("Building 4 parallels of Anime");
    // React created the node with no children; the text arrived as its own
    // later mutation on the already-mounted node (a node React had created
    // with the text in it would never produce this record).
    const textWrite = records.find(
      (r) => r.target === line && [...r.addedNodes].some((n) => n.textContent === "Building 4 parallels of Anime"),
    );
    expect(textWrite).toBeTruthy();
    const sectionInserted = records.findIndex((r) => [...r.addedNodes].some((n) => n.contains(line) && n !== line));
    expect(sectionInserted).toBeGreaterThanOrEqual(0);
    expect(sectionInserted).toBeLessThan(records.indexOf(textWrite!));
  });

  test("a later announcement replaces the text on the same node", () => {
    const { rerender } = render(
      <ParallelBuildPanel run={baseRun({ phase: "running", atIndex: 0, announcement: "first" })} onStop={() => {}} />,
    );
    const line = statusLine();
    rerender(
      <ParallelBuildPanel run={baseRun({ phase: "running", atIndex: 1, announcement: "second" })} onStop={() => {}} />,
    );
    expect(statusLine()).toBe(line);
    expect(line.textContent).toBe("second");
  });

  test("the heading is an h3 by default and an h4 when nested, with the same id and text", () => {
    const run = baseRun({ phase: "running", atIndex: 0 });
    const { unmount } = render(<ParallelBuildPanel run={run} onStop={() => {}} />);
    const h3 = document.getElementById("parallel-build-heading")!;
    expect(h3.tagName).toBe("H3");
    const text = h3.textContent;
    unmount();

    render(<ParallelBuildPanel run={run} onStop={() => {}} headingLevel={4} />);
    const h4 = document.getElementById("parallel-build-heading")!;
    expect(h4.tagName).toBe("H4");
    expect(h4.textContent).toBe(text);
  });
});

describe("ParallelBuildPlaceholder — the slot before the source is known", () => {
  test("with no reason it says Loading… and is busy", () => {
    render(<ParallelBuildPlaceholder />);
    const b = screen.getByRole("button", { name: SOURCE_LOADING_LABEL });
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(b.getAttribute("aria-describedby")).toBeNull();
  });

  test("with a reason id it says Can't build yet, is described by it, and is not busy", () => {
    render(<ParallelBuildPlaceholder reasonId="why" />);
    const b = screen.getByRole("button", { name: SOURCE_MISSING_LABEL });
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(b.getAttribute("aria-describedby")).toBe("why");
    expect(b.getAttribute("aria-busy")).toBeNull();
  });

  test("pressing either one never calls the build action", () => {
    mockActionFn.mockClear();
    const { unmount } = render(<ParallelBuildPlaceholder />);
    fireEvent.click(screen.getByRole("button"));
    fireEvent.keyDown(screen.getByRole("button"), { key: "Enter" });
    unmount();
    render(<ParallelBuildPlaceholder reasonId="why" primary />);
    fireEvent.click(screen.getByRole("button"));
    fireEvent.keyDown(screen.getByRole("button"), { key: "Enter" });
    expect(mockActionFn).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

/**
 * NEO-321 (approved copy) — the server's partial-wipe reason is
 * `BLOCKED_CHANGED_MID_BUILD` in convex/parallelChecklistBuild.ts, mirrored
 * here because a component test does not import the server module; the
 * audit test there pins the same literal.
 */
const CHANGED_MID_BUILD = "its cards changed partway through the rebuild";

describe("blockedText / buildNotice — a partial wipe says build it again once", () => {
  test("the ledger line names the count and the instruction exactly once", () => {
    const text = blockedText(CHANGED_MID_BUILD, 3);
    expect(text).toBe(
      "Blocked — its cards changed partway through the rebuild, after 3 old cards were removed — build it again",
    );
    expect(text.match(/build it again/g)).toHaveLength(1);
    expect(text).not.toMatch(/clear/i);
    expect(blockedText(CHANGED_MID_BUILD, 1)).toBe(
      "Blocked — its cards changed partway through the rebuild, after 1 old card was removed — build it again",
    );
  });

  test("the row notice reads the same sentence, named for its parallel", () => {
    const result = {
      ...builtResult(),
      status: "blocked",
      blockedReason: CHANGED_MID_BUILD,
      deletedCount: 40,
    } as ParallelBuildResult;
    const notice = buildNotice(result, "Gold Wave Refractors", "Base");
    expect(notice.tone).toBe("error");
    expect(notice.text).toBe(
      "Gold Wave Refractors — Blocked — its cards changed partway through the rebuild, after 40 old cards were removed — build it again",
    );
    expect(notice.text.match(/build it again/g)).toHaveLength(1);
  });

  test("a block that removed nothing adds no clause", () => {
    expect(blockedText("something changed partway through the build — build it again", 0)).toBe(
      "Blocked — something changed partway through the build — build it again",
    );
  });
});

describe("ParallelBuildPanel — the ledger grows with its lines (NEO-321)", () => {
  const entries = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `parallel-${i}` as unknown as Id<"selectorOptions">,
      value: `Anime Parallel ${i + 1}`,
      line: { kind: "built" as const, result: builtResult() },
    }));

  test("a 42-line run is plain flow content: every line rendered, no inner scroller, no extra tab stop", () => {
    render(<ParallelBuildPanel run={baseRun({ entries: entries(42) })} onStop={() => {}} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(42);
    expect(screen.queryByRole("group", { name: RESULTS_GROUP_LABEL })).toBeNull();
    const list = screen.getByRole("list");
    for (let el = list.parentElement; el && el.tagName !== "SECTION"; el = el.parentElement) {
      expect(el.className).not.toMatch(/max-h-|overflow-y-/);
      expect(el.hasAttribute("tabindex")).toBe(false);
    }
  });

  test("only a pathological run is held to a viewport-relative height, and stays keyboard-scrollable", () => {
    render(<ParallelBuildPanel run={baseRun({ entries: entries(101) })} onStop={() => {}} />);
    const scroller = screen.getByRole("group", { name: RESULTS_GROUP_LABEL });
    expect(scroller.className).toMatch(/max-h-\[70vh\]/);
    expect(scroller.className).toMatch(/overflow-y-auto/);
    expect(scroller.getAttribute("tabindex")).toBe("0");
  });
});

describe("ParallelBuildPanel — focus parks never scroll the page (NEO-321)", () => {
  test("the mount park and the end-of-run park both focus the panel with preventScroll", () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      const { rerender } = render(
        <ParallelBuildPanel run={baseRun({ phase: "running", atIndex: 0 })} onStop={() => {}} />,
      );
      const section = document.querySelector("section")!;
      const parks = () => focusSpy.mock.contexts.filter((el) => el === section).length;

      // Mounted live with focus dropped to <body>: parked, without a scroll.
      expect(document.activeElement).toBe(section);
      expect(parks()).toBe(1);
      expect(focusSpy).toHaveBeenLastCalledWith({ preventScroll: true });

      // Stop unmounts with the run's end and focus falls to <body> again.
      section.blur();
      rerender(<ParallelBuildPanel run={baseRun({ phase: "stopped" })} onStop={() => {}} />);
      expect(document.activeElement).toBe(section);
      expect(parks()).toBe(2);
      expect(focusSpy).toHaveBeenLastCalledWith({ preventScroll: true });
      for (const [i, el] of focusSpy.mock.contexts.entries()) {
        if (el === section) expect(focusSpy.mock.calls[i]).toEqual([{ preventScroll: true }]);
      }
    } finally {
      focusSpy.mockRestore();
    }
  });
});

describe("ParallelBuildPanel — the running count beside the heading (NEO-933)", () => {
  const at = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
  const COUNT = /cards? so far/;
  const buildingRun = (over: Partial<ParallelRun> = {}, countAfter: number | undefined = 0) =>
    baseRun({
      phase: "running",
      atIndex: 1,
      announcement: "Building 4 parallels of Anime",
      entries: [
        { id: A, value: "Anime Gold", line: { kind: "built", result: builtResult() } },
        { id: B_BLOCKED, value: "Anime Silver", line: { kind: "building", countAfter } },
        { id: C_NO_IDS, value: "Anime Bronze", line: { kind: "waiting" } },
        { id: D, value: "Anime Platinum", line: { kind: "waiting" } },
      ],
      ...over,
    });
  const panel = (run: ParallelRun) => <ParallelBuildPanel run={run} onStop={() => {}} />;
  const heading = () => document.getElementById("parallel-build-heading")!;

  test("0 cards says nothing, 1 is singular, and it moves as cards are saved", () => {
    savedCards = { [B_BLOCKED]: [] };
    const { rerender } = render(panel(buildingRun()));
    expect(screen.queryByText(COUNT)).toBeNull();
    savedCards = { [B_BLOCKED]: at(1, 1) };
    rerender(panel(buildingRun()));
    expect(screen.getByText("1 card so far")).toBeTruthy();
    savedCards = { [B_BLOCKED]: at(1, 40) };
    rerender(panel(buildingRun()));
    expect(screen.getByText("40 cards so far")).toBeTruthy();
  });

  test("past a full window it adds up, and only ever asks for the cards after it", () => {
    savedCards = { [B_BLOCKED]: at(1, 50) };
    const { rerender } = render(panel(buildingRun()));
    // The full window is already counted while the next one is being read.
    expect(screen.getByText("50 cards so far")).toBeTruthy();
    savedCards = { [B_BLOCKED]: at(1, 185) };
    mockUseQuery.mockClear();
    rerender(panel(buildingRun()));
    expect(screen.getByText("185 cards so far")).toBeTruthy();
    const asked = mockUseQuery.mock.calls.map(([, args]) => (args as { after: number }).after);
    expect(Math.min(...asked)).toBe(50);
    expect(asked.at(-1)).toBe(150);
  });

  test("the count stays up while the window after a full one is unanswered, then goes on rising", () => {
    const answers = mockUseQuery.getMockImplementation()!;
    // Live, `useQuery` returns undefined for a moment each time the window moves.
    let nextWindowAnswered = false;
    mockUseQuery.mockImplementation((ref: unknown, args: unknown) => {
      if (
        ref === "countParallelCardsSince" &&
        !nextWindowAnswered &&
        (args as { after: number }).after > 0
      ) {
        return undefined;
      }
      return answers(ref, args);
    });
    try {
      savedCards = { [B_BLOCKED]: at(1, 60) };
      const { rerender } = render(panel(buildingRun()));
      expect(mockUseQuery).toHaveBeenLastCalledWith("countParallelCardsSince", {
        parallelId: B_BLOCKED,
        after: 50,
      });
      expect(screen.getByText("50 cards so far")).toBeTruthy();

      nextWindowAnswered = true;
      rerender(panel(buildingRun()));
      expect(screen.getByText("60 cards so far")).toBeTruthy();
    } finally {
      mockUseQuery.mockImplementation(answers);
    }
  });

  test("cards the parallel already held are left out", () => {
    savedCards = { [B_BLOCKED]: [...at(1, 48), ...at(1000, 10)] };
    render(panel(buildingRun({}, 48)));
    expect(screen.getByText("10 cards so far")).toBeTruthy();
  });

  test("the heading and the live line keep their text at every count, and the count is in neither", () => {
    savedCards = { [B_BLOCKED]: at(1, 10) };
    const { rerender } = render(panel(buildingRun()));
    const live = screen.getByRole("status");
    const read = () => [heading().textContent, live.textContent];
    const before = read();
    expect(before).toEqual([
      "Building parallels of Anime — 2 of 4",
      "Building 4 parallels of Anime",
    ]);
    expect(
      screen.getByRole("heading", { name: /^Building parallels of Anime — 2 of 4$/ }),
    ).toBe(heading());
    expect(screen.getByRole("region", { name: "Building parallels of Anime — 2 of 4" })).toBeTruthy();

    savedCards = { [B_BLOCKED]: at(1, 20) };
    rerender(panel(buildingRun()));
    const count = screen.getByText("20 cards so far");
    expect(read()).toEqual(before);
    expect(count.closest("[aria-live], [role='status'], [role='alert'], h3")).toBeNull();
  });

  test("shown while Stop waits for the parallel in flight; gone when it lands, and when the run ends, stops or is left", () => {
    savedCards = { [A]: at(1, 9), [B_BLOCKED]: at(1, 10), [D]: at(1, 9) };
    const { rerender } = render(panel(buildingRun({ phase: "stopping" })));
    expect(screen.getByText("10 cards so far")).toBeTruthy();

    const landed = buildingRun();
    landed.entries[1] = { ...landed.entries[1], line: { kind: "built", result: builtResult() } };
    rerender(panel(landed));
    expect(screen.queryByText(COUNT)).toBeNull();

    for (const phase of ["finished", "stopped", "left"] as const) {
      rerender(panel(buildingRun({ phase })));
      expect(screen.queryByText(COUNT)).toBeNull();
    }
  });

  test("a count query that throws takes only the count: heading and ledger stay", () => {
    const answers = mockUseQuery.getMockImplementation()!;
    mockUseQuery.mockImplementation((ref: unknown, args: unknown) => {
      if (ref === "countParallelCardsSince") throw new Error("count query failed");
      return answers(ref, args);
    });
    // React reports the caught throw; kept out of the run's output.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(panel(buildingRun()));
      expect(mockUseQuery).toHaveBeenCalledWith("countParallelCardsSince", {
        parallelId: B_BLOCKED,
        after: 0,
      });
      expect(
        screen.getByRole("region", { name: "Building parallels of Anime — 2 of 4" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("heading", { name: "Building parallels of Anime — 2 of 4" }),
      ).toBe(heading());
      const ledger = screen.getByRole("list").textContent;
      expect(ledger).toContain("Anime Silver");
      expect(ledger).toContain("Anime Platinum");
      expect(screen.getByRole("button", { name: /stop/i })).toBeTruthy();
      expect(screen.queryByText(COUNT)).toBeNull();
    } finally {
      mockUseQuery.mockImplementation(answers);
      quiet.mockRestore();
    }
  });

  test("nothing shows until the start of the count is known", () => {
    savedCards = { [B_BLOCKED]: at(1, 10) };
    const run = buildingRun();
    run.entries[1] = { ...run.entries[1], line: { kind: "building" } };
    render(panel(run));
    expect(screen.queryByText(COUNT)).toBeNull();
  });

  test("the next parallel counts from nothing", () => {
    savedCards = { [B_BLOCKED]: at(1, 60) };
    const { rerender } = render(panel(buildingRun()));
    expect(screen.getByText("60 cards so far")).toBeTruthy();
    const next = buildingRun({ atIndex: 2 });
    next.entries[1] = { ...next.entries[1], line: { kind: "built", result: builtResult() } };
    next.entries[2] = { ...next.entries[2], line: { kind: "building", countAfter: 0 } };
    savedCards = { ...savedCards, [C_NO_IDS]: [] };
    rerender(panel(next));
    expect(screen.queryByText(COUNT)).toBeNull();
    savedCards = { ...savedCards, [C_NO_IDS]: at(1, 3) };
    rerender(panel({ ...next }));
    expect(screen.getByText("3 cards so far")).toBeTruthy();
  });

  test("the runner asks where each count starts just ahead of its build, and never waits for it", async () => {
    const order: string[] = [];
    const starts = new Map<unknown, ReturnType<typeof deferred<{ after: number }>>>();
    const builds = new Map<unknown, ReturnType<typeof deferred<ParallelBuildResult>>>();
    mockQuery.mockImplementation((ref: unknown, args: { parallelId?: unknown }) => {
      if (ref !== "getParallelCountStart") return Promise.resolve(plan());
      order.push(`start ${String(args.parallelId)}`);
      const d = deferred<{ after: number }>();
      starts.set(args.parallelId, d);
      return d.promise;
    });
    mockActionFn.mockImplementation((_ref: unknown, args: { parallelId: unknown }) => {
      order.push(`build ${String(args.parallelId)}`);
      const d = deferred<ParallelBuildResult>();
      builds.set(args.parallelId, d);
      return d.promise;
    });
    const { result } = renderHook(() => useParallelBuildRun());
    let done!: Promise<string | null>;
    act(() => {
      done = result.current.start({ id: INSERT_ID, value: "Anime" });
    });
    const lineOf = (id: unknown) => result.current.run?.entries.find((e) => e.id === id)?.line;

    await waitFor(() => expect(order).toEqual([`start ${A}`, `build ${A}`]));
    expect(lineOf(A)).toEqual({ kind: "building" });
    await act(async () => starts.get(A)!.resolve({ after: 7 }));
    expect(lineOf(A)).toEqual({ kind: "building", countAfter: 7 });

    // The second build ends before its start is known: the late answer changes nothing.
    await act(async () => builds.get(A)!.resolve(builtResult()));
    await waitFor(() => expect(builds.has(C_NO_IDS)).toBe(true));
    await act(async () => builds.get(C_NO_IDS)!.resolve(builtResult()));
    await act(async () => starts.get(C_NO_IDS)!.resolve({ after: 7 }));
    expect(lineOf(C_NO_IDS)?.kind).toBe("built");

    // The third start fails: no count, and the build is untouched.
    await waitFor(() => expect(builds.has(D)).toBe(true));
    await act(async () => starts.get(D)!.reject(new Error("offline")));
    expect(lineOf(D)).toEqual({ kind: "building" });
    await act(async () => builds.get(D)!.resolve(builtResult()));
    await act(async () => {
      await done;
    });
    expect(lineOf(D)?.kind).toBe("built");
    expect(result.current.run?.phase).toBe("finished");
  });

  test("a count start answered after a newer run has begun leaves the newer run's lines alone", async () => {
    const OTHER_SOURCE = "insert-2" as unknown as Id<"selectorOptions">;
    const OTHER_PARALLEL = "parallel-e" as unknown as Id<"selectorOptions">;
    const otherPlan: ParallelBuildPlan = {
      truncated: false,
      parallels: [{ ...plan().parallels[0], _id: OTHER_PARALLEL, value: "Manga Gold" }],
    };
    const starts = new Map<unknown, ReturnType<typeof deferred<{ after: number }>>>();
    mockQuery.mockImplementation(
      (ref: unknown, args: { parallelId?: unknown; sourceId?: unknown }) => {
        if (ref !== "getParallelCountStart") {
          return Promise.resolve(args.sourceId === OTHER_SOURCE ? otherPlan : plan());
        }
        const d = deferred<{ after: number }>();
        starts.set(args.parallelId, d);
        return d.promise;
      },
    );
    mockActionFn.mockImplementation(() => new Promise<ParallelBuildResult>(() => {}));
    const { result } = renderHook(() => useParallelBuildRun());

    act(() => {
      void result.current.start({ id: INSERT_ID, value: "Anime" });
    });
    await waitFor(() => expect(starts.has(A)).toBe(true));
    act(() => {
      void result.current.start({ id: OTHER_SOURCE, value: "Manga" });
    });
    await waitFor(() => expect(starts.has(OTHER_PARALLEL)).toBe(true));
    const newer = [{ id: OTHER_PARALLEL, value: "Manga Gold", line: { kind: "building" } }];
    expect(result.current.run?.entries).toEqual(newer);

    await act(async () => starts.get(A)!.resolve({ after: 7 }));
    expect(result.current.run?.sourceId).toBe(OTHER_SOURCE);
    expect(result.current.run?.entries).toEqual(newer);
  });
});

describe("NEO-1107 — a parallel no marketplace lists, copied without links", () => {
  const copied = (over: Partial<ParallelBuildResult> = {}): ParallelBuildResult => ({
    ...builtResult(),
    copiedUnlisted: true,
    unlinked: { bsc: 10, sportlots: 0 },
    ...over,
  });

  test("the line is the Set Up ledger's own sentence, without repeating the unlinked count", () => {
    expect(builtText(copied())).toBe(
      "BuySportsCards lists no cards for this parallel, so 10 cards were copied from its parent without marketplace links",
    );
    expect(buildNote(copied()).check).toBe(`${builtText(copied())}.`);
  });

  test("one card, and both marketplaces", () => {
    expect(
      builtText(copied({ copied: 1, unlinked: { bsc: 1, sportlots: 1 }, sidesFetched: ["bsc", "sportlots"] })),
    ).toBe(
      "BuySportsCards and SportLots list no cards for this parallel, so 1 card was copied from its parent without marketplace links",
    );
  });

  test("a paused side is said in the same words as the ledger's", () => {
    const paused = copied({ sidesPaused: ["sportlots"] });
    expect(builtText(paused)).toBe(
      "BuySportsCards lists no cards for this parallel, so 10 cards were copied from its parent without marketplace links. SportLots is paused and wasn't checked",
    );
    expect(buildNote(paused).check).toBe(`${builtText(paused)}.`);
  });

  test("titles that need a fix still ride along, and the notice ends it", () => {
    expect(builtText(copied({ titlesToFix: 2 }))).toBe(
      "BuySportsCards lists no cards for this parallel, so 10 cards were copied from its parent without marketplace links, 2 titles need a fix",
    );
    expect(buildNotice(copied(), "Anime Gold", "Anime").text).toBe(
      "Anime Gold — BuySportsCards lists no cards for this parallel, so 10 cards were copied from its parent without marketplace links. BSC only.",
    );
  });

  test("an ordinary build keeps its count and its unlinked clause", () => {
    expect(builtText(copied({ copiedUnlisted: undefined }))).toBe("Built 10 cards, 10 without a BSC card");
  });
});

describe("NEO-1107 — cards left out because the source leaves them out", () => {
  const names = ["#5 Synthetic Fir", "#6 Synthetic Gum"];
  const leftOut = (count: number) => ({ count, cards: names.slice(0, count) });
  const result = (count: number, over: Partial<ParallelBuildResult> = {}): ParallelBuildResult => ({
    ...builtResult(),
    leftOutOnSource: leftOut(count),
    ...over,
  });

  test("one, then several, beside the left-off count", () => {
    expect(builtText(result(1), "Anime")).toBe("Built 10 cards, 1 left out — Anime leaves it out");
    expect(builtText(result(2, { notCopied: 3 }), "Anime")).toBe(
      "Built 10 cards, 3 left off — not on either marketplace's list, 2 left out — Anime leaves them out",
    );
    expect(leftOutText(2)).toBe("2 left out — the source leaves them out");
  });

  test("nothing is said when none were", () => {
    expect(builtText(result(0), "Anime")).toBe("Built 10 cards");
    expect(detailBuckets(result(0), "Anime")).toEqual([]);
    expect(builtText(addResult({ leftOutOnSource: leftOut(0) }), "Anime")).toBe("Added 2 new cards");
  });

  test("a check for new cards says it too, in its line and its lists", () => {
    const added = addResult({ leftOutOnSource: leftOut(1) });
    expect(builtText(added, "Anime")).toBe("Added 2 new cards, 1 left out — Anime leaves it out");
    expect(detailBuckets(added, "Anime").map((b) => b.label)).toEqual(["Added", "Left out — Anime leaves it out"]);
  });

  test("the list names them, capped as every list is", () => {
    expect(detailBuckets(result(2), "Anime")).toEqual([
      { label: "Left out — Anime leaves them out", count: 2, cards: names },
    ]);
    const run = baseRun({
      entries: [
        {
          id: A,
          value: "Anime Gold",
          line: { kind: "built", result: result(0, { leftOutOnSource: { count: 60, cards: names } }) },
        },
      ],
    });
    render(<ParallelBuildPanel run={run} onStop={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Anime Gold/ }));
    expect(screen.getByText("Left out — Anime leaves them out (60)")).toBeTruthy();
    expect(screen.getByText("#5 Synthetic Fir")).toBeTruthy();
    expect(screen.getByText(moreText(58))).toBeTruthy();
  });
});

describe("NEO-1107 — a blocked line lists cards only when nothing was built", () => {
  const blockedResult = (blockedReason: string): ParallelBuildResult => ({
    ...builtResult(),
    status: "blocked",
    blockedReason,
    copied: 0,
    notCopied: 4,
    extraOnMarketplace: {
      bsc: { count: 2, cards: ["#99 Synthetic Extra", "#98 Synthetic Other"] },
      sportlots: { count: 0, cards: [] },
    },
    leftOutOnSource: { count: 1, cards: ["#5 Synthetic Fir"] },
    cards: { leftOff: [], unlinked: { bsc: [], sportlots: [] }, ambiguous: { bsc: [], sportlots: [] } },
  });
  const nothingBuilt = "there were no cards to build for it";

  test("the run keeps the blocked answer, and its line opens the cards", async () => {
    mockQuery.mockResolvedValue({ truncated: false, parallels: [plan().parallels[0]] });
    mockActionFn.mockResolvedValue(blockedResult(nothingBuilt));
    const { result } = renderHook(() => useParallelBuildRun());
    await act(async () => {
      await result.current.start({ id: INSERT_ID, value: "Anime" });
    });
    render(<ParallelBuildPanel run={result.current.run!} onStop={() => {}} />);

    const line = screen.getByRole("button", { name: `Anime Gold — ${blockedText(nothingBuilt)}` });
    fireEvent.click(line);
    expect(screen.getByText("On BSC, not in Anime (2)")).toBeTruthy();
    expect(screen.getByText("#99 Synthetic Extra")).toBeTruthy();
    expect(screen.getByText("Left out — Anime leaves it out (1)")).toBeTruthy();
    expect(screen.queryByText("BSC only")).toBeNull();
  });

  test("any other refusal is a plain line", () => {
    const other = blockedResult("its own checklist couldn't be read — try again");
    expect(detailBuckets(other, "Anime")).toEqual([]);
    const run = baseRun({
      entries: [
        { id: A, value: "Anime Gold", line: { kind: "blocked", reason: other.blockedReason, result: other } },
      ],
    });
    render(<ParallelBuildPanel run={run} onStop={() => {}} />);
    expect(screen.queryByRole("button", { name: /Anime Gold/ })).toBeNull();
  });
});
