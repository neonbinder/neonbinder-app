import { useCallback, useEffect, useRef, useState } from "react";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import type { TidyRunProgress } from "@/components/SetSelector/tidy/TidyUpWalk";
import type { TidyWalkUrl } from "@/components/SetSelector/tidy/useTidyWalkUrl";

/**
 * NEO-681 (Jason, 2026-11-28): "the Tidy Up button should be pink. We should
 * also provide a Tidy Up All button that gathers all cards into one dialog."
 * Answer: one dialog that walks each tidy row's cards row after row, each row
 * in the unchanged production walk.
 *
 * The run lives in the URL: `row=<the row being walked>&tidy=...&tidyAll=1`.
 * `tidyAll` is a flag only (it never reaches a Convex argument); a refresh or a
 * pasted link reopens the same run. The next row is the first row AFTER the
 * current one, in ledger order, that is `tidy` right now (read live); none
 * closes the run. Forward only.
 */

/** The query-string flag that makes the open walk a run over every tidy row. */
export const TIDY_ALL_PARAM = "tidyAll";
/** Where the Tidy Up All button sits in the ledger's `actionRefs`; no job id looks like this. */
export const TIDY_ALL_KEY = "tidy-all";

/** The row a run is on, as the step knows it: the ledger's key and whether it is tidy now. */
export interface TidyAllRow {
  id: string;
  tidy: boolean;
  /**
   * Cards still needing tidy on this row, read live. NEO-811: counted the way the row's walk
   * counts (every card it would open, pink and blue), so the run's total holds when the row
   * opens. Omitted: 0.
   */
  count?: number;
}

/** The first tidy row after `currentId` in ledger order; null when there is none (or `currentId` is unknown). */
export function nextTidyRowId(rows: readonly TidyAllRow[], currentId: string | null): string | null {
  const at = currentId === null ? -1 : rows.findIndex((row) => row.id === currentId);
  if (at < 0) return null;
  return rows.slice(at + 1).find((row) => row.tidy)?.id ?? null;
}

/**
 * A target that is not in the document. While a run moves from one row to the
 * next, the row that is going away asks for focus back in the next frame
 * (`TidyUpWalk`'s unmount); `document.contains` is false for this, so the old
 * row's request lands nowhere and cannot take focus from the next row's dialog.
 */
let nowhere: HTMLElement | null = null;
export function nowhereToFocus(): HTMLElement {
  nowhere ??= document.createElement("span");
  return nowhere;
}

/**
 * The run's wiring, shared by the wizard and its demo.
 *
 * `run` is what the dialog's bar needs (Jason, 2026-11-28: the bar "should include all
 * cards that need to be tidy'd up"): the cards the run's other rows finished, which each
 * row reports as it ends (kept per row, so a row walked again is never counted twice), and the cards still needing tidy in the rows after the open
 * one, read live from the ledger. It lives in memory for the run; a refresh starts it
 * again from the cards still waiting.
 *
 * NEO-811 (Jason, 2026-12-13): the bar's `total` is fixed for the run and only filled
 * ("reasonably accurate and ever increasing"). Each row's `count` must be counted the way
 * its walk counts (`walkOrder`), or the total moves when that row opens; the rows lift
 * `total` only when what they measure outgrows it.
 *
 * `rowId` is the id of the row being walked (`row=`) and `rows` are the ledger's
 * rows in order. `switching()` is true from the moment a row ends until the
 * ending row's focus hand-back has run; a step's focus-restore target answers
 * `nowhereToFocus()` while it is.
 */
export function useTidyAll({
  walk,
  params,
  rowId,
  rows,
}: {
  walk: Pick<TidyWalkUrl, "location" | "open" | "restart" | "close">;
  params: URLSearchParams;
  rowId: string | null;
  rows: readonly TidyAllRow[];
}) {
  const active = walk.location.kind !== "closed" && params.get(TIDY_ALL_PARAM) === "1";
  const switchingRef = useRef(false);
  // The cards each row cleared, by row id (never a running total): a row that is walked
  // again (Back from the next row's first card) reports its whole sitting when it ends, and
  // that overwrites its old entry, so no card is counted twice.
  const [clearedByRow, setClearedByRow] = useState<Readonly<Record<string, number>>>({});
  // NEO-811: the bar's total for the run, lifted by the rows (`raiseTotal`), never lowered.
  const [total, setTotal] = useState(0);
  const raiseTotal = useCallback((to: number) => setTotal((held) => (to > held ? to : held)), []);

  /** Open the run on `firstRowId`: one history entry, as opening a single row's walk. */
  const start = useCallback(
    (firstRowId: string) => {
      switchingRef.current = false;
      setClearedByRow({});
      setTotal(0);
      const next = new URLSearchParams(liveSearchParams(params));
      next.set("row", firstRowId);
      next.set(TIDY_ALL_PARAM, "1");
      noteSearchWrite(next);
      walk.open();
    },
    [params, walk],
  );

  // What a row's end calls reads the latest rows, so it can stay one stable function.
  const latest = useRef({ walk, rowId, rows });
  useEffect(() => {
    latest.current = { walk, rowId, rows };
  });
  const onFinished = useCallback((cleared: number = 0) => {
    const { walk: w, rowId: current, rows: ledger } = latest.current;
    if (current !== null) {
      const count = Number.isFinite(cleared) ? cleared : 0;
      setClearedByRow((byRow) => ({ ...byRow, [current]: count }));
    }
    const next = nextTidyRowId(ledger, current);
    if (!next) {
      w.close();
      return;
    }
    switchingRef.current = true;
    w.restart((p) => p.set("row", next));
  }, []);

  // The row has changed, so the old row's hand-back is already queued for the next
  // frame; let it run (and land nowhere) before the real target answers again.
  useEffect(() => {
    if (!switchingRef.current) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        switchingRef.current = false;
      }),
    );
  }, [rowId]);

  const switching = useCallback(() => switchingRef.current, []);

  let run: TidyRunProgress | undefined;
  if (active) {
    const at = rowId === null ? -1 : rows.findIndex((row) => row.id === rowId);
    // Done before the open row = what every OTHER row cleared; the open row's own passed
    // cards are the walk's to add (so Back across rows holds the percent).
    const before = Object.entries(clearedByRow).reduce((sum, [id, count]) => (id === rowId ? sum : sum + count), 0);
    run = {
      before,
      own: rowId === null ? 0 : (clearedByRow[rowId] ?? 0),
      here: at >= 0 ? (rows[at].count ?? 0) : 0,
      after: at < 0 ? 0 : rows.slice(at + 1).reduce((sum, row) => sum + (row.tidy ? (row.count ?? 0) : 0), 0),
      total,
      raiseTotal,
    };
  }
  return { active, start, onFinished, switching, run };
}
