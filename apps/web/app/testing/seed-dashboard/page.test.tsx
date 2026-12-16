import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listingProblemReasonValidator } from "@/convex/schema";

const mocks = vi.hoisted(() => ({
  seedSale: vi.fn(),
  seedSync: vi.fn(),
  finishSync: vi.fn(),
  clearSeeds: vi.fn(),
  seedUsage: vi.fn(),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    testing: {
      seedMyTestSale: "seedMyTestSale",
      seedMyTestSync: "seedMyTestSync",
      seedMyTestSyncFinish: "seedMyTestSyncFinish",
      clearMyTestDashboardSeeds: "clearMyTestDashboardSeeds",
      seedMyTestUsageSnapshot: "seedMyTestUsageSnapshot",
    },
  },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: (ref: string) =>
    ({
      seedMyTestSale: mocks.seedSale,
      seedMyTestSync: mocks.seedSync,
      seedMyTestSyncFinish: mocks.finishSync,
      clearMyTestDashboardSeeds: mocks.clearSeeds,
      seedMyTestUsageSnapshot: mocks.seedUsage,
    })[ref],
}));

import TestingSeedDashboardPage, { SYNC_HELD_REASONS, seedRedirect, seedsAsked, syncReadout } from "./page";

const ask = (query: string) => seedsAsked(new URLSearchParams(query));

describe("seedsAsked: what /testing/seed-dashboard seeds", () => {
  it("no ask at all is a sale", () => {
    expect(ask("")).toEqual({ clear: false, sale: true, syncPending: false, syncError: false, syncRecovered: false });
    expect(ask("redirect=/dashboard")).toEqual({ clear: false, sale: true, syncPending: false, syncError: false, syncRecovered: false });
  });

  it("asks combine, and a sync ask alone is no sale", () => {
    expect(ask("syncPending=1")).toEqual({ clear: false, sale: false, syncPending: true, syncError: false, syncRecovered: false });
    expect(ask("sale=1&syncError=1&syncPending=1")).toEqual({ clear: false, sale: true, syncPending: true, syncError: true, syncRecovered: false });
  });

  it("clear seeds nothing, whatever else is asked", () => {
    expect(ask("clear=1&sale=1&syncError=1")).toEqual({ clear: true, sale: false, syncPending: false, syncError: false, syncRecovered: false });
  });

  it("a recovered set is its own ask, no sale, and a failed ask wins over it", () => {
    expect(ask("syncRecovered=1")).toEqual({ clear: false, sale: false, syncPending: false, syncError: false, syncRecovered: true });
    expect(ask("syncError=1&syncRecovered=1")).toEqual({ clear: false, sale: false, syncPending: false, syncError: true, syncRecovered: false });
    expect(ask("clear=1&syncRecovered=1")).toEqual({ clear: true, sale: false, syncPending: false, syncError: false, syncRecovered: false });
  });

  it("NEO-853: sale=today is a sale dated today; sale=1 is not, and clear drops it", () => {
    expect(ask("sale=today")).toEqual({ clear: false, sale: true, saleToday: true, syncPending: false, syncError: false, syncRecovered: false });
    expect(ask("sale=today&syncError=1")).toMatchObject({ sale: true, saleToday: true, syncError: true });
    expect(ask("sale=1").saleToday).toBeUndefined();
    expect(ask("clear=1&sale=today")).toEqual({ clear: true, sale: false, syncPending: false, syncError: false, syncRecovered: false });
  });

  it("only 1 means yes", () => {
    expect(ask("syncError=true")).toEqual({ clear: false, sale: true, syncPending: false, syncError: false, syncRecovered: false });
  });
});

describe("syncReadout: what the sync seed says it did, per marketplace", () => {
  it("names each marketplace, what it got, and why a seed was skipped", () => {
    expect(
      syncReadout([
        { platform: "bsc", pending: true, error: true },
        { platform: "ebay", pending: false, error: true, note: "no queued card: NB lists this account here" },
      ]),
    ).toEqual([
      "sync on bsc: waiting card + failed set",
      "sync on ebay: failed set (no queued card: NB lists this account here)",
    ]);
  });

  it("names a recovered set", () => {
    expect(syncReadout([{ platform: "ebay", pending: false, error: false, recovered: true }])).toEqual(["sync on ebay: recovered set"]);
  });

  it("says nothing was written when a marketplace got nothing", () => {
    expect(syncReadout([{ platform: "ebay", pending: false, error: false, note: "x" }])).toEqual(["sync on ebay: nothing (x)"]);
  });
});

describe("seedRedirect: where the page forwards once done", () => {
  const to = (query: string) => seedRedirect(new URLSearchParams(query));

  it("a path on this site is honoured, query and all", () => {
    expect(to("redirect=/inventory")).toBe("/inventory");
    expect(to(`redirect=${encodeURIComponent("/inventory?tab=boxes")}`)).toBe("/inventory?tab=boxes");
  });

  it("no redirect, or an empty one, is the dashboard", () => {
    expect(to("")).toBe("/dashboard");
    expect(to("redirect=")).toBe("/dashboard");
  });

  it("anything that could leave the site is the dashboard", () => {
    for (const raw of ["//evil.example", "/\\evil.example", "https://evil.example/", "evil.example", "javascript:alert(1)"]) {
      expect(to(`redirect=${encodeURIComponent(raw)}`)).toBe("/dashboard");
    }
  });
});

