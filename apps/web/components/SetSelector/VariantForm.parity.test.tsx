/**
 * NEO-941 (P2-C1) — `planVariantSync` and the confirm planner are `VariantForm`'s
 * own sync decision and confirm drain, moved to `convex/lib/reconcile` so the
 * server runs the same code. Four pins, in the `leaf-build.parity.test.tsx` style:
 *
 *   1. every branch `doSync` had, in the order it had them, decided by the
 *      same production functions (`planSinglePlatformStore`, `heldRowsReturnedBy`,
 *      `storeItemsHitTwins`, `returnedIdsFromFetch`);
 *   2. `VariantForm` maps each plan kind onto exactly the effects the branch it
 *      replaced had (read off its source);
 *   3. the confirm plan sends the placed store first, with no unlink pass, then
 *      the main one with the fetch's `coveredSides` / `returnedIds`;
 *   4. the moved modules are the same objects at their old paths.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import {
  SYNC_FAILED_PREFIX,
  fetchSourceCount,
  planReconcileConfirm,
  planVariantSync,
  runReconcileConfirm,
  type ReconcileConfirmStoreArgs,
} from "../../convex/lib/reconcile/plan-variant-sync";
import type { RawOptionsResult, ReconciledResult } from "../../convex/lib/reconcile/reconcile-types";
import type { HeldRow } from "../../convex/lib/reconcile/held-elsewhere";
import {
  blockedMessageFromErrors,
  partialFailureMessage,
  planSinglePlatformStore,
  returnedIdsFromFetch,
} from "../../convex/lib/reconcile/selector-sync-feedback";
import * as variantForm from "./VariantForm";
import * as sources from "./reconciliation-sources";
import * as sourcesMoved from "../../convex/lib/reconcile/reconciliation-sources";
import * as heldElsewhere from "./held-elsewhere";
import * as heldElsewhereMoved from "../../convex/lib/reconcile/held-elsewhere";
import * as drain from "./store-reconciled-until-done";
import * as drainMoved from "../../convex/lib/reconcile/store-reconciled-until-done";
import * as clashes from "./ready-title-clashes";
import * as clashesMoved from "../../convex/lib/reconcile/ready-title-clashes";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const VARIANT_FORM = read("./VariantForm.tsx");
const MODAL = read("./ReconciliationModal.tsx");
const PLANNER = read("../../convex/lib/reconcile/plan-variant-sync.ts");

/** The source between two markers (the first occurrence of each). */
function between(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  expect(start, `"${from}" is missing`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf(to, start + from.length);
  expect(end, `"${to}" is missing after "${from}"`).toBeGreaterThan(start);
  return source.slice(start, end);
}

/** Asserts the needles occur in `source` in this order. */
function inOrder(source: string, needles: string[]) {
  let at = -1;
  for (const needle of needles) {
    const next = source.indexOf(needle, at + 1);
    expect(next, `"${needle}" missing or out of order`).toBeGreaterThan(at);
    at = next;
  }
}

const item = (platformValue: string, value = platformValue) => ({ value, platformValue });
const none = { held: [] as HeldRow[], brandHeld: [] as HeldRow[], used: undefined, embedded: false };

function fetched(over: Partial<RawOptionsResult> = {}): RawOptionsResult {
  return {
    success: true,
    bscOptions: [],
    slOptions: [],
    autoMatched: [],
    unmatchedBsc: [],
    unmatchedSl: [],
    errors: [],
    ...over,
  };
}

const heldRow = (key: string, ids: { bsc?: string[]; sportlots?: string[] }): HeldRow => ({
  key,
  name: key,
  bsc: ids.bsc ?? [],
  sportlots: ids.sportlots ?? [],
});

const FAILED_BSC = [{ platform: "bsc", message: "secret adapter text" }];

describe("planVariantSync decides in doSync's order", () => {
  test("a refused fetch blocks with our words, never the adapter's", () => {
    const refused = fetched({ success: false, errors: FAILED_BSC, message: "secret adapter text" });
    const plan = planVariantSync(refused, none);
    expect(plan).toEqual({
      kind: "blocked",
      message: blockedMessageFromErrors(SYNC_FAILED_PREFIX, FAILED_BSC),
    });
    expect(JSON.stringify(plan)).not.toContain("secret");
    expect(planVariantSync(fetched({ success: false }), none)).toEqual({
      kind: "blocked",
      message: `${SYNC_FAILED_PREFIX}.`,
    });
  });

  test("both sides empty with an error blocks, before anything else", () => {
    expect(planVariantSync(fetched({ errors: FAILED_BSC }), none)).toEqual({
      kind: "blocked",
      message: blockedMessageFromErrors(SYNC_FAILED_PREFIX, FAILED_BSC),
    });
  });

  test("both sides with rows open Reconcile, errors or not", () => {
    const both = fetched({ bscOptions: [item("b1")], slOptions: [item("s1")] });
    expect(planVariantSync(both, none)).toEqual({ kind: "open", reason: "bothSides" });
    expect(planVariantSync({ ...both, errors: FAILED_BSC }, none)).toEqual({
      kind: "open",
      reason: "bothSides",
    });
  });

  test("a checklist section opens Reconcile unless a side failed (then it blocks)", () => {
    const checklist = { sections: [{ sectionKey: "k", name: "K", kind: "other" as const }], matches: [] };
    const one = fetched({ bscOptions: [item("b1")], checklist });
    expect(planVariantSync(one, none)).toEqual({ kind: "open", reason: "checklist" });
    const failed = { ...one, errors: [{ platform: "sportlots", message: "x" }] };
    const plan = planSinglePlatformStore(failed.errors, []);
    expect(plan.kind).toBe("blocked");
    expect(planVariantSync(failed, none)).toEqual({
      kind: "blocked",
      message: partialFailureMessage(SYNC_FAILED_PREFIX, plan as Extract<typeof plan, { kind: "blocked" }>),
    });
  });

  test("saved checklist links alone open Reconcile in the wizard only", () => {
    const saved = fetched({
      bscOptions: [item("b1")],
      checklist: { sections: [], matches: [], rowLinks: [{ rowId: "r" as Id<"selectorOptions">, sections: [] }] },
    });
    expect(planVariantSync(saved, { ...none, embedded: true })).toEqual({ kind: "open", reason: "checklist" });
    expect(planVariantSync(saved, { ...none, embedded: false }).kind).toBe("store");
  });

  test("one side, nothing failed: store, with every REACHED side covered and the whole fetch returned", () => {
    const one = fetched({ bscOptions: [item("b1", "One"), item("b2", "Two")] });
    const plan = planVariantSync(one, none);
    expect(plan).toEqual({
      kind: "store",
      items: [
        { value: "One", platformData: { bsc: "b1", sportlots: undefined } },
        { value: "Two", platformData: { bsc: "b2", sportlots: undefined } },
      ],
      coveredSides: ["bsc", "sportlots"],
      returnedIds: returnedIdsFromFetch(one),
      skipped: [],
      brandSkipped: [],
    });
  });

  test("a side the fetch skipped is never covered", () => {
    const one = { ...fetched({ slOptions: [item("s1")] }), skippedSides: ["bsc"] };
    const plan = planVariantSync(one, none);
    expect(plan.kind === "store" && plan.coveredSides).toEqual(["sportlots"]);
  });

  test("one side and an error blocks, naming the platform", () => {
    const one = fetched({ bscOptions: [item("b1")], errors: [{ platform: "sportlots", message: "x" }] });
    const blocked = planSinglePlatformStore(one.errors, []);
    expect(planVariantSync(one, none)).toEqual({
      kind: "blocked",
      message: partialFailureMessage(SYNC_FAILED_PREFIX, blocked as Extract<typeof blocked, { kind: "blocked" }>),
    });
  });

  test("held ids (grouped parallel, brand holder, used elsewhere) are filtered out of what is stored, not out of returnedIds", () => {
    const one = fetched({
      bscOptions: [item("b1"), item("b2"), item("b3")],
      slOptions: [],
    });
    const plan = planVariantSync(one, {
      held: [heldRow("g", { bsc: ["b1"] })],
      brandHeld: [heldRow("h", { bsc: ["b2"] })],
      used: { bscPlatformValues: ["b3"] },
      embedded: false,
    });
    // b1 and b2 are named holds; b3 is held silently, so everything is held and nothing is new.
    expect(plan.kind).toBe("nothingNew");
    if (plan.kind !== "nothingNew") return;
    expect(plan.skipped.map((r) => r.key)).toEqual(["g"]);
    expect(plan.brandSkipped.map((r) => r.key)).toEqual(["h"]);

    const some = planVariantSync(one, {
      held: [heldRow("g", { bsc: ["b1"] })],
      brandHeld: [],
      used: { bscPlatformValues: ["b3"] },
      embedded: false,
    });
    expect(some.kind === "store" && some.items.map((i) => i.platformData.bsc)).toEqual(["b2"]);
    expect(some.kind === "store" && some.returnedIds).toEqual(returnedIdsFromFetch(one));
  });

  test("a held row the fetch did not return is not named", () => {
    const one = fetched({ bscOptions: [item("b1")] });
    const plan = planVariantSync(one, { ...none, held: [heldRow("g", { bsc: ["zzz"] })] });
    expect(plan.kind === "store" && plan.skipped).toEqual([]);
  });

  test("a name twin among the items opens Reconcile, not the store", () => {
    const one = fetched({ slOptions: [item("s1")], twinIds: { bsc: [], sportlots: ["s1"] } });
    expect(planVariantSync(one, none)).toEqual({ kind: "open", reason: "twins" });
    const hidden = planVariantSync(one, { ...none, used: { slPlatformValues: ["s1"] } });
    expect(hidden.kind).toBe("idle");
  });

  test("nothing came back and nothing failed goes idle, even with every side skipped", () => {
    expect(planVariantSync(fetched(), none)).toEqual({ kind: "idle" });
    expect(planVariantSync({ ...fetched(), skippedSides: ["bsc", "sportlots"] }, none)).toEqual({ kind: "idle" });
  });

  test("fetchSourceCount is the form's export, unchanged", () => {
    expect(variantForm.fetchSourceCount).toBe(fetchSourceCount);
    expect(fetchSourceCount({ bscOptions: [1], slOptions: [], checklist: { sections: [1] } })).toEqual({
      marketplaces: 1,
      checklist: true,
    });
  });
});

describe("VariantForm applies each plan kind as the branch it replaced did", () => {
  const doSync = between(VARIANT_FORM, "const doSync = async", "const handleReconciliationConfirm");

  test("the plan is made from the same inputs, after the fetch", () => {
    inOrder(doSync, ["await fetchRawOptions({", "planVariantSync(result, {"]);
    for (const input of ["held: groupedParallels", "brandHeld: brandHeldRows", "used: usedIdentifiers", "embedded,"]) {
      expect(doSync).toContain(input);
    }
  });

  test("blocked writes the message and stops; open opens on the fetch and clears the message", () => {
    expect(between(doSync, 'plan.kind === "blocked"', 'plan.kind === "open"')).toContain("setMessage(plan.message);");
    const open = between(doSync, 'plan.kind === "open"', 'plan.kind === "nothingNew"');
    inOrder(open, ["setReconciliationData(result);", "setShowReconciliation(true);", "setMessage(null);", "return;"]);
  });

  test("nothingNew names the held rows and says there is nothing new", () => {
    const branch = between(doSync, 'plan.kind === "nothingNew"', 'plan.kind === "idle"');
    inOrder(branch, [
      "setHeldSkipped(plan.skipped);",
      "setHeldTotal(plan.skipped.length);",
      "setBrandHeldSkipped(plan.brandSkipped);",
      "`No new ${variantsLabel.toLowerCase()} to add.`",
    ]);
  });

  test("idle clears the message and goes back to the column", () => {
    inOrder(between(doSync, 'plan.kind === "idle"', "const { items, skipped, brandSkipped } = plan;"), [
      "setMessage(null);",
      "onDone?.();",
    ]);
  });

  test("a store is replayed with the plan's items, sides and ids", () => {
    const store = between(doSync, "await storeReconciledUntilDone(", "const unlinkedRows");
    for (const arg of [
      'level: "insert"',
      "parentId: variantTypeId",
      "reconciledItems: items",
      "coveredSides: plan.coveredSides",
      "returnedIds: plan.returnedIds",
    ]) {
      expect(store).toContain(arg);
    }
  });

  test("the form no longer carries the decision it moved", () => {
    for (const gone of [
      "planSinglePlatformStore(",
      "storeItemsHitTwins(",
      "blockedMessageFromErrors(",
      "const checklistOpened",
      "type RawOptionsResult = {",
      "const toStoreItem",
    ]) {
      expect(VARIANT_FORM).not.toContain(gone);
    }
    expect(PLANNER).toContain("planSinglePlatformStore(result.errors, skippedSidesOf(result))");
    expect(PLANNER).toContain("storeItemsHitTwins(items, result.twinIds)");
  });

  test("the modal no longer carries its seed or its item builder", () => {
    expect(MODAL).not.toContain("const seed = useMemo(() => {");
    expect(MODAL).not.toContain("function sameKeys");
    expect(MODAL).toContain("seedReconciliation({");
    expect(MODAL).toContain("reconciledItemsOf(state, {");
  });
});

describe("the confirm drain", () => {
  const variantTypeId = "vt" as Id<"selectorOptions">;
  const insertTypeId = "it" as Id<"selectorOptions">;
  const joinId = "ins1" as Id<"selectorOptions">;
  const placement = { insertTypeId, inserts: [{ id: joinId, title: "Saved Insert" }] };
  const line = (
    value: string,
    over: Partial<ReconciledResult["items"][number]> = {},
  ): ReconciledResult["items"][number] => ({ value, platformData: { bsc: [value] }, ...over });
  const fetchSides = { covered: ["bsc", "sportlots"] as ("bsc" | "sportlots")[], returnedIds: { bsc: ["a"], sportlots: [] } };

  test("everything stays under this variant type when nothing is placed", () => {
    const plan = planReconcileConfirm(
      { items: [line("a", { identityOnly: true, checklistSectionKeys: ["k"] }), line("b")] },
      { variantTypeId, insertPlacement: undefined, ...fetchSides },
    );
    expect(plan.placed).toBeNull();
    expect(plan.placedCount).toBe(0);
    expect(plan.main.args).toEqual({
      level: "insert",
      parentId: variantTypeId,
      reconciledItems: plan.main.items,
      coveredSides: fetchSides.covered,
      returnedIds: fetchSides.returnedIds,
    });
    expect(plan.main.items[0]).toMatchObject({ identityOnly: true, checklistSectionKeys: ["k"] });
    expect("identityOnly" in plan.main.items[1]).toBe(false);
  });

  test("an absent fetch OMITS coveredSides and returnedIds, so the store unlinks nothing", () => {
    const plan = planReconcileConfirm(
      { items: [line("a")] },
      { variantTypeId, insertPlacement: undefined, covered: undefined, returnedIds: undefined },
    );
    expect("coveredSides" in plan.main.args).toBe(false);
    expect("returnedIds" in plan.main.args).toBe(false);
  });

  test("placed sets go to the Insert type with no unlink pass; joining keeps the saved title", () => {
    const plan = planReconcileConfirm(
      {
        items: [
          line("new", { placement: { kind: "newInsert" } }),
          line("join", { placement: { kind: "joinInsert", insertId: joinId } }),
          line("stay"),
        ],
      },
      { variantTypeId, insertPlacement: placement, ...fetchSides },
    );
    expect(plan.placedCount).toBe(2);
    expect(plan.placed?.args).toEqual({
      level: "insert",
      parentId: insertTypeId,
      reconciledItems: plan.placed?.items,
      bscAxisFrom: variantTypeId,
    });
    expect(plan.placed?.items[1]).toMatchObject({ existingId: joinId, value: "Saved Insert" });
    expect(plan.main.items.map((i) => i.value)).toEqual(["stay"]);
  });

  test("a placement the dialog should never have offered throws what the form threw", () => {
    expect(() =>
      planReconcileConfirm(
        { items: [line("x", { placement: { kind: "newInsert" } })] },
        { variantTypeId, insertPlacement: undefined, ...fetchSides },
      ),
    ).toThrow("placement without an Insert type");
    expect(() =>
      planReconcileConfirm(
        { items: [line("x", { placement: { kind: "joinInsert", insertId: "gone" as Id<"selectorOptions"> } })] },
        { variantTypeId, insertPlacement: placement, ...fetchSides },
      ),
    ).toThrow("placement into an insert that is gone");
  });

  test("the placed store drains first, then the main one; progress says the placed sets are committed", async () => {
    const plan = planReconcileConfirm(
      { items: [line("new", { placement: { kind: "newInsert" } }), line("stay")] },
      { variantTypeId, insertPlacement: placement, ...fetchSides },
    );
    const calls: ReconcileConfirmStoreArgs[] = [];
    const store = vi.fn(async (args: ReconcileConfirmStoreArgs) => {
      calls.push(args);
      return { optionsCount: args.reconciledItems.length };
    });
    const progress = { placedCommitted: false };
    const run = await runReconcileConfirm(store, plan, progress);
    expect(calls.map((c) => c.parentId)).toEqual([insertTypeId, variantTypeId]);
    expect(progress.placedCommitted).toBe(true);
    expect(run.kind === "done" && run.placedStoredCount).toBe(1);
  });

  test("an unfinished placed store stops there and the main one is never sent", async () => {
    const plan = planReconcileConfirm(
      { items: [line("new", { placement: { kind: "newInsert" } }), line("stay")] },
      { variantTypeId, insertPlacement: placement, ...fetchSides },
    );
    const store = vi.fn(async () => ({ hasMore: true, message: "Not all of them." }));
    const progress = { placedCommitted: false };
    const run = await runReconcileConfirm(store, plan, progress);
    expect(run).toEqual({ kind: "placedUnfinished", message: "Not all of them." });
    expect(progress.placedCommitted).toBe(false);
    expect(store.mock.calls.every(([a]) => a.parentId === insertTypeId)).toBe(true);
  });

  test("a throw in the main store leaves progress saying whether the placed sets were saved", async () => {
    const plan = planReconcileConfirm(
      { items: [line("new", { placement: { kind: "newInsert" } }), line("stay")] },
      { variantTypeId, insertPlacement: placement, ...fetchSides },
    );
    const store = vi.fn(async (args: ReconcileConfirmStoreArgs) => {
      if (args.parentId === variantTypeId) throw new Error("boom");
      return {};
    });
    const progress = { placedCommitted: false };
    await expect(runReconcileConfirm(store, plan, progress)).rejects.toThrow("boom");
    expect(progress.placedCommitted).toBe(true);
  });

  test("VariantForm plans inside the try, so a refused placement answers like any failed save", () => {
    const confirm = between(VARIANT_FORM, "const handleReconciliationConfirm", "const { stored, converged } = drained;");
    inOrder(confirm, [
      "try {",
      "planReconcileConfirm(result, {",
      "await runReconcileConfirm(storeReconciledOptions, confirmPlan, progress)",
      "} catch (error) {",
      'reportCaughtError(error, { feature: "variant-form", step: "reconcile-save" })',
      "progress.placedCommitted",
      "Some of these sets are saved. Press Save to finish the rest, or Cancel to close.",
      "Couldn't save these sets. Nothing was changed — press Save to try again, or Cancel to close.",
    ]);
    expect(confirm).toContain("covered,");
    expect(confirm).toContain("returnedIds,");
    expect(confirm).toContain('Some sets were not stored. Press Save to store the rest.');
  });
});

describe("the moved modules are the same objects at their old paths", () => {
  test("re-export stubs, not copies", () => {
    expect(sources.reconcileSources).toBe(sourcesMoved.reconcileSources);
    expect(sources.SOURCE_KEYS).toBe(sourcesMoved.SOURCE_KEYS);
    expect(heldElsewhere.heldRowsReturnedBy).toBe(heldElsewhereMoved.heldRowsReturnedBy);
    expect(drain.storeReconciledUntilDone).toBe(drainMoved.storeReconciledUntilDone);
    expect(clashes.readyTitleClashes).toBe(clashesMoved.readyTitleClashes);
  });
});
