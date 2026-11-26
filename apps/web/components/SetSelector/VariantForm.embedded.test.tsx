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

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    mockFetchRawOptions.mockResolvedValue(
      fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }),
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
        sections: [section("Base Red", "base-child"), section("Bomb Squad")],
        skippedSides: ["bsc", "sportlots"],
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
    expect(screen.getByRole("heading", { name: "Syncing Inserts" })).toBeTruthy();

    await act(async () => {
      finish(fetchResult({ sections: [section("FUTURE STARS")], skippedSides: ["bsc", "sportlots"] }));
    });
    await screen.findByRole("heading", { name: "Reconcile Inserts" });
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("shows the step's heading and Loading… while Reconcile waits on its rows, and stays busy", async () => {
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
    expect(group.textContent).toContain("Loading…");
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

