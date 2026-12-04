/**
 * NEO-729 — the Parallels step files a BSC "parallel" as an NB INSERT when the
 * operator says so. Two stores, in order: the placed sets first (under the
 * set's Insert type, with `bscAxisFrom` = this Parallels type, and no
 * coveredSides / returnedIds), then everything else under Parallels exactly as
 * before. Any failure keeps the dialog open.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const reportCaughtError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observability/report-caught-error", () => ({ reportCaughtError }));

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
    marketplacePause: { getPausedPlatforms: "getPausedPlatforms" },
  },
}));

const mockFetchRawOptions = vi.fn();
const mockStore = vi.fn();
/** The set's variant types, as `getSelectorOptions({level:"variantType"})` answers. */
let setVariantTypes: unknown[] = [];
/** The inserts under the Insert type (`parentId: "vtInsert"`). */
let insertRows: unknown[] = [];
/** The rows already saved under THIS Parallels type (`parentId: "vt1"`). */
let savedRows: unknown[] = [];

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn().mockResolvedValue({ status: "noBase" }), action: vi.fn() }),
  useAction: (ref: string) => (ref === "fetchRawOptions" ? mockFetchRawOptions : vi.fn()),
  useMutation: (ref: string) => (ref === "storeReconciledOptions" ? mockStore : vi.fn()),
  useQuery: (
    ref: string,
    args: { level?: string; parentId?: string } | "skip",
  ) => {
    if (args === "skip") return undefined;
    if (ref === "getAncestorChain") return CHAIN;
    if (ref === "getBaseVariantBySet") return null;
    if (ref === "getSelectorOptions") {
      if (args.level === "variantType") return setVariantTypes;
      return args.parentId === "vtInsert" ? insertRows : savedRows;
    }
    if (ref === "getInsertTreeByVariantType") return [];
    if (ref === "getUsedInsertIdentifiersBySet")
      return { slPlatformValues: [], bscPlatformValues: [] };
    if (ref === "getBrandSlHolders") return { rows: [], truncated: false };
    return undefined;
  },
}));

import VariantForm from "./VariantForm";

const CHAIN = [
  { _id: "sport1", level: "sport", value: "Football" },
  { _id: "year1", level: "year", value: "2024" },
  { _id: "mfg1", level: "manufacturer", value: "Panini" },
  { _id: "set1", level: "setName", value: "Prizm" },
  { _id: "vt1", level: "variantType", value: "Parallels" },
];
const INSERT_TYPE = { _id: "vtInsert", level: "variantType", value: "Inserts", platformData: {} };
const PARALLEL_TYPE = { _id: "vt1", level: "variantType", value: "Parallels", platformData: {} };

const VARIANT_TYPE_ID = "vt1" as unknown as Parameters<typeof VariantForm>[0]["variantTypeId"];

const BSC_A = { value: "Refractor", platformValue: "bsc-refractor" };
const BSC_B = { value: "Gold Wave", platformValue: "bsc-gold-wave" };

/** Two BSC sets, one SL side empty: both land as Ready sets via auto-match. */
function twoSets() {
  const sl = (n: string) => ({ value: n, platformValue: `sl-${n}` });
  return {
    success: true,
    bscOptions: [BSC_A, BSC_B],
    slOptions: [sl("a"), sl("b")],
    autoMatched: [
      { displayName: "Refractor", bsc: BSC_A, sl: sl("a"), confidence: 0.9 },
      { displayName: "Gold Wave", bsc: BSC_B, sl: sl("b"), confidence: 0.9 },
    ],
    unmatchedBsc: [],
    unmatchedSl: [],
    slCandidates: [],
    errors: [],
    message: "BSC: 2, SL: 2",
  };
}

async function renderForm() {
  const onDone = vi.fn();
  render(<VariantForm variantTypeId={VARIANT_TYPE_ID} onDone={onDone} />);
  await act(async () => {});
  return { onDone };
}

