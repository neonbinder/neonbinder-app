import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import SalesTab from "./SalesTab";
import { printOrderSticker } from "@/lib/print/order-sticker-html";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import { BSC_ORDERS_URL, BSC_ORDER_DETAIL_URL } from "./copy";
import { stubListing } from "./stubListing";
import { PageApiContext, type PageApi } from "../../pageApi";
import {
  CollectionStoreContext,
  type ListingExtension,
  type CollectionData,
  type CollectionStoreValue,
} from "../../data/store";
import {
  REAL_CAPABILITIES,
  type Card,
  type CardId,
  type Sale,
  type SalesPage,
} from "../../data/types";

/**
 * NEO-370 — the Sales tab: the collector's orders newest first, a page at a time. The store is a stub; the card names come
 * from the store's `useCards`.
 */
vi.mock("@/lib/print/order-sticker-html", () => ({ printOrderSticker: vi.fn(async () => {}) }));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const GOODEN = {
  id: "c1",
  set: { id: "s1", name: "Topps", season: "1985", year: 1985, brand: { id: "b", name: "Topps" }, sport: { id: "sp", name: "Baseball" } },
  variant: { id: "v1", kind: "base", name: null },
  cardNumber: "620",
  players: [{ id: "p1", name: "Dwight Gooden" }],
  teams: [],
  printRun: null,
  features: [],
  cardVariation: null,
  isVariation: false,
  sortOrder: 1,
} as unknown as Card;

function sale(over: Partial<Sale> & Pick<Sale, "id" | "orderNo">): Sale {
  return {
    platform: "bsc",
    orderDate: new Date(2026, 9, 30).getTime(),
    status: "READY_TO_SHIP",
    totals: { totalCents: 1250, netCents: 1050 },
    items: [],
    ...over,
  };
}

function setup(
  initial: Partial<SalesPage>,
  opts: {
    listing?: boolean;
    sandbox?: boolean;
    url?: string;
    orderSticker?: ListingExtension["orderSticker"];
    confirmInPersonSale?: ListingExtension["confirmInPersonSale"];
    cancelInPersonSale?: ListingExtension["cancelInPersonSale"];
    useInPersonGone?: ListingExtension["useInPersonGone"];
  } = {},
) {
  // What the stub store answers; change it and call `rerender()`.
  const state: { page: Partial<SalesPage> } = { page: initial };
  const loadMore = vi.fn();
  const useCards = vi.fn((ids: readonly CardId[] | null) => ids?.map((id) => (id === "c1" ? GOODEN : null)));
  const listing = stubListing({
    useSales: () => ({ sales: [], canLoadMore: false, loadingMore: false, loadMore, ...state.page }),
    ...(opts.orderSticker ? { orderSticker: opts.orderSticker } : {}),
    ...(opts.confirmInPersonSale ? { confirmInPersonSale: opts.confirmInPersonSale } : {}),
    ...(opts.cancelInPersonSale ? { cancelInPersonSale: opts.cancelInPersonSale } : {}),
    ...(opts.useInPersonGone ? { useInPersonGone: opts.useInPersonGone } : {}),
    ...(opts.sandbox !== undefined
      ? { useEbaySetup: () => ({ connected: true, setupComplete: true, sandbox: opts.sandbox! }) }
      : {}),
  });
  const value = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    data: { useCards } as unknown as CollectionData,
    actions: {},
    ...(opts.listing === false ? {} : { listing }),
  } as CollectionStoreValue;
  const pageApi = { notify: vi.fn(), inform: vi.fn() } as unknown as PageApi;
  // A fresh element each time: re-rendering the same one bails out.
  const tree = () => (
    <Theme>
      <MemoryRouter initialEntries={[opts.url ?? "/inventory?tab=sales"]}>
        <CollectionStoreContext.Provider value={value}>
          <PageApiContext.Provider value={pageApi}>
            <SalesTab />
          </PageApiContext.Provider>
        </CollectionStoreContext.Provider>
      </MemoryRouter>
    </Theme>
  );
  const view = render(tree());
  const rerender = (page: Partial<SalesPage> = state.page) => {
    state.page = page;
    view.rerender(tree());
  };
  return { view, loadMore, useCards, rerender };
}

afterEach(cleanup);

