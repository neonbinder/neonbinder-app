/**
 * NEO-555 — the hop a spec uses to set up and read its fake eBay seller
 * (`/testing/ebay-fake`). It must take exactly one of ?seller= / ?order= /
 * ?poll=1 / ?item=<number> / ?fulfil= / ?notice=<orderId>, call nothing on a malformed ask, and print a status line the
 * Playwright helper classifies. Every success line starts `[testing-ebay-fake]`
 * and every refusal starts `Error:`, `Give exactly`, a `?param=` or `Testing
 * mode`, as the BSC hop's do.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authed: true,
  loading: false,
  setSeller: vi.fn(),
  addOrder: vi.fn(),
  pollNow: vi.fn(),
  readItem: vi.fn(),
  fulfilOrder: vi.fn(),
  sendNotice: vi.fn(),
  oldConsent: vi.fn(),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    testing: {
      setMyEbaySeller: "testing:setMyEbaySeller",
      addMyEbayOrder: "testing:addMyEbayOrder",
      pollMySalesNow: "testing:pollMySalesNow",
      readMyEbayItem: "testing:readMyEbayItem",
      fulfilMyEbayOrder: "testing:fulfilMyEbayOrder",
      sendMyEbayOrderNotice: "testing:sendMyEbayOrderNotice",
      putMyEbayOnOldConsent: "testing:putMyEbayOnOldConsent",
    },
  },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: mocks.authed, isLoading: mocks.loading }),
  useAction: (ref: string) =>
    ({
      "testing:setMyEbaySeller": mocks.setSeller,
      "testing:addMyEbayOrder": mocks.addOrder,
      "testing:pollMySalesNow": mocks.pollNow,
      "testing:readMyEbayItem": mocks.readItem,
      "testing:fulfilMyEbayOrder": mocks.fulfilOrder,
      "testing:sendMyEbayOrderNotice": mocks.sendNotice,
      "testing:putMyEbayOnOldConsent": mocks.oldConsent,
    })[ref],
}));

import TestingEbayFakePage from "./page";

const DONE = /^\[testing-ebay-fake\] (Seller set|Order added|Order fulfilled|Polled|Item read|Notice sent|Old consent set)/;
const FAILED = /^\[testing-ebay-fake\] (Error:|Give exactly|\?(seller|order|poll|item|fulfil|notice)=|Testing mode)/;
const OLD_CONSENT_DONE = "[testing-ebay-fake] Old consent set: eBay is connected without shipping.";
const enc = (v: unknown) => encodeURIComponent(JSON.stringify(v));

function renderPage(query: string) {
  return render(
    <MemoryRouter initialEntries={[`/testing/ebay-fake${query}`]}>
      <Routes>
        <Route path="/testing/ebay-fake" element={<TestingEbayFakePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const statusText = async (): Promise<string> => {
  const el = await screen.findByText((text) => DONE.test(text) || FAILED.test(text));
  return el.textContent ?? "";
};

const noAction = () => {
  expect(mocks.setSeller).not.toHaveBeenCalled();
  expect(mocks.addOrder).not.toHaveBeenCalled();
  expect(mocks.pollNow).not.toHaveBeenCalled();
  expect(mocks.readItem).not.toHaveBeenCalled();
  expect(mocks.fulfilOrder).not.toHaveBeenCalled();
  expect(mocks.sendNotice).not.toHaveBeenCalled();
  expect(mocks.oldConsent).not.toHaveBeenCalled();
};

describe("TestingEbayFakePage", () => {
  beforeEach(() => {
    mocks.authed = true;
    mocks.loading = false;
    mocks.setSeller = vi.fn(async (a: { fulfillmentPolicies?: unknown[] }) => ({ policies: a.fulfillmentPolicies?.length ?? 0 }));
    mocks.addOrder = vi.fn(async (a: { order: { lines: unknown[] } }) => ({ lines: a.order.lines.length }));
    mocks.pollNow = vi.fn(async () => ({ ordersRead: 2, ordersStored: 1, linesApplied: 3 }));
    mocks.readItem = vi.fn(async () => ({ packageType: "LETTER", weightOz: 3, cardThickness: "35pt" }));
    mocks.fulfilOrder = vi.fn(async () => ({ fulfilled: true }));
    mocks.sendNotice = vi.fn(async () => ({ status: 200 }));
    mocks.oldConsent = vi.fn(async () => ({ connected: true }));
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
  });

  describe("success lines are DONE and not FAILED", () => {
    it("?seller= passes the object through and says how many policies were set", async () => {
      const seller = { fulfillmentPolicies: [{ name: "Tracked", services: [{ code: "USPSGroundAdvantage" }] }] };
      renderPage(`?seller=${enc(seller)}`);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Seller set: 1 shipping policies.");
      expect(DONE.test(line)).toBe(true);
      expect(FAILED.test(line)).toBe(false);
      expect(mocks.setSeller).toHaveBeenCalledWith(seller);
    });

    it("?seller= can opt the other account out of policies", async () => {
      renderPage(`?seller=${enc({ seller: "alt", optedIn: false })}`);
      expect(await statusText()).toBe("[testing-ebay-fake] Seller set: 0 shipping policies.");
      expect(mocks.setSeller).toHaveBeenCalledWith({ seller: "alt", optedIn: false });
    });

    it("?order= passes the order through and says how many lines it holds", async () => {
      const order = { lines: [{ sku: "NB2-1-NM", quantity: 1 }, { title: "Some other card", quantity: 2 }] };
      renderPage(`?order=${enc(order)}`);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Order added: 2 lines.");
      expect(DONE.test(line)).toBe(true);
      expect(mocks.addOrder).toHaveBeenCalledWith({ order });
    });

    it("?order= with a top-level seller picks that account and keeps it out of the order", async () => {
      const lines = [{ quantity: 1 }];
      renderPage(`?order=${enc({ seller: "alt", lines })}`);
      await statusText();
      expect(mocks.addOrder).toHaveBeenCalledWith({ order: { lines }, seller: "alt" });
    });

    it("?fulfil= passes the fulfilment through and says the order was fulfilled (NEO-810)", async () => {
      const fulfil = { orderId: "11-1", trackingNumber: "123456789012", carrierCode: "FEDEX", shippedDateMs: 1_765_000_000_000 };
      renderPage(`?fulfil=${enc(fulfil)}`);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Order fulfilled.");
      expect(DONE.test(line)).toBe(true);
      expect(FAILED.test(line)).toBe(false);
      expect(mocks.fulfilOrder).toHaveBeenCalledWith(fulfil);
      expect(mocks.addOrder).not.toHaveBeenCalled();
    });

    it("?poll=1 polls the ebay platform and says what it read", async () => {
      renderPage("?poll=1");
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Polled: 2 orders read, 1 stored, 3 lines applied.");
      expect(DONE.test(line)).toBe(true);
      expect(FAILED.test(line)).toBe(false);
      expect(mocks.pollNow).toHaveBeenCalledWith({ platform: "ebay" });
      expect(mocks.setSeller).not.toHaveBeenCalled();
      expect(mocks.addOrder).not.toHaveBeenCalled();
    });

    it("?item= reads the listed card by number and prints package, weight and thickness", async () => {
      renderPage(`?item=${encodeURIComponent("TC 1/2")}`);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Item read: package LETTER, weight 3 oz, card thickness 35pt.");
      expect(DONE.test(line)).toBe(true);
      expect(FAILED.test(line)).toBe(false);
      expect(mocks.readItem).toHaveBeenCalledWith({ cardNumber: "TC 1/2" });
      expect(mocks.pollNow).not.toHaveBeenCalled();
    });

    it("?item= says none for what the item does not carry", async () => {
      mocks.readItem = vi.fn(async () => ({ packageType: null, weightOz: null, cardThickness: null }));
      renderPage("?item=7");
      expect(await statusText()).toBe("[testing-ebay-fake] Item read: package none, weight none, card thickness none.");
    });
  });

  describe("a malformed ask prints a FAILED line and calls nothing", () => {
    it.each([
      ["no parameter", ""],
      ["seller and order together", `?seller=${enc({})}&order=${enc({})}`],
      ["seller and poll together", `?seller=${enc({})}&poll=1`],
      ["order and poll together", `?order=${enc({})}&poll=1`],
      ["item and poll together", "?item=1&poll=1"],
      ["notice and poll together", "?notice=11-1&poll=1"],
    ])("%s: exactly one of seller, order, poll or item", async (_name, query) => {
      renderPage(query);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Give exactly one of ?seller=, ?order=, ?poll=1, ?item=, ?fulfil= or ?notice=.");
      expect(FAILED.test(line)).toBe(true);
      expect(DONE.test(line)).toBe(false);
      noAction();
    });

    it.each([
      ["seller", "?seller=%7Bnope"],
      ["order", "?order=%5Bnot-json"],
      ["seller", "?seller="],
    ])("?%s= with bad JSON (%s)", async (which, query) => {
      renderPage(query);
      const line = await statusText();
      expect(line).toBe(`[testing-ebay-fake] ?${which}= is not valid JSON.`);
      expect(FAILED.test(line)).toBe(true);
      noAction();
    });

    it.each([
      ["seller", `?seller=${enc([])}`],
      ["order", `?order=${enc("text")}`],
    ])("?%s= that is not an object (%s)", async (which, query) => {
      renderPage(query);
      const line = await statusText();
      expect(line).toBe(`[testing-ebay-fake] ?${which}= wants a JSON object.`);
      expect(FAILED.test(line)).toBe(true);
      noAction();
    });

    it.each(["", "0", "true"])("?poll=%j is refused", async (value) => {
      renderPage(`?poll=${value}`);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Give exactly ?poll=1.");
      expect(FAILED.test(line)).toBe(true);
      noAction();
    });
  });

  it.each(["", "   "])("?item=%j names no card and is refused", async (value) => {
    renderPage(`?item=${encodeURIComponent(value)}`);
    const line = await statusText();
    expect(line).toBe("[testing-ebay-fake] Give exactly ?item=<card number>.");
    expect(FAILED.test(line)).toBe(true);
    noAction();
  });

  it("?notice= sends that order's notice and says the webhook answered 200, without polling (NEO-1118)", async () => {
    renderPage("?notice=11-22222-33333");
    const line = await statusText();
    expect(line).toBe("[testing-ebay-fake] Notice sent: the webhook answered 200.");
    expect(DONE.test(line)).toBe(true);
    expect(FAILED.test(line)).toBe(false);
    expect(mocks.sendNotice).toHaveBeenCalledWith({ orderId: "11-22222-33333" });
    expect(mocks.pollNow).not.toHaveBeenCalled();
    expect(mocks.addOrder).not.toHaveBeenCalled();
  });

  it.each(["ITEM_MARKED_SHIPPED", "ORDER_CONFIRMATION"])("?notice=&topic=%s sends that notice (NEO-1124)", async (topic) => {
    renderPage(`?notice=11-1&topic=${topic}`);
    expect(await statusText()).toBe("[testing-ebay-fake] Notice sent: the webhook answered 200.");
    expect(mocks.sendNotice).toHaveBeenCalledWith({ orderId: "11-1", topic });
  });

  it("?notice= with a topic it does not know is refused (NEO-1124)", async () => {
    renderPage("?notice=11-1&topic=SHIPPED");
    const line = await statusText();
    expect(line).toBe("[testing-ebay-fake] Give exactly &topic=ITEM_MARKED_SHIPPED, or no topic.");
    expect(FAILED.test(line)).toBe(true);
    noAction();
  });

  it.each([
    ["", {}],
    ["&seller=alt", { seller: "alt" }],
    ["&listing=0", { listing: false }],
    ["&seller=alt&listing=0", { seller: "alt", listing: false }],
  ])("?oldConsent=1%s reconnects on the old consent (NEO-1124)", async (extra, args) => {
    renderPage(`?oldConsent=1${extra}`);
    const line = await statusText();
    expect(line).toBe(OLD_CONSENT_DONE);
    expect(DONE.test(line)).toBe(true);
    expect(FAILED.test(line)).toBe(false);
    expect(mocks.oldConsent).toHaveBeenCalledWith(args);
    expect(mocks.setSeller).not.toHaveBeenCalled();
  });

  it.each(["?oldConsent=0", "?oldConsent=1&seller=main", "?oldConsent=1&listing=1"])(
    "%s is refused (NEO-1124)",
    async (query) => {
      renderPage(query);
      const line = await statusText();
      expect(line).toBe("[testing-ebay-fake] Give exactly ?oldConsent=1, with &seller=alt or &listing=0 if wanted.");
      expect(FAILED.test(line)).toBe(true);
      noAction();
    },
  );

  it.each([412, 500, 503])("?notice= prints a FAILED line when the webhook answers %i", async (status) => {
    mocks.sendNotice = vi.fn(async () => ({ status }));
    renderPage("?notice=11-1");
    const line = await statusText();
    expect(line).toBe(`[testing-ebay-fake] Error: the order notice webhook answered ${status}.`);
    expect(FAILED.test(line)).toBe(true);
    expect(DONE.test(line)).toBe(false);
  });

  it.each(["", "   "])("?notice=%j names no order and is refused", async (value) => {
    renderPage(`?notice=${encodeURIComponent(value)}`);
    const line = await statusText();
    expect(line).toBe("[testing-ebay-fake] Give exactly ?notice=<order id>.");
    expect(FAILED.test(line)).toBe(true);
    noAction();
  });

  it("outside testing mode, prints the FAILED 'Testing mode' line and calls nothing", async () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "false");
    renderPage("?poll=1");
    const line = await statusText();
    expect(line).toBe("[testing-ebay-fake] Testing mode is not enabled in this environment.");
    expect(FAILED.test(line)).toBe(true);
    noAction();
  });

  it("an action's refusal stays on the page as a FAILED 'Error:' line", async () => {
    mocks.addOrder = vi.fn(async () => {
      throw new Error("This deployment does not talk to the fake eBay");
    });
    renderPage(`?order=${enc({ lines: [{ quantity: 1 }] })}`);
    const line = await statusText();
    expect(line).toBe("[testing-ebay-fake] Error: This deployment does not talk to the fake eBay");
    expect(FAILED.test(line)).toBe(true);
    expect(DONE.test(line)).toBe(false);
  });

  it("the status line is the page's one live region, inside <main>, and its text is unchanged", async () => {
    renderPage("?poll=1");
    const line = await statusText();
    const region = screen.getByRole("status");
    expect(region.textContent).toBe(line);
    expect(region.closest("main")).not.toBeNull();
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("signed out, waits for authentication and calls nothing", async () => {
    mocks.authed = false;
    renderPage("?poll=1");
    await waitFor(() => expect(screen.getByText(/Waiting for authentication/)).not.toBeNull());
    noAction();
  });

  it("while the Convex client is still loading, calls nothing yet", async () => {
    mocks.loading = true;
    renderPage("?poll=1");
    await waitFor(() => expect(screen.getByText(/Initializing/)).not.toBeNull());
    noAction();
  });
});
