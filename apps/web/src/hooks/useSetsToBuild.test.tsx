/**
 * NEO-791 — `useSetsToBuild`: `list` is only ever the answer for the asked
 * `sportId` (the dashboard tile's contract), while `shown`/`pending` let the
 * Sets to Build page keep the previous answer drawn during a re-read.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { query, client: { query } };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client }));
vi.mock("@/convex/_generated/api", () => ({
  api: { setsToBuild: { setsToBuild: "setsToBuild:setsToBuild" } },
}));

import { useSetsToBuild } from "./useSetsToBuild";

const answerFor = (label: string) => ({
  sets: [{ setId: label, label, sportLabel: label }],
  total: 1,
  capped: false,
  truncated: false,
  sports: [{ sportId: "sp-a", label: "A" }],
});

beforeEach(() => {
  mocks.query.mockReset();
});

describe("useSetsToBuild", () => {
  it("never puts the previous answer in `list`, but keeps it in `shown` while the re-read is out", async () => {
    let finish: (value: ReturnType<typeof answerFor>) => void = () => {};
    mocks.query.mockImplementation((_ref: string, args: { sportId?: string }) =>
      args.sportId ? new Promise((resolve) => (finish = resolve)) : Promise.resolve(answerFor("all")),
    );
    const { result, rerender } = renderHook(({ sportId }: { sportId?: string }) => useSetsToBuild(true, sportId), {
      initialProps: {} as { sportId?: string },
    });
    expect(result.current.pending).toBe(true);
    expect(result.current.shown).toBeUndefined();
    await waitFor(() => expect(result.current.list?.sets[0].label).toBe("all"));
    expect(result.current.pending).toBe(false);
    expect(result.current.shown).toBe(result.current.list);

    rerender({ sportId: "sp-a" });
    expect(result.current.list).toBeUndefined();
    expect(result.current.pending).toBe(true);
    expect(result.current.shown?.sets[0].label).toBe("all");
    expect(result.current.sports).toHaveLength(1);

    await act(async () => finish(answerFor("a")));
    expect(result.current.list?.sets[0].label).toBe("a");
    expect(result.current.shown?.sets[0].label).toBe("a");
    expect(result.current.pending).toBe(false);
  });

  it("shows nothing for a failed read, and nothing is kept for the next one", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.query.mockImplementation((_ref: string, args: { sportId?: string }) =>
      args.sportId ? Promise.reject(new Error("boom")) : Promise.resolve(answerFor("all")),
    );
    const { result, rerender } = renderHook(({ sportId }: { sportId?: string }) => useSetsToBuild(true, sportId), {
      initialProps: {} as { sportId?: string },
    });
    await waitFor(() => expect(result.current.list).toBeDefined());
    rerender({ sportId: "sp-a" });
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.shown).toBeUndefined();
    expect(result.current.pending).toBe(false);
    rerender({ sportId: "sp-b" });
    expect(result.current.pending).toBe(true);
    expect(result.current.shown).toBeUndefined();
    warn.mockRestore();
  });

  it("reads nothing when not enabled", () => {
    const { result } = renderHook(() => useSetsToBuild(false));
    expect(mocks.query).not.toHaveBeenCalled();
    expect(result.current).toEqual({ list: undefined, shown: undefined, pending: false, sports: undefined, failed: false });
  });
});
