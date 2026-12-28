/**
 * NEO-982 — Needs a Look's stuck listings: one snag each, the card's title
 * opening its panel; a card that is gone holds the link and the button
 * itself, and its done line stays once the subscribed list drops it.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkStuckFixed, StuckListing } from "@/app/collection/final/data/types";
import { getDashboard, type DashboardData, type DashSection } from "../fake-data";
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
  urlIsListing: true,
};
const gone: StuckListing = {
  platform: "ebay",
  linkId: "link-gone",
  kind: "up",
  cardId: null,
  title: null,
  reason: "The item cannot be ended.",
  url: "https://www.ebay.com/itm/2",
  urlIsListing: true,
};

const ok = () => vi.fn<MarkStuckFixed>().mockResolvedValue({ ok: true });
const withStuck = (items: StuckListing[], more = false, markFixed: MarkStuckFixed = ok()): DashboardData => ({
  ...quiet,
  stuckListings: { items, more, markFixed },
});

const look = () => screen.queryByRole("region", { name: "Needs a Look" });
const rows = () => within(look()!).getAllByRole("listitem");

const GONE = "Still up on eBay: a card that's no longer in NeonBinder.";
const DONE = "Got it. NeonBinder has it down on eBay.";
const BUTTON = "I took it down on eBay";
const OPEN = "Open the card to fix it";
const UP = `Still up on eBay: ${someCard.title}. We couldn't take it down, so it can still sell there.`;
const MORE = "There are more stuck listings. Fix these and the rest show up.";
const SORTED = "This one's sorted.";

describe("Needs a Look, stuck listings", () => {
  it("is absent with none, and in the demo", () => {
    render(<DashboardScreen data={withStuck([])} />, { wrapper });
    expect(look()).toBeNull();
    cleanup();
    expect(getDashboard().stuckListings).toBeUndefined();
    render(<DashboardScreen data={demo} />, { wrapper });
    expect(screen.queryByText(/Still up on|Too many on/)).toBeNull();
  });

  it("a card's listing: the sentence, and its title and action linking to the panel as stock for sale", () => {
    render(<DashboardScreen data={withStuck([onCard])} />, { wrapper });
    const [row] = rows();
    expect(row.textContent).toBe(`${UP}${OPEN}`);
    const title = within(row).getByRole("link", { name: someCard.title });
    const action = within(row).getByRole("link", { name: `${OPEN}: ${someCard.title}` });
    expect(action.textContent).toBe(OPEN);
    expect(action.getAttribute("href")).toBe(title.getAttribute("href"));
    const href = new URL(title.getAttribute("href")!, "http://nb.test");
    expect(href.searchParams.get("detail")).toBe(someCard.id);
    expect(href.searchParams.get("side")).toBe("inventory");
    expect(within(look()!).queryByRole("button")).toBeNull();
    expect(within(look()!).queryByRole("link", { name: /on eBay/ })).toBeNull();
    // The panel says what to do; the dashboard sends them there.
    expect(within(look()!).queryByText(/then tell us here/)).toBeNull();
  });

  it("over says what NeonBinder has to sell, never eBay's count", () => {
    render(<DashboardScreen data={withStuck([{ ...onCard, kind: "over", wanted: 1 }])} />, { wrapper });
    expect(rows()[0].textContent).toBe(
      `Too many on eBay: ${someCard.title}. NeonBinder has 1 to sell there, and we couldn't lower the listing, so it could oversell.${OPEN}`,
    );
  });

  it("a card that is gone carries the reason, what to do, the link and the button itself", () => {
    render(<DashboardScreen data={withStuck([gone])} />, { wrapper });
    const [row] = rows();
    expect(within(row).getByText(GONE)).toBeTruthy();
    expect(within(row).getByText("eBay said: The item cannot be ended.")).toBeTruthy();
    expect(within(row).getByText("End the listing on eBay, then tell us here.")).toBeTruthy();
    expect(within(row).getByRole("link", { name: "Open on eBay (opens in a new tab)" }).getAttribute("href")).toBe(
      gone.url,
    );
    expect(within(row).getByRole("button", { name: BUTTON })).toBeTruthy();
    expect(within(row).queryByRole("link", { name: new RegExp(OPEN) })).toBeNull();
  });

  it("with no listing id a gone card's link goes to the site", () => {
    render(<DashboardScreen data={withStuck([{ ...gone, urlIsListing: false }])} />, { wrapper });
    expect(screen.getByRole("link", { name: "Go to eBay (opens in a new tab)" })).toBeTruthy();
  });

  it("numbers two listings of one card on one marketplace, on screen and in both links' names", () => {
    const second = { ...onCard, linkId: "link-card-2" };
    const elsewhere: StuckListing = { ...onCard, platform: "myslabs", linkId: "link-myslabs" };
    render(<DashboardScreen data={withStuck([onCard, second, elsewhere])} />, { wrapper });
    expect(rows().map((r) => within(r).queryByText(/^Listing \d of \d$/)?.textContent ?? "")).toEqual([
      "Listing 1 of 2",
      "Listing 2 of 2",
      "",
    ]);
    for (const n of [1, 2]) {
      expect(screen.getByRole("link", { name: `${someCard.title} (listing ${n} of 2)` })).toBeTruthy();
      expect(screen.getByRole("link", { name: `${OPEN}: ${someCard.title} (listing ${n} of 2)` })).toBeTruthy();
    }
    expect(screen.getByRole("link", { name: `${OPEN}: ${someCard.title}` })).toBeTruthy();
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
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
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

  it("the done line, and the keyboard on it, stay while the rest of the dashboard loads and answers", async () => {
    const data = withStuck([gone]);
    const others = (...loading: DashSection[]): DashboardData => ({ ...data, stuckListings: { ...data.stuckListings!, items: [] }, loading: new Set(loading) });
    const rest: DashSection[] = ["summary", "sync", "sales", "boards", "hopper", "binders", "news"];
    const { rerender } = render(<DashboardScreen data={{ ...data, loading: new Set(rest) }} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    const done = (await screen.findByText(DONE)).closest("p")!;
    await waitFor(() => expect(document.activeElement).toBe(done));
    const region = look();
    rerender(<DashboardScreen data={others("sync", "boards")} />);
    rerender(<DashboardScreen data={others()} />);
    expect(look()).toBe(region);
    expect(screen.getByText(DONE).closest("p")).toBe(done);
    expect(document.activeElement).toBe(done);
  });

  it("numbers two gone cards' listings so they are told apart", () => {
    render(<DashboardScreen data={withStuck([onCard, gone, { ...gone, linkId: "link-gone-2" }])} />, { wrapper });
    expect(screen.getAllByText(/^Listing \d of 2$/).map((p) => p.textContent)).toEqual(["Listing 1 of 2", "Listing 2 of 2"]);
    for (const n of [1, 2]) {
      expect(screen.getByRole("button", { name: `${BUTTON} (listing ${n} of 2)` })).toBeTruthy();
      expect(screen.getByRole("link", { name: `Open on eBay (listing ${n} of 2) (opens in a new tab)` })).toBeTruthy();
    }
  });

  it("a gone card's refused press leaves one neutral line, with the keyboard, once the list drops it", async () => {
    const markFixed = vi.fn<MarkStuckFixed>().mockResolvedValue({ ok: false, error: "Nope." });
    const { rerender } = render(<DashboardScreen data={withStuck([gone], false, markFixed)} />, { wrapper });
    const button = screen.getByRole("button", { name: BUTTON });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Nope."));
    expect(screen.queryByText(SORTED)).toBeNull();
    rerender(<DashboardScreen data={withStuck([], false, markFixed)} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(SORTED).closest("p")));
    expect(within(look()!).queryByText(GONE)).toBeNull();
    expect(within(look()!).queryByRole("button")).toBeNull();
    expect(within(look()!).queryByRole("link", { name: /on eBay/ })).toBeNull();
  });
});
