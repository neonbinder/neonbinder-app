import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
  type SyntheticEvent,
} from "react";
import * as Sentry from "@sentry/react";
import { ArchiveBoxIcon } from "@heroicons/react/24/outline";
import { ChevronRightIcon } from "@heroicons/react/20/solid";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { variantWords } from "@/lib/collection/variant-words";
import { FOCUS } from "../../prototypes/p1/ui";
import CardRowGroup, { type RowActions } from "../CardRows";
import { LoadingNote, SkeletonBars } from "../catalog/Skeleton";
import { toCardWithPath, toCopy } from "../data/convexStore";
import { compareCardNumbers, setLabel, variantLabel } from "../data/labels";
import { collectionCopiesIn, inventoryCopies, useContainers, useCopiesOf } from "../data/store";
import type { Card, Copy, VariantKind } from "../data/types";
import { ChecklistPriceLine, StockFilter, useChecklistHold } from "../inventory/InventoryChecklist";
import QuantityRow, { QuantityHeader } from "../inventory/QuantityRow";
import { useQuickEntry } from "../inventory/QuickEntry";
import { RunRows } from "./AddCardsChecklist";

/** Asked for a page at a time; each read is capped on the server too. */
export const CHECKLIST_PAGE = 20;
export const SECTION_PAGE = 50;
export const SAVED_PAGE = 50;

/** Cards whose lines are watched live at once: the ones the collector was last at. */
export const WATCHED_CARDS = 30;

/** How far below (or above) the screen a section starts loading. */
const NEAR_MARGIN = "400px 0px";

type PanelCard = FunctionReturnType<typeof api.intakeChecklistPanel.savedRunCards>["page"][number];
type StockEntry = FunctionReturnType<typeof api.intakeChecklistPanel.stockChecklists>["page"][number];
type Homes = NonNullable<Parameters<typeof toCopy>[1]>;

/** A pair of the run that has been saved: the card, and the checklist it is on. */
export interface SavedRow {
  pairId: Id<"placeholderPairs">;
  cardId: Id<"cardChecklist">;
  checklistId: Id<"selectorOptions">;
  /** When its line was saved, or last raised (NEO-1073). */
  savedAt: number;
}

/** One row of a list: a card and the collector's lines of it. */
interface PanelRow {
  card: Card;
  copies: Copy[];
}

// ---------------------------------------------------------------------------
// Naming a checklist
// ---------------------------------------------------------------------------

export const KIND_ORDER: Record<VariantKind, number> = { base: 0, insert: 1, parallel: 2, other: 3 };

/** How a checklist is named and ordered here. */
export interface ChecklistName {
  /** "2024 Topps Chrome Base", "2024 Topps Chrome Gold Refractor": as a matched tile names it. */
  title: string;
  /** "Baseball, Topps". Two sports can share a title. */
  where: string;
  /** Sport, season, brand, set, then the set's Base before its other versions. */
  order: readonly [string, string, string, string, number];
}

