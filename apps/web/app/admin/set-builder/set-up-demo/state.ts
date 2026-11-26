import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  INITIAL_GROUPING,
  ROWS,
  ROW_ATTRS,
  ROW_BY_ID,
  SET_ATTRS,
  type AttrKey,
  type AttrValue,
  type AttrValues,
  type VariantRow,
} from "./fixture";

/**
 * NEO-681 — the demo's whole state, in one hook.
 *
 * The wizard is a view over the set, so every "done" below is derived from
 * this data: a section is mapped because the fixture row has its sets, a
 * parallel is placed because it has a parent, a build line is done because
 * its status says so. Only the step the operator is looking at lives in the
 * URL (`?step=`), so Back walks the steps one at a time.
 */

export type RowStatus = "queued" | "building" | "done" | "held" | "needs-matching" | "failed";

export const STEP_KEYS = [
  "checklist",
  "fetch",
  "variant-types",
  "group-parallels",
  "attributes",
  "review",
  "build",
  "needs-you",
] as const;
export type StepKey = (typeof STEP_KEYS)[number];

export function isStepKey(value: string | null): value is StepKey {
  return value !== null && (STEP_KEYS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Attributes: set, then the row's parent, then the row
// ---------------------------------------------------------------------------

export type AttrSource = "set" | "own" | { from: string };

export interface ResolvedAttr {
  value: AttrValue;
  source: AttrSource;
}

export type AttrOverrides = Record<string, AttrValues>;

/** The value a row shows for one attribute, and where it comes from. */
export function resolveAttr(
  rowId: string | "set",
  key: AttrKey,
  overrides: AttrOverrides,
  grouping: Record<string, string | null>,
): ResolvedAttr {
  const setValue = overrides.set?.[key] ?? SET_ATTRS[key] ?? "";
  if (rowId === "set") return { value: setValue, source: "set" };
  const own = overrides[rowId]?.[key];
  if (own !== undefined) return { value: own, source: "own" };
  const row = ROW_BY_ID.get(rowId);
  const parentId = row?.kind === "insertParallel" ? grouping[rowId] ?? undefined : row?.parentId;
  if (parentId) {
    const up = resolveAttr(parentId, key, overrides, grouping);
    return up.source === "set" ? up : { value: up.value, source: { from: parentId } };
  }
  return { value: setValue, source: "set" };
}

/** How many attributes a row stores itself. */
export function overrideCount(rowId: string, overrides: AttrOverrides): number {
  return Object.keys(overrides[rowId] ?? {}).length;
}

/** The row's attributes as a short line for the review table. */
export function attrSummary(
  rowId: string,
  overrides: AttrOverrides,
  grouping: Record<string, string | null>,
): string {
  const bits: string[] = [];
  const get = (key: AttrKey) => resolveAttr(rowId, key, overrides, grouping).value;
  const prefix = get("prefix");
  if (prefix) bits.push(`Prefix ${prefix}`);
  const auto = get("autographed");
  if (typeof auto === "string" && auto !== "None") {
    bits.push(`Autograph ${String(get("autographFormat") || auto).toLowerCase()}`);
  }
  const sp = get("shortPrint");
  if (typeof sp === "string" && sp !== "" && sp !== "None") bits.push(sp);
  if (get("prospect")) bits.push("Prospect");
  if (get("relic")) bits.push("Relic");
  return bits.length > 0 ? bits.join(", ") : "Set defaults";
}

// ---------------------------------------------------------------------------
// The build run
// ---------------------------------------------------------------------------

interface RunState {
  started: boolean;
  status: Record<string, RowStatus>;
  pinks: Record<string, number>;
  tidied: boolean;
}

type RunAction =
  | { type: "start" }
  | { type: "set"; id: string; status: RowStatus; pinks?: number }
  | { type: "tidy" };

const INITIAL_RUN: RunState = { started: false, status: {}, pinks: {}, tidied: false };

function runReducer(state: RunState, action: RunAction): RunState {
  switch (action.type) {
    case "start":
      return {
        ...INITIAL_RUN,
        started: true,
        status: Object.fromEntries(ROWS.map((r) => [r.id, "queued" as RowStatus])),
        pinks: Object.fromEntries(ROWS.map((r) => [r.id, 0])),
      };
    case "set":
      return {
        ...state,
        status: { ...state.status, [action.id]: action.status },
        pinks: action.pinks === undefined ? state.pinks : { ...state.pinks, [action.id]: action.pinks },
      };
    case "tidy":
      return {
        ...state,
        tidied: true,
        pinks: Object.fromEntries(Object.keys(state.pinks).map((id) => [id, 0])),
      };
  }
}

/** The non-parallel rows build in this order, with the times the demo gives each. */
const SCRIPT: ReadonlyArray<{ id: string; at: number; to: RowStatus }> = [
  { id: "base", at: 500, to: "building" },
  { id: "base", at: 1800, to: "needs-matching" },
  { id: "prospects", at: 1900, to: "building" },
  { id: "prospects", at: 3000, to: "done" },
  { id: "autos", at: 3100, to: "building" },
  { id: "autos", at: 4100, to: "done" },
  { id: "spotlights", at: 4200, to: "building" },
  { id: "spotlights", at: 5000, to: "done" },
  { id: "pitch", at: 5100, to: "building" },
  { id: "pitch", at: 6000, to: "failed" },
  { id: "scouts", at: 6100, to: "building" },
  { id: "scouts", at: 7000, to: "needs-matching" },
];

/**
 * The one BuySportsCards fetch. Every number after it (Variant types, the
 * Reconcile dialogs, Review and go, the build, Match Cards) reads what this
 * pass stored; nothing downstream fetches again. A failed variant type is
 * retried here, and only that one.
 */
export type FetchStatus = "waiting" | "fetching" | "fetched" | "failed";

export interface FetchState {
  started: boolean;
  status: Record<string, FetchStatus>;
  /** When the whole pass finished, as a clock time ("7:42 PM"). Empty until then. */
  passAt: string;
}

const NO_FETCH: FetchState = { started: false, status: {}, passAt: "" };

/** The variant type that fails its first fetch, so Retry has something to do. */
const FETCH_FAILS = "blue";

function clock(): string {
  return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** What a parallel line reads while it waits on its parent. */
export type HeldReason = { parent: VariantRow; why: "matching" | "pinks"; pinks: number };

export interface SetUp {
  fetch: FetchState;
  startFetch: () => void;
  retryFetch: (id: string) => void;
  fetchedAll: boolean;
  /** The clock time of the one fetch, or "" before it is done. */
  fetchTime: string;
  grouping: Record<string, string | null>;
  setGrouping: (id: string, parent: string | null) => void;
  attrs: AttrOverrides;
  setAttr: (rowId: string, key: AttrKey, value: AttrValue | null) => void;
  reconciled: boolean;
  markReconciled: () => void;
  attributesSeen: boolean;
  markAttributesSeen: () => void;
  run: RunState;
  displayStatus: (id: string) => RowStatus;
  heldReason: (id: string) => HeldReason | null;
  go: () => void;
  retry: (id: string) => void;
  confirmMatch: (id: string) => void;
  tidyUp: () => void;
  blockers: Array<{ rowId: string; text: string; step: StepKey }>;
  doneCount: number;
  pinkTotal: number;
  parked: string[];
  matchesLeft: string[];
  tidyReady: boolean;
  needsYouCount: number;
  buildFinished: boolean;
}

export function useSetUp(): SetUp {
  const [grouping, setGroupingState] = useState<Record<string, string | null>>({ ...INITIAL_GROUPING });
  const [attrs, setAttrs] = useState<AttrOverrides>(() => ({ ...ROW_ATTRS }));
  const [reconciled, setReconciled] = useState(false);
  const [attributesSeen, setAttributesSeen] = useState(false);
  const [run, dispatch] = useReducer(runReducer, INITIAL_RUN);
  const [fetchState, setFetchState] = useState<FetchState>(NO_FETCH);
  const timers = useRef<number[]>([]);
  const scheduled = useRef<Set<string>>(new Set());

  const later = useCallback((ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  useEffect(() => {
    const live = timers.current;
    return () => live.forEach((t) => window.clearTimeout(t));
  }, []);

  const setGrouping = useCallback((id: string, parent: string | null) => {
    setGroupingState((prev) => ({ ...prev, [id]: parent }));
  }, []);

  const setAttr = useCallback((rowId: string, key: AttrKey, value: AttrValue | null) => {
    setAttrs((prev) => {
      const row = { ...(prev[rowId] ?? {}) };
      if (value === null) delete row[key];
      else row[key] = value;
      return { ...prev, [rowId]: row };
    });
  }, []);

  const setFetchRow = useCallback((id: string, status: FetchStatus) => {
    setFetchState((prev) => ({ ...prev, status: { ...prev.status, [id]: status } }));
  }, []);

  const startFetch = useCallback(() => {
    setFetchState({
      started: true,
      status: Object.fromEntries(ROWS.map((r) => [r.id, "waiting" as FetchStatus])),
      passAt: "",
    });
    ROWS.forEach((row, i) => {
      later(250 + i * 300, () => setFetchRow(row.id, "fetching"));
      later(250 + i * 300 + 260, () => setFetchRow(row.id, row.id === FETCH_FAILS ? "failed" : "fetched"));
    });
    later(250 + ROWS.length * 300 + 300, () => setFetchState((prev) => ({ ...prev, passAt: clock() })));
  }, [later, setFetchRow]);

  const retryFetch = useCallback(
    (id: string) => {
      setFetchRow(id, "fetching");
      later(900, () => setFetchRow(id, "fetched"));
    },
    [later, setFetchRow],
  );

  const finishRow = useCallback(
    (id: string) => {
      dispatch({ type: "set", id, status: "done", pinks: ROW_BY_ID.get(id)?.pinks ?? 0 });
    },
    [],
  );

  const go = useCallback(() => {
    dispatch({ type: "start" });
    scheduled.current = new Set();
    for (const step of SCRIPT) {
      later(step.at, () => {
        if (step.to === "done") finishRow(step.id);
        else dispatch({ type: "set", id: step.id, status: step.to });
      });
    }
  }, [finishRow, later]);

  const retry = useCallback(
    (id: string) => {
      dispatch({ type: "set", id, status: "building" });
      later(1400, () => finishRow(id));
    },
    [finishRow, later],
  );

  const confirmMatch = useCallback(
    (id: string) => {
      dispatch({ type: "set", id, status: "building" });
      later(1500, () => finishRow(id));
    },
    [finishRow, later],
  );

  const markReconciled = useCallback(() => setReconciled(true), []);
  const markAttributesSeen = useCallback(() => setAttributesSeen(true), []);

  const tidyUp = useCallback(() => dispatch({ type: "tidy" }), []);

  // A parallel starts on its own once its parent is built and has no pink
  // cards left. Each one is staggered so the release reads as a run.
  useEffect(() => {
    if (!run.started) return;
    let n = 0;
    for (const row of ROWS) {
      if (!row.parentId) continue;
      if (run.status[row.id] !== "queued" || scheduled.current.has(row.id)) continue;
      const parentId = row.kind === "insertParallel" ? grouping[row.id] : row.parentId;
      if (!parentId) continue;
      if (run.status[parentId] === "done" && (run.pinks[parentId] ?? 0) === 0) {
        scheduled.current.add(row.id);
        const id = row.id;
        later(300 + n * 450, () => dispatch({ type: "set", id, status: "building" }));
        later(300 + n * 450 + 1100, () => finishRow(id));
        n += 1;
      }
    }
  }, [run.started, run.status, run.pinks, grouping, later, finishRow]);

  const parentOf = useCallback(
    (row: VariantRow): VariantRow | null => {
      const id = row.kind === "insertParallel" ? grouping[row.id] : row.parentId;
      return id ? ROW_BY_ID.get(id) ?? null : null;
    },
    [grouping],
  );

  const displayStatus = useCallback(
    (id: string): RowStatus => {
      const stored = run.status[id] ?? "queued";
      const row = ROW_BY_ID.get(id);
      if (stored !== "queued" || !row || !row.parentId) return stored;
      const parent = parentOf(row);
      if (!parent) return "queued";
      const parentStatus = run.status[parent.id];
      if (parentStatus === "needs-matching") return "held";
      if (parentStatus === "done" && (run.pinks[parent.id] ?? 0) > 0) return "held";
      return "queued";
    },
    [run.status, run.pinks, parentOf],
  );

  const heldReason = useCallback(
    (id: string): HeldReason | null => {
      const row = ROW_BY_ID.get(id);
      if (!row) return null;
      const parent = parentOf(row);
      if (!parent) return null;
      if (run.status[parent.id] === "needs-matching") return { parent, why: "matching", pinks: 0 };
      return { parent, why: "pinks", pinks: run.pinks[parent.id] ?? 0 };
    },
    [parentOf, run.status, run.pinks],
  );

  const blockers = useMemo(() => {
    const found: SetUp["blockers"] = [];
    for (const row of ROWS) {
      const fetched = fetchState.status[row.id];
      if (fetched !== "fetched") {
        found.push({
          rowId: row.id,
          text: fetched === "failed" ? "The BSC fetch failed for this one" : "Not fetched from BSC yet",
          step: "fetch",
        });
      }
      if (row.kind === "insertParallel" && !grouping[row.id]) {
        found.push({
          rowId: row.id,
          text: "Not grouped under an insert yet",
          step: "group-parallels",
        });
      }
    }
    return found;
  }, [grouping, fetchState.status]);

  const fetchedAll = ROWS.every((r) => fetchState.status[r.id] === "fetched");
  const fetchTime = fetchedAll ? fetchState.passAt : "";

  const status = (id: string) => run.status[id] ?? "queued";
  const doneCount = ROWS.filter((r) => status(r.id) === "done").length;
  const pinkTotal = ROWS.reduce((sum, r) => sum + (status(r.id) === "done" ? run.pinks[r.id] ?? 0 : 0), 0);
  const parked = ROWS.filter((r) => r.parks).map((r) => r.id);
  const matchesLeft = parked.filter((id) => status(id) === "needs-matching");
  const baseBuilt = ROWS.filter((r) => !r.parentId);
  const tidyReady =
    run.started &&
    matchesLeft.length === 0 &&
    baseBuilt.every((r) => !["queued", "building"].includes(status(r.id)));
  const needsYouCount = matchesLeft.length + (pinkTotal > 0 ? 1 : 0);
  const buildFinished = run.started && doneCount === ROWS.length;

  return {
    fetch: fetchState,
    startFetch,
    retryFetch,
    fetchedAll,
    fetchTime,
    grouping,
    setGrouping,
    attrs,
    setAttr,
    reconciled,
    markReconciled,
    attributesSeen,
    markAttributesSeen,
    run,
    displayStatus,
    heldReason,
    go,
    retry,
    confirmMatch,
    tidyUp,
    blockers,
    doneCount,
    pinkTotal,
    parked,
    matchesLeft,
    tidyReady,
    needsYouCount,
    buildFinished,
  };
}
