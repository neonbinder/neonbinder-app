/**
 * NEO-720 — the shared request thread: whose words are "You" and "Our crew",
 * what a close and a reopen leave in the timeline, the reply box open and
 * closed, the close confirm, and the mark-read that happens once. The server
 * half is convex/requests.test.ts; E2E proves it live.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : answers.get(getFunctionName(ref))),
    useMutation: (ref: never) => async (args: unknown) => {
      const name = getFunctionName(ref);
      calls.push({ name, args });
      const answer = answers.get(name);
      if (answer instanceof Error) throw answer;
      return typeof answer === "function" ? answer(args) : answer;
    },
  };
});

vi.mock("@/app/collection/final/data/store", () => ({
  writeErrorMessage: (e: unknown) => (e instanceof Error ? e.message : "Something went wrong."),
}));

import { RequestThread } from "./RequestThread";
import { eventLine, senderWord, syncSummary } from "./threadCopy";

const AT = Date.UTC(2026, 11, 2, 21, 5);

function thread(over: { state?: "open" | "closed"; messages?: unknown[] } = {}) {
  return {
    request: { _id: "r1", kind: "sync", state: over.state ?? "open", label: "2024 Topps Chrome", subject: { variantId: "v", platform: "bsc" } },
    messages: over.messages ?? [],
    truncated: false,
  };
}

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("requests:markRead", null);
  answers.set("requests:crewMarkRead", null);
});

describe("thread words", () => {
  it("names each side for the one reading", () => {
    expect(senderWord("collector", "collector")).toBe("You");
    expect(senderWord("collector", "crew")).toBe("Our crew");
    expect(senderWord("crew", "collector")).toBe("Collector");
    expect(senderWord("crew", "crew")).toBe("Crew");
  });
  it("words a close and a reopen", () => {
    expect(eventLine("collector", { from: "crew", event: "closed", resolution: "fixed" })).toBe("Our crew closed this · Fixed");
    expect(eventLine("collector", { from: "collector", event: "closed" })).toBe("You closed this");
    expect(eventLine("collector", { from: "collector", event: "reopened" })).toBe("You reopened this");
  });
  it("says the sync summary and pluralises", () => {
    const card = (state: "listed" | "held") => ({ key: String(Math.random()), reason: "noLink", state }) as const;
    expect(syncSummary([card("listed"), card("listed")], false)).toBe("Both reported cards are listed.");
    expect(syncSummary([card("listed")], false)).toBe("The reported card is listed.");
    expect(syncSummary([card("held"), card("listed")], false)).toBe("1 of 2 still held back as of your last sync.");
    expect(syncSummary([card("held")], false)).toBe("1 of 1 still held back as of your last sync.");
    expect(syncSummary([], true)).toBe("Last sync didn't finish. Try again, or reply here.");
    expect(syncSummary([], false)).toBeNull();
  });
});

describe("RequestThread", () => {
  it("marks the thread read once, and lists the timeline in the collector's words", async () => {
    answers.set(
      "requests:thread",
      thread({
        state: "closed",
        messages: [
          { _id: "m1", from: "collector", body: "It never lists", at: AT },
          { _id: "m2", from: "crew", body: "Fixed the link", at: AT + 1 },
          { _id: "m3", from: "crew", event: "closed", resolution: "fixed", at: AT + 2 },
        ],
      }),
    );
    const { rerender } = render(<RequestThread side="collector" id="r1" />);
    const list = screen.getByRole("list", { name: "Messages" });
    expect(within(list).getByText("You")).toBeTruthy();
    expect(within(list).getByText("Our crew")).toBeTruthy();
    expect(within(list).getByText(/Our crew closed this · Fixed/)).toBeTruthy();
    rerender(<RequestThread side="collector" id="r1" />);
    await waitFor(() => expect(calls.filter((c) => c.name === "requests:markRead")).toHaveLength(1));
  });

  it("sends a reply, says so, and clears the box", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:reply", { reopened: false });
    render(<RequestThread side="collector" id="r1" />);
    const box = screen.getByRole("textbox", { name: "Reply to our crew" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Any news?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Sent.")).toBeTruthy());
    expect(calls.find((c) => c.name === "requests:reply")?.args).toEqual({ id: "r1", body: "Any news?" });
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
    expect(screen.queryByText("Sending reopens it for our crew")).toBeNull();
  });

  it("offers to reopen a closed request from the reply box", () => {
    answers.set("requests:thread", thread({ state: "closed" }));
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByPlaceholderText("Reply to reopen")).toBeTruthy();
    expect(screen.getByText("Sending reopens it for our crew")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close request" })).toBeNull();
  });

  it("shows the engine's refusal as it is worded", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:reply", new Error("Whoa, slow down. Our crew's reading. Try again in a bit."));
    render(<RequestThread side="collector" id="r1" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to our crew" }), { target: { value: "hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Whoa, slow down. Our crew's reading. Try again in a bit."));
  });

  it("closes behind a confirm, and Escape keeps it open", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:close", null);
    const onClosed = vi.fn();
    render(<RequestThread side="collector" id="r1" onClosed={onClosed} />);
    fireEvent.click(screen.getByRole("button", { name: "Close request" }));
    const group = screen.getByRole("group", { name: "Close this request?" });
    expect(within(group).getByText("Close it? You can reply anytime to reopen.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(group).getByRole("button", { name: "Keep it open" })));
    fireEvent.keyDown(group, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Close this request?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close request" }));
    fireEvent.click(screen.getByRole("button", { name: "Close it" }));
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.name === "requests:close")?.args).toEqual({ id: "r1" });
  });

  it("gives the crew a reply box and no close", () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 0 });
    render(<RequestThread side="crew" id="r1" panel={<p>Crew panel</p>} />);
    expect(screen.getByRole("textbox", { name: "Reply to the collector" })).toBeTruthy();
    expect(screen.getByText("Crew panel")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close request" })).toBeNull();
  });

  it("the crew's Reply offers the others who reported the set, off by default, and sends alsoGroup only when ticked", async () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 2 });
    answers.set("requests:crewReply", { sent: 1 });
    const label = "Also send to the 2 other collectors who reported this set";
    render(<RequestThread side="crew" id="r1" alsoGroupLabel={label} />);
    const box = screen.getByRole("checkbox", { name: label }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    const reply = screen.getByRole("textbox", { name: "Reply to the collector" });
    fireEvent.change(reply, { target: { value: "Looking." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.filter((c) => c.name === "requests:crewReply")).toHaveLength(1));
    expect(calls.find((c) => c.name === "requests:crewReply")?.args).toEqual({ id: "r1", body: "Looking." });
    fireEvent.click(box);
    fireEvent.change(reply, { target: { value: "Fixed." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.filter((c) => c.name === "requests:crewReply")).toHaveLength(2));
    expect(calls.filter((c) => c.name === "requests:crewReply")[1].args).toEqual({ id: "r1", body: "Fixed.", alsoGroup: true });
    // Off again for the next reply.
    await waitFor(() => expect((screen.getByRole("checkbox", { name: label }) as HTMLInputElement).checked).toBe(false));
  });

  it("no checkbox without a group, and never on the collector's side", () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 0 });
    render(<RequestThread side="crew" id="r1" />);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("says so when the thread is gone", () => {
    answers.set("requests:thread", null);
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByText("That request isn't here anymore.")).toBeTruthy();
  });
});
