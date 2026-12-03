import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { useMutation, useQuery, type ReactMutation } from "convex/react";
import { ChevronDownIcon, ChevronRightIcon, PencilSquareIcon } from "@heroicons/react/24/outline";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { Input } from "@/components/primitives/Input";
import SetAttributesPanel, {
  setNameInTitlesFor,
  type parallelSampleTitleFor,
} from "@/components/SetSelector/SetAttributesPanel";
import { EXPECTED_FEATURES, type ExpectedFeature } from "@/convex/features/expectedFeatures";
import { AUTOGRAPH_CHOICE_LABEL, AUTOGRAPH_FORMATS, type AutographFormat } from "@/components/SetSelector/autograph-format";
import { VARIANT_STRIPE, type VariantRole } from "@/lib/variants/colours";
import { useMediaQuery } from "@/src/hooks/useMediaQuery";
import { useRowCardCounts } from "./useRowCardCounts";
import { TraitChip } from "@/components/SetSelector/FeatureValueControl";
import { ChoiceChip, ChoiceRadioGroup, Drawer, plural } from "./ui";

/**
 * NEO-681 — step 8: every insert's and parallel's attributes in one grid,
 * before any card is built. A cell saves the moment it changes, through the
 * same mutations the Attributes panel calls, so the grid and the panel (a
 * row's name opens the real SetAttributesPanel in a drawer) always agree.
 *
 * The columns are the panel's own rows: its feature list (`EXPECTED_FEATURES`,
 * filtered the way the panel filters it), "Set name in titles" and the
 * insert's "Self Titled Parallels" switch (NEO-619). A few rarely-set features
 * (era, material, language…) stay in the drawer so the grid fits. NEO-710
 * (Jason): Release Date, Total Cards and Card prefix are not useful in the main
 * body, so they live in the drawer (the panel) only, and Print run (the default
 * for new cards) takes their place.
 *
 * The rows are read live from the set's own tree (`getSelectorOptionById`,
 * `getInsertTreeByVariantType`, `getSelectorOptions`), so the real wizard and
 * its demo (a fake Convex client answering the same queries) share this file.
 * Nothing is stored here.
 */

type Row = Doc<"selectorOptions">;
/** A row of a title chain, as the panel's title helpers read it. */
type ChainRow = Parameters<typeof parallelSampleTitleFor>[1][number];

type Column =
  | { kind: "shortName" }
  | { kind: "parallelTitles" }
  | { kind: "autographFormat" }
  | { kind: "traits"; feats: ExpectedFeature[] }
  | { kind: "feature"; feat: ExpectedFeature };

/**
 * NEO-710 (Jason): the traits that share one wrapping row of chips after the autograph format,
 * in this order: SP and SSP (the two options of Short Print), then Case Hit, Prospect, Relic.
 * Vintage is worked out from the year and Reprint stays in the drawer.
 */
const TRAIT_KEYS = ["shortPrint", "isCaseHit", "isProspect", "isRelic"] as const;

/** In the panel but not in the grid: the less common ones, set from the drawer. */
const DRAWER_ONLY = new Set([
  "autographed", // the grid asks the one autograph question: the format
  "era",
  "vintage",
  "season",
  "isReprint",
  "countryOfOrigin",
  "cardSize",
  "cardMaterial",
  "cardThickness",
  "language",
  "eventTournament",
  "conventionEvent",
  "releaseDate", // NEO-710: not useful in the grid's body; the drawer keeps it
  "totalCardCount", // NEO-710: ditto; Build it still fills the empty ones
]);

