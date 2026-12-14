import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useDroppable } from "@dnd-kit/core";
import NeonButton from "@/components/modules/NeonButton";
import CardFace from "../../prototypes/_shared/CardFace";
import { lineNames } from "../lineItems";
import { BOX_ROWS, type Card, type Copy, type CopyId } from "../data/types";
import { copyDragId, rowDropId, unsortedDropId } from "./dnd";
import { BoxCard, BoxDividerTile, BoxRow, StackRow, TABS, Unsorted, VisitorCard } from "./BoxDesk";
import type { BigBoxDeskProps, BigBoxModel, PileKey, ReadOnlyBigBoxDeskProps, RowTotal } from "./bigBoxTypes";
import { rowName, shortName } from "./model";
import { flowSections, orderSections, sectionKey, type SectionEntry } from "./sectionFlow";
import { focusInView } from "./focusInView";
import { expectedOf } from "./useBigBoxWindow";
import "./big-box.css";

/**
 * NEO-815 — the box desk of a box with more than `BIG_BOX_LINES` lines, driven only by its props (`bigBoxTypes.ts`).
 *
 * Nothing here holds more than a few hundred cards at a time. Each row (or, in a box sorted by set, each set/variant
 * section) is a pile: its front card whole, a stretch of card-stock edge as wide as its lines, and a count. Pressing a
 * pile (or its button) spreads it, one at a time; the cards page in 200 a press through Show more, in dealer order, and
 * Escape or the same button stacks it again. Moves, drops and the kraft are the small desk's own pieces
 * (`BoxDesk.tsx`): this file only decides what to draw from the stored counts.
 *
 * While the counts are still being built the desk draws the five wells and says how far the sort has got; a
 * drop onto the box still lands (the writer counts it against the build's cursor).
 */

/** Where a card lands when no row has it. */
const UNSORTED = "Not sorted into a row yet";
/** What a visitor's desk calls the same cards (its group's name): a plural, so its status says "are". */
const VISITOR_UNSORTED = "Cards not in a row";

const NONE: readonly Copy[] = [];

type Via = "select" | "keys";

/** A row is always drawn with its button, a pile or not. */
const OPEN_ROW = { mode: "open" } as const;
/** A sorted box's row has only a label for a left column: nothing in it is spread whole. */
const FIT_ROW = { mode: "fit" } as const;

const cardsWord = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;
const fmt = (n: number) => n.toLocaleString("en-US");

/** A row's slot as the desk reads it: 0 to 4, or null for a card in no row. */
const slotOf = (slot: number | null): number | null => (slot !== null && slot >= 0 && slot < BOX_ROWS ? slot : null);

const pileId = (p: PileKey): string => (p.kind === "row" ? `row:${p.slot ?? "none"}` : `section:${sectionKey(p.setId, p.variantId)}`);

/** Lines and physical cards. */
interface Total {
  lines: number;
  copies: number;
}

/** The stored row totals: Rows 1 to 5 and the cards in no row. */
function rowTotals(stored: readonly RowTotal[]): { rows: Total[]; unsorted: Total } {
  const rows: Total[] = Array.from({ length: BOX_ROWS }, () => ({ lines: 0, copies: 0 }));
  const unsorted: Total = { lines: 0, copies: 0 };
  for (const s of stored) {
    const slot = slotOf(s.slot);
    const into = slot === null ? unsorted : rows[slot];
    into.lines += s.lines;
    into.copies += s.copies;
  }
  return { rows, unsorted };
}

/** A function with one identity for the life of the desk that always calls the latest one passed. */
function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}

// ---------------------------------------------------------------------------
// What both desks share
// ---------------------------------------------------------------------------

