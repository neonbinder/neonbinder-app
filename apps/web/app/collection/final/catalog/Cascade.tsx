import { useEffect, useRef, useState } from "react";
import StaticColumn, { DRILL_ROW_ATTR } from "../../prototypes/p1/StaticColumn";
import { COLUMN_CARD, COLUMN_WIDTH, SELECTED } from "../../prototypes/p1/ui";
import type { ColumnItem } from "../../prototypes/p1/drill";
import { useCollectionStore } from "../data/store";
import type { DrillItem } from "../data/types";
import {
  brandColumnPickTitle,
  LOOSE_SETS_LABEL,
  pick,
  DRILL_STEPS,
  pickInBrandColumn,
  splitBrandColumn,
  type Drill,
  type DrillStep,
} from "./drill";
import { LoadingNote, SkeletonBars } from "./Skeleton";
import type { DrillState } from "./useDrillState";

/**
 * NEO-358 — the Checklists cascade, copied out of `prototypes/p1/Cascade`
 * (which stays for the prototypes) and fed by the store's drill
 * (`useDrillState`) instead of the fixture catalog.
 *
 * One StaticColumn per level, side by side, scrolling sideways on a narrow
 * screen exactly as the Set Builder does. A pick collapses its column to a
 * summary card and moves the caret into the next column (or onto the
 * checklist heading once the drill reaches one). A column still loading shows
 * its title over a skeleton; the caret waits for it, parked meanwhile on the
 * summary card of the column just picked (the option pressed is gone). The
 * wait ends when the next column or checklist lands, when the drill stops
 * short of it, or when the collector takes the keyboard elsewhere: it never
 * pulls focus back later.
 *
 * One loading line for the whole row, however many columns are loading.
 */

const SELECTED_FOR: Record<DrillStep, string> = {
  sport: SELECTED.sport,
  year: SELECTED.year,
  brand: SELECTED.brand,
  set: SELECTED.set,
  type: SELECTED.variantType,
  variant: SELECTED.variant,
  sub: SELECTED.variant,
};

/**
 * NEO-364 (Jason, 2026-10-25): the drill shows no counts and no "has cards"
 * marker on any level. Whether a row is listed at all is the only signal; the
 * checklist's own "Have 2 of 300" heading is where the numbers live. The one
 * line a row may carry is the store's own description that is not a count (a
 * parallel's print run, "/50").
 */
function toColumnItems(items: DrillItem[], step: DrillStep): ColumnItem[] {
  const rows = items.map((i) => ({
    id: i.id,
    name: i.displayName ?? i.name,
    description: i.description,
    descriptionSpoken: i.descriptionSpoken,
  }));
  if (step !== "brand") return rows;
  // NEO-527: majors first. The sets listed in place of the brand-unknown row
  // follow the brands under a quiet "More sets" divider (never "Unknown").
  const { more } = splitBrandColumn(items);
  if (more.length === 0) return rows;
  const loose = new Set(more.map((i) => i.id));
  return rows.map((r) => (loose.has(r.id) ? { ...r, group: LOOSE_SETS_LABEL } : r));
}

