import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import * as Sentry from "@sentry/react";
import { ArchiveBoxIcon } from "@heroicons/react/24/outline";
import { ChevronRightIcon } from "@heroicons/react/20/solid";
import { usePaginatedQuery as useStreamedQuery } from "convex-helpers/react";
import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { variantWords } from "@/lib/collection/variant-words";
import { FOCUS } from "../../prototypes/p1/ui";
import CardRowGroup, { type RowActions } from "../CardRows";
import { LoadingNote, SkeletonBars } from "../catalog/Skeleton";
import { toCardWithPath, toCopy } from "../data/convexStore";
import { compareCardNumbers, setAndVariant } from "../data/labels";
import { useContainers } from "../data/store";
import type { Card, Copy, VariantKind } from "../data/types";
import { ChecklistPriceLine, StockFilter, useChecklistHold } from "../inventory/InventoryChecklist";
import QuantityRow, { QuantityHeader } from "../inventory/QuantityRow";
import { useQuickEntry } from "../inventory/QuickEntry";
import { RunRows } from "./AddCardsChecklist";

/** Asked for a page at a time; each read is capped on the server too. */
export const CHECKLIST_PAGE = 20;
export const SECTION_PAGE = 50;
export const SAVED_PAGE = 50;

/** How far below (or above) the panel's scroll box a section starts loading. */
const NEAR_MARGIN = "400px 0px";

type PanelCard = FunctionReturnType<typeof api.intakeChecklistPanel.savedRunCards>["page"][number];
type StockEntry = FunctionReturnType<typeof api.intakeChecklistPanel.stockChecklists>["page"][number];
type Homes = NonNullable<Parameters<typeof toCopy>[1]>;

/** One row of a list: a card and the collector's lines of it. */
interface PanelRow {
  card: Card;
  copies: Copy[];
}

// ---------------------------------------------------------------------------
// Naming a checklist
// ---------------------------------------------------------------------------

const KIND_ORDER: Record<VariantKind, number> = { base: 0, insert: 1, parallel: 2, other: 3 };

/** How a checklist is named and ordered here. */
export interface ChecklistName {
  /** "2024 Topps Chrome", "2024 Topps Chrome Gold Refractor". */
  title: string;
  /** "Baseball, Topps". Two sports can share a title. */
  where: string;
  /** Sport, season, brand, set, then the set's Base before its other versions. */
  order: readonly [string, string, string, string, number];
}

export function checklistName({ set, variant }: Pick<StockEntry, "set" | "variant">): ChecklistName {
  const words = variantWords({ ...variant, insertName: variant.insert?.name ?? null });
  const sport = set.sport?.name ?? "";
  const brand = set.manufacturerBrandUnknown ? "" : (set.manufacturer?.name ?? "");
  return {
    title: setAndVariant({ set, variant: words }),
    where: [sport, brand].filter(Boolean).join(", "),
    order: [sport, set.season, brand, set.name, KIND_ORDER[words.kind]],
  };
}

export function compareChecklists(a: ChecklistName, b: ChecklistName): number {
  const text = (x: string, y: string) => x.localeCompare(y, undefined, { numeric: true });
  return (
    text(a.order[0], b.order[0]) ||
    text(a.order[1], b.order[1]) ||
    text(a.order[2], b.order[2]) ||
    text(a.order[3], b.order[3]) ||
    a.order[4] - b.order[4] ||
    text(a.title, b.title)
  );
}

/** The title, with where it sits only when another listed checklist reads the same. */
export function distinctName(one: ChecklistName, all: readonly ChecklistName[]): string {
  const shared = all.some((other) => other !== one && other.title === one.title);
  return shared && one.where ? `${one.title}, ${one.where}` : one.title;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Asks for every page (a page may be empty and not done). True once the first
 * full read is in, and it stays true: a later live update never puts the
 * skeleton back over rows the collector is working in.
 */
export function useAllPages(
  { status, loadMore }: { status: string; loadMore: (numItems: number) => void },
  size: number,
): boolean {
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(size);
  }, [status, loadMore, size]);
  const [read, setRead] = useState(false);
  if (status === "Exhausted" && !read) setRead(true);
  return status === "Exhausted" || (read && status !== "LoadingFirstPage");
}

