/**
 * NEO-361 — the admin's review of one card request: approving it as a card
 * already in the set with that number, adding it to its checklist and
 * approving, and declining with a note. The server half (copies moving,
 * the exactly-one guard) is collectionRequests.test.ts.
 *
 * NEO-720: the decision is the panel of the request's thread
 * (`RequestThread`, stood in for here: it has its own tests); a request the
 * collector closed themselves has nothing left to decide.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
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
      return typeof answer === "function" ? answer(args) : answer;
    },
  };
});
// The picker reads players and the theme; neither matters here.
vi.mock("@/components/SetSelector/PlayerPicker", () => ({ default: () => null }));

const threadProps = vi.hoisted(() => [] as { side: string; id: string }[]);
vi.mock("@/app/requests/RequestThread", () => ({
  RequestThread: (props: { side: string; id: string; panel?: ReactNode }) => {
    threadProps.push({ side: props.side, id: props.id });
    return <section aria-label="Thread">{props.panel}</section>;
  },
}));

import type { ReactNode } from "react";
import RequestReview from "./RequestReview";

const SET = {
  _id: "st",
  name: "Contenders",
  season: "1996",
  sport: { _id: "sp", name: "Football" },
  year: { _id: "yr", name: "1996" },
  manufacturer: { _id: "br", name: "Playoff" },
};
const BASE = { _id: "base", name: "Base" };

function review(over: Record<string, unknown> = {}) {
  return {
    _id: "r1",
    kind: "card",
    status: "waiting",
    label: "1996 Contenders #41 Reggie White",
    ownerId: "user",
    requestedAt: 1,
    privateCard: {
      _id: "p1",
      requestId: "r1",
      status: "waiting",
      cardNumber: "41",
      player: "Reggie White",
      set: SET,
      variant: BASE,
      privateSet: null,
    },
    privateSet: null,
    privateSetCards: [],
    sameNumber: [],
    copies: 1,
    ...over,
  };
}

function show() {
  return render(
    <MemoryRouter>
      <RequestReview requestId="r1" onDone={() => {}} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls.length = 0;
  threadProps.length = 0;
  answers.clear();
  answers.set("collectionRequests:approveCard", { moved: 1 });
});

describe("RequestReview", () => {
  it("approves as a card already in the set with that number, with the note", async () => {
    answers.set(
      "collectionRequests:review",
      review({ sameNumber: [{ _id: "k9", cardNumber: "41", cardName: "Reggie White", variant: { name: "Gold" } }] }),
    );
    show();
    fireEvent.change(screen.getByLabelText("Note to the collector (optional)"), { target: { value: "It's the Gold." } });
    fireEvent.click(screen.getByRole("button", { name: "This is the card: Gold #41 Reggie White" }));
    await waitFor(() =>
      expect(calls).toEqual([
        { name: "collectionRequests:approveCard", args: { requestId: "r1", cardId: "k9", note: "It's the Gold." } },
      ]),
    );
    const outcome = await screen.findByText("Added. One line of their copies moved onto it.");
    // The outcome takes the keyboard: the button that acted is gone with its form.
    await waitFor(() => expect(document.activeElement?.contains(outcome)).toBe(true));
  });

  it("adds the card to its checklist, then approves it as that card", async () => {
    answers.set("collectionRequests:review", review());
    answers.set("selectorOptions:addCustomCard", "k10");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Add and approve" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]).toEqual({
      name: "selectorOptions:addCustomCard",
      args: { selectorOptionId: "base", cardNumber: "41", cardName: "Reggie White" },
    });
    expect(calls[1]).toEqual({ name: "collectionRequests:approveCard", args: { requestId: "r1", cardId: "k10" } });
  });

  it("sizes each photo link as a card-shaped frame before the photo loads", () => {
    // A link sized by its image (`h-48 w-auto`) is 0 px wide until the image
    // decodes: nothing to tab onto, and axe's target-size check failed in
    // that window. The frame's width comes from its own height and ratio.
    answers.set(
      "collectionRequests:review",
      review({ privateCard: { ...review().privateCard, frontImageUrl: "https://x.test/f.jpg", backImageUrl: "https://x.test/b.jpg" } }),
    );
    show();
    for (const side of ["Front", "Back"]) {
      const link = screen.getByRole("link", { name: `(opens in a new tab) ${side} of the card` });
      const frame = link.className.split(/\s+/);
      expect(frame).toEqual(expect.arrayContaining(["block", "aspect-[5/7]", "h-48"]));
      expect(frame).not.toContain("w-auto");
      const photo = link.querySelector("img")!;
      // The photo fills the frame and letterboxes rather than crops.
      expect(photo.className.split(/\s+/)).toEqual(expect.arrayContaining(["h-full", "w-full", "object-contain"]));
      expect(photo.className.split(/\s+/)).not.toContain("w-auto");
    }
  });

  it("sits the request's thread under what was asked, as the crew", () => {
    answers.set("collectionRequests:review", review());
    show();
    expect(threadProps.at(-1)).toEqual({ side: "crew", id: "r1" });
  });

  it("a request the collector closed has nothing to decide", () => {
    answers.set("collectionRequests:review", review({ status: "closed", decidedAt: 5 }));
    show();
    screen.getByText("The collector closed this request. Nothing left to decide.");
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add and approve" })).toBeNull();
    expect(screen.queryByLabelText("Note to the collector (optional)")).toBeNull();
  });

  it("an added request opens as a record: its thread, and nothing to decide (NEO-916: opened from Resolved)", () => {
    answers.set("collectionRequests:review", review({ status: "added", decidedAt: 5 }));
    show();
    expect(threadProps.at(-1)).toEqual({ side: "crew", id: "r1" });
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add and approve" })).toBeNull();
    expect(screen.queryByText("That request isn't there anymore.")).toBeNull();
  });

  it("a declined request can still be approved (a change of mind), with no Decline", () => {
    answers.set("collectionRequests:review", review({ status: "declined", decidedAt: 5 }));
    show();
    expect(screen.getByRole("button", { name: "Add and approve" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it("sends a typed checklist to the set builder, and declines", async () => {
    answers.set(
      "collectionRequests:review",
      review({ privateCard: { ...review().privateCard, variant: null, variantName: "Gold Foil" } }),
    );
    answers.set("collectionRequests:decline", null);
    show();
    expect(screen.queryByRole("button", { name: "Add and approve" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open the set builder" }).getAttribute("href")).toBe(
      "/catalog/set-builder?sport=sp&year=yr&brand=br&set=st",
    );
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls).toEqual([{ name: "collectionRequests:decline", args: { requestId: "r1" } }]));
  });
});

describe("NEO-381: \"Also use as the stock photo\"", () => {
  const withPhotos = (front?: string, back?: string) =>
    review({
      privateCard: {
        ...review().privateCard,
        ...(front ? { frontImageUrl: front } : {}),
        ...(back ? { backImageUrl: back } : {}),
      },
      sameNumber: [{ _id: "k9", cardNumber: "41", cardName: "Reggie White", variant: { name: "Gold" } }],
    });
  const box = () => screen.queryByRole("checkbox", { name: "Also use as the stock photo" });
  const approveAsGold = () => fireEvent.click(screen.getByRole("button", { name: "This is the card: Gold #41 Reggie White" }));

  it("is not offered when the request carries no photos", () => {
    answers.set("collectionRequests:review", withPhotos());
    show();
    expect(box()).toBeNull();
  });

  it.each([
    ["a front", "https://x.test/f.jpg", undefined],
    ["a back", undefined, "https://x.test/b.jpg"],
  ])("is offered, unticked, when the request carries %s", (_name, front, back) => {
    answers.set("collectionRequests:review", withPhotos(front, back));
    show();
    expect((box() as HTMLInputElement | null)?.checked).toBe(false);
  });

  it("is not offered on a request the collector closed", () => {
    answers.set("collectionRequests:review", { ...withPhotos("https://x.test/f.jpg"), status: "closed" });
    show();
    expect(box()).toBeNull();
  });

  it("left unticked, approval sends no useAsStockPhoto (as before)", async () => {
    answers.set("collectionRequests:review", withPhotos("https://x.test/f.jpg"));
    show();
    approveAsGold();
    await waitFor(() =>
      expect(calls).toEqual([{ name: "collectionRequests:approveCard", args: { requestId: "r1", cardId: "k9" } }]),
    );
  });

  it("ticked, approval sends useAsStockPhoto and says the photos go on", async () => {
    answers.set("collectionRequests:review", withPhotos("https://x.test/f.jpg", "https://x.test/b.jpg"));
    answers.set("collectionRequests:approveCard", { moved: 1, stockPhotos: 2 });
    show();
    fireEvent.click(box()!);
    approveAsGold();
    await waitFor(() =>
      expect(calls).toEqual([
        { name: "collectionRequests:approveCard", args: { requestId: "r1", cardId: "k9", useAsStockPhoto: true } },
      ]),
    );
    expect(
      await screen.findByText("Added. One line of their copies moved onto it. Their photos are being made into its stock photo."),
    ).toBeTruthy();
  });

  it("one photo queued reads in the singular", async () => {
    answers.set("collectionRequests:review", withPhotos("https://x.test/f.jpg"));
    answers.set("collectionRequests:approveCard", { moved: 2, stockPhotos: 1 });
    show();
    fireEvent.click(box()!);
    approveAsGold();
    expect(
      await screen.findByText("Added. 2 lines of their copies moved onto it. Their photo is being made into its stock photo."),
    ).toBeTruthy();
  });
});
