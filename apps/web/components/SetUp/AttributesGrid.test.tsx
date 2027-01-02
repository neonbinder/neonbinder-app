/**
 * NEO-681 — the Attributes grid on real queries: the rows come from the set's
 * own tree, a cell saves through the Attributes panel's own mutations the
 * moment it changes, a row's name opens the real panel in a drawer, and an
 * insert with parallels carries the NEO-619 "Self Titled Parallels" switch with
 * its sample title.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  /** NEO-1104: the lists under each other variant type, by the type's id. */
  otherLists: {} as Record<string, unknown[] | undefined>,
  /** Every query the grid subscribed to, by name. */
  queried: [] as string[],
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  return {
    useQuery: (ref: never, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      state.queried.push(nameOf(ref));
      switch (nameOf(ref)) {
        case "selectorOptions:getSelectorOptionById":
          return { set1: SET, base1: BASE, ins1: INSERT_TYPE, par1: PARALLEL_TYPE }[args.id as string];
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
    useQueries: (requests: Record<string, { args: { parentId: string } }>) =>
      Object.fromEntries(Object.entries(requests).map(([key, r]) => [key, state.otherLists[r.args.parentId]])),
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
    <AttributesGrid setId={"set1" as never} baseId={"base1" as never} insertTypeId={"ins1" as never} parallelTypeId={"par1" as never} {...props} />,
  );
}

/** Every row starts collapsed (NEO-724): the Whole set row's "all" toggle opens each row's parallels. */
function showAllParallels() {
  fireEvent.click(screen.getByRole("button", { name: "Show all parallels" }));
}

beforeEach(() => {
  state.mutations = [];
  state.fail = false;
  state.tree = [{ insert: INSERT, parallels: [REFRACTOR] }];
  state.queried = [];
  state.otherLists = {};
});

describe("Attributes grid", () => {
  it("lists the set, the Base, the base parallels, each insert and its parallels", () => {
    renderGrid();
    showAllParallels();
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
    showAllParallels();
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

  it("saves a Print run through the panel's own feature mutation when the cell is left", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Print run for Rookies" });
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.blur(input);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionFeature")), args: { selectorOptionId: "i1", key: "defaultPrintRun", value: "99" } },
    ]);
  });

  it("opens a phone's numeric keypad on the Print run cell", () => {
    renderGrid();
    expect(screen.getByRole("textbox", { name: "Print run for Rookies" }).getAttribute("inputmode")).toBe("numeric");
    expect(screen.getByRole("textbox", { name: "Set name in titles for Rookies" }).getAttribute("inputmode")).toBeNull();
  });

  it("has no Print run cell on the whole-set row, and one on the Base, a base parallel, an insert and its parallel", () => {
    renderGrid();
    showAllParallels();
    expect(screen.queryByRole("textbox", { name: "Print run for the whole set" })).toBeNull();
    for (const name of ["Base", "Gold Foil", "Rookies", "Refractor"]) {
      expect(screen.getByRole("textbox", { name: `Print run for ${name}` }), name).toBeTruthy();
    }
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

  it("leaves Release Date, Total Cards and Card prefix to the drawer, and puts Print run in their place", () => {
    renderGrid();
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers[0]).toBe("Name");
    for (const gone of ["Release Date", "Total Cards", "Card prefix"]) expect(headers).not.toContain(gone);
    expect(headers).toContain("Print run");
    expect(headers.indexOf("Set name in titles")).toBeLessThan(headers.indexOf("Print run"));
    expect(screen.queryByRole("textbox", { name: /^(Release Date|Total Cards|Card prefix) for / })).toBeNull();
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

  it("reads no card counts: Total Cards is filled on the server by Build it (NEO-940)", () => {
    renderGrid();
    expect(state.queried).not.toContain("publishedChecklists:getForSet");
    expect(state.queried).not.toContain("marketplaceFetchCache:statusForSet");
    expect(state.mutations).toEqual([]);
  });

  it("offers the Self Titled Parallels switch on an insert with a parallel, and saves it", () => {
    renderGrid();
    const toggle = screen.getByRole("button", { name: "Self Titled Parallels for Rookies" });
    // Visible text on two lines, whole words.
    expect(toggle.textContent).toBe("Self TitledParallels");
    expect(within(toggle).getByText("Self Titled")).toBeTruthy();
    expect(within(toggle).getByText("Parallels")).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // No switch on the Base, a base parallel or a parallel.
    expect(screen.getAllByRole("button", { name: /^Self Titled Parallels for / })).toHaveLength(1);
    fireEvent.click(toggle);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionParallelsNameThemselves")), args: { id: "i1", on: true } },
    ]);
  });

  it("shows the switch pressed while it is on, with no sample line under it", () => {
    state.tree = [
      { insert: { ...INSERT, metadata: { parallelsNameThemselves: true } }, parallels: [REFRACTOR] },
    ];
    renderGrid();
    expect(screen.getByRole("button", { name: "Self Titled Parallels for Rookies" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/cards read: /)).toBeNull();
  });

  it("leaves the switch off an insert with no parallels", () => {
    state.tree = [{ insert: INSERT, parallels: [] }];
    renderGrid();
    expect(screen.queryByRole("button", { name: "Self Titled Parallels for Rookies" })).toBeNull();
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

  it("puts SP, SSP, Case Hit, Prospect and Relic in one Traits column right after Autograph format", () => {
    renderGrid();
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers.indexOf("Traits")).toBe(headers.indexOf("Autograph format") + 1);
    // One column holds them all: no header of their own for the old per-trait cells.
    for (const gone of ["Short Print", "Prospect", "Relic", "Case Hit", "Vintage", "Reprint"]) expect(headers).not.toContain(gone);
    const group = screen.getByRole("group", { name: "Traits for Rookies" });
    const chips = within(group).getAllByRole("button");
    expect(chips.map((c) => c.textContent)).toEqual(["SP", "SSP", "Case Hit", "Prospect", "Relic"]);
    expect(chips.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Short Print SP for Rookies",
      "Short Print SSP for Rookies",
      "Case Hit for Rookies",
      "Prospect for Rookies",
      "Relic for Rookies",
    ]);
  });

  it("leaves Vintage and Reprint to the drawer, with no Traits chips on the cell for them", () => {
    renderGrid();
    expect(screen.queryByRole("button", { name: /Vintage|Reprint/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Vintage|Reprint/ })).toBeNull();
  });

  it("names a trait chip by its constant visible word and lets aria-pressed carry the state", () => {
    state.tree = [{ insert: { ...INSERT, features: { isProspect: "true", isCaseHit: "true" } }, parallels: [] }];
    renderGrid();
    const on = screen.getByRole("button", { name: "Prospect for Rookies" });
    const off = screen.getByRole("button", { name: "Prospect for Base" });
    expect(on.textContent).toBe("Prospect");
    expect(off.textContent).toBe("Prospect");
    expect(on.getAttribute("aria-pressed")).toBe("true");
    expect(off.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Case Hit for Rookies" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(off);
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "base1", key: "isProspect", value: "true" });
  });

  it("saves Case Hit and Relic through the feature mutation, and a pressed chip clears its feature", () => {
    state.tree = [{ insert: { ...INSERT, features: { isRelic: "true" } }, parallels: [] }];
    renderGrid();
    fireEvent.click(screen.getByRole("button", { name: "Case Hit for Base" }));
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "base1", key: "isCaseHit", value: "true" });
    fireEvent.click(screen.getByRole("button", { name: "Relic for Rookies" }));
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "i1", key: "isRelic", value: "" });
  });

  it("makes SP and SSP the two options of Short Print: one value, and pressing the pressed one clears it", () => {
    state.tree = [{ insert: { ...INSERT, features: { shortPrint: "SSP" } }, parallels: [] }];
    renderGrid();
    const sp = screen.getByRole("button", { name: "Short Print SP for Rookies" });
    const ssp = screen.getByRole("button", { name: "Short Print SSP for Rookies" });
    expect(sp.getAttribute("aria-pressed")).toBe("false");
    expect(ssp.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(sp);
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "i1", key: "shortPrint", value: "SP" });
    fireEvent.click(ssp);
    expect(state.mutations.at(-1)?.args).toEqual({ selectorOptionId: "i1", key: "shortPrint", value: "" });
  });

  it("says which trait did not save", async () => {
    state.fail = true;
    renderGrid();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Short Print SP for Rookies" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save Short Print for Rookies.");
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
    const input = screen.getByRole("textbox", { name: "Print run for Rookies" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "99" } });
    await act(async () => {
      fireEvent.blur(input);
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't save Print run for Rookies.");
    expect(input.value).toBe("");
    // The next attempt clears the line.
    state.fail = false;
    fireEvent.change(input, { target: { value: "99" } });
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
    showAllParallels();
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
    showAllParallels();
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "Attributes by insert and parallel" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards).toHaveLength(5);
    const rookies = cards[3];
    expect(within(rookies).getByRole("button", { name: "Edit attributes for Rookies" })).toBeTruthy();
    expect(within(rookies).getByText("Print run")).toBeTruthy();
    expect(within(rookies).getByRole("textbox", { name: "Print run for Rookies" })).toBeTruthy();
    // The traits are the same chip row under one heading.
    expect(within(rookies).getByText("Traits")).toBeTruthy();
    expect(within(within(rookies).getByRole("group", { name: "Traits for Rookies" })).getAllByRole("button")).toHaveLength(5);
    // The set row carries no Print run, and a parallel no "Parallel titles" switch.
    expect(within(cards[0]).queryByRole("textbox", { name: /^Print run/ })).toBeNull();
    expect(within(cards[4]).queryByRole("button", { name: /^Self Titled Parallels for/ })).toBeNull();
    expect(within(rookies).getByRole("button", { name: "Self Titled Parallels for Rookies" })).toBeTruthy();
  });

  it("saves from a card as it does from the table", () => {
    renderGrid();
    const input = screen.getByRole("textbox", { name: "Print run for Rookies" });
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.blur(input);
    expect(state.mutations).toEqual([
      { name: getFunctionName(apiRef("setSelectorOptionFeature")), args: { selectorOptionId: "i1", key: "defaultPrintRun", value: "99" } },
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
    showAllParallels();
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
      showAllParallels();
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

  it("offers a fold on the Base and on an insert with parallels, collapsed, and none on a row without", () => {
    state.tree = [
      { insert: INSERT, parallels: [REFRACTOR, row("p2", "parallel", "Prism", { parentId: "i1" })] },
      { insert: row("i2", "insert", "Lone", { parentId: "ins1", metadata: {} }), parallels: [] },
    ];
    renderGrid();
    const base = screen.getByRole("button", { name: "Show 1 parallel of Base" });
    expect(base.getAttribute("aria-expanded")).toBe("false");
    expect(base.textContent).toBe("1");
    expect(screen.getByRole("button", { name: "Show 2 parallels of Rookies" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /parallels? of Lone$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /parallels? of (the whole set|Gold Foil|Refractor)$/ })).toBeNull();
  });

  it("starts with every row's parallels hidden, parents still listed and editable", () => {
    renderGrid();
    const names = screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Edit attributes for the whole set", "Edit attributes for Base", "Edit attributes for Rookies"]);
    expect(screen.getByRole("textbox", { name: "Print run for Rookies" })).toBeTruthy();
  });

  it("puts an 'all' toggle on the Whole set row: the word all in place of a count, no digit in its name", () => {
    renderGrid();
    const all = screen.getByRole("button", { name: "Show all parallels" });
    expect(all.textContent).toBe("all");
    expect(all.getAttribute("aria-expanded")).toBe("false");
    expect(all.closest("tr")?.querySelector("button[aria-label='Edit attributes for the whole set']")).not.toBeNull();
    expect(all.getAttribute("aria-label")).not.toMatch(/\d/);
  });

  it("offers no 'all' toggle while no row has parallels", () => {
    state.tree = [{ insert: INSERT, parallels: [] }];
    renderGrid({ parallelTypeId: undefined });
    expect(screen.queryByRole("button", { name: /all parallels$/ })).toBeNull();
  });

  it("'all' opens every row's parallels, then closes them all again, and writes nothing", () => {
    renderGrid();
    const names = () => screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    fireEvent.click(screen.getByRole("button", { name: "Show all parallels" }));
    expect(names()).toHaveLength(5);
    const hideAll = screen.getByRole("button", { name: "Hide all parallels" });
    expect(hideAll.getAttribute("aria-expanded")).toBe("true");
    expect(hideAll.textContent).toBe("all");
    expect(screen.getByRole("button", { name: "Hide 1 parallel of Base" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Hide 1 parallel of Rookies" }).getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(hideAll);
    expect(names()).toEqual(["Edit attributes for the whole set", "Edit attributes for Base", "Edit attributes for Rookies"]);
    expect(screen.getByRole("button", { name: "Show all parallels" }).getAttribute("aria-expanded")).toBe("false");
    expect(state.mutations).toEqual([]);
  });

  it("'all' opens the rest when only some rows are open, and reads open only once every row is", () => {
    renderGrid();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 parallel of Rookies" }));
    expect(screen.getByRole("button", { name: "Show all parallels" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Show all parallels" }));
    expect(screen.getAllByRole("button", { name: /^Edit attributes for / })).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Hide all parallels" })).toBeTruthy();

    // Closing one row takes "all" back to closed.
    fireEvent.click(screen.getByRole("button", { name: "Hide 1 parallel of Base" }));
    expect(screen.getByRole("button", { name: "Show all parallels" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("lists every run it folds in aria-controls", () => {
    renderGrid();
    const ids = (screen.getByRole("button", { name: "Show all parallels" }).getAttribute("aria-controls") ?? "").split(" ");
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(document.getElementById(id)).not.toBeNull();
  });

  it("hides and shows only that row's parallels, and writes nothing", () => {
    renderGrid();
    const names = () => screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));
    fireEvent.click(screen.getByRole("button", { name: "Show 1 parallel of Rookies" }));
    expect(names()).toEqual([
      "Edit attributes for the whole set",
      "Edit attributes for Base",
      "Edit attributes for Rookies",
      "Edit attributes for Refractor",
    ]);
    const hide = screen.getByRole("button", { name: "Hide 1 parallel of Rookies" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    // The Base's own parallels are untouched.
    expect(screen.getByRole("button", { name: "Show 1 parallel of Base" }).getAttribute("aria-expanded")).toBe("false");
    // The parent row stays editable.
    expect(screen.getByRole("textbox", { name: "Print run for Rookies" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show 1 parallel of Base" }));
    expect(names()).toHaveLength(5);

    fireEvent.click(hide);
    fireEvent.click(screen.getByRole("button", { name: "Hide 1 parallel of Base" }));
    expect(names()).toEqual(["Edit attributes for the whole set", "Edit attributes for Base", "Edit attributes for Rookies"]);
    expect(screen.getByRole("button", { name: "Show 1 parallel of Rookies" }).getAttribute("aria-expanded")).toBe("false");
    expect(state.mutations).toEqual([]);
  });

  it("points aria-controls at the element holding the parallels", () => {
    renderGrid();
    const toggle = screen.getByRole("button", { name: "Show 1 parallel of Rookies" });
    fireEvent.click(toggle);
    const target = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(target).not.toBeNull();
    expect(within(target as HTMLElement).getByRole("button", { name: "Edit attributes for Refractor" })).toBeTruthy();
    expect(within(target as HTMLElement).queryByRole("button", { name: "Edit attributes for Rookies" })).toBeNull();
  });

  it("folds the phone's cards too, and 'all' opens and closes them", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      renderGrid();
      const list = screen.getByRole("list", { name: "Attributes by insert and parallel" });
      expect(within(list).getAllByRole("listitem")).toHaveLength(3);
      expect(screen.queryByRole("button", { name: "Edit attributes for Refractor" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show 1 parallel of Rookies" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(4);
      fireEvent.click(screen.getByRole("button", { name: "Hide 1 parallel of Rookies" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(3);

      fireEvent.click(screen.getByRole("button", { name: "Show all parallels" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(5);
      fireEvent.click(screen.getByRole("button", { name: "Hide all parallels" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(3);
      expect(state.mutations).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function apiRef(name: keyof typeof api.selectorOptions) {
  return api.selectorOptions[name];
}

describe("NEO-1104: the lists under the other variant types", () => {
  const MAIL_IN = row("mail1", "variantType", "Mail-In");
  const PROMO = row("promo1", "variantType", "Promo");
  const PROOF = row("proof1", "variantType", "Proof");
  const otherTypes = [MAIL_IN, PROMO, PROOF] as never;
  const names = () => screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label"));

  beforeEach(() => {
    state.otherLists = {
      mail1: [row("m2", "insert", "Redemption", { parentId: "mail1" }), row("m1", "insert", "Arcade", { parentId: "mail1" })],
      promo1: [row("n1", "insert", "National", { parentId: "promo1" })],
      proof1: [],
    };
  });

  it("follows the inserts, type by type in the order given, A to Z; a type with no lists adds no row", () => {
    renderGrid({ otherTypes });
    showAllParallels();
    expect(names()).toEqual(
      ["the whole set", "Base", "Gold Foil", "Rookies", "Refractor", "Arcade", "Redemption", "National"].map(
        (name) => `Edit attributes for ${name}`,
      ),
    );
  });

  it("offers each list the insert's cells, and no Self Titled Parallels", () => {
    renderGrid({ otherTypes });
    for (const name of ["Arcade", "National"]) {
      expect(screen.getByRole("textbox", { name: `Set name in titles for ${name}` })).toBeTruthy();
      expect(screen.getByRole("radiogroup", { name: `Autograph format for ${name}` })).toBeTruthy();
      expect(screen.getByRole("group", { name: `Traits for ${name}` })).toBeTruthy();
      expect(screen.getByRole("textbox", { name: `Print run for ${name}` })).toBeTruthy();
      expect(screen.queryByRole("button", { name: `Self Titled Parallels for ${name}` })).toBeNull();
    }
  });

  it("saves a list's autograph format on that row alone", async () => {
    renderGrid({ otherTypes });
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Autograph format On Card for National" }));
    });
    expect(state.mutations).toEqual([
      { name: "autographFormat:setAutographFormat", args: { selectorOptionId: "n1", value: "On Card" } },
    ]);
  });

  it("adds the type to the controls of a list named like a row outside its type, and nothing visible", async () => {
    state.otherLists = {
      // "Rookies" is also an insert; "Redemption" is in Mail-In and in Promo; "Arcade" is alone.
      mail1: [
        row("m1", "insert", "Rookies", { parentId: "mail1" }),
        row("m2", "insert", "Redemption", { parentId: "mail1" }),
        row("m3", "insert", "Arcade", { parentId: "mail1" }),
      ],
      promo1: [row("n1", "insert", "redemption", { parentId: "promo1" })],
      proof1: [],
    };
    renderGrid({ otherTypes });
    showAllParallels();
    expect(names()).toEqual(
      [
        "the whole set",
        "Base",
        "Gold Foil",
        "Rookies",
        "Refractor",
        "Arcade",
        "Redemption, Mail-In",
        "Rookies, Mail-In",
        "redemption, Promo",
      ].map((name) => `Edit attributes for ${name}`),
    );
    expect(screen.getByRole("textbox", { name: "Set name in titles for Rookies, Mail-In" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Autograph format for Rookies, Mail-In" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Traits for Rookies, Mail-In" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Print run for Rookies, Mail-In" })).toBeTruthy();
    // The insert under Inserts, and the list with a name of its own, are named as before.
    expect(screen.getByRole("textbox", { name: "Print run for Rookies" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Print run for Arcade" })).toBeTruthy();
    // The row reads the same on screen.
    expect(screen.getByRole("button", { name: "Edit attributes for Rookies, Mail-In" }).textContent).toBe("Rookies");
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Autograph format On Card for Rookies, Mail-In" }));
    });
    expect(state.mutations).toEqual([
      { name: "autographFormat:setAutographFormat", args: { selectorOptionId: "m1", value: "On Card" } },
    ]);
  });

  it("waits for every list before drawing a row", () => {
    state.otherLists.promo1 = undefined;
    renderGrid({ otherTypes });
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit attributes for / })).toBeNull();
  });
});
