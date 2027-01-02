/**
 * NEO-681 — what the Build ledger opens. Match Cards on a parked row: the
 * stored fetch feeds the real dialog, Confirm runs the session's confirm and
 * closes, closing alone leaves the row parked (nothing is confirmed or
 * reported), a fetch that is gone is asked for again once. Tidy Up's walk is
 * fed as CardChecklist feeds it. The probe reports the count behind the Tidy Up button.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
  LeafAttentionProbe,
  TidyRunCountProbe,
  LOADING_NEXT_SET_TEXT,
  MatchCardsDialog,
  OPENING_MATCH_CARDS_TEXT,
  TidyWalkHost,
} from "./BuildDialogs";
import type { SetUpJobView } from "./setUpApi";

const job = {
  jobId: "job1" as Id<"setUpJobs">,
  leafId: "leaf1" as Id<"selectorOptions">,
  name: "Rookies",
  level: "insert",
  kind: "checklist",
  status: "parked",
  candidateBatchId: "b1",
  sources: ["bsc", "sportlots"],
  attempts: 1,
} as SetUpJobView;

const hoisted = vi.hoisted(() => ({
  session: {} as Record<string, unknown>,
  pairingProps: [] as Array<Record<string, unknown>>,
  walkProps: [] as Array<Record<string, unknown>>,
  queries: {} as Record<string, unknown>,
  actionCalls: [] as Array<{ name: string; args: unknown }>,
  gaps: new Map<string, unknown[]>(),
}));

vi.mock("./useSetUpRunner", () => ({ useMatchCardsSession: () => hoisted.session }));

vi.mock("@/components/SetSelector/CardPairingModal", () => ({
  default: (props: Record<string, unknown>) => {
    hoisted.pairingProps.push(props);
    return (
      <div role="dialog" aria-label="Match Cards">
        <button type="button" onClick={() => void (props.onConfirm as (r: unknown) => Promise<void>)({ cards: [] })}>
          Confirm
        </button>
        <button type="button" onClick={props.onClose as () => void}>
          Close
        </button>
      </div>
    );
  },
}));

vi.mock("@/components/SetSelector/tidy/TidyUpWalk", () => ({
  default: (props: Record<string, unknown>) => {
    hoisted.walkProps.push(props);
    return (
      <div role="dialog" aria-label="Tidy up">
        <button type="button" onClick={props.onClose as () => void}>
          Save for later
        </button>
      </div>
    );
  },
}));

vi.mock("@/components/SetSelector/useLeafCareerGaps", () => ({
  useLeafCareerGaps: () => ({ gapsByCard: hoisted.gaps, ready: true }),
}));

// `level` is the card's pink ("fix") / blue ("check") / none; "blocks" holds a parallel back.
vi.mock("@/components/SetSelector/card-attention", async () => {
  // NEO-711: the real (pure) reading of the row's Drop Team / Drop Number settings.
  const { titleDropsOf } = await import("../../convex/features/cardAttention");
  return {
    deriveCardAttention: (card: { level?: "fix" | "check" | "none" }) => ({ level: card.level ?? "none" }),
    blocksParallelBuild: (card: { blocks?: boolean }) => card.blocks === true,
    leafDefaultPrintRun: () => undefined,
    // NEO-811: `walkOrder` (what a row's walk opens) reads these.
    liveAttentionFor: () => ({}),
    isAwaitingTeamLookup: () => false,
    titleDropsOf,
  };
});

// NEO-906: `walkOrder` moved to `convex/lib/tidyWalkOrder.ts`, which reads these straight from
// `convex/`, so the same stand-ins sit at that seam too.
vi.mock("../../convex/features/cardAttention", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../convex/features/cardAttention")>()),
  deriveCardAttention: (card: { level?: "fix" | "check" | "none" }) => ({ level: card.level ?? "none" }),
  isAwaitingTeamLookup: () => false,
}));
vi.mock("../../convex/features/cardAttentionLive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../convex/features/cardAttentionLive")>()),
  liveAttentionFor: () => ({}),
  leafDefaultPrintRun: () => undefined,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    // NEO-906: `leafAttention` is asked twice with different arguments (counts, and `live: true`
    // for what a walk opens), so its live read has its own key.
    useQuery: (ref: never, args?: { live?: boolean }) =>
      hoisted.queries[getFunctionName(ref) + (args?.live === true ? ":live" : "")],
    useAction: (ref: never) => {
      const name = getFunctionName(ref);
      return (args: unknown) => {
        hoisted.actionCalls.push({ name, args });
        return Promise.resolve({ linked: 0 });
      };
    },
  };
});

const pairing = { autoMatched: [], unmatchedBsc: [], unmatchedSl: [], checklistOnly: [] };

function session(over: Record<string, unknown> = {}) {
  hoisted.session = {
    status: "ready",
    initialData: pairing,
    sources: ["bsc", "sportlots"],
    resolveChecklistPairs: vi.fn(),
    confirm: vi.fn(async () => ({ kind: "built" })),
    refetch: vi.fn(async () => ({ kind: "built" })),
    busy: false,
    ...over,
  };
  return hoisted.session as { confirm: ReturnType<typeof vi.fn>; refetch: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  hoisted.pairingProps = [];
  hoisted.walkProps = [];
  hoisted.queries = {};
  hoisted.actionCalls = [];
  hoisted.gaps = new Map();
});

describe("Match Cards on a parked row", () => {
  it("opens the real dialog on the stored fetch, as CardChecklist opens it", () => {
    session();
    render(<MatchCardsDialog job={job} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Match Cards" })).toBeTruthy();
    const props = hoisted.pairingProps.at(-1)!;
    expect(props).toMatchObject({
      isOpen: true,
      setLabel: "Rookies",
      sources: ["bsc", "sportlots"],
      isStreaming: false,
      streamSettled: true,
      initialData: pairing,
    });
    expect(props.resolveChecklistPairs).toBe(hoisted.session.resolveChecklistPairs);
  });

  it("Confirm hands the result to the session and closes", async () => {
    const s = session();
    const onClose = vi.fn();
    render(<MatchCardsDialog job={job} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(s.confirm).toHaveBeenCalledWith({ cards: [] });
  });

  it("a Confirm the row's lease refused tells the Build step why, and closes", async () => {
    const reason = "An agent is confirming this row. It updates here when that finishes.";
    session({ confirm: vi.fn(async () => ({ kind: "refused", reason })) });
    const onClose = vi.fn();
    const onRefused = vi.fn();
    render(<MatchCardsDialog job={job} onClose={onClose} onRefused={onRefused} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onRefused).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("closing leaves the row parked: nothing is confirmed or fetched again", () => {
    const s = session();
    const onClose = vi.fn();
    render(<MatchCardsDialog job={job} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(s.confirm).not.toHaveBeenCalled();
    expect(s.refetch).not.toHaveBeenCalled();
  });

  it("says it is opening while the stored fetch loads, and shows no dialog", () => {
    session({ status: "loading", initialData: null });
    render(<MatchCardsDialog job={job} onClose={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe(OPENING_MATCH_CARDS_TEXT);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for a fetch that is gone once, and closes when the row did not park again", async () => {
    const s = session({ status: "gone", initialData: null });
    const onClose = vi.fn();
    const { rerender } = render(<MatchCardsDialog job={job} onClose={onClose} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    rerender(<MatchCardsDialog job={job} onClose={onClose} />);
    expect(s.refetch).toHaveBeenCalledTimes(1);
  });

  it("stays open for the new batch when the fetch parks again", async () => {
    const s = session({ status: "gone", initialData: null, refetch: vi.fn(async () => ({ kind: "parked", batchId: "b2", sources: [] })) });
    const onClose = vi.fn();
    render(<MatchCardsDialog job={job} onClose={onClose} />);
    await waitFor(() => expect(s.refetch).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("Tidy Up's walk", () => {
  it("is fed the leaf's cards, gaps, face header, title and No Team, as CardChecklist feeds it", () => {
    const cards = [{ _id: "c1", needs: true }];
    hoisted.queries = {
      "selectorOptions:getCardChecklist": cards,
      "selectorOptions:getAncestorChain": [
        { _id: "sport1", level: "sport", value: "baseball" },
        { _id: "year1", level: "year", value: "2026" },
        { _id: "set1", level: "setName", value: "Chrome" },
        { _id: "vt1", level: "variantType", value: "Inserts" },
        { _id: "leaf1", level: "insert", value: "Rookies" },
      ],
      "selectorOptions:getSelectorOptionById": {
        _id: "leaf1",
        noTeam: true,
        metadata: { dropNumberWhenNecessary: true },
      },
    };
    const onClose = vi.fn();
    render(<TidyWalkHost leafId={job.leafId} onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Tidy up" })).toBeTruthy();
    expect(hoisted.walkProps.at(-1)).toMatchObject({
      leafId: "leaf1",
      sportId: "sport1",
      setName: "Chrome",
      season: "2026",
      variantName: "Rookies",
      setNoTeam: true,
      cards,
      careerGaps: hoisted.gaps,
      careerGapsReady: true,
      // NEO-711: the row's own Drop Team / Drop Number settings.
      titleDrops: { team: false, number: true },
      // From the ledger the walk ends back at the ledger, with no summary screen.
      skipSummary: true,
    });
    expect(String(hoisted.walkProps.at(-1)!.title)).toContain("Chrome");
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hands the walk its onFinished (Tidy Up All's next row), and none when it has none", () => {
    hoisted.queries = {
      "selectorOptions:getCardChecklist": [{ _id: "c1" }],
      "selectorOptions:getAncestorChain": [{ _id: "leaf1", level: "insert", value: "Rookies" }],
      "selectorOptions:getSelectorOptionById": { _id: "leaf1" },
    };
    const onFinished = vi.fn();
    const view = render(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} onFinished={onFinished} />);
    expect(hoisted.walkProps.at(-1)).toMatchObject({ onFinished });
    view.rerender(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} />);
    expect(hoisted.walkProps.at(-1)!.onFinished).toBeUndefined();
  });

  it("hands the walk the run's progress (Tidy Up All's bar), and none otherwise", () => {
    hoisted.queries = {
      "selectorOptions:getCardChecklist": [{ _id: "c1" }],
      "selectorOptions:getAncestorChain": [{ _id: "leaf1", level: "insert", value: "Rookies" }],
      "selectorOptions:getSelectorOptionById": { _id: "leaf1" },
    };
    const run = { before: 3, own: 0, here: 2, after: 5, total: 10, raiseTotal: vi.fn() };
    const view = render(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} onFinished={vi.fn()} run={run} />);
    expect(hoisted.walkProps.at(-1)).toMatchObject({ run });
    view.rerender(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} />);
    expect(hoisted.walkProps.at(-1)!.run).toBeUndefined();
  });

  it("waits for the cards and the chain", () => {
    render(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("while a Tidy Up All run waits for the next row", () => {
    const loaded = {
      "selectorOptions:getCardChecklist": [{ _id: "c1" }],
      "selectorOptions:getAncestorChain": [{ _id: "leaf1", level: "insert", value: "Rookies" }],
      "selectorOptions:getSelectorOptionById": { _id: "leaf1" },
    };

    it("holds the dialog, the inert background and focus, then hands over to the walk", () => {
      hoisted.queries = {};
      const background = document.createElement("div");
      document.body.appendChild(background);
      const onFinished = vi.fn();
      const view = render(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} onFinished={onFinished} />);
      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(screen.getByRole("heading").textContent).toBeTruthy();
      expect(dialog.getAttribute("aria-labelledby")).toBe(screen.getByRole("heading").id);
      expect(screen.getByText(LOADING_NEXT_SET_TEXT)).toBeTruthy();
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
      expect(background.hasAttribute("inert")).toBe(true);
      // Tab has nowhere to go: it stays on the shell.
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab" });
      expect(dialog.contains(document.activeElement)).toBe(true);

      hoisted.queries = loaded;
      view.rerender(<TidyWalkHost leafId={job.leafId} onClose={vi.fn()} onFinished={onFinished} />);
      expect(screen.getByRole("dialog", { name: "Tidy up" })).toBeTruthy();
      expect(screen.queryByText(LOADING_NEXT_SET_TEXT)).toBeNull();
      view.unmount();
      expect(background.hasAttribute("inert")).toBe(false);
      background.remove();
    });

    it("keeps the run's bar where it was while the next row loads", () => {
      hoisted.queries = {};
      render(
        <TidyWalkHost
          leafId={job.leafId}
          onClose={vi.fn()}
          onFinished={vi.fn()}
          run={{ before: 2, own: 0, here: 2, after: 4, total: 0, raiseTotal: vi.fn() }}
        />,
      );
      const bar = screen.getByRole("progressbar", { name: "Wizard progress" });
      // Two of eight cards are done.
      expect(bar.getAttribute("aria-valuenow")).toBe("25");
    });

    it("counts the cards the reopened row already finished (Back from the next row), so the bar holds", () => {
      hoisted.queries = {};
      render(
        <TidyWalkHost
          leafId={job.leafId}
          onClose={vi.fn()}
          onFinished={vi.fn()}
          run={{ before: 4, own: 6, here: 0, after: 0, total: 0, raiseTotal: vi.fn() }}
        />,
      );
      // Ten cards exist and all ten are done; the row's own six are not dropped from the bar.
      expect(screen.getByRole("progressbar", { name: "Wizard progress" }).getAttribute("aria-valuenow")).toBe("100");
    });

    it("draws the bar against the run's held total when it is larger than what is measured now", () => {
      hoisted.queries = {};
      render(
        <TidyWalkHost
          leafId={job.leafId}
          onClose={vi.fn()}
          onFinished={vi.fn()}
          run={{ before: 2, own: 1, here: 3, after: 4, total: 10, raiseTotal: vi.fn() }}
        />,
      );
      // Still to do: (3 - 1) from the open row + 4 after = 6. Measured total is 9, the held 10 wins: (10 - 6) / 10.
      expect(screen.getByRole("progressbar", { name: "Wizard progress" }).getAttribute("aria-valuenow")).toBe("40");
    });

    it("counts nothing from the open row as still to do when its own cleared cards outnumber its pink ones", () => {
      hoisted.queries = {};
      render(
        <TidyWalkHost
          leafId={job.leafId}
          onClose={vi.fn()}
          onFinished={vi.fn()}
          run={{ before: 1, own: 5, here: 2, after: 3, total: 20, raiseTotal: vi.fn() }}
        />,
      );
      // The open row adds 0 (not -3) to what is left: remaining is the 3 after it, so (20 - 3) / 20.
      expect(screen.getByRole("progressbar", { name: "Wizard progress" }).getAttribute("aria-valuenow")).toBe("85");
    });

    it("Escape on it closes the run and gives focus back to the opener", async () => {
      hoisted.queries = {};
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      const onClose = vi.fn();
      const restoreFocusRef = { current: opener };
      const view = render(
        <TidyWalkHost leafId={job.leafId} onClose={onClose} onFinished={vi.fn()} restoreFocusRef={restoreFocusRef} />,
      );
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      view.unmount();
      await waitFor(() => expect(document.activeElement).toBe(opener));
      opener.remove();
    });

    it("hands focus to nothing when the walk takes over (it places its own)", async () => {
      hoisted.queries = {};
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      const view = render(
        <TidyWalkHost
          leafId={job.leafId}
          onClose={vi.fn()}
          onFinished={vi.fn()}
          restoreFocusRef={{ current: opener }}
        />,
      );
      hoisted.queries = loaded;
      view.rerender(
        <TidyWalkHost
          leafId={job.leafId}
          onClose={vi.fn()}
          onFinished={vi.fn()}
          restoreFocusRef={{ current: opener }}
        />,
      );
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      });
      expect(document.activeElement).not.toBe(opener);
      opener.remove();
    });
  });
});

describe("TidyRunCountProbe (NEO-811)", () => {
  it("counts what the row's walk opens, pink and blue, where the Tidy Up count is pink only", () => {
    // NEO-906: the server counts (`tidyAttention.leafAttention`); the probe only reports the numbers.
    hoisted.queries = {
      "tidyAttention:leafAttention": { total: 4, fix: 2, check: 0, walk: 2, blocking: false, settleWaiting: 0 },
      "tidyAttention:leafAttention:live": { total: 4, fix: 2, check: 1, walk: 3, blocking: false, settleWaiting: 0 },
    };
    const onCount = vi.fn();
    const onAttention = vi.fn();
    const { unmount } = render(
      <>
        <TidyRunCountProbe leafId={job.leafId} onChange={onCount} />
        <LeafAttentionProbe leafId={job.leafId} onChange={onAttention} />
      </>,
    );
    expect(onAttention).toHaveBeenLastCalledWith("leaf1", { total: 4, attention: 2, blocking: false });
    expect(onCount).toHaveBeenLastCalledWith("leaf1", 3);
    unmount();
    expect(onCount).toHaveBeenLastCalledWith("leaf1", undefined);
  });

  it("reports nothing while the counts load, and follows them live", () => {
    hoisted.queries = {};
    const onChange = vi.fn();
    const view = render(<TidyRunCountProbe leafId={job.leafId} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith("leaf1", undefined);
    hoisted.queries = { "tidyAttention:leafAttention:live": { walk: 1 } };
    view.rerender(<TidyRunCountProbe leafId={job.leafId} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith("leaf1", 1);
    hoisted.queries = { "tidyAttention:leafAttention:live": { walk: 0 } };
    view.rerender(<TidyRunCountProbe leafId={job.leafId} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith("leaf1", 0);
  });
});

/** NEO-906: the counts `tidyAttention.leafAttention` answers for a leaf. */
const counts = (over: Record<string, unknown> = {}) => ({
  total: 1,
  fix: 0,
  check: 0,
  walk: 0,
  blocking: false,
  awaitingTeamLookup: 0,
  settleWaiting: 0,
  ...over,
});

