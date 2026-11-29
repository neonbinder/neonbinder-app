import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BUILD_ROWS,
  INSERT_SIDE_ROWS,
  PARALLEL_SIDE_ROWS,
  ROWS,
  ROW_BY_ID,
  type VariantRow,
} from "./fixture";

/**
 * NEO-681 — the Set Up wizard's own state (v2).
 *
 * Only the step the admin is looking at lives in the URL (`?step=`), so Back
 * walks the steps one at a time. Everything below is session state, mirrored
 * to sessionStorage so a refresh keeps the progress:
 *
 *  - which steps the admin has moved past,
 *  - the one fetch from each marketplace (a status per inserts-or-parallels
 *    row and side),
 *  - the build run (a status per row).
 *
 * The data the real components edit (names, features, parents) is not here: it
 * lives in the fake Convex store (`demo-store.ts`), so the Attributes grid and
 * the Attributes panel always agree.
 */

export const STEPS = [
  { key: "checklist", label: "Checklist" },
  { key: "fetch", label: "Fetch from marketplaces" },
  { key: "base", label: "Map Base" },
  { key: "inserts", label: "Reconcile inserts" },
  { key: "parallels", label: "Reconcile parallels" },
  { key: "group", label: "Group Parallels" },
  { key: "attributes", label: "Attributes" },
  { key: "build", label: "Build" },
] as const;

export type StepKey = (typeof STEPS)[number]["key"];

export const STEP_KEYS: readonly StepKey[] = STEPS.map((s) => s.key);

export function isStepKey(value: string | null): value is StepKey {
  return value !== null && (STEP_KEYS as readonly string[]).includes(value);
}

export function stepLabel(key: StepKey): string {
  return STEPS.find((s) => s.key === key)!.label;
}

/** A Reconcile dialog with every row already paired on both sides has nothing for the admin to do. */
export function nothingToReconcile(which: "inserts" | "parallels"): boolean {
  const rows = which === "inserts" ? INSERT_SIDE_ROWS : PARALLEL_SIDE_ROWS;
  return rows.every((r) => r.bsc && r.sl);
}

/** The steps that are skipped over, and what the rail says about them. */
export function skippedSteps(): Partial<Record<StepKey, string>> {
  const out: Partial<Record<StepKey, string>> = {};
  if (nothingToReconcile("inserts")) out.inserts = "Nothing to reconcile";
  if (nothingToReconcile("parallels")) out.parallels = "Nothing to reconcile";
  return out;
}

/** The next step Next goes to, past any skipped one; null at the end. */
export function stepAfter(key: StepKey): StepKey | null {
  const skipped = skippedSteps();
  for (let i = STEP_KEYS.indexOf(key) + 1; i < STEP_KEYS.length; i += 1) {
    if (!skipped[STEP_KEYS[i]]) return STEP_KEYS[i];
  }
  return null;
}

/** The step Back goes to, past any skipped one; null at the start. */
export function stepBefore(key: StepKey): StepKey | null {
  const skipped = skippedSteps();
  for (let i = STEP_KEYS.indexOf(key) - 1; i >= 0; i -= 1) {
    if (!skipped[STEP_KEYS[i]]) return STEP_KEYS[i];
  }
  return null;
}

// ---------------------------------------------------------------------------
// The fetch: once from each marketplace
// ---------------------------------------------------------------------------

export type Side = "bsc" | "sl";
export type FetchStatus = "waiting" | "fetching" | "fetched" | "failed" | "skipped";

export interface FetchState {
  started: boolean;
  /** `${rowId}:${side}` */
  status: Record<string, FetchStatus>;
  /** Rows whose BuySportsCards line has already failed once (so Retry works the second time). */
  failedOnce: string[];
}

export const fetchKey = (rowId: string, side: Side) => `${rowId}:${side}`;

const NO_FETCH: FetchState = { started: false, status: {}, failedOnce: [] };

function initialFetchStatus(): Record<string, FetchStatus> {
  const out: Record<string, FetchStatus> = {};
  for (const row of ROWS) {
    out[fetchKey(row.id, "bsc")] = row.bsc ? "waiting" : "skipped";
    out[fetchKey(row.id, "sl")] = row.sl ? "waiting" : "skipped";
  }
  return out;
}

const FETCH_STEP_MS = 230;

// ---------------------------------------------------------------------------
// The build: one run, one status per row
// ---------------------------------------------------------------------------

export type RunStatus = "queued" | "building" | "built" | "matching" | "failed" | "skipped";

export interface RunState {
  started: boolean;
  status: Record<string, RunStatus>;
  /** Rows whose Match Cards has been confirmed. */
  matched: string[];
  /** Rows that have had their one failed attempt. */
  failedOnce: string[];
}

const NO_RUN: RunState = { started: false, status: {}, matched: [], failedOnce: [] };

const BUILD_MS = 850;
const START_GAP_MS = 260;
const MAX_BUILDING = 2;

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

const STORAGE_KEY = "nb.setUpDemo.wizard.v2";

interface Saved {
  done: StepKey[];
  fetch: FetchState;
  run: RunState;
  passAt: string;
}

