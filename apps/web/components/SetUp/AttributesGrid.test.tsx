/**
 * NEO-681 — the Attributes grid on real queries: the rows come from the set's
 * own tree, a cell saves through the Attributes panel's own mutations the
 * moment it changes, a row's name opens the real panel in a drawer, and an
 * insert with parallels carries the NEO-619 "Parallel titles skip" switch with
 * its sample title.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/convex/_generated/api";
import { VARIANT_STRIPE } from "@/lib/variants/colours";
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
const PARALLEL_TYPE = row("par1", "variantType", "Parallels");
const BASE_PARALLEL = row("bp1", "insert", "Gold Foil", { parentId: "par1" });
const INSERT = row("i1", "insert", "Rookies", { parentId: "ins1", metadata: {} });
const REFRACTOR = row("p1", "parallel", "Refractor", { parentId: "i1" });
const CHAIN = [row("sport1", "sport", "baseball"), row("year1", "year", "2026"), SET];

const state = vi.hoisted(() => ({
  tree: [] as unknown[],
  mutations: [] as Array<{ name: string; args: unknown }>,
  fail: false,
  /** `publishedChecklists.getForSet`: a ready checklist, or null. */
  checklist: null as unknown,
  /** `marketplaceFetchCache.statusForSet`'s lines. */
  fetchLines: [] as unknown[],
  /** `leafChecklistSummary`'s row count per selector option (absent: no linked sections). */
  checklistRows: {} as Record<string, number>,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  // One client for the life of the test, as the real hook returns.
  const convexClient = {
    query: async (_ref: never, args: { selectorOptionId: string }) => {
      const rowCount = state.checklistRows[args.selectorOptionId];
      return rowCount === undefined
        ? { kind: "none", linkedKeys: [] }
        : { kind: "rows", checklistId: "cl1", linkedKeys: [], sections: [], rowCount, byteSize: 1 };
    },
  };
  return {
    useQuery: (ref: never, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      switch (nameOf(ref)) {
        case "selectorOptions:getSelectorOptionById":
          return { set1: SET, base1: BASE, ins1: INSERT_TYPE, par1: PARALLEL_TYPE }[args.id as string];
        case "selectorOptions:getAncestorChain":
          return CHAIN;
        case "selectorOptions:getInsertTreeByVariantType":
          return state.tree;
        case "selectorOptions:getSelectorOptions":
          return [BASE_PARALLEL];
        case "publishedChecklists:getForSet":
          return state.checklist;
        case "marketplaceFetchCache:statusForSet":
          return { lines: state.fetchLines };
        default:
          return undefined;
      }
    },
    useConvex: () => convexClient,
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      return (args: unknown) => {
        state.mutations.push({ name, args });
        return state.fail ? Promise.reject(new Error("nope")) : Promise.resolve(null);
      };
    },
  };
});

vi.mock("@/components/SetSelector/SetAttributesPanel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/SetSelector/SetAttributesPanel")>()),
  default: ({ selectorOptionId, embedded }: { selectorOptionId: string; embedded?: boolean }) => (
    <div data-embedded={embedded ? "true" : undefined}>Panel for {selectorOptionId}</div>
  ),
}));

function renderGrid(props: Partial<React.ComponentProps<typeof AttributesGrid>> = {}) {
  return render(
    <AttributesGrid setId={"set1" as never} baseId={"base1" as never} insertTypeId={"ins1" as never} parallelTypeId={"par1" as never} suggestTotals {...props} />,
  );
}

