/**
 * NEO-536 — the admin's review of one sync report: the held cards with NB's
 * reason and the sync's own detail set apart, the links out, Mark fixed and
 * Not a bug (which needs a note, here as on the server), the server's refusal
 * shown as it says it, and a closed report with nothing to press. The server
 * half is syncReports.test.ts.
 *
 * NEO-720: the review is the request's thread (`RequestThread`, the real one)
 * with the report as its panel and one reply box below the timeline: Send,
 * Mark fixed and Not a bug sit beside it and the box's words are the close
 * note. The close is `requests.crewClose`, and the box carries the "also send
 * to the others" checkbox when others reported the set. The thread's heading
 * is the review's heading.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : answers.get(getFunctionName(ref))),
    useMutation: (ref: never) => async (args: unknown) => {
      const name = getFunctionName(ref);
      // Opening the thread marks it read; that is the thread's own business.
      if (name !== "requests:crewMarkRead") calls.push({ name, args });
      const answer = answers.get(name);
      return typeof answer === "function" ? answer(args) : answer;
    },
  };
});

import SyncReportReview, { NOT_A_BUG_NEEDS_A_NOTE } from "./SyncReportReview";
import { ALSO_REPORTED_INK, syncReportWhen } from "./syncReportCopy";

/** A string as a literal piece of a RegExp. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function review(over: Record<string, unknown> = {}) {
  return {
    _id: "sr1",
    state: "open",
    label: "2024 Topps Chrome Base",
    platform: "ebay",
    variantId: "v1",
    heldBack: 4,
    reportedAt: 1,
    lastUpdated: 1,
    ownerId: "user_9",
    cards: [
      { cardId: "k1", reason: "noLink", cardNumber: "1", cardLabel: "Shohei Ohtani" },
      { cardId: "k2", reason: "missingAspect", detail: "Team", cardNumber: "2", cardLabel: "Aaron Judge" },
    ],
    cardsGone: 1,
    alsoReportedBy: 3,
    ...over,
  };
}

const thread = (over: { state?: "open" | "closed"; messages?: unknown[]; alsoReportedBy?: number } = {}) => ({
  request: {
    _id: "sr1",
    kind: "sync",
    state: over.state ?? "open",
    label: "2024 Topps Chrome Base",
    subject: { variantId: "v1", platform: "ebay" },
  },
  messages: over.messages ?? [],
  truncated: false,
  alsoReportedBy: over.alsoReportedBy ?? 3,
});

const CHAIN = ["sp", "yr", "br", "st", "base"].map((id) => ({ _id: id }));

/** The one box under the timeline: a reply, and the note a close carries. */
const BOX = "Reply or closing note";
/** With others on the set (the fixture's 3), a close note goes to all of them, and the hint says so. */
const TO_EVERYONE_HINT =
  "Mark fixed and Not a bug send this note to 4 collectors. Each sees their own cards above it. Optional for Mark fixed. Not a bug needs one.";
const ids = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
const describedBy = (el: Element) => ids(el).map((id) => document.getElementById(id)?.textContent);

function show(onDone = () => {}) {
  return render(
    <MemoryRouter>
      <SyncReportReview reportId="sr1" onDone={onDone} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("requests:crewThread", thread());
  answers.set("requests:crewMarkRead", null);
  answers.set("requests:crewReply", null);
  answers.set("syncReports:review", review());
  answers.set("selectorOptions:getAncestorChain", CHAIN);
  answers.set("requests:crewClose", { closed: 4 });
});
afterEach(cleanup);

