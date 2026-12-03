/**
 * NEO-724 — the wizard's Group Parallels step hands the dialog the same row
 * counts the Attributes step offers as Total Cards (useRowCardCounts).
 */

import { describe, expect, test, vi } from "vitest";
import { render } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpFacts } from "./set-up-facts";

vi.mock("@/convex/_generated/api", () => ({
  api: { selectorOptions: { getInsertTreeByVariantType: "getInsertTreeByVariantType" } },
}));

const tree = [{ insert: { _id: "i1", platformData: {} }, parallels: [{ _id: "p1", platformData: {} }] }];
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => (ref === "getInsertTreeByVariantType" && args !== "skip" ? tree : undefined),
}));

const counts = new Map([["p1", 12]]);
const useRowCardCounts = vi.fn((..._args: unknown[]) => counts);
vi.mock("@/components/SetUp/useRowCardCounts", () => ({
  useRowCardCounts: (...args: unknown[]) => useRowCardCounts(...args),
}));

const modalProps = vi.fn();
vi.mock("@/components/SetSelector/ParallelGroupingModal", () => ({
  default: (props: unknown) => {
    modalProps(props);
    return null;
  },
}));

import GroupStep from "./GroupStep";

const SET_ID = "set1" as Id<"selectorOptions">;
const go = { back: vi.fn(), next: vi.fn() } as never;

describe("GroupStep — card counts", () => {
  test("reads the counts for the set's own rows and passes them to the dialog", () => {
    const facts = { insertType: { _id: "vt1" } } as unknown as SetUpFacts;
    render(<GroupStep setId={SET_ID} facts={facts} go={go} />);

    expect(useRowCardCounts).toHaveBeenCalledWith(
      SET_ID,
      [
        { _id: "i1", platformData: {} },
        { _id: "p1", platformData: {} },
      ],
      true,
    );
    expect(modalProps).toHaveBeenCalledWith(expect.objectContaining({ cardCounts: counts }));
  });
});