describe("NEO-536: syncHeld asks for a held set", () => {
  it("a known reason is a held-set ask, no sale; an unknown one is no ask", () => {
    expect(ask("syncHeld=noLink")).toEqual({
      clear: false,
      sale: false,
      syncPending: false,
      syncError: false,
      syncRecovered: false,
      syncHeld: "noLink",
    });
    expect(ask("syncHeld=bogus")).toEqual({ clear: false, sale: true, syncPending: false, syncError: false, syncRecovered: false });
  });

  it("a failed or recovered ask wins over it, and clear drops it", () => {
    expect(ask("syncError=1&syncHeld=noLink").syncHeld).toBeUndefined();
    expect(ask("syncRecovered=1&syncHeld=noLink").syncHeld).toBeUndefined();
    expect(ask("clear=1&syncHeld=noLink").syncHeld).toBeUndefined();
  });

  it("knows every reason a sync records", () => {
    expect([...SYNC_HELD_REASONS].sort()).toEqual(listingProblemReasonValidator.members.map((m) => m.value).sort());
  });

  it("NEO-569: a noLeague held set can be asked for", () => {
    expect(ask("syncHeld=noLeague").syncHeld).toBe("noLeague");
  });

  it("NEO-762: rejectedShipping asks for the rejected set with eBay's no-shipping-service sentence", () => {
    expect(ask("syncHeld=rejectedShipping")).toEqual({
      clear: false,
      sale: false,
      syncPending: false,
      syncError: false,
      syncRecovered: false,
      syncHeld: "rejected",
      noShippingService: true,
    });
    expect(ask("syncHeld=rejected").noShippingService).toBeUndefined();
    expect(ask("syncError=1&syncHeld=rejectedShipping").noShippingService).toBeUndefined();
    expect(ask("clear=1&syncHeld=rejectedShipping").noShippingService).toBeUndefined();
  });

  it("the readout names a held set", () => {
    expect(syncReadout([{ platform: "bsc", pending: false, error: false, held: true }])).toEqual(["sync on bsc: held set"]);
  });
});

describe("NEO-720: syncFinish finishes the seeded sync", () => {
  it("a known outcome is its own ask, no sale; an unknown one is no ask", () => {
    expect(ask("syncFinish=held")).toEqual({
      clear: false,
      sale: false,
      syncPending: false,
      syncError: false,
      syncRecovered: false,
      syncFinish: "held",
    });
    expect(ask("syncFinish=bogus")).toEqual({ clear: false, sale: true, syncPending: false, syncError: false, syncRecovered: false });
    expect(ask("clear=1&syncFinish=clean").syncFinish).toBeUndefined();
  });
});

describe("NEO-787: ?usageSnapshot= asks", () => {
  it("1 seeds the usage counts, 0 removes them, and neither is a sale", () => {
    expect(ask("usageSnapshot=1")).toEqual({ clear: false, sale: false, syncPending: false, syncError: false, syncRecovered: false, usageSnapshot: true });
    expect(ask("usageSnapshot=0")).toEqual({ clear: false, sale: false, syncPending: false, syncError: false, syncRecovered: false, usageSnapshot: false });
    expect(ask("sale=1&usageSnapshot=1").sale).toBe(true);
  });

  it("anything else is no ask, and clear seeds nothing", () => {
    expect(ask("usageSnapshot=yes").usageSnapshot).toBeUndefined();
    expect(ask("usageSnapshot=yes").sale).toBe(true);
    expect(ask("clear=1&usageSnapshot=1").usageSnapshot).toBeUndefined();
  });
});

function ShowWhere() {
  const location = useLocation();
  return <div>landed {location.pathname + location.search}</div>;
}

describe("NEO-720: ?syncFinish= on the page", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
    mocks.seedSale = vi.fn(async () => ({ orderNo: "1", platform: "x", matched: true }));
    mocks.seedSync = vi.fn(async () => ({ platforms: [] }));
    mocks.clearSeeds = vi.fn(async () => ({ sales: 0, queued: 0, records: 0 }));
    mocks.finishSync = vi.fn(async () => ({
      platforms: [
        { platform: "bsc", finished: 1 },
        { platform: "ebay", finished: 0, note: "n" },
      ],
    }));
  });

  it("?syncFinish=held finishes both marketplaces held, seeds no sale, and redirects", async () => {
    render(
      <MemoryRouter initialEntries={["/testing/seed-dashboard?syncFinish=held&redirect=/inventory"]}>
        <Routes>
          <Route path="/testing/seed-dashboard" element={<TestingSeedDashboardPage />} />
          <Route path="*" element={<ShowWhere />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText("landed /inventory")).not.toBeNull());
    expect(mocks.finishSync).toHaveBeenCalledTimes(1);
    expect(mocks.finishSync).toHaveBeenCalledWith({ outcome: "held" });
    expect(mocks.seedSale).not.toHaveBeenCalled();
    expect(mocks.seedSync).not.toHaveBeenCalled();
  });
});

describe("NEO-787: ?usageSnapshot= on the page", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
    mocks.seedSale = vi.fn(async () => ({ orderNo: "1", platform: "x", matched: true }));
    mocks.seedUsage = vi.fn(async (args: { present: boolean }) => ({ present: args.present }));
  });

  it.each([
    ["1", true],
    ["0", false],
  ])("?usageSnapshot=%s seeds only the usage row and redirects", async (value, present) => {
    render(
      <MemoryRouter initialEntries={[`/testing/seed-dashboard?usageSnapshot=${value}&redirect=/dashboard`]}>
        <Routes>
          <Route path="/testing/seed-dashboard" element={<TestingSeedDashboardPage />} />
          <Route path="*" element={<ShowWhere />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText("landed /dashboard")).not.toBeNull());
    expect(mocks.seedUsage).toHaveBeenCalledWith({ present });
    expect(mocks.seedSale).not.toHaveBeenCalled();
  });
});