/** The shelf, as copies read their home's kind and name; `undefined` while it loads. */
function useHomes(): Homes | undefined {
  const containers = useContainers();
  return useMemo(() => (containers ? new Map(containers.map((c) => [c.id, c])) : undefined), [containers]);
}

/** The server's pages as rows: each card once, a card with no place in the catalog left out. */
function panelRows(results: readonly PanelCard[], homes: Homes | undefined): PanelRow[] {
  const byCard = new Map<string, PanelRow>();
  for (const row of results) {
    const card = toCardWithPath(row.card);
    if (card) byCard.set(card.id, { card, copies: row.copies.map((copy) => toCopy(copy, homes)) });
  }
  return [...byCard.values()].sort(
    (a, b) => a.card.sortOrder - b.card.sortOrder || compareCardNumbers(a.card.cardNumber, b.card.cardNumber),
  );
}

/** True once the element has come near the panel's scroll box; then it stays true. */
function useNear(): [boolean, (el: Element) => (() => void) | undefined] {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  const watch = useCallback((el: Element) => {
    if (typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setNear(true);
        observer.disconnect();
      },
      { root: el.closest("[data-run-scroll]"), rootMargin: NEAR_MARGIN },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [near, watch];
}

/**
 * A ref for a part of the list that can leave on its own (its last card goes,
 * its last copy is taken out): if the keyboard is inside as it goes, it moves
 * to `home` instead of falling to the page.
 */
function useKeepsFocus(home: RefObject<HTMLElement | null>) {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el) return undefined;
      return () => {
        if (el.contains(document.activeElement)) home.current?.focus({ preventScroll: true });
      };
    },
    [home],
  );
}

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

/** A read that fails takes its own part of the screen, never the page, and offers another go. */
export function LoadBoundary({ message, retryLabel, children }: { message: string; retryLabel: string; children: ReactNode }) {
  return (
    <Sentry.ErrorBoundary
      fallback={({ resetError }) => (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-notice-danger-ink">
            {message}
          </p>
          <NeonButton
            type="button"
            variant="secondary"
            outline
            aria-label={retryLabel}
            className={`${FOCUS} max-sm:min-h-11`}
            onClick={resetError}
          >
            Try again
          </NeonButton>
        </div>
      )}
    >
      {children}
    </Sentry.ErrorBoundary>
  );
}

const EMPTY_LINE = "rounded-md border border-dashed border-rule-strong px-3 py-2 text-sm text-ink-3";

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

export interface WidePickChecklistProps {
  runId: Id<"intakeRuns">;
  /** The run's home: a box lists what is in stock, a binder what this run saved. */
  homeKind: "box" | "binder";
  /** The run's `homeId`: where a box raise lands, or the binder the rows read and file into. */
  homeId: string;
  /** The pick as the run names it ("2024 Topps", "Any sport"); the heading is "Checklist, <title>". */
  title: string | null;
  /** The card whose drawer is open (the page's `detail=`), ringed in its row. */
  selectedCardId: string | null;
}

/**
 * NEO-939 — the list below the lanes on a run whose pick is above one checklist
 * (`intakeRuns.scope`). A single-checklist run keeps `./AddCardsChecklist`.
 *
 *  - A box run lists the cards in stock inside the pick, a section per
 *    checklist. A section reads its cards only once it is opened or scrolled
 *    near. The rows are the Checklists tab's quantity rows, held by the same
 *    price and condition rule.
 *  - A binder run lists the cards this run saved, grouped by checklist, with
 *    the collection's rows.
 *
 * The rows come from more than one checklist, so each is named in full, as a
 * search result's is.
 */