interface Frame {
  building: boolean;
  /** The one spread pile and its cards, as of the render the desk is showing. */
  win: BigBoxModel["window"];
  copies: readonly Copy[];
  /** The desk is showing the cards as they now are (a deferred render is not behind). */
  settled: boolean;
  isSpread: (pile: PileKey) => boolean;
  toggle: (pile: PileKey) => void;
  restack: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  say: (text: string) => void;
  /** After a move: where the keyboard goes once the card has left the spread pile. */
  parkAfterMove: (moved: CopyId, via: Via) => void;
  /** The spread pile's cards, then its Show more. */
  list: (pile: PileKey, name: string, card: (copy: Copy, card: Card, name: string) => ReactNode) => ReactNode[];
  /** The toggle that stands where a spread pile's pile was (a pile with no divider card to carry it). */
  chip: (pile: PileKey, name: string, copies: number) => ReactNode;
  /** What a spread section's own divider card carries: the button that stacks it again. */
  collapse: (pile: PileKey, name: string, copies: number) => { name: string; toggleId: string; onPress: () => void };
  /** The pile toggle of a section or of the cards in no row. */
  pileButton: (pile: PileKey, name: string, total: Total, front: { copy: Copy; card: Card } | undefined) => ReactNode;
  /** Stuck at the front or back of the box. */
  stuck: (copy: Copy, dir: -1 | 1) => void;
  names: ReadonlyMap<CopyId, string>;
}

