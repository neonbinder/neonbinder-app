import { useId } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { slotIds, type PlatformSide } from "@/convex/platformSlots";
import { StepFooter } from "@/components/SetUp/footer-host";
import { useFetchStatus, type FetchStatusView } from "@/components/SetUp/setUpApi";
import { stepLabel, type StepGo, type StepKey } from "@/components/SetUp/steps";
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
 *
 * A row's name opens the step where it is fixed (Map Base, Reconcile inserts,
 * Reconcile parallels or Group Parallels). A parallel of the Base with no
 * marketplace ids of its own builds from the Base's cards (production NEO-496),
 * so it says so beside its checklist count.
 */

type Row = Doc<"selectorOptions">;
interface ReviewRow {
  row: Row;
  kind: string;
  /** The step where this row is fixed. */
  step: StepKey;
  /** A parallel of the Base with no marketplace ids of its own: its build copies the Base's cards. */
  fromBase?: boolean;
}

/** What a row's name opens, and the Base's checklist count a base-parallel copies. */
interface RowLinks {
  go: StepGo;
  baseCount: number | undefined;
}

function RowName({ item, go }: { item: ReviewRow; go: StepGo }) {
  const target = stepLabel(item.step);
  const descriptionId = useId();
  // The name is the button's name; where it leads (and which insert a parallel hangs from) is its description.
  const description = `${item.kind.startsWith("Parallel of ") ? `${item.kind}. ` : ""}Opens ${target}`;
  return (
    <>
      <button
        type="button"
        title={`Open ${target}`}
        aria-describedby={descriptionId}
        onClick={() => go.to(item.step)}
        className="rounded-sm text-left font-medium text-neon-blue-text underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline max-sm:min-h-11 wrap-anywhere"
      >
        {item.row.value}
      </button>
      {/* `hidden`, not sr-only: a screen reader still reads it as the button's description, and
          the row header's own name (the cells' label) stays the row name. */}
      <span id={descriptionId} hidden>
        {description}
      </span>
    </>
  );
}

/** "builds from Base (8)": the note on a base-parallel that copies the Base. */
function FromBaseNote({ count }: { count: number | undefined }) {
  return (
    <span className="block text-xs text-ink-3">
      {count === undefined ? "builds from Base" : `builds from Base (${count.toLocaleString("en-US")})`}
    </span>
  );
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

function TableRow({ item, status, links }: { item: ReviewRow; status: FetchStatusView | undefined; links: RowLinks }) {
  const facts = useRowFacts(item, status);
  return (
    <tr className="align-top">
      <th scope="row" className="border-b border-row-rule px-3 py-2 font-medium text-ink wrap-anywhere">
        <RowName item={item} go={links.go} />
      </th>
      <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{item.kind}</td>
      <td className="border-b border-row-rule px-3 py-2 text-ink-2 wrap-anywhere">{facts.sectionText}</td>
      <td className="border-b border-row-rule px-3 py-2 text-right tabular-nums text-ink-2">
        {facts.expected === undefined ? <span className="text-ink-3">None</span> : facts.expected.toLocaleString("en-US")}
        {item.fromBase && <FromBaseNote count={links.baseCount} />}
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

function CardRow({ item, status, links }: { item: ReviewRow; status: FetchStatusView | undefined; links: RowLinks }) {
  const facts = useRowFacts(item, status);
  return (
    <li className="rounded-md border border-rule p-3">
      <p className="font-medium text-ink wrap-anywhere">
        <RowName item={item} go={links.go} />
      </p>
      <p className="text-sm text-ink-2 wrap-anywhere">
        {item.kind} · {facts.sectionText}
      </p>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-ink-3">Checklist</dt>
          <dd className="tabular-nums text-ink-2">
            {facts.expected === undefined ? "None" : facts.expected.toLocaleString("en-US")}
            {item.fromBase && <FromBaseNote count={links.baseCount} />}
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

  const baseSummary = useQuery(
    api.publishedChecklists.leafChecklistSummary,
    facts.base ? { selectorOptionId: facts.base._id } : "skip",
  );
  const links: RowLinks = {
    go,
    baseCount: baseSummary && baseSummary.kind !== "none" ? baseSummary.rowCount : undefined,
  };

  const rows: ReviewRow[] = [
    ...(facts.base ? [{ row: facts.base, kind: "Base", step: "base" as const }] : []),
    ...(baseParallels ?? []).map((row) => ({
      row,
      kind: "Parallel of Base",
      step: "parallels" as const,
      // No marketplace id on either side: the build copies the Base's cards.
      fromBase: SIDES.every(({ side }) => slotIds(row, side).length === 0),
    })),
    ...(tree ?? []).flatMap(({ insert, parallels }) => [
      { row: insert, kind: "Insert", step: "inserts" as const },
      ...parallels.map((row) => ({ row, kind: `Parallel of ${insert.value}`, step: "group" as const })),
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
            <col className="w-[18%]" />
            <col className="w-[15%]" />
            <col className="w-[16%]" />
            <col className="w-[19%]" />
            <col className="w-[18%]" />
            <col className="w-[14%]" />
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
              <TableRow key={item.row._id} item={item} status={status} links={links} />
            ))}
          </tbody>
        </table>
      </div>

      <ul aria-label="Inserts and parallels" className="space-y-2 md:hidden">
        {rows.map((item) => (
          <CardRow key={item.row._id} item={item} status={status} links={links} />
        ))}
      </ul>

      <StepFooter nextLabel="Next" onNext={go.next} />
    </div>
  );
}