beforeEach(() => {
  state.mutations = [];
  state.fail = false;
  state.tree = [{ insert: INSERT, parallels: [REFRACTOR] }];
  state.checklist = null;
  state.fetchLines = [];
  state.checklistRows = {};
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

  it("lists the inserts A to Z whatever order the tree hands them in, each with its own parallels beneath it", () => {
    state.tree = [
      { insert: row("i3", "insert", "rookies", { parentId: "ins1" }), parallels: [row("p3a", "parallel", "Rookie Gold", { parentId: "i3" })] },
      { insert: row("i1", "insert", "Zebra", { parentId: "ins1" }), parallels: [row("p1b", "parallel", "Zebra Silver", { parentId: "i1" }), row("p1a", "parallel", "Zebra Blue", { parentId: "i1" })] },
      { insert: row("i2", "insert", "Aqua", { parentId: "ins1" }), parallels: [] },
      { insert: row("i4", "insert", "Insert 10", { parentId: "ins1" }), parallels: [] },
      { insert: row("i5", "insert", "Insert 2", { parentId: "ins1" }), parallels: [] },
    ];
    renderGrid();
    const names = screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([
      "Edit attributes for the whole set",
      "Edit attributes for Base",
      "Edit attributes for Gold Foil",
      "Edit attributes for Aqua",
      "Edit attributes for Insert 2",
      "Edit attributes for Insert 10",
      "Edit attributes for rookies",
      "Edit attributes for Rookie Gold",
      "Edit attributes for Zebra",
      "Edit attributes for Zebra Silver",
      "Edit attributes for Zebra Blue",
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

  it("shows what the whole set's cards read in the 'Set name in titles' cell, not a blank", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Set name in titles for the whole set" }) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toContain("Chrome");
  });

  it("puts the card prefix in the last column", () => {
    renderGrid();
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers[0]).toBe("Name");
    expect(headers.at(-1)).toBe("Card prefix");
    expect(headers.indexOf("Set name in titles")).toBeLessThan(headers.indexOf("Card prefix"));
  });

  it("fills the placeholder in as real, editable text when an empty 'Set name in titles' is focused", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Set name in titles for Rookies" }) as HTMLInputElement;
    const suggestion = input.placeholder;
    expect(input.value).toBe("");
    fireEvent.focus(input);
    expect(input.value).toBe(suggestion);
    // Edited, it saves as typed.
    fireEvent.change(input, { target: { value: `${suggestion} RC` } });
    fireEvent.blur(input);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionListingShortName")), args: { id: "i1", listingShortName: `${suggestion} RC` } },
    ]);
  });

  it("does not save the placeholder just for focusing the cell and leaving it", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Set name in titles for Rookies" }) as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(state.mutations).toEqual([]);
    expect(input.value).toBe("");
  });

  it("fills nothing in on focus when the cell already has a value", () => {
    state.tree = [{ insert: { ...INSERT, metadata: { listingShortName: "RK" } }, parallels: [] }];
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Set name in titles for Rookies" }) as HTMLInputElement;
    fireEvent.focus(input);
    expect(input.value).toBe("RK");
  });

  it("offers each row's card count as its Total Cards: the checklist's, else the marketplace's, the whole set the Base's", async () => {
    state.checklist = { checklistId: "cl1" };
    state.checklistRows = { i1: 24 };
    state.fetchLines = [
      { cacheId: "c1", side: "bsc", kind: "checklist", status: "ok", platformValue: "b-base", rowCount: 330 },
      { cacheId: "c2", side: "sportlots", kind: "checklist", status: "ok", platformValue: "s-base", rowCount: 301 },
      { cacheId: "c3", side: "bsc", kind: "checklist", status: "ok", platformValue: "b-ins", rowCount: 99 },
      { cacheId: "c4", side: "bsc", kind: "checklist", status: "failed", platformValue: "b-gold" },
    ];
    state.tree = [{ insert: { ...INSERT, platformData: { bsc: { a: "b-ins" } } }, parallels: [REFRACTOR] }];
    renderGrid();
    const placeholderOf = (name: string) =>
      (screen.getByRole("textbox", { name: `Total Cards for ${name}` }) as HTMLInputElement).placeholder;
    // The checklist's 24 beats the marketplace's 99 on the insert.
    await screen.findByPlaceholderText("24");
    expect(placeholderOf("Rookies")).toBe("24");
    // A row with no count has no suggestion.
    expect(placeholderOf("Refractor")).toBe("");
    expect(placeholderOf("Gold Foil")).toBe("");
  });

  it("fills the offered Total Cards in as text on focus, and does not save it by leaving", async () => {
    state.checklist = { checklistId: "cl1" };
    state.checklistRows = { i1: 24 };
    renderGrid();
    const input = (await screen.findByPlaceholderText("24")) as HTMLInputElement;
    fireEvent.focus(input);
    expect(input.value).toBe("24");
    fireEvent.blur(input);
    expect(state.mutations).toEqual([]);
  });

  it("writes every offered Total Cards that is still empty when the step asks, and never over a value", async () => {
    state.checklist = { checklistId: "cl1" };
    state.checklistRows = { i1: 24, p1: 24 };
    const REF10 = { ...REFRACTOR, features: { totalCardCount: "10" } };
    state.tree = [{ insert: INSERT, parallels: [REF10] }];
    const fillTotalsRef = { current: null as (() => void) | null };
    renderGrid({ fillTotalsRef });
    await screen.findAllByPlaceholderText("24");
    // The placeholder is in the DOM at commit, a beat before the effect that hands the step its fill has run
    // (under load the wait can resolve in that gap): flush effects so the fill is the one that sees the counts.
    await act(async () => {});
    await act(async () => {
      fillTotalsRef.current?.();
    });
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionFeature")), args: { selectorOptionId: "i1", key: "totalCardCount", value: "24", onlyIfEmpty: true } },
    ]);
  });

  it("offers nothing unless the step asks for it", () => {
    state.checklist = { checklistId: "cl1" };
    state.checklistRows = { i1: 24 };
    renderGrid({ suggestTotals: false });
    expect((screen.getByRole("textbox", { name: "Total Cards for Rookies" }) as HTMLInputElement).placeholder).toBe("");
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
    // The drawer's × closes it: the panel does not draw its own Hide attributes.
    expect(within(drawer).getByText("Panel for i1").getAttribute("data-embedded")).toBe("true");
    expect(onEditingChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Close attributes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
  });

  it("names a checkbox chip by its constant visible word and lets aria-pressed carry the state", () => {
    state.tree = [{ insert: { ...INSERT, features: { isProspect: "true" } }, parallels: [] }];
    renderGrid();
    const on = screen.getByRole("button", { name: "Prospect Yes for Rookies" });
    const off = screen.getByRole("button", { name: "Prospect Yes for Base" });
    expect(on.textContent).toBe("Yes");
    expect(off.textContent).toBe("Yes");
    expect(on.getAttribute("aria-pressed")).toBe("true");
    expect(off.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(off);
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "base1", key: "isProspect", value: "true" });
  });

  it("makes the autograph format a roving radiogroup: arrows move the choice with focus, one tab stop", () => {
    state.tree = [{ insert: INSERT, parallels: [] }];
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    const [onCard, sticker] = within(group).getAllByRole("radio");
    // Nothing chosen: the first is the one tab stop.
    expect(onCard.getAttribute("tabindex")).toBe("0");
    expect(sticker.getAttribute("tabindex")).toBe("-1");
    onCard.focus();
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(document.activeElement).toBe(sticker);
    expect(state.mutations.at(-1)).toEqual({
      name: "autographFormat:setAutographFormat",
      args: { selectorOptionId: "i1", value: "Sticker/Label" },
    });
    // Wraps.
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(document.activeElement).toBe(onCard);
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "i1", value: "On Card" });
  });

  it("puts the checked autograph format on the tab stop, and pressing it again clears it", () => {
    state.tree = [{ insert: { ...INSERT, features: { autographFormat: "Sticker/Label" } }, parallels: [] }];
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    const [onCard, sticker] = within(group).getAllByRole("radio");
    expect(sticker.getAttribute("aria-checked")).toBe("true");
    expect(sticker.getAttribute("tabindex")).toBe("0");
    expect(onCard.getAttribute("tabindex")).toBe("-1");
    fireEvent.click(sticker);
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "i1", value: "" });
  });

  it("carries an insert's autograph format down to each of its parallels, and clearing it clears them too", () => {
    state.tree = [
      { insert: { ...INSERT, features: { autographFormat: "Sticker/Label" } }, parallels: [REFRACTOR, row("p2", "parallel", "Gold", { parentId: "i1" })] },
    ];
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    const [onCard, sticker] = within(group).getAllByRole("radio");
    fireEvent.click(onCard);
    expect(state.mutations).toEqual([
      { name: "autographFormat:setAutographFormat", args: { selectorOptionId: "i1", value: "On Card" } },
      { name: "autographFormat:setAutographFormat", args: { selectorOptionId: "p1", value: "On Card" } },
      { name: "autographFormat:setAutographFormat", args: { selectorOptionId: "p2", value: "On Card" } },
    ]);
    state.mutations = [];
    // Pressing the checked choice again clears it, and the parallels clear to match.
    fireEvent.click(sticker);
    expect(state.mutations.map((m) => m.args)).toEqual([
      { selectorOptionId: "i1", value: "" },
      { selectorOptionId: "p1", value: "" },
      { selectorOptionId: "p2", value: "" },
    ]);
  });

  it("leaves the Base's parallels alone when the Base's autograph format changes", () => {
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Base" });
    fireEvent.click(within(group).getAllByRole("radio")[0]);
    expect(state.mutations).toEqual([
      { name: "autographFormat:setAutographFormat", args: { selectorOptionId: "base1", value: "On Card" } },
    ]);
  });

  it("shows the usual cell error when a carried-down save fails", async () => {
    state.fail = true;
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    await act(async () => {
      fireEvent.click(within(group).getAllByRole("radio")[0]);
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save Autograph format for Rookies and its parallels. Check each row.",
    );
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("keeps the single-row error copy when an insert has no parallels to carry to", async () => {
    state.tree = [{ insert: INSERT, parallels: [] }];
    state.fail = true;
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    await act(async () => {
      fireEvent.click(within(group).getAllByRole("radio")[0]);
    });
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save Autograph format for Rookies.");
  });

  it("announces a carried-down autograph format politely, in a region that is always there and never visible", async () => {
    state.tree = [{ insert: INSERT, parallels: [REFRACTOR, row("p2", "parallel", "Gold", { parentId: "i1" })] }];
    renderGrid();
    const status = screen.getByRole("status");
    expect(status.className).toContain("sr-only");
    expect(status.textContent).toBe("");
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    await act(async () => {
      fireEvent.click(within(group).getAllByRole("radio")[0]);
    });
    expect(screen.getByRole("status").textContent).toBe("Autograph format set for Rookies and its 2 parallels.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the format was cleared, not set, when the press clears it (singular for one parallel)", async () => {
    state.tree = [{ insert: { ...INSERT, features: { autographFormat: "Sticker/Label" } }, parallels: [REFRACTOR] }];
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    await act(async () => {
      fireEvent.click(within(group).getAllByRole("radio")[1]);
    });
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "p1", value: "" });
    expect(screen.getByRole("status").textContent).toBe("Autograph format cleared for Rookies and its 1 parallel.");
  });

  it("says nothing extra when an insert has no parallels to carry to", async () => {
    state.tree = [{ insert: INSERT, parallels: [] }];
    renderGrid();
    const group = screen.getByRole("radiogroup", { name: "Autograph format for Rookies" });
    await act(async () => {
      fireEvent.click(within(group).getAllByRole("radio")[0]);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says which cell did not save, and puts the draft back to what is stored", async () => {
    state.fail = true;
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Card prefix for Rookies" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "RK" } });
    await act(async () => {
      fireEvent.blur(input);
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't save Card prefix for Rookies.");
    expect(input.value).toBe("");
    // The next attempt clears the line.
    state.fail = false;
    fireEvent.change(input, { target: { value: "RK" } });
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hands focus back to the row button that opened the drawer, even when the click never focused it", () => {
    renderGrid();
    const opener = screen.getByRole("button", { name: "Edit attributes for Rookies" });
    fireEvent.click(opener);
    expect(document.activeElement).not.toBe(opener);
    fireEvent.click(screen.getByRole("button", { name: "Close attributes" }));
    expect(document.activeElement).toBe(opener);
  });

  it("fills every row's 'Set name in titles' placeholder through the same chain, parallels included, in italics", () => {
    renderGrid();
    for (const name of ["Base", "Gold Foil", "Rookies", "Refractor"]) {
      const input = screen.getByRole("textbox", { name: `Set name in titles for ${name}` }) as HTMLInputElement;
      expect(input.placeholder, name).toContain("Chrome");
      expect(input.className).toContain("placeholder:italic");
    }
  });

  it("marks the scroller with an edge fade while there are columns off to the right, and not otherwise", () => {
    const scrollWidth = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1200);
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const { container, unmount } = renderGrid();
    expect(container.querySelector('[aria-hidden="true"].pointer-events-none')).not.toBeNull();
    unmount();
    scrollWidth.mockReturnValue(600);
    const again = renderGrid();
    expect(again.container.querySelector('[aria-hidden="true"].pointer-events-none')).toBeNull();
    scrollWidth.mockRestore();
    clientWidth.mockRestore();
  });

  it("leaves out the rows a set without that variant type does not have", () => {
    renderGrid({ insertTypeId: undefined, parallelTypeId: undefined });
    const names = screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Edit attributes for the whole set", "Edit attributes for Base"]);
  });
});

describe("Attributes grid on a phone", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is a card per row, each cell under its heading, with no table", () => {
    renderGrid();
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "Attributes by insert and parallel" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards).toHaveLength(5);
    const rookies = cards[3];
    expect(within(rookies).getByRole("button", { name: "Edit attributes for Rookies" })).toBeTruthy();
    expect(within(rookies).getByText("Card prefix")).toBeTruthy();
    expect(within(rookies).getByRole("textbox", { name: "Card prefix for Rookies" })).toBeTruthy();
    // The set row carries no card prefix, and a parallel no "Parallel titles" switch.
    expect(within(cards[0]).queryByRole("textbox", { name: /^Card prefix/ })).toBeNull();
    expect(within(cards[4]).queryByRole("button", { name: /^Parallel titles skip/ })).toBeNull();
    expect(within(rookies).getByRole("button", { name: "Parallel titles skip Rookies" })).toBeTruthy();
  });

  it("saves from a card as it does from the table", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Card prefix for Rookies" });
    fireEvent.change(input, { target: { value: "RK" } });
    fireEvent.blur(input);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionCardNumberPrefix")), args: { id: "i1", cardNumberPrefix: "RK" } },
    ]);
  });
});

