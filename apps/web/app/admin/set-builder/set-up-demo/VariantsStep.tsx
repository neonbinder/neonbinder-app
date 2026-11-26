import { StepFooter } from "./footer-host";
import { IDS, optionId, type DemoStore } from "./demo-store";
import { ROWS, type VariantRow } from "./fixture";
import type { StepProps } from "./step-types";

/**
 * Step 6: the review. Every insert and parallel with where it sits, the
 * checklist section it came from and how many cards each source has. Nothing
 * to press here: a count that differs from the checklist's is simply amber.
 * A table from tablet up, a stacked card per row on a phone.
 */

export function kindText(row: VariantRow, store: DemoStore): string {
  if (row.kind === "base") return "Base";
  const stored = store.get(optionId(row.id));
  if (stored?.level === "parallel" && stored.parentId) {
    return `Parallel of ${store.get(stored.parentId)?.value ?? "an insert"}`;
  }
  if (row.kind === "baseParallel" || stored?.parentId === IDS.parallelsType) return "Parallel of Base";
  return "Insert";
}

function Count({ value, expected }: { value: number | undefined; expected: number }) {
  if (value === undefined) return <span className="text-ink-3">None</span>;
  const differs = value !== expected;
  return (
    <span className={`tabular-nums ${differs ? "font-semibold text-notice-warn-ink" : "text-ink-2"}`}>
      {value.toLocaleString("en-US")}
      {differs && <span className="sr-only"> (the checklist has {expected.toLocaleString("en-US")})</span>}
    </span>
  );
}

export default function VariantsStep({ go, store }: StepProps & { store: DemoStore }) {
  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Inserts and parallels
      </h2>

      <div className="hidden overflow-x-auto rounded-md border border-rule md:block">
        <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm">
          <caption className="sr-only">Each insert and parallel, with its card count in the checklist and in each marketplace</caption>
          <colgroup>
            <col className="w-[24%]" />
            <col className="w-[19%]" />
            <col className="w-[19%]" />
            <col className="w-[12%]" />
            <col className="w-[14%]" />
            <col className="w-[12%]" />
          </colgroup>
          <thead className="text-xs text-ink-3">
            <tr>
              {["Name", "Kind", "Checklist section", "Checklist", "BuySportsCards", "SportLots"].map((h, i) => (
                <th key={h} scope="col" className={`border-b border-rule px-3 py-2 font-medium ${i >= 3 ? "text-right" : ""}`}>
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
                <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{kindText(row, store)}</td>
                <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{row.section}</td>
                <td className="border-b border-row-rule px-3 py-2 text-right tabular-nums text-ink-2">
                  {row.checklistCount.toLocaleString("en-US")}
                </td>
                <td className="border-b border-row-rule px-3 py-2 text-right">
                  <Count value={row.bsc?.count} expected={row.checklistCount} />
                </td>
                <td className="border-b border-row-rule px-3 py-2 text-right">
                  <Count value={row.sl?.count} expected={row.checklistCount} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul aria-label="Inserts and parallels" className="space-y-2 md:hidden">
        {ROWS.map((row) => (
          <li key={row.id} className="rounded-md border border-rule p-3">
            <p className="font-medium text-ink wrap-anywhere">{row.name}</p>
            <p className="text-sm text-ink-2 wrap-anywhere">
              {kindText(row, store)} · {row.section}
            </p>
            <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt className="text-xs text-ink-3">Checklist</dt>
                <dd className="tabular-nums text-ink-2">{row.checklistCount.toLocaleString("en-US")}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-3">BuySportsCards</dt>
                <dd>
                  <Count value={row.bsc?.count} expected={row.checklistCount} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-3">SportLots</dt>
                <dd>
                  <Count value={row.sl?.count} expected={row.checklistCount} />
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>

      <StepFooter nextLabel="Next" onNext={go.next} />
    </div>
  );
}
