/**
 * NEO-681 — VariantForm shown inline in a Set Up wizard step
 * (`presentation="embedded"`), against the Set Builder's own (default) one:
 *
 * - the "Syncing" card steps aside once Reconcile is on screen;
 * - the form's own Close / Cancel goes (the wizard's footer leaves the step),
 *   Retry stays;
 * - a revisit with every section already linked reopens Reconcile on the saved
 *   sets and their links, to edit in place, instead of a bare card;
 * - the Parallels step opens with every pending checklist section listed.
 *
 * The Set Builder keeps all four exactly as they were.
 *
 * Mocking mirrors `VariantForm.checklist.test.tsx`.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    setReconciliation: {
      fetchRawOptions: "fetchRawOptions",
      storeReconciledOptions: "storeReconciledOptions",
    },
    selectorOptions: {
      getAncestorChain: "getAncestorChain",
      getUsedInsertIdentifiersBySet: "getUsedInsertIdentifiersBySet",
      getSelectorOptions: "getSelectorOptions",
      getInsertTreeByVariantType: "getInsertTreeByVariantType",
      getBaseVariantBySet: "getBaseVariantBySet",
    },
    setParallelConversion: { getBrandSlHolders: "getBrandSlHolders" },
    baseMatchProbe: {
      getBaseSignatureForVariantType: "getBaseSignatureForVariantType",
      probeBscSets: "probeBscSets",
      probeSlFirstPage: "probeSlFirstPage",
      probeSlCount: "probeSlCount",
    },
    marketplaceWaits: { forRun: "marketplaceWaits.forRun" },
    // NEO-681: Reconcile leaves the SportLots column off while SportLots is paused.
    marketplacePause: { getPausedPlatforms: "getPausedPlatforms" },
  },
}));

const mockFetchRawOptions = vi.fn();
const mockStore = vi.fn();
let variantTypeTitle = "Insert";
let savedRows: unknown[] | undefined = [];
let pausedSites: string[] = [];

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn().mockResolvedValue({ status: "noBase" }), action: vi.fn() }),
  useAction: (ref: string) => (ref === "fetchRawOptions" ? mockFetchRawOptions : vi.fn()),
  useMutation: (ref: string) => (ref === "storeReconciledOptions" ? mockStore : vi.fn()),
  useQuery: (ref: string) => {
    if (ref === "getAncestorChain") {
      return [
        { _id: "sport1", level: "sport", value: "Baseball" },
        { _id: "year1", level: "year", value: "2026" },
        { _id: "mfg1", level: "manufacturer", value: "Panini" },
        { _id: "set1", level: "setName", value: "Donruss" },
        { _id: "vt1", level: "variantType", value: variantTypeTitle },
      ];
    }
    if (ref === "getBaseVariantBySet") return null;
    if (ref === "getSelectorOptions") return savedRows;
    if (ref === "getInsertTreeByVariantType") return [];
    if (ref === "getUsedInsertIdentifiersBySet") {
      return { slPlatformValues: [], bscPlatformValues: [] };
    }
    if (ref === "getBrandSlHolders") return { rows: [], truncated: false };
    if (ref === "getPausedPlatforms") return pausedSites;
    return undefined;
  },
}));

import VariantForm, { fetchSourceCount } from "./VariantForm";

const VARIANT_TYPE_ID = "vt1" as unknown as Parameters<typeof VariantForm>[0]["variantTypeId"];

const BSC_BOMB = { value: "Bomb Squad", platformValue: "bomb-squad" };

function section(name: string, kind: "base" | "base-child" | "other" = "other") {
  return { sectionKey: name.toLowerCase(), name, rowCount: 10, kind };
}

function checklist(sections: ReturnType<typeof section>[]) {
  return {
    checklistId: "pc1",
    baseSectionNames: ["Base"],
    sections,
    rowLinks: [],
    matches: [],
    candidates: [],
    unmatchedSectionKeys: sections.map((s) => s.sectionKey),
  };
}

function fetchResult(opts: {
  bsc?: Array<{ value: string; platformValue: string }>;
  sections?: ReturnType<typeof section>[] | null;
  errors?: Array<{ platform: string; message: string }>;
  skippedSides?: string[];
}) {
  const bsc = opts.bsc ?? [];
  return {
    success: true,
    bscOptions: bsc,
    slOptions: [],
    autoMatched: [],
    unmatchedBsc: bsc,
    unmatchedSl: [],
    slCandidates: [],
    errors: opts.errors ?? [],
    message: "",
    ...(opts.skippedSides ? { skippedSides: opts.skippedSides } : {}),
    ...(opts.sections ? { checklist: checklist(opts.sections) } : {}),
  };
}

async function renderForm(onDone = vi.fn()) {
  render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={onDone} />);
  await act(async () => {});
  return { onDone };
}

const dialog = () => screen.queryByRole("dialog", { name: /^Reconcile / });

beforeEach(() => {
  vi.clearAllMocks();
  mockStore.mockResolvedValue({ success: true, unlinked: [] });
  variantTypeTitle = "Insert";
  savedRows = [];
  pausedSites = [];
});


function linked(sections: ReturnType<typeof section>[]) {
  return {
    ...checklist(sections),
    rowLinks: [{ rowId: "row1", sections: [{ sectionKey: "base gold", name: "BASE GOLD", rowCount: 8 }] }],
  };
}

async function renderPresented(presentation?: "embedded") {
  const onDone = vi.fn();
  render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={onDone} presentation={presentation} />);
  await act(async () => {});
  return { onDone };
}

describe("VariantForm presentation", () => {
  it("embedded: the Syncing card steps aside once Reconcile is on screen; the Set Builder keeps it", async () => {
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }),
    );
    const { unmount } = render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />);
    await act(async () => {});
    await screen.findByRole("heading", { name: /^Reconcile / });
    expect(screen.queryByRole("heading", { name: /^Syncing / })).toBeNull();
    unmount();

    render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} />);
    await act(async () => {});
    await screen.findByRole("heading", { name: /^Reconcile / });
    expect(screen.getByRole("heading", { name: "Syncing Inserts" })).toBeTruthy();
  });

  it("leaves the SportLots Pending column off Reconcile while SportLots is paused, in both presentations (Jason, 2026-11-26)", async () => {
    // A BSC item keeps something Pending, so the columns are on screen (NEO-1108: a checklist alone starts kept).
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ bsc: [BSC_BOMB], sections: [section("FUTURE STARS")], skippedSides: ["sportlots"] }),
    );
    const sportsLotsColumn = () => screen.queryByRole("heading", { name: /^SportLots/i });
    for (const presentation of ["embedded", undefined] as const) {
      pausedSites = [];
      const open = render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation={presentation} />);
      await act(async () => {});
      await screen.findByRole("heading", { name: /^Reconcile / });
      expect(sportsLotsColumn()).toBeTruthy();
      open.unmount();

      pausedSites = ["sportlots"];
      const paused = render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation={presentation} />);
      await act(async () => {});
      await screen.findByRole("heading", { name: /^Reconcile / });
      expect(sportsLotsColumn()).toBeNull();
      expect(screen.getByRole("heading", { name: /^BSC/i })).toBeTruthy();
      paused.unmount();
    }
  });

  it("embedded: a failed sync keeps Retry and drops Cancel; the Set Builder has both", async () => {
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ errors: [{ platform: "bsc", message: "timeout" }] }),
    );
    const { unmount } = render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />);
    await act(async () => {});
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    unmount();

    render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} />);
    await act(async () => {});
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("embedded: nothing to review leaves no Close to press", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ skippedSides: ["bsc", "sportlots"] }));
    await renderPresented("embedded");
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("a revisit with every section linked: embedded reopens Reconcile on the saved sets; the Set Builder does not", async () => {
    const result = {
      ...fetchResult({ skippedSides: ["bsc", "sportlots"] }),
      checklist: linked([]),
    };
    mockFetchRawOptions.mockResolvedValue(result);
    savedRows = [{ _id: "row1", value: "Base Gold", platformData: {}, metadata: undefined }];

    const embedded = await renderPresented("embedded");
    // Inline, so a group, not a dialog: its heading and the saved set in the Ready list.
    expect(await screen.findByRole("heading", { name: /^Reconcile / })).toBeTruthy();
    expect(screen.getByLabelText("Remove set Base Gold")).toBeTruthy();
    expect(mockStore).not.toHaveBeenCalled();
    expect(embedded.onDone).not.toHaveBeenCalled();
  });

  it("a revisit with every section linked leaves the Set Builder's sync as it was: nothing to place, done", async () => {
    mockFetchRawOptions.mockResolvedValue({
      ...fetchResult({ skippedSides: ["bsc", "sportlots"] }),
      checklist: linked([]),
    });
    const { onDone } = await renderPresented();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(dialog()).toBeNull();
  });

  it("embedded Parallels: every pending checklist section is listed, as if Show all were ticked", async () => {
    variantTypeTitle = "Parallel";
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({
        bsc: [{ value: "Red", platformValue: "red" }],
        sections: [section("Base Red", "base-child"), section("Bomb Squad")],
      }),
    );
    const { unmount } = render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />);
    await act(async () => {});
    expect(await screen.findByLabelText("Make its own set from checklist section: Base Red")).toBeTruthy();
    expect(screen.getByLabelText("Make its own set from checklist section: Bomb Squad")).toBeTruthy();
    expect((screen.getByLabelText("Show all checklist sections") as HTMLInputElement).checked).toBe(true);
    unmount();

    render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} />);
    await act(async () => {});
    expect(await screen.findByLabelText("Make its own set from checklist section: Base Red")).toBeTruthy();
    expect(screen.queryByLabelText("Make its own set from checklist section: Bomb Squad")).toBeNull();
    expect((screen.getByLabelText("Show all checklist sections") as HTMLInputElement).checked).toBe(false);
  });

  it("embedded Inserts: the section filter is production's (no default Show all)", async () => {
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({
        // Two sources, so the sections stay Pending (NEO-1108).
        bsc: [{ value: "Red", platformValue: "red" }],
        sections: [section("Base Red", "base-child"), section("Bomb Squad")],
        skippedSides: ["sportlots"],
      }),
    );
    await renderPresented("embedded");
    expect(await screen.findByLabelText("Make its own set from checklist section: Bomb Squad")).toBeTruthy();
    expect(screen.queryByLabelText("Make its own set from checklist section: Base Red")).toBeNull();
  });
});

describe("VariantForm embedded: loading and focus", () => {
  it("reports busy from the first moment until Reconcile is on screen, then not", async () => {
    let finish: (value: unknown) => void = () => {};
    mockFetchRawOptions.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const onBusyChange = vi.fn();
    render(
      <VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" onBusyChange={onBusyChange} />,
    );
    await act(async () => {});
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    // NEO-724: a skeleton in the shape of Reconcile, not the bare "Syncing" card.
    expect(screen.getByRole("heading", { name: "Reconcile Inserts" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Syncing / })).toBeNull();
    expect(screen.getByText("Loading inserts…")).toBeTruthy();

    await act(async () => {
      finish(fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }));
    });
    await screen.findByRole("heading", { name: "Reconcile Inserts" });
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("shows the step's heading and a skeleton while Reconcile waits on its rows, and stays busy", async () => {
    savedRows = undefined;
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }),
    );
    const onBusyChange = vi.fn();
    render(
      <VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" onBusyChange={onBusyChange} />,
    );
    await act(async () => {});
    const group = await screen.findByRole("group", { name: "Reconcile Inserts" });
    expect(group.textContent).not.toContain("Loading…");
    expect(group.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(within(group).getByText(/^Loading inserts/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Syncing / })).toBeNull();
    // The heading takes the focus the Syncing card dropped.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reconcile Inserts" }));
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
  });

  it("puts focus on the Reconcile heading when the Syncing card it replaces had it", async () => {
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }),
    );
    await renderPresented("embedded");
    const heading = await screen.findByRole("heading", { name: "Reconcile Inserts" });
    expect(document.activeElement).toBe(heading);
  });

  it("parks focus on the loading group while its heading is still a bar, then hands it to the heading", async () => {
    variantTypeTitle = "";
    mockFetchRawOptions.mockReturnValue(new Promise(() => {}));
    const { rerender } = render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />);
    await act(async () => {});
    const group = screen.getByRole("group", { name: "Reconcile" });
    expect(group.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(group);

    variantTypeTitle = "Insert";
    rerender(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />);
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reconcile Inserts" }));
  });

  it("leaves focus where it is when something else already has it", async () => {
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }),
    );
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    await renderPresented("embedded");
    await screen.findByRole("heading", { name: "Reconcile Inserts" });
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});


// NEO-724 (Jason, 2026-12-03): a single-platform build lists what it stored, in Reconcile,
// "so the user can see the inserts that were built" and edit odd marketplace names.
describe("VariantForm embedded: list after a single-platform store (NEO-724)", () => {
  const savedBomb = {
    _id: "row1",
    value: "Bomb Squad",
    platformData: { bsc: { b1: "bomb-squad" } },
    metadata: undefined,
  };
  const readyToggle = () => screen.getByRole("button", { name: /^Ready \(/ });

  it("a clean store opens Reconcile on the stored rows, Ready unfolded", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
    mockStore.mockImplementation(async () => {
      savedRows = [savedBomb];
      return { success: true, unlinked: [], optionsCount: 1, hasMore: false };
    });
    const { onDone } = await renderPresented("embedded");

    await screen.findByRole("heading", { name: "Reconcile Inserts" });
    expect(mockStore).toHaveBeenCalledTimes(1);
    expect(readyToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Remove set Bomb Squad")).toBeTruthy();
    // The panel's own "Stored N variants" line is gone: the list says it.
    expect(screen.queryByText(/single platform/)).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("waits for the saved-rows query to show every stored id before the dialog opens", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
    mockStore.mockResolvedValue({ success: true, unlinked: [], optionsCount: 1, hasMore: false });
    const onBusyChange = vi.fn();
    const ui = (
      <VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" onBusyChange={onBusyChange} />
    );
    const { rerender } = render(ui);
    await act(async () => {});

    // Stored, but the rows query has not caught up: the skeleton, still busy.
    await screen.findByRole("group", { name: "Reconcile Inserts" });
    expect(screen.queryByRole("button", { name: /^Ready \(/ })).toBeNull();
    expect(onBusyChange).toHaveBeenLastCalledWith(true);

    savedRows = [savedBomb];
    rerender(
      <VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" onBusyChange={onBusyChange} />,
    );
    await act(async () => {});
    expect(readyToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Remove set Bomb Squad")).toBeTruthy();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("a rename in the list saves against the stored row (existingId)", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
    savedRows = [];
    let footer: Parameters<NonNullable<React.ComponentProps<typeof VariantForm>["renderFooter"]>>[0] | null = null;
    mockStore.mockImplementationOnce(async () => {
      savedRows = [savedBomb];
      return { success: true, unlinked: [], optionsCount: 1, hasMore: false };
    });
    render(
      <VariantForm
        variantTypeId={VARIANT_TYPE_ID}
        onDone={vi.fn()}
        presentation="embedded"
        renderFooter={(a) => {
          footer = a;
          return null;
        }}
      />,
    );
    await act(async () => {});
    await screen.findByLabelText("Remove set Bomb Squad");

    const title = screen.getByRole("textbox", { name: "NeonBinder set name for Bomb Squad" });
    fireEvent.change(title, { target: { value: "Bomb Squad Series" } });
    fireEvent.keyDown(title, { key: "Enter" });
    await act(async () => {
      await footer!.confirm();
    });

    expect(mockStore).toHaveBeenCalledTimes(2);
    const items = mockStore.mock.calls[1][0].reconciledItems;
    expect(items).toHaveLength(1);
    expect(items[0].existingId).toBe("row1");
    expect(items[0].value).toBe("Bomb Squad Series");
    expect(items[0].platformData.bsc).toEqual(["bomb-squad"]);
  });

  it("a store that leaves a notice keeps the panel and lists nothing", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
    mockStore.mockResolvedValue({
      success: true,
      unlinked: [],
      optionsCount: 1,
      hasMore: false,
      withheldElsewhere: [],
      withheldElsewhereTotal: 0,
      subtreeWalkSkipped: true,
    });
    await renderPresented("embedded");
    expect(await screen.findByText(/Stored 1 variants \(single platform\)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Ready \(/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Syncing Inserts" })).toBeTruthy();
  });

  it("nothing to store stores nothing, lists nothing and returns to the column (held-only stays covered in VariantForm.test.tsx)", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ skippedSides: ["bsc", "sportlots"] }));
    const none = await renderPresented("embedded");
    await waitFor(() => expect(none.onDone).toHaveBeenCalled());
    expect(mockStore).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Ready \(/ })).toBeNull();
  });

  it("the Set Builder column still stores, says so, and goes idle", async () => {
    mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
    const { onDone } = await renderPresented();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockStore).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /^Ready \(/ })).toBeNull();
  });
});

describe("VariantForm embedded: a stored id the saved-rows query never shows (NEO-724)", () => {
  const savedBomb = {
    _id: "row1",
    value: "Bomb Squad",
    platformData: { bsc: { b1: "bomb-squad" } },
    metadata: undefined,
  };

  it("falls back to the 'Stored N variants' panel and Next after a moment, instead of holding the skeleton", async () => {
    vi.useFakeTimers();
    try {
      mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
      // The store reports success but the query never lists the id it wrote.
      mockStore.mockResolvedValue({ success: true, unlinked: [], optionsCount: 1, hasMore: false });
      const onBusyChange = vi.fn();
      const onDone = vi.fn();
      render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={onDone} presentation="embedded" onBusyChange={onBusyChange} />);
      await act(async () => {});
      // Waiting: the skeleton shows, the step is busy, nothing has said it is done.
      expect(screen.getByRole("group", { name: "Reconcile Inserts" })).toBeTruthy();
      expect(onBusyChange).toHaveBeenLastCalledWith(true);
      expect(onDone).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByText(/Stored 1 variants \(single platform\)/)).toBeTruthy();
      expect(screen.queryByRole("group", { name: "Reconcile Inserts" })).toBeNull();
      expect(onBusyChange).toHaveBeenLastCalledWith(false);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands focus to the 'Stored N variants' panel when the loading block that held it goes", async () => {
    vi.useFakeTimers();
    try {
      mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
      mockStore.mockResolvedValue({ success: true, unlinked: [], optionsCount: 1, hasMore: false });
      render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />);
      await act(async () => {});
      const group = screen.getByRole("group", { name: "Reconcile Inserts" });
      expect(group.contains(document.activeElement)).toBe(true);

      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      const panel = screen.getByRole("heading", { name: /^Syncing / }).parentElement;
      expect(panel).toBeTruthy();
      expect(document.activeElement).toBe(panel);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves focus alone when it was on a control outside the loading block", async () => {
    vi.useFakeTimers();
    try {
      mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
      mockStore.mockResolvedValue({ success: true, unlinked: [], optionsCount: 1, hasMore: false });
      render(
        <>
          <button type="button">Outside</button>
          <VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={vi.fn()} presentation="embedded" />
        </>,
      );
      await act(async () => {});
      const outside = screen.getByRole("button", { name: "Outside" });
      act(() => outside.focus());

      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByText(/Stored 1 variants \(single platform\)/)).toBeTruthy();
      expect(document.activeElement).toBe(outside);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fall back when the query catches up inside the wait", async () => {
    vi.useFakeTimers();
    try {
      mockFetchRawOptions.mockResolvedValue(fetchResult({ bsc: [BSC_BOMB] }));
      mockStore.mockImplementation(async () => {
        savedRows = [savedBomb];
        return { success: true, unlinked: [], optionsCount: 1, hasMore: false };
      });
      const onDone = vi.fn();
      render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={onDone} presentation="embedded" />);
      await act(async () => {});
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByRole("heading", { name: "Reconcile Inserts" })).toBeTruthy();
      expect(screen.queryByText(/single platform/)).toBeNull();
      expect(onDone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
