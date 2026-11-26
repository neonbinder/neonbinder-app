import NeonButton from "@/components/modules/NeonButton";
import CountsCell from "./CountsCell";
import { ROWS, ROW_BY_ID } from "./fixture";
import { attrSummary, type SetUp, type StepKey } from "./state";
import { fromFetchLine } from "./FetchStep";
import { Panel, Pill, plural } from "./ui";

/**
 * Step 5: one row per variant type, everything the build will use, and Go.
 * Go stays off until no row has a blocker; a blocker names the step that fixes
 * it and opens it. There is no screen behind this step; it only reads the
 * others.
 */

const FIX_LABEL: Partial<Record<StepKey, string>> = {
  fetch: "Fetch from BSC",
  "group-parallels": "Group Parallels",
};

export default function ReviewStep({
  setUp,
  onGoToStep,
  onGo,
}: {
  setUp: SetUp;
  onGoToStep: (step: StepKey) => void;
  onGo: () => void;
}) {
  const blockerFor = (id: string) => setUp.blockers.find((b) => b.rowId === id);
  const started = setUp.run.started;

  const groupText = (id: string): string => {
    const row = ROW_BY_ID.get(id)!;
    if (row.kind === "baseParallel") return "Under Base";
    if (row.kind === "insertParallel") {
      const parent = setUp.grouping[id];
      return parent ? `Under ${ROW_BY_ID.get(parent)!.name}` : "Top-level";
    }
    return "—";
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-3">Opens no screen of its own; it reads the other steps.</p>
      <Panel
        id="set-up-review-heading"
        title="Review and go"
        aside={
          <>
            {setUp.blockers.length > 0 ? (
              <Pill tone="warn">{plural(setUp.blockers.length, "blocker")}</Pill>
            ) : (
              <Pill tone="success">Ready to build {plural(ROWS.length, "variant type")}</Pill>
            )}
            {started ? (
              <NeonButton variant="secondary" outline onClick={() => onGoToStep("build")}>
                See the build
              </NeonButton>
            ) : (
              <NeonButton variant="primary" disabled={setUp.blockers.length > 0} onClick={onGo}>
                Go
              </NeonButton>
            )}
          </>
        }
      >
        {setUp.fetchedAll && (
          <p className="mb-3 text-sm text-ink-3">Card counts: {fromFetchLine(setUp.fetchTime)}</p>
        )}
        <div
          role="group"
          aria-label="Variant types ready to build"
          tabIndex={0}
          className="overflow-x-auto rounded-md border border-rule focus-outline"
        >
          <table className="w-full min-w-[56rem] table-fixed border-separate border-spacing-0 text-left text-sm">
            <caption className="sr-only">What the build will use for each variant type</caption>
            <colgroup>
              <col className="w-[19%]" />
              <col className="w-[14%]" />
              <col className="w-[22%]" />
              <col className="w-[13%]" />
              <col className="w-[15%]" />
              <col className="w-[17%]" />
            </colgroup>
            <thead className="text-xs text-ink-3">
              <tr>
                {[
                  "Variant type",
                  "Marketplace ids",
                  "Cards",
                  "Parallel group",
                  "Attributes",
                  "Ready",
                ].map((h) => (
                  <th key={h} scope="col" className="border-b border-rule px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => {
                const blocker = blockerFor(row.id);
                return (
                  <tr key={row.id} className="align-top">
                    <th scope="row" className="border-b border-row-rule px-3 py-2 font-medium text-ink wrap-anywhere">
                      {row.name}
                      {row.section !== row.name && (
                        <span className="block text-xs font-normal text-ink-3">From {row.section}</span>
                      )}
                    </th>
                    <td className="border-b border-row-rule px-3 py-2 text-xs tabular-nums text-ink-2">
                      <span className="block">BSC {row.bsc ? row.bsc.id : <span className="text-ink-3">none</span>}</span>
                      <span className="block">SL {row.sl ? row.sl.id : <span className="text-ink-3">none</span>}</span>
                    </td>
                    <td className="border-b border-row-rule px-3 py-2">
                      <CountsCell row={row} />
                    </td>
                    <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{groupText(row.id)}</td>
                    <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">
                      {attrSummary(row.id, setUp.attrs, setUp.grouping)}
                    </td>
                    <td className="border-b border-row-rule px-3 py-2">
                      {blocker ? (
                        <div className="space-y-1.5">
                          <Pill tone="warn">Blocked</Pill>
                          <p className="text-xs text-notice-warn-ink">{blocker.text}</p>
                          <NeonButton
                            variant="secondary"
                            outline
                            aria-label={`Fix ${row.name} in ${FIX_LABEL[blocker.step] ?? "its step"}`}
                            onClick={() => onGoToStep(blocker.step)}
                          >
                            {FIX_LABEL[blocker.step]}
                          </NeonButton>
                        </div>
                      ) : (
                        <Pill tone="success">Ready</Pill>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
