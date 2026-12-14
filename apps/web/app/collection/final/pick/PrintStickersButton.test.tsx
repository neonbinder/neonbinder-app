import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { printOrderStickers } from "@/lib/print/order-sticker-html";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import { CollectionModeProvider } from "../mode";
import { CollectionStoreContext, type ListingExtension } from "../data/store";
import { REAL_CAPABILITIES } from "../data/types";
import { stubListing } from "../inventory/listing/stubListing";
import { DemoPickListProvider, DEMO_PICK_DATA } from "./demoPickStore";
import PickListTab from "./PickListTab";
import type { PickListData, SaleLine } from "./types";

/**
 * NEO-810 — the Pick List's "Print QR stickers": one sticker per distinct order on the list, one print dialog.
 */
vi.mock("@/lib/print/order-sticker-html", () => ({ printOrderStickers: vi.fn(async () => {}) }));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const TOKEN = (id: string) => `tok-${id}-AbCdEfGhIjKlMnOp`;
const BUTTON = "Print QR stickers";

/** The first lines of the demo's fixture, re-filed under chosen orders (an order may carry several lines). */
function lines(orders: Array<[id: string, venue: string, number: string]>): SaleLine[] {
  return DEMO_PICK_DATA.lines.slice(0, orders.length).map((line, i) => ({
    ...line,
    id: `line-${i}`,
    order: { id: orders[i][0], venue: orders[i][1], number: orders[i][2] },
  }));
}

function show(
  data: Partial<PickListData>,
  opts: { orderSticker?: ListingExtension["orderSticker"]; withListing?: boolean } = {},
) {
  const store = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    listing: stubListing(opts.orderSticker ? { orderSticker: opts.orderSticker } : {}),
  } as never;
  const tab = (
    <DemoPickListProvider data={{ ...DEMO_PICK_DATA, ...data }}>
      <PickListTab />
    </DemoPickListProvider>
  );
  return render(
    <Theme>
      <MemoryRouter initialEntries={["/inventory?tab=pick"]}>
        <CollectionModeProvider mode="app" surface="inventory">
          {opts.withListing === false ? (
            tab
          ) : (
            <CollectionStoreContext.Provider value={store}>{tab}</CollectionStoreContext.Provider>
          )}
        </CollectionModeProvider>
      </MemoryRouter>
    </Theme>,
  );
}

