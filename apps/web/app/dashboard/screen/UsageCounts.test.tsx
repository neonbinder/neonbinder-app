/**
 * NEO-787 — an admin's usage counts on the dashboard: users, cards in
 * collections and cards in inventory, each with its last 7 days, the nightly
 * count's time in US Central. Only a superadmin (the server sends a second
 * view to nobody else) has the Everyone / Without admins toggle, which lives
 * in the URL and is set with `replace`. Nothing for the demo (no provider).
 */

import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRealUsageSnapshot } from "../real/useUsageSnapshot";
import UsageCounts from "./UsageCounts";
import { UsageProvider, type UsageSnapshot, type UsageState, type UsageView } from "./usage";

const mocks = vi.hoisted(() => ({ admin: true, latest: undefined as unknown, reads: [] as unknown[] }));

vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    mocks.reads.push(args);
    return args === "skip" ? undefined : mocks.latest;
  },
}));
vi.mock("@/convex/_generated/api", () => ({ api: { adminUsage: { latest: "adminUsage:latest" } } }));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: mocks.admin, isLoaded: true }) }));

beforeEach(() => {
  mocks.admin = true;
  mocks.latest = undefined;
  mocks.reads.length = 0;
});
afterEach(cleanup);

const view = (users: number, collection: number, inventory: number, partial = false): UsageView => ({
  users: { total: users, new7d: 1, partial: false },
  collection: { total: collection, new7d: 12, partial },
  inventory: { total: inventory, new7d: 0, partial: false },
});

// 2026-12-10 06:00 UTC, which is midnight in US Central (CST).
const COMPUTED_AT = Date.UTC(2026, 11, 10, 6, 0);

const everyoneOnly: UsageSnapshot = { computedAt: COMPUTED_AT, everyone: view(8, 1234, 56) };
const bothViews: UsageSnapshot = { ...everyoneOnly, withoutAdmins: view(6, 900, 40) };

function Where() {
  const loc = useLocation();
  return <div role="note" aria-label="location">{`${loc.pathname}${loc.search}`}</div>;
}

function draw(state: UsageState | null, entry = "/dashboard") {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <>
            <UsageProvider value={state}>
              <UsageCounts />
            </UsageProvider>
            <Where />
          </>
        ),
      },
    ],
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const ready = (snapshot: UsageSnapshot): UsageState => ({ status: "ready", snapshot });
const location = () => screen.getByLabelText("location").textContent;
const toggle = () => screen.queryByRole("group", { name: "Who to count" });

describe("the usage counts", () => {
  it("shows three stats with the total and what was added in the last 7 days", () => {
    draw(ready(everyoneOnly));
    expect(screen.getByRole("heading", { name: "Usage" })).toBeTruthy();
    const stats = screen.getAllByRole("term").map((t) => t.textContent);
    expect(stats).toEqual(["Users", "Cards in collections", "Cards in inventory"]);
    const collection = screen.getByText("Cards in collections").parentElement as HTMLElement;
    expect(within(collection).getByText("1,234")).toBeTruthy();
    expect(within(collection).getByText("+12 in the last 7 days")).toBeTruthy();
    expect(within(screen.getByText("Users").parentElement as HTMLElement).getByText("8")).toBeTruthy();
  });

  it("says when it counted, in US Central", () => {
    draw(ready(everyoneOnly));
    expect(screen.getByText("As of Dec 10, 12:00 AM CST")).toBeTruthy();
  });

  it("puts a plus on a count a bound stopped early", () => {
    draw(ready({ ...everyoneOnly, everyone: view(8, 1234, 56, true) }));
    const collection = screen.getByText("Cards in collections").parentElement as HTMLElement;
    expect(within(collection).getByText("1,234+")).toBeTruthy();
    expect(within(collection).getByText("+12+ in the last 7 days")).toBeTruthy();
  });

  it("before the first nightly run says so and draws no stats or toggle", () => {
    draw({ status: "none" });
    expect(screen.getByText("Counts arrive after tonight's run.")).toBeTruthy();
    expect(screen.queryAllByRole("term")).toEqual([]);
    expect(toggle()).toBeNull();
  });

  it("while loading holds the place with a status line and no numbers", () => {
    draw({ status: "loading" });
    expect(screen.getByRole("status").textContent).toBe("Counting usage.");
    expect(screen.queryAllByRole("term")).toEqual([]);
    expect(screen.getByRole("heading", { name: "Usage" })).toBeTruthy();
  });

  it("draws nothing without a provider value (the demo, a non-admin)", () => {
    draw(null);
    expect(screen.queryByRole("heading", { name: "Usage" })).toBeNull();
  });
});

describe("the Everyone / Without admins toggle", () => {
  it("is absent for an admin who was sent only the everyone counts, and ?usage=no-admins is ignored", () => {
    draw(ready(everyoneOnly), "/dashboard?usage=no-admins");
    expect(toggle()).toBeNull();
    expect(screen.getByText("1,234")).toBeTruthy();
  });

  it("is there for a superadmin, with Everyone pressed by default", () => {
    draw(ready(bothViews));
    const group = toggle() as HTMLElement;
    expect(within(group).getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "Without admins" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("1,234")).toBeTruthy();
  });

  it("Without admins switches the numbers and writes the URL by replace, so Back leaves the dashboard", () => {
    const router = draw(ready(bothViews), "/somewhere?x=1");
    fireEvent.click(screen.getByRole("button", { name: "Without admins" }));
    expect(screen.getByText("900")).toBeTruthy();
    expect(screen.queryByText("1,234")).toBeNull();
    expect(screen.getByRole("button", { name: "Without admins" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("false");
    expect(location()).toBe("/somewhere?x=1&usage=no-admins");
    expect(router.state.historyAction).toBe("REPLACE");
    // Back to everyone drops the param and keeps the others.
    fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
    expect(location()).toBe("/somewhere?x=1");
    expect(screen.getByText("1,234")).toBeTruthy();
  });

  it("a page opened on ?usage=no-admins starts on Without admins", () => {
    draw(ready(bothViews), "/dashboard?usage=no-admins");
    expect(screen.getByRole("button", { name: "Without admins" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("900")).toBeTruthy();
  });

  it("stays reachable by keyboard: both buttons are in the tab order", () => {
    draw(ready(bothViews));
    for (const name of ["Everyone", "Without admins"]) {
      const button = screen.getByRole("button", { name });
      act(() => button.focus());
      expect(document.activeElement).toBe(button);
    }
  });
});

describe("the real usage snapshot", () => {
  it("is null for a non-admin and never reads", () => {
    mocks.admin = false;
    const { result } = renderHook(() => useRealUsageSnapshot());
    expect(result.current).toBeNull();
    expect(mocks.reads).toEqual(["skip"]);
  });

  it("is loading, then none before the first run, then the row", () => {
    mocks.latest = undefined;
    const loading = renderHook(() => useRealUsageSnapshot());
    expect(loading.result.current).toEqual({ status: "loading" });
    mocks.latest = null;
    const none = renderHook(() => useRealUsageSnapshot());
    expect(none.result.current).toEqual({ status: "none" });
    mocks.latest = bothViews;
    const row = renderHook(() => useRealUsageSnapshot());
    expect(row.result.current).toEqual({ status: "ready", snapshot: bothViews });
    expect(mocks.reads.at(-1)).toEqual({});
  });
});
