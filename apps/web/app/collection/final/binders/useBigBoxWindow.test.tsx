import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoxSection, SectionLabel } from "./bigBoxTypes";
import { useBigBoxWindow, type BigBoxReader } from "./useBigBoxWindow";

afterEach(cleanup);

const label = (variantId: string): SectionLabel => ({ variantId, setText: "Set", variantText: null, role: "base", walk: [] as never });
const sections: BoxSection[] = [
  { slot: 0, setId: "s1", variantId: "v-here", lines: 2, copies: 2 },
  { slot: 0, setId: "s1", variantId: "v-gone", lines: 1, copies: 1 },
];

function reader(labels: BigBoxReader["labels"]): BigBoxReader {
  return {
    page: async () => ({ copies: [], cards: [], cursor: null, done: true }),
    sectionList: async () => ({ sections, version: 1, cursor: null, done: true }),
    labels,
  };
}

const args = (r: BigBoxReader) => ({
  boxId: "box",
  state: { state: "built" as const, rows: [], version: 1 },
  reader: r,
  sorted: true,
  find: null,
  refresh: 0,
  start: () => {},
});

describe("useBigBoxWindow labels", () => {
  it("marks a variant the label read finished without as gone, and the others as labelled", async () => {
    const labels = vi.fn(async (ids: string[]) => ids.filter((id) => id !== "v-gone").map(label));
    const { result } = renderHook(() => useBigBoxWindow(args(reader(labels))));
    await waitFor(() => expect([...(result.current?.goneLabels ?? [])]).toEqual(["v-gone"]));
    expect([...(result.current?.labels.keys() ?? [])]).toEqual(["v-here"]);
  });

  it("marks nothing gone while the label read is pending, or when it fails", async () => {
    const labels = vi.fn(() => new Promise<SectionLabel[]>((_, reject) => setTimeout(() => reject(new Error("down")), 20)));
    const { result } = renderHook(() => useBigBoxWindow(args(reader(labels))));
    await waitFor(() => expect(labels).toHaveBeenCalled());
    expect(result.current?.goneLabels?.size ?? 0).toBe(0);
    await new Promise((r) => setTimeout(r, 40));
    expect(result.current?.goneLabels?.size ?? 0).toBe(0);
  });
});