const button = () => screen.getByRole("button", { name: BUTTON });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Print QR stickers", () => {
  it("sits beside Print list, and is left out of the demo and of a store that can't make a sticker", async () => {
    const data = { lines: lines([["a", "eBay", "1"], ["b", "BSC", "2"]]) };
    show(data, { orderSticker: async () => ({ token: "t" }) });
    const toolbar = (await screen.findByRole("button", { name: "Print list" })).parentElement!;
    expect(within(toolbar).getByRole("button", { name: BUTTON })).toBeTruthy();
    expect(toolbar.className).toContain("nb-pick-noprint");
    cleanup();
    show(data, { withListing: false });
    await screen.findByRole("button", { name: "Print list" });
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
    cleanup();
    show(data, {});
    await screen.findByRole("button", { name: "Print list" });
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
  });

  it("is not there with nothing to pull", async () => {
    show({ lines: [] }, { orderSticker: async () => ({ token: "t" }) });
    await screen.findByRole("heading", { name: "Pick List" });
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
  });

  it("asks the store once per distinct order and prints every one, in order-label order, in one dialog", async () => {
    const orderSticker = vi.fn(async (id: string) => ({ token: TOKEN(id), logoUrl: "https://storage.example/shop.png" }));
    // Three lines on order b, one each on a and c; pulled or not makes no difference.
    show(
      { lines: lines([["c", "eBay", "12-3471"], ["b", "BSC", "88213"], ["b", "BSC", "88213"], ["b", "BSC", "88213"], ["a", "eBay", "12-3456"]]) },
      { orderSticker },
    );
    fireEvent.click(await screen.findByRole("button", { name: BUTTON }));
    await waitFor(() => expect(printOrderStickers).toHaveBeenCalledTimes(1));
    expect(orderSticker).toHaveBeenCalledTimes(3);
    expect(orderSticker.mock.calls.map((c) => c[0]).sort()).toEqual(["a", "b", "c"]);
    const [stickers, logoUrl] = vi.mocked(printOrderStickers).mock.calls[0];
    expect(logoUrl).toBe("https://storage.example/shop.png");
    expect(stickers.map((s) => s.caption)).toEqual([
      { platform: "BSC", orderNo: "88213" },
      { platform: "eBay", orderNo: "12-3456" },
      { platform: "eBay", orderNo: "12-3471" },
    ]);
    expect(stickers.map((s) => s.url)).toEqual([
      `${window.location.origin}/track/${TOKEN("b")}`,
      `${window.location.origin}/track/${TOKEN("a")}`,
      `${window.location.origin}/track/${TOKEN("c")}`,
    ]);
  });

  it("asks four at a time", async () => {
    let inFlight = 0;
    let most = 0;
    const releases: Array<() => void> = [];
    const orderSticker = vi.fn(
      (id: string) =>
        new Promise<{ token: string }>((resolve) => {
          inFlight++;
          most = Math.max(most, inFlight);
          releases.push(() => {
            inFlight--;
            resolve({ token: TOKEN(id) });
          });
        }),
    );
    const orders = ["a", "b", "c", "d", "e", "f"].map((id, i): [string, string, string] => [id, "eBay", `1-${i}`]);
    show({ lines: lines(orders) }, { orderSticker });
    fireEvent.click(await screen.findByRole("button", { name: BUTTON }));
    await waitFor(() => expect(orderSticker).toHaveBeenCalledTimes(4));
    expect(most).toBe(4);
    while (releases.length) {
      releases.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    await waitFor(() => expect(printOrderStickers).toHaveBeenCalledTimes(1));
    expect(orderSticker).toHaveBeenCalledTimes(6);
    expect(most).toBe(4);
    expect(vi.mocked(printOrderStickers).mock.calls[0][0]).toHaveLength(6);
  });

  it("is busy while it prepares, stays focusable, and ignores a second press", async () => {
    let done: () => void = () => {};
    const orderSticker = vi.fn(
      () =>
        new Promise<{ token: string }>((resolve) => {
          done = () => resolve({ token: "t" });
        }),
    );
    show({ lines: lines([["a", "eBay", "1"]]) }, { orderSticker });
    const first = await screen.findByRole("button", { name: BUTTON });
    first.focus();
    fireEvent.click(first);
    const busy = await screen.findByRole("button", { name: "Preparing stickers…" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    // The change is announced too, not only re-labelled: an always-mounted live region reads it out.
    // The tab carries other status regions, so find ours as the button's sibling.
    const status = busy.nextElementSibling as HTMLElement;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("Preparing stickers…");
    expect((busy as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(busy);
    expect(orderSticker).toHaveBeenCalledTimes(1);
    done();
    const again = await screen.findByRole("button", { name: BUTTON });
    expect(again.getAttribute("aria-busy")).toBeNull();
    expect(status.isConnected).toBe(true);
    expect(status.textContent).toBe("");
    expect(printOrderStickers).toHaveBeenCalledTimes(1);
  });

  it("prints nothing and says so when any order's sticker can't be made", async () => {
    const orderSticker = vi.fn(async (id: string) => {
      if (id === "b") throw new Error("Order not found");
      return { token: TOKEN(id) };
    });
    show({ lines: lines([["a", "eBay", "1"], ["b", "BSC", "2"], ["c", "eBay", "3"]]) }, { orderSticker });
    fireEvent.click(await screen.findByRole("button", { name: BUTTON }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't print the QR stickers. Try again.");
    expect(printOrderStickers).not.toHaveBeenCalled();
    expect(button().getAttribute("aria-describedby")).toBe(alert.id);
    expect(button().getAttribute("aria-busy")).toBeNull();
    // Try again clears the line.
    orderSticker.mockImplementation(async (id: string) => ({ token: TOKEN(id) }));
    fireEvent.click(button());
    await waitFor(() => expect(printOrderStickers).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so when the print itself fails", async () => {
    vi.mocked(printOrderStickers).mockRejectedValueOnce(new Error("no frame"));
    show({ lines: lines([["a", "eBay", "1"]]) }, { orderSticker: async () => ({ token: "t" }) });
    fireEvent.click(await screen.findByRole("button", { name: BUTTON }));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't print the QR stickers");
  });

  it("covers every order whatever the filters: it reads the list, not the view", async () => {
    const orderSticker = vi.fn(async (id: string) => ({ token: TOKEN(id) }));
    show({ lines: lines([["a", "eBay", "1"], ["b", "BSC", "2"]]) }, { orderSticker });
    fireEvent.click(await screen.findByRole("button", { name: BUTTON }));
    await waitFor(() => expect(printOrderStickers).toHaveBeenCalled());
    expect(vi.mocked(printOrderStickers).mock.calls[0][0]).toHaveLength(2);
  });

  it("passes axe in both themes, with the failure line showing", { timeout: 30_000 }, async () => {
    const orderSticker = vi.fn(async () => {
      throw new Error("no");
    });
    const { container } = show({ lines: lines([["a", "eBay", "1"]]) }, { orderSticker });
    fireEvent.click(await screen.findByRole("button", { name: BUTTON }));
    await screen.findByRole("alert");
    await expectAccessibleInBothModes(container, { label: "Pick List with Print QR stickers, failed" });
  });
});
