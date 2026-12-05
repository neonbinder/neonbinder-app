/**
 * NEO-381 — a photo suggestion's panel on the collector's thread
 * (`PhotoPanel`): Withdraw asks first, the confirm takes the keyboard onto
 * "Keep it" (Enter never destroys by default), Escape and Keep it back out
 * without a call, and only the confirm's Withdraw sends it. Withdraw shows
 * only while the suggestion waits.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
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

import { PhotoPanel } from "./PhotoPanel";

function suggestion(over: Record<string, unknown> = {}) {
  return {
    requestId: "r1",
    status: "waiting",
    cardId: "c1",
    card: null,
    sides: [{ photoId: "p1", side: "front", status: "submitted", imageUrl: "https://x.test/f", thumbUrl: "https://x.test/f-t" }],
    ...over,
  };
}
const show = (onWithdrawing?: (withdrawing: boolean) => void) =>
  render(
    <MemoryRouter>
      <PhotoPanel id="r1" onWithdrawing={onWithdrawing} />
    </MemoryRouter>,
  );
const ask = () => screen.getByRole("button", { name: "Withdraw photo suggestion" });
const confirmGroup = () => screen.queryByRole("group", { name: "Withdraw this photo suggestion?" });

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("catalogPhotos:suggestion", suggestion());
  answers.set("catalogPhotos:withdraw", null);
});
afterEach(() => cleanup());

describe("the withdraw confirm", () => {
  it("Withdraw asks first, and the keyboard lands on Keep it", async () => {
    show();
    fireEvent.click(ask());
    expect(confirmGroup()).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Keep it"));
    expect(calls).toEqual([]);
  });

  it("Keep it backs out with no call, and the keyboard goes back to the ask", async () => {
    show();
    fireEvent.click(ask());
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(confirmGroup()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(ask()));
    expect(calls).toEqual([]);
  });

  it("Escape backs out with no call", async () => {
    show();
    fireEvent.click(ask());
    fireEvent.keyDown(confirmGroup()!, { key: "Escape" });
    expect(confirmGroup()).toBeNull();
    await act(async () => {});
    expect(calls).toEqual([]);
  });

  it("the confirm's Withdraw sends it, and tells the page first", async () => {
    const told = vi.fn((withdrawing: boolean) => {
      // Told before the write goes out, so the thread's gone line is already worded.
      if (withdrawing) expect(calls).toEqual([]);
    });
    show(told);
    fireEvent.click(ask());
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(calls).toEqual([{ name: "catalogPhotos:withdraw", args: { requestId: "r1" } }]));
    expect(told.mock.calls).toEqual([[true]]);
  });

  it("the confirm's edge is the danger rule", () => {
    show();
    fireEvent.click(ask());
    expect(confirmGroup()!.className).toContain("border-notice-danger-rule");
  });

  it("a refusal shows in the alert and the confirm stays to try again", async () => {
    answers.set("catalogPhotos:withdraw", () => {
      throw new Error("That photo is the card's stock photo now, so there's nothing to withdraw.");
    });
    const told = vi.fn();
    show(told);
    fireEvent.click(ask());
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/nothing to withdraw/));
    expect(screen.getByRole("button", { name: "Withdraw" }).getAttribute("aria-disabled")).toBeNull();
    // Refused: the page hears it is not going after all.
    expect(told.mock.calls).toEqual([[true], [false]]);
  });
});

describe("what the panel offers", () => {
  it.each(["added", "declined", "closed"])("no Withdraw once %s", (status) => {
    answers.set("catalogPhotos:suggestion", suggestion({ status, sides: [] }));
    show();
    expect(screen.queryByRole("button", { name: "Withdraw photo suggestion" })).toBeNull();
  });

  it("an added one links to the card in the binder", () => {
    answers.set("catalogPhotos:suggestion", suggestion({ status: "added" }));
    show();
    expect(screen.getByRole("link", { name: "See it in your binder" }).getAttribute("href")).toBe(
      "/collection?tab=checklists&card=c1",
    );
  });

  it("a waiting one whose every side failed says what to do next", () => {
    answers.set("catalogPhotos:suggestion", suggestion({ sides: [{ photoId: "p1", side: "front", status: "failed" }] }));
    show();
    expect(screen.getByText("This one didn't come out on our end. Withdraw it and suggest again.")).toBeTruthy();
    // Not closed for them: Withdraw is still the way.
    expect(ask()).toBeTruthy();
  });

  it("no next step while any side came out or is still being made", () => {
    answers.set(
      "catalogPhotos:suggestion",
      suggestion({
        sides: [
          { photoId: "p1", side: "front", status: "failed" },
          { photoId: "p2", side: "back", status: "pending" },
        ],
      }),
    );
    show();
    expect(screen.queryByText(/didn't come out on our end/)).toBeNull();
  });

  it("a declined one says the copy keeps its photo", () => {
    answers.set("catalogPhotos:suggestion", suggestion({ status: "declined", sides: [] }));
    show();
    expect(screen.getByText("Your copy keeps its photo.")).toBeTruthy();
  });
});
