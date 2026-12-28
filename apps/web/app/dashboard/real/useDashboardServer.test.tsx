/**
 * NEO-845 — the dashboard's read-once reads travel on their own lane
 * (`useOneOffQuery`: plain HTTP with the Clerk "convex" token), never through
 * `useConvex().query`, which shares the websocket and would hold every
 * subscription back behind the slowest read.
 */

import { renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  socketQuery: vi.fn(),
  httpQuery: vi.fn(),
  setAuth: vi.fn(),
  made: [] as string[],
  mutate: vi.fn(),
  subscribed: undefined as unknown,
  asked: [] as string[],
  getToken: vi.fn(),
  auth: { isLoaded: true, isSignedIn: true, sessionClaims: undefined as { aud?: string } | undefined },
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: h.socketQuery }),
  useMutation: () => h.mutate,
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    h.asked.push(getFunctionName(ref));
    return h.subscribed;
  },
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    constructor(url: string) {
      h.made.push(url);
    }
    setAuth(token: string) {
      h.setAuth(token);
    }
    query(ref: unknown, args: unknown) {
      return h.httpQuery(ref, args);
    }
  },
}));
vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ ...h.auth, getToken: h.getToken }),
}));

import {
  useCouldFit,
  useIntakeRaw,
  useJustCompletedRaw,
  useNewSets,
  useSalesRaw,
  useSalesTotalsRaw,
  useSetBoards,
  useSetProblemsReader,
  useSmartChecklists,
  useStuckListings,
  useSyncAlertsRaw,
} from "./useDashboardServer";

/** The viewer's midnight, as the page sends it (NEO-853). */
const DAY_START = 1_800_000_000_000;

beforeEach(() => {
  h.socketQuery.mockReset();
  h.httpQuery.mockReset();
  h.setAuth.mockReset();
  h.getToken.mockReset();
  h.made.length = 0;
  h.auth = { isLoaded: true, isSignedIn: true, sessionClaims: undefined };
  h.getToken.mockResolvedValue("jwt-1");
  h.httpQuery.mockResolvedValue({ dealer: false, orders: [], more: false });
});
afterEach(() => vi.restoreAllMocks());

describe("the dashboard's one-off reads", () => {
  it("never go through useConvex().query: every read-once hook answers over the HTTP lane", async () => {
    h.httpQuery.mockImplementation(async () => []);
    const { result } = renderHook(() => ({
      sales: useSalesRaw(),
      sync: useSyncAlertsRaw(),
      intake: useIntakeRaw(DAY_START),
      totals: useSalesTotalsRaw(DAY_START),
      newSets: useNewSets(),
      done: useJustCompletedRaw(1),
      boards: useSetBoards(["s1"]),
      smart: useSmartChecklists(["b1"]),
      fit: useCouldFit(["b1"]),
    }));
    await waitFor(() => {
      for (const value of Object.values(result.current)) expect(value).not.toBeUndefined();
    });
    expect(h.httpQuery).toHaveBeenCalledTimes(9);
    expect(h.socketQuery).not.toHaveBeenCalled();
  });

  it("carry the Clerk convex token, asked of Clerk for each read", async () => {
    h.getToken.mockResolvedValueOnce("jwt-a").mockResolvedValueOnce("jwt-b");
    renderHook(() => ({ sales: useSalesRaw(), intake: useIntakeRaw(DAY_START) }));
    await waitFor(() => expect(h.httpQuery).toHaveBeenCalledTimes(2));
    expect(h.getToken).toHaveBeenCalledTimes(2);
    expect(h.getToken).toHaveBeenCalledWith({ template: "convex" });
    expect(h.setAuth.mock.calls.map((c) => c[0]).sort()).toEqual(["jwt-a", "jwt-b"]);
    // One client per read, so no read can pick up another's token.
    expect(h.made).toHaveLength(2);
  });

  it("use the session's own token when it already is the convex one", async () => {
    h.auth.sessionClaims = { aud: "convex" };
    renderHook(() => useSalesRaw());
    await waitFor(() => expect(h.httpQuery).toHaveBeenCalledTimes(1));
    expect(h.getToken).toHaveBeenCalledWith();
  });

  it("wait until Clerk has loaded and the user is signed in", async () => {
    h.auth = { isLoaded: false, isSignedIn: false, sessionClaims: undefined };
    const { result, rerender } = renderHook(() => useSalesRaw());
    expect(result.current).toBeUndefined();
    expect(h.getToken).not.toHaveBeenCalled();
    expect(h.httpQuery).not.toHaveBeenCalled();
    h.auth = { isLoaded: true, isSignedIn: true, sessionClaims: undefined };
    rerender();
    await waitFor(() => expect(result.current).toEqual({ dealer: false, orders: [], more: false }));
  });

  it("answer each on their own: a slow read holds no other one back", async () => {
    let finish: (v: unknown) => void = () => {};
    h.httpQuery.mockImplementation((ref: unknown) =>
      getFunctionName(ref as never) === "dashboard:intake" ? new Promise((resolve) => (finish = resolve)) : Promise.resolve({ dealer: false, orders: [], more: false }),
    );
    const { result } = renderHook(() => ({ sales: useSalesRaw(), intake: useIntakeRaw(DAY_START) }));
    await waitFor(() => expect(result.current.sales).toBeDefined());
    expect(result.current.intake).toBeUndefined();
    finish({ needsYou: 1, unidentified: 0, runs: [], sortedThisWeek: 0, sortedToday: 0, truncated: false });
    await waitFor(() => expect(result.current.intake?.needsYou).toBe(1));
  });

  it("keep today's behaviour on a failed read: its section stays empty and the reason goes to the console, never the token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.httpQuery.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useSalesRaw());
    // The read goes twice (one retry after about a second) before it gives up.
    await waitFor(() => expect(result.current).toEqual({ dealer: false, orders: [], more: false }), {
      timeout: 4000,
    });
    expect(h.httpQuery).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("jwt-1");
  });

  it("fail the read, not the page, when Clerk has no token", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.getToken.mockResolvedValue(null);
    const { result } = renderHook(() => useSalesRaw());
    await waitFor(() => expect(result.current).toEqual({ dealer: false, orders: [], more: false }), {
      timeout: 4000,
    });
    // Asked twice (the retry too), and no request made without a token.
    expect(h.getToken).toHaveBeenCalledTimes(2);
    expect(h.httpQuery).not.toHaveBeenCalled();
  });
});

