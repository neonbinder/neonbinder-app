/**
 * NEO-720 — a card or set request's panel on its thread: Withdraw behind the
 * confirm that says what goes with it.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never) => answers.get(getFunctionName(ref)),
    useMutation: (ref: never) => async (args: unknown) => {
      calls.push({ name: getFunctionName(ref), args });
      return { copies: 2, cards: 1 };
    },
  };
});
vi.mock("@/app/collection/final/data/store", () => ({ writeErrorMessage: () => "Something went wrong." }));

import { CardSetPanel } from "./CardSetPanel";

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("collectionRequests:mine", [
    { _id: "r1", kind: "card", status: "waiting", label: "1996 Contenders #12 Ann Ace", copies: 2, cards: 1 },
    { _id: "r2", kind: "card", status: "waiting", label: "Other", copies: 0, cards: 1 },
  ]);
});

describe("CardSetPanel", () => {
  it("withdraws behind a confirm that counts the copies", async () => {
    render(<CardSetPanel id="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw 1996 Contenders #12 Ann Ace" }));
    const group = screen.getByRole("group", { name: "Withdraw 1996 Contenders #12 Ann Ace?" });
    expect(within(group).getByText(/Your 2 copies of it go too\. This can.t be undone\./)).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(calls).toEqual([{ name: "collectionRequests:withdraw", args: { requestId: "r1" } }]));
  });

  it.each(["declined", "closed"])("a %s request offers Remove, and says it stays the collector's", (status) => {
    answers.set("collectionRequests:mine", [
      { _id: "r3", kind: "card", status, label: "A card", copies: 1, cards: 1 },
    ]);
    render(<CardSetPanel id="r3" />);
    expect(screen.getByText("It stays in your collection, just for you.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw A card" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove A card" }));
    expect(screen.getByRole("group", { name: "Remove A card?" })).toBeTruthy();
  });

  it("an added card request links to the card in the collection", () => {
    answers.set("collectionRequests:mine", [
      { _id: "r4", kind: "card", status: "added", label: "A card", copies: 1, cards: 0, addedCardId: "card9" },
    ]);
    render(<MemoryRouter><CardSetPanel id="r4" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "See it in your binder" }).getAttribute("href")).toBe("/collection?tab=checklists&card=card9");
    expect(screen.queryByRole("button", { name: /Withdraw|Remove/ })).toBeNull();
  });

  it("an added set request links to the set, with its leftovers still below", () => {
    answers.set("collectionRequests:mine", [
      { _id: "r5", kind: "set", status: "added", label: "A set", copies: 1, cards: 2, privateSetId: "ps1", addedSetId: "set7" },
    ]);
    answers.set("collectionRequests:privateSetCards", []);
    render(<MemoryRouter><CardSetPanel id="r5" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "See it in your binder" }).getAttribute("href")).toBe("/collection?tab=checklists&set=set7");
  });

  it("a waiting or declined request has no See it link, and an added one with no id has nothing at all", () => {
    render(<MemoryRouter><CardSetPanel id="r1" /></MemoryRouter>);
    expect(screen.queryByRole("link")).toBeNull();
    cleanup();
    answers.set("collectionRequests:mine", [{ _id: "r6", kind: "card", status: "added", label: "A card", copies: 0, cards: 0 }]);
    const { container } = render(<MemoryRouter><CardSetPanel id="r6" /></MemoryRouter>);
    expect(container.textContent).toBe("");
  });

  it("keeps its alert mounted and empty, so a refusal is announced when it arrives", () => {
    render(<CardSetPanel id="r1" />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("");
    expect(alert.className).toContain("empty:hidden");
  });

  it("shows nothing for a request that is not in the list", () => {
    const { container } = render(<CardSetPanel id="nope" />);
    expect(container.textContent).toBe("");
  });
});
