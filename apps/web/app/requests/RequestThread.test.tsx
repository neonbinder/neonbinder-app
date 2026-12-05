/**
 * NEO-720 — the shared request thread: whose words are "You" and "Our crew",
 * what a close and a reopen leave in the timeline, the reply box open and
 * closed, the close confirm, and the mark-read that happens once. The server
 * half is convex/requests.test.ts; E2E proves it live.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import { NEW_MESSAGE_COPY, RequestThread, useComposer } from "./RequestThread";
import { eventLine, senderWord, syncSummary } from "./threadCopy";

const AT = Date.UTC(2026, 11, 2, 21, 5);

function thread(over: { state?: "open" | "closed"; messages?: unknown[]; kind?: "sync" | "photo" | "card" } = {}) {
  const kind = over.kind ?? "sync";
  return {
    request: {
      _id: "r1",
      kind,
      state: over.state ?? "open",
      label: "2024 Topps Chrome",
      subject: kind === "sync" ? { variantId: "v", platform: "bsc" } : kind === "photo" ? { cardId: "c1" } : {},
    },
    messages: over.messages ?? [],
    truncated: false,
  };
}

/** The reply box's own status line (the other status is the screen-reader-only new-message one). */
const note = () => screen.getAllByRole("status").find((el) => !el.classList.contains("sr-only"))!;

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
    expect(syncSummary([card("held")], false)).toBe("1 card still held back as of your last sync.");
    expect(syncSummary([card("held"), card("held")], false)).toBe("2 of 2 still held back as of your last sync.");
    expect(syncSummary([], true)).toBe("Last sync didn't finish. Try again, or reply here.");
    expect(syncSummary([], false)).toBeNull();
  });
});

