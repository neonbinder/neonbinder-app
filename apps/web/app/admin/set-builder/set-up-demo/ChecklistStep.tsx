import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { CHECKLIST_FILE, CHECKLIST_ROWS, ROWS, type RowKind } from "./fixture";
import { OpensLine, Panel, Pill, plural } from "./ui";

/**
 * Step 1: the publisher checklist the admin uploaded at the set level, split
 * into its sections. Stands in for PublishedChecklistPanel (its sections table
 * and the "Sections the checklist will save" look), which reads Convex.
 */

const SECTION_KIND: Record<RowKind, string> = {
  base: "Base",
  baseParallel: "Base parallel",
  insert: "Insert",
  insertParallel: "Insert",
};

export default function ChecklistStep() {
  return (
    <div className="space-y-4">
      <OpensLine screen="the set's Published checklist panel" />
      <Panel
        id="set-up-checklist-heading"
        title="Published checklist"
        aside={<Pill tone="success">Uploaded</Pill>}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <DocumentTextIcon aria-hidden="true" className="h-5 w-5 shrink-0 text-ink-3" />
          <p className="min-w-0 break-words text-sm font-medium text-ink">{CHECKLIST_FILE.fileName}</p>
          <p className="text-sm text-ink-3">{CHECKLIST_FILE.uploaded}</p>
        </div>
        <p className="mt-3 flex flex-wrap items-baseline gap-x-3">
          <span className="whitespace-nowrap text-2xl font-semibold tabular-nums text-neon-green-text">
            {plural(ROWS.length, "section")}
          </span>
          <span className="whitespace-nowrap text-sm text-ink-2">
            {plural(CHECKLIST_ROWS, "row")} in all
          </span>
        </p>
        <div className="mt-3 overflow-clip rounded-md border border-rule">
          <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm">
            <caption className="sr-only">Sections of the published checklist</caption>
            <colgroup>
              <col />
              <col className="w-28" />
              <col className="w-24" />
            </colgroup>
            <thead className="text-xs text-ink-3">
              <tr>
                <th scope="col" className="border-b border-rule px-3 py-2 font-medium">
                  Section
                </th>
                <th scope="col" className="border-b border-rule px-3 py-2 font-medium">
                  Reads as
                </th>
                <th scope="col" className="border-b border-rule px-3 py-2 text-right font-medium">
                  Rows
                </th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.id}>
                  <th
                    scope="row"
                    className="border-b border-row-rule px-3 py-2 font-medium text-ink wrap-anywhere"
                  >
                    {row.section}
                  </th>
                  <td className="border-b border-row-rule px-3 py-2 text-ink-2">{SECTION_KIND[row.kind]}</td>
                  <td className="border-b border-row-rule px-3 py-2 text-right tabular-nums text-ink-2">
                    {row.checklistCount.toLocaleString("en-US")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
