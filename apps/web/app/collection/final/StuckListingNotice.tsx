import { ArrowTopRightOnSquareIcon, CheckCircleIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import type { MarkStuckFixed, StuckListing } from "./data/types";
import {
  fixedStuckListing,
  openStuckListing,
  STUCK_FIX_FAILED,
  STUCK_FIXING,
  STUCK_SORTED,
  stuckFixedText,
  stuckInstruction,
  stuckPositionLabel,
  stuckReasonLine,
  stuckSentence,
} from "./inventory/listing/copy";

/**
 * NEO-982 — a listing a marketplace refused to take down (or to lower), so
 * it can still sell there. The collector opens it on the marketplace, fixes it
 * there, and says so here (`stuckListings.markFixed`, taken on their word).
 *
 * The card's panel draws `StuckListingNotices`; the dashboard's Needs a Look
 * uses the same pieces for its items (`app/dashboard/screen/ToDo`). Neither
 * reads Convex: the list and `markFixed` are handed in, so the logged-out
 * demo, which has none, never gets there.
 *
 * The list is subscribed, so a fixed listing leaves it at once. One the
 * collector fixed here keeps its place with the done line (`useStuckRows`),
 * which takes the keyboard: the button it was on is gone. One whose press was
 * refused and that leaves the list some other way keeps its place too, saying
 * only that it's sorted.
 */

export interface StuckRow {
  item: StuckListing;
  /** The server took the collector's word for it: the row says so. */
  fixed: boolean;
  /** The press was refused and the server's list has since dropped it: nothing left to press. */
  sorted: boolean;
}

export interface StuckRows {
  rows: StuckRow[];
  /** The collector pressed the row at `index`: keep it in place. */
  press(item: StuckListing, index: number): void;
  fixed(linkId: string): void;
  /** Not taken: the server's list shows the row, and it stays here, sorted, once the list drops it. */
  refused(linkId: string): void;
}

interface Held {
  item: StuckListing;
  fixed: boolean;
  index: number;
  /** A fixed or refused row the server's list has since dropped. */
  left: boolean;
  /** The press was not taken. */
  refused: boolean;
}

/** The server's stuck listings, plus the ones being fixed, just fixed or sorted here. */
export function useStuckRows(live: readonly StuckListing[] | undefined): StuckRows {
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map());

  // A listing flagged again after it was fixed here is news: drop the done line for it.
  if (live && held.size > 0) {
    const flagged = new Set(live.map((i) => i.linkId));
    let next: Map<string, Held> | null = null;
    for (const [linkId, row] of held) {
      // The press is still out: the row stays as it was pressed.
      if (!row.fixed && !row.refused) continue;
      if (!row.left && !flagged.has(linkId)) (next ??= new Map(held)).set(linkId, { ...row, left: true });
      else if (row.left && flagged.has(linkId)) (next ??= new Map(held)).delete(linkId);
    }
    if (next) setHeld(next);
  }

  // Refused and still listed: the list's own row stands.
  const kept = [...held.values()].filter((row) => !row.refused || row.left);
  const keptIds = new Set(kept.map((row) => row.item.linkId));
  const rows: StuckRow[] = (live ?? [])
    .filter((i) => !keptIds.has(i.linkId))
    .map((item) => ({ item, fixed: false, sorted: false }));
  for (const row of kept.sort((a, b) => a.index - b.index)) {
    rows.splice(row.index, 0, { item: row.item, fixed: row.fixed, sorted: row.refused });
  }

  return {
    rows,
    press: (item, index) =>
      setHeld((prev) => new Map(prev).set(item.linkId, { item, index, fixed: false, left: false, refused: false })),
    fixed: (linkId) =>
      setHeld((prev) => {
        const row = prev.get(linkId);
        return row ? new Map(prev).set(linkId, { ...row, fixed: true }) : prev;
      }),
    refused: (linkId) =>
      setHeld((prev) => {
        const row = prev.get(linkId);
        return row ? new Map(prev).set(linkId, { ...row, refused: true }) : prev;
      }),
  };
}

export interface StuckPosition {
  n: number;
  of: number;
}

/**
 * Where a listing sits among the same card's on the same marketplace (the
 * card-gone ones count together); null when it is the only one.
 */
export function stuckPosition(items: readonly StuckListing[], item: StuckListing): StuckPosition | null {
  const same = items.filter((i) => i.platform === item.platform && i.cardId === item.cardId);
  if (same.length < 2) return null;
  return { n: same.findIndex((i) => i.linkId === item.linkId) + 1, of: same.length };
}

/** Two listings would name their controls the same, so a screen reader hears which is which; "" for one. */
export function stuckSuffix(position: StuckPosition | null): string {
  return position ? ` (listing ${position.n} of ${position.of})` : "";
}

