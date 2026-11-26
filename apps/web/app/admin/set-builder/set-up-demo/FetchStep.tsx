import { useId } from "react";
import { Heading } from "@radix-ui/themes";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, SleeveStrip, type RunLineKind } from "@/components/modules/RunLedger";
import { ROWS } from "./fixture";
import type { FetchStatus, SetUp } from "./state";
import { OpensLine, Pill, plural } from "./ui";

/**
 * Step 2: the one BuySportsCards fetch for the whole set. Every variant type
 * with a BSC id is fetched here, once, and stored. From then on Variant types,
 * both Reconcile dialogs, Review and go, the build and Match Cards read the
 * stored copy and show "from the BSC fetch at <time>"; none of them spins up a
 * fetch of its own. A failed variant type retries here, and only that one.
 * Same ledger look as the build (modules/RunLedger).
 */

const KIND: Record<FetchStatus, RunLineKind> = {
  waiting: "waiting",
  fetching: "building",
  fetched: "built",
  failed: "failed",
};

/** The line every later step wears, so a number is never read as a new fetch. */
export function fromFetchLine(time: string): string {
  return `From the BSC fetch at ${time}. Nothing is fetched again.`;
}

export default function FetchStep({ setUp }: { setUp: SetUp }) {
  const headingId = useId();
  const { fetch } = setUp;
  const statusOf = (id: string): FetchStatus => fetch.status[id] ?? "waiting";
  const fetchedCount = ROWS.filter((r) => statusOf(r.id) === "fetched").length;
  const failedCount = ROWS.filter((r) => statusOf(r.id) === "failed").length;
  const running = fetch.started && ROWS.some((r) => ["waiting", "fetching"].includes(statusOf(r.id)));

  const heading = !fetch.started
    ? "Not fetched yet"
    : setUp.fetchedAll
      ? `Fetched ${plural(ROWS.length, "variant type")} at ${setUp.fetchTime}`
      : running
        ? `Fetching: ${fetchedCount} of ${ROWS.length} done`
        : `Fetched ${fetchedCount} of ${ROWS.length}, ${failedCount} failed`;

  return (
    <div className="space-y-4">
      <OpensLine screen="the BuySportsCards fetch, stored once for the set" />
      <section
        aria-labelledby={headingId}
        className="rounded-md border border-notice-info-rule bg-notice-info-bg p-3 text-sm text-notice-info-ink shadow-offset"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Heading id={headingId} className="font-semibold tabular-nums">
            {heading}
          </Heading>
          {!fetch.started && (
            <NeonButton variant="primary" onClick={setUp.startFetch}>
              Fetch from BSC
            </NeonButton>
          )}
          {setUp.fetchedAll && <Pill tone="success">Stored</Pill>}
        </div>
        {setUp.fetchedAll && <p className="mt-1 text-xs">{fromFetchLine(setUp.fetchTime)}</p>}
        {fetch.started && (
          <>
            <SleeveStrip
              items={ROWS.map((row) => ({
                key: row.id,
                kind: KIND[statusOf(row.id)],
                title: `${row.name}: ${statusOf(row.id)}`,
              }))}
            />
            <ul aria-label="Fetch results" className="mt-3 space-y-0.5 text-xs">
              {ROWS.map((row) => {
                const status = statusOf(row.id);
                return (
                  <li key={row.id} className="leading-5">
                    <div className="flex items-start gap-1.5 py-0.5">
                      <RunGlyph kind={KIND[status]} />
                      <span className="min-w-0 break-words">
                        <span className="font-semibold">{row.name}</span>
                        {": "}
                        {status === "waiting" && "Waiting"}
                        {status === "fetching" && "Fetching…"}
                        {status === "fetched" && `Fetched ${plural(row.bsc?.count ?? 0, "card")} (BSC #${row.bsc?.id})`}
                        {status === "failed" && "Stopped: BuySportsCards did not answer"}
                      </span>
                      {status === "failed" && (
                        <span className="ml-auto shrink-0">
                          <NeonButton variant="secondary" outline onClick={() => setUp.retryFetch(row.id)}>
                            {`Retry fetch for ${row.name}`}
                          </NeonButton>
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <LiveLine text={heading} />
      </section>
    </div>
  );
}
