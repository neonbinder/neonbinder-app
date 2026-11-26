/**
 * NEO-681 — the Inserts and parallels review: each row's name opens the step
 * where it is fixed, and a parallel of the Base with no marketplace ids of its
 * own says it builds from the Base (and how many cards that is).
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import VariantsStep from "./VariantsStep";

const row = (id: string, value: string, platformData: Record<string, Record<string, string>> = {}) => ({
  _id: id,
  value,
  platformData,
});

const hoisted = vi.hoisted(() => ({
  baseParallels: [] as unknown[],
  tree: [] as unknown[],
  baseSummary: null as unknown,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => {
      if (args === "skip") return undefined;
      switch (getFunctionName(ref)) {
        case "selectorOptions:getInsertTreeByVariantType":
          return hoisted.tree;
        case "selectorOptions:getSelectorOptions":
          return hoisted.baseParallels;
        case "publishedChecklists:leafChecklistSummary":
          return (args as { selectorOptionId: string }).selectorOptionId === "base1"
            ? hoisted.baseSummary
            : { kind: "rows", sections: [{ name: "Gold" }], rowCount: 2 };
        default:
          return undefined;
      }
    },
  };
});

vi.mock("@/components/SetUp/setUpApi", () => ({ useFetchStatus: () => ({ lines: [] }) }));
vi.mock("@/components/SetUp/footer-host", () => ({
  StepFooter: ({ nextLabel }: { nextLabel: string }) => <button type="button">{nextLabel}</button>,
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const id = (s: string) => s as Id<"selectorOptions">;
const facts = {
  base: row("base1", "Base"),
  insertType: { _id: id("ins1") },
  parallelType: { _id: id("par1") },
} as never;

function renderStep() {
  return render(<VariantsStep setId={id("set1")} facts={facts} go={go} />);
}

beforeEach(() => {
  go.to.mockClear();
  hoisted.baseSummary = { kind: "rows", sections: [{ name: "Base" }], rowCount: 8 };
  hoisted.baseParallels = [row("bp1", "Base Gold"), row("bp2", "Base Red", { bsc: { a: "bsc-red" } })];
  hoisted.tree = [{ insert: row("i1", "Rookies"), parallels: [row("p1", "Refractor")] }];
});

describe("Inserts and parallels step", () => {
  it("opens the step where a row is fixed from its name", () => {
    renderStep();
    const table = screen.getByRole("table");
    for (const [name, step] of [
      ["Base", "base"],
      ["Base Gold", "parallels"],
      ["Rookies", "inserts"],
      ["Refractor", "group"],
    ] as const) {
      fireEvent.click(within(table).getByRole("button", { name }));
      expect(go.to).toHaveBeenLastCalledWith(step);
    }
  });

  it("describes where each name leads, without changing the name", () => {
    renderStep();
    const table = screen.getByRole("table");
    expect(within(table).getByRole("button", { name: "Base Gold" }).getAttribute("title")).toBe("Open Reconcile parallels");
    expect(within(table).getByRole("button", { name: "Rookies" }).getAttribute("title")).toBe("Open Reconcile inserts");
    expect(within(table).getByRole("button", { name: "Refractor" }).getAttribute("title")).toBe("Open Group Parallels");
    expect(within(table).getByRole("button", { name: "Base" }).getAttribute("title")).toBe("Open Map Base");
  });

  it("gives each name a description of where it leads, and for a parallel what it is a parallel of", () => {
    renderStep();
    const table = screen.getByRole("table");
    const describedBy = (name: string) => {
      const button = within(table).getByRole("button", { name });
      return document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
    };
    expect(describedBy("Base")).toBe("Opens Map Base");
    expect(describedBy("Rookies")).toBe("Opens Reconcile inserts");
    expect(describedBy("Base Gold")).toBe("Parallel of Base. Opens Reconcile parallels");
    expect(describedBy("Refractor")).toBe("Parallel of Rookies. Opens Group Parallels");
  });

  it("says a base parallel with no marketplace ids builds from the Base's cards", () => {
    renderStep();
    const table = screen.getByRole("table");
    const gold = within(table).getByRole("button", { name: "Base Gold" }).closest("tr")!;
    expect(gold.textContent).toContain("builds from Base (8)");
  });

  it("leaves the note off a base parallel that holds marketplace ids, and off every other row", () => {
    renderStep();
    const table = screen.getByRole("table");
    for (const name of ["Base Red", "Base", "Rookies", "Refractor"]) {
      expect(within(table).getByRole("button", { name }).closest("tr")!.textContent).not.toContain("builds from Base");
    }
  });

  it("says builds from Base alone when the Base has no checklist count to give", () => {
    hoisted.baseSummary = { kind: "none", linkedKeys: [] };
    renderStep();
    const gold = within(screen.getByRole("table")).getByRole("button", { name: "Base Gold" }).closest("tr")!;
    expect(gold.textContent).toContain("builds from Base");
    expect(gold.textContent).not.toContain("builds from Base (");
  });
});
