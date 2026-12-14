/**
 * NEO-749 — the hop a spec uses to drive its fake MySlabs seller
 * (`/testing/myslabs-fake`). It must take exactly one of ?seller= / ?slabs=1 /
 * ?sell= / ?end= / ?poll=1 / ?tracking= / ?vacation=on|off, call nothing on a malformed ask, and print a status line the
 * spec reads. Every success line starts `[testing-myslabs-fake]` and every
 * refusal is `Error:`, `Give exactly`, a `?param=` or `Testing mode`.
 */

import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authed: true,
  loading: false,
  getKey: vi.fn(),
  connect: vi.fn(),
  listSlabs: vi.fn(),
  markSlab: vi.fn(),
  endSlab: vi.fn(),
  setTracking: vi.fn(),
  pollNow: vi.fn(),
  setVacation: vi.fn(),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    testing: {
      getMyFakeMyslabsKey: "testing:getMyFakeMyslabsKey",
      connectMyFakeMyslabsSeller: "testing:connectMyFakeMyslabsSeller",
      listMyMyslabsSlabs: "testing:listMyMyslabsSlabs",
      markMyMyslabsSlab: "testing:markMyMyslabsSlab",
      endMyMyslabsSlab: "testing:endMyMyslabsSlab",
      setMyMyslabsTracking: "testing:setMyMyslabsTracking",
      pollMySalesNow: "testing:pollMySalesNow",
      setMyMyslabsVacation: "testing:setMyMyslabsVacation",
    },
  },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: mocks.authed, isLoading: mocks.loading }),
  useAction: (ref: string) =>
    ({
      "testing:getMyFakeMyslabsKey": mocks.getKey,
      "testing:connectMyFakeMyslabsSeller": mocks.connect,
      "testing:listMyMyslabsSlabs": mocks.listSlabs,
      "testing:markMyMyslabsSlab": mocks.markSlab,
      "testing:endMyMyslabsSlab": mocks.endSlab,
      "testing:setMyMyslabsTracking": mocks.setTracking,
      "testing:pollMySalesNow": mocks.pollNow,
      "testing:setMyMyslabsVacation": mocks.setVacation,
    })[ref],
}));

import TestingMyslabsFakePage from "./page";

const DONE = /^\[testing-myslabs-fake\] (Seller connected|Seller key|Slabs|Slab \d+ (marked|ended|tracking set)|Polled|Vacation mode)/;
const FAILED = /^\[testing-myslabs-fake\] (Error:|Give exactly|\?(seller|sell|end|as|tracking|number|vacation)=|Testing mode)/;

