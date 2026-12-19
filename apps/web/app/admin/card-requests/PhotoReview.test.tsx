/**
 * NEO-381 — the crew's review of one stock photo suggestion
 * (`PhotoReview`): Approve waits (aria-disabled, with the reason as its
 * description) while a side is still being made, and when none came out
 * (then its line says the collector can suggest again); Decline asks first,
 * inline; Approve and Decline each land on an outcome line; a request the collector
 * closed has nothing to decide. The server half is catalogPhotos.test.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never) => answers.get(getFunctionName(ref)),
    useMutation: (ref: never) => async (args: unknown) => {
      const name = getFunctionName(ref);
      calls.push({ name, args });
      const answer = answers.get(name);
      return typeof answer === "function" ? answer(args) : answer;
    },
  };
});
vi.mock("@/app/requests/RequestThread", () => ({
  RequestThread: (props: { panel?: ReactNode }) => <section aria-label="Thread">{props.panel}</section>,
}));

import type { ReactNode } from "react";
import PhotoReview from "./PhotoReview";

type SideStatus = "pending" | "submitted" | "failed" | "live";
const side = (s: "front" | "back", status: SideStatus) => ({
  photoId: `p-${s}`,
  side: s,
  status,
  ...(status === "submitted" || status === "live"
    ? { imageUrl: `https://x.test/${s}`, thumbUrl: `https://x.test/${s}-thumb` }
    : {}),
});
function review(sides: ReturnType<typeof side>[], over: Record<string, unknown> = {}) {
  return {
    requestId: "r1",
    status: "waiting",
    label: "2024 Topps Chrome #1 Doc Gooden",
    ownerId: "user",
    requestedAt: 1,
    cardId: "c1",
    card: null,
    sides,
    current: {},
    ...over,
  };
}

const show = () => render(<PhotoReview requestId="r1" onDone={() => {}} />);
const approveButton = () => screen.getByRole("button", { name: "Approve" });

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("catalogPhotos:approve", { sides: 2 });
});
afterEach(() => cleanup());

describe("Approve waits on the render", () => {
  it("is aria-disabled while a side is still being made, says why, and a click sends nothing", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted"), side("back", "pending")]));
    show();
    const button = approveButton();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const reason = document.getElementById(button.getAttribute("aria-describedby")!);
    expect(reason?.textContent).toBe("Still making their photo…");
    fireEvent.click(button);
    await act(async () => {});
    expect(calls).toEqual([]);
  });

  it("says Ready to approve once the side it saw being made lands", () => {
    answers.set("catalogPhotos:review", review([side("front", "pending")]));
    const { rerender } = show();
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    rerender(<PhotoReview requestId="r1" onDone={() => {}} />);
    const button = approveButton();
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("Ready to approve.");
  });

  it("is aria-disabled when no side came out, and Decline is still live", () => {
    answers.set("catalogPhotos:review", review([side("front", "failed")]));
    show();
    const button = approveButton();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Their photo didn't come out. Decline it and they can suggest again.",
    );
    expect(screen.getByRole("button", { name: "Decline" }).getAttribute("aria-disabled")).toBeNull();
  });
});

describe("Approve's status line", () => {
  it("is a live status region, so the wait's end is heard", () => {
    answers.set("catalogPhotos:review", review([side("front", "pending")]));
    show();
    const line = document.getElementById(approveButton().getAttribute("aria-describedby")!);
    expect(line?.getAttribute("role")).toBe("status");
    expect(line?.textContent).toBe("Still making their photo…");
  });

  it("says nothing when the photo was ready from the start (no wait was seen to end)", () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    show();
    const line = document.getElementById(approveButton().getAttribute("aria-describedby")!);
    expect(line).not.toBeNull();
    expect(line?.textContent).toBe("");
  });

  it("goes from making, to Their photo didn't come out, when the only side fails", () => {
    answers.set("catalogPhotos:review", review([side("front", "pending")]));
    const { rerender } = show();
    answers.set("catalogPhotos:review", review([side("front", "failed")]));
    rerender(<PhotoReview requestId="r1" onDone={() => {}} />);
    const button = approveButton();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Their photo didn't come out. Decline it and they can suggest again.",
    );
  });
});

describe("the outcome lines", () => {
  it("Approve of two sides, with the note", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted"), side("back", "submitted")]));
    show();
    fireEvent.change(screen.getByLabelText("Note to the collector (optional)"), { target: { value: " Sharp! " } });
    fireEvent.click(approveButton());
    expect(await screen.findByText("Added. Both sides are the card's stock photo now.")).toBeTruthy();
    expect(calls).toEqual([{ name: "catalogPhotos:approve", args: { requestId: "r1", note: "Sharp!" } }]);
  });

  it("Approve of one side reads in the singular", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    answers.set("catalogPhotos:approve", { sides: 1 });
    show();
    fireEvent.click(approveButton());
    expect(await screen.findByText("Added. It's the card's stock photo now.")).toBeTruthy();
  });

  it("Decline asks first, then declines with no note sent when the note is blank", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    answers.set("catalogPhotos:decline", null);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    const confirm = screen.getByRole("group", { name: "Decline and delete the suggested photo?" });
    expect(calls).toEqual([]);
    fireEvent.click(within(confirm).getByRole("button", { name: "Decline" }));
    expect(await screen.findByText("Declined. Their photo stays on their copy.")).toBeTruthy();
    expect(calls).toEqual([{ name: "catalogPhotos:decline", args: { requestId: "r1" } }]);
  });

  it("Decline's confirm: Keep takes the keyboard, Escape keeps and hands it back to Decline", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    const confirm = screen.getByRole("group", { name: "Decline and delete the suggested photo?" });
    const keep = within(confirm).getByRole("button", { name: "Keep" });
    await waitFor(() => expect(document.activeElement).toBe(keep));
    // The ask and Approve give way while the question is open: one Decline on screen.
    expect(screen.getAllByRole("button", { name: "Decline" })).toHaveLength(1);
    fireEvent.keyDown(keep, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Decline and delete the suggested photo?" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Decline" })));
    expect(calls).toEqual([]);
    // Keep does the same.
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Decline and delete the suggested photo?" })).getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("group", { name: "Decline and delete the suggested photo?" })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("the alert is empty and hidden until something is refused", () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    show();
    const alert = screen.getByRole("alert");
    expect(alert.childNodes).toHaveLength(0);
    expect(alert.className).toContain("empty:hidden");
  });

  it("a refusal shows in the alert and leaves the buttons", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    answers.set("catalogPhotos:approve", () => {
      throw new Error("That photo is still being made. Give it a moment.");
    });
    show();
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That photo is still being made. Give it a moment."));
    expect(approveButton()).toBeTruthy();
  });

  it("the outcome takes the keyboard", async () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    answers.set("catalogPhotos:approve", { sides: 1 });
    show();
    fireEvent.click(approveButton());
    const outcome = await screen.findByText("Added. It's the card's stock photo now.");
    await waitFor(() => expect(document.activeElement?.contains(outcome)).toBe(true));
  });
});

describe("nothing to decide", () => {
  it("a request the collector closed has no buttons", () => {
    answers.set("catalogPhotos:review", review([], { status: "closed" }));
    show();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.getByText("The collector closed this request. Nothing left to decide.")).toBeTruthy();
  });

  it("an added one opens as a record, with nothing to decide (NEO-916: opened from Resolved)", () => {
    answers.set("catalogPhotos:review", review([], { status: "added" }));
    show();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.getByText("Their photo, now the stock photo")).toBeTruthy();
  });

  it("a declined one says its files went", () => {
    answers.set("catalogPhotos:review", review([], { status: "declined" }));
    show();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByText("Deleted when it was declined.")).toBeTruthy();
  });

  it("a gone request says so", () => {
    answers.set("catalogPhotos:review", null);
    show();
    expect(screen.getByText("That request isn't there anymore.")).toBeTruthy();
  });
});

describe("the card's stock photo now", () => {
  const live = (s: "front" | "back") => ({
    photoId: `live-${s}`,
    imageUrl: `https://x.test/live-${s}`,
    thumbUrl: `https://x.test/live-${s}-thumb`,
  });
  const stockNow = () => screen.getByRole("region", { name: "Stock photo now" });

  it("lists the card's live stock front under Stock photo now, not None yet", () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")], { current: { front: live("front") } }));
    show();
    const region = stockNow();
    const list = within(region).getByRole("list", { name: "Stock photo sides" });
    const img = within(list).getByRole("img", { name: "Stock front now" });
    expect(img.getAttribute("src")).toBe("https://x.test/live-front-thumb");
    expect(within(region).queryByText("None yet.")).toBeNull();
  });

  it("says None yet. when the card has no live stock photo", () => {
    answers.set("catalogPhotos:review", review([side("front", "submitted")]));
    show();
    expect(within(stockNow()).getByText("None yet.")).toBeTruthy();
    expect(within(stockNow()).queryByRole("list")).toBeNull();
  });
});
