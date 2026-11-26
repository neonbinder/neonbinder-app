import { useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { PencilSquareIcon } from "@heroicons/react/24/outline";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/primitives/Input";
import SetAttributesPanel, { parallelTitlesSkipText } from "@/components/SetSelector/SetAttributesPanel";
import { EXPECTED_FEATURES, type ExpectedFeature } from "@/convex/features/expectedFeatures";
import { AUTOGRAPH_CHOICE_LABEL, AUTOGRAPH_FORMATS } from "@/components/SetSelector/autograph-format";
import { StepFooter } from "./footer-host";
import { IDS, type DemoStore, type Option, type OptionId } from "./demo-store";
import { parallelSampleTitle } from "./sample-title";
import type { StepProps } from "./step-types";
import { ChoiceChip, Drawer } from "./ui";

/**
 * Step 8: every insert's and parallel's attributes in one grid, before any
 * card is built. A cell saves the moment it changes, through the same
 * mutations the Attributes panel calls, so the grid and the panel (a row's
 * name opens the real SetAttributesPanel in a drawer) always agree.
 *
 * The columns are the panel's own rows: its feature list (`EXPECTED_FEATURES`,
 * filtered the way the panel filters it), the card prefix, "Set name in
 * titles" and the insert's "Parallel titles skip" switch. A few rarely-set
 * features (era, material, language…) stay in the drawer so the grid fits.
 */

type Column =
  | { kind: "prefix" }
  | { kind: "shortName" }
  | { kind: "parallelTitles" }
  | { kind: "autographFormat" }
  | { kind: "feature"; feat: ExpectedFeature };

/** In the panel but not in the grid: the less common ones, set from the drawer. */
const DRAWER_ONLY = new Set([
  "autographed", // the grid asks the one autograph question: the format
  "era",
  "vintage",
  "season",
  "isReprint",
  "isCaseHit",
  "countryOfOrigin",
  "cardSize",
  "cardMaterial",
  "cardThickness",
  "language",
  "eventTournament",
  "conventionEvent",
]);

/** The panel's feature rows (`applicable` there), less the drawer-only ones, in the panel's order. */
function gridColumns(): Column[] {
  const features = EXPECTED_FEATURES.filter(
    (f) => !f.hiddenAtLevels?.includes("set") && f.key !== "autographFormat" && f.key !== "league" && !DRAWER_ONLY.has(f.key),
  );
  const toggles = features.filter((f) => f.inputType === "checkbox" || f.inputType === "toggleOptions");
  const others = features.filter((f) => f.inputType !== "checkbox" && f.inputType !== "toggleOptions");
  return [
    { kind: "prefix" },
    { kind: "shortName" },
    { kind: "parallelTitles" },
    { kind: "autographFormat" },
    ...toggles.map((feat) => ({ kind: "feature" as const, feat })),
    ...others.map((feat) => ({ kind: "feature" as const, feat })),
  ];
}

const COLUMNS = gridColumns();

function headerOf(col: Column): string {
  switch (col.kind) {
    case "prefix":
      return "Card prefix";
    case "shortName":
      return "Set name in titles";
    case "parallelTitles":
      return "Parallel titles";
    case "autographFormat":
      return "Autograph format";
    case "feature":
      return col.feat.label;
  }
}

interface GridRow {
  option: Option;
  depth: 0 | 1;
  isSet?: boolean;
}

function gridRows(store: DemoStore): GridRow[] {
  const rows: GridRow[] = [{ option: store.get(IDS.set)!, depth: 0, isSet: true }];
  rows.push({ option: store.get(IDS.base)!, depth: 0 });
  store.childrenOf("insert", IDS.parallelsType).forEach((option) => rows.push({ option, depth: 1 }));
  for (const insert of store.childrenOf("insert", IDS.insertsType)) {
    rows.push({ option: insert, depth: 0 });
    store.childrenOf("parallel", insert._id).forEach((option) => rows.push({ option, depth: 1 }));
  }
  return rows;
}

function TextCell({
  value,
  label,
  placeholder,
  onSave,
}: {
  value: string;
  label: string;
  placeholder?: string;
  onSave: (next: string) => void;
}) {
  // `null` while the cell is untouched, so it follows the stored value.
  const [edit, setEdit] = useState<string | null>(null);
  const draft = edit ?? value;
  const commit = () => {
    if (edit !== null && edit.trim() !== value) onSave(edit.trim());
    setEdit(null);
  };
  return (
    <Input
      bare
      type="text"
      value={draft}
      placeholder={placeholder}
      aria-label={label}
      onChange={(event) => setEdit(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
      className="w-full min-w-[6rem] px-2 py-1 text-sm"
    />
  );
}

export default function AttributesStep({ go, store }: StepProps & { store: DemoStore }) {
  const setFeature = useMutation(api.selectorOptions.setSelectorOptionFeature);
  const setPrefix = useMutation(api.selectorOptions.setSelectorOptionCardNumberPrefix);
  const setShortName = useMutation(api.selectorOptions.setSelectorOptionListingShortName);
  const setParallelTitles = useMutation(api.selectorOptions.setSelectorOptionParallelsNameThemselves);
  const setFormat = useMutation(api.autographFormat.setAutographFormat);
  const [editing, setEditing] = useState<OptionId | null>(null);
  const rows = gridRows(store);

  const cell = useMemo(
    () =>
      function Cell({ row, col }: { row: GridRow; col: Column }) {
        const o = row.option;
        const name = row.isSet ? "the whole set" : o.value;
        const features = o.features ?? {};
        const cardLevel = !row.isSet; // the set row carries no card prefix or autograph format
        switch (col.kind) {
          case "prefix":
            return cardLevel ? (
              <TextCell
                value={o.metadata?.cardNumberPrefix ?? ""}
                label={`Card prefix for ${name}`}
                onSave={(v) => void setPrefix({ id: o._id, cardNumberPrefix: v })}
              />
            ) : null;
          case "shortName":
            return (
              <TextCell
                value={o.metadata?.listingShortName ?? ""}
                label={`Set name in titles for ${name}`}
                onSave={(v) => void setShortName({ id: o._id, listingShortName: v })}
              />
            );
          case "parallelTitles": {
            const parallels = store.childrenOf("parallel", o._id);
            const insertRole = o.level === "insert" && o.parentId === IDS.insertsType;
            const on = o.metadata?.parallelsNameThemselves === true;
            if (!insertRole || (parallels.length === 0 && !on)) return null;
            const first = parallels[0];
            return (
              <div className="space-y-1">
                <ChoiceChip
                  pressed={on}
                  label={`Parallel titles skip ${o.value}`}
                  onClick={() => void setParallelTitles({ id: o._id, on: !on })}
                >
                  {parallelTitlesSkipText(o.value)}
                </ChoiceChip>
                {on && first && (
                  <p className="text-xs text-ink-3 wrap-anywhere">
                    {`${first.value} cards read: ${parallelSampleTitle(store.chain(o._id), first)}`}
                  </p>
                )}
              </div>
            );
          }
          case "autographFormat":
            return cardLevel ? (
              <div role="group" aria-label={`Autograph format for ${name}`} className="flex flex-wrap gap-1">
                {AUTOGRAPH_FORMATS.map((format) => (
                  <ChoiceChip
                    key={format}
                    pressed={features.autographFormat === format}
                    label={`Autograph format ${format} for ${name}`}
                    onClick={() =>
                      void setFormat({
                        selectorOptionId: o._id,
                        value: features.autographFormat === format ? "" : format,
                      })
                    }
                  >
                    {AUTOGRAPH_CHOICE_LABEL[format]}
                  </ChoiceChip>
                ))}
              </div>
            ) : null;
          case "feature": {
            const { feat } = col;
            const value = features[feat.key] ?? "";
            const save = (next: string) => void setFeature({ selectorOptionId: o._id, key: feat.key, value: next });
            if (feat.inputType === "toggleOptions") {
              const choices = (feat.options ?? []).slice(1);
              return (
                <div role="group" aria-label={`${feat.label} for ${name}`} className="flex flex-wrap gap-1">
                  {choices.map((choice, i) => (
                    <ChoiceChip
                      key={choice}
                      pressed={value === choice}
                      label={`${feat.label} ${choice} for ${name}`}
                      onClick={() => save(value === choice ? "" : choice)}
                    >
                      {feat.toggleLabels?.[i + 1] ?? choice}
                    </ChoiceChip>
                  ))}
                </div>
              );
            }
            if (feat.inputType === "checkbox") {
              return (
                <ChoiceChip
                  pressed={value === "true"}
                  label={`${feat.label} for ${name}`}
                  onClick={() => save(value === "true" ? "" : "true")}
                >
                  {value === "true" ? "Yes" : "No"}
                </ChoiceChip>
              );
            }
            return (
              <TextCell value={value} label={`${feat.label} for ${name}`} onSave={save} />
            );
          }
        }
      },
    [setFeature, setPrefix, setShortName, setParallelTitles, setFormat, store],
  );

  const Cell = cell;
  const buildIt = () => go.next();

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Attributes
      </h2>
      <div
        role="group"
        aria-label="Attributes by insert and parallel"
        tabIndex={0}
        className="overflow-x-auto rounded-md border border-rule focus-outline"
      >
        <table className="w-full min-w-[72rem] border-separate border-spacing-0 text-left">
          <caption className="sr-only">Attributes for the set, each insert and each parallel. A change saves as you make it.</caption>
          <thead className="text-xs text-ink-3">
            <tr>
              <th scope="col" className="sticky left-0 z-10 w-36 border-b border-rule bg-raised-deep px-3 py-2 font-medium sm:w-56">
                Name
              </th>
              {COLUMNS.map((col) => (
                <th key={headerOf(col)} scope="col" className="border-b border-rule px-2 py-2 align-bottom font-medium">
                  {headerOf(col)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.option._id} className={row.isSet ? "bg-chip" : "hover:bg-row-hover"}>
                <th
                  scope="row"
                  className={`sticky left-0 z-10 border-b border-row-rule px-3 py-2 text-left ${row.isSet ? "bg-chip" : "bg-raised-deep"}`}
                >
                  <button
                    type="button"
                    aria-label={`Edit attributes for ${row.isSet ? "the whole set" : row.option.value}`}
                    onClick={() => setEditing(row.option._id)}
                    className={`flex w-full items-start gap-1.5 rounded text-left text-sm font-medium text-ink focus-outline max-sm:min-h-11 ${
                      row.depth === 1 ? "pl-4" : ""
                    }`}
                  >
                    <PencilSquareIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                    <span className="min-w-0 wrap-anywhere">{row.isSet ? "Whole set" : row.option.value}</span>
                  </button>
                </th>
                {COLUMNS.map((col) => (
                  <td key={headerOf(col)} className="border-b border-row-rule px-2 py-1.5 align-top text-sm">
                    <Cell row={row} col={col} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Drawer
          title={`Attributes for ${editing === IDS.set ? "the whole set" : (store.get(editing)?.value ?? "this row")}`}
          onClose={() => setEditing(null)}
        >
          <SetAttributesPanel selectorOptionId={editing} />
        </Drawer>
      )}

      <StepFooter nextLabel="Build it" onNext={buildIt} held={editing !== null} reason="Close the attributes first." />
    </div>
  );
}
