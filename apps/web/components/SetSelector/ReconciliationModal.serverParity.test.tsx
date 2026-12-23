/**
 * NEO-941 (P2-C2) — the Reconcile dialog and the MCP's `setUpReconcile` start from the same state and
 * save the same items.
 *
 * The server builds the dialog's opening state with `seedReconciliation`, lists its Pending columns
 * with `lib/reconcile/pendingView` (the dialog's own memos, copied), replays the agent's actions through
 * `reconcileSources`, and builds the items with `reconciledItemsOf`. This renders the real dialog on the
 * same props `VariantForm` hands it and asks it what it shows and what Save sends; the two must agree on
 * every case, so a change to either side that is not made to the other fails here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import ReconciliationModal from "./ReconciliationModal";
import { scopedPendingOf } from "../../convex/lib/reconcile/pendingView";
import {
  MARKETPLACE_SOURCES,
  SOURCES_WITH_CHECKLIST,
  reconcileSources,
  type PlatformItem,
} from "../../convex/lib/reconcile/reconciliationSources";
import { reconciledItemsOf, seedReconciliation } from "../../convex/lib/reconcile/seedReconciliation";
import type { HeldRow } from "../../convex/lib/reconcile/heldElsewhere";
import type {
  MatchedPair,
  ReconcileChecklist,
  ReconcileExistingRow,
} from "../../convex/lib/reconcile/reconcileTypes";
import type { Id } from "../../convex/_generated/dataModel";

const item = (value: string, platformValue: string): PlatformItem => ({ value, platformValue });

const REFRACTOR = item("Refractor", "bsc-refractor");
const GOLD = item("Gold", "bsc-gold");
const PURPLE = item("Purple", "bsc-purple");
const SL_REFRACTOR = item("Topps Chrome Refractor", "sl-refractor");
const SL_PURPLE = item("Topps Chrome Purple", "sl-purple");
const SL_OTHER = item("1999 Pinnacle Museum", "sl-other");

type Case = {
  name: string;
  setName: string;
  manufacturer: string;
  extraSlPrefixes?: string[];
  initialData: {
    autoMatched: MatchedPair[];
    unmatchedBsc: PlatformItem[];
    unmatchedSl: PlatformItem[];
  };
  existingRows?: ReconcileExistingRow[];
  checklist?: ReconcileChecklist;
  heldRows?: HeldRow[];
  usedBsc?: string[];
  usedSl?: string[];
  showAllSlInitially?: boolean;
  showAllChecklistInitially?: boolean;
};

const PAIR: MatchedPair = { displayName: "Refractor", bsc: REFRACTOR, sl: SL_REFRACTOR, confidence: 0.92 };

const CHECKLIST: ReconcileChecklist = {
  scope: "base-child",
  sections: [
    { sectionKey: "k-red", name: "Base Red", kind: "base-child" },
    { sectionKey: "k-rook", name: "Rookies", kind: "other" },
    { sectionKey: "k-blue", name: "Base Blue", kind: "base-child" },
  ],
  matches: [{ sectionKey: "k-red", target: { kind: "item", side: "bsc", platformValue: GOLD.platformValue }, confidence: 0.8 }],
};

const CASES: Case[] = [
  {
    name: "two sides: a pair, the rest pending, SportLots names of other sets left out",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    initialData: {
      autoMatched: [PAIR],
      unmatchedBsc: [GOLD, PURPLE],
      unmatchedSl: [SL_PURPLE, SL_OTHER],
    },
  },
  {
    name: "SportLots 'show all' open from the start (a name twin opened the dialog)",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    showAllSlInitially: true,
    initialData: { autoMatched: [], unmatchedBsc: [GOLD], unmatchedSl: [SL_PURPLE, SL_OTHER] },
  },
  {
    name: "an id another level holds is hidden from Pending and held out of the pairs",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    usedBsc: [GOLD.platformValue, REFRACTOR.platformValue],
    initialData: { autoMatched: [PAIR], unmatchedBsc: [GOLD, PURPLE], unmatchedSl: [SL_PURPLE] },
  },
  {
    name: "saved rows come back as Ready sets, and a grouped parallel's id is held",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    heldRows: [{ key: "row-held", name: "Held Parallel", bsc: [PURPLE.platformValue], sportlots: [] }],
    existingRows: [
      {
        existingId: "row-refractor" as Id<"selectorOptions">,
        value: "Refractors",
        platformData: { bsc: [REFRACTOR.platformValue], sportlots: [] },
        metadata: { cardNumberPrefix: "RF-" },
      },
    ],
    initialData: { autoMatched: [PAIR], unmatchedBsc: [GOLD, PURPLE], unmatchedSl: [SL_PURPLE] },
  },
  {
    name: "the Base's SportLots label opens another prefix",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    extraSlPrefixes: ["1999 Pinnacle"],
    initialData: { autoMatched: [], unmatchedBsc: [], unmatchedSl: [SL_PURPLE, SL_OTHER] },
  },
  {
    name: "a checklist for Parallels lists only the Base's coloured runs, the matched one pre-joined",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    checklist: CHECKLIST,
    initialData: { autoMatched: [], unmatchedBsc: [GOLD], unmatchedSl: [] },
  },
  {
    name: "a checklist with 'show all' open from the start lists every section",
    setName: "Topps Chrome",
    manufacturer: "Topps",
    checklist: CHECKLIST,
    showAllChecklistInitially: true,
    initialData: { autoMatched: [], unmatchedBsc: [GOLD], unmatchedSl: [] },
  },
];

/** What `VariantForm` hands the dialog, and what the server hands `seedReconciliation`. */
function propsOf(c: Case) {
  return {
    initialData: { ...c.initialData, slCandidates: [] },
    existingRows: c.existingRows,
    checklist: c.checklist,
    heldElsewhere: { rows: c.heldRows ?? [] },
    heldInBrand: { rows: [] as HeldRow[] },
    usedSlPlatformValues: c.usedSl,
    usedBscPlatformValues: c.usedBsc,
  };
}

