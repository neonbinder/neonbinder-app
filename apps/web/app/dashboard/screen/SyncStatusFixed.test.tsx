/**
 * NEO-720 — Sync status beside sets whose report the crew marked fixed: every
 * fixed set draws its own Sync button, but the status line they speak on (one
 * toast, one live region) and the `?tab=sync` redirect are mounted once, above
 * the list, however many sets are fixed. The real SyncAction chunk loads here
 * (no listing store, so each button draws nothing; the host's live region is
 * what shows it mounted).
 *
 * The first test is the one that sees the loading state: the lazy chunks stay
 * loaded for the rest of the file.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDashboard, type SyncProblemSet } from "../fake-data";
import { CrewProvider, type Crew } from "./crew";
import SyncStatus from "./SyncStatus";

afterEach(cleanup);

function crewOf(awaitingOf: Crew["awaitingOf"], openReportOf: Crew["openReportOf"] = () => null): Crew {
  return {
    desk: { mine: [], mineOpen: 0, mineMore: 0, waiting: null, waitingMore: false },
    openReportOf,
    awaitingOf,
    report: vi.fn(async () => ({ requestId: "req-1", noteAdded: true })),
    withdraw: vi.fn(async () => null),
  };
}

const SYNC_TO_SEE = () => ({ requestId: "req-5", awaiting: "syncToSee" as const });

function fixedSets(n: number) {
  const status = getDashboard().syncStatus!;
  const problems: SyncProblemSet[] = status.problems
    .slice(0, n)
    .map((p, i) => ({ ...p, variantId: `variant-${i}`, crewFix: "all" as const }));
  return { ...status, problems };
}

function Where() {
  const { pathname, search } = useLocation();
  return <span aria-label="Page URL" role="note">{pathname + search}</span>;
}

// A fresh element per call, so a rerender is never bailed out as the same element.
function tree(n: number, awaitingOf: Crew["awaitingOf"], url = "/dashboard", openReportOf?: Crew["openReportOf"]) {
  return (
    <MemoryRouter initialEntries={[url]}>
      <CrewProvider value={crewOf(awaitingOf, openReportOf)}>
        <SyncStatus status={fixedSets(n)} />
      </CrewProvider>
      <Where />
    </MemoryRouter>
  );
}

function draw(n: number, awaitingOf: Crew["awaitingOf"], url = "/dashboard") {
  return render(tree(n, awaitingOf, url));
}

// The host's line sits above the sets; a set's own "Show all" line (NEO-759) lives in its article.
const lines = () => screen.queryAllByRole("status").filter((el) => !el.closest("article"));

describe("Sync on sets the crew fixed", () => {
  it("holds the button's room while it loads, so the line does not shift when it lands", async () => {
    draw(1, SYNC_TO_SEE);
    const room = document.querySelector("article span[aria-hidden='true'].inline-block");
    expect(room).not.toBeNull();
    expect(room!.className).toContain("h-6");
    expect(room!.className).toContain("max-sm:h-11");
    // The status line is mounted by the host once its chunk loads, before any press.
    await waitFor(() => expect(lines()).toHaveLength(1));
    await waitFor(() => expect(document.querySelector("article span[aria-hidden='true'].inline-block")).toBeNull());
  });

  it("two fixed sets share one status line", async () => {
    draw(2, SYNC_TO_SEE);
    expect(document.querySelectorAll("article")).toHaveLength(2);
    await waitFor(() => expect(lines()).toHaveLength(1));
    // Settled: a second host would have mounted by now.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(lines()).toHaveLength(1);
  });

  it("the ?tab=sync redirect goes once, to Inventory's Sync status", async () => {
    draw(2, SYNC_TO_SEE, "/dashboard?tab=sync");
    await waitFor(() => expect(screen.getByRole("note", { name: "Page URL" }).textContent).toBe("/inventory?tab=sync"));
  });

  it("on Inventory's Sync status already, the host leaves the URL and its card panel alone", async () => {
    draw(2, SYNC_TO_SEE, "/inventory?tab=sync&detail=x");
    await waitFor(() => expect(lines()).toHaveLength(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByRole("note", { name: "Page URL" }).textContent).toBe("/inventory?tab=sync&detail=x");
  });

  it("a set nobody fixed, or one still held after a sync, loads no status line", async () => {
    draw(2, () => null);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(lines()).toHaveLength(0);
    cleanup();
    draw(1, () => ({ requestId: "req-5", awaiting: "stillHeld" as const }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(lines()).toHaveLength(0);
  });

  it("keeps a fixed set's tile after its sync lands and the live awaiting state clears", async () => {
    const { rerender } = draw(1, SYNC_TO_SEE);
    await waitFor(() => expect(lines()).toHaveLength(1));
    expect(screen.getByText(/Our crew fixed it\. Sync to see it land\./)).toBeTruthy();
    // The run listed the card: awaiting goes null, the read-once hold list still names the set.
    rerender(tree(1, () => null));
    expect(screen.getByText(/Our crew fixed it\. Sync to see it land\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Report to our crew/ })).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    // The host stays mounted: one status line, not unmounted under the collector.
    expect(lines()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Report to our crew/ })).toBeNull();
  });

  it("a reopened request wins over the kept tile", async () => {
    const { rerender } = draw(1, SYNC_TO_SEE);
    await waitFor(() => expect(lines()).toHaveLength(1));
    rerender(tree(1, () => null, "/dashboard", () => "req-9"));
    expect(screen.queryByText(/Our crew fixed it\. Sync to see it land\./)).toBeNull();
    expect(screen.getByRole("link", { name: /Reported, see thread/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Report to our crew/ })).toBeNull();
  });

  it("a clean sync after a stillHeld clears the tile: the latch holds only Sync-to-see", async () => {
    const { rerender } = draw(1, SYNC_TO_SEE);
    await waitFor(() => expect(lines()).toHaveLength(1));
    rerender(tree(1, () => ({ requestId: "req-5", awaiting: "stillHeld" as const })));
    expect(screen.getByText(/Still held back after your sync\./)).toBeTruthy();
    rerender(tree(1, () => null));
    expect(screen.queryByText(/Still held back after your sync\./)).toBeNull();
    expect(screen.queryByText(/Our crew fixed it\. Sync to see it land\./)).toBeNull();
  });

  it("a live stillHeld is shown as is, not replaced by the kept tile", async () => {
    const { rerender } = draw(1, SYNC_TO_SEE);
    await waitFor(() => expect(lines()).toHaveLength(1));
    rerender(tree(1, () => ({ requestId: "req-5", awaiting: "stillHeld" as const })));
    expect(screen.getByText(/Still held back after your sync\./)).toBeTruthy();
    expect(screen.queryByText(/Our crew fixed it\. Sync to see it land\./)).toBeNull();
  });
});