function renderPage(query: string) {
  return render(
    <MemoryRouter initialEntries={[`/testing/myslabs-fake${query}`]}>
      <Routes>
        <Route path="/testing/myslabs-fake" element={<TestingMyslabsFakePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const statusText = async (): Promise<string> => {
  const el = await screen.findByText((text) => DONE.test(text) || FAILED.test(text));
  return el.textContent ?? "";
};

const noAction = () => {
  expect(mocks.getKey).not.toHaveBeenCalled();
  expect(mocks.connect).not.toHaveBeenCalled();
  expect(mocks.listSlabs).not.toHaveBeenCalled();
  expect(mocks.markSlab).not.toHaveBeenCalled();
  expect(mocks.endSlab).not.toHaveBeenCalled();
  expect(mocks.setTracking).not.toHaveBeenCalled();
  expect(mocks.pollNow).not.toHaveBeenCalled();
  expect(mocks.setVacation).not.toHaveBeenCalled();
};

describe("TestingMyslabsFakePage", () => {
  beforeEach(() => {
    mocks.authed = true;
    mocks.loading = false;
    mocks.getKey = vi.fn(async () => ({ key: "ZmFrZS1waWFy" }));
    mocks.connect = vi.fn(async () => ({ connected: true }));
    mocks.listSlabs = vi.fn(async () => ({
      total: 2,
      slabs: [
        { id: "12", title: "NB card twelve", status: "ON_SALE", externalId: "NB3-x-R-A", priceCents: 1200, shippingCents: 450, minimumOfferCents: 875 },
        { id: "11", title: "NB card eleven", status: "SOLD", externalId: "NB3-y-R-B", priceCents: 999, shippingCents: 0 },
      ],
    }));
    mocks.markSlab = vi.fn(async (a: { slabId: string; event: string }) => ({ slabId: a.slabId, event: a.event }));
    mocks.endSlab = vi.fn(async (a: { slabId: string }) => ({ slabId: a.slabId, alreadyGone: false }));
    mocks.setTracking = vi.fn(async () => ({ set: true }));
    mocks.pollNow = vi.fn(async () => ({ ordersRead: 2, ordersStored: 1, linesApplied: 3 }));
    mocks.setVacation = vi.fn(async (a: { on: boolean }) => ({ on: a.on }));
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
  });

  describe("success lines are DONE and not FAILED", () => {
    it("?seller=1 connects the seller", async () => {
      renderPage("?seller=1");
      expect(await statusText()).toBe("[testing-myslabs-fake] Seller connected.");
      expect(mocks.connect).toHaveBeenCalledWith({});
    });

    it("?seller=key prints the key", async () => {
      renderPage("?seller=key");
      expect(await statusText()).toBe("[testing-myslabs-fake] Seller key: ZmFrZS1waWFy");
    });

    it("?slabs=1 lists id, status and title, one per slab", async () => {
      renderPage("?slabs=1");
      expect(await statusText()).toBe(
        '[testing-myslabs-fake] Slabs: 2. slab 12 ON_SALE $12.00 ship $4.50 min $8.75 "NB card twelve"; slab 11 SOLD $9.99 ship $0.00 "NB card eleven".',
      );
    });

    it("?slabs=1 says how many it shows when there are more, and reads an empty seller", async () => {
      mocks.listSlabs = vi.fn(async () => ({ total: 300, slabs: [{ id: "5", title: "t", status: "ON_SALE", externalId: "e", priceCents: 1200, shippingCents: 0 }] }));
      const first = renderPage("?slabs=1");
      expect(await statusText()).toBe('[testing-myslabs-fake] Slabs: 300 (showing 1). slab 5 ON_SALE $12.00 ship $0.00 "t".');
      first.unmount();
      mocks.listSlabs = vi.fn(async () => ({ total: 0, slabs: [] }));
      renderPage("?slabs=1");
      expect(await statusText()).toBe("[testing-myslabs-fake] Slabs: 0.");
    });

    it.each([
      ["", "PAYMENT_COMPLETE", "paid"],
      ["&as=paid", "PAYMENT_COMPLETE", "paid"],
      ["&as=pending", "SOLD_PAYMENT_PENDING", "pending"],
      ["&as=nonpayment", "NON_PAYMENT", "nonpayment"],
    ])("?sell=42%s marks the slab %s", async (extra, event, word) => {
      renderPage(`?sell=42${extra}`);
      expect(await statusText()).toBe(`[testing-myslabs-fake] Slab 42 marked ${word}.`);
      expect(mocks.markSlab).toHaveBeenCalledWith({ slabId: "42", event });
    });

    it("?end=42 ends the slab as the collector would", async () => {
      renderPage("?end=42");
      expect(await statusText()).toBe("[testing-myslabs-fake] Slab 42 ended.");
      expect(mocks.endSlab).toHaveBeenCalledWith({ slabId: "42" });
    });

    it("?tracking=42&number= puts the tracking number on the slab (NEO-810)", async () => {
      renderPage("?tracking=42&number=1Z999AA10123456784");
      expect(await statusText()).toBe("[testing-myslabs-fake] Slab 42 tracking set.");
      expect(mocks.setTracking).toHaveBeenCalledWith({ slabId: "42", trackingNumber: "1Z999AA10123456784" });
      expect(mocks.markSlab).not.toHaveBeenCalled();
    });

    it("?poll=1 polls MySlabs and says what it read", async () => {
      renderPage("?poll=1");
      expect(await statusText()).toBe("[testing-myslabs-fake] Polled: 2 orders read, 1 stored, 3 lines applied.");
      expect(mocks.pollNow).toHaveBeenCalledWith({ platform: "myslabs" });
    });
  });

  describe("?vacation= (NEO-819)", () => {
    it.each([
      ["on", true],
      ["off", false],
    ])("?vacation=%s sets vacation mode %s", async (word, on) => {
      renderPage(`?vacation=${word}`);
      expect(await statusText()).toBe(`[testing-myslabs-fake] Vacation mode ${word}.`);
      expect(mocks.setVacation).toHaveBeenCalledWith({ on });
    });

    it.each([
      ["empty", "?vacation="],
      ["ON in capitals", "?vacation=ON"],
      ["true", "?vacation=true"],
      ["1", "?vacation=1"],
      ["beside another op", "?vacation=on&poll=1"],
      ["with as", "?vacation=on&as=paid"],
    ])("%s is refused and calls nothing", async (_name, query) => {
      renderPage(query);
      const text = await statusText();
      expect(text).toMatch(FAILED);
      expect(text).not.toMatch(DONE);
      noAction();
    });

    it("prints the thrown reason and stays", async () => {
      mocks.setVacation = vi.fn(async () => {
        throw new Error("Fake MySlabs did not set vacation mode: no answer");
      });
      renderPage("?vacation=on");
      expect(await statusText()).toBe("[testing-myslabs-fake] Error: Fake MySlabs did not set vacation mode: no answer");
    });
  });

  describe("malformed asks call nothing and read as FAILED", () => {
    it.each([
      ["no parameter", ""],
      ["two operations", "?poll=1&slabs=1"],
      ["a seller and a sale", "?seller=1&sell=3"],
      ["?poll= without 1", "?poll=2"],
      ["?slabs= without 1", "?slabs=yes"],
      ["?seller= that is neither", "?seller=other"],
      ["a sell that is not a slab id", "?sell=abc"],
      ["a sell of zero", "?sell=0"],
      ["an empty sell", "?sell="],
      ["an end that is not a slab id", "?end=abc"],
      ["an end of zero", "?end=0"],
      ["an empty end", "?end="],
      ["an end and a sale", "?end=3&sell=3"],
      ["as beside end", "?end=3&as=paid"],
      ["an unknown as", "?sell=3&as=refund"],
      ["as without sell", "?poll=1&as=paid"],
      ["a tracking that is not a slab id", "?tracking=abc&number=1Z999AA10123456784"],
      ["a tracking with no number", "?tracking=42"],
      ["a tracking number with a space", "?tracking=42&number=1Z%20999"],
      ["a tracking and a sale", "?tracking=42&number=1Z9&sell=42"],
      ["number without tracking", "?sell=42&number=1Z9"],
    ])("%s", async (_name, query) => {
      renderPage(query);
      const text = await statusText();
      expect(text).toMatch(FAILED);
      expect(text).not.toMatch(DONE);
      noAction();
    });
  });

  it("prints the thrown reason and stays", async () => {
    mocks.markSlab = vi.fn(async () => {
      throw new Error("Fake MySlabs did not mark the slab: that slab is not for sale (409)");
    });
    renderPage("?sell=7&as=nonpayment");
    expect(await statusText()).toBe(
      "[testing-myslabs-fake] Error: Fake MySlabs did not mark the slab: that slab is not for sale (409)",
    );
  });

  it("does nothing until the Convex client has the Clerk session", async () => {
    mocks.authed = false;
    renderPage("?poll=1");
    expect(await screen.findByText(/Waiting for authentication/)).toBeTruthy();
    noAction();
  });

  it("does nothing outside testing mode", async () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "false");
    renderPage("?poll=1");
    expect(await screen.findByText(/Testing mode is not enabled/)).toBeTruthy();
    noAction();
  });
});
