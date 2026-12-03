/**
 * NEO-720 — the sync report's panel: the summary and the card rows read from
 * `myStatus`, the failure sentence, and Withdraw only while the report is open
 * and the crew has not written. The server half is convex/syncReports.test.ts.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  default: ({ variantId, title }: { variantId: string; title: string }) => <button type="button">Sync {title} ({variantId})</button>,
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
});