/** The panel's feature rows (`applicable` there), less the drawer-only ones, in the panel's order. */
function gridColumns(): Column[] {
  const features = EXPECTED_FEATURES.filter(
    (f) =>
      !f.hiddenAtLevels?.includes("set") &&
      f.key !== "autographFormat" &&
      f.key !== "league" &&
      !DRAWER_ONLY.has(f.key) &&
      !(TRAIT_KEYS as readonly string[]).includes(f.key),
  );
  const traits = TRAIT_KEYS.flatMap((key) => EXPECTED_FEATURES.filter((f) => f.key === key));
  const toggles = features.filter((f) => f.inputType === "checkbox" || f.inputType === "toggleOptions");
  const others = features.filter((f) => f.inputType !== "checkbox" && f.inputType !== "toggleOptions");
  return [
    { kind: "shortName" },
    { kind: "parallelTitles" },
    { kind: "autographFormat" },
    { kind: "traits", feats: traits },
    ...toggles.map((feat) => ({ kind: "feature" as const, feat })),
    ...others.map((feat) => ({ kind: "feature" as const, feat })),
  ];
}

const COLUMNS = gridColumns();

function headerOf(col: Column): string {
  switch (col.kind) {
    case "shortName":
      return "Set name in titles";
    case "parallelTitles":
      return "Parallel titles";
    case "autographFormat":
      return "Autograph format";
    case "traits":
      return "Traits";
    case "feature":
      return col.feat.label;
  }
}

interface GridRow {
  option: Row;
  depth: 0 | 1;
  isSet?: boolean;
  /** An insert under the Insert variant type: the row the "Self Titled Parallels" switch belongs to. */
  insertRole?: boolean;
  /** An insert's parallels, in their own order. */
  parallels: readonly Row[];
  /**
   * The Pick List's divider role for the row's stripe (NEO-681): the Base, a Base parallel, an
   * insert, an insert's parallel. The whole-set row has none.
   */
  role: VariantRole | null;
  /** The row a parallel sits beneath (the Base or an insert): the row whose toggle hides it. */
  parentId?: Id<"selectorOptions">;
  /** How many parallel rows sit beneath this one (Base and inserts); the toggle's count. */
  parallelCount: number;
  /**
   * Root first, ending at this row. An insert row's chain feeds the parallel sample title; the
   * set's, the Base's and an insert's feed the "Set name in titles" placeholder.
   */
  chain?: ChainRow[];
}

const NO_ROWS: readonly Row[] = [];

/** What a cell saves through: the Attributes panel's own mutations. */
interface GridActions {
  setFeature: ReactMutation<typeof api.selectorOptions.setSelectorOptionFeature>;
  setShortName: ReactMutation<typeof api.selectorOptions.setSelectorOptionListingShortName>;
  setParallelTitles: ReactMutation<typeof api.selectorOptions.setSelectorOptionParallelsNameThemselves>;
  setFormat: ReactMutation<typeof api.autographFormat.setAutographFormat>;
}

