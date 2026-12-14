/**
 * NEO-816 — `PackingList`'s `standIn` carries the server's Display Names onto
 * the drawn face, so the words under a sleeve say the Display Name when one
 * was typed and the full name when none was. The words come from
 * `setAndVariant`/`variantLabel` (a Display Name stands for the full name; a
 * parallel drops its insert when it repeats it).
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import PackingList from "./PackingList";

vi.mock("convex/react", () => ({ useQuery: () => undefined }));

type Answer = NonNullable<FunctionReturnType<typeof api.publicTracking.packingList>>;
type Variant = NonNullable<Answer["lines"][number]["card"]>["variant"];

function renderOrder(variant: Variant) {
  const order: Answer = {
    orderNo: "9",
    more: 0,
    lines: [
      {
        quantity: 1,
        card: {
          season: "2024",
          setName: "Topps Chrome",
          cardNumber: "7",
          players: [{ name: "Dwight Gooden" }],
          variant,
        },
      },
    ],
  };
  return render(
    <MemoryRouter>
      <PackingList token="t" order={order} />
    </MemoryRouter>,
  );
}

const SET = "2024 Topps Chrome";

describe("PackingList variant words", () => {
  it("shows an insert's Display Name in place of its full name", () => {
    renderOrder({ level: "insert", kind: "insert", name: "Future Stars", insertName: "Future Stars", displayName: "Stars" });
    expect(screen.getByText(`${SET} Stars`)).toBeTruthy();
  });

  it("falls back to the full name when no Display Name was sent", () => {
    renderOrder({ level: "insert", kind: "insert", name: "Future Stars", insertName: "Future Stars" });
    expect(screen.getByText(`${SET} Future Stars`)).toBeTruthy();
  });

  it("shows the insert's Display Name above a parallel, and the full insert name without one", () => {
    const parallel = { level: "parallel", kind: "parallel", name: "Gold Refractor", insertName: "Future Stars" } as const;
    const { unmount } = renderOrder({ ...parallel, insertDisplayName: "Stars" });
    expect(screen.getByText(`${SET} Stars Gold Refractor`)).toBeTruthy();
    unmount();
    renderOrder(parallel);
    expect(screen.getByText(`${SET} Future Stars Gold Refractor`)).toBeTruthy();
  });

  it("shows a parallel's own Display Name in place of its full name", () => {
    renderOrder({ level: "parallel", kind: "parallel", name: "Gold Refractor", insertName: null, displayName: "Gold" });
    expect(screen.getByText(`${SET} Gold`)).toBeTruthy();
  });
});