/** File `label` as a new insert, or into `insert`, through the control. */
async function fileAs(label: string, choice: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Change where ${label} is filed` }));
  fireEvent.click(screen.getByRole("radio", { name: choice }));
}

async function press(re: RegExp) {
  await act(async () => {
    fireEvent.click(await screen.findByText(re));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStore.mockResolvedValue({ success: true, unlinked: [] });
  setVariantTypes = [PARALLEL_TYPE, INSERT_TYPE];
  insertRows = [];
  savedRows = [];
  mockFetchRawOptions.mockResolvedValue(twoSets());
});

describe("VariantForm — filing a BSC parallel as an insert (NEO-729)", () => {
  it("stores the placed set first under the Insert type, then the rest under Parallels", async () => {
    await renderForm();
    await fileAs("Gold Wave", "File Gold Wave as a new insert");
    await press(/Save 2 sets/);

    await waitFor(() => expect(mockStore).toHaveBeenCalledTimes(2));
    const [placed, rest] = mockStore.mock.calls.map((c) => c[0]);

    expect(placed.level).toBe("insert");
    expect(placed.parentId).toBe("vtInsert");
    expect(placed.bscAxisFrom).toBe("vt1");
    expect(placed.reconciledItems.map((i: { value: string }) => i.value)).toEqual(["Gold Wave"]);
    expect(placed.reconciledItems[0].existingId).toBeUndefined();
    // The placed call only adds: it never unlinks.
    expect("coveredSides" in placed).toBe(false);
    expect("returnedIds" in placed).toBe(false);

    expect(rest.parentId).toBe("vt1");
    expect("bscAxisFrom" in rest).toBe(false);
    expect(rest.reconciledItems.map((i: { value: string }) => i.value)).toEqual(["Refractor"]);
    expect(rest.coveredSides).toEqual(["bsc", "sportlots"]);
    expect(rest.returnedIds.bsc).toEqual(["bsc-refractor", "bsc-gold-wave"]);
  });

  it("joining an existing insert sends that insert's id and its own title", async () => {
    insertRows = [{ _id: "insMojo", level: "insert", value: "Mojo", platformData: {} }];
    await renderForm();
    await fileAs("Refractor", "Add to insert Mojo, Refractor");
    await press(/Save 2 sets/);

    await waitFor(() => expect(mockStore).toHaveBeenCalledTimes(2));
    const placed = mockStore.mock.calls[0][0];
    expect(placed.reconciledItems).toHaveLength(1);
    expect(placed.reconciledItems[0].existingId).toBe("insMojo");
    // Never a rename: the insert keeps its own title, not the BSC set's.
    expect(placed.reconciledItems[0].value).toBe("Mojo");
    expect(placed.reconciledItems[0].platformData.bsc).toEqual(["bsc-refractor"]);
  });

  it("offers only inserts with no BSC link", async () => {
    insertRows = [
      { _id: "insMojo", level: "insert", value: "Mojo", platformData: {} },
      {
        _id: "insLinked",
        level: "insert",
        value: "Linked",
        platformData: { bsc: { b1: "bsc-linked" } },
      },
    ];
    await renderForm();
    fireEvent.click(await screen.findByRole("button", { name: "Change where Refractor is filed" }));
    expect(screen.getByRole("radio", { name: "Add to insert Mojo, Refractor" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Add to insert Linked, Refractor" })).toBeNull();
  });

  it("with nothing filed as an insert, it stores once, exactly as before", async () => {
    await renderForm();
    await press(/Save 2 sets/);
    await waitFor(() => expect(mockStore).toHaveBeenCalledTimes(1));
    const args = mockStore.mock.calls[0][0];
    expect(args.parentId).toBe("vt1");
    expect("bscAxisFrom" in args).toBe(false);
    expect(args.reconciledItems).toHaveLength(2);
  });

  it("a set with no Insert type gets no control", async () => {
    setVariantTypes = [PARALLEL_TYPE];
    await renderForm();
    await screen.findByLabelText("NeonBinder set name for Refractor");
    expect(screen.queryByText(/^File as:/)).toBeNull();
  });

  it("an Inserts step never offers it", async () => {
    // The chain's own variant type is an Insert type, not Parallels.
    setVariantTypes = [INSERT_TYPE];
    const chain = CHAIN.find((r) => r.level === "variantType")!;
    const original = chain.value;
    chain.value = "Inserts";
    try {
      await renderForm();
      await screen.findByLabelText("NeonBinder set name for Refractor");
      expect(screen.queryByText(/^File as:/)).toBeNull();
    } finally {
      chain.value = original;
    }
  });

  it("a failed placed store keeps the dialog open and never runs the second store", async () => {
    mockStore.mockRejectedValueOnce(new Error("refused"));
    const { onDone } = await renderForm();
    await fileAs("Gold Wave", "File Gold Wave as a new insert");
    await press(/Save 2 sets/);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't save these sets. Nothing was changed");
    expect(mockStore).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByText(/Save 2 sets/)).toBeTruthy();
  });

  it("a failed second store keeps the dialog open; Save replays both", async () => {
    mockStore.mockResolvedValueOnce({ success: true, unlinked: [] });
    mockStore.mockRejectedValueOnce(new Error("refused"));
    const { onDone } = await renderForm();
    await fileAs("Gold Wave", "File Gold Wave as a new insert");
    await press(/Save 2 sets/);

    const alert = await screen.findByRole("alert");
    // C6: the placed set is already stored, so this is not "nothing changed".
    expect(alert.textContent).toContain("Some of these sets are saved");
    expect(alert.textContent).not.toContain("Nothing was changed");
    expect(mockStore).toHaveBeenCalledTimes(2);
    expect(onDone).not.toHaveBeenCalled();

    await press(/Save 2 sets/);
    await waitFor(() => expect(mockStore).toHaveBeenCalledTimes(4));
    expect(mockStore.mock.calls[2][0].bscAxisFrom).toBe("vt1");
    expect("bscAxisFrom" in mockStore.mock.calls[3][0]).toBe(false);
    expect(onDone).toHaveBeenCalled();
  });

  it("the placed store's withheld notice reaches the panel beside the rest's", async () => {
    mockStore.mockResolvedValueOnce({
      success: true,
      unlinked: [],
      withheldElsewhere: [
        { itemIndex: 0, label: "Gold Wave", reason: "idsDisagree", holders: [] },
      ],
      withheldElsewhereTotal: 1,
    });
    mockStore.mockResolvedValueOnce({ success: true, unlinked: [], optionsCount: 1 });
    const { onDone } = await renderForm();
    await fileAs("Gold Wave", "File Gold Wave as a new insert");
    await press(/Save 2 sets/);

    await waitFor(() => expect(mockStore).toHaveBeenCalledTimes(2));
    // The panel stays up to carry the notice instead of closing.
    await act(async () => {});
    expect(onDone).not.toHaveBeenCalled();
  });

  it("C5: the saved count adds the placed store's own stored count, not the number of placed items", async () => {
    mockStore.mockResolvedValueOnce({
      success: true,
      unlinked: [],
      optionsCount: 5,
      withheldElsewhere: [
        { itemIndex: 0, label: "Gold Wave", reason: "idsDisagree", holders: [] },
      ],
      withheldElsewhereTotal: 1,
    });
    mockStore.mockResolvedValueOnce({ success: true, unlinked: [], optionsCount: 2 });
    await renderForm();
    await fileAs("Gold Wave", "File Gold Wave as a new insert");
    await press(/Save 2 sets/);

    expect(await screen.findByText("Saved 7 sets.")).toBeTruthy();
  });

  it("restores a saved row's source ids only, not its BSC variant axis id", async () => {
    // Rows saved under Parallels with no placement carry no axis, but one that
    // was filed with an axis (a variant-tagged slot) must not map it as a set.
    savedRows = [
      {
        _id: "rowAxis",
        level: "insert",
        value: "Axis Row",
        platformData: { bsc: { b1: "bsc-axis-row", b2: "axis-parallel-id" } },
        platformFacets: { bsc: { b1: "variantName", b2: "variant" } },
      },
    ];
    await renderForm();
    await press(/Save 3 sets/);
    await waitFor(() => expect(mockStore).toHaveBeenCalled());
    const row = mockStore.mock.calls[0][0].reconciledItems.find(
      (i: { existingId?: string }) => i.existingId === "rowAxis",
    );
    expect(row.platformData.bsc).toEqual(["bsc-axis-row"]);
  });
});