describe("the Sales tab", () => {
  it("draws nothing in a store with no listing (the demo)", () => {
    const { view } = setup({}, { listing: false });
    expect(view.container.textContent).toBe("");
  });

  it("no sales yet: the empty note and the way to BSC's orders page, and no listing switch (Rev 4)", () => {
    setup({ sales: [] });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Selling on BuySportsCards" })).toBeNull();
    expect(screen.getByText(/^No sales yet\./)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open BuySportsCards orders (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe(BSC_ORDERS_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.queryByRole("button", { name: "Show more sales" })).toBeNull();
  });

  it("a populated Sales list passes axe in light and dark (matched, unmatched, mismatched and oversold lines)", async () => {
    const { view, rerender } = setup({
      canLoadMore: true,
      sales: [
        sale({
          id: "o1",
          orderNo: "100245",
          items: [
            { cardId: "c1", condition: "near_mint", quantity: 2, priceCents: 500, applied: true },
            { condition: "excellent", quantity: 1, priceCents: 250, applied: false, problem: "unmatched" },
            { cardId: "c1", condition: "near_mint", quantity: 3, priceCents: 500, applied: true, problem: "oversold", shortBy: 2 },
          ],
        }),
        sale({
          id: "o2",
          orderNo: "100198",
          status: "SHIPPED",
          totals: { subtotalCents: 75 },
          items: [
            { cardId: "c9", condition: "very_good", quantity: 1, priceCents: 75, applied: false, problem: "linkMismatch" },
          ],
        }),
      ],
    });
    expect(screen.getByRole("list", { name: "Orders, newest first" })).toBeTruthy();
    await expectAccessibleInBothModes(view.container, { label: "Sales tab, populated", rerender: () => rerender() });
  });

  it("the first page loading shows a skeleton, not the empty note", () => {
    setup({ sales: undefined });
    expect(screen.queryByText(/^No sales yet\./)).toBeNull();
    expect(screen.queryByRole("list", { name: "Orders, newest first" })).toBeNull();
  });

  it("an order shows its number, status, day, totals and each line by NB's card name", () => {
    setup({
      sales: [
        sale({
          id: "o1",
          orderNo: "100245",
          items: [
            { cardId: "c1", condition: "near_mint", quantity: 2, priceCents: 500, applied: true },
            { condition: "excellent", quantity: 1, priceCents: 250, applied: false, problem: "unmatched" },
            {
              cardId: "c1",
              condition: "near_mint",
              quantity: 3,
              priceCents: 500,
              applied: true,
              problem: "oversold",
              shortBy: 2,
            },
          ],
        }),
      ],
    });
    const orders = screen.getByRole("list", { name: "Orders, newest first" });
    const order = within(orders).getByRole("article", { name: "BuySportsCards order 100245" });
    const orderLink = within(order).getByRole("link", { name: "Open order 100245 on BuySportsCards (opens in a new tab)" });
    expect(orderLink.getAttribute("href")).toBe(BSC_ORDER_DETAIL_URL);
    expect(orderLink.getAttribute("target")).toBe("_blank");
    expect(order.textContent).toContain("Ready to ship");
    expect(order.textContent).toContain("6 cards, $12.50, you keep $10.50");
    const lines = within(order).getAllByRole("listitem").map((li) => li.textContent);
    expect(lines[0]).toBe("2× 1985 Topps #620 Dwight Gooden (Near mint)$5.00 each");
    expect(lines[1]).toContain("1× A BuySportsCards card we can't match (Excellent)$2.50 each");
    expect(lines[1]).toContain("We couldn't match this to a card in NeonBinder");
    expect(lines[2]).toContain("Sold 3 on BuySportsCards but only 1 in your boxes.");
  });

  it("Show more sales loads the next page in place, and waits while one is on its way", () => {
    const { loadMore } = setup({ sales: [sale({ id: "o1", orderNo: "1" })], canLoadMore: true });
    fireEvent.click(screen.getByRole("button", { name: "Show more sales" }));
    expect(loadMore).toHaveBeenCalledTimes(1);
    cleanup();
    const again = setup({ sales: [sale({ id: "o1", orderNo: "1" })], canLoadMore: false, loadingMore: true });
    // The same words while loading, aria-disabled (never native disabled) so focus stays put.
    const button = screen.getByRole("button", { name: "Show more sales" }) as HTMLButtonElement;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(again.loadMore).not.toHaveBeenCalled();
  });

  it("when a page lands, focus moves to its first order and a quiet status says how many show", () => {
    const first = [sale({ id: "o1", orderNo: "1" }), sale({ id: "o2", orderNo: "2" })];
    const { rerender } = setup({ sales: first, canLoadMore: true });
    const status = screen.getAllByRole("status").find((el) => el.classList.contains("sr-only"))!;
    expect(status.textContent).toBe("");
    const button = screen.getByRole("button", { name: "Show more sales" });
    button.focus();
    fireEvent.click(button);
    rerender({ sales: first, canLoadMore: false, loadingMore: true });
    expect(document.activeElement).toBe(button);
    const next = [...first, sale({ id: "o3", orderNo: "3" }), sale({ id: "o4", orderNo: "4" })];
    rerender({ sales: next, canLoadMore: true, loadingMore: false });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "BuySportsCards order 3" }));
    expect(status.textContent).toBe("Showing 4 sales.");

    fireEvent.click(screen.getByRole("button", { name: "Show more sales" }));
    rerender({ sales: next, canLoadMore: false, loadingMore: true });
    const last = [...next, sale({ id: "o5", orderNo: "5" })];
    rerender({ sales: last, canLoadMore: false, loadingMore: false });
    expect(screen.queryByRole("button", { name: "Show more sales" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "BuySportsCards order 5" }));
    expect(status.textContent).toBe("Showing 5 sales. That's every sale.");
  });

  it("a page that brings nothing parks focus on the last order, not the page", () => {
    const first = [sale({ id: "o1", orderNo: "1" })];
    const { rerender } = setup({ sales: first, canLoadMore: true });
    fireEvent.click(screen.getByRole("button", { name: "Show more sales" }));
    // A render before the store starts loading (here its paging flag moved first): nothing moves yet.
    rerender({ sales: first, canLoadMore: false });
    expect(document.activeElement).not.toBe(screen.getByRole("heading", { level: 3, name: "BuySportsCards order 1" }));
    rerender({ sales: first, canLoadMore: false, loadingMore: true });
    rerender({ sales: first, canLoadMore: false, loadingMore: false });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "BuySportsCards order 1" }));
  });

  it("NEO-415: an eBay order says eBay, reads eBay's words, and links to itself (sandbox too)", () => {
    setup(
      {
        sales: [
          sale({
            id: "e1",
            platform: "ebay",
            orderNo: "12-34567-89012",
            status: "NOT_STARTED",
            items: [
              { cardId: "c1", condition: "NM", quantity: 1, priceCents: 2500, applied: true },
              { condition: "EX", quantity: 1, priceCents: 300, applied: false, problem: "unmatched" },
            ],
          }),
        ],
      },
      { sandbox: true },
    );
    // The marketplace is in the order's name, so moving by heading says which one sold it.
    const order = screen.getByRole("article", { name: "eBay order 12-34567-89012" });
    expect(within(order).getByRole("heading", { level: 3, name: "eBay order 12-34567-89012" })).toBeTruthy();
    expect(within(order).getByText("Ready to ship")).toBeTruthy();
    expect(within(order).getByText("(Near Mint or better)")).toBeTruthy();
    // NEO-520: a line NB didn't list is never called a card; with no title it says where it sold.
    expect(within(order).getByText("A sale with no title")).toBeTruthy();
    const link = within(order).getByRole("link", { name: "Open order 12-34567-89012 on eBay (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe("https://www.sandbox.ebay.com/sh/ord/details?orderid=12-34567-89012");
    // Both platforms' orders pages up top: BSC is connected in the stub, eBay sold.
    expect(screen.getByRole("link", { name: "Open eBay orders (opens in a new tab)" }).getAttribute("href")).toBe(
      "https://www.sandbox.ebay.com/sh/ord",
    );
    expect(screen.getByRole("link", { name: "Open BuySportsCards orders (opens in a new tab)" })).toBeTruthy();
  });

  it("NEO-749: a MySlabs sale says MySlabs and links to its slab", () => {
    setup({
      sales: [
        sale({
          id: "m1",
          platform: "myslabs",
          orderNo: "8675309",
          status: "SOLD",
          items: [{ cardId: "c1", condition: "PSA 10", quantity: 1, priceCents: 4500, applied: true }],
        }),
      ],
    });
    const order = screen.getByRole("article", { name: "MySlabs order 8675309" });
    const link = within(order).getByRole("link", { name: "Open slab 8675309 on MySlabs (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe("https://myslabs.com/slab/view/8675309/");
    expect(link.getAttribute("target")).toBe("_blank");
    // MySlabs sold, so its orders page is offered beside the connected BSC's; BSC's search note is BSC's alone.
    expect(screen.getByRole("link", { name: "Open MySlabs orders (opens in a new tab)" })).toBeTruthy();
    expect(within(order).queryByText(/has no link to a single order/)).toBeNull();
  });

  describe("NEO-520: eBay lines NB didn't list", () => {
    const foreign = (over: Record<string, unknown> = {}) => ({
      condition: "",
      quantity: 1,
      priceCents: 499,
      applied: false,
      problem: "unmatched" as const,
      ...over,
    });
    const ebay = (items: Sale["items"], id = "e1") =>
      sale({ id, platform: "ebay", orderNo: "27-11111-22222", status: "NOT_STARTED", totals: { totalCents: 499 }, items });
    const orderOf = (name: string) => screen.getByRole("article", { name });

    it("names a line with no card by eBay's own title, shows the eBay problem line, and hides the empty condition", () => {
      setup({ sales: [ebay([foreign({ title: "2024 Topps Chrome #205 Some Player RC" })])] });
      const line = within(orderOf("eBay order 27-11111-22222")).getAllByRole("listitem")[0];
      expect(line.textContent).toBe(
        "1× 2024 Topps Chrome #205 Some Player RC$4.99 eachNeonBinder didn't list this one. Boxes untouched. Pull it by hand.",
      );
      expect(line.textContent).not.toContain("()");
      expect(line.textContent).not.toMatch(/\bcard\b/i);
    });

    it("a line with no title says it has none, never calling it a card", () => {
      setup({ sales: [ebay([foreign()])] });
      expect(within(orderOf("eBay order 27-11111-22222")).getByText("A sale with no title")).toBeTruthy();
    });

    it("a 200-character title with no spaces wraps instead of running off the screen (WCAG 1.4.10)", () => {
      const title = "X".repeat(200);
      setup({ sales: [ebay([foreign({ title })])] });
      const name = within(orderOf("eBay order 27-11111-22222")).getByText(title);
      expect(name.className).toContain("break-words");
      expect(name.className).toContain("min-w-0");
    });

    it("a blank title falls back to the plain words", () => {
      setup({ sales: [ebay([foreign({ title: "   " })])] });
      expect(within(orderOf("eBay order 27-11111-22222")).getByText("A sale with no title")).toBeTruthy();
    });

    it("the header counts items when any line has no NB card, and the singular is item", () => {
      setup({ sales: [ebay([foreign({ title: "One thing" })])] });
      expect(orderOf("eBay order 27-11111-22222").textContent).toContain("1 item, $4.99");
      cleanup();
      setup({
        sales: [
          ebay([
            { cardId: "c1", condition: "NM", quantity: 2, priceCents: 100, applied: true },
            foreign({ quantity: 3, title: "Lot" }),
          ]),
        ],
      });
      expect(orderOf("eBay order 27-11111-22222").textContent).toContain("5 items");
    });

    it("NEO-749: a MySlabs order counts items when any line has no NB card, like eBay", () => {
      setup({ sales: [sale({ id: "m2", platform: "myslabs", orderNo: "99", totals: { totalCents: 499 }, items: [foreign({ title: "A slab" })] })] });
      expect(orderOf("MySlabs order 99").textContent).toContain("1 item, $4.99");
      cleanup();
      setup({ sales: [sale({ id: "m3", platform: "myslabs", orderNo: "98", items: [{ cardId: "c1", condition: "PSA 10", quantity: 2, priceCents: 100, applied: true }] })] });
      expect(orderOf("MySlabs order 98").textContent).toContain("2 cards");
    });

    it("an order whose every line has an NB card still counts cards", () => {
      setup({ sales: [ebay([{ cardId: "c1", condition: "NM", quantity: 2, priceCents: 100, applied: true }])] });
      expect(orderOf("eBay order 27-11111-22222").textContent).toContain("2 cards");
    });

    it("a BuySportsCards line with no card still says cards in the header (its lines are always cards) and keeps its own name and problem words", () => {
      setup({ sales: [sale({ id: "b1", orderNo: "77", items: [{ condition: "excellent", quantity: 1, priceCents: 250, applied: false, problem: "unmatched" }] })] });
      const order = orderOf("BuySportsCards order 77");
      expect(order.textContent).toContain("1 card");
      expect(order.textContent).not.toMatch(/\bitems?\b/);
      expect(order.textContent).toContain("A BuySportsCards card we can't match");
      expect(order.textContent).toContain("We couldn't match this to a card in NeonBinder");
    });

    it("a line whose card left the catalog keeps its words even with a title", () => {
      setup({ sales: [ebay([foreign({ cardId: "gone", problem: undefined, title: "Some title" })])] });
      expect(within(orderOf("eBay order 27-11111-22222")).getByText("A card that has left the catalog")).toBeTruthy();
    });

    it("passes axe in both modes", async () => {
      const { view, rerender } = setup({ sales: [ebay([foreign({ title: "Binder lot" }), foreign({ title: undefined })])] });
      await expectAccessibleInBothModes(view.container, { label: "Sales tab, eBay unmatched lines", rerender: () => rerender() });
    });
  });

  it("NEO-500: a one-order link (?sorder=) marks that order and focuses its heading", () => {
    setup(
      { sales: [sale({ id: "o1", orderNo: "1" }), sale({ id: "o2", orderNo: "2" })] },
      { url: "/inventory?tab=sales&sorder=o2" },
    );
    const head = screen.getByRole("heading", { level: 3, name: "BuySportsCards order 2" });
    expect(document.activeElement).toBe(head);
    expect(head.closest("article")?.getAttribute("aria-current")).toBe("true");
    expect(
      screen.getByRole("heading", { level: 3, name: "BuySportsCards order 1" }).closest("article")?.getAttribute("aria-current"),
    ).toBeNull();
  });

  it("NEO-500: an order past the loaded pages loads more until it shows, then takes focus", () => {
    const first = [sale({ id: "o1", orderNo: "1" })];
    const { loadMore, rerender } = setup({ sales: first, canLoadMore: true }, { url: "/inventory?tab=sales&sorder=o3" });
    expect(loadMore).toHaveBeenCalledTimes(1);
    rerender({ sales: first, canLoadMore: false, loadingMore: true });
    expect(loadMore).toHaveBeenCalledTimes(1);
    const next = [...first, sale({ id: "o2", orderNo: "2" }), sale({ id: "o3", orderNo: "3" })];
    rerender({ sales: next, canLoadMore: true, loadingMore: false });
    expect(loadMore).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "BuySportsCards order 3" }));
  });

  it("NEO-500: an order link waits out a page already loading, and gives up after ten pages", () => {
    const first = [sale({ id: "o1", orderNo: "1" })];
    const { loadMore, rerender } = setup(
      { sales: first, canLoadMore: true, loadingMore: true },
      { url: "/inventory?tab=sales&sorder=missing" },
    );
    expect(loadMore).not.toHaveBeenCalled();
    for (let n = 0; n < 15; n++) {
      rerender({ sales: first, canLoadMore: true, loadingMore: false });
      rerender({ sales: first, canLoadMore: true, loadingMore: true });
    }
    expect(loadMore).toHaveBeenCalledTimes(10);
  });
});

