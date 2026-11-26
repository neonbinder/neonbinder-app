import { Fragment, useEffect, useId, useState } from "react";
import { PencilSquareIcon } from "@heroicons/react/24/outline";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import {
  ATTR_COLUMNS,
  INSERT_PARALLELS,
  INSERT_PARENTS,
  ROWS,
  ROW_BY_ID,
  SET_TITLE,
  rowName,
  type AttrColumn,
  type AttrKey,
  type AttrValue,
  type VariantRow,
} from "./fixture";
import { overrideCount, resolveAttr, type AttrOverrides } from "./state";
import { ChoiceChip, OpensLine, Panel, Pill, StandInDialog } from "./ui";

/**
 * Step 4: every variant type's attributes in one grid, before any card is
 * built. Rows are the variant types (parallels nested under their parent),
 * columns are the attributes SetAttributesPanel edits. The set row on top
 * carries down: a cell a row stores itself is filled blue and marked, a cell
 * it takes from above is quiet. A row's name opens a stand-in for the
 * per-variant Attributes panel (SetAttributesPanel reads Convex).
 */

type Grouping = Record<string, string | null>;
type SetAttr = (rowId: string, key: AttrKey, value: AttrValue | null) => void;

const SET_ROW_ID = "set";

function display(value: AttrValue, col: AttrColumn): string {
  if (typeof value === "boolean") return value ? "Yes" : "—";
  if (value === "" || (col.kind === "choice" && value === "None")) return "—";
  return value;
}

/** Rows in reading order: Base, its parallels, each insert, its grouped parallels, then any left top-level. */
function gridRows(grouping: Grouping): Array<{ row: VariantRow; depth: 0 | 1 }> {
  const out: Array<{ row: VariantRow; depth: 0 | 1 }> = [];
  const base = ROWS.find((r) => r.kind === "base")!;
  out.push({ row: base, depth: 0 });
  ROWS.filter((r) => r.kind === "baseParallel").forEach((row) => out.push({ row, depth: 1 }));
  for (const insert of INSERT_PARENTS) {
    out.push({ row: insert, depth: 0 });
    INSERT_PARALLELS.filter((r) => grouping[r.id] === insert.id).forEach((row) => out.push({ row, depth: 1 }));
  }
  INSERT_PARALLELS.filter((r) => !grouping[r.id]).forEach((row) => out.push({ row, depth: 0 }));
  return out;
}

function pathFor(rowId: string, grouping: Grouping): string {
  if (rowId === SET_ROW_ID) return SET_TITLE;
  const row = ROW_BY_ID.get(rowId)!;
  const parentId = row.kind === "insertParallel" ? grouping[rowId] : row.parentId;
  const type = row.variantType;
  if (row.kind === "base") return `${SET_TITLE} › ${type}`;
  return [SET_TITLE, type, ...(parentId && row.kind === "insertParallel" ? [rowName(parentId)] : [])].join(" › ");
}

