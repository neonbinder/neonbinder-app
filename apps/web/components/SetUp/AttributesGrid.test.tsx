/**
 * NEO-681 — the Attributes grid on real queries: the rows come from the set's
 * own tree, a cell saves through the Attributes panel's own mutations the
 * moment it changes, a row's name opens the real panel in a drawer, and an
 * insert with parallels carries the NEO-619 "Parallel titles skip" switch with
 * its sample title.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/convex/_generated/api";
import AttributesGrid from "./AttributesGrid";

const row = (id: string, level: string, value: string, extra: Record<string, unknown> = {}) => ({
  _id: id,
  level,
  value,
  platformData: {},
  ...extra,
});

const SET = row("set1", "setName", "Chrome", { features: {} });
const BASE = row("base1", "variantType", "Base");
const INSERT_TYPE = row("ins1", "variantType", "Inserts");
const BASE_PARALLEL = row("bp1", "insert", "Gold Foil", { parentId: "par1" });
const INSERT = row("i1", "insert", "Rookies", { parentId: "ins1", metadata: {} });
const REFRACTOR = row("p1", "parallel", "Refractor", { parentId: "i1" });
const CHAIN = [row("sport1", "sport", "baseball"), row("year1", "year", "2026"), SET];

const state = vi.hoisted(() => ({
  tree: [] as unknown[],
  mutations: [] as Array<{ name: string; args: unknown }>,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  return {
    useQuery: (ref: never, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      switch (nameOf(ref)) {
        case "selectorOptions:getSelectorOptionById":
          return { set1: SET, base1: BASE, ins1: INSERT_TYPE }[args.id as string];
        case "selectorOptions:getAncestorChain":
          return CHAIN;
        case "selectorOptions:getInsertTreeByVariantType":
          return state.tree;
        case "selectorOptions:getSelectorOptions":
          return [BASE_PARALLEL];
        default:
          return undefined;
      }
    },
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      return (args: unknown) => {
        state.mutations.push({ name, args });
        return Promise.resolve(null);
      };
    },
  };
});

vi.mock("@/components/SetSelector/SetAttributesPanel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/SetSelector/SetAttributesPanel")>()),
  default: ({ selectorOptionId }: { selectorOptionId: string }) => <div>Panel for {selectorOptionId}</div>,
}));

function renderGrid(props: Partial<React.ComponentProps<typeof AttributesGrid>> = {}) {
  return render(
    <AttributesGrid setId={"set1" as never} baseId={"base1" as never} insertTypeId={"ins1" as never} parallelTypeId={"par1" as never} {...props} />,
  );
}

beforeEach(() => {
  state.mutations = [];
  state.tree = [{ insert: INSERT, parallels: [REFRACTOR] }];
});

describe("Attributes grid", () => {
  it("lists the set, the Base, the base parallels, each insert and its parallels", () => {
    renderGrid();
    const names = screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([
      "Edit attributes for the whole set",
      "Edit attributes for Base",
      "Edit attributes for Gold Foil",
      "Edit attributes for Rookies",
      "Edit attributes for Refractor",
    ]);
  });

  it("saves a prefix through the panel's own mutation when the cell is left", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Card prefix for Rookies" });
    fireEvent.change(input, { target: { value: "RK" } });
    fireEvent.blur(input);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionCardNumberPrefix")), args: { id: "i1", cardNumberPrefix: "RK" } },
    ]);
  });

  it("saves 'Set name in titles' on Enter, and nothing when the value did not change", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Set name in titles for the whole set" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(state.mutations).toHaveLength(0);
    fireEvent.change(input, { target: { value: "Chr" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionListingShortName")), args: { id: "set1", listingShortName: "Chr" } },
    ]);
  });

  it("offers the Parallel titles switch on an insert with a parallel, and saves it", () => {
    renderGrid();
    const toggle = screen.getByRole("button", { name: "Parallel titles skip Rookies" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // No switch on the Base, a base parallel or a parallel.
    expect(screen.getAllByRole("button", { name: /^Parallel titles skip / })).toHaveLength(1);
    fireEvent.click(toggle);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionParallelsNameThemselves")), args: { id: "i1", on: true } },
    ]);
  });

  it("shows a sample title under the switch while it is on", () => {
    state.tree = [
      { insert: { ...INSERT, metadata: { parallelsNameThemselves: true } }, parallels: [REFRACTOR] },
    ];
    renderGrid();
    expect(screen.getByRole("button", { name: "Parallel titles skip Rookies" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/^Refractor cards read: /)).toBeTruthy();
  });

  it("leaves the switch off an insert with no parallels", () => {
    state.tree = [{ insert: INSERT, parallels: [] }];
    renderGrid();
    expect(screen.queryByRole("button", { name: "Parallel titles skip Rookies" })).toBeNull();
  });

  it("opens the real panel for a row in a drawer, and says so to the footer", () => {
    const onEditingChange = vi.fn();
    renderGrid({ onEditingChange });
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Edit attributes for Rookies" }));
    const drawer = screen.getByRole("dialog", { name: "Attributes for Rookies" });
    expect(within(drawer).getByText("Panel for i1")).toBeTruthy();
    expect(onEditingChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Close attributes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
  });

  it("leaves out the rows a set without that variant type does not have", () => {
    renderGrid({ insertTypeId: undefined, parallelTypeId: undefined });
    const names = screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Edit attributes for the whole set", "Edit attributes for Base"]);
  });
});

function apiRef(name: keyof typeof api.selectorOptions) {
  return api.selectorOptions[name];
}
