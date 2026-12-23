/**
 * NEO-681 — the Fetch step's Base line before Map Base: a side that is paused,
 * or that the set has no link on, says so ("Paused", "No link") instead of
 * waiting "After Map Base"; a lone line draws no sleeve strip.
 */
import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { useSetUpFetchDriver } from "@/components/SetUp/useSetUpFetchDriver";
import FetchStep from "./FetchStep";

const hoisted = vi.hoisted(() => ({
  chain: undefined as unknown,
  paused: [] as string[],
  lines: [] as unknown[],
  fetchLine: vi.fn((_cacheId: string) => Promise.resolve()),
  /** What the server's fetch driver keeps on the run (`setUpFetch.driverState`). */
  driver: { listsState: "done", asks: 0, settledAsk: 0, retrying: false } as unknown,
  start: vi.fn((_options?: unknown) => Promise.resolve()),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => (ref === "getAncestorChain" ? hoisted.chain : hoisted.paused),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    selectorOptions: { getAncestorChain: "getAncestorChain" },
    marketplacePause: { getPausedPlatforms: "getPausedPlatforms" },
  },
}));

// One stable action, like the real hook's memoised one.
const actions = vi.hoisted(() => ({
  fetchLine: (cacheId: string) => hoisted.fetchLine(cacheId),
}));

vi.mock("@/components/SetUp/setUpApi", () => ({
  useFetchStatus: () => ({ lines: hoisted.lines }),
  useFetchActions: () => actions,
  useFetchDriverState: () => hoisted.driver,
  useStartFetch: () => hoisted.start,
}));

