import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter } from "react-router";
import SyncStatusScreen, { type SyncStatusScreenProps } from "./SyncStatusScreen";
import { errorsOf, groupBySet, listedTotalOf, queuedSetsOf } from "./syncBySet";
import { demoSyncStatus } from "./syncStatusDemoFixture";
import { PLATFORM_PROFILE_PATH, whenSynced } from "./copy";
import { EBAY_NO_SHIPPING_SERVICE_REFUSAL } from "@/lib/marketplace/listing-copy";
import { focusHomes } from "@/app/collection/prototypes/p1/Overlay";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import type { PlatformSyncStatus, QueuedSyncCard, QueuedSyncSet, SyncProblem, SyncSetResult, SyncStatus } from "../../data/types";

/**
 * NEO-759 — the Sync status screen: active and queued syncs on top,
 * then what is listed, then the recent syncs by set with each platform's
 * count or its errors. Steps only on a sync going now; a card NB decided not
 * to list never shows; an error is pink-and-worded and can be reported; a hold
 * that is an error but no reportable one (MySlabs' "may be listed") shows as
 * held back (NEO-774).
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

afterEach(() => {
  cleanup();
  reports.length = 0;
});

const NOW = new Date(2026, 11, 8, 14, 14).getTime();

const demo = demoSyncStatus(NOW);

/** The report slot's stand-in: a button named as the dashboard's own is, for its set and platform. */
const stubReport: SyncStatusScreenProps["renderReport"] = (set, platform) => (
  <button type="button" onClick={() => reports.push([set.variantId, platform])}>
    Report to our crew about {set.setLabel} on {platform === "bsc" ? "BuySportsCards" : platform === "ebay" ? "eBay" : "MySlabs"}
  </button>
);
const reports: Array<[string, string]> = [];

function draw(status: SyncStatus, over: Partial<SyncStatusScreenProps> = {}) {
  const onOpenCard = vi.fn();
  const view = render(
    <Theme>
      <MemoryRouter>
        <SyncStatusScreen status={status} onOpenCard={onOpenCard} renderReport={stubReport} {...over} />
      </MemoryRouter>
    </Theme>,
  );
  return { ...view, onOpenCard };
}