/**
 * The two ways out: the listing on its marketplace, and saying it is fixed. While
 * the press is out the button stays focusable and says it is busy, so a
 * second press sends nothing. A refusal (the server's words, or a failed
 * call) shows under them.
 */
export function StuckListingActions({
  item,
  suffix,
  markFixed,
  onPress,
  onFixed,
  onRefused,
}: {
  item: StuckListing;
  suffix: string;
  markFixed: MarkStuckFixed;
  onPress: () => void;
  onFixed: () => void;
  onRefused: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();

  async function press() {
    // aria-disabled, not disabled: it stays focusable while the press runs.
    if (busy) return;
    setBusy(true);
    setError(null);
    onPress();
    try {
      const result = await markFixed(item.platform, item.linkId);
      if (result.ok) {
        onFixed();
        return;
      }
      setError(result.error);
    } catch {
      setError(STUCK_FIX_FAILED);
    }
    setBusy(false);
    onRefused();
  }

  return (
    <div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-6 items-center gap-1 rounded-sm py-0.5 text-sm font-medium text-neon-blue-text underline focus-outline max-sm:min-h-11"
        >
          {openStuckListing(item)}
          <ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4 shrink-0" />
          {suffix && <span className="sr-only">{suffix}</span>}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        <NeonButton
          type="button"
          variant="secondary"
          outline
          size="2"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          aria-describedby={error ? errorId : undefined}
          onClick={() => void press()}
          className="max-sm:min-h-11"
        >
          {fixedStuckListing(item)}
          {suffix && <span className="sr-only">{suffix}</span>}
        </NeonButton>
      </div>
      {/* Mounted with the button, empty at rest, so "busy" is announced when it fills. */}
      <p role="status" className="sr-only">
        {busy ? STUCK_FIXING : ""}
      </p>
      {/* Mounted with the button, so a refusal is announced; empty, it takes no room. */}
      <p id={errorId} role="alert" className="mt-2 text-sm text-neon-pink-text empty:hidden">
        {error}
      </p>
    </div>
  );
}

/** What a fixed row says. It takes the keyboard as it arrives; no role="status", so that move is the one announcement. */
export function StuckFixedLine({ item, icon = false }: { item: StuckListing; icon?: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      className="flex items-center gap-2 rounded-sm text-sm font-semibold text-neon-green-text focus-outline [overflow-wrap:anywhere]"
    >
      {icon && <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />}
      <span className="min-w-0">{stuckFixedText(item)}</span>
    </p>
  );
}

/**
 * What a refused row says once the list has dropped it. Its controls went with
 * the old words, so it takes the keyboard if it was on one of them (it fell to
 * the page), and leaves it alone anywhere else. A layout effect: a dialog would
 * otherwise take the keyboard back to itself first.
 */
export function StuckSortedLine({ icon = false }: { icon?: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) {
      ref.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      className="flex items-center gap-2 rounded-sm text-sm font-semibold text-ink-2 focus-outline"
    >
      {icon && <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />}
      <span className="min-w-0">{STUCK_SORTED}</span>
    </p>
  );
}

/** The card panel's notices, one per stuck listing of this card. Nothing when there are none. */
export default function StuckListingNotices({
  listings,
  markFixed,
  cardName,
}: {
  /** `undefined` while loading. */
  listings: readonly StuckListing[] | undefined;
  markFixed: MarkStuckFixed;
  /** Names the card when the listing has no title of its own. */
  cardName: string;
}) {
  const stuck = useStuckRows(listings);
  if (stuck.rows.length === 0) return null;
  const items = stuck.rows.map((r) => r.item);
  return (
    <div className="space-y-3">
      {stuck.rows.map(({ item, fixed, sorted }, index) => {
        const { before, title, after } = stuckSentence({ ...item, title: item.title ?? cardName });
        const reason = stuckReasonLine(item);
        const position = stuckPosition(items, item);
        return (
          <div key={`stuck-${item.linkId}`}>
            {fixed ? (
              <StuckFixedLine item={item} icon />
            ) : sorted ? (
              <StuckSortedLine icon />
            ) : (
              <>
                <div className="flex items-start gap-2 rounded-md border border-notice-danger-rule bg-notice-danger-bg px-3 py-2 text-sm text-notice-danger-ink">
                  <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    {position && <p className="font-semibold">{stuckPositionLabel(position)}</p>}
                    <p>
                      {before}
                      {title}
                      {after}
                    </p>
                    {reason && <p className="mt-1">{reason}</p>}
                    <p className="mt-1 font-medium">{stuckInstruction(item)}</p>
                  </div>
                </div>
                <StuckListingActions
                  item={item}
                  suffix={stuckSuffix(position)}
                  markFixed={markFixed}
                  onPress={() => stuck.press(item, index)}
                  onFixed={() => stuck.fixed(item.linkId)}
                  onRefused={() => stuck.refused(item.linkId)}
                />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
