import { formatScanPlace, formatScanTime, glossScanMessage } from "@/lib/shipping/tracking-status";

/** The part of a scan the timeline shows. A buyer's answer carries no more than this. */
export interface TimelineScan {
  at: number;
  message: string;
  city?: string;
  state?: string;
}

/**
 * Oldest first, which is the order a timeline reads in. Copied before sorting:
 * the array a caller holds is Convex's, and the order a scan was stored in is
 * not something to depend on.
 */
export function sortScansOldestFirst<T extends { at: number }>(scans: readonly T[]): T[] {
  return [...scans].sort((a, b) => a.at - b.at);
}

/**
 * A letter's USPS scans, one list item each: the absolute time on its own
 * line, then USPS's own words (glossed where they alarm) and the town. Shared by Label History and
 * the buyer's scan page (NEO-764).
 *
 * `scans` arrive oldest first (`sortScansOldestFirst`). `id` and `hidden` are
 * for a caller that toggles the list and points `aria-controls` at it: it stays
 * mounted and `hidden` takes it out of the accessibility tree.
 */
export default function ScanTimeline({
  scans,
  label,
  id,
  hidden,
  className = "",
}: {
  scans: readonly TimelineScan[];
  /** The list's accessible name. */
  label: string;
  id?: string;
  hidden?: boolean;
  className?: string;
}) {
  return (
    <ol
      id={id}
      hidden={hidden}
      aria-label={label}
      className={`space-y-3 border-l border-rule pl-3 text-sm ${className}`.trim()}
    >
      {scans.map((scan, index) => (
        <li key={`${scan.at}-${index}`} className="text-ink-2">
          {/* Absolute times here, relative on the summary line. Opening the
              timeline is what a reader does when "2d ago" stopped being enough.
              The time sits on its own line so a phone's narrow column never
              runs it into USPS's words. */}
          <time dateTime={new Date(scan.at).toISOString()} className="block text-xs text-ink-3">
            {formatScanTime(scan.at)}
          </time>
          <span className="sr-only">, </span>
          <span className="block">
            {glossScanMessage(scan.message)}
            {formatScanPlace(scan) && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="sr-only">, </span>
                {formatScanPlace(scan)}
              </>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}