function renderDialog(c: Case) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const p = propsOf(c);
  render(
    <ReconciliationModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      level="insert"
      initialData={p.initialData}
      existingRows={p.existingRows}
      checklist={p.checklist}
      heldElsewhere={{ rows: p.heldElsewhere.rows, summary: "held", toggleLabel: "Show held" }}
      heldInBrand={{ rows: [], summary: "held", toggleLabel: "Show linked" }}
      usedSlPlatformValues={c.usedSl}
      usedBscPlatformValues={c.usedBsc}
      setName={c.setName}
      manufacturer={c.manufacturer}
      extraSlPrefixes={c.extraSlPrefixes}
      showAllSlInitially={c.showAllSlInitially}
      showAllChecklistInitially={c.showAllChecklistInitially}
      showMetadata
    />,
  );
  return { onConfirm };
}

/** The Pending rows the dialog lists, by source: each row's "Make its own set" button names it. */
function pendingNamesInDialog(): Record<"bsc" | "sportlots" | "checklist", string[]> {
  const out: Record<"bsc" | "sportlots" | "checklist", string[]> = { bsc: [], sportlots: [], checklist: [] };
  for (const button of document.querySelectorAll<HTMLElement>("button[data-own-set]")) {
    const label = button.getAttribute("aria-label") ?? "";
    const token = button.getAttribute("data-own-set");
    if (token === "bsc") out.bsc.push(label.replace(/^Make its own set: /, ""));
    else if (token === "sl") out.sportlots.push(label.replace(/^Make its own set: /, ""));
    else if (token === "checklist") out.checklist.push(label.replace(/^Make its own set from checklist section: /, ""));
  }
  for (const key of Object.keys(out) as Array<keyof typeof out>) out[key].sort();
  return out;
}

function serverSide(c: Case) {
  const p = propsOf(c);
  const seed = seedReconciliation(p);
  const hasChecklist = c.checklist !== undefined;
  const scoped = scopedPendingOf(seed.state, {
    usedBsc: c.usedBsc,
    usedSl: c.usedSl,
    setName: c.setName,
    manufacturer: c.manufacturer,
    extraSlPrefixes: c.extraSlPrefixes ?? [],
    showAllSl: c.showAllSlInitially ?? false,
    showAllChecklist: c.showAllChecklistInitially ?? false,
    checklist: c.checklist,
  });
  const itemsOf = (state: typeof seed.state) =>
    reconciledItemsOf(state, {
      sources: hasChecklist ? SOURCES_WITH_CHECKLIST : MARKETPLACE_SOURCES,
      hasChecklist,
      savedChecklistKeys: seed.savedChecklistKeys,
      insertPlacement: undefined,
      placements: {},
    });
  return { seed, scoped, itemsOf };
}