describe("NEO-853: the sales totals and the hopper's today", () => {
  it("send the viewer's midnight with each read, and the totals read is its own call", async () => {
    h.httpQuery.mockImplementation(async () => ({ today: { cents: 0, orders: 0, more: false }, week: { cents: 0, orders: 0, more: false } }));
    const { result } = renderHook(() => ({ totals: useSalesTotalsRaw(DAY_START), intake: useIntakeRaw(DAY_START) }));
    await waitFor(() => expect(result.current.totals).toBeDefined());
    const calls = h.httpQuery.mock.calls.map(([ref, args]) => [getFunctionName(ref as never), args]);
    expect(calls).toEqual(
      expect.arrayContaining([
        ["dashboard:salesTotals", { dayStartMs: DAY_START }],
        ["dashboard:intake", { dayStartMs: DAY_START }],
      ]),
    );
    expect(h.socketQuery).not.toHaveBeenCalled();
  });

  it("answer zeros when the totals read fails, so no sales widget draws and nothing else waits", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.httpQuery.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useSalesTotalsRaw(DAY_START));
    await waitFor(
      () => expect(result.current).toEqual({ today: { cents: 0, orders: 0, more: false }, week: { cents: 0, orders: 0, more: false } }),
      { timeout: 4000 },
    );
  });
});

describe("NEO-982: the stuck listings", () => {
  it("are left out of a set's 'Show all', which Needs a Look already shows", async () => {
    h.socketQuery.mockResolvedValue({ problems: [], problemsTotal: 0 });
    const { result } = renderHook(() => useSetProblemsReader());
    await result.current("variant-1" as never, "ebay");
    const [[ref, args]] = h.socketQuery.mock.calls;
    expect(getFunctionName(ref as never)).toBe("listingSync:syncSetProblems");
    expect(args).toEqual({ variantId: "variant-1", platform: "ebay", omitStillUp: true });
  });

  it("are subscribed, undefined until answered, and 'fixed' sends the link", async () => {
    h.subscribed = undefined;
    const { result, rerender } = renderHook(() => useStuckListings());
    expect(result.current).toBeUndefined();
    h.subscribed = { items: [], more: true };
    rerender();
    expect(h.asked).toContain("stuckListings:mine");
    expect(result.current).toMatchObject({ items: [], more: true });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    await result.current!.markFixed("ebay", "link-1");
    expect(h.mutate).toHaveBeenCalledWith({ platform: "ebay", linkId: "link-1" });
  });
});