/** The stripe on a row's Name cell: the span the row's role paints, or null (the whole-set row). */
function stripeOf(name: string): string | null {
  const button = screen.getByRole("button", { name: `Edit attributes for ${name}` });
  return button.closest("th")?.querySelector("span.absolute")?.className ?? null;
}

describe("Attributes grid colours and folding", () => {
  it("stripes each row with the Pick List's divider colour for its role, and the whole set with none", () => {
    renderGrid();
    const has = (name: string, role: keyof typeof VARIANT_STRIPE) => {
      const classes = (stripeOf(name) ?? "").split(" ");
      expect(VARIANT_STRIPE[role].split(" ").every((c) => classes.includes(c))).toBe(true);
      // Never another role's colour as well.
      for (const other of Object.keys(VARIANT_STRIPE) as Array<keyof typeof VARIANT_STRIPE>) {
        if (other !== role) expect(classes).not.toContain(VARIANT_STRIPE[other].split(" ")[0]);
      }
    };
    expect(stripeOf("the whole set")).toBeNull();
    has("Base", "base");
    has("Gold Foil", "parallel");
    has("Rookies", "insert");
    has("Refractor", "insertParallel");
  });

  it("stripes the phone's cards the same way", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      renderGrid();
      const cards = within(screen.getByRole("list", { name: "Attributes by insert and parallel" })).getAllByRole("listitem");
      const stripe = (i: number) => cards[i].querySelector("span.absolute")?.className ?? null;
      expect(stripe(0)).toBeNull();
      expect(stripe(1)).toContain(VARIANT_STRIPE.base);
      expect(stripe(2)).toContain(VARIANT_STRIPE.parallel);
      expect(stripe(3)).toContain(VARIANT_STRIPE.insert);
      expect(stripe(4)).toContain(VARIANT_STRIPE.insertParallel);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("offers a fold on the Base and on an insert with parallels, expanded, and none on a row without", () => {
    state.tree = [
      { insert: INSERT, parallels: [REFRACTOR, row("p2", "parallel", "Prism", { parentId: "i1" })] },
      { insert: row("i2", "insert", "Lone", { parentId: "ins1", metadata: {} }), parallels: [] },
    ];
    renderGrid();
    const base = screen.getByRole("button", { name: "Hide 1 parallel of Base" });
    expect(base.getAttribute("aria-expanded")).toBe("true");
    expect(base.textContent).toBe("1");
    expect(screen.getByRole("button", { name: "Hide 2 parallels of Rookies" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: /parallels? of Lone$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /parallels? of (the whole set|Gold Foil|Refractor)$/ })).toBeNull();
  });

  it("hides and shows only that row's parallels, and writes nothing", () => {
    renderGrid();
    const names = () => screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    const hide = screen.getByRole("button", { name: "Hide 1 parallel of Rookies" });
    fireEvent.click(hide);
    expect(names()).toEqual([
      "Edit attributes for the whole set",
      "Edit attributes for Base",
      "Edit attributes for Gold Foil",
      "Edit attributes for Rookies",
    ]);
    const show = screen.getByRole("button", { name: "Show 1 parallel of Rookies" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    // The Base's own parallels are untouched.
    expect(screen.getByRole("button", { name: "Hide 1 parallel of Base" }).getAttribute("aria-expanded")).toBe("true");
    // The parent row stays editable.
    expect(screen.getByRole("textbox", { name: "Card prefix for Rookies" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hide 1 parallel of Base" }));
    expect(names()).toEqual(["Edit attributes for the whole set", "Edit attributes for Base", "Edit attributes for Rookies"]);

    fireEvent.click(show);
    fireEvent.click(screen.getByRole("button", { name: "Show 1 parallel of Base" }));
    expect(names()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Hide 1 parallel of Rookies" }).getAttribute("aria-expanded")).toBe("true");
    expect(state.mutations).toEqual([]);
  });

  it("points aria-controls at the element holding the parallels", () => {
    renderGrid();
    const toggle = screen.getByRole("button", { name: "Hide 1 parallel of Rookies" });
    const target = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(target).not.toBeNull();
    expect(within(target as HTMLElement).getByRole("button", { name: "Edit attributes for Refractor" })).toBeTruthy();
    expect(within(target as HTMLElement).queryByRole("button", { name: "Edit attributes for Rookies" })).toBeNull();
  });

  it("folds the phone's cards too", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      renderGrid();
      const list = screen.getByRole("list", { name: "Attributes by insert and parallel" });
      fireEvent.click(screen.getByRole("button", { name: "Hide 1 parallel of Rookies" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(4);
      expect(screen.queryByRole("button", { name: "Edit attributes for Refractor" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show 1 parallel of Rookies" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(5);
      expect(state.mutations).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function apiRef(name: keyof typeof api.selectorOptions) {
  return api.selectorOptions[name];
}
