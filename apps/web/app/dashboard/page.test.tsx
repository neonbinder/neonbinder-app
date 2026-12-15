import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { getDashboard, type DashboardData } from "./fake-data";

/**
 * NEO-845 — the signed-in dashboard draws at once and each section fills in on
 * its own: the page holds no whole-page loading screen, it hands the screen
 * whatever the hook has (`data.loading` names the sections still waiting). A
 * read that starts over afterwards keeps its section's last answer in the hook
 * (`useRealDashboard.test.tsx`), so the screen and the card panel open over it
 * never drop out from under the collector.
 */
let current: DashboardData = getDashboard();
vi.mock("./real/useRealDashboard", () => ({ useRealDashboard: () => current }));
vi.mock("./real/useCrewDesk", () => ({
  useRealCrew: () => ({
    desk: undefined,
    openReportOf: () => null,
    awaitingOf: () => null,
    report: async () => ({ requestId: "req-1", noteAdded: true }),
    withdraw: async () => null,
  }),
}));
vi.mock("./real/useMlbReviewCounts", () => ({
  useRealMlbReviewCounts: () => ({ players: undefined, teams: undefined, loading: false }),
}));
vi.mock("./real/useSetsToBuildCount", () => ({ useRealSetsToBuildCount: () => null }));
vi.mock("./real/useUsageSnapshot", () => ({ useRealUsageSnapshot: () => null }));
vi.mock("@/app/collection/final/data/convexStore", () => ({
  ConvexCollectionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// The page's job is which data it hands the screen; the screen has its own tests.
// A stand-in that shows the greeting, and New Listings only when the data has some,
// keeps these about the page and off a whole dashboard's render.
vi.mock("./screen/DashboardScreen", () => ({
  default: ({ data }: { data: DashboardData }) => (
    <>
      <h1>Welcome back, slugger.</h1>
      {data.newListings.length > 0 ? <h2>New Listings</h2> : null}
    </>
  ),
}));

const { default: DashboardPage } = await import("./page");

function draw() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <DashboardPage />
    </MemoryRouter>,
  );
}

const greeting = () => screen.queryByRole("heading", { level: 1, name: "Welcome back, slugger." });

afterEach(() => {
  cleanup();
  current = getDashboard();
});

describe("the signed-in dashboard while its reads settle", () => {
  it("draws the greeting at once, with no whole-page loading screen, while every section loads", () => {
    current = { ...getDashboard(), newListings: [], loading: new Set(["sales", "binders", "news"]) };
    draw();
    expect(greeting()).not.toBeNull();
    expect(screen.queryByText("Loading your dashboard.")).toBeNull();
  });

  it("hands the screen each new answer as it lands", () => {
    current = getDashboard();
    const { rerender } = draw();
    expect(screen.queryByRole("heading", { level: 2, name: "New Listings" })).not.toBeNull();

    current = { ...getDashboard(), newListings: [] };
    rerender(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <DashboardPage />
      </MemoryRouter>,
    );
    expect(greeting()).not.toBeNull();
    expect(screen.queryByRole("heading", { level: 2, name: "New Listings" })).toBeNull();
  });
});
