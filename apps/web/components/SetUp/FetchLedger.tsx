import { useId, type ReactNode } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, SleeveStrip, type RunLineKind } from "@/components/modules/RunLedger";

/**
 * NEO-681 — the Fetch step's ledger, drawn from lines the caller hands it:
 * a line per insert or parallel, BuySportsCards and SportLots side by side. A
 * side with nothing to ask is skipped and says so; a failed one has Retry on
 * its own. The same look as the build (modules/RunLedger). The real wizard and
 * its demo feed it; neither lives in here.
 */

export type FetchLedgerStatus = "waiting" | "fetching" | "fetched" | "failed" | "skipped";
export type FetchLedgerSide = "bsc" | "sl";

export interface FetchLedgerCell {
  status: FetchLedgerStatus;
  /** What the side says after its name: "24 cards", "Skipped", "After Map Base". */
  text: string;
  /** Present on a failed side; its press asks that one request again. */
  onRetry?: () => void;
}

export interface FetchLedgerLine {
  key: string;
  name: string;
  /** A side the line does not have is left out, and its column stays empty. */
  bsc?: FetchLedgerCell;
  sl?: FetchLedgerCell;
}

const KIND: Record<FetchLedgerStatus, RunLineKind> = {
  waiting: "waiting",
  fetching: "building",
  fetched: "built",
  failed: "failed",
  skipped: "skipped",
};

export const FETCH_SIDE_NAME: Record<FetchLedgerSide, string> = { bsc: "BuySportsCards", sl: "SportLots" };

const SIDES: readonly FetchLedgerSide[] = ["bsc", "sl"];

/** A row's glyph: its worst side wins (failed, then fetching, then waiting). */
export function ledgerLineKind(line: FetchLedgerLine): RunLineKind {
  const kinds = SIDES.flatMap((side) => (line[side] ? [line[side]!.status] : []));
  if (kinds.includes("failed")) return "failed";
  if (kinds.includes("fetching")) return "building";
  if (kinds.includes("waiting")) return "waiting";
  return "built";
}

/** A sleeve's glyph: as the row's, except a row whose every side was skipped (paused, no link) fetched nothing. */
function stripKind(line: FetchLedgerLine): RunLineKind {
  const cells = SIDES.flatMap((side) => (line[side] ? [line[side]!.status] : []));
  return cells.length > 0 && cells.every((status) => status === "skipped") ? "skipped" : ledgerLineKind(line);
}

export function fetchedLineCount(lines: readonly FetchLedgerLine[]): number {
  return lines.filter((line) => ledgerLineKind(line) === "built").length;
}

/** The ledger's headline, also its live line. */
export function fetchHeading({ running, failed, done, total }: { running: boolean; failed: number; done: number; total: number }): string {
  if (running) return `Fetching ${done} of ${total}`;
  return failed > 0 ? `Fetched ${done} of ${total}` : "Fetched";
}

export function cardsText(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "card" : "cards"}`;
}

export default function FetchLedger({
  heading,
  lines,
  children,
}: {
  heading: string;
  lines: readonly FetchLedgerLine[];
  /** Anything under the list, inside the panel (a line that asks the admin to try again). */
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-md border border-notice-info-rule bg-notice-info-bg p-3 text-sm text-notice-info-ink shadow-offset"
    >
      <p id={headingId} className="font-semibold tabular-nums">
        {heading}
      </p>
      {/* One line's strip is a lone empty sleeve that reads like an unticked box; it is for progress across several. */}
      {lines.length > 1 && (
        <SleeveStrip items={lines.map((line) => ({ key: line.key, kind: stripKind(line), title: line.name }))} />
      )}
      <ul aria-label="Fetch results" className="mt-3 space-y-1 text-xs">
        {lines.map((line) => (
          <li
            key={line.key}
            className="grid gap-x-3 gap-y-0.5 py-0.5 leading-5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]"
          >
            <span className="min-w-0 break-words font-semibold">{line.name}</span>
            {SIDES.map((side) => {
              const cell = line[side];
              if (!cell) return <span key={side} aria-hidden="true" />;
              return (
                <span key={side} className="flex min-w-0 flex-wrap items-start gap-1.5">
                  <RunGlyph kind={KIND[cell.status]} />
                  <span className="min-w-0 break-words">
                    <span className="text-notice-info-ink">{FETCH_SIDE_NAME[side]}</span>
                    {": "}
                    {cell.text}
                  </span>
                  {cell.status === "failed" && cell.onRetry && (
                    <NeonButton
                      variant="secondary"
                      outline
                      size="1"
                      aria-label={`Retry ${FETCH_SIDE_NAME[side]} for ${line.name}`}
                      onClick={cell.onRetry}
                    >
                      Retry
                    </NeonButton>
                  )}
                </span>
              );
            })}
          </li>
        ))}
      </ul>
      <LiveLine text={heading} />
      {children}
    </section>
  );
}
