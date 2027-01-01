/**
 * NEO-845 — `useOneOffQuery`: a read over plain HTTP with Clerk's "convex"
 * token, one retry on any failure, the token never logged. NEO-1159: `action`
 * is the same lane for a read-only action.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  httpQuery: vi.fn(),
  httpAction: vi.fn(),
  setAuth: vi.fn(),
  made: [] as string[],
  getToken: vi.fn(),
  auth: {
    isLoaded: true,
    isSignedIn: true as boolean | undefined,
    sessionClaims: undefined as { aud?: string } | undefined,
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
    action(ref: unknown, args: unknown) {
      return h.httpAction(ref, args);
    }
  },
}));
vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ ...h.auth, getToken: h.getToken }),
}));

import { useOneOffQuery } from "./useOneOffQuery";

const REF = "dashboard:sales" as never;

beforeEach(() => {
  vi.useFakeTimers();
  h.httpQuery.mockReset();
  h.httpAction.mockReset();
  h.setAuth.mockReset();
  h.getToken.mockReset();
  h.made.length = 0;
  h.auth = { isLoaded: true, isSignedIn: true, sessionClaims: undefined };
  h.getToken.mockResolvedValue("jwt-secret-1");
  h.httpQuery.mockResolvedValue("answer");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useOneOffQuery: ready", () => {
  it("is ready once Clerk has loaded and the user is signed in", () => {
    expect(renderHook(() => useOneOffQuery()).result.current.ready).toBe(true);
  });

  it("is not ready before Clerk has loaded", () => {
    h.auth = { isLoaded: false, isSignedIn: undefined, sessionClaims: undefined };
    expect(renderHook(() => useOneOffQuery()).result.current.ready).toBe(false);
  });

  it("is not ready when signed out", () => {
    h.auth = { isLoaded: true, isSignedIn: false, sessionClaims: undefined };
    expect(renderHook(() => useOneOffQuery()).result.current.ready).toBe(false);
  });
});

describe("useOneOffQuery: query", () => {
  it("keeps one identity across renders and reads through the freshest getToken and claims", async () => {
    const { result, rerender } = renderHook(() => useOneOffQuery());
    const first = result.current.query;

    const newer = vi.fn().mockResolvedValue("jwt-newer");
    h.getToken = newer;
    h.auth = { isLoaded: true, isSignedIn: true, sessionClaims: { aud: "convex" } };
    rerender();
    expect(result.current.query).toBe(first);

    await expect(first(REF, { a: 1 } as never)).resolves.toBe("answer");
    // The session's own token (claims say convex), asked of the newest getToken.
    expect(newer).toHaveBeenCalledWith();
    expect(h.setAuth).toHaveBeenCalledWith("jwt-newer");
    expect(h.httpQuery).toHaveBeenCalledWith(REF, { a: 1 });
  });

  it("asks for the convex template when the session's token is not already it", async () => {
    const { result } = renderHook(() => useOneOffQuery());
    await result.current.query(REF as never);
    expect(h.getToken).toHaveBeenCalledWith({ template: "convex" });
    expect(h.httpQuery).toHaveBeenCalledTimes(1);
  });

  it("goes once more after a failure, asking Clerk to skip its cache on the retry", async () => {
    h.httpQuery.mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce("second");
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.query(REF as never);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    // Still waiting: the retry has not gone yet.
    expect(h.httpQuery).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await expect(pending).resolves.toBe("second");
    expect(h.httpQuery).toHaveBeenCalledTimes(2);
    expect(h.getToken.mock.calls).toEqual([
      [{ template: "convex" }],
      [{ template: "convex", skipCache: true }],
    ]);
  });

  it("skips Clerk's cache on the retry on the session-token path too", async () => {
    h.auth.sessionClaims = { aud: "convex" };
    h.httpQuery.mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce("second");
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.query(REF as never);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await expect(pending).resolves.toBe("second");
    expect(h.getToken.mock.calls).toEqual([[], [{ skipCache: true }]]);
  });

  it("retries when getToken throws", async () => {
    h.getToken.mockRejectedValueOnce(new Error("clerk down")).mockResolvedValueOnce("jwt-2");
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.query(REF as never);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await expect(pending).resolves.toBe("answer");
    expect(h.setAuth).toHaveBeenCalledWith("jwt-2");
  });

  it("rejects when the second attempt fails too", async () => {
    h.httpQuery.mockRejectedValue(new Error("down"));
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.query(REF as never);
    const settled = expect(pending).rejects.toThrow("down");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await settled;
    expect(h.httpQuery).toHaveBeenCalledTimes(2);
  });

  it("makes no HTTP call on a null token, and rejects after the retry", async () => {
    h.getToken.mockResolvedValue(null);
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.query(REF as never);
    const settled = expect(pending).rejects.toThrow("No sign-in token");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await settled;
    expect(h.getToken).toHaveBeenCalledTimes(2);
    expect(h.made).toHaveLength(0);
    expect(h.httpQuery).not.toHaveBeenCalled();
  });

  it("logs nothing that holds the token", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    h.httpQuery.mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce("ok");
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.query(REF as never);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await pending;
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain("jwt-secret-1");
  });
});

describe("useOneOffQuery: action (NEO-1159)", () => {
  const ACTION = "setsToBuild:setsToBuild" as never;

  it("sends the action over HTTP with the token, never as a query, and keeps one identity", async () => {
    h.httpAction.mockResolvedValue("merged");
    const { result, rerender } = renderHook(() => useOneOffQuery());
    const first = result.current.action;
    rerender();
    expect(result.current.action).toBe(first);
    await expect(first(ACTION, { sportId: "sp" } as never)).resolves.toBe("merged");
    expect(h.getToken).toHaveBeenCalledWith({ template: "convex" });
    expect(h.setAuth).toHaveBeenCalledWith("jwt-secret-1");
    expect(h.httpAction).toHaveBeenCalledWith(ACTION, { sportId: "sp" });
    expect(h.httpQuery).not.toHaveBeenCalled();
  });

  it("goes once more after a failure, with a fresh token, and no more than once", async () => {
    h.httpAction.mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce("second");
    const { result } = renderHook(() => useOneOffQuery());
    const pending = result.current.action(ACTION);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await expect(pending).resolves.toBe("second");
    expect(h.httpAction).toHaveBeenCalledTimes(2);
    expect(h.getToken.mock.calls).toEqual([
      [{ template: "convex" }],
      [{ template: "convex", skipCache: true }],
    ]);

    h.httpAction.mockReset();
    h.httpAction.mockRejectedValue(new Error("down"));
    const failing = result.current.action(ACTION);
    const settled = expect(failing).rejects.toThrow("down");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await settled;
    expect(h.httpAction).toHaveBeenCalledTimes(2);
  });
});