describe("SyncReportReview", () => {
  it("shows the held cards with NB's reason, the sync's detail marked as eBay's, and the rest", () => {
    show();
    // One heading: the thread's own, which takes the keyboard when the review opens.
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "2024 Topps Chrome Base" }));
    expect(screen.queryByRole("heading", { name: /^Sync report:/ })).toBeNull();
    const cards = screen.getByRole("list", { name: "Held back on eBay" });
    const [ohtani, judge] = within(cards).getAllByRole("listitem");
    expect(ohtani.textContent).toContain("#1");
    expect(ohtani.textContent).toContain("Shohei Ohtani");
    expect(ohtani.textContent).toContain("eBay has no match for this card yet");
    expect(judge.textContent).toContain("eBay asked for: “Team”");
    screen.getByText("1 card in the report isn't in NeonBinder anymore.");
    screen.getByText(/1 more card was held back too; the report keeps the first 3\./);
    screen.getByText("Also reported by 3 other collectors. Closing this closes theirs too.");
    expect(screen.getByRole("link", { name: "Open their Sync status" }).getAttribute("href")).toBe(
      "/admin/sync-status?owner=user_9",
    );
    expect(screen.getByRole("link", { name: "Open the set builder" }).getAttribute("href")).toBe(
      "/catalog/set-builder?sport=sp&year=yr&brand=br&set=st&type=base",
    );
  });

  it("says when the collector's set last listed cleanly", () => {
    const since = Date.UTC(2026, 10, 12, 18);
    answers.set("syncReports:review", review({ listedCleanlySince: since }));
    show();
    screen.getByText(`Listed cleanly since ${syncReportWhen(since)}. Their last sync held none of these back.`);
  });

  it("every date reads one way, the dashboard's: medium date, short time", () => {
    const reportedAt = Date.UTC(2026, 10, 1, 15, 5, 42);
    const lastUpdated = Date.UTC(2026, 10, 3, 9, 30, 7);
    const closedAt = Date.UTC(2026, 10, 9, 20, 0, 13);
    answers.set("syncReports:review", review({ reportedAt, lastUpdated, state: "closed", resolution: "fixed", closedAt, alsoReportedBy: 0 }));
    show();
    expect(
      screen.getByText(new RegExp(`Reported ${literal(syncReportWhen(reportedAt))}, refreshed ${literal(syncReportWhen(lastUpdated))}\\.$`)),
    ).toBeTruthy();
    screen.getByText(`Closed ${syncReportWhen(closedAt)}`);
    // No seconds anywhere.
    expect(document.body.textContent).not.toMatch(/\d:\d\d:\d\d/);
  });

  it("the also-reported sentence wears the tag's blue", () => {
    show();
    const also = screen.getByText("Also reported by 3 other collectors. Closing this closes theirs too.");
    expect(also.className).toContain(ALSO_REPORTED_INK);
  });

  it("marks it fixed, with the note when there is one, and lands on the outcome", async () => {
    const onDone = vi.fn();
    show(onDone);
    fireEvent.change(screen.getByLabelText(BOX), { target: { value: "  Relinked both.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    await waitFor(() =>
      expect(calls).toEqual([{ name: "requests:crewClose", args: { id: "sr1", resolution: "fixed", body: "Relinked both." } }]),
    );
    const outcome = await screen.findByText("Marked fixed. 4 reports on this set closed with it.");
    await waitFor(() => expect(document.activeElement?.contains(outcome)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Back to the list" }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("marks it fixed with no note at all", async () => {
    answers.set("requests:crewClose", { closed: 1 });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    await waitFor(() => expect(calls).toEqual([{ name: "requests:crewClose", args: { id: "sr1", resolution: "fixed" } }]));
    await screen.findByText("Marked fixed.");
  });

  it("won't send Not a bug without a note: it says why and puts the keyboard in the note", () => {
    show();
    const note = screen.getByLabelText(BOX);
    const helper = TO_EVERYONE_HINT;
    expect(describedBy(note)).toEqual([helper]);
    fireEvent.change(note, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Not a bug" }));
    expect(calls).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe(NOT_A_BUG_NEEDS_A_NOTE);
    expect(document.activeElement).toBe(note);
    expect(note.getAttribute("aria-invalid")).toBe("true");
    // The helper still describes it, and the complaint with it.
    expect(describedBy(note)).toEqual([helper, NOT_A_BUG_NEEDS_A_NOTE]);
    // Typing one clears the complaint.
    fireEvent.change(note, { target: { value: "B" } });
    expect(screen.getByRole("alert").textContent).toBe("");
    expect(note.getAttribute("aria-invalid")).toBeNull();
    expect(describedBy(note)).toEqual([helper]);
  });

  it("with nobody else on the set, the note is to the one collector, and the hint says so", () => {
    answers.set("syncReports:review", review({ alsoReportedBy: 0 }));
    answers.set("requests:crewThread", thread({ alsoReportedBy: 0 }));
    show();
    const note = screen.getByLabelText(BOX);
    expect(describedBy(note)).toEqual(["Optional for Mark fixed. Not a bug needs one: they read it."]);
  });

  it("says 20 or more at the server's count cap", () => {
    answers.set("syncReports:review", review({ alsoReportedBy: 20 }));
    show();
    screen.getByText("Also reported by 20 or more other collectors. Closing this closes theirs too.");
  });

  it("closes as Not a bug with the note", async () => {
    answers.set("requests:crewClose", { closed: 1 });
    show();
    fireEvent.change(screen.getByLabelText(BOX), {
      target: { value: "eBay needs the team; add it on the card." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Not a bug" }));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          name: "requests:crewClose",
          args: { id: "sr1", resolution: "notABug", body: "eBay needs the team; add it on the card." },
        },
      ]),
    );
    await screen.findByText("Closed as not a bug.");
  });

  it("shows the server's refusal as it says it", async () => {
    answers.set("requests:crewClose", () => {
      throw Object.assign(new Error("[Request ID: x] Server Error"), {
        data: { code: "SYNC_REPORT_INVALID", message: "That report is closed already." },
      });
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That report is closed already."));
    // Still open: the buttons stay to try again.
    expect(screen.getByRole("button", { name: "Mark fixed" })).toBeTruthy();
  });

  it("a closed report shows how it closed, with nothing to press", () => {
    answers.set("syncReports:review", review({ state: "closed", resolution: "notABug", closedAt: 5, alsoReportedBy: 0 }));
    show();
    screen.getByText("Not a bug");
    expect(screen.queryByRole("button", { name: "Mark fixed" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not a bug" })).toBeNull();
    // The box stays for a reply (which reopens it); only the close buttons and their hint go.
    expect(screen.getByLabelText(BOX).getAttribute("aria-describedby")).toBeNull();
  });

  it("a report closed as fixed and still awaiting its sync reads as Fixed, with nothing to press (NEO-916: opened from Resolved)", () => {
    answers.set(
      "syncReports:review",
      review({ state: "closed", resolution: "fixed", closedAt: 5, alsoReportedBy: 0, awaiting: "syncToSee" }),
    );
    show();
    screen.getByText("Fixed");
    screen.getByText(`Closed ${syncReportWhen(5)}`);
    expect(screen.queryByRole("button", { name: "Mark fixed" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not a bug" })).toBeNull();
  });

  it("one the collector closed themselves says so", () => {
    answers.set("syncReports:review", review({ state: "closed", closedAt: 5, alsoReportedBy: 0 }));
    show();
    screen.getByText("Closed by the collector");
    expect(screen.queryByRole("button", { name: "Mark fixed" })).toBeNull();
  });

  it("is the crew's thread: the report under its heading, one box below the timeline with an example that is plainly not text", () => {
    show();
    const note = screen.getByLabelText(BOX);
    expect(note.getAttribute("placeholder")).toBe("e.g. Relinked the card to the right listing. Sync again and it goes up.");
    // The report sits between the heading and the messages; the box comes after the timeline.
    const heading = screen.getByRole("heading", { level: 2, name: "2024 Topps Chrome Base" });
    const held = screen.getByRole("list", { name: "Held back on eBay" });
    const messages = screen.getByRole("list", { name: "Messages" });
    expect(heading.compareDocumentPosition(held) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(held.compareDocumentPosition(messages) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(messages.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Send, Mark fixed and Not a bug are one form beside the one box; there is no second reply box", () => {
    show();
    const form = screen.getByLabelText(BOX).closest("form")!;
    for (const name of ["Send", "Mark fixed", "Not a bug"]) expect(within(form).getByRole("button", { name })).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  it("Send replies with the box's words and leaves the report open", async () => {
    show();
    fireEvent.change(screen.getByLabelText(BOX), { target: { value: " Looking at it. " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.some((c) => c.name === "requests:crewReply")).toBe(true));
    expect(calls.filter((c) => c.name === "requests:crewClose")).toEqual([]);
    await screen.findByText("Sent.");
    expect(screen.getByRole("button", { name: "Mark fixed" })).toBeTruthy();
  });

  it("a close clears a stale Sent. beside the box", async () => {
    show();
    fireEvent.change(screen.getByLabelText(BOX), { target: { value: "On it." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Sent.");
    fireEvent.change(screen.getByLabelText(BOX), { target: { value: "Relinked." } });
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    await screen.findByText("Marked fixed. 4 reports on this set closed with it.");
    expect(screen.queryByText("Sent.")).toBeNull();
    // The words went with the close; the box is empty.
    expect((screen.getByLabelText(BOX) as HTMLTextAreaElement).value).toBe("");
  });

  it("the box offers the others who reported the set, and nothing when nobody did", () => {
    const label = (n: number) =>
      n === 1
        ? "Also send to the 1 other collector who reported this set"
        : `Also send to the ${n === 20 ? "20 or more" : n} other collectors who reported this set`;
    for (const n of [3, 1, 20]) {
      answers.set("syncReports:review", review({ alsoReportedBy: n }));
      show();
      expect(screen.getByRole("checkbox", { name: label(n) })).toBeTruthy();
      cleanup();
    }
    answers.set("syncReports:review", review({ alsoReportedBy: 0 }));
    show();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("a failed sync shows NB's sentence above the links, with no held-cards heading when none were named", () => {
    answers.set(
      "syncReports:review",
      review({ failure: "BuySportsCards' sheet couldn't be read.", cards: [], cardsGone: 0, heldBack: 0, alsoReportedBy: 0 }),
    );
    show();
    const sentence = screen.getByText("BuySportsCards' sheet couldn't be read.");
    const link = screen.getByRole("link", { name: "Open their Sync status" });
    expect(sentence.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Held back on/ })).toBeNull();
  });

  it("says so when the report is gone", () => {
    answers.set("syncReports:review", null);
    show();
    screen.getByText("That report isn't there anymore. The collector may have withdrawn it.");
  });
});