function useFrame({
  box,
  sorted,
  model,
  found,
  entries,
  looseName = UNSORTED,
  loosePlural = false,
}: {
  box: { name: string };
  sorted: boolean;
  model: BigBoxModel;
  found: CopyId | null;
  entries: readonly SectionEntry[];
  /** What the cards in no row are called on this desk. */
  looseName?: string;
  /** Whether `looseName` reads in the plural ("Cards not in a row are spread out"). */
  loosePlural?: boolean;
}): [Frame, RefObject<HTMLDivElement | null>, RefObject<HTMLParagraphElement | null>] {
  const rootRef = useRef<HTMLDivElement>(null);
  const building = model.sections.state === "building";
  const win = model.window;
  // A box of thousands of lines draws behind the urgent work (a press, Escape), never in front of it.
  const live = win?.copies ?? NONE;
  const copies = useDeferredValue(live);
  const settled = copies === live;

  const [said, setSaid] = useState("");
  // "Sorted." follows "Sorting the box…" until the collector does something else.
  const [sortedNote, setSortedNote] = useState(false);
  const wasBuilding = useRef(building);
  useEffect(() => {
    if (wasBuilding.current && !building) setSortedNote(true);
    wasBuilding.current = building;
  }, [building]);
  const wanted = building ? "Sorting the box…" : said || (sortedNote ? "Sorted." : "");
  // The region is on the page empty and is then told its line (written to the element, not drawn with it), so a desk
  // that mounts already sorting is still announced.
  const statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (statusRef.current) statusRef.current.textContent = wanted;
  }, [wanted]);

  const nameOf = (pile: PileKey): string =>
    pile.kind === "row" ? (pile.slot === null ? looseName : rowName(pile.slot)) : (entries.find((e) => e.key === sectionKey(pile.setId, pile.variantId))?.text ?? "This section");

  const find = (pile: PileKey): HTMLElement | null => {
    const root = rootRef.current;
    if (!root) return null;
    if (pile.kind === "row" && pile.slot !== null) {
      return root.querySelector<HTMLElement>(`[role="group"][aria-label^="${rowName(pile.slot)},"] button[aria-expanded]`);
    }
    return root.querySelector<HTMLElement>(`[data-big-toggle="${CSS.escape(pileId(pile))}"]`);
  };

  // A pile's button is a different element once the pile is spread (a chip), so the keyboard follows it there.
  const toggleFocus = useRef<{ pile: PileKey; open: boolean } | null>(null);
  useEffect(() => {
    const want = toggleFocus.current;
    if (!want) return;
    const el = find(want.pile);
    if (el && el.getAttribute("aria-expanded") === String(want.open)) {
      focusInView(el);
      toggleFocus.current = null;
    }
  });

  const isSpread = (pile: PileKey) => win !== null && pileId(win.pile) === pileId(pile);
  const restack = useCallback(() => {
    setSaid("");
    setSortedNote(false);
    model.spread(null);
  }, [model]);
  const toggle = (pile: PileKey) => {
    if (building) return;
    const open = isSpread(pile);
    setSortedNote(false);
    const name = nameOf(pile);
    const plural = loosePlural && pile.kind === "row" && pile.slot === null;
    setSaid(open ? "" : `${name} ${plural ? "are" : "is"} spread out.`);
    // A row's own button stays where it is; a section's or the loose cards' pile becomes a chip (or back).
    if (pile.kind === "section" || pile.slot === null) toggleFocus.current = { pile, open: !open };
    model.spread(open ? null : pile);
  };
  const toggleLatest = useLatest(toggle);

  // Escape stacks the spread pile again. A row's own press (`StackRow`) has already done it, and a tooltip's Escape is
  // not ours: both say so by preventing the default.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || !win) return;
    if ((e.target as HTMLElement).tagName === "SELECT") return;
    e.preventDefault();
    const pile = win.pile;
    if (pile.kind === "section" || pile.slot === null) toggleFocus.current = { pile, open: false };
    restack();
  };

  const more = useRef<{ from: number; pile: string } | null>(null);
  // What the press was asking for, until its page lands, fails or ends the pile: the line it says follows from that.
  const [asked, setAsked] = useState<{ from: number; pile: string } | null>(null);
  const showMore = () => {
    if (!win || win.loading) return;
    const press = { from: copies.length, pile: pileId(win.pile) };
    more.current = press;
    setAsked(press);
    setSortedNote(false);
    setSaid(`Loading more of ${nameOf(win.pile)}…`);
    model.showMore();
  };
  if (asked && win && settled && !win.loading) {
    // The press has its answer (the store marks the window loading in the same update as the press).
    if (pileId(win.pile) === asked.pile) {
      const n = copies.length - asked.from;
      if (n > 0) setSaid(`${n} more ${n === 1 ? "card" : "cards"}.`);
      // The pile ended, or a re-read reset the window under the press (fewer lines than the press began with): nothing
      // failed, so nothing is said.
      else if (win.done || n < 0) setSaid("");
      // A page that failed, or came back empty with more to read: Show more is still there to press again.
      else setSaid("Couldn't load more. Try again.");
    }
    setAsked(null);
  }
  // Show more: the keyboard lands on the first card it added, or on the pile's button once nothing is left; a page that
  // added nothing (failed, or empty with more to read) lets the press go, so a later arrival is not taken for it.
  useEffect(() => {
    const want = more.current;
    if (!want || !win || !settled) return;
    if (pileId(win.pile) !== want.pile) {
      more.current = null;
      return;
    }
    // A re-read reset the window under the press: the line it waited for is gone, so the keyboard stays where it is.
    if (copies.length < want.from) {
      more.current = null;
      return;
    }
    if (win.loading) return;
    const added = copies[want.from];
    if (added) {
      focusInView(rootRef.current?.querySelector<HTMLElement>(`[data-box-copy="${CSS.escape(added.id)}"]`));
    } else if (win.done) {
      focusInView(find(win.pile));
    }
    more.current = null;
  });

  // The copy a hunt led to is ringed by its card; once it is drawn the keyboard goes to it, once.
  const foundDone = useRef<string | null>(null);
  useEffect(() => {
    if (!found) {
      foundDone.current = null;
      return;
    }
    if (foundDone.current === found || !settled) return;
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-box-copy="${CSS.escape(found)}"]`);
    if (!el) return;
    foundDone.current = found;
    focusInView(el);
  }, [found, copies, settled]);

  // A moved card leaves the spread pile at once; the keyboard goes to its neighbour (the picker, if that is what moved it).
  const moved = useRef<{ id: CopyId; next: CopyId | null; via: Via; pile: string } | null>(null);
  useEffect(() => {
    const want = moved.current;
    if (!want || !settled) return;
    if (!win || pileId(win.pile) !== want.pile) {
      moved.current = null;
      return;
    }
    if (copies.some((c) => c.id === want.id)) return;
    const root = rootRef.current;
    const at = (attr: string) => (want.next ? (root?.querySelector<HTMLElement>(`[${attr}="${CSS.escape(want.next)}"]`) ?? null) : null);
    const el = (want.via === "select" ? at("data-box-pick") : null) ?? at("data-box-copy") ?? find(win.pile);
    const held = document.activeElement;
    // Only if the keyboard is still here, or parked on <body> because the control it used left with the card.
    if (el && (!held || held === document.body || root?.contains(held))) focusInView(el);
    moved.current = null;
  });
  const parkAfterMove = (id: CopyId, via: Via) => {
    if (!win) return;
    const i = copies.findIndex((c) => c.id === id);
    const next = copies[i + 1] ?? copies[i - 1] ?? null;
    moved.current = { id, next: next?.id ?? null, via, pile: pileId(win.pile) };
  };

  const names = useMemo(() => {
    const out = new Map<CopyId, string>();
    const nameList = lineNames(copies);
    const lines = new Map<string, number>();
    for (const c of copies) lines.set(c.cardId, (lines.get(c.cardId) ?? 0) + 1);
    copies.forEach((c, i) => {
      const card = win?.cards.get(c.cardId);
      const who = card ? shortName(card) : "this card";
      out.set(c.id, (lines.get(c.cardId) ?? 0) > 1 ? `${who}, ${nameList[i]}` : who);
    });
    return out;
  }, [copies, win]);

  const stuck = (copy: Copy, dir: -1 | 1) => {
    const who = names.get(copy.id) ?? "this card";
    setSaid(
      dir < 0
        ? `${who} is already in ${rowName(0)}, the front of the box.`
        : `${who} is already on the table. Alt+Up files it into ${rowName(BOX_ROWS - 1)}.`,
    );
  };

  const list: Frame["list"] = (pile, name, card) => {
    if (!win || !isSpread(pile)) return [];
    const out: ReactNode[] = [];
    for (const copy of copies) {
      const c = win.cards.get(copy.cardId);
      if (c) out.push(card(copy, c, names.get(copy.id) ?? shortName(c)));
    }
    if (win.loading && copies.length === 0) {
      out.push(<li key="loading" aria-hidden="true" className="nb-big-loading" />);
    }
    // Show more goes once the window holds every line the counts give the pile, without a press that reads nothing.
    const total = model.sections.state === "built" ? expectedOf(win.pile, model.sections.rows, model.sections.sections)?.lines : undefined;
    const whole = total !== undefined && copies.length > 0 && copies.length >= total;
    if (!win.done && !whole) {
      out.push(
        <li key="more" data-theme="dark" className="nb-big-more">
          <NeonButton
            type="button"
            variant="secondary"
            outline
            aria-busy={win.loading || undefined}
            aria-disabled={win.loading || undefined}
            onClick={showMore}
            className="min-h-10 max-sm:min-h-11"
          >
            {`Show more of ${name}`}
          </NeonButton>
        </li>,
      );
    }
    return out;
  };

  const chip: Frame["chip"] = (pile, name, count) => (
    <li key={`chip:${pileId(pile)}`} className="nb-big-chipli">
      <button
        type="button"
        data-big-toggle={pileId(pile)}
        aria-expanded="true"
        aria-label={`${name}, ${cardsWord(count)}`}
        className="nb-big-chip"
        onClick={() => toggleLatest(pile)}
      >
        <span>{count}</span>
        <span aria-hidden="true" className="nb-box-chev nb-big-chev--open" />
      </button>
    </li>
  );

  const collapse: Frame["collapse"] = (pile, name, count) => ({
    name: `${name}, ${cardsWord(count)}`,
    toggleId: pileId(pile),
    onPress: () => toggleLatest(pile),
  });

  const pileButton: Frame["pileButton"] = (pile, name, total, front) => (
    <li key={`pile:${pileId(pile)}`} className="nb-big-pile" style={{ "--lines": total.lines } as CSSProperties}>
      <div className="nb-box-cards nb-box-cards--dense nb-big-stock">
        {front && <Front card={front.card} />}
        <button
          type="button"
          data-big-toggle={pileId(pile)}
          aria-expanded="false"
          aria-label={`${name}, ${cardsWord(total.copies)}`}
          className="nb-big-hit"
          onClick={() => toggleLatest(pile)}
        >
          <span aria-hidden="true" className="nb-big-count">
            {total.copies}
          </span>
        </button>
      </div>
    </li>
  );

  const frame: Frame = {
    building,
    win,
    copies,
    settled,
    isSpread,
    toggle,
    restack,
    onKeyDown,
    say: setSaid,
    parkAfterMove,
    list,
    chip,
    collapse,
    pileButton,
    stuck,
    names,
  };
  return [frame, rootRef, statusRef];
}

/** A pile's front card, whole, standing at its left end. */
function Front({ card }: { card: Card }) {
  return (
    <span aria-hidden="true" className="nb-box-face nb-big-front">
      <span className="block">
        <CardFace model={card} size="fill" />
      </span>
    </span>
  );
}

/** A row's pile: its front card on a stretch of card stock as wide as the row's lines. A pointer press spreads it; the row's button is the keyboard's way in. */
function RowPile({ lines, front, onPress }: { lines: number; front: { copy: Copy; card: Card } | undefined; onPress: () => void }) {
  return (
    <li aria-hidden="true" className="nb-big-pile" style={{ "--lines": lines } as CSSProperties} onClick={onPress}>
      <div className="nb-box-cards nb-box-cards--dense nb-big-stock">{front && <Front card={front.card} />}</div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// The shell while the counts are being built
// ---------------------------------------------------------------------------

function Well({ boxId, row, drop }: { boxId: string; row: number; drop: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: rowDropId(boxId, row), data: { row }, disabled: !drop });
  return (
    <div ref={drop ? setNodeRef : undefined} role="group" aria-label={rowName(row)} data-over={drop && isOver ? "true" : undefined} className="nb-box-row nb-big-well">
      <div aria-hidden="true" className="nb-box-divider">
        <span className="nb-box-tab" style={{ "--tab": TABS[row] } as CSSProperties}>
          {rowName(row)}
        </span>
      </div>
      <div className="nb-big-floor" />
    </div>
  );
}

/** A box sorted by set is one drop target for a card from the hunt tray (the table strip's id). */
function DropShell({ boxId, name, busy, children }: { boxId: string; name: string; busy: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: unsortedDropId(boxId) });
  return (
    <div
      ref={setNodeRef}
      role="region"
      aria-label={`${name}, open`}
      aria-busy={busy || undefined}
      data-over={isOver ? "true" : undefined}
      className="nb-box nb-box--sorted"
    >
      {children}
    </div>
  );
}

function Building({
  box,
  sections,
  sorted,
  owner,
}: {
  box: BigBoxDeskProps["box"];
  sections: Extract<BigBoxModel["sections"], { state: "building" }>;
  sorted: boolean;
  owner: boolean;
}) {
  const total = sections.totalLines ?? box.count?.lines ?? null;
  const text = total !== null ? `Sorting… ${fmt(sections.sortedLines)} of ${fmt(total)} cards` : `Sorting… ${fmt(sections.sortedLines)} cards`;
  const wells = (
    <>
      <p className="nb-big-sorting">{text}</p>
      {Array.from({ length: BOX_ROWS }, (_, row) => (
        <Well key={row} boxId={box.id} row={row} drop={owner && !sorted} />
      ))}
    </>
  );
  return owner && sorted ? (
    <DropShell boxId={box.id} name={box.name} busy>
      {wells}
    </DropShell>
  ) : (
    <div role="region" aria-label={`${box.name}, open`} aria-busy="true" className={sorted ? "nb-box nb-box--sorted" : "nb-box"}>
      {wells}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The owner's desk
// ---------------------------------------------------------------------------

export function BigBoxDesk({ box, sorted, model, found, onOpen, onPlace, draggingId = null }: BigBoxDeskProps) {
  const built = model.sections.state === "built" ? model.sections : null;
  const totals = useMemo(() => (built && !sorted ? rowTotals(built.rows) : null), [built, sorted]);
  const ordered = useMemo(
    () => (built?.sections && sorted ? orderSections(built.sections, model.labels, model.goneLabels) : null),
    [built, sorted, model.labels, model.goneLabels],
  );
  const entries = ordered?.entries ?? NO_ENTRIES;
  const [d, rootRef, statusRef] = useFrame({ box, sorted, model, found, entries });
  const open = useLatest(onOpen);
  const place = useLatest((copy: Copy, row: number | null, via: Via) => {
    d.say("");
    d.parkAfterMove(copy.id, via);
    void onPlace?.(copy, row);
  });
  const stuck = useLatest(d.stuck);

  const card = (copy: Copy, c: Card, name: string) => (
    <BoxCard
      key={copy.id}
      copy={copy}
      card={c}
      name={name}
      found={found === copy.id}
      lifted={draggingId === copyDragId(copy.id)}
      sorted={sorted}
      pile={false}
      edge={false}
      stackRow={-1}
      onSpread={noop}
      onOpen={open}
      onPlace={place}
      onStuck={stuck}
    />
  );

  let body: ReactNode;
  if (model.sections.state === "building") {
    body = <Building box={box} sections={model.sections} sorted={sorted} owner />;
  } else if (totals) {
    const total = totals.rows.reduce((n, r) => n + r.copies, 0) + totals.unsorted.copies;
    const loose: PileKey = { kind: "row", slot: null };
    body = (
      <>
        <div role="region" aria-label={`${box.name}, open`} className="nb-box">
          {totals.rows.map((t, row) => {
            const pile: PileKey = { kind: "row", slot: row };
            const spread = d.isSpread(pile);
            return (
              <BoxRow
                key={row}
                boxId={box.id}
                row={row}
                count={t.copies}
                filled={t.lines > 0}
                plan={OPEN_ROW}
                spreadHere={spread ? "row" : null}
                onToggle={() => d.toggle(pile)}
                onRestack={d.restack}
              >
                {spread ? d.list(pile, rowName(row), card) : <RowPile lines={t.lines} front={model.fronts.get(String(row))} onPress={() => d.toggle(pile)} />}
              </BoxRow>
            );
          })}
        </div>
        <Unsorted boxId={box.id} count={totals.unsorted.copies} empty={total === 0}>
          {d.isSpread(loose)
            ? [d.chip(loose, UNSORTED, totals.unsorted.copies), ...d.list(loose, UNSORTED, card)]
            : d.pileButton(loose, UNSORTED, totals.unsorted, model.fronts.get("none"))}
        </Unsorted>
      </>
    );
  } else if (ordered?.ready) {
    const rows = flowSections(ordered.entries);
    const none = rows.every((r) => r.length === 0);
    body = (
      <DropShell boxId={box.id} name={box.name} busy={false}>
        {rows.map((list, row) => (
          <BoxRow
            key={row}
            boxId={box.id}
            row={row}
            count={list.reduce((n, e) => n + e.copies, 0)}
            sorted
            note={row === 0 && none ? "This box is empty. Hunt for a card below and drop it in the box." : undefined}
            filled={list.length > 0}
            plan={FIT_ROW}
            onRestack={d.restack}
          >
            {list.flatMap((e) => sectionTiles(e, d, card))}
          </BoxRow>
        ))}
      </DropShell>
    );
  } else {
    // The sections are counted but a variant's name has not arrived: the wells hold their place so nothing reflows.
    body = (
      <DropShell boxId={box.id} name={box.name} busy>
        {Array.from({ length: BOX_ROWS }, (_, row) => (
          <Well key={row} boxId={box.id} row={row} drop={false} />
        ))}
      </DropShell>
    );
  }

  return (
    <div ref={rootRef} onKeyDown={d.onKeyDown}>
      <p ref={statusRef} role="status" className="sr-only" />
      {body}
    </div>
  );
}

const NO_ENTRIES: readonly SectionEntry[] = [];
const noop = () => undefined;

/** A sorted box's section: its divider card(s), then its pile (or, spread, its cards: the section's last divider stacks it again). */
function sectionTiles(e: SectionEntry, d: Frame, card: (copy: Copy, c: Card, name: string) => ReactNode): ReactNode[] {
  const spread = d.isSpread(e.pile);
  const last = e.dividers.length - 1;
  const out: ReactNode[] = e.dividers.map((t, i) => (
    <BoxDividerTile key={t.key} tile={t} collapse={spread && i === last ? d.collapse(e.pile, e.text, e.copies) : undefined} />
  ));
  if (!spread) out.push(d.pileButton(e.pile, e.text, e, undefined));
  else out.push(...(last < 0 ? [d.chip(e.pile, e.text, e.copies)] : []), ...d.list(e.pile, e.text, card));
  return out;
}

// ---------------------------------------------------------------------------
// A visitor's desk
// ---------------------------------------------------------------------------

/**
 * The same piles for a visitor on a share link, read only: no pickers, no drag, no Alt+arrows. A row with nothing in
 * it is left out (a visitor sees what is in the box, not its furniture), and the cards that sit in no row are just
 * cards under no heading.
 */
export function ReadOnlyBigBoxDesk({ box, sorted, model, found, onOpen }: ReadOnlyBigBoxDeskProps) {
  const built = model.sections.state === "built" ? model.sections : null;
  const totals = useMemo(() => (built && !sorted ? rowTotals(built.rows) : null), [built, sorted]);
  const ordered = useMemo(
    () => (built?.sections && sorted ? orderSections(built.sections, model.labels, model.goneLabels) : null),
    [built, sorted, model.labels, model.goneLabels],
  );
  const [d, rootRef, statusRef] = useFrame({ box, sorted, model, found, entries: ordered?.entries ?? NO_ENTRIES, looseName: VISITOR_UNSORTED, loosePlural: true });

  const card = (copy: Copy, c: Card) => <VisitorCard key={copy.id} copy={copy} card={c} onOpen={onOpen} />;

  let body: ReactNode;
  if (model.sections.state === "building") {
    body = <Building box={box} sections={model.sections} sorted={sorted} owner={false} />;
  } else if (totals) {
    const shown = totals.rows.flatMap((t, row) => (t.lines > 0 ? [row] : []));
    const loose: PileKey = { kind: "row", slot: null };
    const looseCards = totals.unsorted.lines > 0 && (
      <div
        role="group"
        aria-label={shown.length > 0 ? VISITOR_UNSORTED : undefined}
        className={shown.length > 0 ? "nb-box-plain mt-4" : "nb-box-plain"}
      >
        <ul className="nb-box-cards !px-0">
          {d.isSpread(loose)
            ? [d.chip(loose, VISITOR_UNSORTED, totals.unsorted.copies), ...d.list(loose, VISITOR_UNSORTED, card)]
            : d.pileButton(loose, VISITOR_UNSORTED, totals.unsorted, model.fronts.get("none"))}
        </ul>
      </div>
    );
    body =
      shown.length > 0 ? (
        <>
          <div role="region" aria-label={`${box.name}, open`} className="nb-box">
            {shown.map((row) => {
              const pile: PileKey = { kind: "row", slot: row };
              const spread = d.isSpread(pile);
              return (
                <StackRow
                  key={row}
                  row={row}
                  count={totals.rows[row].copies}
                  plan={OPEN_ROW}
                  spreadHere={spread ? "row" : null}
                  onToggle={() => d.toggle(pile)}
                  onRestack={d.restack}
                >
                  {spread ? (
                    d.list(pile, rowName(row), card)
                  ) : (
                    <RowPile lines={totals.rows[row].lines} front={model.fronts.get(String(row))} onPress={() => d.toggle(pile)} />
                  )}
                </StackRow>
              );
            })}
          </div>
          {looseCards}
        </>
      ) : (
        // Every card is unsorted: no box, just the cards.
        <div role="region" aria-label={`${box.name}, open`}>
          {looseCards}
        </div>
      );
  } else if (ordered?.ready) {
    const rows = flowSections(ordered.entries);
    body = (
      <div role="region" aria-label={`${box.name}, open`} className="nb-box nb-box--sorted">
        {rows.flatMap((list, row) =>
          list.length === 0 ? [] : [
            <StackRow key={row} row={row} count={list.reduce((n, e) => n + e.copies, 0)} sorted plan={FIT_ROW} onRestack={d.restack}>
              {list.flatMap((e) => sectionTiles(e, d, card))}
            </StackRow>,
          ],
        )}
      </div>
    );
  } else {
    body = <div role="region" aria-label={`${box.name}, open`} aria-busy="true" className="nb-box nb-box--sorted" />;
  }

  return (
    <div ref={rootRef} onKeyDown={d.onKeyDown}>
      <p ref={statusRef} role="status" className="sr-only" />
      {body}
    </div>
  );
}