describe("LeafAttentionProbe", () => {
  it("reports the server's pink count, never the blue checks, and whether a card holds the parallels back", () => {
    hoisted.queries = {
      "tidyAttention:leafAttention": counts({ total: 4, fix: 2, check: 1, walk: 3, blocking: true }),
    };
    const onChange = vi.fn();
    const { unmount } = render(<LeafAttentionProbe leafId={job.leafId} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith("leaf1", { total: 4, attention: 2, blocking: true });
    unmount();
    expect(onChange).toHaveBeenLastCalledWith("leaf1", undefined);
  });

  it("asks the server once, on mount, to settle the team names a leaf's cards still wait on", () => {
    hoisted.queries = { "tidyAttention:leafAttention": counts({ total: 3, settleWaiting: 2 }) };
    const { rerender } = render(<LeafAttentionProbe leafId={job.leafId} onChange={vi.fn()} />);
    rerender(<LeafAttentionProbe leafId={job.leafId} onChange={vi.fn()} />);
    expect(hoisted.actionCalls).toEqual([
      { name: "tidySettleTeamNames:settleTeamNames", args: { leafId: "leaf1" } },
    ]);
    // The waiting names changed (an answer landed): not a reason to ask again.
    hoisted.queries = { "tidyAttention:leafAttention": counts({ settleWaiting: 1 }) };
    rerender(<LeafAttentionProbe leafId={job.leafId} onChange={vi.fn()} />);
    expect(hoisted.actionCalls).toHaveLength(1);
  });

  it("never asks while the leaf's walk is open, and asks once more when it closes", () => {
    hoisted.queries = { "tidyAttention:leafAttention": counts({ settleWaiting: 1 }) };
    const probe = (paused: boolean) => (
      <LeafAttentionProbe leafId={job.leafId} onChange={vi.fn()} paused={paused} />
    );
    const { rerender } = render(probe(true));
    expect(hoisted.actionCalls).toEqual([]);
    // A name answered and put back to waiting inside the walk changes the cards; still nothing.
    hoisted.queries = { "tidyAttention:leafAttention": counts({ settleWaiting: 1, total: 2 }) };
    rerender(probe(true));
    expect(hoisted.actionCalls).toEqual([]);
    rerender(probe(false));
    expect(hoisted.actionCalls).toHaveLength(1);
    // Closed and idle: no more asking; the next walk's close asks again.
    rerender(probe(false));
    expect(hoisted.actionCalls).toHaveLength(1);
    rerender(probe(true));
    rerender(probe(false));
    expect(hoisted.actionCalls).toHaveLength(2);
  });

  it("asks nothing of the server when no card waits on a team name", () => {
    hoisted.queries = { "tidyAttention:leafAttention": counts() };
    render(<LeafAttentionProbe leafId={job.leafId} onChange={vi.fn()} />);
    expect(hoisted.actionCalls).toEqual([]);
  });

  it("passes the names waiting for a lookup through, follows them, and leaves them out at none (NEO-1147)", () => {
    hoisted.queries = { "tidyAttention:leafAttention": counts({ total: 3, namesAwaitingLookup: 2 }) };
    const onChange = vi.fn();
    const probe = () => <LeafAttentionProbe leafId={job.leafId} onChange={onChange} />;
    const view = render(probe());
    const facts = { total: 3, attention: 0, blocking: false };
    expect(onChange).toHaveBeenLastCalledWith("leaf1", { ...facts, namesAwaitingLookup: 2 });
    hoisted.queries = { "tidyAttention:leafAttention": counts({ total: 3, namesAwaitingLookup: 1 }) };
    view.rerender(probe());
    expect(onChange).toHaveBeenLastCalledWith("leaf1", { ...facts, namesAwaitingLookup: 1 });
    hoisted.queries = { "tidyAttention:leafAttention": counts({ total: 3, namesAwaitingLookup: 0 }) };
    view.rerender(probe());
    expect(onChange.mock.lastCall).toStrictEqual(["leaf1", facts]);
  });

  it("reports nothing while the counts load", () => {
    const onChange = vi.fn();
    render(<LeafAttentionProbe leafId={job.leafId} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith("leaf1", undefined);
  });
});