function AttributesDrawer({
  rowId,
  attrs,
  grouping,
  setAttr,
  onClose,
}: {
  rowId: string;
  attrs: AttrOverrides;
  grouping: Grouping;
  setAttr: SetAttr;
  onClose: () => void;
}) {
  const titleId = useId();
  const name = rowId === SET_ROW_ID ? SET_TITLE : rowName(rowId);
  const isSet = rowId === SET_ROW_ID;

  return (
    <StandInDialog
      drawer
      title={`${name} attributes`}
      titleId={titleId}
      onClose={onClose}
      footer={
        <NeonButton variant="primary" onClick={onClose}>
          Done
        </NeonButton>
      }
    >
      <p className="mb-4 break-words text-sm text-ink-3">{pathFor(rowId, grouping)}</p>
      <ul className="space-y-4">
        {ATTR_COLUMNS.filter((col) => !(isSet && col.key === "autographFormat")).map((col) => {
          const resolved = resolveAttr(rowId, col.key, attrs, grouping);
          const own = resolved.source === "own";
          const fromName =
            typeof resolved.source === "object" ? rowName(resolved.source.from) : resolved.source === "set" && !isSet ? "the set" : null;
          const fieldId = `${titleId}-${col.key}`;
          return (
            <li key={col.key} className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span id={fieldId} className="text-sm font-medium text-ink">
                  {col.label}
                </span>
                {!isSet && (own ? (
                  <button
                    type="button"
                    aria-label={`Use the inherited ${col.label}`}
                    onClick={() => setAttr(rowId, col.key, null)}
                    className="rounded px-1.5 py-0.5 text-xs font-medium text-neon-blue-text underline decoration-dotted hover:decoration-solid focus-outline"
                  >
                    Use inherited
                  </button>
                ) : (
                  <span className="text-xs text-ink-3">From {fromName}</span>
                ))}
              </div>
              <div role="group" aria-labelledby={fieldId} className="flex flex-wrap items-center gap-2">
                {col.kind === "text" && (
                  <Input
                    bare
                    type="text"
                    value={String(resolved.value)}
                    onChange={(event) => setAttr(rowId, col.key, event.target.value)}
                    aria-label={`Value for ${col.label}`}
                    className={`w-full px-2.5 py-1.5 text-sm ${own ? "border-neon-blue-text" : ""}`}
                  />
                )}
                {col.kind === "toggle" && (
                  <ChoiceChip
                    pressed={resolved.value === true}
                    label={`${col.label} on`}
                    onClick={() => setAttr(rowId, col.key, resolved.value !== true)}
                  >
                    {resolved.value === true ? "On" : "Off"}
                  </ChoiceChip>
                )}
                {col.kind === "choice" &&
                  col.options?.map((option) => (
                    <ChoiceChip
                      key={option || "none"}
                      pressed={resolved.value === option}
                      label={`${col.label}: ${option || "not set"}`}
                      onClick={() => setAttr(rowId, col.key, option)}
                    >
                      {option === "" ? "Not set" : option}
                    </ChoiceChip>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>
    </StandInDialog>
  );
}

export default function AttributesStep({
  attrs,
  grouping,
  setAttr,
  onSeen,
}: {
  attrs: AttrOverrides;
  grouping: Grouping;
  setAttr: SetAttr;
  onSeen: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(onSeen, [onSeen]);
  const rows = gridRows(grouping);

  const cell = (rowId: string, col: AttrColumn) => {
    const resolved = resolveAttr(rowId, col.key, attrs, grouping);
    const own = resolved.source === "own";
    const text = display(resolved.value, col);
    return (
      <td
        key={col.key}
        className={`border-b border-row-rule px-3 py-2 align-top text-sm wrap-anywhere ${
          own ? "border-l-2 border-l-neon-blue-text bg-wash-blue font-medium text-ink" : text === "—" ? "text-ink-3" : "text-ink-2"
        }`}
      >
        {text}
        {own && <span className="sr-only"> (set on this row)</span>}
      </td>
    );
  };

  return (
    <div className="space-y-4">
      <OpensLine screen="each variant's Attributes panel" />
      <Panel
        id="set-up-attributes-heading"
        title="Attributes"
        aside={<Pill tone="quiet">Blue cells are set on that row</Pill>}
      >
        <div
          role="group"
          aria-label="Attributes by variant type"
          tabIndex={0}
          className="overflow-x-auto rounded-md border border-rule focus-outline"
        >
          <table className="w-full min-w-[64rem] border-separate border-spacing-0 text-left">
            <caption className="sr-only">
              Attributes for the set and each variant type. A row takes anything it does not set from the row above it.
            </caption>
            <thead className="text-xs text-ink-3">
              <tr>
                <th scope="col" className="sticky left-0 z-10 w-56 border-b border-rule bg-raised-deep px-3 py-2 font-medium">
                  Variant type
                </th>
                {ATTR_COLUMNS.map((col) => (
                  <th key={col.key} scope="col" className="border-b border-rule px-3 py-2 font-medium">
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="bg-chip">
                <th scope="row" className="sticky left-0 z-10 border-b border-rule bg-chip px-3 py-2 text-left">
                  <button
                    type="button"
                    aria-label={`Edit attributes for the whole set`}
                    onClick={() => setEditing(SET_ROW_ID)}
                    className="flex w-full items-center gap-1.5 rounded text-left text-sm font-semibold text-ink focus-outline"
                  >
                    <PencilSquareIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
                    <span className="min-w-0 wrap-anywhere">Whole set (carries down)</span>
                  </button>
                </th>
                {ATTR_COLUMNS.map((col) => cell(SET_ROW_ID, col))}
              </tr>
              {rows.map(({ row, depth }) => (
                <Fragment key={row.id}>
                  <tr className="hover:bg-row-hover">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 border-b border-row-rule bg-raised-deep px-3 py-2 text-left"
                    >
                      <button
                        type="button"
                        aria-label={`Edit attributes for ${row.name}`}
                        onClick={() => setEditing(row.id)}
                        className={`flex w-full items-start gap-1.5 rounded text-left text-sm font-medium text-ink focus-outline ${
                          depth === 1 ? "pl-4" : ""
                        }`}
                      >
                        <PencilSquareIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                        <span className="min-w-0 wrap-anywhere">{row.name}</span>
                        {overrideCount(row.id, attrs) > 0 && (
                          <span className="ml-auto shrink-0 text-xs font-normal text-neon-blue-text">
                            {overrideCount(row.id, attrs)} set
                          </span>
                        )}
                      </button>
                    </th>
                    {ATTR_COLUMNS.map((col) => cell(row.id, col))}
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {editing && (
        <AttributesDrawer
          rowId={editing}
          attrs={attrs}
          grouping={grouping}
          setAttr={setAttr}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
