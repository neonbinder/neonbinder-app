import { useMemo, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import ReconciliationModal, {
  type MatchedPair,
  type ReconcileChecklist,
} from "@/components/SetSelector/ReconciliationModal";
import BaseSetPicker from "@/components/SetSelector/BaseSetPicker";
import type { PlatformItem } from "@/components/SetSelector/reconciliation-sources";
import CountsCell from "./CountsCell";
import { MANUFACTURER, ROWS, SET_SHORT, SET_TITLE, type VariantRow } from "./fixture";
import { fromFetchLine } from "./FetchStep";
import type { StepKey } from "./state";
import { OpensLine, Panel, Pill } from "./ui";

/**
 * Step 2: each checklist section mapped to a BuySportsCards set and a
 * SportLots set (or none), and which one is Base. This is the existing
 * Reconcile + Map Base Set pair, rendered for real with hard-coded props:
 * ReconciliationModal (three columns, the checklist as the third) and
 * BaseSetPicker. They have no Convex at render. Confirming either one only
 * closes it here; nothing is saved.
 */

type Which = "inserts" | "parallels";

const bscItem = (row: VariantRow): PlatformItem => ({ value: row.bsc!.label, platformValue: row.bsc!.id });
const slItem = (row: VariantRow): PlatformItem => ({ value: row.sl!.label, platformValue: row.sl!.id });

/** The props ReconciliationModal takes for the inserts or the parallels. */
function reconcileData(which: Which) {
  const rows = ROWS.filter((r) =>
    which === "inserts" ? r.kind === "insert" || r.kind === "insertParallel" : r.kind === "baseParallel",
  );
  const autoMatched: MatchedPair[] = rows
    .filter((r) => r.bsc && r.sl)
    .map((r) => ({ displayName: r.name, bsc: bscItem(r), sl: slItem(r), confidence: 1 }));
  const unmatchedBsc = rows.filter((r) => r.bsc && !r.sl).map(bscItem);
  const checklist: ReconcileChecklist = {
    scope: which === "inserts" ? "other" : "base-child",
    sections: rows.map((r) => ({
      sectionKey: r.sectionKey,
      name: r.section,
      rowCount: r.checklistCount,
      kind: r.kind === "baseParallel" ? "base-child" : "other",
    })),
    matches: rows.map((r) => ({
      sectionKey: r.sectionKey,
      confidence: 1,
      target:
        r.bsc && r.sl
          ? { kind: "pair" as const, bsc: r.bsc.id, sportlots: r.sl.id }
          : { kind: "item" as const, side: "bsc" as const, platformValue: r.bsc!.id },
    })),
  };
  return { initialData: { autoMatched, unmatchedBsc, unmatchedSl: [] as PlatformItem[] }, checklist };
}

const BASE_SECTIONS = ROWS.filter((r) => r.kind === "base" || r.kind === "baseParallel").map((r) => ({
  sectionKey: r.sectionKey,
  name: r.section,
  rowCount: r.checklistCount,
  kind: r.kind === "base" ? ("base" as const) : ("base-child" as const),
}));

export default function VariantTypesStep({
  reconciled,
  onReconciled,
  fetchTime,
  fetchedAll,
  onGoToStep,
}: {
  reconciled: boolean;
  onReconciled: () => void;
  fetchTime: string;
  fetchedAll: boolean;
  onGoToStep: (step: StepKey) => void;
}) {
  const fromFetch = fetchedAll ? fromFetchLine(fetchTime) : undefined;
  const [open, setOpen] = useState<"inserts" | "parallels" | "base" | null>(null);
  const [note, setNote] = useState("");

  const insertsData = useMemo(() => reconcileData("inserts"), []);
  const parallelsData = useMemo(() => reconcileData("parallels"), []);
  const close = () => setOpen(null);

  return (
    <div className="space-y-4">
      <OpensLine screen="Reconcile and Map Base Set" />
      <Panel
        id="set-up-variants-heading"
        title="Variant types"
        aside={
          <>
            <NeonButton variant="secondary" outline disabled={!fetchedAll} onClick={() => setOpen("inserts")}>
              Reconcile inserts
            </NeonButton>
            <NeonButton variant="secondary" outline disabled={!fetchedAll} onClick={() => setOpen("parallels")}>
              Reconcile parallels
            </NeonButton>
            <NeonButton variant="secondary" outline disabled={!fetchedAll} onClick={() => setOpen("base")}>
              Map Base set
            </NeonButton>
          </>
        }
      >
        {fromFetch ? (
          <p className="mb-1 text-sm text-ink-3">BSC counts and checks: {fromFetch}</p>
        ) : (
          <p className="mb-1 flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <Pill tone="warn">Not fetched yet</Pill>
            <NeonButton variant="secondary" outline onClick={() => onGoToStep("fetch")}>
              Open Fetch from BSC
            </NeonButton>
          </p>
        )}
        <p role="status" className="mb-3 min-h-5 text-sm text-neon-green-text">
          {note}
        </p>
        <div
          role="group"
          aria-label="Variant types and their linked sets"
          tabIndex={0}
          className="overflow-x-auto rounded-md border border-rule focus-outline"
        >
          <table className="w-full min-w-[56rem] table-fixed border-separate border-spacing-0 text-left text-sm">
            <caption className="sr-only">Each checklist section and the sets it links</caption>
            <colgroup>
              <col className="w-[22%]" />
              <col className="w-[10%]" />
              <col className="w-[20%]" />
              <col className="w-[20%]" />
              <col className="w-[28%]" />
            </colgroup>
            <thead className="text-xs text-ink-3">
              <tr>
                {["Checklist section", "Variant type", "BuySportsCards set", "SportLots set", "Cards"].map((h) => (
                  <th key={h} scope="col" className="border-b border-rule px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.id} className="align-top">
                  <th scope="row" className="border-b border-row-rule px-3 py-2 font-medium text-ink wrap-anywhere">
                    {row.name}
                  </th>
                  <td className="border-b border-row-rule px-3 py-2 text-ink-2">
                    {row.kind === "base" ? <Pill tone="success">Base</Pill> : row.variantType}
                  </td>
                  <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">
                    {row.bsc ? (
                      <>
                        <span className="block">{row.bsc.label}</span>
                        <span className="text-xs tabular-nums text-ink-3">#{row.bsc.id}</span>
                      </>
                    ) : (
                      <span className="text-ink-3">None</span>
                    )}
                  </td>
                  <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">
                    {row.sl ? (
                      <>
                        <span className="block">{row.sl.label}</span>
                        <span className="text-xs tabular-nums text-ink-3">#{row.sl.id}</span>
                      </>
                    ) : (
                      <span className="text-ink-3">None</span>
                    )}
                  </td>
                  <td className="border-b border-row-rule px-3 py-2">
                    <CountsCell row={row} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {reconciled && <p className="mt-3 text-sm text-ink-3">Reconciled in this sitting.</p>}
      </Panel>

      {open === "inserts" && (
        <ReconciliationModal
          isOpen
          onClose={close}
          onConfirm={async () => {
            onReconciled();
            setNote("Inserts reconciled.");
            close();
          }}
          level="insert"
          levelLabel="Inserts"
          setName={SET_SHORT}
          manufacturer={MANUFACTURER}
          parentPath={`${SET_TITLE} › Inserts`}
          twinNotice={fromFetch}
          initialData={insertsData.initialData}
          checklist={insertsData.checklist}
        />
      )}
      {open === "parallels" && (
        <ReconciliationModal
          isOpen
          onClose={close}
          onConfirm={async () => {
            onReconciled();
            setNote("Parallels reconciled.");
            close();
          }}
          level="insert"
          levelLabel="Parallels"
          setName={SET_SHORT}
          manufacturer={MANUFACTURER}
          parentPath={`${SET_TITLE} › Parallels`}
          twinNotice={fromFetch}
          initialData={parallelsData.initialData}
          checklist={parallelsData.checklist}
        />
      )}
      {open === "base" && (
        <BaseSetPicker
          isOpen
          onClose={close}
          onConfirm={async () => {
            onReconciled();
            setNote("Base set mapped.");
            close();
          }}
          setName={SET_TITLE}
          manufacturer={MANUFACTURER}
          notice={fromFetch}
          slOptions={[
            { value: "2026 Bowman Chrome", platformValue: "481202" },
            { value: "2026 Bowman Draft", platformValue: "481190" },
            { value: "2025 Bowman Chrome", platformValue: "470002" },
          ]}
          bscOptions={[
            { value: "2026 Bowman Chrome Baseball", platformValue: "7311204" },
            { value: "2026 Bowman Draft Baseball", platformValue: "7311180" },
          ]}
          checklist={{ sections: BASE_SECTIONS, linkedKeys: [] }}
        />
      )}
    </div>
  );
}