function TextCell({
  value,
  label,
  placeholder,
  wide,
  numeric,
  onSave,
}: {
  value: string;
  label: string;
  placeholder?: string;
  /** Room for a whole title description (the "Set name in titles" cell), not the 6rem of a short value. */
  wide?: boolean;
  /** A whole-number value (a count, a print run): phones open the numeric keypad. */
  numeric?: boolean;
  onSave: (next: string) => void;
}) {
  // `null` while the cell is untouched, so it follows the stored value.
  const [edit, setEdit] = useState<string | null>(null);
  // The placeholder, once focus has filled it in as text (an empty cell only): left as it
  // came it is a suggestion, not something the admin typed, so it is not saved by leaving.
  const [filled, setFilled] = useState<string | null>(null);
  // Set when focus fills the suggestion; the first mouseup after it re-selects (a click's mouseup can collapse the selection).
  const justFilled = useRef(false);
  const draft = edit ?? value;
  const commit = () => {
    if (edit !== null && edit.trim() !== value && edit !== filled) onSave(edit.trim());
    setEdit(null);
    setFilled(null);
    justFilled.current = false;
  };
  return (
    <Input
      bare
      type="text"
      value={draft}
      placeholder={placeholder}
      aria-label={label}
      inputMode={numeric ? "numeric" : undefined}
      onChange={(event) => setEdit(event.target.value)}
      onFocus={(event) => {
        // Jason, 2026-11-26: clicking into an empty cell fills its placeholder in as real, editable text.
        if (edit === null && value === "" && placeholder) {
          setEdit(placeholder);
          setFilled(placeholder);
          // Selected, so typing replaces the suggestion (after the fill has rendered).
          const input = event.currentTarget;
          justFilled.current = true;
          requestAnimationFrame(() => input.select());
        }
      }}
      onMouseUp={(event) => {
        // A pointer click can collapse the selection on mouseup: select again, once, so typing replaces the suggestion.
        if (justFilled.current) {
          justFilled.current = false;
          event.currentTarget.select();
        }
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        justFilled.current = false;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
      className={`w-full px-2 py-1 text-sm placeholder:italic ${wide ? "min-w-[20rem]" : "min-w-[6rem]"} ${
        // The suggestion, still unsaved: it reads like the placeholder until the admin types.
        filled !== null && edit === filled ? "italic text-ink-3" : ""
      }`}
    />
  );
}

/**
 * Whether a column has anything to show for a row: the set row carries no print run (the default
 * for new cards: a card hangs from the Base, an insert or a parallel) or autograph format, and "Self Titled Parallels" belongs to an insert with a parallel beneath
 * it (the panel's own rule, `parallelsSwitchWanted`) or one already on.
 */
function applies(row: GridRow, col: Column): boolean {
  switch (col.kind) {
    case "autographFormat":
      return !row.isSet;
    case "feature":
      return col.feat.key !== "defaultPrintRun" || !row.isSet;
    case "parallelTitles":
      return !!row.insertRole && (row.parallels.length > 0 || row.option.metadata?.parallelsNameThemselves === true);
    default:
      return true;
  }
}

/** A top-level component, so a save (which re-reads the rows) never remounts a cell mid-edit. */
const Cell = memo(function Cell({
  row,
  col,
  actions,
}: {
  row: GridRow;
  col: Column;
  actions: GridActions;
}) {
  const o = row.option;
  const name = row.isSet ? "the whole set" : o.value;
  const features: Record<string, string> = o.features ?? {};
  const cardLevel = !row.isSet; // the set row carries no autograph format
  const [failed, setFailed] = useState<string | null>(null);
  // What a save that reached more than the one row says to a screen reader (the carry-down).
  const [saved, setSaved] = useState("");
  /**
   * A save that fails says so, naming the cell; the draft already reads the stored value again.
   * `copy` words a save that touched more than this row: its own failure line, and a polite line on success.
   */
  const run = (what: string, save: () => Promise<unknown>, copy?: { failed: string; saved: string }) => {
    setFailed(null);
    setSaved("");
    const fail = () => setFailed(copy?.failed ?? `Couldn't save ${what} for ${name}.`);
    const done = () => {
      if (copy) setSaved(copy.saved);
    };
    try {
      save().then(done, fail);
    } catch {
      fail();
    }
  };

  const content = ((): ReactNode => {
    if (!applies(row, col)) return null;
    switch (col.kind) {
      case "shortName":
        return (
          <TextCell
            value={o.metadata?.listingShortName ?? ""}
            label={`Set name in titles for ${name}`}
            // What this row's cards read without one (the drawer's placeholder), so the cell is not blank.
            placeholder={row.chain ? setNameInTitlesFor(o, row.chain, features) : undefined}
            wide
            onSave={(v) => run("Set name in titles", () => actions.setShortName({ id: o._id, listingShortName: v }))}
          />
        );
      case "parallelTitles": {
        const on = o.metadata?.parallelsNameThemselves === true;
        return (
          <ChoiceChip
            pressed={on}
            label={`Self Titled Parallels for ${o.value}`}
            onClick={() => run("Parallel titles", () => actions.setParallelTitles({ id: o._id, on: !on }))}
          >
            <span className="block whitespace-nowrap">Self Titled</span>
            <span className="block whitespace-nowrap">Parallels</span>
          </ChoiceChip>
        );
      }
      case "autographFormat":
        return cardLevel ? (
          <ChoiceRadioGroup
            label={`Autograph format for ${name}`}
            value={features.autographFormat ?? ""}
            options={AUTOGRAPH_FORMATS.map((format) => ({
              value: format,
              label: `Autograph format ${format} for ${name}`,
              children: AUTOGRAPH_CHOICE_LABEL[format],
            }))}
            onChange={(next) => {
              const value = next as "" | AutographFormat;
              // An insert's choice carries down to its parallels: they are set to match, cleared included.
              const carried = row.insertRole ? row.parallels : [];
              run(
                "Autograph format",
                () =>
                  Promise.all([
                    actions.setFormat({ selectorOptionId: o._id, value }),
                    ...carried.map((p) => actions.setFormat({ selectorOptionId: p._id, value })),
                  ]),
                carried.length > 0
                  ? {
                      failed: `Couldn't save Autograph format for ${name} and its parallels. Check each row.`,
                      // Pressing the checked chip clears it (value ""): the line says so.
                      saved: `Autograph format ${value === "" ? "cleared" : "set"} for ${name} and its ${plural(carried.length, "parallel")}.`,
                    }
                  : undefined,
              );
            }}
          />
        ) : null;
      case "traits": {
        // The panel's own chips (TraitChip) in one wrapping row. The visible word never changes;
        // aria-pressed carries the state (SC 2.5.3). Short Print is two chips over one value:
        // pressing the pressed one clears it, as the panel does.
        const chip = "focus-outline min-h-6 max-sm:min-h-11";
        return (
          <div role="group" aria-label={`Traits for ${name}`} className="flex min-w-[13rem] flex-wrap gap-1">
            {col.feats.flatMap((feat) => {
              const value = features[feat.key] ?? "";
              const save = (next: string) =>
                run(feat.label, () => actions.setFeature({ selectorOptionId: o._id, key: feat.key, value: next }));
              if (feat.inputType === "toggleOptions") {
                return (feat.options ?? []).slice(1).map((choice, i) => (
                  <TraitChip
                    key={`${feat.key}-${choice}`}
                    pressed={value === choice}
                    ariaLabel={`${feat.label} ${choice} for ${name}`}
                    className={chip}
                    onClick={() => save(value === choice ? "" : choice)}
                  >
                    {feat.toggleLabels?.[i + 1] ?? choice}
                  </TraitChip>
                ));
              }
              return [
                <TraitChip
                  key={feat.key}
                  pressed={value === "true"}
                  ariaLabel={`${feat.label} for ${name}`}
                  className={chip}
                  onClick={() => save(value === "true" ? "" : "true")}
                >
                  {feat.label}
                </TraitChip>,
              ];
            })}
          </div>
        );
      }
      case "feature": {
        const { feat } = col;
        const value = features[feat.key] ?? "";
        const save = (next: string) =>
          run(feat.label, () => actions.setFeature({ selectorOptionId: o._id, key: feat.key, value: next }));
        if (feat.inputType === "toggleOptions") {
          const choices = (feat.options ?? []).slice(1);
          return (
            <ChoiceRadioGroup
              label={`${feat.label} for ${name}`}
              value={value}
              options={choices.map((choice, i) => ({
                value: choice,
                label: `${feat.label} ${choice} for ${name}`,
                children: feat.toggleLabels?.[i + 1] ?? choice,
              }))}
              onChange={save}
            />
          );
        }
        if (feat.inputType === "checkbox") {
          // The visible word never changes; aria-pressed carries the state (SC 2.5.3).
          return (
            <ChoiceChip
              pressed={value === "true"}
              label={`${feat.label} Yes for ${name}`}
              onClick={() => save(value === "true" ? "" : "true")}
            >
              Yes
            </ChoiceChip>
          );
        }
        return (
          <TextCell
            value={value}
            label={`${feat.label} for ${name}`}
            numeric={feat.numeric}
            onSave={save}
          />
        );
      }
    }
  })();

  if (content === null) return null;
  return (
    <>
      {content}
      {/* Always mounted, so the carry-down's result is announced when it lands; nothing visible. */}
      {col.kind === "autographFormat" && row.insertRole && (
        <p role="status" className="sr-only">
          {saved}
        </p>
      )}
      {failed && (
        <p role="alert" className="mt-1 text-xs text-neon-pink-text wrap-anywhere">
          {failed}
        </p>
      )}
    </>
  );
});

/**
 * The stripe down a row's left edge, copied from the Pick List's own (`VARIANT_STRIPE`, the same
 * colour roles in both themes). Colour is never the only cue: the row is also named and indented.
 * The whole-set row has no role and no stripe.
 */
function RoleStripe({ role, className }: { role: VariantRole | null; className: string }) {
  if (!role) return null;
  return <span aria-hidden="true" className={`absolute rounded-sm border ${className} ${VARIANT_STRIPE[role]}`} />;
}

/**
 * A view-only fold of a row's parallels (Base, or an insert with parallels). It holds nothing but
 * its own open state, in the grid: no mutation, no URL, no storage. The visible words are the
 * chevron and the count; the name says what it does and to which row. In `all` mode (the Whole
 * set row's) the words are "all" and it folds every row's parallels at once.
 */
function ParallelsToggle({
  name,
  count,
  all,
  collapsed,
  controls,
  roomy,
  onToggle,
}: {
  name: string;
  count: number;
  /** Folds every row's parallels, not one row's: the visible text is "all" in place of the count. */
  all?: boolean;
  collapsed: boolean;
  /** The element(s) the parallel rows sit in, where they share one (the table); ids, space separated. */
  controls?: string;
  /** A finger-sized target (the phone's cards). */
  roomy?: boolean;
  onToggle: () => void;
}) {
  const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;
  const verb = collapsed ? "Show" : "Hide";
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      aria-controls={controls}
      aria-label={all ? `${verb} all parallels` : `${verb} ${plural(count, "parallel")} of ${name}`}
      onClick={onToggle}
      className={`inline-flex shrink-0 items-center gap-0.5 rounded border border-rule px-1 py-0.5 text-xs text-ink-2 hover:bg-hover-raised focus-outline ${roomy ? "min-h-11 min-w-11 justify-center" : "min-h-6 min-w-6 justify-center"}`}
    >
      <Chevron aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="tabular-nums">{all ? "all" : count.toLocaleString("en-US")}</span>
    </button>
  );
}

/** Rows in runs of the same parent: the parallels under one row share a run, so one element can fold them. */
function runsOf(rows: readonly GridRow[]): Array<{ parentId?: Id<"selectorOptions">; rows: GridRow[] }> {
  const runs: Array<{ parentId?: Id<"selectorOptions">; rows: GridRow[] }> = [];
  for (const row of rows) {
    const last = runs[runs.length - 1];
    if (last && last.parentId === row.parentId) last.rows.push(row);
    else runs.push({ parentId: row.parentId, rows: [row] });
  }
  return runs;
}

export interface AttributesGridProps {
  /** The set. */
  setId: Id<"selectorOptions">;
  /** The set's variant types (absent: the set has none of that kind). */
  baseId?: Id<"selectorOptions">;
  insertTypeId?: Id<"selectorOptions">;
  parallelTypeId?: Id<"selectorOptions">;
  /** True while the drawer is open (the footer holds its Next then). */
  onEditingChange?: (editing: boolean) => void;
  /**
   * Offer each row's card count as its Total Cards (the real wizard, which has the fetches and
   * the checklist's links; the demo does not). The whole-set row offers the Base's count.
   */
  suggestTotals?: boolean;
  /**
   * Handed a function that writes every offered Total Cards still empty (Jason, 2026-11-26: filled
   * in for us). The Attributes step calls it when Build it is pressed.
   */
  fillTotalsRef?: MutableRefObject<(() => void) | null>;
}

export default function AttributesGrid({
  setId,
  baseId,
  insertTypeId,
  parallelTypeId,
  onEditingChange,
  suggestTotals = false,
  fillTotalsRef,
}: AttributesGridProps) {
  const setFeature = useMutation(api.selectorOptions.setSelectorOptionFeature);
  const setShortName = useMutation(api.selectorOptions.setSelectorOptionListingShortName);
  const setParallelTitles = useMutation(api.selectorOptions.setSelectorOptionParallelsNameThemselves);
  const setFormat = useMutation(api.autographFormat.setAutographFormat);
  const [editing, setEditing] = useState<Id<"selectorOptions"> | null>(null);
  // The rows whose parallels are open: every row starts collapsed, rows that load later included.
  // A view only: never saved, never in the URL.
  const [expanded, setExpanded] = useState<ReadonlySet<Id<"selectorOptions">>>(() => new Set());
  const foldId = useId();
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onEditingChange?.(editing !== null);
  }, [editing, onEditingChange]);

  const set = useQuery(api.selectorOptions.getSelectorOptionById, { id: setId });
  const setChain = useQuery(api.selectorOptions.getAncestorChain, { id: setId });
  const base = useQuery(api.selectorOptions.getSelectorOptionById, baseId ? { id: baseId } : "skip");
  const insertType = useQuery(
    api.selectorOptions.getSelectorOptionById,
    insertTypeId ? { id: insertTypeId } : "skip",
  );
  const insertTree = useQuery(
    api.selectorOptions.getInsertTreeByVariantType,
    insertTypeId ? { variantTypeId: insertTypeId } : "skip",
  );
  const parallelType = useQuery(
    api.selectorOptions.getSelectorOptionById,
    parallelTypeId ? { id: parallelTypeId } : "skip",
  );
  const baseParallels = useQuery(
    api.selectorOptions.getSelectorOptions,
    parallelTypeId ? { level: "insert", parentId: parallelTypeId } : "skip",
  );

  const actions = useMemo<GridActions>(
    () => ({ setFeature, setShortName, setParallelTitles, setFormat }),
    [setFeature, setShortName, setParallelTitles, setFormat],
  );

  const ready =
    set !== undefined &&
    setChain !== undefined &&
    (!baseId || base !== undefined) &&
    (!insertTypeId || (insertType !== undefined && insertTree !== undefined)) &&
    (!parallelTypeId || (parallelType !== undefined && baseParallels !== undefined));

  const rows = useMemo<GridRow[]>(() => {
    if (!ready || !set) return [];
    const out: GridRow[] = [
      { option: set, depth: 0, isSet: true, parallels: NO_ROWS, role: null, parallelCount: 0, chain: setChain },
    ];
    if (base) {
      out.push({
        option: base,
        depth: 0,
        parallels: NO_ROWS,
        role: "base",
        parallelCount: baseParallels?.length ?? 0,
        chain: [...(setChain ?? []), base],
      });
    }
    for (const option of baseParallels ?? []) {
      // A parallel's chain, root first: the set's own, the Parallel variant type, the parallel.
      out.push({
        option,
        depth: 1,
        parallels: NO_ROWS,
        role: "parallel",
        parentId: base?._id,
        parallelCount: 0,
        chain: [...(setChain ?? []), ...(parallelType ? [parallelType] : []), option],
      });
    }
    // Inserts read A to Z in this grid; each keeps its own parallels beneath it, in their own order.
    const insertsAtoZ = [...(insertTree ?? [])].sort((a, b) =>
      a.insert.value.localeCompare(b.insert.value, undefined, { sensitivity: "base", numeric: true }),
    );
    for (const { insert, parallels } of insertsAtoZ) {
      // The insert's chain, root first: the set's own, the Insert variant type, the insert.
      const chain: ChainRow[] = [...(setChain ?? []), ...(insertType ? [insertType] : []), insert];
      out.push({ option: insert, depth: 0, insertRole: true, parallels, role: "insert", parallelCount: parallels.length, chain });
      for (const option of parallels) {
        out.push({
          option,
          depth: 1,
          parallels: NO_ROWS,
          role: "insertParallel",
          parentId: insert._id,
          parallelCount: 0,
          chain: [...chain, option],
        });
      }
    }
    return out;
  }, [ready, set, setChain, base, baseParallels, parallelType, insertTree, insertType]);

  // Each row's card count (checklist, else the marketplace's), offered as its Total Cards. The set row has
  // no cards of its own; it offers the Base's count.
  const countable = useMemo(() => rows.filter((row) => !row.isSet).map((row) => row.option), [rows]);
  const counts = useRowCardCounts(setId, countable, suggestTotals);
  const suggestedTotalOf = useCallback(
    (row: GridRow): number | undefined => counts.get(row.isSet ? (baseId ?? "") : row.option._id),
    [counts, baseId],
  );
  useEffect(() => {
    if (!fillTotalsRef) return;
    fillTotalsRef.current = () => {
      for (const row of rows) {
        const count = suggestedTotalOf(row);
        if ((row.option.features?.totalCardCount ?? "") !== "" || count === undefined) continue;
        // Fire and forget: the Build step is already open by the time these land, and a row that did not save stays empty.
        void actions
          .setFeature({ selectorOptionId: row.option._id, key: "totalCardCount", value: String(count), onlyIfEmpty: true })
          .catch(() => undefined);
      }
    };
    return () => {
      fillTotalsRef.current = null;
    };
  }, [fillTotalsRef, rows, suggestedTotalOf, actions]);

  // Phone: a card per row, each cell under its heading. From tablet up: the table.
  const phone = useMediaQuery("(max-width: 47.99rem)");

  // A fade on the scroller's right edge while there is more to scroll to.
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [moreRight, setMoreRight] = useState(false);
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (el) setMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, ready, phone, rows.length]);

  if (!ready) {
    return <p className="text-sm text-ink-3">Loading…</p>;
  }

  const editingRow = editing ? rows.find((row) => row.option._id === editing) : undefined;
  const editingName = editingRow ? (editingRow.isSet ? "the whole set" : editingRow.option.value) : "this row";

  const toggleFold = (id: Id<"selectorOptions">) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const isFolded = (row: GridRow) => !expanded.has(row.option._id);
  const runId = (parentId: Id<"selectorOptions">) => `${foldId}-parallels-${parentId}`;
  // Every row with parallels beneath it: what the Whole set row's "all" toggle opens and closes.
  const foldableIds = rows.filter((row) => row.parallelCount > 0).map((row) => row.option._id);
  const allOpen = foldableIds.length > 0 && foldableIds.every((id) => expanded.has(id));
  // Open all, unless all are already open; then close all.
  const toggleAll = () => setExpanded(allOpen ? new Set() : new Set(foldableIds));
  const toggleOf = (row: GridRow, controls?: string, roomy?: boolean) =>
    row.isSet && foldableIds.length > 0 ? (
      <ParallelsToggle
        name="the whole set"
        count={foldableIds.length}
        all
        collapsed={!allOpen}
        controls={controls === undefined ? undefined : foldableIds.map(runId).join(" ")}
        roomy={roomy}
        onToggle={toggleAll}
      />
    ) : row.parallelCount > 0 ? (
      <ParallelsToggle
        name={row.option.value}
        count={row.parallelCount}
        collapsed={isFolded(row)}
        controls={controls}
        roomy={roomy}
        onToggle={() => toggleFold(row.option._id)}
      />
    ) : null;

  const openDrawer = (event: { currentTarget: HTMLElement }, id: Id<"selectorOptions">) => {
    openerRef.current = event.currentTarget;
    setEditing(id);
  };

  return (
    <>
      {phone ? (
        <ul aria-label="Attributes by insert and parallel" className="space-y-2">
          {rows.map((row) => {
            const name = row.isSet ? "the whole set" : row.option.value;
            return (
              <li
                key={row.option._id}
                hidden={!!row.parentId && !expanded.has(row.parentId)}
                className={`relative rounded-md border border-rule p-3 ${row.isSet ? "bg-chip" : ""} ${row.depth === 1 ? "ml-3" : ""}`}
              >
                <RoleStripe role={row.role} className="inset-y-2 left-0 w-1.5" />
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    aria-label={`Edit attributes for ${name}`}
                    onClick={(event) => openDrawer(event, row.option._id)}
                    className="flex min-h-11 min-w-0 flex-1 items-start gap-1.5 rounded text-left text-sm font-medium text-ink focus-outline"
                  >
                    <PencilSquareIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                    <span className="min-w-0 wrap-anywhere">{row.isSet ? "Whole set" : row.option.value}</span>
                  </button>
                  {toggleOf(row, undefined, true)}
                </div>
                <div className="mt-2 space-y-3">
                  {COLUMNS.filter((col) => applies(row, col)).map((col) => (
                    <div key={headerOf(col)}>
                      <p className={`mb-1 text-xs wrap-anywhere ${row.isSet ? "text-ink-2" : "text-ink-3"}`}>{headerOf(col)}</p>
                      <Cell row={row} col={col} actions={actions} />
                    </div>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="relative">
          <div
            ref={scrollerRef}
            role="group"
            aria-label="Attributes by insert and parallel"
            tabIndex={0}
            onScroll={measure}
            className="scroll-pl-40 overflow-x-auto rounded-md border border-rule focus-outline sm:scroll-pl-60"
          >
            <table className="w-full min-w-[72rem] border-separate border-spacing-0 text-left">
              <caption className="sr-only">Attributes for the set, each insert and each parallel. A change saves as you make it.</caption>
              <thead className="text-xs text-ink-3">
                <tr>
                  <th scope="col" className="sticky left-0 z-10 w-36 min-w-36 border-b border-rule bg-raised-deep px-3 py-2 font-medium sm:w-56 sm:min-w-56">
                    Name
                  </th>
                  {COLUMNS.map((col) => (
                    <th
                      key={headerOf(col)}
                      scope="col"
                      className="min-w-28 border-b border-rule px-2 py-2 align-bottom font-medium wrap-break-word"
                    >
                      {headerOf(col)}
                    </th>
                  ))}
                </tr>
              </thead>
              {runsOf(rows).map((run) => (
                <tbody
                  key={run.rows[0].option._id}
                  id={run.parentId ? runId(run.parentId) : undefined}
                  hidden={!!run.parentId && !expanded.has(run.parentId)}
                >
                  {run.rows.map((row) => (
                    <tr key={row.option._id} className={row.isSet ? "bg-chip" : "hover:bg-row-hover"}>
                      <th
                        scope="row"
                        className={`sticky left-0 z-10 border-b border-row-rule px-3 py-2 text-left ${row.isSet ? "bg-chip" : "bg-raised-deep"}`}
                      >
                        <RoleStripe role={row.role} className="inset-y-1 left-0 w-1.5" />
                        <div className="flex items-start gap-1.5">
                          <button
                            type="button"
                            aria-label={`Edit attributes for ${row.isSet ? "the whole set" : row.option.value}`}
                            onClick={(event) => openDrawer(event, row.option._id)}
                            className={`flex min-w-0 flex-1 items-start gap-1.5 rounded text-left text-sm font-medium text-ink focus-outline max-sm:min-h-11 ${
                              row.depth === 1 ? "pl-4" : ""
                            }`}
                          >
                            <PencilSquareIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                            <span className="min-w-0 wrap-anywhere">{row.isSet ? "Whole set" : row.option.value}</span>
                          </button>
                          {toggleOf(row, runId(row.option._id))}
                        </div>
                      </th>
                      {COLUMNS.map((col) => (
                        <td key={headerOf(col)} className="border-b border-row-rule px-2 py-1.5 align-top text-sm">
                          <Cell row={row} col={col} actions={actions} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          {/* More columns off the right edge: the grid fades out instead of stopping at a hard cut. */}
          {moreRight && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-px right-px w-12 rounded-r-md bg-linear-to-l from-raised-deep to-transparent"
            />
          )}
        </div>
      )}

      {editing && (
        <Drawer title={`Attributes for ${editingName}`} onClose={() => setEditing(null)} openerRef={openerRef}>
          <SetAttributesPanel selectorOptionId={editing} embedded />
        </Drawer>
      )}
    </>
  );
}