export function checklistName({ set, variant, title }: Pick<StockEntry, "set" | "variant" | "title">): ChecklistName {
  const words = variantWords({ ...variant, insertName: variant.insert?.name ?? null });
  const sport = set.sport?.name ?? "";
  const brand = set.manufacturerBrandUnknown ? "" : (set.manufacturer?.name ?? "");
  return {
    // The server's own title, as a matched tile names it; built here only when it sends none.
    title: title ?? `${setLabel(set)} ${variantLabel(words)}`,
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

/** The server's cards as rows: each card once, a card with no place in the catalog left out. */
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

/** A list read once, with the cards read again since laid over it (`null`: gone). */
function readAgain(cards: readonly PanelCard[], again: Readonly<Record<string, PanelCard | null>>): PanelCard[] {
  const byId = new Map<string, PanelCard>(cards.map((row) => [row.card._id, row]));
  for (const [id, row] of Object.entries(again)) {
    if (row) byId.set(id, row);
    else byId.delete(id);
  }
  return [...byId.values()];
}

/**
 * Every page of one list, read once and never subscribed (a page may be empty
 * and not done). `null` once nobody wants the answer any more.
 */
async function readPages<Item>(
  read: (cursor: string | null) => Promise<{ page: Item[]; isDone: boolean; continueCursor: string }>,
  wanted: () => boolean,
): Promise<Item[] | null> {
  const items: Item[] = [];
  let cursor: string | null = null;
  for (;;) {
    const answer: { page: Item[]; isDone: boolean; continueCursor: string } = await read(cursor);
    if (!wanted()) return null;
    items.push(...answer.page);
    if (answer.isDone) return items;
    cursor = answer.continueCursor;
  }
}

/** True while the component is on screen: a late answer for one that has gone is dropped. */
function useAlive(): RefObject<boolean> {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

/**
 * Tells `onSaved` the rows the run has saved since this list started reading.
 * Those saved before then are in its first read.
 */
function useNewSavedRows(savedRows: readonly SavedRow[], onSaved: (rows: SavedRow[]) => void) {
  const handled = useRef<Set<string> | null>(null);
  const tell = useEffectEvent(onSaved);
  useEffect(() => {
    // NEO-1073: a raise moves `savedAt`, and the card is read again.
    const key = (row: SavedRow) => `${row.pairId}:${row.cardId}:${row.savedAt}`;
    if (handled.current === null) {
      handled.current = new Set(savedRows.map(key));
      return;
    }
    const seen = handled.current;
    const rows = savedRows.filter((row) => !seen.has(key(row)));
    if (rows.length === 0) return;
    for (const row of rows) seen.add(key(row));
    tell(rows);
  }, [savedRows]);
}

/** One watched card's lines, live: the drawer's own small read. */
function WatchCard({ cardId, onCopies }: { cardId: string; onCopies: (cardId: string, copies: Copy[]) => void }) {
  const copies = useCopiesOf(cardId);
  useLayoutEffect(() => {
    if (copies) onCopies(cardId, copies);
  }, [cardId, copies, onCopies]);
  return null;
}

/**
 * The lists are read once, so a row the collector works in reads its own lines
 * live from then on: what is typed, its Undo and the card's drawer all show,
 * and a refused write puts the old value back. `watchers` must be rendered.
 */
function useWatchedCards(selectedCardId: string | null) {
  const [watched, setWatched] = useState<readonly string[]>([]);
  const [live, setLive] = useState<Readonly<Record<string, Copy[]>>>({});
  const latest = useRef<readonly string[]>([]);

  const touch = useCallback((cardId: string) => {
    if (latest.current[latest.current.length - 1] === cardId) return;
    latest.current = [...latest.current.filter((id) => id !== cardId), cardId].slice(-WATCHED_CARDS);
    setWatched(latest.current);
  }, []);
  const record = useCallback(
    (cardId: string, copies: Copy[]) =>
      setLive((now) => (now[cardId] === copies ? now : { ...now, [cardId]: copies })),
    [],
  );
  /** Cards just read from the server: what one no longer watched said before is out of date. */
  const forget = useCallback(
    (cardIds: readonly string[]) =>
      setLive((now) => {
        const stale = cardIds.filter((id) => id in now && !latest.current.includes(id));
        if (stale.length === 0) return now;
        const next = { ...now };
        for (const id of stale) delete next[id];
        return next;
      }),
    [],
  );

  // The open card too: the drawer steps through cards no press has reached.
  useEffect(() => {
    if (selectedCardId) touch(selectedCardId);
  }, [selectedCardId, touch]);

  const watchers = watched.map((cardId) => <WatchCard key={cardId} cardId={cardId} onCopies={record} />);
  return { live, touch, forget, watchers };
}

/** A list's handlers: the row a press or the keyboard reaches is watched from then on. */
function watchRows(rows: readonly PanelRow[], touch: (cardId: string) => void) {
  const at = (e: SyntheticEvent<HTMLUListElement>) => {
    const i = Array.from(e.currentTarget.children).findIndex((li) => li.contains(e.target as Node));
    const row = rows[i];
    if (row) touch(row.card.id);
  };
  return { onFocusCapture: at, onPointerDownCapture: at, onClickCapture: at };
}

/** True once the element has come near the screen; then it stays true. */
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
      { rootMargin: NEAR_MARGIN },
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
        if (!el.contains(document.activeElement)) return;
        home.current?.focus({ preventScroll: true });
        // The list scrolls with the page, so `home` can be screens away.
        home.current?.scrollIntoView?.({ block: "nearest" });
      };
    },
    [home],
  );
}

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