function load(): Saved | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Saved;
    // Anything that was in flight when the page went away starts over.
    for (const [key, value] of Object.entries(saved.fetch.status)) {
      if (value === "fetching") saved.fetch.status[key] = "waiting";
    }
    for (const [key, value] of Object.entries(saved.run.status)) {
      if (value === "building") saved.run.status[key] = "queued";
    }
    return saved;
  } catch {
    return null;
  }
}

export function forgetWizard() {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing to forget
  }
}

function clock(): string {
  return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

export interface SetUp {
  done: ReadonlySet<StepKey>;
  markDone: (key: StepKey) => void;

  fetch: FetchState;
  startFetch: () => void;
  retryFetch: (rowId: string, side: Side) => void;
  fetchRunning: boolean;
  fetchFailed: number;
  fetchedAll: boolean;

  run: RunState;
  startBuild: () => void;
  confirmMatch: (rowId: string) => void;
  retryRow: (rowId: string) => void;
  skipRow: (rowId: string) => void;
  tidyCount: (rowId: string) => number;
  displayStatus: (rowId: string) => RowDisplay;
}

export interface LiveReads {
  /** Cards a row still has for Tidy Up. */
  tidyCount: (rowId: string) => number;
  /** The row a parallel is built from now (its Base or its insert), or null. */
  parentOf: (rowId: string) => string | null;
}

export type RowDisplay = "queued" | "building" | "done" | "held" | "matching" | "tidy" | "failed" | "skipped";

export function useSetUp(storeVersion: number, reads: LiveReads): SetUp {
  const [saved] = useState(load);
  const [done, setDone] = useState<ReadonlySet<StepKey>>(() => new Set(saved?.done ?? []));
  const [fetchState, setFetchState] = useState<FetchState>(saved?.fetch ?? NO_FETCH);
  const [passAt, setPassAt] = useState(saved?.passAt ?? "");
  const [run, setRun] = useState<RunState>(saved?.run ?? NO_RUN);
  const live = useRef<LiveReads>(reads);
  useEffect(() => {
    live.current = reads;
  }, [reads]);

  useEffect(() => {
    try {
      const data: Saved = { done: [...done], fetch: fetchState, run, passAt };
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // The demo just forgets on refresh.
    }
  }, [done, fetchState, run, passAt]);

  const markDone = useCallback((key: StepKey) => {
    setDone((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
  }, []);

  // ---- fetch ---------------------------------------------------------------
  const startFetch = useCallback(() => {
    setFetchState((prev) =>
      prev.started ? prev : { started: true, status: initialFetchStatus(), failedOnce: [] },
    );
  }, []);

  // Each row's two sides are fetched together, one row after another.
  useEffect(() => {
    if (!fetchState.started) return;
    const entries = Object.entries(fetchState.status);
    if (entries.some(([, s]) => s === "fetching")) return;
    const nextRow = ROWS.find((r) =>
      (["bsc", "sl"] as const).some((side) => fetchState.status[fetchKey(r.id, side)] === "waiting"),
    );
    if (!nextRow) return;
    const timer = window.setTimeout(() => {
      setFetchState((prev) => {
        const status = { ...prev.status };
        for (const side of ["bsc", "sl"] as const) {
          if (status[fetchKey(nextRow.id, side)] === "waiting") status[fetchKey(nextRow.id, side)] = "fetching";
        }
        return { ...prev, status };
      });
    }, FETCH_STEP_MS / 2);
    return () => window.clearTimeout(timer);
  }, [fetchState]);

  useEffect(() => {
    if (!fetchState.started) return;
    const fetching = Object.entries(fetchState.status).filter(([, s]) => s === "fetching");
    if (fetching.length === 0) return;
    const timer = window.setTimeout(() => {
      setFetchState((prev) => {
        const status = { ...prev.status };
        const failedOnce = [...prev.failedOnce];
        for (const [key, value] of Object.entries(status)) {
          if (value !== "fetching") continue;
          const rowId = key.split(":")[0];
          const side = key.split(":")[1] as Side;
          const row = ROW_BY_ID.get(rowId)!;
          if (side === "bsc" && row.bscFailsOnce && !failedOnce.includes(rowId)) {
            failedOnce.push(rowId);
            status[key] = "failed";
          } else {
            status[key] = "fetched";
          }
        }
        return { ...prev, status, failedOnce };
      });
    }, FETCH_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [fetchState]);

  const fetchRunning =
    fetchState.started && Object.values(fetchState.status).some((s) => s === "waiting" || s === "fetching");
  const fetchFailed = Object.values(fetchState.status).filter((s) => s === "failed").length;
  const fetchedAll =
    fetchState.started && Object.values(fetchState.status).every((s) => s === "fetched" || s === "skipped");

  useEffect(() => {
    if (fetchState.started && !fetchRunning && !passAt) setPassAt(clock());
  }, [fetchState.started, fetchRunning, passAt]);

  const retryFetch = useCallback((rowId: string, side: Side) => {
    setFetchState((prev) => ({
      ...prev,
      status: { ...prev.status, [fetchKey(rowId, side)]: "fetching" },
    }));
  }, []);

  // ---- build ---------------------------------------------------------------
  const startBuild = useCallback(() => {
    setRun((prev) =>
      prev.started
        ? prev
        : {
            started: true,
            status: Object.fromEntries(BUILD_ROWS.map((r) => [r.id, "queued" as RunStatus])),
            matched: [],
            failedOnce: [],
          },
    );
  }, []);

  const tidyCount = useCallback((rowId: string) => live.current.tidyCount(rowId), []);

  const parentOf = useCallback((row: VariantRow): VariantRow | null => {
    const id = live.current.parentOf(row.id);
    return id ? ROW_BY_ID.get(id) ?? null : null;
  }, []);

  const parentReady = useCallback(
    (row: VariantRow, status: Record<string, RunStatus>): boolean => {
      const parent = parentOf(row);
      if (!parent) return true;
      return status[parent.id] === "built" && live.current.tidyCount(parent.id) === 0;
    },
    [parentOf],
  );

  // Rows start themselves: a top-level row in order, a parallel once its
  // parent is matched and tidied, never more than two at once.
  useEffect(() => {
    if (!run.started) return;
    const building = BUILD_ROWS.filter((r) => run.status[r.id] === "building");
    if (building.length >= MAX_BUILDING) return;
    const next = BUILD_ROWS.find(
      (r) => run.status[r.id] === "queued" && parentReady(r, run.status),
    );
    if (!next) return;
    const timer = window.setTimeout(() => {
      setRun((prev) =>
        prev.status[next.id] === "queued" ? { ...prev, status: { ...prev.status, [next.id]: "building" } } : prev,
      );
    }, START_GAP_MS);
    return () => window.clearTimeout(timer);
  }, [run, parentReady, storeVersion]);

  useEffect(() => {
    if (!run.started) return;
    const building = BUILD_ROWS.filter((r) => run.status[r.id] === "building");
    if (building.length === 0) return;
    const timers = building.map((row, i) =>
      window.setTimeout(() => {
        setRun((prev) => {
          if (prev.status[row.id] !== "building") return prev;
          if (row.failsOnce && !prev.failedOnce.includes(row.id)) {
            return {
              ...prev,
              status: { ...prev.status, [row.id]: "failed" },
              failedOnce: [...prev.failedOnce, row.id],
            };
          }
          if (row.matchCards && !prev.matched.includes(row.id)) {
            return { ...prev, status: { ...prev.status, [row.id]: "matching" } };
          }
          return { ...prev, status: { ...prev.status, [row.id]: "built" } };
        });
      }, BUILD_MS + i * 120),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [run]);

  const confirmMatch = useCallback((rowId: string) => {
    setRun((prev) => ({
      ...prev,
      status: { ...prev.status, [rowId]: "building" },
      matched: prev.matched.includes(rowId) ? prev.matched : [...prev.matched, rowId],
    }));
  }, []);

  const retryRow = useCallback((rowId: string) => {
    setRun((prev) => ({ ...prev, status: { ...prev.status, [rowId]: "building" } }));
  }, []);

  // Skip: the failed row is set aside, and the parallels that cannot build without
  // it (queued or failed, down the chain) go with it, as `setUp.skip` does.
  const skipRow = useCallback(
    (rowId: string) => {
      setRun((prev) => {
        if (prev.status[rowId] !== "failed") return prev;
        const status = { ...prev.status, [rowId]: "skipped" as RunStatus };
        let grew = true;
        while (grew) {
          grew = false;
          for (const row of BUILD_ROWS) {
            const source = live.current.parentOf(row.id);
            if (!source || status[source] !== "skipped") continue;
            if (status[row.id] !== "queued" && status[row.id] !== "failed") continue;
            status[row.id] = "skipped";
            grew = true;
          }
        }
        return { ...prev, status };
      });
    },
    [],
  );

  const displayStatus = useCallback(
    (rowId: string): RowDisplay => {
      const stored = run.status[rowId] ?? "queued";
      if (stored === "built") return live.current.tidyCount(rowId) > 0 ? "tidy" : "done";
      if (stored === "queued") {
        const row = ROW_BY_ID.get(rowId)!;
        return parentReady(row, run.status) ? "queued" : "held";
      }
      return stored;
    },
    // The store's version re-reads the live tidy counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run.status, parentReady, storeVersion],
  );

  return useMemo(
    () => ({
      done,
      markDone,
      fetch: fetchState,
      startFetch,
      retryFetch,
      fetchRunning,
      fetchFailed,
      fetchedAll,
      run,
      startBuild,
      confirmMatch,
      retryRow,
      skipRow,
      tidyCount,
      displayStatus,
    }),
    [
      done,
      markDone,
      fetchState,
      startFetch,
      retryFetch,
      fetchRunning,
      fetchFailed,
      fetchedAll,
      run,
      startBuild,
      confirmMatch,
      retryRow,
      skipRow,
      tidyCount,
      displayStatus,
    ],
  );
}
