import { useRef, useState } from "react";
import { ArrowPathIcon, ChevronDownIcon } from "@heroicons/react/24/outline";
import { LiveLine } from "@/components/modules/RunLedger";
import { MARKETPLACES } from "@/app/dashboard/dash-labels";
import { heldLead, pullFailedLine, pullingLine, showingLine, HeldTileLink, type HeldTile } from "@/app/dashboard/screen/SyncStatus";
import { heldOf, type HeldReason } from "@/app/dashboard/screen/panelLink";
import { isTabHeldSyncReason } from "@/lib/collection/sync-report";
import type { CardId, ListingPlatform, SetProblems, SyncProblem, VariantId } from "../../data/types";
import { fixIsInEbaySettings, heldBackReason, problemCardName } from "./copy";

/**
 * Jason, 2026-12-10: "sync status should show the status of the sync right?
 * Right now the sync status page shows green checkmarks but the sync wasn't
 * successful." The cards a set's last sync held back that are an error of some
 * sort but not a reportable one, today MySlabs' "may be listed" (the reportable
 * errors are the red block above; an NB decision such as no price never shows
 * here: Jason, 2026-12-10, "The same rules as everything else. If it is an NB
 * decision ... then it does not show up. However if it is an error of any
 * sort, including May be on MySlabs then it does"), drawn as the dashboard's Sync status
 * draws them: its lead line, then a tile for each card with the reason it was
 * held back, each tile opening the card's panel with `held=<platform>.<reason>`
 * (`HeldTileLink`). The server names a few; "Show all N" reads the set's whole
 * held-back list once, with the dashboard's own words for it.
 */

type Loaded = { state: "idle" } | { state: "loading" } | { state: "error" } | { state: "done"; held: SyncProblem[] };

/** A held-back card as a tile draws it: its name and reason the way the dashboard's read says them. */
function tileOf(problem: SyncProblem, platform: ListingPlatform): HeldTile | null {
  if (problem.cardId === undefined) return null;
  return {
    id: problem.cardId,
    title: problemCardName(problem, platform),
    reason: heldBackReason(problem, platform),
    code: problem.reason,
    ...(fixIsInEbaySettings(problem) ? { inEbaySettings: true as const } : {}),
  };
}

export default function HeldBlock({
  variantId,
  setLabel,
  platform,
  held,
  total,
  loadProblems,
}: {
  variantId: VariantId;
  setLabel: string;
  platform: ListingPlatform;
  /** The cards the server named. */
  held: SyncProblem[];
  /** How many the set holds in all (`heldTotalOf`). */
  total: number;
  loadProblems: ((variantId: VariantId, platform: ListingPlatform) => Promise<SetProblems>) | undefined;
}) {
  const market = MARKETPLACES[platform].name;
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ state: "idle" });
  const toggleRef = useRef<HTMLButtonElement>(null);
  const problems = open && loaded.state === "done" ? loaded.held : held;
  // A card named twice (two rows on one card) is one tile.
  const tiles = problems
    .flatMap((p) => tileOf(p, platform) ?? [])
    .filter((t, i, all) => all.findIndex((other) => other.id === t.id) === i);
  const folded = Math.max(0, total - tiles.length);
  const canShowAll = loadProblems !== undefined && (total > held.length || loaded.state !== "idle");
  const loading = open && loaded.state === "loading";

  const read = () => {
    if (loadProblems === undefined) return;
    setLoaded({ state: "loading" });
    loadProblems(variantId, platform).then(
      (list) =>
        setLoaded({
          state: "done",
          held: list.problems.filter((p) => p.cardId !== undefined && isTabHeldSyncReason(p.reason)),
        }),
      () => setLoaded({ state: "error" }),
    );
  };
  // "Try again" unmounts as soon as the read starts, so focus moves to the toggle first (the live line says what is happening).
  const retry = () => {
    toggleRef.current?.focus();
    read();
  };
  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (loaded.state === "idle") read();
  };

  // What "Show all" is doing, said once for a listener: the list opening in place makes no sound of its own.
  const live = !open
    ? ""
    : loaded.state === "loading"
      ? pullingLine(setLabel, market)
      : loaded.state === "error"
        ? pullFailedLine(setLabel, market)
        : loaded.state === "done"
          ? showingLine(Math.max(loaded.held.length, total), setLabel, market)
          : "";

  // ↑ ↓ in a held-back card's panel walk the set's held-back cards, each with its reason.
  const heldIds = tiles.map((t) => t.id);
  const heldList = new Map<CardId, HeldReason>(
    tiles.flatMap((t) => {
      const reason = heldOf(platform, t.code);
      return reason ? [[t.id, reason] as const] : [];
    }),
  );
  return (
    <div className="mt-2 space-y-2">
      <p className="text-sm font-semibold text-ink">{heldLead({ heldBack: total, marketplace: platform, crewFix: undefined })}</p>
      {tiles.length > 0 && (
        <ul role="list" aria-busy={loading || undefined} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {tiles.map((t) => (
            <HeldTileLink key={t.id} t={t} marketplace={platform} heldIds={heldIds} heldList={heldList} />
          ))}
        </ul>
      )}
      {canShowAll && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-control px-3 text-sm text-ink-2 hover:border-neon-blue hover:text-ink focus-outline sm:min-h-9"
          >
            {loading ? (
              <ArrowPathIcon aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <ChevronDownIcon aria-hidden="true" className={`size-4 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
            )}
            {/* The words on it lead its name (WCAG 2.5.3): the count it adds is seen, the set it is in is read, last. */}
            {open ? "Show fewer" : `Show all ${total}`}
            {!open && (
              <span aria-hidden="true" className="text-ink-3">
                {" "}
                (+{folded})
              </span>
            )}
            <span className="sr-only">
              {" "}
              held back in {setLabel} on {market}
            </span>
          </button>
          {open && loaded.state === "error" && (
            <>
              <span className="text-sm text-neon-pink-text">Couldn&apos;t pull the full list.</span>
              <button
                type="button"
                onClick={retry}
                className="inline-flex min-h-11 items-center rounded-md border border-control px-3 text-sm text-ink-2 hover:border-neon-blue hover:text-ink focus-outline sm:min-h-9"
              >
                Try again
                <span className="sr-only">
                  {" "}
                  to pull the held-back cards in {setLabel} on {market}
                </span>
              </button>
            </>
          )}
        </div>
      )}
      {canShowAll && <LiveLine text={live} />}
    </div>
  );
}
