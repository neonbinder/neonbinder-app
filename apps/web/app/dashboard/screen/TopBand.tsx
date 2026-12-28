import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMediaQuery } from "@/src/hooks/useMediaQuery";
import { RAIL_PANEL } from "./bits";
import { statsFit, type StatWidget } from "./stats";

/**
 * NEO-853, NEO-912 — the top band: a lead section on the left (Out the Door,
 * the set boards, or the all-shipped tile) with a side column beside it. The
 * column is the actions first (the hopper's runs to finish; Needs a Look has
 * its own full-width section above, NEO-982), which always draw, then the
 * stat widgets (`./stats`), which are only nice to see and fill whatever room
 * the lead leaves.
 *
 * Beside the lead (`lg` and up) a widget draws only if it fits in the height
 * the lead leaves it: the longest run of whole widgets, from the first, under
 * the actions and within the lead's own height. The fit is MEASURED, not
 * guessed from a count, because the lead grows and shrinks (an order's "Show
 * all N cards", a board's rows) and the width wraps text:
 *
 *   - a probe, a copy of every candidate laid out like the real list, sits in
 *     the column out of flow (`h-0 overflow-hidden`, `inert`, hidden from a
 *     reader, its words painted from `data-text` so they are not text a
 *     search for the words finds twice). It gives each widget's bottom edge;
 *   - a ResizeObserver on the lead, the actions, the column and the probe
 *     re-measures when any changes, and `useLayoutEffect` measures before
 *     the first paint, so nothing is drawn and then taken away;
 *   - what is measured is the lead's own height (a grid cell with
 *     `lg:items-start`, so the column never feeds back into it) and the
 *     column's: nothing a widget does changes either, so there is no loop.
 *
 * A widget that does not fit is not rendered at all: not in the accessibility
 * tree and not in the tab order. Below `lg` nothing sits beside the lead, so
 * every widget draws, two across, under the actions, unmeasured.
 *
 * The side column is only reserved (`columns`, at `lg`) when something sits in
 * it: an action, a widget that fits, or `hold` (a read the column waits on has
 * not answered, so the lead is not drawn full width and then narrowed). With
 * widgets on offer, none fitting and no actions, the lead takes the full width.
 * The probe therefore lives in a grid of its own, out of flow and always on
 * `columns`, so it measures at the side column's real width whether or not the
 * column is drawn, and the decision can neither stick nor swing.
 *
 * With no lead (`null`) there is nothing to match: only the actions draw, in a
 * narrow column. The actions sit in the same place in the tree either way, so
 * a lead resolving to none never remounts them (a focused link keeps focus).
 */

/** The column's own gap between the actions and the widgets (`gap-8`), in px. */
const COLUMN_GAP_PX = 32;

const TONE = { green: "text-neon-green-text", blue: "text-neon-blue-text" } as const;

/** A widget's number and words. In the probe the words are painted from `data-text`: same wrapping, no text node. */
function Words({ text, probe, className }: { text: string; probe: boolean; className: string }) {
  return probe ? (
    <span aria-hidden="true" data-text={text} className={`${className} after:content-[attr(data-text)]`} />
  ) : (
    <span className={className}>{text}</span>
  );
}

function Stat({ stat, probe = false }: { stat: StatWidget; probe?: boolean }) {
  return (
    <li className={`${RAIL_PANEL} min-w-0`}>
      {/* One phrase for a reader: the number, then its words. The number is lit as the hopper's score is. */}
      <p className={TONE[stat.tone]}>
        <Words
          text={stat.value}
          probe={probe}
          className="cb-numeral cb-glow block text-3xl tabular-nums [overflow-wrap:anywhere] sm:text-4xl lg:text-5xl"
        />{" "}
        <Words text={stat.words} probe={probe} className="mt-1 block text-sm font-semibold text-ink [overflow-wrap:anywhere]" />
      </p>
    </li>
  );
}

export default function TopBand({
  lead,
  columns,
  actions,
  stats,
  hold = false,
}: {
  /** What leads, or null when nothing does (the actions then draw alone, in a narrow column). */
  lead: ReactNode | null;
  /** The grid's columns at `lg`, per lead, as a literal class (so Tailwind finds it): drawn only with a side column. */
  columns: string;
  /** The hopper, or null when it does not draw. */
  actions: ReactNode | null;
  /** The widgets on offer, in order, zero ones already left out. */
  stats: readonly StatWidget[];
  /** True while the side column's content is still to come: keeps the column reserved so the lead never narrows after it draws. */
  hold?: boolean;
}) {
  const wide = useMediaQuery("(min-width: 1024px)");
  const sideRef = useRef<HTMLDivElement>(null);
  const leadRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState(0);

  const hasLead = lead !== null;
  const hasActions = actions !== null;
  const keys = stats.map((s) => s.key).join(",");
  useLayoutEffect(() => {
    if (!wide || stats.length === 0) return;
    const lead = leadRef.current;
    const probe = probeRef.current;
    if (!lead || !probe) return;
    const measure = () => {
      const top = actionsRef.current ? actionsRef.current.getBoundingClientRect().height + COLUMN_GAP_PX : 0;
      const origin = probe.getBoundingClientRect().top;
      const bottoms = Array.from(probe.children, (child) => child.getBoundingClientRect().bottom - origin);
      setFit(statsFit(lead.getBoundingClientRect().height - top, bottoms));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const el of [lead, sideRef.current, actionsRef.current, probe]) if (el) observer.observe(el);
    return () => observer.disconnect();
    // `keys` stands for the widgets on offer: the effect re-measures when the set changes, not on every new array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide, keys, hasActions]);

  const drawn = wide ? stats.slice(0, fit) : stats;
  const beside = hasActions || hold || drawn.length > 0;

  return (
    <div className={`relative grid gap-8 lg:items-start ${hasLead ? (beside ? columns : "") : "max-w-2xl"}`}>
      {/* No lead: the cell is not drawn, but it stays in the tree so the side column keeps its place. */}
      <div ref={leadRef} className={hasLead ? "min-w-0" : "hidden"}>
        {lead}
      </div>
      <div ref={sideRef} className="flex min-w-0 flex-col gap-8 empty:hidden">
        {hasActions && (
          <div ref={actionsRef} className="flex min-w-0 flex-col gap-8">
            {actions}
          </div>
        )}
        {drawn.length > 0 && (
          <ul aria-label="Totals" className={wide ? "flex flex-col gap-3" : "grid grid-cols-2 gap-3"}>
            {drawn.map((stat) => (
              <Stat key={stat.key} stat={stat} />
            ))}
          </ul>
        )}
      </div>
      {wide && stats.length > 0 && (
        <div aria-hidden="true" className={`pointer-events-none invisible absolute inset-x-0 top-0 grid h-0 gap-8 overflow-hidden ${columns}`}>
          <div />
          <ul ref={probeRef} inert className="flex min-w-0 flex-col gap-3">
            {stats.map((stat) => (
              <Stat key={stat.key} stat={stat} probe />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
