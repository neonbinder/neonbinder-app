import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import SyncStatusProposal, { reportKey, type SyncStatusProposalProps } from "./SyncStatusProposal";
import { groupBySet, isErrorProblem } from "./syncBySet";
import { DEMO_LISTED_TOTALS, demoSyncStatus } from "./syncProposalFixture";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import type { PlatformSyncStatus, SyncSetResult, SyncStatus } from "../../data/types";

/**
 * NEO-759 — the proposed Sync status screen: active and queued syncs on top,
 * then what is listed, then the recent syncs by set with each platform's
 * count or its errors. Steps only on a sync going now; a card that doesn't
 * qualify for listing never shows; an error is pink-and-worded and can be
 * reported.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

afterEach(cleanup);

const NOW = new Date(2026, 11, 8, 14, 14).getTime();

function draw(status: SyncStatus, over: Partial<SyncStatusProposalProps> = {}) {
  const onOpenCard = vi.fn();
  const onReport = vi.fn();
  const view = render(
    <Theme>
      <SyncStatusProposal
        status={status}
        listedTotals={DEMO_LISTED_TOTALS}
        onOpenCard={onOpenCard}
        onReport={onReport}
        {...over}
      />
    </Theme>,
  );
  return { ...view, onOpenCard, onReport };
}

function platform(over: Partial<PlatformSyncStatus> = {}): PlatformSyncStatus {
  return {
    platform: "ebay",
    connected: true,
    listing: true,
    needsReauth: false,
    paused: false,
    sellerConflict: false,
    running: null,
    queued: { cards: [], more: false },
    sets: [],
    ...over,
  };
}

function set(over: Partial<SyncSetResult> = {}): SyncSetResult {
  return {
    variantId: "v1",
    setLabel: "2024 Topps Chrome Base",
    status: "idle",
    lastRunAt: NOW - 60_000,
    lastSuccessAt: NOW - 60_000,
    counts: { listed: 7, pushed: 0, zeroed: 0, skipped: 0 },
    problems: [],
    problemsTotal: 0,
    ...over,
  };
}

describe("order and outline", () => {
  it("puts syncing now and the queue before everything else, then listed now, then the sets", () => {
    draw(demoSyncStatus(NOW));
    const h2s = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(h2s).toEqual(["Syncing now", "Queued for the next sync (2)", "Listed now", "Recent syncs"]);
  });

  it("names a set as a heading and lists each platform under it", () => {
    draw(demoSyncStatus(NOW));
    const heading = screen.getByRole("heading", { level: 3, name: "1993 Topps Finest Base" });
    const section = heading.closest("section") as HTMLElement;
    expect(within(section).getByText("BuySportsCards")).toBeTruthy();
    expect(within(section).getByText("eBay")).toBeTruthy();
    expect(within(section).getByText("31 listed")).toBeTruthy();
    expect(within(section).getByText("12 listed")).toBeTruthy();
  });

  it("shows how many cards are listed on each platform", () => {
    draw(demoSyncStatus(NOW));
    const listed = within(screen.getByRole("heading", { level: 2, name: "Listed now" }).closest("section") as HTMLElement);
    expect(listed.getByText("1,284")).toBeTruthy();
    expect(listed.getByText("342")).toBeTruthy();
    expect(listed.getByText("27")).toBeTruthy();
  });

  it("leaves out syncing now and the queue when nothing is running or waiting", () => {
    draw({ platforms: [platform({ sets: [set()] })] });
    expect(screen.queryByRole("heading", { name: "Syncing now" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Queued for the next sync/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "2024 Topps Chrome Base" })).toBeTruthy();
  });
});

describe("steps", () => {
  it("shows the step chips on a sync going now, each named with its state", () => {
    draw(demoSyncStatus(NOW));
    const steps = screen.getByRole("list", { name: "Sync steps for 2024 Topps Chrome Refractor on eBay" });
    expect(within(steps).getByRole("listitem", { name: "Gathering data, done" })).toBeTruthy();
    expect(within(steps).getByRole("listitem", { name: "Upload photos, done" })).toBeTruthy();
    expect(within(steps).getByRole("listitem", { name: "List the cards, working" })).toBeTruthy();
    expect(within(steps).getByRole("listitem", { name: "Go live, waiting" })).toBeTruthy();
  });

  it("shows no steps once a run is complete, even when the server still holds them", () => {
    const done = set({
      steps: [
        { kind: "check", status: "done" },
        { kind: "photos", status: "done" },
        { kind: "items", status: "done" },
      ],
    });
    draw({ platforms: [platform({ sets: [done] })] });
    expect(screen.getByText("7 listed")).toBeTruthy();
    expect(screen.queryByText("Gathering data")).toBeNull();
    expect(screen.queryByText("Upload photos")).toBeNull();
    expect(screen.queryByText("List the cards")).toBeNull();
    expect(screen.queryByRole("list", { name: /steps/i })).toBeNull();
  });

  it("draws the set going now once, under syncing now, and not again in the recent list", () => {
    draw(demoSyncStatus(NOW));
    expect(screen.getAllByRole("listitem", { name: "Gathering data, done" })).toHaveLength(1);
    const recent = within(screen.getByRole("heading", { level: 2, name: "Recent syncs" }).closest("section") as HTMLElement);
    // Its other platforms still report under the set; the one running does not.
    const refractor = recent.getByRole("heading", { level: 3, name: "2024 Topps Chrome Refractor" }).closest("section") as HTMLElement;
    expect(within(refractor).getByText("BuySportsCards")).toBeTruthy();
    expect(within(refractor).getByText("MySlabs")).toBeTruthy();
    expect(within(refractor).queryByText("eBay")).toBeNull();
  });
});

describe("what never shows", () => {
  const unqualified = platform({
    belowMinimum: 9,
    minimumCents: 500,
    sets: [
      set({
        counts: { listed: 7, pushed: 2, zeroed: 1, skipped: 5 },
        problems: [
          { reason: "noPrice", cardId: "c1", cardNo: "4", cardLabel: "Some Player" },
          { reason: "noCondition", cardId: "c2", cardNo: "5", cardLabel: "Other Player" },
          { reason: "noPhoto", cardId: "c3", cardNo: "6", cardLabel: "Third Player" },
          { reason: "priceTooHigh", cardId: "c4", cardNo: "7", cardLabel: "Fourth Player" },
          { reason: "graded", cardId: "c5", cardNo: "8", cardLabel: "Fifth Player" },
        ],
        problemsTotal: 5,
      }),
    ],
  });

  it("renders no held-back or skipped words, no below-minimum notice and none of the unqualified cards", () => {
    const { container } = draw({ platforms: [unqualified] });
    expect(container.textContent).not.toMatch(/held back|held-back|skipped|minimum|No price|condition|photo|graded|Some Player|Other Player/i);
    expect(container.textContent).not.toMatch(/error/i);
    // The count is the count listed, and nothing else about the run.
    expect(screen.getByText("7 listed")).toBeTruthy();
    expect(screen.queryByText(/updated|taken to 0/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Report to our crew/ })).toBeNull();
  });

  it("counts only the marketplace's turn-down and a missing league as errors", () => {
    expect(isErrorProblem({ reason: "rejected" })).toBe(true);
    expect(isErrorProblem({ reason: "noLeague" })).toBe(true);
    for (const reason of ["noPrice", "noCondition", "noPhoto", "priceTooHigh", "graded", "setupIncomplete", "graderNotTaken"] as const) {
      expect(isErrorProblem({ reason })).toBe(false);
    }
  });

  it("keeps the unpriced card out of the fixture's rejected set", () => {
    const status = demoSyncStatus(NOW);
    const goldZone = status.platforms[1].sets.find((s) => s.setLabel === "2024 Score Gold Zone");
    // The fixture hands in an unpriced card beside the rejection ...
    expect(goldZone?.problems.map((p) => p.reason)).toEqual(["rejected", "noPrice"]);
    draw(status);
    // ... and only the rejection is drawn.
    const section = screen.getByRole("heading", { level: 3, name: "2024 Score Gold Zone" }).closest("section") as HTMLElement;
    expect(within(section).getAllByRole("button", { name: /^#\d+ / })).toHaveLength(1);
    expect(within(section).getByText("12 listed, 1 error")).toBeTruthy();
  });
});

describe("errors", () => {
  it("shows each error in words with a Report to our crew button named for its set and platform", () => {
    const { onReport } = draw(demoSyncStatus(NOW));
    for (const name of [
      "Report to our crew about 1996 Playoff Contenders Base on BuySportsCards",
      "Report to our crew about 2024 Score Gold Zone on eBay",
      "Report to our crew about 1993 Topps Finest Refractor on MySlabs",
      "Report to our crew about 2024 Topps Chrome Chrome Rookie Autographs on eBay",
    ]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.getByText("Sync failed")).toBeTruthy();
    expect(screen.getByText("BuySportsCards' listing sheet came back in a shape NeonBinder can't read.")).toBeTruthy();
    expect(screen.getByText(/eBay turned this one down\. It didn't go live\./)).toBeTruthy();
    expect(screen.getByText(/MySlabs turned this one down\./)).toBeTruthy();
    expect(screen.getByText(/eBay listings need a league, and this card doesn't have one yet\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Report to our crew about 2024 Score Gold Zone on eBay" }));
    expect(onReport).toHaveBeenCalledWith("2024-score-football:gold-zone", "ebay");
  });

  it("says a report went out, in place of its button", () => {
    draw(demoSyncStatus(NOW), { reported: new Set([reportKey("2024-score-football:gold-zone", "ebay")]) });
    expect(screen.queryByRole("button", { name: /Report to our crew about 2024 Score Gold Zone on eBay/ })).toBeNull();
    expect(screen.getByText(/Reported to our crew/)).toBeTruthy();
  });

  it("opens a card from its link as a button, without leaving the screen", () => {
    const { onOpenCard } = draw(demoSyncStatus(NOW));
    const link = screen.getByRole("button", { name: "#301 Caleb Williams" });
    expect(link.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(link);
    expect(onOpenCard).toHaveBeenCalledWith("2024-score-football:gold-zone:301");
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("groupBySet", () => {
  it("sorts sets newest first and keeps each platform's order under a set", () => {
    const status: SyncStatus = {
      platforms: [
        platform({ platform: "bsc", sets: [set({ variantId: "a", setLabel: "A", lastRunAt: NOW - 5000 }), set({ variantId: "b", setLabel: "B", lastRunAt: NOW - 9000 })] }),
        platform({ platform: "ebay", sets: [set({ variantId: "b", setLabel: "B", lastRunAt: NOW - 100 })] }),
      ],
    };
    const { sets } = groupBySet(status);
    expect(sets.map((s) => s.setLabel)).toEqual(["B", "A"]);
    expect(sets[0].outcomes.map((o) => o.platform)).toEqual(["bsc", "ebay"]);
  });
});

describe("accessibility", () => {
  it("passes axe in both modes with every state on screen", async () => {
    const { container } = draw(demoSyncStatus(NOW));
    await expectAccessibleInBothModes(container, { label: "sync status proposal, every state" });
  });
});
