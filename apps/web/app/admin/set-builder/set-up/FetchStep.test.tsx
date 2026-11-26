/**
 * NEO-681 — the Fetch step's Base line before Map Base: a side that is paused,
 * or that the set has no link on, says so ("Paused", "No link") instead of
 * waiting "After Map Base"; a lone line draws no sleeve strip.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import FetchStep from "./FetchStep";

const hoisted = vi.hoisted(() => ({
  chain: undefined as unknown,
  paused: [] as string[],
  lines: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => (ref === "getAncestorChain" ? hoisted.chain : hoisted.paused),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    selectorOptions: { getAncestorChain: "getAncestorChain" },
    marketplacePause: { getPausedPlatforms: "getPausedPlatforms" },
  },
}));

vi.mock("@/components/SetUp/setUpApi", () => ({
  useFetchStatus: () => ({ lines: hoisted.lines }),
  useFetchActions: () => ({
    fetchOptions: () => Promise.resolve(),
    fetchLine: () => Promise.resolve(),
  }),
}));

vi.mock("@/components/SetUp/footer-host", () => ({
  StepFooter: ({ nextLabel }: { nextLabel: string }) => <button type="button">{nextLabel}</button>,
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const id = (s: string) => s as Id<"selectorOptions">;

function renderStep(baseMapped = false) {
  const facts = { base: { _id: id("base") }, baseMapped } as never;
  return render(<FetchStep setId={id("set1")} facts={facts} go={go} />);
}

/** A chain with a BuySportsCards set on the set row: BSC is attached, SportLots is not. */
const BSC_LINKED = [{ level: "setName", value: "Chrome", platformData: { bsc: { a: "bsc-set-1" } } }];
const UNLINKED = [{ level: "setName", value: "Chrome", platformData: {} }];

beforeEach(() => {
  hoisted.chain = UNLINKED;
  hoisted.paused = [];
  hoisted.lines = [];
});

describe("Fetch step: the Base before Map Base", () => {
  it("says No link on a side the set has no link on, and Paused on a paused one", () => {
    hoisted.paused = ["sportlots"];
    const { container } = renderStep();
    const rows = screen.getByRole("list", { name: "Fetch results" });
    expect(rows.textContent).toContain("BuySportsCards: No link");
    expect(rows.textContent).toContain("SportLots: Paused");
    expect(rows.textContent).not.toContain("After Map Base");
    // One line is no progress to strip: no lone empty sleeve.
    expect(container.querySelectorAll("[title]")).toHaveLength(0);
  });

  it("keeps After Map Base for a linked side that Map Base will fetch", () => {
    hoisted.chain = BSC_LINKED;
    renderStep();
    const rows = screen.getByRole("list", { name: "Fetch results" });
    expect(rows.textContent).toContain("BuySportsCards: After Map Base");
    expect(rows.textContent).toContain("SportLots: No link");
  });

  it("a paused side wins over a link", () => {
    hoisted.chain = BSC_LINKED;
    hoisted.paused = ["buysportscards"];
    renderStep();
    expect(screen.getByRole("list", { name: "Fetch results" }).textContent).toContain("BuySportsCards: Paused");
  });

  it("waits like the others until the chain has answered", () => {
    hoisted.chain = undefined;
    renderStep();
    const rows = screen.getByRole("list", { name: "Fetch results" });
    expect(rows.textContent).toContain("BuySportsCards: After Map Base");
    expect(rows.textContent).toContain("SportLots: After Map Base");
  });

  it("draws no Base line once the Base is mapped", () => {
    renderStep(true);
    expect(screen.queryByText("After Map Base")).toBeNull();
  });
});
