import { useId } from "react";
import { Heading } from "@radix-ui/themes";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, SleeveStrip, type RunLineKind } from "@/components/modules/RunLedger";
import { ROWS, type VariantRow } from "./fixture";
import { fromFetchLine } from "./FetchStep";
import type { RowStatus, SetUp, StepKey } from "./state";
import { OpensLine, Pill, plural } from "./ui";

/**
 * Step 6: the build ledger. Each variant type is one line in the NEO-312
 * spinner-to-check ledger (the glyphs, sleeve strip and live line are the
 * shared modules/RunLedger the parallel build panel wears). It is a status of
 * the set, not a dialog: it keeps running while the admin works on other
 * steps, and the header chip on every step reads from the same run.
 */

const KIND: Record<RowStatus, RunLineKind> = {
  queued: "waiting",
  building: "building",
  done: "built",
  held: "unfinished",
  "needs-matching": "blocked",
  failed: "failed",
};

export function lineText(
  row: VariantRow,
  status: RowStatus,
  setUp: SetUp,
): string {
  switch (status) {
    case "queued":
      return "Waiting";
    case "building":
      return "Building…";
    case "done":
      return `Built ${plural(row.checklistCount, "card")}`;
    case "needs-matching":
      return "Needs matching";
    case "failed":
      return "Stopped: BuySportsCards did not answer";
    case "held": {
      const why = setUp.heldReason(row.id);
      if (!why) return "Held";
      return why.why === "matching"
        ? `Held until ${why.parent.name} is matched`
        : `Held until ${plural(why.pinks, "pink card")} on ${why.parent.name} ${why.pinks === 1 ? "is" : "are"} cleared`;
    }
  }
}

export function buildHeading(setUp: SetUp): string {
  if (!setUp.run.started) return "Not started";
  if (setUp.buildFinished) return `Built ${plural(ROWS.length, "variant type")}`;
  return `Building: ${setUp.doneCount} of ${ROWS.length} done`;
}

export default function BuildStep({
  setUp,
  onGoToStep,
}: {
  setUp: SetUp;
  onGoToStep: (step: StepKey) => void;
}) {
  const headingId = useId();
  const heading = buildHeading(setUp);

  if (!setUp.run.started) {
    return (
      <div className="space-y-4">
        <OpensLine screen="the build ledger, the same one the parallel build wears" />
        <section
          aria-labelledby={headingId}
          className="rounded-lg border border-rule-strong bg-raised-deep/60 p-4 shadow-offset"
        >
          <h3 id={headingId} className="text-base font-semibold text-ink">
            Nothing is building yet
          </h3>
          <p className="mt-1 text-sm text-ink-2">Go from Review and go starts every variant type.</p>
          <div className="mt-3">
            <NeonButton variant="secondary" outline onClick={() => onGoToStep("review")}>
              Open Review and go
            </NeonButton>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <OpensLine screen="the build ledger, the same one the parallel build wears" />
      <section
        aria-labelledby={headingId}
        className="rounded-md border border-notice-info-rule bg-notice-info-bg p-3 text-sm text-notice-info-ink shadow-offset"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Heading id={headingId} className="font-semibold tabular-nums">
            {heading}
          </Heading>
          {setUp.needsYouCount > 0 && (
            <NeonButton variant="secondary" outline onClick={() => onGoToStep("needs-you")}>
              {`Needs you (${setUp.needsYouCount})`}
            </NeonButton>
          )}
        </div>
        <p className="mt-1 text-xs">{fromFetchLine(setUp.fetchTime)}</p>
        <SleeveStrip
          items={ROWS.map((row) => ({
            key: row.id,
            kind: KIND[setUp.displayStatus(row.id)],
            title: `${row.name}: ${lineText(row, setUp.displayStatus(row.id), setUp)}`,
          }))}
        />
        <ul aria-label="Build results" className="mt-3 space-y-0.5 text-xs">
          {ROWS.map((row) => {
            const status = setUp.displayStatus(row.id);
            const pinks = status === "done" ? setUp.run.pinks[row.id] ?? 0 : 0;
            return (
              <li key={row.id} className="leading-5">
                <div className="flex items-start gap-1.5 py-0.5">
                  <RunGlyph kind={KIND[status]} />
                  <span className={`min-w-0 break-words ${row.parentId ? "pl-3" : ""}`}>
                    <span className="font-semibold">{row.name}</span>
                    {": "}
                    {lineText(row, status, setUp)}
                  </span>
                  <span className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    {pinks > 0 && <Pill tone="warn">{plural(pinks, "pink card")}</Pill>}
                    {status === "needs-matching" && (
                      <NeonButton variant="secondary" outline onClick={() => onGoToStep("needs-you")}>
                        {`Match ${row.name}`}
                      </NeonButton>
                    )}
                    {status === "failed" && (
                      <NeonButton variant="secondary" outline onClick={() => setUp.retry(row.id)}>
                        {`Retry ${row.name}`}
                      </NeonButton>
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        <LiveLine text={heading} />
      </section>
    </div>
  );
}