/** A read that fails takes its own part of the screen, never the page, and offers another go. */
export function LoadBoundary({
  message,
  retryLabel,
  onRetry,
  className = "",
  children,
}: {
  message: string;
  retryLabel: string;
  /** For the message's box, where it stands in another's layout. */
  className?: string;
  /** What must be forgotten before the next go. */
  onRetry?: () => void;
  children: ReactNode;
}) {
  return (
    <Sentry.ErrorBoundary
      fallback={({ resetError }) => (
        <div className={`flex flex-col items-start gap-3 ${className}`}>
          <p role="alert" className="text-sm text-notice-danger-ink">
            {message}
          </p>
          <NeonButton
            type="button"
            variant="secondary"
            outline
            aria-label={retryLabel}
            className={`${FOCUS} max-sm:min-h-11`}
            onClick={() => {
              onRetry?.();
              resetError();
            }}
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
const COUNT_LINE = "text-xs tabular-nums text-ink-3";

/**
 * A list's one line: reading, then what it holds. Only the reading, the first
 * answer and the empty line are announced; a later count is plain text, so a
 * run of saves never talks over the save notice.
 */
function ListLine({ reading, count, empty }: { reading: string | null; count: string; empty: string | null }) {
  const answer = reading === null ? (empty ?? count) : null;
  const [first, setFirst] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  if (answer !== null && first === null) setFirst(answer);
  else if (answer !== null && first !== null && answer !== first && !moved) setMoved(true);
  const quiet = reading === null && empty === null && (moved || (first !== null && first !== count));
  const said = reading ?? empty ?? (quiet ? "" : count);
  return (
    <>
      <p role="status" className={empty !== null && reading === null ? EMPTY_LINE : quiet ? "sr-only" : COUNT_LINE}>
        {said}
      </p>
      {quiet && <p className={COUNT_LINE}>{count}</p>}
    </>
  );
}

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
  /** The run's saved pairs; each new one is read into the list. */
  savedRows: ReadonlyArray<SavedRow>;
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
 * Each list is read once, page by page, never subscribed: its reads cover the
 * collector's homes, so a subscription would run again on every save. A save
 * reads only what it touched, and a row the collector works in reads its own
 * lines live. A change from elsewhere (a sale) shows the next time the run is
 * opened.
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
  savedRows,
}: WidePickChecklistProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** A run, home or pick change reads the list afresh. */
  const listed = JSON.stringify([runId, homeKind, homeId, title]);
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
          <LoadBoundary key={listed} message="Couldn't load this list." retryLabel="Try again to load this list">
            {homeKind === "box" ? (
              <InStockChecklists
                runId={runId}
                actions={actions}
                selectedCardId={selectedCardId}
                savedRows={savedRows}
                headingRef={headingRef}
              />
            ) : (
              <SavedCards
                runId={runId}
                homeId={homeId}
                actions={actions}
                selectedCardId={selectedCardId}
                savedRows={savedRows}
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
  savedRows: ReadonlyArray<SavedRow>;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

// ---------------------------------------------------------------------------
// Box runs: in stock, by checklist
// ---------------------------------------------------------------------------

/** One open section's cards. */
interface Section {
  /** `null` until every page is in. */
  cards: PanelCard[] | null;
  /** Cards read again since the section was opened. */
  again: Record<string, PanelCard | null>;
  failed?: { error: unknown };
}

const UNREAD: Section = { cards: null, again: {} };

function InStockChecklists({ runId, actions, selectedCardId, savedRows, headingRef }: ListProps) {
  const convex = useConvex();
  const { box } = useQuickEntry();
  const homes = useHomes();
  const alive = useAlive();
  const { live, touch, forget, watchers } = useWatchedCards(selectedCardId);

  const [entries, setEntries] = useState<StockEntry[] | null>(null);
  /** Checklists read again since; `null`: nothing of it is boxed. */
  const [again, setAgain] = useState<Record<string, StockEntry | null>>({});
  const [sections, setSections] = useState<Record<string, Section>>({});
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  /** The sections with rows asked for, each under the ticket of its own read. */
  const reading = useRef(new Map<string, object>());

  useEffect(() => {
    let wanted = true;
    readPages(
      (cursor) =>
        convex.query(api.intakeChecklistPanel.stockChecklists, {
          runId,
          paginationOpts: { numItems: CHECKLIST_PAGE, cursor },
        }),
      () => wanted,
    ).then(
      (read) => {
        if (read) setEntries(read);
      },
      (error: unknown) => {
        if (wanted) setFailed({ error });
      },
    );
    return () => {
      wanted = false;
    };
  }, [convex, runId]);

  const change = useCallback(
    (variantId: string, next: (now: Section) => Section) =>
      setSections((all) => ({ ...all, [variantId]: next(all[variantId] ?? UNREAD) })),
    [],
  );

  /** Reads a section's cards, once while it stays open. */
  const load = useCallback(
    (variantId: string) => {
      if (reading.current.has(variantId)) return;
      const ticket = {};
      reading.current.set(variantId, ticket);
      const wanted = () => alive.current === true && reading.current.get(variantId) === ticket;
      change(variantId, (now) => now);
      readPages(
        (cursor) =>
          convex.query(api.intakeChecklistPanel.stockSectionCards, {
            runId,
            variantId,
            paginationOpts: { numItems: SECTION_PAGE, cursor },
          }),
        wanted,
      ).then(
        (cards) => {
          if (!cards) return;
          forget(cards.map((row) => row.card._id));
          change(variantId, (now) => ({ ...now, cards }));
        },
        (error: unknown) => {
          if (wanted()) change(variantId, (now) => ({ ...now, failed: { error } }));
        },
      );
    },
    [alive, change, convex, forget, runId],
  );

  /** A shut (or retried) section is read afresh next time. */
  const drop = useCallback((variantId: string) => {
    reading.current.delete(variantId);
    setSections((all) => {
      const next = { ...all };
      delete next[variantId];
      return next;
    });
  }, []);

  useNewSavedRows(savedRows, (rows) => {
    for (const variantId of new Set(rows.map((row) => row.checklistId))) {
      convex.query(api.intakeChecklistPanel.stockChecklist, { runId, variantId }).then(
        ({ entry }) => {
          if (alive.current) setAgain((now) => ({ ...now, [variantId]: entry }));
        },
        (error: unknown) => {
          if (alive.current) setFailed({ error });
        },
      );
    }
    for (const [cardId, variantId] of new Map(rows.map((row) => [row.cardId, row.checklistId]))) {
      const ticket = reading.current.get(variantId);
      if (!ticket) continue;
      const wanted = () => alive.current === true && reading.current.get(variantId) === ticket;
      convex.query(api.intakeChecklistPanel.stockCard, { runId, cardId }).then(
        ({ row }) => {
          if (!wanted()) return;
          forget([cardId]);
          change(variantId, (now) => ({ ...now, again: { ...now.again, [cardId]: row } }));
        },
        (error: unknown) => {
          if (wanted()) change(variantId, (now) => ({ ...now, failed: { error } }));
        },
      );
    }
  });

  /** Each read section as it stands: the boxed lines of its cards, a watched card's taken live. */
  const views = useMemo(() => {
    const out = new Map<string, { read: number; rows: PanelRow[] }>();
    for (const [variantId, section] of Object.entries(sections)) {
      if (section.cards === null) continue;
      const read = panelRows(readAgain(section.cards, section.again), homes);
      const rows = read
        .map((row) => {
          const mine = live[row.card.id];
          if (!mine) return row;
          const boxed = inventoryCopies(mine).filter((c) => c.variantId === variantId && c.quantity > 0);
          return { card: row.card, copies: boxed };
        })
        .filter((row) => row.copies.length > 0);
      out.set(variantId, { read: read.length, rows });
    }
    return out;
  }, [sections, homes, live]);

  const listed = useMemo(() => {
    const byVariant = new Map<string, StockEntry>((entries ?? []).map((entry) => [entry.variant._id, entry]));
    for (const [variantId, entry] of Object.entries(again)) {
      if (entry) byVariant.set(variantId, entry);
      else byVariant.delete(variantId);
    }
    return [...byVariant.values()]
      .flatMap((entry) => {
        const view = views.get(entry.variant._id);
        // Its last card was taken out here: the checklist leaves, as it would on the next read.
        if (view && view.read > 0 && view.rows.length === 0) return [];
        // A section that is read counts itself, unless the server stopped counting.
        const counted =
          view && !entry.countCapped
            ? {
                ...entry,
                cards: view.rows.length,
                copies: view.rows.reduce((sum, row) => sum + row.copies.reduce((n, c) => n + c.quantity, 0), 0),
              }
            : entry;
        return [{ entry: counted, name: checklistName(entry) }];
      })
      .sort((a, b) => compareChecklists(a.name, b.name));
  }, [entries, again, views]);

  if (failed) throw failed.error;

  const loaded = entries !== null;
  const names = listed.map((item) => item.name);
  const none = loaded && listed.length === 0;

  return (
    <div className="space-y-4">
      {watchers}
      {box && (
        <p className="flex items-center gap-1.5 text-sm text-ink-2">
          <ArchiveBoxIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-neon-yellow-text" />
          <span className="min-w-0 wrap-anywhere">
            Adding to <span className="font-semibold text-ink">{box.name}</span>
          </span>
        </p>
      )}
      <StockFilter value="in" onChange={() => {}} locked />
      <ListLine
        reading={loaded ? null : "Dealing out the checklists…"}
        count={`${listed.length} ${listed.length === 1 ? "checklist" : "checklists"} in stock`}
        empty={none ? "Nothing from this pick is in stock yet." : null}
      />
      {listed.length > 0 && (
        <ul className="space-y-3">
          {listed.map(({ entry, name }) => {
            const variantId = entry.variant._id;
            return (
              <StockSection
                key={variantId}
                entry={entry}
                name={distinctName(name, names)}
                heading={name}
                rows={views.get(variantId)?.rows ?? null}
                failed={sections[variantId]?.failed}
                load={load}
                onShut={() => {
                  // Keep what was counted here: the rows go, and are read again on the next open.
                  if (views.has(variantId)) setAgain((now) => ({ ...now, [variantId]: entry }));
                  drop(variantId);
                }}
                onRetry={() => drop(variantId)}
                touch={touch}
                actions={actions}
                selectedCardId={selectedCardId}
                panelHeadingRef={headingRef}
              />
            );
          })}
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

/** What a section's rows come from and report to; the list holds them. */
interface SectionRows {
  /** `null` until every page is in. */
  rows: PanelRow[] | null;
  failed: { error: unknown } | undefined;
  load: (variantId: string) => void;
  touch: (cardId: string) => void;
}

function StockSection({
  entry,
  name,
  heading,
  onShut,
  onRetry,
  actions,
  selectedCardId,
  panelHeadingRef,
  ...list
}: SectionRows & {
  entry: StockEntry;
  /** What names this checklist's controls; see `distinctName`. */
  name: string;
  heading: ChecklistName;
  onShut: () => void;
  onRetry: () => void;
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
          onClick={() => {
            setChoice(!open);
            if (open) onShut();
          }}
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
          <LoadBoundary
            message={`Couldn't load the cards in ${name}.`}
            retryLabel={`Try again to load ${name}`}
            onRetry={onRetry}
          >
            <StockCards
              {...list}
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
  variantId,
  name,
  rows,
  failed,
  load,
  touch,
  actions,
  selectedCardId,
  toggleRef,
}: SectionRows & {
  variantId: string;
  name: string;
  actions: RowActions;
  selectedCardId: string | null;
  toggleRef: RefObject<HTMLButtonElement | null>;
}) {
  useEffect(() => load(variantId), [load, variantId]);
  const homes = useHomes();
  const hold = useChecklistHold(variantId);
  const rowRef = useKeepsFocus(toggleRef);

  if (failed) throw failed.error;
  if (!rows || !homes) {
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
          <ul
            data-qty-list=""
            aria-label={`Quantities, ${name}`}
            className="space-y-1.5"
            {...watchRows(rows, touch)}
          >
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

function SavedCards({
  runId,
  homeId,
  actions,
  selectedCardId,
  savedRows,
  headingRef,
}: ListProps & { homeId: string }) {
  const convex = useConvex();
  const homes = useHomes();
  const alive = useAlive();
  const { live, touch, forget, watchers } = useWatchedCards(selectedCardId);
  const [cards, setCards] = useState<PanelCard[] | null>(null);
  /** Cards read again since a save. */
  const [again, setAgain] = useState<Record<string, PanelCard>>({});
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  /** Saved cards a read has answered for: those saved before now are in the first read. */
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set(savedRows.map((row) => row.cardId)));

  useEffect(() => {
    let wanted = true;
    readPages(
      (cursor) =>
        convex.query(api.intakeChecklistPanel.savedRunCards, {
          runId,
          paginationOpts: { numItems: SAVED_PAGE, cursor },
        }),
      () => wanted,
    ).then(
      (read) => {
        if (read) setCards(read);
      },
      (error: unknown) => {
        if (wanted) setFailed({ error });
      },
    );
    return () => {
      wanted = false;
    };
  }, [convex, runId]);

  useNewSavedRows(savedRows, (rows) => {
    // One read a card: a second copy of it adds a line to the same card.
    for (const pairId of new Map(rows.map((row) => [row.cardId, row.pairId])).values()) {
      convex.query(api.intakeChecklistPanel.savedRunCard, { runId, pairId }).then(
        ({ row }) => {
          if (!alive.current) return;
          setAnswered((now) => new Set([...now, ...rows.map((saved) => saved.cardId)]));
          if (!row) return;
          forget([row.card._id]);
          setAgain((now) => ({ ...now, [row.card._id]: row }));
        },
        (error: unknown) => {
          if (alive.current) setFailed({ error });
        },
      );
    }
  });

  const ready = cards !== null && homes !== undefined;

  const groups = useMemo(() => {
    const byVariant = new Map<string, PanelCard[]>();
    for (const row of readAgain(cards ?? [], again)) {
      const variantId = row.card.variant?._id;
      if (!variantId || !row.card.set) continue;
      const rows = byVariant.get(variantId);
      if (rows) rows.push(row);
      else byVariant.set(variantId, [row]);
    }
    return [...byVariant]
      .map(([variantId, results]) => {
        const { set, variant } = results[0].card;
        const rows = panelRows(results, homes).flatMap((row) => {
          const mine = live[row.card.id];
          const held = mine ? (collectionCopiesIn(mine, "all") ?? []) : row.copies;
          // Out of every binder since it was read: the card leaves, as it would on the next read.
          if (mine && held.length === 0) return [];
          // The binder the run files into: a line in another one is not this list's.
          return [{ card: row.card, copies: held.filter((copy) => copy.homeId === homeId) }];
        });
        return { variantId, name: checklistName({ set: set!, variant: variant!, title: results[0].title }), rows };
      })
      .filter((group) => group.rows.length > 0)
      .sort((a, b) => compareChecklists(a.name, b.name));
  }, [cards, again, homes, live, homeId]);

  if (failed) throw failed.error;

  const names = groups.map((group) => group.name);
  const list = groups.flatMap((group) => group.rows.map((row) => row.card));
  const none = ready && list.length === 0;
  // A card still being read has not left the binder.
  const allGone = savedRows.some((row) => answered.has(row.cardId));

  return (
    <div className="space-y-4">
      {watchers}
      <ListLine
        reading={ready ? null : "Dealing out the saved cards…"}
        count={`${list.length} ${list.length === 1 ? "card" : "cards"} saved in this run`}
        empty={none ? (allGone ? "None of this run's cards are in a binder now." : "No cards saved from this run yet.") : null}
      />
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
            touch={touch}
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
  touch,
  actions,
  selectedCardId,
  panelHeadingRef,
}: {
  heading: ChecklistName;
  name: string;
  rows: PanelRow[];
  /** Every saved card in the order shown: what the drawer's ↑ ↓ step through. */
  list: Card[];
  touch: (cardId: string) => void;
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
      {/* The row's set and team line wraps here rather than clipping. */}
      <ul
        aria-label={`Saved cards, ${name}`}
        className="space-y-1.5 [&_[class*=truncate]]:whitespace-normal [&_[class*=truncate]]:wrap-anywhere"
        {...watchRows(rows, touch)}
      >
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
