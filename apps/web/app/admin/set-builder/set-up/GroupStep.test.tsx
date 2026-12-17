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
let settled = true;
const useRowCardCountState = vi.fn((..._args: unknown[]) => ({ counts, settled }));
vi.mock("@/components/SetUp/useRowCardCounts", () => ({
  useRowCardCountState: (...args: unknown[]) => useRowCardCountState(...args),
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

    expect(useRowCardCountState).toHaveBeenCalledWith(
      SET_ID,
      [
        { _id: "i1", platformData: {} },
        { _id: "p1", platformData: {} },
      ],
      true,
    );
    expect(modalProps).toHaveBeenCalledWith(expect.objectContaining({ cardCounts: counts }));
  });

  /** NEO-854 — the wizard checks the same counts, strictly, and waits for them to settle. */
  test("hands the dialog the same counts to check, strictly, settled once they are read", () => {
    modalProps.mockClear();
    const facts = { insertType: { _id: "vt1" } } as unknown as SetUpFacts;
    settled = true;
    render(<GroupStep setId={SET_ID} facts={facts} go={go} />);
    expect(modalProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ countCheck: { mode: "strict", counts, settled: true } }),
    );
  });

  test("counts still being read are not settled", () => {
    modalProps.mockClear();
    const facts = { insertType: { _id: "vt1" } } as unknown as SetUpFacts;
    settled = false;
    render(<GroupStep setId={SET_ID} facts={facts} go={go} />);
    expect(modalProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ countCheck: { mode: "strict", counts, settled: false } }),
    );
    settled = true;
  });
});