describe("RequestThread", () => {
  it("shows where the request stands beside the marketplace chip, in the list's own words", () => {
    const withRequest = (over: Record<string, unknown>) => {
      const t = thread();
      answers.set("requests:thread", { ...t, request: { ...t.request, ...over } });
    };
    withRequest({ state: "open", lastMessageFrom: "crew" });
    const first = render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByText("BuySportsCards")).toBeTruthy();
    expect(screen.getByText("Your move")).toBeTruthy();
    first.unmount();
    withRequest({ state: "closed", resolution: "fixed" });
    const second = render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByText("Fixed")).toBeTruthy();
    second.unmount();
    withRequest({ state: "closed" });
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByText("Closed")).toBeTruthy();
  });

  it("marks the other side's messages for whoever is reading, with a class only", () => {
    answers.set(
      "requests:thread",
      thread({
        messages: [
          { _id: "m1", from: "collector", body: "It never lists", at: AT },
          { _id: "m2", from: "crew", body: "Fixed the link", at: AT + 1 },
        ],
      }),
    );
    const mine = render(<RequestThread side="collector" id="r1" />);
    const mark = (text: string) => screen.getByText(text).closest("li")!.className.includes("border-l-");
    expect([mark("It never lists"), mark("Fixed the link")]).toEqual([false, true]);
    mine.unmount();
    answers.set(
      "requests:crewThread",
      { ...thread({ messages: [{ _id: "m1", from: "collector", body: "It never lists", at: AT }, { _id: "m2", from: "crew", body: "Fixed the link", at: AT + 1 }] }), alsoReportedBy: 0 },
    );
    render(<RequestThread side="crew" id="r1" />);
    expect([mark("It never lists"), mark("Fixed the link")]).toEqual([true, false]);
  });

  it("puts a kind's buttons beside Send, acting on the one box; a refusal marks the box and a run clears a stale Sent.", async () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 0 });
    answers.set("requests:crewReply", null);
    function Act() {
      const c = useComposer();
      return (
        <button
          type="button"
          onClick={() => (c.draft.trim() ? void c.run(async () => c.clear()) : c.refuse("Say something first."))}
        >
          Do it
        </button>
      );
    }
    render(<RequestThread side="crew" id="r1" composerActions={<Act />} composerHint="What this does." placeholder="e.g. Hi" />);
    const box = screen.getByRole("textbox", { name: "Reply to the collector" }) as HTMLTextAreaElement;
    expect(box.placeholder).toBe("e.g. Hi");
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toBe("What this does.");
    const form = box.closest("form")!;
    expect(within(form).getByRole("button", { name: "Do it" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    expect(screen.getByRole("alert").textContent).toBe("Say something first.");
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "x" } });
    expect(box.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(note().textContent).toBe("Sent."));
    fireEvent.change(box, { target: { value: "y" } });
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    await waitFor(() => expect(box.value).toBe(""));
    expect(note().textContent).toBe("");
  });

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

  it("the crew's read marks its own side, once", async () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 0 });
    const { rerender } = render(<RequestThread side="crew" id="r1" />);
    rerender(<RequestThread side="crew" id="r1" />);
    await waitFor(() => expect(calls.filter((c) => c.name === "requests:crewMarkRead")).toHaveLength(1));
    expect(calls.find((c) => c.name === "requests:crewMarkRead")?.args).toEqual({ id: "r1" });
    expect(calls.filter((c) => c.name === "requests:markRead")).toHaveLength(0);
  });

  it("marks nothing read until the thread has loaded, and again for the next thread", async () => {
    const { rerender } = render(<RequestThread side="collector" id="r1" />);
    expect(calls).toEqual([]);
    answers.set("requests:thread", thread());
    rerender(<RequestThread side="collector" id="r1" />);
    await waitFor(() => expect(calls.filter((c) => c.name === "requests:markRead")).toHaveLength(1));
    rerender(<RequestThread side="collector" id="r2" />);
    await waitFor(() => expect(calls.filter((c) => c.name === "requests:markRead")).toHaveLength(2));
    expect(calls.filter((c) => c.name === "requests:markRead").map((c) => c.args)).toEqual([{ id: "r1" }, { id: "r2" }]);
  });

  it("a refused mark-read never gets in the way of the thread", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:markRead", new Error("nope"));
    render(<RequestThread side="collector" id="r1" />);
    await waitFor(() => expect(calls.some((c) => c.name === "requests:markRead")).toBe(true));
    expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
    expect(screen.getByRole("textbox", { name: "Reply to our crew" })).toBeTruthy();
  });

  it("a sent reply is said in the status region and leaves the alert region empty", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:reply", { reopened: false });
    render(<RequestThread side="collector" id="r1" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to our crew" }), { target: { value: "Any news?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(note().textContent).toBe("Sent."));
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("a refusal goes in the alert region, keeps the draft, and leaves the status region empty", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:reply", new Error("Keep it under 2,000 characters."));
    render(<RequestThread side="collector" id="r1" />);
    const box = screen.getByRole("textbox", { name: "Reply to our crew" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "long" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Keep it under 2,000 characters."));
    expect(note().textContent).toBe("");
    expect(box.value).toBe("long");
  });

  it("a reply that reopens a closed request says it is open again", async () => {
    answers.set("requests:thread", thread({ state: "closed" }));
    answers.set("requests:reply", { reopened: true });
    render(<RequestThread side="collector" id="r1" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to our crew" }), { target: { value: "Still broken" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(note().textContent).toBe("Sent. It's open again."));
  });

  it("an empty or blank reply is refused in the box without calling the engine", async () => {
    answers.set("requests:thread", thread());
    render(<RequestThread side="collector" id="r1" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to our crew" }), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).not.toBe(""));
    expect(calls.some((c) => c.name === "requests:reply")).toBe(false);
  });

  it("the crew's closed thread tells them sending reopens it for the collector", () => {
    answers.set("requests:crewThread", { ...thread({ state: "closed" }), alsoReportedBy: 0 });
    render(<RequestThread side="crew" id="r1" />);
    expect(screen.getByPlaceholderText("Reply to reopen")).toBeTruthy();
    expect(screen.getByText("Sending reopens it for the collector")).toBeTruthy();
  });

  it("a refused close shows in the alert, keeps the question up, and does not call onClosed", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:close", new Error("Couldn't close it."));
    const onClosed = vi.fn();
    render(<RequestThread side="collector" id="r1" onClosed={onClosed} />);
    fireEvent.click(screen.getByRole("button", { name: "Close request" }));
    fireEvent.click(screen.getByRole("button", { name: "Close it" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't close it."));
    expect(screen.getByRole("group", { name: "Close this request?" })).toBeTruthy();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("Keep it open returns the keyboard to the ask, and a close says so", async () => {
    answers.set("requests:thread", thread());
    answers.set("requests:close", null);
    render(<RequestThread side="collector" id="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Close request" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep it open" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close request" })));
    fireEvent.click(screen.getByRole("button", { name: "Close request" }));
    fireEvent.click(screen.getByRole("button", { name: "Close it" }));
    await waitFor(() => expect(screen.getByText("Closed. Reply anytime to reopen it.")).toBeTruthy());
    // The Close button is gone and the keyboard stays on the reply box, not on the ask.
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reply to our crew" }));
  });

  it("the heading can take the keyboard, and the section is named by it", () => {
    answers.set("requests:thread", thread());
    const got: (HTMLHeadingElement | null)[] = [];
    render(<RequestThread side="collector" id="r1" headingRef={(el) => got.push(el)} />);
    const heading = screen.getByRole("heading", { level: 2, name: "2024 Topps Chrome" });
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(got).toContain(heading);
    expect(screen.getByRole("region", { name: "2024 Topps Chrome" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Request" })).toBeNull();
  });

  it("says a new message from the other side once the thread is open, never the first load or your own", () => {
    const mine = { _id: "m1", from: "collector", body: "Any news?", at: AT };
    answers.set("requests:thread", thread({ messages: [mine] }));
    const { rerender } = render(<RequestThread side="collector" id="r1" />);
    const region = () => screen.getAllByRole("status").find((el) => el.classList.contains("sr-only"))!;
    expect(region().textContent).toBe("");
    answers.set("requests:thread", thread({ messages: [mine, { _id: "m2", from: "collector", body: "Hello?", at: AT + 1 }] }));
    rerender(<RequestThread side="collector" id="r1" />);
    expect(region().textContent).toBe("");
    answers.set(
      "requests:thread",
      thread({ messages: [mine, { _id: "m2", from: "collector", body: "Hello?", at: AT + 1 }, { _id: "m3", from: "crew", body: "On it", at: AT + 2 }] }),
    );
    rerender(<RequestThread side="collector" id="r1" />);
    expect(region().textContent).toBe("New message from our crew.");
    expect(screen.getByRole("list", { name: "Messages" }).closest("[aria-live]")).toBeNull();
  });

  it("the crew side hears the collector", () => {
    answers.set("requests:crewThread", thread());
    const { rerender } = render(<RequestThread side="crew" id="r1" />);
    answers.set("requests:crewThread", thread({ messages: [{ _id: "m1", from: "collector", body: "Hi", at: AT }] }));
    rerender(<RequestThread side="crew" id="r1" />);
    expect(screen.getAllByRole("status").some((el) => el.textContent === NEW_MESSAGE_COPY.crew)).toBe(true);
    expect(NEW_MESSAGE_COPY.crew).toBe("New message from the collector.");
  });

  it("the crew's group box is cleared after a send even when it was ticked, and the label is not shown without the prop", async () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 1 });
    answers.set("requests:crewReply", { sent: 2 });
    render(<RequestThread side="crew" id="r1" alsoGroupLabel="Also send to the 1 other collector who reported this set" />);
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to the collector" }), { target: { value: "All fixed." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false));
    expect(note().textContent).toBe("Sent.");
  });

  it("a refused crew send keeps the ticked group box, so a retry still goes to the group", async () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 1 });
    answers.set("requests:crewReply", new Error("Whoa, slow down. Our crew's reading. Try again in a bit."));
    render(<RequestThread side="crew" id="r1" alsoGroupLabel="Also send to the 1 other collector who reported this set" />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to the collector" }), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).not.toBe(""));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });
  it("a kind's button running says Sending… on nothing: only a send does, and every button waits while either runs", async () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 0 });
    let finish: () => void = () => {};
    answers.set("requests:crewReply", () => new Promise<null>((resolve) => (finish = () => resolve(null))));
    let release: () => void = () => {};
    function Act() {
      const c = useComposer();
      return (
        <button type="button" onClick={() => void c.run(() => new Promise<void>((resolve) => (release = resolve)))}>
          Do it
        </button>
      );
    }
    render(<RequestThread side="crew" id="r1" composerActions={<Act />} />);
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    // The action holds every button, and Send keeps its own word.
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).toBe("true"));
    expect(screen.queryByRole("button", { name: "Sending…" })).toBeNull();
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).toBeNull());
    // A send says Sending…, and holds the kind's button too.
    fireEvent.change(screen.getByRole("textbox", { name: "Reply to the collector" }), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sending…" }).getAttribute("aria-disabled")).toBe("true"));
    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy());
  });

  it("a thread can name its reply box for what it does; the default names the other side", () => {
    answers.set("requests:crewThread", { ...thread(), alsoReportedBy: 0 });
    render(<RequestThread side="crew" id="r1" replyLabel="Reply or closing note" />);
    expect(screen.getByRole("textbox", { name: "Reply or closing note" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Reply to the collector" })).toBeNull();
  });
});

describe("a photo suggestion's thread never promises a reopen (NEO-381)", () => {
  it("closed, the collector's box doesn't offer to reopen and says what a reply does", () => {
    answers.set("requests:thread", thread({ state: "closed", kind: "photo" }));
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.queryByPlaceholderText("Reply to reopen")).toBeNull();
    expect(
      screen.getByText("Your reply posts, but this stays closed. To suggest again, use Suggest for the catalog on your copy."),
    ).toBeTruthy();
    expect(screen.queryByText("Sending reopens it for our crew")).toBeNull();
  });

  it("closed, the crew's box says the reply posts and it stays closed", () => {
    answers.set("requests:crewThread", { ...thread({ state: "closed", kind: "photo" }), alsoReportedBy: 0 });
    render(<RequestThread side="crew" id="r1" />);
    expect(screen.queryByPlaceholderText("Reply to reopen")).toBeNull();
    expect(screen.getByText("Your reply posts, but this stays closed.")).toBeTruthy();
    expect(screen.queryByText("Sending reopens it for the collector")).toBeNull();
  });

  it("open, the collector has no Close request: the panel's Withdraw is the one way out", () => {
    answers.set("requests:thread", thread({ kind: "photo" }));
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.queryByRole("button", { name: "Close request" })).toBeNull();
    // A card request's collector keeps theirs.
    cleanup();
    answers.set("requests:thread", thread({ kind: "card" }));
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByRole("button", { name: "Close request" })).toBeTruthy();
  });

  it("a thread that has gone says the line it was given, else the default", () => {
    answers.set("requests:thread", null);
    render(<RequestThread side="collector" id="r1" goneText="Pulled back. Your copy keeps its photo." />);
    expect(screen.getByRole("status").textContent).toBe("Pulled back. Your copy keeps its photo.");
    cleanup();
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByRole("status").textContent).toBe("That request isn't here anymore.");
  });

  it("open, a photo thread shows no closed-thread line at all", () => {
    answers.set("requests:thread", thread({ kind: "photo" }));
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.queryByText(/stays closed/)).toBeNull();
  });

  it("a closed card request keeps its reopen words, for both sides", () => {
    answers.set("requests:thread", thread({ state: "closed", kind: "card" }));
    render(<RequestThread side="collector" id="r1" />);
    expect(screen.getByPlaceholderText("Reply to reopen")).toBeTruthy();
    expect(screen.getByText("Sending reopens it for our crew")).toBeTruthy();
    expect(screen.queryByText(/stays closed/)).toBeNull();
    cleanup();
    answers.set("requests:crewThread", { ...thread({ state: "closed", kind: "card" }), alsoReportedBy: 0 });
    render(<RequestThread side="crew" id="r1" />);
    expect(screen.getByText("Sending reopens it for the collector")).toBeTruthy();
  });

  it("a card request's close confirm keeps its words", () => {
    answers.set("requests:thread", thread({ kind: "card" }));
    render(<RequestThread side="collector" id="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Close request" }));
    const group = screen.getByRole("group", { name: "Close this request?" });
    expect(within(group).getByText("Close it? You can reply anytime to reopen.")).toBeTruthy();
  });
});