vi.mock("@/components/SetUp/footer-host", () => ({
  StepFooter: ({ nextLabel, onNext, held, reason }: { nextLabel: string; onNext: () => void; held?: boolean; reason?: string }) => (
    <footer>
      {held && <p>{reason}</p>}
      <button type="button" aria-disabled={held || undefined} onClick={() => !held && onNext()}>
        {nextLabel}
      </button>
    </footer>
  ),
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const id = (s: string) => s as Id<"selectorOptions">;

/** The wizard's driver (NEO-691) beside the step, as `page.tsx` has them. */
function Wired({ facts }: { facts: never }) {
  const driver = useSetUpFetchDriver({ setId: id("set1"), enabled: true });
  return <FetchStep setId={id("set1")} facts={facts} go={go} driver={driver} />;
}

function renderStep(baseMapped = false) {
  const facts = { base: { _id: id("base") }, baseMapped } as never;
  return render(<Wired facts={facts} />);
}

/** A chain with a BuySportsCards set on the set row: BSC is attached, SportLots is not. */
const BSC_LINKED = [{ level: "setName", value: "Chrome", platformData: { bsc: { a: "bsc-set-1" } } }];
const UNLINKED = [{ level: "setName", value: "Chrome", platformData: {} }];

beforeEach(() => {
  hoisted.chain = UNLINKED;
  hoisted.paused = [];
  hoisted.lines = [];
  hoisted.fetchLine.mockClear();
  hoisted.driver = { listsState: "done", asks: 0, settledAsk: 0, retrying: false };
  hoisted.start.mockClear();
  go.next.mockClear();
});

describe("Fetch step: the Base before Map Base", () => {
  it("says No link on a side the set has no link on, and Paused on a paused one", () => {
    hoisted.paused = ["sportlots"];
    const { container } = renderStep();
    const rows = screen.getByRole("list", { name: "Fetch results" });
    expect(rows.textContent).toContain("BuySportsCards: No link");
    expect(rows.textContent).toContain("SportLots: Paused");
    expect(rows.textContent).not.toContain("After Map Base");
    // One line is no progress to strip: no lone empty sleeve.
    expect(container.querySelectorAll("[title]")).toHaveLength(0);
  });

  it("keeps After Map Base for a linked side that Map Base will fetch", () => {
    hoisted.chain = BSC_LINKED;
    renderStep();
    const rows = screen.getByRole("list", { name: "Fetch results" });
    expect(rows.textContent).toContain("BuySportsCards: After Map Base");
    expect(rows.textContent).toContain("SportLots: No link");
  });

  it("a paused side wins over a link", () => {
    hoisted.chain = BSC_LINKED;
    hoisted.paused = ["buysportscards"];
    renderStep();
    expect(screen.getByRole("list", { name: "Fetch results" }).textContent).toContain("BuySportsCards: Paused");
  });

  it("waits like the others until the chain has answered", () => {
    hoisted.chain = undefined;
    renderStep();
    const rows = screen.getByRole("list", { name: "Fetch results" });
    expect(rows.textContent).toContain("BuySportsCards: After Map Base");
    expect(rows.textContent).toContain("SportLots: After Map Base");
  });

  it("draws no Base line once the Base is mapped", () => {
    renderStep(true);
    expect(screen.queryByText("After Map Base")).toBeNull();
  });
});

const line = (cacheId: string, label: string, status: string, side = "bsc") => ({
  cacheId,
  side,
  kind: "checklist",
  label,
  status,
  rowCount: status === "ok" ? 20 : undefined,
});

describe("Fetch step: lines that did not load", () => {
  beforeEach(() => {
    hoisted.chain = BSC_LINKED;
  });

  it("says so at the top of the step, above the ledger, once the first pass is over", async () => {
    hoisted.lines = [line("a", "Rookies", "ok"), line("b", "Gold", "failed"), line("c", "Blue", "failed", "sportlots")];
    renderStep(true);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("2 lines didn't answer. Press Retry all to ask again.");
    const heading = screen.getByRole("heading", { name: "Fetch from marketplaces" });
    const ledger = screen.getByRole("list", { name: "Fetch results" });
    expect(heading.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(alert.compareDocumentPosition(ledger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not say it while a line is still fetching", () => {
    hoisted.lines = [line("a", "Rookies", "fetching"), line("b", "Gold", "failed")];
    renderStep(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("turns Next into Retry all, which asks the server to ask every failed line again and does not go on", async () => {
    hoisted.lines = [line("a", "Rookies", "ok"), line("b", "Gold", "failed"), line("c", "Blue", "failed", "sportlots")];
    renderStep(true);
    const retryAll = await screen.findByRole("button", { name: "Retry all" });
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    hoisted.start.mockClear(); // the arrival's own call
    fireEvent.click(retryAll);
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledWith({ retryFailed: true }));
    // The lines are the server's to ask; this tab asks none of them.
    expect(hoisted.fetchLine).not.toHaveBeenCalled();
    expect(go.next).not.toHaveBeenCalled();
  });

  it("holds the footer while Retry all is under way, from the press until the server says it is done", async () => {
    hoisted.lines = [line("b", "Gold", "failed")];
    let landed: () => void = () => {};
    renderStep(true);
    const retryAll = await screen.findByRole("button", { name: "Retry all" });
    hoisted.start.mockImplementationOnce(() => new Promise<void>((resolve) => (landed = resolve)));
    fireEvent.click(retryAll);
    expect(await screen.findByText("Fetching from the marketplaces…")).toBeTruthy();
    hoisted.driver = { listsState: "done", asks: 0, settledAsk: 0, retrying: true };
    landed();
    // The server's flag keeps it held after the call has landed.
    expect(await screen.findByText("Fetching from the marketplaces…")).toBeTruthy();
  });

  it("a line's own Retry asks that one line, as this admin", async () => {
    hoisted.lines = [line("b", "Gold", "failed")];
    renderStep(true);
    fireEvent.click(await screen.findByRole("button", { name: /Retry/, hidden: true }));
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledWith("b"));
  });

  it("reads Next again, and goes on, only when every line has loaded", async () => {
    hoisted.lines = [line("a", "Rookies", "ok"), line("b", "Gold", "ok", "sportlots")];
    renderStep(true);
    const next = await screen.findByRole("button", { name: "Next", hidden: true });
    await waitFor(() => expect(next.getAttribute("aria-disabled")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry all" })).toBeNull();
    fireEvent.click(next);
    expect(go.next).toHaveBeenCalledTimes(1);
  });
});

describe("Fetch step: arriving", () => {
  it("tells the driver it was entered, once, even under StrictMode", () => {
    const enter = vi.fn();
    const driver = {
      listsState: "done",
      retryingAll: false,
      askAgain: vi.fn(),
      enter,
      retry: vi.fn(),
      retryAll: vi.fn(),
      shown: () => "fetched",
    } as never;
    const facts = { base: { _id: id("base") }, baseMapped: true } as never;
    render(
      <StrictMode>
        <FetchStep setId={id("set1")} facts={facts} go={go} driver={driver} />
      </StrictMode>,
    );
    expect(enter).toHaveBeenCalledTimes(1);
  });
});
