/**
 * NEO-743 / NEO-915 — the one subscription to the card-tag vocabulary, as the attention
 * rule reads it: undefined until read, then the entries without the stamp.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: { attributeTags: { list: "attributeTags.list" } },
}));
let answer: unknown;
const refs: unknown[] = [];
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown) => {
    refs.push(ref);
    return answer;
  },
}));

import { useKnownTags } from "./useKnownTags";

beforeEach(() => {
  answer = undefined;
  refs.length = 0;
});

describe("useKnownTags", () => {
  it("is undefined until the list has been read", () => {
    const { result } = renderHook(() => useKnownTags());
    expect(result.current).toBeUndefined();
  });

  it("an empty list is an answer, not 'unread'", () => {
    answer = [];
    const { result } = renderHook(() => useKnownTags());
    expect(result.current).toEqual([]);
  });

  it("reads the vocabulary as the server does: a code token and a duplicate read as no row", () => {
    answer = [
      { token: " bks ", meaning: { name: "Black Star" }, lastUpdated: 1 },
      { token: "BKS", meaning: { name: "Second" }, lastUpdated: 2 },
      { token: "AU", meaning: { chip: "AU" }, lastUpdated: 3 },
      { token: "HC", meaning: { chip: "CO", name: "Head Coach" }, lastUpdated: 5 },
      { token: "GONE", meaning: {}, lastUpdated: 6 },
    ];
    const { result } = renderHook(() => useKnownTags());
    expect(result.current).toEqual([
      { token: "BKS", meaning: { name: "Black Star" } },
      { token: "HC", meaning: { chip: "CO", name: "Head Coach" } },
      { token: "GONE", meaning: {} },
    ]);
  });

  it("follows the list: a chip an admin gives a tag reaches the next read", () => {
    answer = [{ token: "HC", meaning: {}, lastUpdated: 1 }];
    const { result, rerender } = renderHook(() => useKnownTags());
    expect(result.current).toEqual([{ token: "HC", meaning: {} }]);
    answer = [{ token: "HC", meaning: { chip: "HC" }, lastUpdated: 2 }];
    rerender();
    expect(result.current).toEqual([{ token: "HC", meaning: { chip: "HC" } }]);
  });

  it("hands over token and meaning only, and keeps the same array while the answer is the same", () => {
    answer = [{ token: "BKS", meaning: { name: "Black Star" }, lastUpdated: 9 }];
    const { result, rerender } = renderHook(() => useKnownTags());
    expect(result.current).toEqual([{ token: "BKS", meaning: { name: "Black Star" } }]);
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    expect(refs.every((r) => r === "attributeTags.list")).toBe(true);
  });
});
