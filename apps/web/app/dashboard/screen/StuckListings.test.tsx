/**
 * NEO-982 — Needs a Look's stuck listings: one snag each, the card's title
 * opening its panel; a card that is gone holds the link and "I fixed it"
 * itself, and its done line stays once the subscribed list drops it.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkStuckFixed, StuckListing } from "@/app/collection/final/data/types";
import { getDashboard, type DashboardData } from "../fake-data";
import DashboardScreen from "./DashboardScreen";

afterEach(cleanup);

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={["/dashboard"]}>{children}</MemoryRouter>;
}

const demo = getDashboard();
const someCard = demo.sales!.unshipped.flatMap((o) => o.lines).find((l) => l.card)!.card!;
/** Nothing else for Needs a Look, so it shows for the stuck listings alone. */
const quiet: DashboardData = { ...demo, sales: null, unlistedBoxes: [], inPersonToConfirm: 0 };

const onCard: StuckListing = {
  platform: "ebay",
  linkId: "link-card",
  kind: "up",
  cardId: someCard.id,
  title: someCard.title,
  reason: "The item cannot be ended.",
  url: "https://www.ebay.com/itm/1",
};
const gone: StuckListing = {
  platform: "ebay",
  linkId: "link-gone",
  kind: "up",
  cardId: null,
  title: null,
  reason: "The item cannot be ended.",
  url: "https://www.ebay.com/itm/2",
};

const ok = () => vi.fn<MarkStuckFixed>().mockResolvedValue({ ok: true });
const withStuck = (items: StuckListing[], more = false, markFixed: MarkStuckFixed = ok()): DashboardData => ({
  ...quiet,
  stuckListings: { items, more, markFixed },
});

const look = () => screen.queryByRole("region", { name: "Needs a Look" });
const rows = () => within(look()!).getAllByRole("listitem");

const GONE = "Still up on eBay: a card that's no longer in NeonBinder.";
const DONE = "Got it. NeonBinder has this one fixed.";
const MORE = "There are more stuck listings. Fix these and the rest show up.";

describe("Needs a Look, stuck listings", () => {
  it("is absent with none, and in the demo", () => {
    render(<DashboardScreen data={withStuck([])} />, { wrapper });
    expect(look()).toBeNull();
    cleanup();
    expect(getDashboard().stuckListings).toBeUndefined();
    render(<DashboardScreen data={demo} />, { wrapper });
    expect(screen.queryByText(/Still up on|still offers/)).toBeNull();
  });

  it("a card's listing: the sentence, its title linking to the panel as stock for sale, no button here", () => {
    render(<DashboardScreen data={withStuck([onCard])} />, { wrapper });
    const [row] = rows();
    expect(row.textContent).toBe(
      `Still up on eBay: ${someCard.title}. We couldn't take it down, so it could sell twice.`,
    );
    const link = within(row).getByRole("link", { name: someCard.title });
    const href = new URL(link.getAttribute("href")!, "http://nb.test");
    expect(href.searchParams.get("detail")).toBe(someCard.id);
    expect(href.searchParams.get("side")).toBe("inventory");
    expect(within(look()!).queryByRole("button")).toBeNull();
    expect(within(look()!).queryByRole("link", { name: /Open on eBay/ })).toBeNull();
  });

  it("over says both counts", () => {
    render(<DashboardScreen data={withStuck([{ ...onCard, kind: "over", offered: 2, wanted: 1 }])} />, { wrapper });
    expect(rows()[0].textContent).toBe(
      `eBay still offers 2 of ${someCard.title}, and you have 1. We couldn't lower it, so it could sell twice.`,
    );
  });

  it("a card that is gone carries the reason, the link and the button itself", () => {
    render(<DashboardScreen data={withStuck([gone])} />, { wrapper });
    const [row] = rows();
    expect(within(row).getByText(GONE)).toBeTruthy();
    expect(within(row).getByText("eBay said: The item cannot be ended.")).toBeTruthy();
    expect(within(row).getByRole("link", { name: "Open on eBay (opens in a new tab)" }).getAttribute("href")).toBe(
      gone.url,
    );
    expect(within(row).getByRole("button", { name: "I fixed it on eBay" })).toBeTruthy();
  });

  it("says there are more when the server does", () => {
    render(<DashboardScreen data={withStuck([onCard], true)} />, { wrapper });
    expect(rows().map((r) => r.textContent)).toContain(MORE);
  });

  it("a card's listing leaves as soon as the list drops it", () => {
    const { rerender } = render(<DashboardScreen data={withStuck([onCard])} />, { wrapper });
    expect(look()).not.toBeNull();
    rerender(<DashboardScreen data={withStuck([])} />);
    expect(look()).toBeNull();
  });

  it("fixing a gone card's listing keeps the done line, with the keyboard, after the list drops it", async () => {
    let answer!: (v: { ok: true }) => void;
    const markFixed = vi.fn<MarkStuckFixed>(() => new Promise((resolve) => (answer = resolve)));
    const { rerender } = render(<DashboardScreen data={withStuck([gone], false, markFixed)} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "I fixed it on eBay" }));
    expect(markFixed).toHaveBeenCalledWith("ebay", "link-gone");
    rerender(<DashboardScreen data={withStuck([], false, markFixed)} />);
    answer({ ok: true });
    const done = await screen.findByText(DONE);
    await waitFor(() => expect(document.activeElement).toBe(done.closest("p")));
    expect(within(look()!).queryByText(GONE)).toBeNull();
    expect(within(look()!).queryByRole("button")).toBeNull();
    rerender(<DashboardScreen data={withStuck([], false, markFixed)} />);
    expect(screen.getByText(DONE)).toBeTruthy();
  });

  it("numbers two gone cards' controls so they are told apart", () => {
    render(<DashboardScreen data={withStuck([onCard, gone, { ...gone, linkId: "link-gone-2" }])} />, { wrapper });
    expect(screen.getByRole("button", { name: "I fixed it on eBay (listing 1 of 2)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "I fixed it on eBay (listing 2 of 2)" })).toBeTruthy();
  });
});
