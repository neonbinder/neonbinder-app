/**
 * NEO-720 — the sync report's panel: the summary and the card rows read from
 * `myStatus`, the failure sentence, and Withdraw only while the report is open
 * and the crew has not written. The server half is convex/syncReports.test.ts.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never) => answers.get(getFunctionName(ref)),
    useMutation: (ref: never) => async (args: unknown) => {
      calls.push({ name: getFunctionName(ref), args });
      return null;
    },
  };
});
vi.mock("@/app/collection/final/data/store", () => ({ writeErrorMessage: () => "Something went wrong." }));
vi.mock("@/app/collection/final/inventory/listing/SyncButton", () => ({
  default: ({ variantId, title, prominent }: { variantId: string; title: string; prominent?: boolean }) => (
    <button type="button" data-prominent={prominent ? "yes" : undefined}>
      Sync {title} ({variantId})
    </button>
  ),
}));

import { SyncPanel } from "./SyncPanel";

function status(over: Record<string, unknown> = {}) {
  return {
    variantId: "v1",
    platform: "bsc",
    label: "2024 Topps Chrome",
    cards: [
      { key: "a", number: "87", player: "Ann Ace", variation: "Gold", reason: "No match yet.", state: "listed" },
      { key: "b", number: "88", player: "Bo Bat", reason: "No match yet.", state: "held" },
    ],
    lastFinishedAt: Date.UTC(2026, 11, 2, 21, 5),
    lastRunFailed: false,
    ...over,
  };
}
const open = (crewReplied = false, state = "open") => ({ request: { state, crewReplied }, messages: [], truncated: false });

afterEach(cleanup);
beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("requests:thread", open());
});

describe("SyncPanel", () => {
  it("reads the summary, the rows and the Sync button", () => {
    answers.set("syncReports:myStatus", status());
    render(<SyncPanel id="r1" />);
    expect(screen.getByText("1 of 2 still held back as of your last sync.")).toBeTruthy();
    expect(screen.getByText(/^Last synced /)).toBeTruthy();
    const rows = within(screen.getByRole("list", { name: "Reported cards" })).getAllByRole("listitem");
    expect(rows[0].textContent).toMatch(/^#87 · Ann Ace · Gold · .+Listed$/);
    expect(rows[1].textContent).toMatch(/^#88 · Bo Bat · .+Still held back$/);
    expect(screen.getByRole("button", { name: "Sync 2024 Topps Chrome (v1)" })).toBeTruthy();
  });

  it("makes Sync the panel's prominent action", () => {
    answers.set("syncReports:myStatus", status());
    render(<SyncPanel id="r1" />);
    expect(screen.getByRole("button", { name: /^Sync / }).getAttribute("data-prominent")).toBe("yes");
  });

  it("leads with \"Fixed. Sync to see it land.\" while a fixed request waits on a sync", () => {
    answers.set("syncReports:myStatus", status());
    answers.set("requests:thread", { request: { kind: "sync", state: "closed", crewReplied: true, awaiting: "syncToSee" }, messages: [], truncated: false });
    render(<SyncPanel id="r1" />);
    const lead = screen.getByText("Fixed. Sync to see it land.");
    // First in the panel, ahead of the summary.
    expect(lead.compareDocumentPosition(screen.getByText("1 of 2 still held back as of your last sync.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says nothing of the fix once a sync has run since, or while the request is open", () => {
    answers.set("syncReports:myStatus", status());
    answers.set("requests:thread", { request: { kind: "sync", state: "closed", crewReplied: true, awaiting: "stillHeld" }, messages: [], truncated: false });
    const first = render(<SyncPanel id="r1" />);
    expect(screen.queryByText("Fixed. Sync to see it land.")).toBeNull();
    first.unmount();
    render(<SyncPanel id="r1" />);
    answers.set("requests:thread", open());
    expect(screen.queryByText("Fixed. Sync to see it land.")).toBeNull();
  });

  it("shows the failure sentence on a failed sync", () => {
    answers.set("syncReports:myStatus", status({ cards: [], lastRunFailed: true, failure: "BuySportsCards asked us to sign in again." }));
    render(<SyncPanel id="r1" />);
    expect(screen.getByText("Last sync didn't finish. Try again, or reply here.")).toBeTruthy();
    expect(screen.getByText("BuySportsCards asked us to sign in again.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Reported cards" })).toBeNull();
  });

  it("withdraws behind a confirm", async () => {
    answers.set("syncReports:myStatus", status());
    render(<SyncPanel id="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw report" }));
    const group = screen.getByRole("group", { name: "Withdraw this report?" });
    expect(within(group).getByText("Withdraw this report? It's gone for you and our crew, messages too.")).toBeTruthy();
    fireEvent.keyDown(group, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Withdraw this report?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw report" }));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(calls).toEqual([{ name: "syncReports:withdraw", args: { id: "r1" } }]));
  });

  it("hides Withdraw once the crew has written, or the request is closed", () => {
    answers.set("syncReports:myStatus", status());
    answers.set("requests:thread", open(true));
    const first = render(<SyncPanel id="r1" />);
    expect(screen.queryByRole("button", { name: "Withdraw report" })).toBeNull();
    first.unmount();
    answers.set("requests:thread", open(false, "closed"));
    render(<SyncPanel id="r1" />);
    expect(screen.queryByRole("button", { name: "Withdraw report" })).toBeNull();
  });

  const card = (key: string, state: "listed" | "held", more: Record<string, unknown> = {}) => ({ key, reason: "No match yet.", state, ...more });

  it("says the summary for one, two and many listed cards, and counts held ones", () => {
    const words: [unknown[], string][] = [
      [[card("a", "listed")], "The reported card is listed."],
      [[card("a", "listed"), card("b", "listed")], "Both reported cards are listed."],
      [[card("a", "listed"), card("b", "listed"), card("c", "listed")], "All 3 reported cards are listed."],
      [[card("a", "held"), card("b", "listed"), card("c", "held")], "2 of 3 still held back as of your last sync."],
      [[card("a", "held")], "1 card still held back as of your last sync."],
    ];
    for (const [cards, line] of words) {
      answers.set("syncReports:myStatus", status({ cards }));
      const { unmount } = render(<SyncPanel id="r1" />);
      expect(screen.getByText(line)).toBeTruthy();
      unmount();
    }
  });

  it("a failed last sync reads the failed line, not the card counts, and still lists the cards", () => {
    answers.set("syncReports:myStatus", status({ lastRunFailed: true }));
    render(<SyncPanel id="r1" />);
    expect(screen.getByText("Last sync didn't finish. Try again, or reply here.")).toBeTruthy();
    expect(screen.queryByText(/still held back as of/)).toBeNull();
    expect(within(screen.getByRole("list", { name: "Reported cards" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("leaves out what a card does not carry, with no dangling separators", () => {
    answers.set("syncReports:myStatus", status({ cards: [card("a", "held", { player: "Cy Cat" }), card("b", "held", { number: "9" }), card("c", "listed", { reason: "Title too long." })] }));
    render(<SyncPanel id="r1" />);
    const rows = within(screen.getByRole("list", { name: "Reported cards" })).getAllByRole("listitem");
    expect(rows[0].textContent).toBe("Cy Cat · No match yet.Still held back");
    expect(rows[1].textContent).toBe("#9 · No match yet.Still held back");
    expect(rows[2].textContent).toBe("Title too long.Listed");
  });

  it("no summary, no card list and no last-synced line for a set that has never synced and reports no cards", () => {
    answers.set("syncReports:myStatus", status({ cards: [], lastFinishedAt: undefined }));
    render(<SyncPanel id="r1" />);
    expect(screen.queryByRole("list", { name: "Reported cards" })).toBeNull();
    expect(screen.queryByText(/^Last synced/)).toBeNull();
    expect(screen.queryByText(/reported card/)).toBeNull();
  });

  it("draws nothing until the status has loaded, and no Withdraw while the thread has not", () => {
    render(<SyncPanel id="r1" />);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    answers.set("syncReports:myStatus", status());
    answers.delete("requests:thread");
    render(<SyncPanel id="r1" />);
    expect(screen.queryByRole("button", { name: "Withdraw report" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Sync / })).toBeTruthy();
  });

  it("Keep it closes the question and puts the keyboard back on Withdraw report, calling nothing", () => {
    answers.set("syncReports:myStatus", status());
    render(<SyncPanel id="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw report" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep it" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Withdraw report" }));
    expect(calls).toEqual([]);
  });
});
