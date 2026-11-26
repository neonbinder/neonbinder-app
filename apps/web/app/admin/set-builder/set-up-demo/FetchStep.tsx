import { useEffect, useId } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, SleeveStrip, type RunLineKind } from "@/components/modules/RunLedger";
import { StepFooter } from "./footer-host";
import { ROWS, type VariantRow } from "./fixture";
import { fetchKey, type FetchStatus, type Side } from "./state";
import type { StepProps } from "./step-types";

/**
 * Step 2: the one fetch from each marketplace. A line per insert or parallel
 * with BuySportsCards and SportLots side by side; a side with no id is
 * skipped and says so. Every later step reads what this pass stored, so
 * nothing past here goes back to a marketplace. A failed line is retried on
 * its own. Same ledger look as the build (modules/RunLedger).
 */

const KIND: Record<FetchStatus, RunLineKind> = {
  waiting: "waiting",
  fetching: "building",
  fetched: "built",
  failed: "failed",
  skipped: "skipped",
};

const SIDE_NAME: Record<Side, string> = { bsc: "BuySportsCards", sl: "SportLots" };

function cardsText(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "card" : "cards"}`;
}

function sideText(row: VariantRow, side: Side, status: FetchStatus): string {
  const set = side === "bsc" ? row.bsc : row.sl;
  switch (status) {
    case "waiting":
      return "Waiting";
    case "fetching":
      return "Fetching…";
    case "fetched":
      return cardsText(set?.count ?? 0);
    case "failed":
      return "Didn't answer";
    case "skipped":
      return "Skipped";
  }
}

export default function FetchStep({ setUp, go }: StepProps) {
  const headingId = useId();
  const { fetch, startFetch } = setUp;

  // The fetch starts the moment the admin gets here, once.
  useEffect(() => {
    startFetch();
  }, [startFetch]);

  const status = (row: VariantRow, side: Side): FetchStatus => fetch.status[fetchKey(row.id, side)] ?? "waiting";
  const rowKind = (row: VariantRow): RunLineKind => {
    const kinds = (["bsc", "sl"] as const).map((side) => status(row, side));
    if (kinds.includes("failed")) return "failed";
    if (kinds.includes("fetching")) return "building";
    if (kinds.includes("waiting")) return "waiting";
    return "built";
  };
  const doneRows = ROWS.filter((r) => ["built"].includes(rowKind(r))).length;
  const heading = setUp.fetchRunning
    ? `Fetching ${doneRows} of ${ROWS.length}`
    : setUp.fetchFailed > 0
      ? `Fetched ${doneRows} of ${ROWS.length}`
      : "Fetched";

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Fetch from marketplaces
      </h2>
      <section
        aria-labelledby={headingId}
        className="rounded-md border border-notice-info-rule bg-notice-info-bg p-3 text-sm text-notice-info-ink shadow-offset"
      >
        <p id={headingId} className="font-semibold tabular-nums">
          {heading}
        </p>
        <SleeveStrip
          items={ROWS.map((row) => ({ key: row.id, kind: rowKind(row), title: row.name }))}
        />
        <ul aria-label="Fetch results" className="mt-3 space-y-1 text-xs">
          {ROWS.map((row) => (
            <li key={row.id} className="grid gap-x-3 gap-y-0.5 py-0.5 leading-5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <span className="min-w-0 break-words font-semibold">{row.name}</span>
              {(["bsc", "sl"] as const).map((side) => {
                const s = status(row, side);
                return (
                  <span key={side} className="flex min-w-0 flex-wrap items-start gap-1.5">
                    <RunGlyph kind={KIND[s]} />
                    <span className="min-w-0 break-words">
                      <span className="text-notice-info-ink/80">{SIDE_NAME[side]}</span>
                      {": "}
                      {sideText(row, side, s)}
                    </span>
                    {s === "failed" && (
                      <NeonButton
                        variant="secondary"
                        outline
                        size="1"
                        aria-label={`Retry ${SIDE_NAME[side]} for ${row.name}`}
                        onClick={() => setUp.retryFetch(row.id, side)}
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
      </section>
      <StepFooter
        nextLabel="Next"
        onNext={go.next}
        held={setUp.fetchRunning}
        reason="Fetching from the marketplaces…"
      >
        {!setUp.fetchRunning && setUp.fetchFailed > 0 && (
          <p>
            {setUp.fetchFailed === 1 ? "1 line didn't answer." : `${setUp.fetchFailed} lines didn't answer.`} Retry it, or go on.
          </p>
        )}
      </StepFooter>
    </div>
  );
}