/** The demo's own status, as the demo tab draws it. */
function drawDemo(over: Partial<SyncStatusScreenProps> = {}) {
  return draw(demo, over);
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
    drawDemo();
    const h2s = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(h2s).toEqual(["Syncing now", "Queued for the next sync (302)", "Listed now", "Recent syncs"]);
  });

  it("names a set as a heading and lists each platform under it", () => {
    drawDemo();
    const heading = screen.getByRole("heading", { level: 3, name: "1993 Topps Finest Base" });
    const section = heading.closest("article") as HTMLElement;
    expect(within(section).getByText("BuySportsCards")).toBeTruthy();
    expect(within(section).getByText("eBay")).toBeTruthy();
    expect(within(section).getByText("31 listed")).toBeTruthy();
    expect(within(section).getByText("12 listed")).toBeTruthy();
  });

  it("shows how many cards are listed on each platform", () => {
    drawDemo();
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

function cards(n: number): QueuedSyncCard[] {
  return Array.from({ length: n }, (_, i) => ({
    cardId: `c${i}`,
    cardNo: `${i + 1}`,
    cardLabel: `Player ${i + 1}`,
    variantId: "v1",
    setLabel: "2024 Topps Chrome Base",
    changedAt: NOW - (i + 1) * 60_000,
  }));
}

function queuedSet(n: number, over: Partial<QueuedSyncSet> = {}): QueuedSyncSet {
  return { variantId: "v1", setLabel: "2024 Topps Chrome Base", count: n, oldestAt: NOW - n * 60_000, cards: cards(n), ...over };
}

/** A status whose platforms hold the given queues, by platform. */
function queued(by: Partial<Record<"bsc" | "ebay", QueuedSyncSet[]>>, more = false): SyncStatus {
  return {
    platforms: (Object.keys(by) as Array<"bsc" | "ebay">).map((p) => platform({ platform: p, queuedSets: by[p], queued: { cards: [], more } })),
  };
}

describe("the queue", () => {
  const queue = () => within(screen.getByRole("heading", { level: 2, name: /Queued for the next sync/ }).closest("section") as HTMLElement);

  it("shows every card on its own line while fewer than 5 wait in a set on a platform", () => {
    draw(queued({ bsc: [queuedSet(4)] }));
    expect(screen.getByRole("heading", { level: 2, name: "Queued for the next sync (4)" })).toBeTruthy();
    expect(queue().getAllByRole("listitem")).toHaveLength(4);
    expect(queue().getByText("#1 Player 1")).toBeTruthy();
    expect(queue().getByText("#4 Player 4")).toBeTruthy();
    expect(queue().queryByText(/cards$/)).toBeNull();
  });

  it("names a card the server left unlabelled 'A card in {set} on {Platform}', never 'no longer in NeonBinder'", () => {
    // Past the server's label budget a card carries its id, set and time only.
    const unnamed = { cardId: "cx", variantId: "v1", setLabel: "2024 Topps Chrome Base", changedAt: NOW - 60_000 };
    draw(queued({ bsc: [queuedSet(1, { cards: [unnamed] })] }));
    const [item] = queue().getAllByRole("listitem");
    expect(item.textContent).toBe(`A card in 2024 Topps Chrome Base on BuySportsCardsqueued ${whenSynced(NOW - 60_000)}`);
    expect(queue().queryByText(/no longer in NeonBinder/)).toBeNull();
  });

  it("folds 5 or more into one line for the set, with the oldest card's time", () => {
    draw(queued({ bsc: [queuedSet(5)] }));
    expect(screen.getByRole("heading", { level: 2, name: "Queued for the next sync (5)" })).toBeTruthy();
    const items = queue().getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(within(items[0]).getByText("2024 Topps Chrome Base")).toBeTruthy();
    expect(within(items[0]).getByText("5 cards")).toBeTruthy();
    expect(items[0].textContent).toMatch(/on BuySportsCards/);
    expect(items[0].textContent).toMatch(/oldest queued/);
    expect(queue().queryByText(/#1 Player 1/)).toBeNull();
  });

  it("counts the same set separately on each platform", () => {
    draw(queued({ bsc: [queuedSet(2)], ebay: [queuedSet(2)] }));
    expect(queue().getAllByRole("listitem")).toHaveLength(4);
  });

  it("shows the server's count for a big set, not the length of a list", () => {
    drawDemo();
    expect(screen.getByRole("heading", { level: 2, name: "Queued for the next sync (302)" })).toBeTruthy();
    const items = queue().getAllByRole("listitem");
    // Two single cards, then the set.
    expect(items).toHaveLength(3);
    expect(within(queue().getByText("1993 Topps Finest Base").closest("li") as HTMLElement).getByText("300 cards")).toBeTruthy();
    expect(queue().getAllByText(/^#\d+ /)).toHaveLength(2);
  });
});

describe("steps", () => {
  it("shows the step chips on a sync going now, each named with its state", () => {
    drawDemo();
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
    drawDemo();
    expect(screen.getAllByRole("listitem", { name: "Gathering data, done" })).toHaveLength(1);
    const recent = within(screen.getByRole("heading", { level: 2, name: "Recent syncs" }).closest("section") as HTMLElement);
    // Its other platforms still report under the set; the one running does not.
    const refractor = recent.getByRole("heading", { level: 3, name: "2024 Topps Chrome Refractor" }).closest("article") as HTMLElement;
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

  it("counts as errors only the reasons the crew alone can fix", () => {
    const problems = (reasons: SyncProblem["reason"][]) => reasons.map((reason) => ({ reason }));
    const reportable = ["noLink", "sharedLink", "numberMismatch", "notOnSheet", "rejected", "missingAspect", "noLeague", "titleTooLong", "noAutographType"] as const;
    const mine = ["noPrice", "noCondition", "noPhoto", "priceTooHigh", "graded", "setupIncomplete", "graderNotTaken"] as const;
    expect(errorsOf({ problems: problems([...reportable, ...mine]) }).map((p) => p.reason)).toEqual([...reportable]);
  });

  it("prefers the errors the server names over filtering the held-back list", () => {
    const named: SyncProblem[] = [{ reason: "rejected", cardNo: "9" }];
    expect(errorsOf({ problems: [{ reason: "noLink" }, { reason: "noLeague" }], errors: named })).toBe(named);
  });

  it("keeps the unpriced card out of the fixture's rejected set", () => {
    const status = demo;
    const goldZone = status.platforms[1].sets.find((s) => s.setLabel === "2024 Score Gold Zone");
    // The fixture hands in an unpriced card beside the rejection ...
    expect(goldZone?.problems.map((p) => p.reason)).toEqual(["rejected", "noPrice"]);
    draw(status);
    // ... and only the rejection is drawn.
    const section = screen.getByRole("heading", { level: 3, name: "2024 Score Gold Zone" }).closest("article") as HTMLElement;
    expect(within(section).getAllByRole("button", { name: /^#\d+ / })).toHaveLength(1);
    // The count listed stays ink; only the error, and its glyph, are pink.
    expect(within(section).getByText("12 listed").className).not.toMatch(/notice-danger/);
    expect(within(section).getByText(", 1 error").className).toMatch(/text-notice-danger-ink/);
    // The words say it all: nothing is added for a screen reader to repeat the count.
    expect(section.textContent).not.toMatch(/to look at/);
  });
});

describe("errors", () => {
  it("shows each error in words with a Report to our crew button named for its set and platform", () => {
    drawDemo();
    for (const name of [
      "Report to our crew about 1996 Playoff Contenders Base on BuySportsCards",
      "Report to our crew about 1993 Topps Finest Base on BuySportsCards",
      "Report to our crew about 2024 Score Gold Zone on eBay",
      "Report to our crew about 1993 Topps Finest Refractor on MySlabs",
      "Report to our crew about 2024 Topps Chrome Chrome Rookie Autographs on eBay",
    ]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.getByText("Sync failed")).toBeTruthy();
    expect(screen.getByText("BuySportsCards sent back something we couldn't read. Nothing went up this run.")).toBeTruthy();
    // The marketplace's own refusal text follows the sentence as its reason.
    expect(screen.getByText("eBay turned this one down. Reason: It didn't go live.")).toBeTruthy();
    expect(screen.getByText("BuySportsCards has no match for this card yet, so there's nowhere to list it.")).toBeTruthy();
    expect(screen.getByText(/MySlabs turned this one down\./)).toBeTruthy();
    expect(screen.getByText(/eBay listings need a league, and this card doesn't have one yet\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Report to our crew about 2024 Score Gold Zone on eBay" }));
    // The slot is handed the set's id and the platform it is for.
    expect(reports).toEqual([["2024-score-football:gold-zone", "ebay"]]);
  });

  it("draws no report where nothing is in error", () => {
    draw({ platforms: [platform({ sets: [set()] })] });
    expect(screen.queryByRole("button", { name: /Report to our crew/ })).toBeNull();
  });

  it("opens a card from its link as a button, without leaving the screen", () => {
    const { onOpenCard } = drawDemo();
    // The name says whose it is after the card, and the reason is its description.
    // (happy-dom's name has a space before the comma where a browser's has none.)
    const link = screen.getByRole("button", { name: /^#301 Caleb Williams ?, in 2024 Score Gold Zone on eBay$/ });
    expect(link.getAttribute("aria-haspopup")).toBe("dialog");
    expect(document.getElementById(link.getAttribute("aria-describedby")!)?.textContent).toBe("eBay turned this one down. Reason: It didn't go live.");
    fireEvent.click(link);
    expect(onOpenCard).toHaveBeenCalledWith("2024-score-football:gold-zone:301");
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("a refusal whose fix is in eBay's settings (NEO-762)", () => {
  const refused: SyncProblem = { reason: "rejected", cardId: "c1", cardNo: "1", cardLabel: "First Player", detail: EBAY_NO_SHIPPING_SERVICE_REFUSAL };
  const other: SyncProblem = { reason: "rejected", cardId: "c2", cardNo: "2", cardLabel: "Second Player", detail: "It didn't go live." };
  const one = (errors: SyncProblem[], over: Partial<SyncSetResult> = {}): SyncStatus => ({
    platforms: [platform({ sets: [set({ errors, errorsTotal: errors.length, problems: errors, problemsTotal: errors.length, ...over })] })],
  });

  it("links to Profile → Credentials → eBay once for the set, beside its errors and outside every card button", () => {
    draw(one([refused, { ...refused, cardId: "c3", cardNo: "3" }]));
    const link = screen.getByRole("link", { name: "Open eBay settings for 2024 Topps Chrome Base" });
    expect(link.getAttribute("href")).toBe("/profile/credentials?platform=ebay");
    expect(link.textContent).toBe("Open eBay settings for 2024 Topps Chrome Base");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(link.closest("button")).toBeNull();
    expect(screen.getByRole("button", { name: "Report to our crew about 2024 Topps Chrome Base on eBay" })).toBeTruthy();
  });

  it("is not there when no error in the set is one", () => {
    draw(one([other]));
    expect(screen.queryByRole("link", { name: /Open eBay settings/ })).toBeNull();
  });

  it("appears once 'Show all' reads a card that needs it", async () => {
    draw(one([other], { errorsTotal: 2 }), { loadProblems: async () => ({ problems: [other, refused], problemsTotal: 2 }) });
    expect(screen.queryByRole("link", { name: /Open eBay settings/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Show all 2 errors/ }));
    expect(await screen.findByRole("link", { name: "Open eBay settings for 2024 Topps Chrome Base" })).toBeTruthy();
  });
});

/**
 * Jason, 2026-12-10: "sync status should show the status of the sync right? Right now the sync status
 * page shows green checkmarks but the sync wasn't successful." A set whose last sync held cards back is no
 * clean success: it says how many, and each card is the dashboard's own tile.
 */
describe("a set that held cards back", () => {
  const mayBeListed: SyncProblem = { reason: "mayBeListed", cardId: "c1", cardNo: "5", cardLabel: "Held Player" };
  const heldSet = (over: Partial<SyncSetResult> = {}) =>
    set({
      counts: { listed: 1, pushed: 0, zeroed: 0, skipped: 1 },
      problems: [mayBeListed],
      problemsTotal: 1,
      ...over,
    });
  const heldStatus = (over: Partial<SyncSetResult> = {}): SyncStatus => ({
    platforms: [platform({ platform: "myslabs", sets: [heldSet(over)] })],
  });
  const article = () => screen.getByRole("heading", { level: 3, name: "2024 Topps Chrome Base" }).closest("article") as HTMLElement;

  it("is not a clean success: the count says held back, in the dashboard's yellow, with no 'Synced' and no green check", () => {
    draw(heldStatus());
    const section = article();
    expect(within(section).getByText("1 listed")).toBeTruthy();
    expect(within(section).getByText(", 1 held back").className).toMatch(/text-notice-warn-ink/);
    expect(section.textContent).not.toMatch(/Synced/);
    expect(section.querySelector("svg.text-neon-green-text")).toBeNull();
    expect(section.querySelector("svg.text-notice-warn-ink")).not.toBeNull();
    // Held back is not an error: no pink, no Report.
    expect(within(section).queryByText(/error/)).toBeNull();
    expect(within(section).queryByRole("button", { name: /Report to our crew/ })).toBeNull();
  });

  it("leads with the dashboard's own sentence and names each card with its reason, opening the card's panel with why", () => {
    draw(heldStatus());
    const section = article();
    expect(within(section).getByText("1 card held back from MySlabs. Fix what it says and it goes up next sync:")).toBeTruthy();
    const tile = within(section).getByRole("link", { name: /#5 Held Player/ });
    expect(tile.textContent).toContain(
      "We may have already listed this card on MySlabs, but never heard back. Check your MySlabs listings before you list it again.",
    );
    const href = new URL(tile.getAttribute("href")!, "http://nb.test");
    expect(href.searchParams.get("detail")).toBe("c1");
    expect(href.searchParams.get("side")).toBe("inventory");
    expect(href.searchParams.get("held")).toBe("myslabs.mayBeListed");
  });

  // Jason, 2026-12-10: "The same rules as everything else. If it is an NB decision, ie missing price, price to low,
  // etc then it does not show up. However if it is an error of any sort, including May be on MySlabs then it does".
  const nbDecisions: SyncProblem[] = [
    { reason: "noPrice", cardId: "c2", cardNo: "6", cardLabel: "Unpriced Player" },
    { reason: "priceTooHigh", cardId: "c7", cardNo: "10", cardLabel: "Dear Player" },
    { reason: "noCondition", cardId: "c8", cardNo: "11", cardLabel: "Ungraded Player" },
    { reason: "noPhoto", cardId: "c3", cardNo: "7", cardLabel: "Plain Player" },
    { reason: "setupIncomplete", cardId: "c9", cardNo: "12", cardLabel: "Setup Player" },
    { reason: "graded", cardId: "c4", cardNo: "8", cardLabel: "Graded Player" },
    { reason: "graderNotTaken", cardId: "c5", cardNo: "9", cardLabel: "Other Graded Player" },
  ];

  it("a set held back only by NB's own decisions keeps its green check and shows no held-back cards", () => {
    // The server counts and names only the error-type holds, so it sends none for this set.
    draw(heldStatus({ problems: nbDecisions, problemsTotal: 7, heldBack: 0, held: [] }));
    const section = article();
    expect(section.textContent).toMatch(/Synced, 1 listed/);
    expect(section.textContent).not.toMatch(/held back|Player/);
    expect(section.querySelector("svg.text-neon-green-text")).not.toBeNull();
    expect(section.querySelector("svg.text-notice-warn-ink")).toBeNull();
    expect(within(section).queryByRole("link")).toBeNull();
  });

  it("reads the same off `problems` from a server that sends no held-back fields", () => {
    draw(heldStatus({ problems: nbDecisions, problemsTotal: 7 }));
    const section = article();
    expect(section.textContent).toMatch(/Synced, 1 listed/);
    expect(section.textContent).not.toMatch(/held back/);
    expect(within(section).queryByRole("link")).toBeNull();
  });

  it("a mixed set shows only the may-be-listed card, and counts only it", () => {
    draw(heldStatus({ problems: [...nbDecisions, mayBeListed], problemsTotal: 8, heldBack: 1, held: [mayBeListed] }));
    const section = article();
    expect(within(section).getByText(", 1 held back")).toBeTruthy();
    expect(within(section).getByText("1 card held back from MySlabs. Fix what it says and it goes up next sync:")).toBeTruthy();
    expect(within(section).getAllByRole("link")).toHaveLength(1);
    expect(within(section).getByRole("link", { name: /#5 Held Player/ })).toBeTruthy();
    expect(section.textContent).not.toMatch(/Unpriced Player|Plain Player|Graded Player|No price/);
    // And without the server's own fields the same set reads the same.
    cleanup();
    draw(heldStatus({ problems: [...nbDecisions, mayBeListed], problemsTotal: 8 }));
    expect(within(article()).getByText(", 1 held back")).toBeTruthy();
    expect(within(article()).getAllByRole("link")).toHaveLength(1);
  });

  it("keeps the green check, and says Synced to a screen reader, for a set that held nothing back", () => {
    draw({ platforms: [platform({ sets: [set()] })] });
    const section = article();
    expect(section.textContent).toMatch(/Synced, 7 listed/);
    expect(section.querySelector("svg.text-neon-green-text")).not.toBeNull();
    expect(section.querySelector("svg.text-notice-warn-ink")).toBeNull();
    expect(within(section).queryByRole("link")).toBeNull();
  });

  it("draws the held-back cards beside an error, the error's own card staying with its Report", () => {
    draw(
      heldStatus({
        problems: [{ reason: "rejected", cardId: "c6", cardNo: "1", cardLabel: "Refused Player" }, mayBeListed],
        problemsTotal: 2,
      }),
    );
    const section = article();
    expect(within(section).getByText(", 1 error")).toBeTruthy();
    expect(within(section).getByText(", 1 held back")).toBeTruthy();
    expect(within(section).getAllByRole("link")).toHaveLength(1);
    expect(within(section).getByRole("button", { name: /^#1 Refused Player/ })).toBeTruthy();
    expect(within(section).getByRole("button", { name: /Report to our crew/ })).toBeTruthy();
  });

  it("reads the set's whole list once on 'Show all', keeping only the cards that show as held back", async () => {
    const second: SyncProblem = { reason: "mayBeListed", cardId: "c10", cardNo: "13", cardLabel: "Second Held Player" };
    const full: SyncProblem[] = [
      mayBeListed,
      second,
      { reason: "noPrice", cardId: "c2", cardNo: "6", cardLabel: "Unpriced Player" },
      { reason: "graded", cardId: "c4", cardNo: "8", cardLabel: "Graded Player" },
      { reason: "rejected", cardId: "c6", cardNo: "1", cardLabel: "Refused Player" },
    ];
    const load = vi.fn(async () => ({ problems: full, problemsTotal: 5 }));
    draw(heldStatus({ heldBack: 2, held: [mayBeListed], problemsTotal: 5 }), { loadProblems: load });
    const toggle = screen.getByRole("button", { name: "Show all 2 held back in 2024 Topps Chrome Base on MySlabs" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(await screen.findByRole("link", { name: /Second Held Player/ })).toBeTruthy();
    expect(screen.queryByText(/Unpriced Player|Graded Player|Refused Player/)).toBeNull();
    expect(load).toHaveBeenCalledWith("v1", "myslabs");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Showing all 2 held back in 2024 Topps Chrome Base on MySlabs."));
    fireEvent.click(screen.getByRole("button", { name: "Show fewer held back in 2024 Topps Chrome Base on MySlabs" }));
    expect(screen.queryByRole("link", { name: /Second Held Player/ })).toBeNull();
  });

  it("'Try again' hands focus to the toggle before it goes, and the toggle is never aria-busy", async () => {
    let calls = 0;
    const load = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("nope");
      return { problems: [mayBeListed], problemsTotal: 2 };
    });
    draw(heldStatus({ heldBack: 2, held: [mayBeListed], problemsTotal: 2 }), { loadProblems: load });
    fireEvent.click(screen.getByRole("button", { name: "Show all 2 held back in 2024 Topps Chrome Base on MySlabs" }));
    const retry = await screen.findByRole("button", { name: /^Try again/ });
    act(() => retry.focus());
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    // The retry button has gone with the read starting; focus sits on the toggle, not on the body.
    expect(screen.queryByRole("button", { name: /^Try again/ })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show fewer held back in 2024 Topps Chrome Base on MySlabs" });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-busy")).toBeNull();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(document.activeElement).toBe(toggle);
  });

  it("offers no 'Show all' when every held-back card is named, or nothing can load more", () => {
    draw(heldStatus(), { loadProblems: async () => ({ problems: [], problemsTotal: 0 }) });
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
  });

  it("passes axe in both modes", async () => {
    const { container } = draw(heldStatus());
    await expectAccessibleInBothModes(container, { label: "a set that held cards back" });
  });
});

describe("show all errors", () => {
  const named: SyncProblem[] = [
    { reason: "rejected", cardId: "c1", cardNo: "1", cardLabel: "First Player" },
    { reason: "noLink", cardId: "c2", cardNo: "2", cardLabel: "Second Player" },
  ];
  const full = (): SyncProblem[] => [
    ...named,
    { reason: "noLeague", cardId: "c3", cardNo: "3", cardLabel: "Third Player" },
    { reason: "noPrice", cardId: "c4", cardNo: "4", cardLabel: "Unpriced Player" },
  ];
  const status = () => ({ platforms: [platform({ sets: [set({ errors: named, errorsTotal: 3, problems: named, problemsTotal: 3 })] })] });

  it("says the set's whole count and offers the rest only when the server named fewer", () => {
    draw(status(), { loadProblems: async () => ({ problems: full(), problemsTotal: 4 }) });
    expect(screen.getByText("7 listed")).toBeTruthy();
    expect(screen.getByText(", 3 errors")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "Show all 3 errors in 2024 Topps Chrome Base on eBay" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Show all 3 errors in 2024 Topps Chrome Base on eBay");
    // The seen words lead the name (WCAG 2.5.3), and the name is not set apart from them.
    expect(toggle.getAttribute("aria-label")).toBeNull();
    expect(toggle.querySelector("[aria-hidden='true']:not(svg)")).toBeNull();
  });

  it("is not there when every error is shown, or where nothing can load more", () => {
    draw({ platforms: [platform({ sets: [set({ errors: named, errorsTotal: 2, problems: named, problemsTotal: 2 })] })] }, { loadProblems: async () => ({ problems: [], problemsTotal: 0 }) });
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
    cleanup();
    draw(status());
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
  });

  it("reads the whole list once, keeps only its errors, and folds back", async () => {
    const load = vi.fn(async () => ({ problems: full(), problemsTotal: 4 }));
    draw(status(), { loadProblems: load });
    const toggle = screen.getByRole("button", { name: /^Show all 3 errors/ });
    const list = screen.getByRole("list", { name: "Errors in 2024 Topps Chrome Base on eBay" });
    fireEvent.click(toggle);
    // The list being read is the one that is busy, not the button.
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(toggle.getAttribute("aria-busy")).toBeNull();
    expect(await screen.findByRole("button", { name: /^#3 Third Player ?, in 2024 Topps Chrome Base on eBay$/ })).toBeTruthy();
    expect(list.getAttribute("aria-busy")).toBeNull();
    expect(screen.queryByText(/Unpriced Player/)).toBeNull();
    expect(load).toHaveBeenCalledWith("v1", "ebay");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Show fewer errors in 2024 Topps Chrome Base on eBay");
    expect(screen.getByRole("button", { name: "Show fewer errors in 2024 Topps Chrome Base on eBay" })).toBe(toggle);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Showing all 3 errors in 2024 Topps Chrome Base on eBay."));
    fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: /^#3 Third Player/ })).toBeNull();
    fireEvent.click(toggle);
    expect(await screen.findByRole("button", { name: /^#3 Third Player/ })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("says so when the list can't be read", async () => {
    draw(status(), { loadProblems: async () => Promise.reject(new Error("offline")) });
    fireEvent.click(screen.getByRole("button", { name: /^Show all 3 errors/ }));
    expect(await screen.findByText("Couldn't pull the full list. Close it and try again.")).toBeTruthy();
  });
});

describe("what a platform's tile says", () => {
  const tile = (name: string) => within(screen.getByRole("heading", { level: 2, name: "Listed now" }).closest("section") as HTMLElement).getByText(name).closest("li") as HTMLElement;

  it("adds up the sets in hand when the server has no total, and prefers the total when it has one", () => {
    expect(listedTotalOf({ sets: [set({ counts: { listed: 3, pushed: 0, zeroed: 0, skipped: 0 } }), set({ variantId: "v2" })] })).toBe(10);
    expect(listedTotalOf({ listedTotal: 1284, sets: [set()] })).toBe(1284);
  });

  it("shows a platform's blocker in pink, only while it applies", () => {
    draw({
      platforms: [
        platform({ platform: "bsc", needsReauth: true }),
        platform({ platform: "ebay", paused: true }),
        platform({ platform: "myslabs" }),
      ],
    });
    expect(within(tile("BuySportsCards")).getByText("Your BuySportsCards sign-in ran out, so nothing goes up until you sign in again.").closest("ul")?.className).toMatch(/notice-danger-ink/);
    expect(within(tile("eBay")).getByText("eBay is on a break. Your changes wait here and go up when it's back.")).toBeTruthy();
    expect(within(tile("MySlabs")).queryByRole("list")).toBeNull();
    expect(within(tile("MySlabs")).queryByText(/nothing goes up|nothing lists/)).toBeNull();
  });

  it("says a conflict first, and an unfinished eBay setup", () => {
    draw(
      { platforms: [platform({ platform: "bsc", sellerConflict: true, paused: true }), platform({ platform: "ebay" })] },
      { unfinishedSetup: ["ebay"] },
    );
    expect(within(tile("BuySportsCards")).getByText(/already lists from another NeonBinder account/)).toBeTruthy();
    expect(within(tile("BuySportsCards")).queryByText(/on a break/)).toBeNull();
    expect(within(tile("eBay")).getByText("Your eBay setup isn't finished, so nothing goes up there yet.")).toBeTruthy();
  });

  it("gives each blocker that has somewhere to go the old Sync status's own link", () => {
    draw(
      {
        platforms: [
          platform({ platform: "bsc", needsReauth: true }),
          platform({ platform: "ebay" }),
          platform({ platform: "myslabs", connected: false, listing: false }),
        ],
      },
      { unfinishedSetup: ["ebay"] },
    );
    const reauth = within(tile("BuySportsCards")).getByRole("link", { name: "Sign in to BuySportsCards again" });
    expect(reauth.getAttribute("href")).toBe(PLATFORM_PROFILE_PATH.bsc);
    const setup = within(tile("eBay")).getByRole("link", { name: "Finish your eBay setup" });
    expect(setup.getAttribute("href")).toBe(PLATFORM_PROFILE_PATH.ebay);
    const connect = within(tile("MySlabs")).getByRole("link", { name: "Connect MySlabs in Profile → Credentials" });
    expect(connect.getAttribute("href")).toBe(PLATFORM_PROFILE_PATH.myslabs);
    // The sentence and its link read as one line, the link last.
    expect(within(tile("eBay")).getByRole("listitem").textContent).toBe("Your eBay setup isn't finished, so nothing goes up there yet. Finish your eBay setup");
  });

  it("leaves a blocker with nowhere to go as a sentence only", () => {
    draw({ platforms: [platform({ platform: "bsc", sellerConflict: true }), platform({ platform: "ebay", paused: true })] });
    expect(within(tile("BuySportsCards")).queryByRole("link")).toBeNull();
    expect(within(tile("eBay")).queryByRole("link")).toBeNull();
  });

  it("says a seller account still to confirm, or stalled, while nothing runs", () => {
    draw({ platforms: [platform({ platform: "bsc", awaitingSellerSince: NOW - 5000 }), platform({ platform: "ebay", sellerAccountStalled: "gaveUp" })] });
    expect(within(tile("BuySportsCards")).getByText(/is slow to confirm your seller account/)).toBeTruthy();
    expect(within(tile("eBay")).getByText(/still hasn't confirmed your seller account/)).toBeTruthy();
  });

  it("counts the seller-account wait live under its sentence, as the old Sync status does", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      draw({ platforms: [platform({ platform: "bsc", awaitingSellerSince: NOW - 5000 }), platform({ platform: "ebay" })] });
      const wait = within(tile("BuySportsCards")).getByRole("status");
      // Mounted empty, then the line once the wait has been watched past the 1.5 s gate.
      expect(wait.textContent).toBe("");
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(wait.textContent).toBe("Waiting on BuySportsCards…7s");
      // Under the sentence, not inside its pink list.
      const sentence = within(tile("BuySportsCards")).getByText(/is slow to confirm your seller account/);
      const pinkList = sentence.closest("ul") as HTMLElement;
      expect(pinkList.contains(wait)).toBe(false);
      expect(pinkList.compareDocumentPosition(wait) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(tile("eBay")).queryByRole("status")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the seller-wait count to the running sync's own line while one runs", () => {
    draw({
      platforms: [
        platform({
          platform: "bsc",
          awaitingSellerSince: NOW - 5000,
          running: { setLabel: "2024 Topps Chrome Base", variantId: "v1", startedAt: NOW - 1000, steps: [] },
        }),
      ],
    });
    expect(within(tile("BuySportsCards")).queryByRole("status")).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("says a platform that isn't connected in plain ink, and nothing pink", () => {
    draw({ platforms: [platform({ platform: "ebay", connected: false, listing: false, paused: true })] });
    const line = within(tile("eBay")).getByText("eBay isn't connected, so nothing lists there.");
    expect(line.className).toMatch(/text-ink-2/);
    expect(within(tile("eBay")).queryByText(/on a break/)).toBeNull();
  });

  it("says nothing about a platform that is fine, so the demo's tiles hold just their counts", () => {
    drawDemo();
    expect(within(tile("eBay")).queryByRole("list")).toBeNull();
  });
});

describe("queue counts", () => {
  it("reads N+ when the server's window was cut", () => {
    draw(queued({ bsc: [queuedSet(5)] }, true));
    expect(screen.getByRole("heading", { level: 2, name: "Queued for the next sync (5+)" })).toBeTruthy();
  });

  it("groups the cards in hand by set when the server sends no grouping", () => {
    const status: SyncStatus = {
      platforms: [platform({ platform: "bsc", queued: { cards: cards(2), more: false } })],
    };
    const sets = queuedSetsOf(status.platforms[0]);
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ platform: "bsc", variantId: "v1", count: 2 });
    expect(sets[0].oldestAt).toBe(NOW - 2 * 60_000);
    draw(status);
    expect(screen.getByRole("heading", { level: 2, name: "Queued for the next sync (2)" })).toBeTruthy();
    expect(screen.getByText("#1 Player 1")).toBeTruthy();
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

describe("lists, focus and the empty screen (NEO-759 audit round)", () => {
  it("says every list is a list, the queue's by its heading alone", () => {
    const { container } = drawDemo();
    expect(container.querySelectorAll("ul:not([role='list']), ol:not([role='list'])")).toHaveLength(0);
    const queue = screen.getByRole("heading", { level: 2, name: /Queued for the next sync/ }).closest("section") as HTMLElement;
    expect(queue.querySelector("ul")?.hasAttribute("aria-labelledby")).toBe(false);
    for (const name of [
      "Errors in 1996 Playoff Contenders Base on BuySportsCards",
      "Errors in 2024 Score Gold Zone on eBay",
    ]) {
      expect(screen.getByRole("list", { name })).toBeTruthy();
    }
  });

  it("gives the card panel's focus a home when the card it was opened from has gone: the set's own heading", () => {
    drawDemo();
    const opener = screen.getByRole("button", { name: /^#301 Caleb Williams/ });
    const home = focusHomes(opener)[0]();
    expect(home).toBe(screen.getByRole("heading", { level: 3, name: "2024 Score Gold Zone" }));
    expect(home?.getAttribute("tabindex")).toBe("-1");
  });

  it("keeps an error's place by its card and reason, not by where it sits", () => {
    const a: SyncProblem = { reason: "rejected", cardId: "c1", cardNo: "1", cardLabel: "First Player" };
    const b: SyncProblem = { reason: "noLink", cardId: "c2", cardNo: "2", cardLabel: "Second Player" };
    const at = (errors: SyncProblem[]) => ({ platforms: [platform({ sets: [set({ errors, errorsTotal: errors.length, problems: errors, problemsTotal: errors.length })] })] });
    const { rerender } = draw(at([a, b]));
    const second = screen.getByRole("button", { name: /^#2 Second Player/ }).closest("li");
    // The first is fixed: the second stays the very same row.
    rerender(
      <Theme>
        <MemoryRouter>
          <SyncStatusScreen status={at([b])} onOpenCard={vi.fn()} renderReport={stubReport} />
        </MemoryRouter>
      </Theme>,
    );
    expect(screen.getByRole("button", { name: /^#2 Second Player/ }).closest("li")).toBe(second);
  });

  it("makes the empty screen's line a target focus can be sent to, from script only", () => {
    draw({ platforms: [] });
    const line = screen.getByText("Nothing has synced yet. Press Sync on a checklist and it shows up here.");
    expect(line.id).toBe("sync-empty");
    expect(line.getAttribute("tabindex")).toBe("-1");
  });

  it("says an unreadable sync once, in pink, with no count repeated for a screen reader", () => {
    draw({ platforms: [platform({ sets: [set({ status: "error", lastError: "It went wrong.", counts: undefined })] })] });
    expect(screen.getByText("Sync failed").className).toMatch(/text-notice-danger-ink/);
    expect(document.body.textContent).not.toMatch(/to look at/);
  });
});

describe("accessibility", () => {
  it("passes axe in both modes with every state on screen", async () => {
    const { container } = drawDemo();
    await expectAccessibleInBothModes(container, { label: "sync status proposal, every state" });
  });
});
