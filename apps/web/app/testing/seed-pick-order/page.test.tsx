/**
 * NEO-749 — `/testing/seed-pick-order` seeds a BuySportsCards order by default
 * and an eBay one for `platform=ebay`. Any other `platform` (MySlabs, a typo)
 * must be refused, never read as BuySportsCards.
 */

import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ seed: vi.fn(), seedEbay: vi.fn() }));

vi.mock("@/convex/_generated/api", () => ({
  api: { testing: { seedMyTestPickOrder: "testing:seedMyTestPickOrder", seedMyTestEbayOrder: "testing:seedMyTestEbayOrder" } },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: (ref: string) =>
    ({ "testing:seedMyTestPickOrder": mocks.seed, "testing:seedMyTestEbayOrder": mocks.seedEbay })[ref],
}));

import TestingSeedPickOrderPage from "./page";

function renderPage(query: string) {
  return render(
    <MemoryRouter initialEntries={[`/testing/seed-pick-order${query}`]}>
      <Routes>
        <Route path="/testing/seed-pick-order" element={<TestingSeedPickOrderPage />} />
        <Route path="/done" element={<p>forwarded</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("TestingSeedPickOrderPage platform", () => {
  beforeEach(() => {
    mocks.seed = vi.fn(async () => ({ applied: 1, lines: 1 }));
    mocks.seedEbay = vi.fn(async () => ({ applied: 1, lines: 1 }));
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
  });

  it.each(["myslabs", "ebya", ""])("platform=%j is refused and seeds nothing", async (platform) => {
    renderPage(`?platform=${platform}&order=A1&box=Box&cards=1:1&redirect=/done`);
    expect(await screen.findByText(/Unknown \?platform= parameter/)).toBeTruthy();
    expect(mocks.seed).not.toHaveBeenCalled();
    expect(mocks.seedEbay).not.toHaveBeenCalled();
  });

  it.each(["", "&platform=bsc"])("no platform%s is BuySportsCards", async (extra) => {
    renderPage(`?order=A1&box=Box&cards=1:1&redirect=/done${extra}`);
    expect(await screen.findByText("forwarded")).toBeTruthy();
    expect(mocks.seed).toHaveBeenCalledTimes(1);
    expect(mocks.seedEbay).not.toHaveBeenCalled();
  });

  it("platform=ebay seeds an eBay order", async () => {
    renderPage("?platform=ebay&order=A1&line=1:Card&redirect=/done");
    expect(await screen.findByText("forwarded")).toBeTruthy();
    expect(mocks.seedEbay).toHaveBeenCalledTimes(1);
    expect(mocks.seed).not.toHaveBeenCalled();
  });
});
