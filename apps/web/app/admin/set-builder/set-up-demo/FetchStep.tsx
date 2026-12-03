import { useEffect } from "react";
import FetchLedger, {
  cardsText,
  fetchHeading,
  fetchedLineCount,
  type FetchLedgerCell,
  type FetchLedgerLine,
} from "@/components/SetUp/FetchLedger";
import { StepFooter } from "./footer-host";
import { ROWS, type VariantRow } from "./fixture";
import { fetchKey, type FetchStatus, type Side } from "./state";
import type { StepProps } from "./step-types";

/**
 * Step 2: the one fetch from each marketplace. A line per insert or parallel
 * with BuySportsCards and SportLots side by side; a side with no id is
 * skipped and says so. Every later step reads what this pass stored, so
 * nothing past here goes back to a marketplace. A failed line is retried on
 * its own. The ledger itself is the wizard's own (components/SetUp/FetchLedger).
 */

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
  const { fetch, startFetch } = setUp;

  // The fetch starts the moment the admin gets here, once.
  useEffect(() => {
    startFetch();
  }, [startFetch]);

  const cell = (row: VariantRow, side: Side): FetchLedgerCell => {
    const status: FetchStatus = fetch.status[fetchKey(row.id, side)] ?? "waiting";
    return {
      status,
      text: sideText(row, side, status),
      onRetry: status === "failed" ? () => setUp.retryFetch(row.id, side) : undefined,
    };
  };
  const lines: FetchLedgerLine[] = ROWS.map((row) => ({
    key: row.id,
    name: row.name,
    bsc: cell(row, "bsc"),
    sl: cell(row, "sl"),
  }));
  const heading = fetchHeading({
    running: setUp.fetchRunning,
    failed: setUp.fetchFailed,
    done: fetchedLineCount(lines),
    total: ROWS.length,
  });

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Fetch from marketplaces
      </h2>
      <FetchLedger heading={heading} lines={lines} />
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
