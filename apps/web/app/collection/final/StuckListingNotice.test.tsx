/**
 * NEO-982 — a listing a marketplace would not take down or lower, on the
 * card's panel: what it says, the two ways out, and what happens to the row
 * as the subscribed list changes under it.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkStuckFixed, StuckListing } from "./data/types";
import StuckListingNotices from "./StuckListingNotice";

afterEach(cleanup);

const TITLE = "2024 Topps Chrome Elly De La Cruz #12 Cincinnati Reds";

function listing(over: Partial<StuckListing> = {}): StuckListing {
  return {
    platform: "ebay",
    linkId: "link-1",
    kind: "up",
    cardId: "card-1",
    title: TITLE,
    url: "https://www.ebay.com/itm/1234",
    ...over,
  };
}

const UP = `Still up on eBay: ${TITLE}. We couldn't take it down, so it could sell twice.`;
const DONE = "Got it. NeonBinder has this one fixed.";
const BUTTON = "I fixed it on eBay";

function draw(listings: readonly StuckListing[] | undefined, markFixed: MarkStuckFixed) {
  const element = (next: readonly StuckListing[] | undefined) => (
    <Theme>
      <StuckListingNotices listings={next} markFixed={markFixed} cardName="Elly De La Cruz #12" />
    </Theme>
  );
  const view = render(element(listings));
  return { ...view, list: (next: readonly StuckListing[]) => view.rerender(element(next)) };
}

const says = (text: string) => screen.queryByText((_, el) => el?.tagName === "P" && el.textContent === text);
const ok = () => vi.fn<MarkStuckFixed>().mockResolvedValue({ ok: true });

describe("what a stuck listing says", () => {
  it("still up, with the marketplace's reason, the link and the button", () => {
    draw([listing({ reason: "The item cannot be ended." })], ok());
    expect(says(UP)).not.toBeNull();
    expect(screen.getByText("eBay said: The item cannot be ended.")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open on eBay (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe("https://www.ebay.com/itm/1234");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByRole("button", { name: BUTTON })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("over: what eBay still offers against what the collector has", () => {
    draw([listing({ kind: "over", offered: 3, wanted: 1 })], ok());
    expect(
      says(`eBay still offers 3 of ${TITLE}, and you have 1. We couldn't lower it, so it could sell twice.`),
    ).not.toBeNull();
    expect(screen.queryByText(/said:/)).toBeNull();
  });

  it("MySlabs is named throughout, and a listing with no title takes the card's name", () => {
    draw([listing({ platform: "myslabs", title: null })], ok());
    expect(
      says("Still up on MySlabs: Elly De La Cruz #12. We couldn't take it down, so it could sell twice."),
    ).not.toBeNull();
    expect(screen.getByRole("link", { name: "Open on MySlabs (opens in a new tab)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "I fixed it on MySlabs" })).toBeTruthy();
  });

  it("nothing at all while loading, or with nothing stuck", () => {
    const view = draw(undefined, ok());
    expect(screen.queryByRole("button")).toBeNull();
    view.list([]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("two listings on one marketplace are told apart to a screen reader", () => {
    draw([listing(), listing({ linkId: "link-2", url: "https://www.ebay.com/itm/5678" })], ok());
    expect(screen.getByRole("button", { name: `${BUTTON} (listing 1 of 2)` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `${BUTTON} (listing 2 of 2)` })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open on eBay (listing 2 of 2) (opens in a new tab)" })).toBeTruthy();
  });
});

describe("I fixed it", () => {
  it("says it is busy, sends one press, then leaves the done line with the keyboard", async () => {
    let answer!: (v: { ok: true }) => void;
    const markFixed = vi.fn<MarkStuckFixed>(() => new Promise((resolve) => (answer = resolve)));
    const view = draw([listing()], markFixed);
    const button = screen.getByRole("button", { name: BUTTON });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(markFixed).toHaveBeenCalledTimes(1);
    expect(markFixed).toHaveBeenCalledWith("ebay", "link-1");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("Marking it fixed…");

    // The subscription drops the row before the press resolves: the row stays.
    view.list([]);
    await act(async () => answer({ ok: true }));
    const done = screen.getByText(DONE).closest("p")!;
    await waitFor(() => expect(document.activeElement).toBe(done));
    expect(screen.queryByRole("button")).toBeNull();
    expect(says(UP)).toBeNull();

    view.list([]);
    expect(screen.getByText(DONE)).toBeTruthy();
  });

  it("a listing flagged again after it was fixed says so again", async () => {
    const view = draw([listing()], ok());
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    await screen.findByText(DONE);
    view.list([]);
    view.list([listing()]);
    expect(screen.queryByText(DONE)).toBeNull();
    expect(screen.getByRole("button", { name: BUTTON })).toBeTruthy();
  });

  it("a refusal shows the server's words, and the button works again", async () => {
    const markFixed = vi
      .fn<MarkStuckFixed>()
      .mockResolvedValueOnce({ ok: false, error: "A sync is running. Try again in a moment." })
      .mockResolvedValue({ ok: true });
    draw([listing()], markFixed);
    const button = screen.getByRole("button", { name: BUTTON });
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("A sync is running. Try again in a moment."),
    );
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    fireEvent.click(button);
    await screen.findByText(DONE);
    expect(markFixed).toHaveBeenCalledTimes(2);
  });

  it("a press that never reaches NeonBinder says so", async () => {
    draw([listing()], vi.fn<MarkStuckFixed>().mockRejectedValue(new Error("offline")));
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("That didn't go through. Give it another shot."),
    );
    expect(says(UP)).not.toBeNull();
  });

  it("fixing one of two keeps its done line in place and leaves the other", async () => {
    const second = listing({ linkId: "link-2", platform: "myslabs", url: "https://myslabs.com/slab/9" });
    const view = draw([listing(), second], ok());
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    await screen.findByText(DONE);
    view.list([second]);
    const done = screen.getByText(DONE);
    const other = screen.getByRole("button", { name: "I fixed it on MySlabs" });
    expect(done.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
