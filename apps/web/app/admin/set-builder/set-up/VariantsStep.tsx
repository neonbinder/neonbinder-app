import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { slotIds, type PlatformSide } from "@/convex/platformSlots";
import { StepFooter } from "@/components/SetUp/footer-host";
import { useFetchStatus, type FetchStatusView } from "@/components/SetUp/setUpApi";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 6: the review. Every insert and parallel with where it sits, the
 * checklist section it came from and how many cards each source has. Nothing
 * to press here: a count that differs from the checklist's is simply amber.
 * A table from tablet up, a stacked card per row on a phone.
 *
 * A source's count is what the Fetch step stored for the marketplace ids the
 * row holds (ids, never names); the checklist's is what the row's linked
 * sections hold.
 */

type Row = Doc<"selectorOptions">;
interface ReviewRow {
  row: Row;
  kind: string;
}

const SIDES: readonly { side: PlatformSide; name: string }[] = [
  { side: "bsc", name: "BuySportsCards" },
  { side: "sportlots", name: "SportLots" },
];

/** Cards the Fetch step brought for a row on one side; undefined when it fetched none. */
function sourceCount(status: FetchStatusView | undefined, row: Row, side: PlatformSide): number | undefined {
  const ids = new Set(slotIds(row, side));
  if (ids.size === 0 || !status) return undefined;
  const lines = status.lines.filter(
    (line) =>
      line.kind === "checklist" &&
      line.side === side &&
      line.status === "ok" &&
      line.platformValue !== undefined &&
      ids.has(line.platformValue),
  );
  return lines.length === 0 ? undefined : lines.reduce((sum, line) => sum + (line.rowCount ?? 0), 0);
}

function Count({ value, expected }: { value: number | undefined; expected: number | undefined }) {
  if (value === undefined) return <span className="text-ink-3">None</span>;
  const differs = expected !== undefined && value !== expected;
  return (
    <span className={`tabular-nums ${differs ? "font-semibold text-notice-warn-ink" : "text-ink-2"}`}>
      {value.toLocaleString("en-US")}
      {differs && <span className="sr-only"> (the checklist has {expected.toLocaleString("en-US")})</span>}
    </span>
  );
}

/** What one row reads: its checklist sections and counts. */
function useRowFacts(item: ReviewRow, status: FetchStatusView | undefined) {
  const summary = useQuery(api.publishedChecklists.leafChecklistSummary, { selectorOptionId: item.row._id });
  const sections = summary && summary.kind !== "none" ? summary.sections : [];
  const expected = summary && summary.kind !== "none" ? summary.rowCount : undefined;
  return {
    sectionText: sections.length > 0 ? sections.map((s) => s.name).join(", ") : "None",
    expected,
    bsc: sourceCount(status, item.row, "bsc"),
    sl: sourceCount(status, item.row, "sportlots"),
  };
}

function TableRow({ item, status }: { item: ReviewRow; status: FetchStatusView | undefined }) {
  const facts = useRowFacts(item, status);
  return (
    <tr className="align-top">
      <th scope="row" className="border-b border-row-rule px-3 py-2 font-medium text-ink wrap-anywhere">
        {item.row.value}
      </th>
      <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{item.kind}</td>
      <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{facts.sectionText}</td>
      <td className="border-b border-row-rule px-3 py-2 text-right tabular-nums text-ink-2">
        {facts.expected === undefined ? <span className="text-ink-3">None</span> : facts.expected.toLocaleString("en-US")}
      </td>
      <td className="border-b border-row-rule px-3 py-2 text-right">
        <Count value={facts.bsc} expected={facts.expected} />
      </td>
      <td className="border-b border-row-rule px-3 py-2 text-right">
        <Count value={facts.sl} expected={facts.expected} />
      </td>
    </tr>
  );
}

function CardRow({ item, status }: { item: ReviewRow; status: FetchStatusView | undefined }) {
  const facts = useRowFacts(item, status);
  return (
    <li className="rounded-md border border-rule p-3">
      <p className="font-medium text-ink wrap-anywhere">{item.row.value}</p>
      <p className="text-sm text-ink-2 wrap-anywhere">
        {item.kind} · {facts.sectionText}
      </p>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-ink-3">Checklist</dt>
          <dd className="tabular-nums text-ink-2">
            {facts.expected === undefined ? "None" : facts.expected.toLocaleString("en-US")}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">{SIDES[0].name}</dt>
          <dd>
            <Count value={facts.bsc} expected={facts.expected} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">{SIDES[1].name}</dt>
          <dd>
            <Count value={facts.sl} expected={facts.expected} />
          </dd>
        </div>
      </dl>
    </li>
  );
}

export default function VariantsStep({ facts, go, setId }: SetUpStepProps) {
  const status = useFetchStatus(setId);
  const tree = useQuery(
    api.selectorOptions.getInsertTreeByVariantType,
    facts.insertType ? { variantTypeId: facts.insertType._id } : "skip",
  );
  const baseParallels = useQuery(
    api.selectorOptions.getSelectorOptions,
    facts.parallelType ? { level: "insert", parentId: facts.parallelType._id } : "skip",
  );

  const rows: ReviewRow[] = [
    ...(facts.base ? [{ row: facts.base, kind: "Base" }] : []),
    ...(baseParallels ?? []).map((row) => ({ row, kind: "Parallel of Base" })),
    ...(tree ?? []).flatMap(({ insert, parallels }) => [
      { row: insert, kind: "Insert" },
      ...parallels.map((row) => ({ row, kind: `Parallel of ${insert.value}` })),
    ]),
  ];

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
            {rows.map((item) => (
              <TableRow key={item.row._id} item={item} status={status} />
            ))}
          </tbody>
        </table>
      </div>

      <ul aria-label="Inserts and parallels" className="space-y-2 md:hidden">
        {rows.map((item) => (
          <CardRow key={item.row._id} item={item} status={status} />
        ))}
      </ul>

      <StepFooter nextLabel="Next" onNext={go.next} />
    </div>
  );
}
