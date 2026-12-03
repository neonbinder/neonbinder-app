/**
 * NEO-724 — the Group Parallels dialog shows each row's card count when its
 * host hands counts in (the Set Up wizard does; the Set Builder popup does not).
 * A row with no count shows nothing: no "0 cards", no placeholder.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { Id } from "../../convex/_generated/dataModel";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    selectorOptions: {
      getInsertTreeByVariantType: "getInsertTreeByVariantType",
      applyParallelGroupings: "applyParallelGroupings",
    },
  },
}));

vi.mock("convex/react", () => ({
  useMutation: () => vi.fn().mockResolvedValue(undefined),
  useQuery: (ref: string) => (ref === "getInsertTreeByVariantType" ? tree : undefined),
}));

import ParallelGroupingModal from "./ParallelGroupingModal";

const VARIANT_TYPE_ID = "vt1" as Id<"selectorOptions">;

let tree: unknown;

beforeEach(() => {
  tree = [
    {
      insert: { _id: "i1", value: "Refractor" },
      parallels: [{ _id: "p1", value: "Gold" }],
    },
    { insert: { _id: "i2", value: "Chrome" }, parallels: [] },
  ];
});

afterEach(async () => {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
});

function renderModal(cardCounts?: ReadonlyMap<string, number>, presentation: "modal" | "embedded" = "embedded") {
  render(
    <Theme>
      <ParallelGroupingModal
        isOpen
        onClose={vi.fn()}
        variantTypeId={VARIANT_TYPE_ID}
        presentation={presentation}
        cardCounts={cardCounts}
      />
    </Theme>,
  );
}

describe("ParallelGroupingModal — card counts", () => {
  test("a row whose count is known shows it, parallels and inserts alike", () => {
    renderModal(
      new Map([
        ["i1", 1200],
        ["p1", 1],
        ["i2", 24],
      ]),
    );

    expect(screen.getByText("1,200 cards")).toBeTruthy();
    expect(screen.getByText("1 card")).toBeTruthy();
    expect(screen.getByText("24 cards")).toBeTruthy();
  });

  test("a row with no count shows nothing at all", () => {
    renderModal(new Map([["i2", 24]]));

    expect(screen.getByText("24 cards")).toBeTruthy();
    // Only Chrome has a count: Refractor and Gold draw none, not "0 cards" or a dash.
    expect(screen.getAllByText(/\bcards?$/)).toHaveLength(1);
    expect(screen.queryByText(/0 cards/)).toBeNull();
  });

  test("the count stays out of the name button, so the row's names do not change", () => {
    renderModal(new Map([["i2", 24]]));

    expect(screen.getByRole("checkbox", { name: "Select Chrome" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Chrome" })).toBeTruthy();
  });

  test("the count describes the row's name button without changing its name", () => {
    renderModal(new Map([["i2", 24]]));

    const name = screen.getByRole("button", { name: "Chrome" });
    const describedBy = name.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe("24 cards");
    expect(name.textContent).toBe("Chrome");
    // A row with no count has nothing to describe it.
    expect(screen.getByRole("button", { name: "Refractor" }).getAttribute("aria-describedby")).toBeNull();
  });

  test("the popup (no counts handed in) is unchanged: no row shows a count", () => {
    renderModal(undefined, "modal");

    expect(screen.queryByText(/\bcards?$/)).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Select Chrome" })).toBeTruthy();
  });
});