export default function WidePickChecklist({
  runId,
  homeKind,
  homeId,
  title,
  selectedCardId,
}: WidePickChecklistProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <RunRows key={runId} side={homeKind === "box" ? "inventory" : "collection"} homeId={homeId}>
      {(actions) => (
        <section aria-labelledby={headingId} className="space-y-4 rounded-lg bg-raised p-4 text-ink shadow-offset sm:p-6">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="rounded-sm text-xl font-semibold wrap-anywhere focus-outline"
          >
            {title ? `Checklist, ${title}` : "Checklist"}
          </h3>
          <LoadBoundary message="Couldn't load this list." retryLabel="Try again to load this list">
            {homeKind === "box" ? (
              <InStockChecklists
                runId={runId}
                actions={actions}
                selectedCardId={selectedCardId}
                headingRef={headingRef}
              />
            ) : (
              <SavedCards
                runId={runId}
                homeId={homeId}
                actions={actions}
                selectedCardId={selectedCardId}
                headingRef={headingRef}
              />
            )}
          </LoadBoundary>
        </section>
      )}
    </RunRows>
  );
}

interface ListProps {
  runId: Id<"intakeRuns">;
  actions: RowActions;
  selectedCardId: string | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

// ---------------------------------------------------------------------------
// Box runs: in stock, by checklist
// ---------------------------------------------------------------------------

function InStockChecklists({ runId, actions, selectedCardId, headingRef }: ListProps) {
  const { box } = useQuickEntry();
  const pages = useStreamedQuery(
    api.intakeChecklistPanel.stockChecklists,
    { runId },
    { initialNumItems: CHECKLIST_PAGE },
  );
  const loaded = useAllPages(pages, CHECKLIST_PAGE);
  const listed = useMemo(() => {
    const byVariant = new Map(pages.results.map((entry) => [entry.variant._id, entry]));
    return [...byVariant.values()]
      .map((entry) => ({ entry, name: checklistName(entry) }))
      .sort((a, b) => compareChecklists(a.name, b.name));
  }, [pages.results]);
  const names = listed.map((item) => item.name);
  const none = loaded && listed.length === 0;

  return (
    <div className="space-y-4">
      {box && (
        <p className="flex items-center gap-1.5 text-sm text-ink-2">
          <ArchiveBoxIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-neon-yellow-text" />
          <span className="min-w-0 wrap-anywhere">
            Adding to <span className="font-semibold text-ink">{box.name}</span>
          </span>
        </p>
      )}
      <StockFilter value="in" onChange={() => {}} locked />
      {/* One status from the start: reading, then the count or the empty line. */}
      <p role="status" className={none ? EMPTY_LINE : "text-xs tabular-nums text-ink-3"}>
        {!loaded
          ? "Dealing out the checklists…"
          : none
            ? "Nothing from this pick is in stock yet."
            : `${listed.length} ${listed.length === 1 ? "checklist" : "checklists"} in stock`}
      </p>
      {listed.length > 0 && (
        <ul className="space-y-3">
          {listed.map(({ entry, name }) => (
            <StockSection
              key={entry.variant._id}
              runId={runId}
              entry={entry}
              name={distinctName(name, names)}
              heading={name}
              actions={actions}
              selectedCardId={selectedCardId}
              panelHeadingRef={headingRef}
            />
          ))}
        </ul>
      )}
      {!loaded && (
        <div aria-busy="true">
          <SkeletonBars rows={3} />
        </div>
      )}
    </div>
  );
}

/** "3 cards, 4 copies"; "At least …" when the server stopped counting. */
export function stockCount({ cards, copies, countCapped }: Pick<StockEntry, "cards" | "copies" | "countCapped">): string {
  const words = `${cards} ${cards === 1 ? "card" : "cards"}, ${copies} ${copies === 1 ? "copy" : "copies"}`;
  return countCapped ? `At least ${words}` : words;
}

function StockSection({
  runId,
  entry,
  name,
  heading,
  actions,
  selectedCardId,
  panelHeadingRef,
}: {
  runId: Id<"intakeRuns">;
  entry: StockEntry;
  /** What names this checklist's controls; see `distinctName`. */
  name: string;
  heading: ChecklistName;
  actions: RowActions;
  selectedCardId: string | null;
  panelHeadingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const [near, watch] = useNear();
  /** The collector's own open or shut; until they press, coming near opens it. */
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? near;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const bodyId = useId();
  const countId = useId();
  const keepFocus = useKeepsFocus(panelHeadingRef);
  const itemRef = useCallback(
    (el: HTMLLIElement | null) => {
      if (!el) return undefined;
      const stopWatching = watch(el);
      const leaving = keepFocus(el);
      return () => {
        stopWatching?.();
        leaving?.();
      };
    },
    [watch, keepFocus],
  );
  const full = heading.where ? `${heading.title}, ${heading.where}` : heading.title;

  return (
    <li ref={itemRef} className="space-y-2 border-t border-rule-strong pt-3">
      <h4>
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          aria-label={full}
          aria-describedby={countId}
          onClick={() => setChoice(!open)}
          className={`flex min-h-11 w-full items-start gap-2 rounded-sm text-left ${FOCUS}`}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={`mt-0.5 h-5 w-5 shrink-0 text-ink-3 motion-safe:transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span className="min-w-0 wrap-anywhere">
            <span className="block font-semibold text-ink">{heading.title}</span>
            {heading.where && <span className="block text-xs text-ink-3">{heading.where}</span>}
          </span>
        </button>
      </h4>
      <p id={countId} className="pl-7 text-xs tabular-nums text-ink-3">
        {stockCount(entry)}
      </p>
      {open ? (
        <div id={bodyId}>
          <LoadBoundary message={`Couldn't load the cards in ${name}.`} retryLabel={`Try again to load ${name}`}>
            <StockCards
              runId={runId}
              variantId={entry.variant._id}
              name={name}
              actions={actions}
              selectedCardId={selectedCardId}
              toggleRef={toggleRef}
            />
          </LoadBoundary>
        </div>
      ) : (
        // Room for the rows to come, so only the sections really near the view start loading.
        choice === null && <div aria-hidden="true" style={{ minHeight: `${Math.min(entry.cards, 12) * 3}rem` }} />
      )}
    </li>
  );
}

function StockCards({
  runId,
  variantId,
  name,
  actions,
  selectedCardId,
  toggleRef,
}: {
  runId: Id<"intakeRuns">;
  variantId: string;
  name: string;
  actions: RowActions;
  selectedCardId: string | null;
  toggleRef: RefObject<HTMLButtonElement | null>;
}) {
  const pages = usePaginatedQuery(
    api.intakeChecklistPanel.stockSectionCards,
    { runId, variantId },
    { initialNumItems: SECTION_PAGE },
  );
  const loaded = useAllPages(pages, SECTION_PAGE);
  const homes = useHomes();
  const hold = useChecklistHold(variantId);
  const rows = useMemo(() => panelRows(pages.results, homes), [pages.results, homes]);
  const rowRef = useKeepsFocus(toggleRef);

  if (!loaded || !homes) {
    return (
      <div aria-busy="true">
        <LoadingNote silent>Dealing out the checklist…</LoadingNote>
        <SkeletonBars rows={3} />
      </div>
    );
  }
  const list = rows.map((row) => row.card);
  return (
    <div className="space-y-2">
      <ChecklistPriceLine variantId={variantId} title={name} hold={hold} />
      {rows.length === 0 ? (
        <p className={EMPTY_LINE}>Nothing from this checklist is in stock yet.</p>
      ) : (
        <div>
          <QuantityHeader />
          <ul data-qty-list="" aria-label={`Quantities, ${name}`} className="space-y-1.5">
            {rows.map(({ card, copies }) => (
              <QuantityRow
                key={card.id}
                card={card}
                copies={copies}
                commonPrice={hold.commonPrice}
                showSet
                onOpen={(copyId, edit) => actions.open(card, copyId, list, edit)}
                isSelected={card.id === selectedCardId}
                raiseHeld={hold.raiseHeld}
                groupRef={rowRef as Ref<HTMLLIElement>}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Binder runs: saved in this run, by checklist
// ---------------------------------------------------------------------------

function SavedCards({ runId, homeId, actions, selectedCardId, headingRef }: ListProps & { homeId: string }) {
  const pages = usePaginatedQuery(
    api.intakeChecklistPanel.savedRunCards,
    { runId },
    { initialNumItems: SAVED_PAGE },
  );
  const loaded = useAllPages(pages, SAVED_PAGE);
  const homes = useHomes();
  const ready = loaded && homes !== undefined;

  const groups = useMemo(() => {
    const byVariant = new Map<string, PanelCard[]>();
    for (const row of pages.results) {
      const variantId = row.card.variant?._id;
      if (!variantId || !row.card.set) continue;
      const rows = byVariant.get(variantId);
      if (rows) rows.push(row);
      else byVariant.set(variantId, [row]);
    }
    return [...byVariant]
      .map(([variantId, results]) => {
        const { set, variant } = results[0].card;
        // The binder the run files into: a line in another one is not this list's.
        const rows = panelRows(results, homes).map((row) => ({
          card: row.card,
          copies: row.copies.filter((copy) => copy.homeId === homeId),
        }));
        return { variantId, name: checklistName({ set: set!, variant: variant! }), rows };
      })
      .filter((group) => group.rows.length > 0)
      .sort((a, b) => compareChecklists(a.name, b.name));
  }, [pages.results, homes, homeId]);

  const names = groups.map((group) => group.name);
  const list = groups.flatMap((group) => group.rows.map((row) => row.card));
  const none = ready && list.length === 0;

  return (
    <div className="space-y-4">
      <p role="status" className={none ? EMPTY_LINE : "text-xs tabular-nums text-ink-3"}>
        {!ready
          ? "Dealing out the saved cards…"
          : none
            ? "No cards saved from this run yet."
            : `${list.length} ${list.length === 1 ? "card" : "cards"} saved in this run`}
      </p>
      {!ready ? (
        <div aria-busy="true">
          <SkeletonBars rows={6} />
        </div>
      ) : (
        groups.map((group) => (
          <SavedGroup
            key={group.variantId}
            heading={group.name}
            name={distinctName(group.name, names)}
            rows={group.rows}
            list={list}
            actions={actions}
            selectedCardId={selectedCardId}
            panelHeadingRef={headingRef}
          />
        ))
      )}
    </div>
  );
}

function SavedGroup({
  heading,
  name,
  rows,
  list,
  actions,
  selectedCardId,
  panelHeadingRef,
}: {
  heading: ChecklistName;
  name: string;
  rows: PanelRow[];
  /** Every saved card in the order shown: what the drawer's ↑ ↓ step through. */
  list: Card[];
  actions: RowActions;
  selectedCardId: string | null;
  panelHeadingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const headingId = useId();
  const ownHeading = useRef<HTMLHeadingElement>(null);
  const groupRef = useKeepsFocus(panelHeadingRef);
  const rowRef = useKeepsFocus(ownHeading);
  return (
    <div ref={groupRef} className="space-y-2 border-t border-rule-strong pt-3">
      <h4
        id={headingId}
        ref={ownHeading}
        tabIndex={-1}
        className="rounded-sm font-semibold text-ink wrap-anywhere focus-outline"
      >
        {heading.title}
        {heading.where && <span className="block text-xs font-normal text-ink-3">{heading.where}</span>}
      </h4>
      <ul aria-label={`Saved cards, ${name}`} className="space-y-1.5">
        {rows.map(({ card, copies }) => (
          <CardRowGroup
            key={card.id}
            card={card}
            copies={copies}
            showSet
            actions={{ ...actions, open: (c, copyId, _list, edit) => actions.open(c, copyId, list, edit) }}
            isSelected={card.id === selectedCardId}
            groupRef={rowRef as Ref<HTMLLIElement>}
          />
        ))}
      </ul>
    </div>
  );
}