/**
 * NEO-903 — eBay orders the seller shipped together are one entry: both numbers, every line under its
 * own order, one total after refunds and the refund, one sticker.
 */
describe("eBay orders shipped together (NEO-903)", () => {
  const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
  const ebayOrder = (id: string, orderNo: string, over: Partial<Sale> = {}): Sale =>
    sale({
      id,
      platform: "ebay",
      orderNo,
      status: "PARTIALLY_REFUNDED_FULFILLED",
      totals: { totalCents: 253 },
      ...over,
    });
  const newer = ebayOrder("e2", "11-15578-13314", {
    orderDate: new Date(2026, 11, 14).getTime(),
    totals: { totalCents: 424, subtotalCents: 298, refundedCents: 98 },
    amount: { totalCents: 326, refundedCents: 98 },
    items: [{ cardId: "c1", condition: "NM", quantity: 1, priceCents: 298, applied: true }],
  });
  const older = ebayOrder("e1", "27-15548-51600", {
    status: "FULFILLED",
    orderDate: new Date(2026, 11, 12).getTime(),
    amount: { totalCents: 253 },
    items: [{ condition: "", quantity: 2, priceCents: 100, applied: false, problem: "unmatched", title: "A Judge rookie" }],
  });
  const parcel = (over: Partial<Sale> = {}): Sale => ({
    ...newer,
    amount: { totalCents: 579, refundedCents: 98 },
    combined: { orders: [newer, older] },
    ...over,
  });
  const TITLE = "eBay orders 11-15578-13314 and 27-15548-51600";

  it("names both orders, lists each order's lines under its own number, and adds no order of its own", () => {
    setup({ sales: [parcel()] });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    const entry = screen.getByRole("article", { name: TITLE });
    expect(within(entry).getByRole("heading", { level: 3, name: TITLE })).toBeTruthy();
    const first = within(entry).getByRole("group", { name: "eBay order 11-15578-13314" });
    const second = within(entry).getByRole("group", { name: "eBay order 27-15548-51600" });
    expect(within(first).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "1× 1985 Topps #620 Dwight Gooden (Near Mint or better)$2.98 each",
    ]);
    expect(first.textContent).toContain("Partly refunded, shipped");
    expect(within(second).getByText("A Judge rookie")).toBeTruthy();
    expect(second.textContent).toContain("Shipped");
    expect(
      within(first).getByRole("link", { name: "Open order 11-15578-13314 on eBay (opens in a new tab)" }),
    ).toBeTruthy();
    expect(
      within(second).getByRole("link", { name: "Open order 27-15548-51600 on eBay (opens in a new tab)" }),
    ).toBeTruthy();
  });

  it("shows one total after refunds with the refund beside it, and no you-keep it cannot back", () => {
    setup({ sales: [parcel()] });
    const header = screen.getByRole("article", { name: TITLE }).querySelector("header")!;
    expect(header.querySelector("span.ml-auto")!.textContent).toBe("3 items, $5.79 (after $0.98 refunded)");
    expect(header.textContent).not.toContain("you keep");
    expect(screen.getByRole("article", { name: TITLE }).textContent).not.toContain("$3.26");
  });

  it("states no total when an order of the parcel has none, and still says the refund", () => {
    setup({ sales: [parcel({ amount: { refundedCents: 98 } })] });
    const header = screen.getByRole("article", { name: TITLE }).querySelector("header")!;
    expect(header.querySelector("span.ml-auto")!.textContent).toBe("3 items, $0.98 refunded");
    expect(header.textContent).not.toMatch(/\$5\.79/);
  });

  it("one Print QR sticker for the parcel, made from the head order", async () => {
    const orderSticker = vi.fn(async () => ({ token: TOKEN }));
    setup({ sales: [parcel()] }, { orderSticker });
    expect(screen.getAllByRole("button", { name: /^Print QR/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: `Print QR sticker for ${TITLE}` }));
    await waitFor(() => expect(printOrderSticker).toHaveBeenCalledTimes(1));
    expect(orderSticker).toHaveBeenCalledWith("e2");
    vi.clearAllMocks();
  });

  it("?sorder= finds the entry by any of its orders and marks it", () => {
    setup({ sales: [parcel()] }, { url: "/inventory?tab=sales&sorder=e1" });
    const head = screen.getByRole("heading", { level: 3, name: TITLE });
    expect(document.activeElement).toBe(head);
    expect(head.closest("article")?.getAttribute("aria-current")).toBe("true");
  });

  it("?sorder= on a member keeps paging until the parcel shows, then stops", () => {
    const { loadMore, rerender } = setup(
      { sales: [sale({ id: "o1", orderNo: "1" })], canLoadMore: true },
      { url: "/inventory?tab=sales&sorder=e1" },
    );
    expect(loadMore).toHaveBeenCalledTimes(1);
    rerender({ sales: [sale({ id: "o1", orderNo: "1" }), parcel()], canLoadMore: true, loadingMore: false });
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it("an order with a refund shows its total after the refund, and the refund", () => {
    setup({ sales: [newer] });
    const order = screen.getByRole("article", { name: "eBay order 11-15578-13314" });
    const header = order.querySelector("header")!;
    expect(header.querySelector("span.ml-auto")!.textContent).toBe("1 card, $3.26 (after $0.98 refunded)");
    // eBay never stores a net, so there is no you-keep to state.
    expect(header.textContent).not.toContain("you keep");
    expect(order.textContent).toContain("Partly refunded, shipped");
  });

  it("a refunded order with no total reads as the refund alone, never the card subtotal", () => {
    setup({ sales: [{ ...newer, amount: { refundedCents: 98 } }] });
    const order = screen.getByRole("article", { name: "eBay order 11-15578-13314" });
    expect(order.querySelector("header span.ml-auto")!.textContent).toBe("1 card, $0.98 refunded");
    expect(order.querySelector("header")!.textContent).not.toMatch(/\$4\.24|\$2\.98/);
  });

  it("an order with no refund reads as it did", () => {
    setup({ sales: [older] });
    const order = screen.getByRole("article", { name: "eBay order 27-15548-51600" });
    expect(order.querySelector("header")!.textContent).toContain("2 items, $2.53");
    expect(order.textContent).not.toContain("refunded");
  });

  it("passes axe in both modes", async () => {
    const { view, rerender } = setup({ sales: [parcel()] });
    await expectAccessibleInBothModes(view.container, { label: "Sales tab, eBay orders shipped together", rerender: () => rerender() });
  });
});

/**
 * NEO-810 — "Print QR sticker" on each order: a 1 inch sticker for the envelope, whose
 * code is the order's page on /track.
 */
describe("Print QR sticker", () => {
  const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
  const orders = [
    sale({ id: "o1", orderNo: "100245" }),
    sale({ id: "o2", orderNo: "100198", platform: "ebay", status: "PAID" }),
  ];

  afterEach(() => vi.clearAllMocks());

  it("is on every order, named for its order, and left out when the store can't make one", () => {
    setup({ sales: orders }, { orderSticker: async () => ({ token: TOKEN }) });
    expect(screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print QR sticker for eBay order 100198" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Print QR/ })).toHaveLength(2);
    cleanup();
    setup({ sales: orders });
    expect(screen.queryByRole("button", { name: /Print QR/ })).toBeNull();
  });

  it("sits in the order's header, with the order's heading", () => {
    setup({ sales: orders }, { orderSticker: async () => ({ token: TOKEN }) });
    const article = screen.getByRole("article", { name: "BuySportsCards order 100245" });
    const button = within(article).getByRole("button", { name: /^Print QR/ });
    expect(button.closest("header")).toBe(article.querySelector("header"));
    expect(button.textContent).toBe("Print QR sticker");
  });

  it("asks the store for that order's sticker, then prints this origin's /track link with the shop's logo", async () => {
    const orderSticker = vi.fn(async () => ({ token: TOKEN, logoUrl: "https://storage.example/shop.png" }));
    setup({ sales: orders }, { orderSticker });
    fireEvent.click(screen.getByRole("button", { name: "Print QR sticker for eBay order 100198" }));
    await waitFor(() => expect(printOrderSticker).toHaveBeenCalledTimes(1));
    expect(orderSticker).toHaveBeenCalledWith("o2");
    expect(printOrderSticker).toHaveBeenCalledWith({
      url: `${window.location.origin}/track/${TOKEN}`,
      logoUrl: "https://storage.example/shop.png",
      caption: { platform: "eBay", orderNo: "100198" },
    });
  });

  it("names BuySportsCards \"BSC\" on the caption alone: the row and the button keep the full name", async () => {
    setup({ sales: orders }, { orderSticker: async () => ({ token: TOKEN }) });
    fireEvent.click(screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" }));
    await waitFor(() => expect(printOrderSticker).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printOrderSticker).mock.calls[0][0].caption).toEqual({ platform: "BSC", orderNo: "100245" });
    expect(screen.getByRole("heading", { name: "BuySportsCards order 100245" })).toBeTruthy();
  });

  it("prints with no logo when the store returns none", async () => {
    setup({ sales: orders }, { orderSticker: async () => ({ token: TOKEN }) });
    fireEvent.click(screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" }));
    await waitFor(() => expect(printOrderSticker).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printOrderSticker).mock.calls[0][0].logoUrl).toBeUndefined();
  });

  it("changes no URL: the tab stays where it is", async () => {
    setup({ sales: orders }, { orderSticker: async () => ({ token: TOKEN }) });
    const before = window.location.href;
    fireEvent.click(screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" }));
    await waitFor(() => expect(printOrderSticker).toHaveBeenCalled());
    expect(window.location.href).toBe(before);
  });

  it("is busy and ignores a second press while it works", async () => {
    let done: () => void = () => {};
    const orderSticker = vi.fn(() => new Promise<{ token: string }>((resolve) => { done = () => resolve({ token: TOKEN }); }));
    setup({ sales: orders }, { orderSticker });
    const button = screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" });
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(orderSticker).toHaveBeenCalledTimes(1);
    done();
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());
  });

  it("says so beside the order when the store refuses, prints nothing, and clears it on the next try", async () => {
    const orderSticker = vi.fn().mockRejectedValueOnce(new Error("Order not found")).mockResolvedValue({ token: TOKEN });
    setup({ sales: orders }, { orderSticker });
    const button = screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" });
    fireEvent.click(button);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't print that QR. Try again.");
    expect(within(screen.getByRole("article", { name: "BuySportsCards order 100245" })).getByRole("alert")).toBe(alert);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // The button is described by the failure while it shows, and by nothing after.
    expect(button.getAttribute("aria-describedby")).toBe(alert.id);
    expect(alert.id).not.toBe("");
    expect(button.getAttribute("aria-label")).toBe("Print QR sticker for BuySportsCards order 100245");
    expect(printOrderSticker).not.toHaveBeenCalled();
    // The server's own words never reach the page.
    expect(document.body.textContent).not.toContain("Order not found");
    fireEvent.click(button);
    await waitFor(() => expect(printOrderSticker).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button.getAttribute("aria-describedby")).toBeNull();
  });

  it("says so when the print itself fails", async () => {
    vi.mocked(printOrderSticker).mockRejectedValueOnce(new Error("no frame"));
    setup({ sales: orders }, { orderSticker: async () => ({ token: TOKEN }) });
    fireEvent.click(screen.getByRole("button", { name: "Print QR sticker for BuySportsCards order 100245" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't print that QR. Try again.");
  });
});

/**
 * NEO-831 — an in-person sale (a buyer's sticker tap): "In person order <no>", the method, the
 * agreed total against the list total, Confirm / Not paid while it waits, no Print QR and no link.
 */
describe("In-person sales", () => {
  const waiting = sale({
    id: "ip1",
    orderNo: "AB12CD",
    platform: "inPerson",
    status: "PENDING",
    totals: { subtotalCents: 800, totalCents: 800 },
    items: [{ cardId: "c1", condition: "", quantity: 2, priceCents: 400, applied: false }],
    inPerson: { method: "venmo", listCents: 1000, pending: true, expiresAt: Date.now() + 3_600_000, lastUpdated: 777 },
  });
  const paid = sale({
    id: "ip2",
    orderNo: "EF34GH",
    platform: "inPerson",
    status: "PAID",
    totals: { subtotalCents: 500, totalCents: 500 },
    items: [{ cardId: "c1", condition: "near_mint", quantity: 1, priceCents: 500, applied: true }],
    inPerson: { method: "cash", listCents: 500, pending: false, lastUpdated: 778 },
  });
  const ebay = sale({ id: "e1", orderNo: "100198", platform: "ebay", status: "PAID" });
  const ok = () => vi.fn(async () => ({ result: "confirmed" as const, lowered: 2, shortBy: 0, unmatched: 0 }));
  const dropped = () => vi.fn(async () => ({ result: "cancelled" as const }));

  afterEach(() => vi.clearAllMocks());

  it("a waiting row reads Waiting for you, the method, the agreed total against list, and the unit card", () => {
    setup({ sales: [waiting] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped() });
    const row = screen.getByRole("article", { name: "In person order AB12CD" });
    expect(within(row).getByText("Waiting for you")).toBeTruthy();
    // Waiting, the method is the buyer's word, not a fact.
    expect(within(row).getByText("Buyer says Venmo")).toBeTruthy();
    expect(within(row).queryByText("Venmo")).toBeNull();
    expect(row.textContent).toContain("2 cards, agreed $8.00 (list $10.00)");
    expect(within(row).getByText(/Dwight Gooden/)).toBeTruthy();
  });

  it("a waiting cash sale reads Buyer says cash, never Paid cash", () => {
    const cash = sale({ ...waiting, id: "ip3", orderNo: "ZZ99YY", inPerson: { ...waiting.inPerson!, method: "cash" } });
    setup({ sales: [cash] }, { confirmInPersonSale: ok() });
    const row = screen.getByRole("article", { name: "In person order ZZ99YY" });
    expect(within(row).getByText("Buyer says cash")).toBeTruthy();
    expect(within(row).queryByText("Paid cash")).toBeNull();
  });

  it("a waiting row says how many of its cards are already sold, and so does its Confirm dialog", () => {
    const gone = new Map([["ip1", { gone: 5, copies: 6 }]]);
    setup({ sales: [waiting] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped(), useInPersonGone: () => gone });
    const row = screen.getByRole("article", { name: "In person order AB12CD" });
    expect(within(row).getByText("5 of 6 already sold")).toBeTruthy();
    press(CONFIRM);
    const dialog = screen.getByRole("dialog", { name: "Mark order AB12CD paid?" });
    expect(dialog.textContent).toContain("5 of 6 cards in this order are already sold.");
  });

  it("asks the store for the counts of the waiting sales only, and again each time a Confirm dialog opens", () => {
    const asked: { waitingKey: string; confirmOpens: number }[] = [];
    const useInPersonGone: ListingExtension["useInPersonGone"] = (when) => {
      asked.push(when);
      return undefined;
    };
    setup({ sales: [waiting, paid] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped(), useInPersonGone });
    expect(asked.at(-1)).toEqual({ waitingKey: "ip1", confirmOpens: 0 });
    press(CONFIRM);
    expect(asked.at(-1)).toEqual({ waitingKey: "ip1", confirmOpens: 1 });
  });

  it("a waiting row with nothing gone, or a store that can't say, shows no count", () => {
    const none = new Map([["ip1", { gone: 0, copies: 2 }]]);
    setup({ sales: [waiting] }, { confirmInPersonSale: ok(), useInPersonGone: () => none });
    expect(screen.queryByText(/already sold/)).toBeNull();
    cleanup();
    setup({ sales: [waiting] }, { confirmInPersonSale: ok() });
    expect(screen.queryByText(/already sold/)).toBeNull();
  });

  it("a paid row at its list total reads Paid and the method, with no 'agreed' and no buttons", () => {
    setup({ sales: [paid] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped() });
    const row = screen.getByRole("article", { name: "In person order EF34GH" });
    expect(within(row).getByText("Paid")).toBeTruthy();
    expect(within(row).getByText("Paid cash")).toBeTruthy();
    expect(row.textContent).toContain("1 card, $5.00");
    expect(row.textContent).not.toContain("agreed");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("has no Print QR, no marketplace link, no platform chip and no 'No sales yet' copy", () => {
    setup({ sales: [waiting, paid] }, { orderSticker: async () => ({ token: "t" }), confirmInPersonSale: ok() });
    expect(screen.queryByRole("button", { name: /Print QR/ })).toBeNull();
    for (const row of screen.getAllByRole("article")) expect(within(row).queryByRole("link")).toBeNull();
    // The stub is connected to BSC alone: in-person adds no chip of its own.
    expect(within(screen.getByRole("list", { name: "Orders pages" })).getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByText(/^No sales yet/)).toBeNull();
    cleanup();
    // Beside an eBay order, only the eBay row keeps its sticker.
    setup({ sales: [waiting, ebay] }, { orderSticker: async () => ({ token: "t" }) });
    expect(screen.getAllByRole("button", { name: /^Print QR/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Print QR sticker for eBay order 100198" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Orders pages" })).getAllByRole("link")).toHaveLength(2);
  });

  it("Confirm and Not paid only on a waiting row, and only where the store has them", () => {
    setup({ sales: [waiting, paid] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped() });
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Confirm in-person sale AB12CD",
      "Not paid, drop in-person sale AB12CD",
    ]);
    expect(buttons.map((b) => b.textContent)).toEqual(["Confirm", "Not paid"]);
    cleanup();
    setup({ sales: [waiting] });
    expect(screen.queryByRole("button")).toBeNull();
  });

  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const CONFIRM = "Confirm in-person sale AB12CD";
  const NOT_PAID = "Not paid, drop in-person sale AB12CD";

  it("Confirm asks first; nothing is sent until the seller says yes, and Cancel puts the keyboard back", async () => {
    const confirmInPersonSale = ok();
    setup({ sales: [waiting] }, { confirmInPersonSale, cancelInPersonSale: dropped() });
    const button = screen.getByRole("button", { name: CONFIRM });
    button.focus();
    press(CONFIRM);
    const dialog = screen.getByRole("dialog", { name: "Mark order AB12CD paid?" });
    expect(within(dialog).getByText(/can't be undone/)).toBeTruthy();
    expect(confirmInPersonSale).not.toHaveBeenCalled();
    // The list behind the dialog is out of reach while it is up.
    expect(screen.getByRole("list", { name: "Orders, newest first" }).hasAttribute("inert")).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("list", { name: "Orders, newest first" }).hasAttribute("inert")).toBe(false);
    expect(confirmInPersonSale).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("Not paid asks first too, and its buttons never share a name with the ones behind it", () => {
    setup({ sales: [waiting] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped() });
    press(NOT_PAID);
    const dialog = screen.getByRole("dialog", { name: "Drop order AB12CD?" });
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(new Set(names).size).toBe(names.length);
    expect(within(dialog).getByRole("button", { name: "Yes, remove it" })).toBeTruthy();
  });

  it("saying yes to Confirm sends the sale and the lastUpdated the seller saw, then the status line says what came off and takes focus", async () => {
    const confirmInPersonSale = ok();
    setup({ sales: [waiting] }, { confirmInPersonSale, cancelInPersonSale: dropped() });
    press(CONFIRM);
    fireEvent.click(screen.getByRole("button", { name: "Yes, I got paid" }));
    expect(confirmInPersonSale).toHaveBeenCalledWith("ip1", 777);
    const status = await screen.findByText("Order AB12CD confirmed. 2 cards came off your boxes.");
    expect(status.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a sale the buyer re-sent says it changed and asks the seller to look again", async () => {
    const confirmInPersonSale = vi.fn(async () => ({ result: "changed" as const, lowered: 0, shortBy: 0, unmatched: 0 }));
    setup({ sales: [waiting] }, { confirmInPersonSale });
    press(CONFIRM);
    fireEvent.click(screen.getByRole("button", { name: "Yes, I got paid" }));
    await screen.findByText("Order AB12CD changed. Check it again.");
  });

  it("Confirm says how many were already gone when the last copy went first (D6)", async () => {
    const confirmInPersonSale = vi.fn(async () => ({ result: "confirmed" as const, lowered: 1, shortBy: 1, unmatched: 0 }));
    setup({ sales: [waiting] }, { confirmInPersonSale });
    press(CONFIRM);
    fireEvent.click(screen.getByRole("button", { name: "Yes, I got paid" }));
    await screen.findByText("Order AB12CD confirmed. 1 card came off your boxes. 1 already gone.");
  });

  it("saying yes to Not paid asks the store to drop that sale and says so", async () => {
    const cancelInPersonSale = dropped();
    setup({ sales: [waiting] }, { confirmInPersonSale: ok(), cancelInPersonSale });
    press(NOT_PAID);
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    expect(cancelInPersonSale).toHaveBeenCalledWith("ip1");
    await screen.findByText("Order AB12CD dropped. Nothing came off your boxes.");
  });

  it("is busy and ignores a second press while one works", async () => {
    let done: () => void = () => {};
    const confirmInPersonSale = vi.fn(
      () => new Promise<{ result: "confirmed"; lowered: number; shortBy: number; unmatched: number }>((resolve) => {
        done = () => resolve({ result: "confirmed", lowered: 2, shortBy: 0, unmatched: 0 });
      }),
    );
    const cancelInPersonSale = dropped();
    setup({ sales: [waiting] }, { confirmInPersonSale, cancelInPersonSale });
    const confirm = screen.getByRole("button", { name: CONFIRM });
    const notPaid = screen.getByRole("button", { name: NOT_PAID });
    press(CONFIRM);
    const yes = screen.getByRole("button", { name: "Yes, I got paid" });
    fireEvent.click(yes);
    await waitFor(() => expect(confirm.getAttribute("aria-busy")).toBe("true"));
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(notPaid.getAttribute("aria-disabled")).toBe("true");
    // The dialog says it is working and takes no second answer.
    expect(screen.getByRole("button", { name: "Marking paid…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    fireEvent.click(notPaid);
    expect(confirmInPersonSale).toHaveBeenCalledTimes(1);
    expect(cancelInPersonSale).not.toHaveBeenCalled();
    done();
    await screen.findByText(/confirmed\./);
  });

  it("a refused Confirm says so in an alert, leaves the keyboard on the button that was pressed, and a later success clears it", async () => {
    const confirmInPersonSale = vi.fn().mockRejectedValueOnce(new Error("nope")).mockResolvedValue({ result: "confirmed", lowered: 2, shortBy: 0, unmatched: 0 });
    setup({ sales: [waiting] }, { confirmInPersonSale });
    const button = screen.getByRole("button", { name: CONFIRM });
    button.focus();
    press(CONFIRM);
    fireEvent.click(screen.getByRole("button", { name: "Yes, I got paid" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't confirm order AB12CD. Try again.");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
    press(CONFIRM);
    fireEvent.click(screen.getByRole("button", { name: "Yes, I got paid" }));
    await screen.findByText("Order AB12CD confirmed. 2 cards came off your boxes.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("an oversold in-person line reads 'N already gone when you confirmed.'", () => {
    const oversold = sale({
      ...paid,
      id: "ip3",
      orderNo: "IJ56KL",
      items: [{ cardId: "c1", condition: "near_mint", quantity: 2, priceCents: 500, applied: true, problem: "oversold", shortBy: 1 }],
    });
    setup({ sales: [oversold] });
    expect(screen.getByText("1 already gone when you confirmed.")).toBeTruthy();
  });

  it("a populated in-person list passes axe in light and dark", async () => {
    const { view, rerender } = setup({ sales: [waiting, paid] }, { confirmInPersonSale: ok(), cancelInPersonSale: dropped() });
    await expectAccessibleInBothModes(view.container, { label: "Sales tab, in-person rows", rerender: () => rerender() });
  });
});
