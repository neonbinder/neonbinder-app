/**
 * NEO-720 — which unread counts the binder frame subscribes to: the
 * collector's own for anyone signed in, the crew's for an admin only, and
 * nothing for the dashboard demo (which passes its own tabs) or a signed-out
 * visitor. What the tabs, rows and toggle do with the counts is their own test.
 */
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => [] as { name: string; skipped: boolean }[]);
const state = vi.hoisted(() => ({
  authenticated: true,
  role: undefined as string | undefined,
  loaded: true,
  // The crew's two reads, so either can be left still loading (NEO-976).
  unreadLoading: false,
  reviewLoading: false,
}));
const given = vi.hoisted(() => ({ tabs: undefined as unknown, header: undefined as unknown, nav: undefined as unknown }));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useConvexAuth: () => ({ isAuthenticated: state.authenticated }),
    useQuery: (ref: never, args: unknown) => {
      const name = getFunctionName(ref);
      queries.push({ name, skipped: args === "skip" });
      if (args === "skip") return undefined;
      if (name === "requests:counts") return { unread: 2, more: false };
      if (name === "catalogPhotos:reviewCount") return state.reviewLoading ? undefined : { count: 12, more: false };
      return state.unreadLoading ? undefined : { unread: 9, more: true };
    },
  };
});
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: { publicMetadata: { role: state.role } }, isLoaded: state.loaded }),
}));
vi.mock("@/components/modules/binder-header", () => ({ default: (p: { counts: unknown }) => ((given.header = p.counts), null) }));
vi.mock("@/components/modules/binder-tabs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: (p: { counts: unknown }) => ((given.tabs = p.counts), null),
}));
vi.mock("@/components/modules/mobile-nav", () => ({ default: () => null }));

import BinderLayout from "./binder-layout";

function show(navItems?: never[]) {
  render(
    <MemoryRouter initialEntries={["/inventory"]}>
      <Routes>
        <Route element={<BinderLayout navItems={navItems} />}>
          <Route path="/inventory" element={<p>page</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
const live = (name: string) => queries.some((q) => q.name === name && !q.skipped);

beforeEach(() => {
  queries.length = 0;
  state.authenticated = true;
  state.role = undefined;
  state.loaded = true;
  state.unreadLoading = false;
  state.reviewLoading = false;
  given.tabs = given.header = undefined;
});
afterEach(cleanup);

describe("BinderLayout unread counts", () => {
  it("a signed-in collector reads their own count and never the crew's", () => {
    show();
    expect(live("requests:counts")).toBe(true);
    expect(live("requests:crewCounts")).toBe(false);
    expect(live("catalogPhotos:reviewCount")).toBe(false);
    expect(given.tabs).toEqual({ requests: { unread: 2, more: false } });
    expect(given.header).toBe(given.tabs);
  });

  it("an admin also reads the crew's", () => {
    state.role = "admin";
    show();
    expect(given.tabs).toEqual({
      requests: { unread: 2, more: false },
      crew: { unread: 9, more: true, review: { count: 12, more: false } },
    });
    expect(given.header).toBe(given.tabs);
  });

  it("an admin's two counts arrive on their own: one still loading doesn't hide the other (NEO-976)", () => {
    state.role = "admin";
    state.unreadLoading = true;
    show();
    expect(given.tabs).toMatchObject({ crew: { unread: 0, more: false, review: { count: 12, more: false } } });
    cleanup();
    state.unreadLoading = false;
    state.reviewLoading = true;
    show();
    expect((given.tabs as { crew: unknown }).crew).toEqual({ unread: 9, more: true });
  });

  it("an admin whose role has not loaded does not read the crew's yet", () => {
    state.role = "admin";
    state.loaded = false;
    show();
    expect(live("requests:crewCounts")).toBe(false);
    expect(live("catalogPhotos:reviewCount")).toBe(false);
  });

  it("a signed-out visitor reads nothing", () => {
    state.authenticated = false;
    state.role = "admin";
    show();
    expect(live("requests:counts")).toBe(false);
    expect(live("requests:crewCounts")).toBe(false);
    expect(live("catalogPhotos:reviewCount")).toBe(false);
    expect(given.tabs).toEqual({});
  });

  it("a frame with its own tabs (the demo) reads nothing, even signed in as an admin", () => {
    state.role = "admin";
    show([]);
    expect(live("requests:counts")).toBe(false);
    expect(live("requests:crewCounts")).toBe(false);
    expect(live("catalogPhotos:reviewCount")).toBe(false);
    expect(given.tabs).toEqual({});
  });
});