async function savedByDialog(onConfirm: ReturnType<typeof vi.fn>) {
  fireEvent.click(screen.getByText(/^Save \d+ sets?$/));
  await waitFor(() => expect(onConfirm).toHaveBeenCalled());
  return onConfirm.mock.calls[0][0].items;
}

describe("the dialog's Pending columns equal the server's", () => {
  it.each(CASES)("$name", (c) => {
    renderDialog(c);
    const { scoped } = serverSide(c);
    expect(pendingNamesInDialog()).toEqual({
      bsc: scoped.bsc.map((i) => i.value).sort(),
      sportlots: scoped.sportlots.map((i) => i.value).sort(),
      checklist: scoped.checklist.map((i) => i.value).sort(),
    });
  });
});

describe("Save as the dialog opens sends the items the server builds", () => {
  // Only the cases whose seed leaves a Ready set: with none, the dialog has nothing to save and the
  // comparison below would be vacuous.
  it.each(
    CASES.filter(
      (c) =>
        (c.initialData.autoMatched.length > 0 || c.existingRows || c.checklist) &&
        serverSide(c).seed.state.ready.length > 0,
    ),
  )(
    "$name",
    async (c) => {
      const { onConfirm } = renderDialog(c);
      const { seed, itemsOf } = serverSide(c);
      expect(seed.state.ready.length).toBeGreaterThan(0);
      expect(await savedByDialog(onConfirm)).toEqual(itemsOf(seed.state));
    },
  );
});

describe("a replayed 'Keep all' sends the items the dialog sends", () => {
  it("BSC: PROMOTE_SOLO_MANY over what the column lists, then Save", async () => {
    const c = CASES[0];
    const { onConfirm } = renderDialog(c);
    const { seed, scoped, itemsOf } = serverSide(c);
    fireEvent.click(screen.getByRole("button", { name: /^Keep all( \d+)?, BSC sets?$/ }));
    const replayed = reconcileSources(seed.state, {
      type: "PROMOTE_SOLO_MANY",
      source: "bsc",
      items: scoped.bsc,
    });
    expect(await savedByDialog(onConfirm)).toEqual(itemsOf(replayed));
  });

  it("SportLots: the same, over the prefix-filtered list", async () => {
    const c = CASES[0];
    const { onConfirm } = renderDialog(c);
    const { seed, scoped, itemsOf } = serverSide(c);
    fireEvent.click(screen.getByRole("button", { name: /^Keep all( \d+)?, SportLots sets?$/ }));
    const replayed = reconcileSources(seed.state, {
      type: "PROMOTE_SOLO_MANY",
      source: "sportlots",
      items: scoped.sportlots,
    });
    expect(await savedByDialog(onConfirm)).toEqual(itemsOf(replayed));
  });
});

/**
 * The few lines `setUpReconcile` copies from components that cannot be imported (they are inline in a
 * hook or a memo): each must still read in the component the way it is copied, so editing one without
 * the other fails here.
 */
describe("the lines the server copies still read the same in the components", () => {
  const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
  const squash = (text: string) => text.replace(/\s+/g, " ");
  const MODAL = squash(read("./ReconciliationModal.tsx"));
  const FORM = squash(read("./VariantForm.tsx"));
  const SERVER = squash(read("../../convex/setUpReconcile.ts"));

  it.each([
    ["the title-clash view of the Ready sets", "key: set.key, title: set.title, ownSet: set.ownSet, bsc: set.links.bsc, sl: set.links.sportlots,", MODAL],
    ["the stored-rows check", "stored.bsc.every((id) => have.bsc.has(id)) && stored.sportlots.every((id) => have.sportlots.has(id))", FORM],
    ["the inserts a parallel can join", '.filter((r) => slotIds(r, "bsc").length === 0) .map((r) => ({ id: r._id, title: r.value }))', FORM],
    ["the fetch's Base prefix", 'const label = slotLabel(baseVariant, "sportlots", slot); return label ? { baseSlPrefix: label } : {};', FORM],
  ])("%s", (_name, needle, component) => {
    expect(component).toContain(needle);
    expect(SERVER).toContain(needle);
  });
});