export default function Cascade({
  state,
  onDrill,
  label,
  onReachedChecklist,
  inPanel = false,
  onStop,
}: {
  state: DrillState;
  onDrill: (next: Drill) => void;
  /** The row's accessible name, e.g. "Sport, year, brand and set". */
  label: string;
  /** Called after a pick lands on a checklist, to move focus to it; true once it took. */
  onReachedChecklist: () => boolean;
  /**
   * NEO-781 — the cascade sits in a panel that opens on the collector's
   * current pick: it scrolls fully right and puts the caret in the deepest
   * column once the drill has settled, and scrolls right again after each pick.
   */
  inPanel?: boolean;
  /** Enter on an empty box with nothing highlighted: the collector stays where they are. */
  onStop?: () => void;
}) {
  const { kind } = useCollectionStore();
  // Only what the collector toggled is held; otherwise a column with a pick
  // shows its summary card, so a drill restored from elsewhere (a deep link,
  // Back, a search jump) reads as a trail of picks.
  const [expanded, setExpanded] = useState<Partial<Record<DrillStep, boolean>>>({});
  const rowRef = useRef<HTMLDivElement>(null);
  /** A pick's keyboard plan: park on the picked column, then move on to `next` once it is there. */
  const [focusStep, setFocusStep] = useState<{ picked: DrillStep; next: DrillStep | "checklist" } | null>(null);

  // The next column may still be loading: wait for its box, then move in.
  useEffect(() => {
    if (!focusStep) return;
    const frame = requestAnimationFrame(() => {
      const row = rowRef.current;
      const picked = row?.querySelector<HTMLElement>(`[data-level="${focusStep.picked}"]`) ?? null;
      const active = document.activeElement;
      const fell = !active || active === document.body || !document.contains(active);
      if (fell) {
        // The option pressed went with the list: hold the keyboard on the picked column's summary card.
        picked?.querySelector<HTMLElement>("button")?.focus();
      } else if (!picked?.contains(active)) {
        // The collector moved on: drop the plan rather than pull focus back later.
        setFocusStep((current) => (current === focusStep ? null : current));
        return;
      }
      if (focusStep.next === "checklist") {
        if (onReachedChecklist() || !state.pending) setFocusStep((current) => (current === focusStep ? null : current));
        return;
      }
      const box = row?.querySelector<HTMLElement>(`[data-level="${focusStep.next}"] [role="combobox"]`);
      if (box) {
        box.focus();
        setFocusStep((current) => (current === focusStep ? null : current));
      } else if (!state.pending && !state.columns.some((c) => c.step === focusStep.next)) {
        // The drill stopped short of that column: stay on the summary card.
        setFocusStep((current) => (current === focusStep ? null : current));
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  // NEO-781 (inPanel): once nothing is loading, open scrolled right with the
  // caret in the deepest column - the last box, else the last summary card.
  // Once only; a frame that is cancelled by a re-render does not count.
  const settledRef = useRef(false);
  useEffect(() => {
    if (!inPanel || settledRef.current) return;
    if (state.pending || state.columns.length === 0 || state.columns.some((c) => c.items === undefined)) return;
    const frame = requestAnimationFrame(() => {
      const row = rowRef.current;
      if (!row) return;
      settledRef.current = true;
      row.scrollLeft = row.scrollWidth;
      // Take the caret only from where the panel left it (nothing, the toggle that opened it, or the panel
      // itself); a collector who has moved on keeps it, and it is never pulled back later.
      const active = document.activeElement;
      const panel = row.parentElement;
      const free =
        !active ||
        active === document.body ||
        !!panel?.contains(active) ||
        (!!panel?.id && active.getAttribute("aria-controls") === panel.id);
      if (!free) return;
      const boxes = row.querySelectorAll<HTMLElement>('[role="combobox"]');
      const cards = row.querySelectorAll<HTMLElement>("[data-level] button");
      (boxes[boxes.length - 1] ?? cards[cards.length - 1])?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });

  // After each pick the row follows the drill to its new right edge.
  useEffect(() => {
    if (!inPanel || !settledRef.current) return;
    const frame = requestAnimationFrame(() => {
      const row = rowRef.current;
      if (row) row.scrollLeft = row.scrollWidth;
    });
    return () => cancelAnimationFrame(frame);
  }, [inPanel, state.columns.length, focusStep]);

  const choose = (step: DrillStep, item: DrillItem) => {
    // Jason (NEO-781): pressing the row that is already picked, with picks below it, is a fresh pick
    // of that row: every pick below it clears and the next column opens empty, as a first pick does.
    // With nothing below it, a re-pick moves nothing: the column folds and the caret moves on.
    const repick = state.columns.find((c) => c.step === step)?.selectedId === item.id;
    // A set listed in the brand column is itself the pick, so what sits below it starts at the set's own step.
    const below = step === "brand" && item.brandId ? "set" : step;
    const picksBelow = DRILL_STEPS.slice(DRILL_STEPS.indexOf(below) + 1).some((s) => state.drill[s] !== null);
    if (!repick || picksBelow) {
      // NEO-527: a set listed in the brand column picks its (unseen) brand and itself.
      onDrill(step === "brand" ? pickInBrandColumn(state.drill, item) : pick(state.drill, step, item.id));
      setExpanded((prev) => {
        const out = { ...prev };
        for (const s of DRILL_STEPS.slice(DRILL_STEPS.indexOf(step) + 1)) delete out[s];
        return out;
      });
    }
    const next: Record<DrillStep, DrillStep | null> = {
      sport: "year",
      year: "brand",
      brand: "set",
      set: "type",
      type: "variant",
      variant: "sub",
      sub: null,
    };
    // A set picked in the brand column goes straight on to its variant types.
    const after = step === "brand" && item.brandId ? "type" : next[step];
    // NEO-781: a pick that opens a checklist but has rows under it (an insert
    // with parallels) goes on to the next column; the collector may stop there.
    setFocusStep({ picked: step, next: !item.hasChildren || !after ? "checklist" : after });
  };

  // The brand column's skeleton is titled "Brands" (the common answer), but
  // the column may turn out to hold sets, so what is said while it loads
  // names nothing: "Loading…".
  const loadingColumn = state.columns.find((c) => c.items === undefined);
  const loading =
    state.pending && state.columns.length === 0
      ? "Loading sports…"
      : loadingColumn
        ? loadingColumn.step === "brand"
          ? "Loading…"
          : `Loading ${loadingColumn.title.toLowerCase()}…`
        : null;

  return (
    <div
      ref={rowRef}
      role="group"
      aria-label={label}
      {...{ [DRILL_ROW_ATTR]: "" }}
      className="relative flex flex-row items-start gap-4 overflow-x-auto pr-2 pb-4"
    >
      <LoadingNote>{loading ?? ""}</LoadingNote>
      {state.pending && state.columns.length === 0 && <ColumnSkeleton title="Sports" />}
      {state.columns.map((column) => {
        if (column.items === undefined) return <ColumnSkeleton key={column.step} title={column.title} />;
        const items = column.items;
        const picked = column.step === "brand" ? items.find((i) => i.id === column.selectedId) : undefined;
        // The real catalog sends years newest first and variants in the
        // set's own order; the demo's lists sort as they always have.
        const keepOrder = column.step === "type" || column.step === "variant" || column.step === "sub" || (kind === "convex" && column.step === "year");
        return (
          <div key={column.step} data-level={column.step} className={COLUMN_WIDTH}>
            <StaticColumn
              title={column.title}
              items={toColumnItems(items, column.step)}
              summaryTitle={picked ? brandColumnPickTitle(picked) : undefined}
              selectedId={column.selectedId}
              onSelect={(id) => {
                const item = items.find((i) => i.id === id);
                if (item) choose(column.step, item);
              }}
              expanded={expanded[column.step] ?? column.selectedId === null}
              setExpanded={(value) => setExpanded((prev) => ({ ...prev, [column.step]: value }))}
              selectedColor={SELECTED_FOR[column.step]}
              keepOrder={keepOrder}
              onEnterEmpty={onStop}
            />
          </div>
        );
      })}
    </div>
  );
}

function ColumnSkeleton({ title }: { title: string }) {
  return (
    <div className={COLUMN_WIDTH}>
      <div className={COLUMN_CARD} aria-busy="true">
        <p className="mb-4 text-lg font-semibold text-ink">{title}</p>
        <SkeletonBars rows={4} />
      </div>
    </div>
  );
}
