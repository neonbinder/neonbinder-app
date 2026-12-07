/**
 * NEO-743 — the one subscription to the card-tag vocabulary, as the attention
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

  it("hands over token and meaning only, and keeps the same array while the answer is the same", () => {
    answer = [{ token: "BKS", meaning: { kind: "named", name: "Black Star" }, lastUpdated: 9 }];
    const { result, rerender } = renderHook(() => useKnownTags());
    expect(result.current).toEqual([{ token: "BKS", meaning: { kind: "named", name: "Black Star" } }]);
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    expect(refs.every((r) => r === "attributeTags.list")).toBe(true);
  });
});
