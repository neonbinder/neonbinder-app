import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type MouseEventHandler,
  type ReactNode,
  type Ref,
  type TouchEventHandler,
} from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import NeonButton from "@/components/modules/NeonButton";
import CardFace from "../../prototypes/_shared/CardFace";
import { useCardImage } from "../data/cardImages";
import { cardCaption, cardNumberLine } from "../captions";
import { BOX_ROWS, type Card, type Container, type ContainerCount, type Copy, type CopyId } from "../data/types";
import { binderText, lineNames, type NamedBinder } from "../lineItems";
import { VARIANT_CHIP } from "@/lib/variants/colours";
import { copyDragId, rowDropId, unsortedDropId } from "./dnd";
import IdTooltip, { IdLines } from "./IdTooltip";
import { SEAM_AT, SIDEWAYS_AT, type RowPlan, type TileKind } from "./boxStack";
import { boxOrder, boxRows, havePocketLabel, rowName, shortName, type CardsById } from "./model";
import RowToggle from "./RowToggle";
import { flowRows, setFlow, type FlowTile } from "./setFlow";
import { useBoxStack, useCardPress, type DividerSpread, type StackSlot } from "./useBoxStack";
import { useRowWidth } from "./useRowWidth";
import "./box.css";

/**
 * NEO-359 — an open box: everything in it is for sale. A top-down look into
 * a long box, five rows front to back, each behind a divider whose neon tab
 * pokes up, the cards standing in it top first. Under the box, on the
 * table, the cards filed in it but not sorted into a row yet.
 *
 * Every move has three ways in, all doing the same thing (`onPlace`, which
 * is the store's `placeCopy`):
 * - drag a card onto a row (or onto the table strip) with a pointer;
 * - its row picker under the card ("Row 2", "Not in a row");
 * - Alt+ArrowUp / Alt+ArrowDown on the focused card hops it one row toward
 *   the front or the back (past Row 5 is the table), and focus goes with it.
 * A card from the hunt tray dropped on a row lands in that row (the page
 * handles that drop, through the same drop ids).
 *
 * Pressing a card opens the page's card drawer on that copy.
 *
 * NEO-805 — a row with more cards (and dividers) than fit in a line stacks
 * them like cards standing in a real box (`boxStack.ts`): overlapped, each
 * showing its edge, collapsing as the row fills until only the edges and the
 * dividers' names show. Pressing the row's left column, or a card in it,
 * spreads that row out as it always was. The row's tab and left column still
 * toggle it back to stacked; in a box sorted by set, so does a press on the
 * empty kraft of a row spread whole (never a card in it). Pressing
 * anywhere on a divider's card spreads just the cards behind it, and so does
 * a press on a piled card in a box sorted by set (the divider heading its section). One is spread at a time, in this component's state only
 * (nothing in the URL), and Escape stacks it again.
 *
 * NEO-765 — a box sorted by set (`box.sortBySet`) is drawn another way: its
 * cards and card-size dividers (the set's title, then each variant that has
 * cards) flow Row 1 to Row 5 in set order, a divider's section kept whole in
 * one row and the rows as balanced as that allows (`flowRows`). Display only, and
 * nothing in it is moved by hand: no dragging, no row pickers, no Alt+arrows,
 * no table strip. The whole box is one drop target for a card from the hunt
 * tray. Pressing a card still opens the drawer.
 *
 * Inside a row (and on the table) the cards stand in a dealer's box order
 * (NEO-364 D18): set, then card number, then variant; a stack of identical
 * copies is one card with its ×N.
 *
 * `TradeBox` (NEO-364 D4) is the Up for Trade pile as My Boxes draws it: the
 * same kraft box with no dividers, every flagged copy standing in it, each
 * tagged with where it really lives ("In <binder>", or its box).
 */

/** The divider tabs, front to back: the neon file colours. */
const TABS = ["#00D558", "#00C2FF", "#A44AFF", "#FF2E9A", "#FFE600"] as const;

interface BoxDeskProps {
  box: Container;
  /** The box's copies (its own home), up to what the page has loaded. */
  copies: readonly Copy[];
  cards: CardsById;
  /** More copies than `copies` holds: offer to load more. */
  truncated: boolean;
  onMore: () => void;
  /** The next page is being read: Dig deeper says it is busy. */
  loadingMore?: boolean;
  /**
   * Dig deeper left the page (the last page landed) while it held focus: the
   * page puts focus somewhere that is still there.
   */
  onMoreGone?: () => void;
  /** Open the card drawer on this copy. */
  onOpen: (card: Card, copy: Copy) => void;
  /** Into a row (0-4), or out of every row (`null`). Resolves with the line the cards are now, or null when refused. */
  onPlace: (copy: Copy, row: number | null) => Promise<CopyId | null>;
  /** The copy a hunt led to: ringed and focused. */
  found: CopyId | null;
  /** The copy being dragged right now, if any. */
  draggingId: string | null;
  /** NEO-765: the box is sorted by set, so it flows in set order and nothing moves by hand. */
  sorted?: boolean;
}

/** How a move was asked for: the row picker keeps focus on a picker, Alt+arrows on the card. */
type Via = "select" | "keys";

/**
 * The ref for a Dig deeper button. It leaves the page when the last page lands; if it held focus, `onGone`
 * puts focus somewhere that is still there. A stable callback ref (a new one every render would run its
 * cleanup every render): the cleanup runs as the button leaves, while focus is still on it, so that is
 * where "it held focus" is read.
 *
 * The desk draws a render behind its lines (`copies` is deferred), and the button leaves in the urgent
 * render, before the cards the press added are drawn. So `onGone` waits for `settled` (the desk is
 * showing the lines as they now are): only then is the first added card in the DOM to be found.
 */
function useDigWatch(onGone: (() => void) | undefined, settled: boolean) {
  const goneRef = useRef(onGone);
  const heldRef = useRef(false);
  // Every render: the cleanup runs in the commit's mutation phase, before this effect, and the deferred
  // render that settles the desk has no other signal to wake on.
  useEffect(() => {
    goneRef.current = onGone;
    if (heldRef.current && settled) {
      heldRef.current = false;
      goneRef.current?.();
    }
  });
  return useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    return () => {
      if (document.activeElement === el) heldRef.current = true;
    };
  }, []);
}

export default function BoxDesk({
  box,
  copies: live,
  cards,
  truncated,
  onMore,
  loadingMore = false,
  onMoreGone,
  onOpen,
  onPlace,
  found,
  draggingId,
  sorted = false,
}: BoxDeskProps) {
  // NEO-815: a box of thousands of lines draws behind the urgent work (a press, a drag), never in front of it.
  const copies = useDeferredValue(live);
  const watchDig = useDigWatch(onMoreGone, copies === live);
  const { rows, unsorted } = useMemo(() => boxRows(copies, cards), [copies, cards]);
  const flow = useMemo(() => (sorted ? flowRows(setFlow(copies, cards)) : null), [sorted, copies, cards]);
  const [focusTo, setFocusTo] = useState<{ id: CopyId; via: Via } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useRowWidth(rootRef, `${box.id}:${sorted ? "set" : "rows"}`);
  const tilesIn = (row: number) => (flow ? flow[row]?.length : rows[row]?.length) ?? 0;
  // What is spread out, said and planned (NEO-805): shared with a visitor's box (`useBoxStack`).
  // `said` also carries an Alt+arrow hop that has nowhere to go.
  const stack = useBoxStack({ boxId: box.id, sorted, width, tilesIn, cards, unread: unreadLines(box.count, copies.length, !truncated && !loadingMore) });
  const { setSaid, status, restack, spreadRow, toggleRow, planOf, slotOf, spreadOf } = stack;

  // After a move the card is drawn in another row (a new element), so focus
  // follows it there by id: the line it moved into, which can be a twin it
  // folded into. A move made with the row picker lands on the moved card's
  // picker (the control the collector was using), or on the card when it
  // stands in a stacked row, which has no picker; a hop, on the card.
  // Only if focus is still where they left it: inside the desk, or parked on
  // <body> because the control they used left with the old row. If it has
  // moved elsewhere since (an open Share panel, Box settings), it stays there.
  useEffect(() => {
    if (!focusTo) return;
    // The desk draws a render behind `live`: wait until it shows the lines as they now are, or the card
    // found here is the one in the row it just left, about to be replaced by the one in its new row.
    if (copies !== live) return;
    const find = (attr: string) =>
      rootRef.current?.querySelector<HTMLElement>(`[${attr}="${CSS.escape(focusTo.id)}"]`) ?? null;
    const el = (focusTo.via === "select" ? find("data-box-pick") : null) ?? find("data-box-copy");
    if (el) {
      const held = document.activeElement;
      const stillHere = !held || held === document.body || !!rootRef.current?.contains(held);
      if (stillHere) {
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: "nearest" });
      }
      setFocusTo(null);
    }
  }, [focusTo, copies, live]);

  // The desk draws a render behind `live` (`copies` is deferred), so the found card may arrive a render
  // after `found` does: look again when the lines change, until it has been focused once.
  const foundDone = useRef<string | null>(null);
  useEffect(() => {
    if (!found) {
      foundDone.current = null;
      return;
    }
    if (foundDone.current === found || copies !== live) return;
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-box-copy="${CSS.escape(found)}"]`);
    if (!el) return;
    foundDone.current = found;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }, [found, copies, live]);

  const place = useLatest((copy: Copy, row: number | null, via: Via) => {
    setSaid("");
    void onPlace(copy, row).then((id) => {
      if (id) setFocusTo({ id, via });
    });
  });
  const open = useLatest(onOpen);

  const names = useMemo(() => {
    const out = new Map<CopyId, string>();
    const nameList = lineNames(copies);
    const lines = new Map<string, number>();
    for (const c of copies) lines.set(c.cardId, (lines.get(c.cardId) ?? 0) + 1);
    copies.forEach((c, i) => {
      const card = cards.get(c.cardId);
      const who = card ? shortName(card) : "this card";
      // Two lines of one card read apart by their summary ("Raw, Mint" vs "PSA 9").
      const twins = (lines.get(c.cardId) ?? 0) > 1;
      out.set(c.id, twins ? `${who}, ${nameList[i]}` : who);
    });
    return out;
  }, [copies, cards]);

  const stuck = useLatest((copy: Copy, dir: -1 | 1) => {
    const card = cards.get(copy.cardId);
    const who = names.get(copy.id) ?? (card ? shortName(card) : "this card");
    setSaid(
      dir < 0
        ? `${who} is already in ${rowName(0)}, the front of the box.`
        : `${who} is already on the table. Alt+Up files it into ${rowName(BOX_ROWS - 1)}.`,
    );
  });

  const total = copies.reduce((n, c) => n + c.quantity, 0);
  const item = (copy: Copy, slot?: StackSlot, onSection?: () => void) => {
    const card = cards.get(copy.cardId);
    if (!card) return null;
    return (
      <BoxCard
        key={copy.id}
        copy={copy}
        card={card}
        name={names.get(copy.id) ?? shortName(card)}
        found={found === copy.id}
        lifted={draggingId === copyDragId(copy.id)}
        sorted={sorted}
        pile={slot?.pile ?? false}
        edge={slot?.edge ?? false}
        z={slot?.z}
        stackRow={slot?.row ?? -1}
        onSpread={spreadRow}
        onSection={onSection}
        onOpen={open}
        onPlace={place}
        onStuck={stuck}
      />
    );
  };

  const tile = (t: FlowTile, plan: RowPlan, row: number, i: number, list: readonly FlowTile[]) => {
    if (t.kind === "copy") {
      // NEO-805: in a box sorted by set a piled card presses as the divider heading its section does.
      const { slot, onSection } = stack.copyTile(plan, row, i, list);
      return item(t.copy, slot, onSection);
    }
    return <BoxDividerTile key={t.key} tile={t} spread={stack.dividerSpread(plan, row, i, list, t)} />;
  };
  const cardsIn = (list: FlowTile[]) => list.reduce((n, t) => (t.kind === "copy" ? n + t.copy.quantity : n), 0);

  return (
    <div ref={rootRef}>
      <p role="status" className="sr-only">
        {status}
      </p>
      {flow ? (
        <SortedShell boxId={box.id} name={box.name}>
          {flow.map((list, row) => {
            const kinds = list.map((t): TileKind => (t.kind === "divider" ? "divider" : "card"));
            const at = stack.sectionAt(row, list);
            const plan = planOf(row, kinds, at);
            return (
              <BoxRow
                key={row}
                boxId={box.id}
                row={row}
                count={cardsIn(list)}
                sorted
                note={row === 0 && flow.every((l) => l.length === 0) ? "This box is empty. Hunt for a card below and drop it in the box." : undefined}
                filled={list.length > 0}
                plan={plan}
                spreadHere={spreadOf(row)}
                onToggle={() => toggleRow(row)}
                onRestack={restack}
              >
                {list.map((t, i) => tile(t, plan, row, i, list))}
              </BoxRow>
            );
          })}
        </SortedShell>
      ) : (
        <>
          <div role="region" aria-label={`${box.name}, open`} className="nb-box">
            {rows.map((list, row) => {
              const plan = planOf(
                row,
                list.map((): TileKind => "card"),
              );
              return (
                <BoxRow
                  key={row}
                  boxId={box.id}
                  row={row}
                  count={list.reduce((n, c) => n + c.quantity, 0)}
                  filled={list.length > 0}
                  plan={plan}
                  spreadHere={spreadOf(row)}
                  onToggle={() => toggleRow(row)}
                  onRestack={restack}
                >
                  {list.map((c, i) => item(c, slotOf(plan, row, i, list.length)))}
                </BoxRow>
              );
            })}
          </div>
          <Unsorted boxId={box.id} count={unsorted.length} empty={total === 0}>
            {unsorted.map((c) => item(c))}
          </Unsorted>
        </>
      )}
      {truncated && (
        <NeonButton
          ref={watchDig}
          type="button"
          variant="secondary"
          outline
          onClick={onMore}
          aria-busy={loadingMore || undefined}
          className="mt-3 min-h-10 max-sm:min-h-11"
        >
          Dig deeper into {box.name}
        </NeonButton>
      )}
    </div>
  );
}

/** A box sorted by set: the whole box is the one place a hunted card drops (the table strip's id). */
function SortedShell({ boxId, name, children }: { boxId: string; name: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: unsortedDropId(boxId) });
  return (
    <div
      ref={setNodeRef}
      role="region"
      aria-label={`${name}, open`}
      data-over={isOver ? "true" : undefined}
      className="nb-box nb-box--sorted"
    >
      {children}
    </div>
  );
}

/**
 * A divider card in a sorted box: card-size (72px wide, a card's shape), in the
 * Pick List's colour for its kind, the set's title or the variant's name
 * across it, wrapping. A label, not a control, until its row stacks (NEO-805):
 * then it is a button named by its text, with aria-expanded saying whether the
 * cards behind it are spread out: it spreads them and presses back to stack
 * them. The item's `aria-label` ("Set divider: ...", "Parallel divider: ...")
 * names it either way.
 */
function BoxDividerTile({
  tile,
  spread,
}: {
  tile: Extract<FlowTile, { kind: "divider" }>;
  /** In a stacked row: its place in the pile, whether its section is spread out, and what pressing it does. */
  spread?: DividerSpread;
}) {
  // A resize that makes the row fit turns this button into a plain label: the keyboard stays in the row, on its first card.
  const parkFocus = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => {
      if (document.activeElement === node) firstCardIn(node.closest("ul"))?.focus({ preventScroll: true });
    };
  }, []);
  // The whole card is the press, not only the button inside it: the card's padding and its tab are outside the button,
  // and a press there must spread this section, never fall through to the row's own press (which spreads the whole
  // row). The button's own click (and Enter or Space on it) bubbles here, so the button carries no handler. Every
  // press moves focus to the button: Safari and macOS Firefox don't focus a button a pointer presses, and Escape
  // must find it.
  const press = (e: MouseEvent<HTMLLIElement>) => {
    e.stopPropagation();
    e.currentTarget.querySelector("button")?.focus({ preventScroll: true });
    spread?.onPress();
  };
  return (
    <li
      aria-label={tile.label}
      className={`nb-box-divcard ${VARIANT_CHIP[tile.role]}`}
      data-pile={spread?.pile ? "true" : undefined}
      data-spread={spread && !spread.pile ? "true" : undefined}
      style={spread ? ({ "--z": spread.z } as CSSProperties) : undefined}
      onClick={spread ? press : undefined}
    >
      {spread ? (
        <button
          ref={parkFocus}
          type="button"
          aria-expanded={spread.open}
          aria-label={tile.text}
          className="nb-box-divcard-press"
        >
          <span className="nb-box-divcard-text">{tile.text}</span>
        </button>
      ) : (
        tile.text
      )}
    </li>
  );
}

/** The first card in a row's list (a row with tiles to stack always has one: a divider only stands in front of cards). */
const firstCardIn = (list: ParentNode | null | undefined) => list?.querySelector<HTMLElement>("[data-box-copy]") ?? null;

function BoxRow({
  boxId,
  row,
  count,
  filled,
  sorted = false,
  note,
  plan,
  spreadHere = null,
  onToggle,
  onRestack,
  children,
}: {
  boxId: string;
  row: number;
  count: number;
  /** Something stands in the row (a card, or in a sorted box a divider). */
  filled: boolean;
  /** NEO-765: a sorted box's row is no drop target; an empty one shows only its well. */
  sorted?: boolean;
  /** A sorted box's one line when it holds nothing. */
  note?: string;
  /** NEO-805: how the row is drawn. Absent, or `fit`: as it always was. */
  plan?: RowPlan;
  /** What is spread out in it: the whole row, one divider's section, or nothing. The row's button stays while the whole row is. */
  spreadHere?: "row" | "section" | null;
  /** Spread the row out, or stack it again when it is. */
  onToggle?: () => void;
  /** Stack the spread-out row (or section) again. */
  onRestack?: () => void;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: rowDropId(boxId, row), data: { row }, disabled: sorted });
  const name = rowName(row);
  return (
    <StackRow
      row={row}
      count={count}
      sorted={sorted}
      plan={plan}
      spreadHere={spreadHere}
      onToggle={onToggle}
      onRestack={onRestack}
      rowRef={sorted ? undefined : setNodeRef}
      over={!sorted && isOver}
      showList={sorted ? filled : count !== 0}
      instead={
        sorted ? (
          filled ? null : note ? <p className="nb-box-empty">{note}</p> : null
        ) : count === 0 ? (
          <p className="nb-box-empty">Empty. Drag a card in, or pick {name} under one.</p>
        ) : null
      }
    >
      {children}
    </StackRow>
  );
}

/**
 * NEO-805 — a box row that stacks when its tiles do not fit: the row's left
 * column (a button once the row stacks), the list of cards, the kraft press
 * and Escape. The owner's `BoxRow` adds its drop target and empty-row
 * coaching; a visitor's row (NEO-804) is this alone, so nothing a visitor
 * presses can move a card.
 */
function StackRow({
  row,
  count,
  sorted = false,
  plan,
  spreadHere = null,
  onToggle,
  onRestack,
  rowRef,
  over = false,
  showList = true,
  instead = null,
  children,
}: {
  row: number;
  count: number;
  /** A box sorted by set: the kraft of a row spread whole stacks it again. */
  sorted?: boolean;
  plan?: RowPlan;
  spreadHere?: "row" | "section" | null;
  onToggle?: () => void;
  onRestack?: () => void;
  /** The owner's drop target. */
  rowRef?: Ref<HTMLDivElement>;
  /** A card is being dragged over the row. */
  over?: boolean;
  /** The list, or `instead` of it (an empty row's note). */
  showList?: boolean;
  instead?: ReactNode;
  children: ReactNode;
}) {
  const name = rowName(row);
  const listId = useId();
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  // The row's button goes when the row fits and nothing is spread out: the keyboard stays in the row, on its first card.
  const toggleNode = useCallback(
    (node: HTMLButtonElement | null) => {
      toggleRef.current = node;
      if (!node) return;
      return () => {
        if (document.activeElement === node) firstCardIn(document.getElementById(listId))?.focus({ preventScroll: true });
      };
    },
    [listId],
  );
  const stacked = plan?.mode === "stacked" ? plan : null;
  const sectionOpen = stacked?.spread != null;

  // Where the keyboard goes as what is spread out stacks again. A row that fits is spread out only for its button's
  // sake, so the button goes with the spread: the keyboard goes to the row's first card. Else it goes to `stay`.
  const keepFocus = (stay: HTMLElement | null) => {
    const to = plan?.mode === "fit" ? firstCardIn(document.getElementById(listId)) : stay;
    to?.focus({ preventScroll: true });
  };
  // Escape stacks what is spread out again (a tooltip's own Escape has already
  // closed it and said so by preventing the default, so that press is not ours),
  // and the keyboard goes back to what spread it: the divider whose section was
  // open, else the row's button.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || spreadHere === null) return;
    if ((e.target as HTMLElement).tagName === "SELECT") return;
    e.preventDefault();
    const divider = sectionOpen ? e.currentTarget.querySelector<HTMLElement>('ul button[aria-expanded="true"]') : null;
    onRestack?.();
    keepFocus(divider ?? toggleRef.current);
  };
  // Pressing the button of a spread row that a resize has since made fit stacks it, and the button goes with it.
  const press = () => {
    if (spreadHere === "row") keepFocus(null);
    onToggle?.();
  };
  // The kraft between the cards of a stacked row spreads it, as its cards do. The kraft of a row spread whole stacks
  // it again, as its button does, but only in a box sorted by set: only the list itself, never a card, divider, picker
  // or anything else inside it. The click that ends a drag never gets here: dnd-kit swallows it.
  const onBackground = (e: MouseEvent<HTMLUListElement>) => {
    if (sorted && spreadHere === "row") {
      if (e.target !== e.currentTarget) return;
      onRestack?.();
      keepFocus(toggleRef.current);
      return;
    }
    if ((e.target as HTMLElement).closest("button")) return;
    onToggle?.();
  };
  const list = (
    <ul
      id={listId}
      className={`nb-box-cards${
        stacked
          ? ` nb-box-cards--stacked${stacked.edge !== null ? " nb-box-cards--edge" : ""}${
              stacked.edge !== null && stacked.edge < SIDEWAYS_AT ? " nb-box-cards--sideways" : ""
            }${stacked.step < SEAM_AT ? " nb-box-cards--dense" : ""}${sectionOpen ? " nb-box-cards--wrap" : ""}`
          : sorted && spreadHere === "row"
            ? " nb-box-cards--press"
            : ""
      }`}
      style={
        stacked
          ? ({
              "--step": `${stacked.step}px`,
              "--head": `${stacked.head}px`,
              ...(stacked.edge !== null ? { "--edge": `${stacked.edge}px`, "--gap": `${stacked.gap}px` } : {}),
            } as CSSProperties)
          : undefined
      }
      onClick={stacked || (sorted && spreadHere === "row") ? onBackground : undefined}
    >
      {children}
    </ul>
  );
  return (
    <div
      ref={rowRef}
      role="group"
      aria-label={`${name}, ${count} ${count === 1 ? "card" : "cards"}`}
      data-over={over ? "true" : undefined}
      className="nb-box-row"
      onKeyDown={onKeyDown}
    >
      {(plan && plan.mode !== "fit") || spreadHere === "row" ? (
        <RowToggle
          name={name}
          count={count}
          tab={TABS[row]}
          open={spreadHere === "row"}
          controls={listId}
          onToggle={press}
          buttonRef={toggleNode}
        />
      ) : (
        <div aria-hidden="true" className="nb-box-divider">
          <span className="nb-box-tab" style={{ "--tab": TABS[row] } as CSSProperties}>
            {name}
          </span>
          {count}
        </div>
      )}
      {showList ? list : instead}
    </div>
  );
}

function Unsorted({ boxId, count, empty, children }: { boxId: string; count: number; empty: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: unsortedDropId(boxId) });
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label="Not sorted into a row yet"
      data-over={isOver ? "true" : undefined}
      className="nb-box-unsorted"
    >
      <p className="text-sm font-bold text-ink">Not sorted into a row yet</p>
      {count === 0 ? (
        <p className="mt-1 text-sm text-ink-2">
          {empty
            ? "This box is empty. Hunt for a card below and drop it in a row to put it up for sale."
            : "All sorted. Drag a card here to pull it out of its row."}
        </p>
      ) : (
        <ul className="nb-box-cards">{children}</ul>
      )}
    </div>
  );
}

/** Where a row hop lands: front is row 0, the table strip is past the last row. */
function hop(slot: number | undefined, dir: -1 | 1): number | null | undefined {
  const at = slot !== undefined && slot >= 0 && slot < BOX_ROWS ? slot : BOX_ROWS;
  const to = at + dir;
  if (to < 0 || to > BOX_ROWS) return undefined;
  return to === BOX_ROWS ? null : to;
}

/**
 * NEO-815: the lines a box holds that its desk has not drawn yet, by the box's stored count (0 when it has none).
 * Once the read is complete (no Dig deeper offered, no page on its way) nothing is left to read, whatever a stale
 * or too-high stored count says: rows that fit are never held as edges for lines that can never arrive.
 */
function unreadLines(count: ContainerCount | null | undefined, read: number, complete: boolean): number {
  return count && !complete ? Math.max(0, count.lines - read) : 0;
}

/**
 * A function with one identity for the life of the desk that always calls the latest one passed. Tiles are
 * memoised on their handlers, so a handler rebuilt by every render (the parent's inline arrow, one that reads
 * the cards) would draw every tile again for a render that changed nothing they show (NEO-815).
 */
function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}

const BoxCard = memo(function BoxCard({
  copy,
  card,
  name,
  found,
  lifted,
  sorted,
  pile,
  edge: edgeOnly,
  z,
  stackRow,
  onSpread,
  onSection,
  onOpen,
  onPlace,
  onStuck,
}: {
  copy: Copy;
  card: Card;
  name: string;
  found: boolean;
  lifted: boolean;
  /** NEO-765: a sorted box's card is pressed and read, never moved by hand. */
  sorted: boolean;
  /** NEO-805: the card stands in a stacked row: only its edge shows, so the first press spreads the row. */
  pile: boolean;
  /** NEO-815: only a hairline of it shows (`StackSlot.edge`): drawn as a plain edge, not a whole card. */
  edge: boolean;
  /** Its place in a stacked row's pile (the front card is on top), or undefined in a row that is not stacked. */
  z?: number;
  /** The stacked row it stands in. */
  stackRow: number;
  onSpread: (row: number) => void;
  /** NEO-805: in a box sorted by set, pressing a piled card does what pressing the divider heading its section does. */
  onSection?: () => void;
  onOpen: (card: Card, copy: Copy) => void;
  onPlace: (copy: Copy, row: number | null, via: Via) => void;
  /** An Alt+arrow hop past the front (-1) or the back (1): nowhere to go. */
  onStuck: (copy: Copy, dir: -1 | 1) => void;
}) {
  const { setNodeRef, setActivatorNodeRef, listeners } = useDraggable({
    id: copyDragId(copy.id),
    data: { copyId: copy.id },
    disabled: sorted || pile,
  });
  // A photo has no printed corner of its own, so a card in the pile wears the strip a drawn card carries (set and number).
  // A focused card, or the one a hunt found, is drawn whole even when only a hairline of it shows.
  const [focused, setFocused] = useState(false);
  const edge = edgeOnly && !focused && !found;
  const image = useCardImage(pile && !edge ? card.id : undefined);
  const photo = Boolean(image?.front ?? image?.back);
  // The press that spreads the row: shared with a visitor's card (`useCardPress`).
  const { faceNode, onPress, onBlur: onPressBlur, pressed } = useCardPress({
    pile,
    stackRow,
    onSpread,
    onSection,
    open: () => onOpen(card, copy),
    activator: setActivatorNodeRef,
  });
  // Pointer drags only: the keyboard has the row picker and Alt+arrows, so
  // Enter still opens the card instead of picking it up. A card in a stacked
  // row is not dragged: pressing it spreads the row.
  const pointer =
    sorted || pile
      ? {}
      : {
          onMouseDown: listeners?.onMouseDown as MouseEventHandler<HTMLButtonElement> | undefined,
          onTouchStart: listeners?.onTouchStart as TouchEventHandler<HTMLButtonElement> | undefined,
        };
  const row = copy.slot !== undefined && copy.slot >= 0 && copy.slot < BOX_ROWS ? copy.slot : null;

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const dir = e.key === "ArrowUp" ? -1 : 1;
    const to = hop(copy.slot, dir);
    if (to !== undefined) onPlace(copy, to, "keys");
    else onStuck(copy, dir);
  };
  return (
    <li
      ref={setNodeRef}
      className="nb-box-card"
      data-lifted={lifted ? "true" : undefined}
      data-pile={pile ? "true" : undefined}
      data-spread={z !== undefined && !pile ? "true" : undefined}
      style={z === undefined ? undefined : ({ "--z": z } as CSSProperties)}
    >
      <IdTooltip content={<IdLines title={cardCaption(card)} lines={[cardNumberLine(card)]} />}>
        <button
          ref={faceNode}
          type="button"
          {...pointer}
          onClick={onPress}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            onPressBlur?.();
          }}
          onKeyDown={sorted ? undefined : onKeyDown}
          tabIndex={pile ? -1 : undefined}
          data-box-copy={copy.id}
          data-found={found ? "true" : undefined}
          data-pressed={pressed ? "true" : undefined}
          aria-haspopup={pile ? undefined : "dialog"}
          aria-label={havePocketLabel(card, [copy])}
          aria-keyshortcuts={sorted ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
          className="nb-box-face"
        >
          {edge ? (
            <span aria-hidden="true" className="nb-box-edge" />
          ) : (
            <span className="block">
              <CardFace model={card} size="fill" serial={copy.serialNumber} />
              {photo && (
                <span aria-hidden="true" className="nb-box-corner">
                  <span className="nb-box-corner-row">
                    <span className="nb-box-corner-set">
                      {card.set.season} {card.set.name}
                    </span>
                    <span className="nb-box-corner-num">#{card.cardNumber}</span>
                  </span>
                </span>
              )}
            </span>
          )}
          {copy.quantity > 1 && !edge && (
            <span aria-hidden="true" className="nb-box-qty">
              ×{copy.quantity}
            </span>
          )}
        </button>
      </IdTooltip>
      {!sorted && !pile && (
        <select
          aria-label={`Row for ${name}`}
          data-box-pick={copy.id}
          className="nb-box-row-pick"
          value={row === null ? "" : String(row)}
          onChange={(e) => onPlace(copy, e.target.value === "" ? null : Number(e.target.value), "select")}
        >
          {Array.from({ length: BOX_ROWS }, (_, r) => (
            <option key={r} value={r}>
              {rowName(r)}
            </option>
          ))}
          <option value="">Not in a row</option>
        </select>
      )}
    </li>
  );
});

// ---------------------------------------------------------------------------
// A box for a visitor (NEO-804)
// ---------------------------------------------------------------------------

interface ReadOnlyBoxDeskProps {
  box: Pick<Container, "name"> & { count?: ContainerCount | null };
  /** The box's copies, up to what the page has read. */
  copies: readonly Copy[];
  cards: CardsById;
  /** More copies than `copies` holds: offer to load more. */
  truncated: boolean;
  onMore: () => void;
  /** The next page is being read: Dig deeper says it is busy. */
  loadingMore?: boolean;
  /**
   * Dig deeper left the page (the last page landed) while it held focus: the
   * page puts focus somewhere that is still there.
   */
  onMoreGone?: () => void;
  /** Open the card on this copy. */
  onOpen: (card: Card, copy: Copy) => void;
  /** The box is sorted by set: its cards flow in set order, with dividers. */
  sorted?: boolean;
}

/**
 * NEO-804 — the open box for a visitor on a share link: the same kraft box
 * and rows (`BoxDesk`), read only. It takes none of the owner's handlers, and
 * calls no drag hook, so nothing a visitor presses can move a card: a card
 * button opens it, and "Dig deeper" reads the next page. No row pickers, no
 * Alt+arrows, no hunt-tray drop wording, no id tooltips.
 *
 * NEO-805 (Jason, 2026-12-13: "stacks too, in the same PR") — its rows stack
 * exactly as the owner's do, by the same pieces (`useBoxStack`, `StackRow`,
 * `BoxDividerTile`): a row that fits is drawn as it always was; one that does
 * not piles its cards, the row's column and a press on the pile spread it, a
 * divider (or a piled card in a box sorted by set) spreads only its section,
 * one at a time, and Escape stacks it again. The second press on a card opens
 * it.
 */
export function ReadOnlyBoxDesk({
  box,
  copies: live,
  cards,
  truncated,
  onMore,
  loadingMore = false,
  onMoreGone,
  onOpen,
  sorted = false,
}: ReadOnlyBoxDeskProps) {
  // NEO-815: a box of thousands of lines draws behind the urgent work (a press, Escape), never in front of it.
  const copies = useDeferredValue(live);
  const watchDig = useDigWatch(onMoreGone, copies === live);
  const { rows, unsorted } = useMemo(() => boxRows(copies, cards), [copies, cards]);
  const flow = useMemo(() => (sorted ? flowRows(setFlow(copies, cards)) : null), [sorted, copies, cards]);
  // A visitor sees what is in the box, not its furniture: an empty row is left out, and the cards
  // that sit in no row are just cards, with no heading (Jason, 2026-12-13, collector pass).
  const lists: readonly (readonly unknown[])[] = flow ?? rows;
  const shown = lists.flatMap((list, row) => (list.length > 0 ? [row] : []));
  const rootRef = useRef<HTMLDivElement>(null);
  // The width is read off the first row drawn; with none (every card loose) there is nothing to stack.
  const width = useRowWidth(rootRef, `${box.name}:${sorted ? "set" : "rows"}:${shown.length > 0}`);
  const stack = useBoxStack({
    boxId: box.name,
    sorted,
    width,
    tilesIn: (row) => lists[row]?.length ?? 0,
    cards,
    unread: unreadLines(box.count, copies.length, !truncated && !loadingMore),
  });
  const { status, restack, spreadRow, toggleRow, planOf, slotOf, spreadOf } = stack;
  const item = (copy: Copy, slot?: StackSlot, onSection?: () => void) => {
    const card = cards.get(copy.cardId);
    if (!card) return null;
    return (
      <VisitorCard
        key={copy.id}
        copy={copy}
        card={card}
        pile={slot?.pile ?? false}
        edge={slot?.edge ?? false}
        z={slot?.z}
        stackRow={slot?.row ?? -1}
        onSpread={spreadRow}
        onSection={onSection}
        onOpen={onOpen}
      />
    );
  };
  const filledRows = shown.map((row) => {
    if (flow) {
      const list = flow[row];
      const kinds = list.map((t): TileKind => (t.kind === "divider" ? "divider" : "card"));
      const plan = planOf(row, kinds, stack.sectionAt(row, list));
      const body = list.map((t, i) => {
        if (t.kind === "copy") {
          const { slot, onSection } = stack.copyTile(plan, row, i, list);
          return item(t.copy, slot, onSection);
        }
        return <BoxDividerTile key={t.key} tile={t} spread={stack.dividerSpread(plan, row, i, list, t)} />;
      });
      const count = list.reduce((n, t) => (t.kind === "copy" ? n + t.copy.quantity : n), 0);
      return { row, count, plan, body };
    }
    const list = rows[row];
    const plan = planOf(
      row,
      list.map((): TileKind => "card"),
    );
    return {
      row,
      count: list.reduce((n, c) => n + c.quantity, 0),
      plan,
      body: list.map((copy, i) => item(copy, slotOf(plan, row, i, list.length))),
    };
  });
  const looseCards = !flow && unsorted.length > 0 && (
    <div
      role="group"
      aria-label={filledRows.length > 0 ? "Cards not in a row" : undefined}
      className={filledRows.length > 0 ? "nb-box-plain mt-4" : "nb-box-plain"}
    >
      <ul className="nb-box-cards !px-0">{unsorted.map((copy) => item(copy))}</ul>
    </div>
  );
  return (
    <div ref={rootRef}>
      <p role="status" className="sr-only">
        {status}
      </p>
      {filledRows.length > 0 ? (
        <div role="region" aria-label={`${box.name}, open`} className={flow ? "nb-box nb-box--sorted" : "nb-box"}>
          {filledRows.map(({ row, count, plan, body }) => (
            <StackRow
              key={row}
              row={row}
              count={count}
              sorted={sorted}
              plan={plan}
              spreadHere={spreadOf(row)}
              onToggle={() => toggleRow(row)}
              onRestack={restack}
            >
              {body}
            </StackRow>
          ))}
        </div>
      ) : (
        // Every card is unsorted: no box, just the cards.
        <div role="region" aria-label={`${box.name}, open`}>
          {looseCards}
        </div>
      )}
      {filledRows.length > 0 && looseCards}
      {truncated && (
        <NeonButton
          ref={watchDig}
          type="button"
          variant="secondary"
          outline
          onClick={onMore}
          aria-busy={loadingMore || undefined}
          className="mt-3 min-h-10 max-sm:min-h-11"
        >
          Dig deeper into {box.name}
        </NeonButton>
      )}
    </div>
  );
}

/**
 * A card for a visitor: pressed, it opens (a card in a pile of a stacked row spreads first, as the owner's does).
 * Its quantity shows; it has no drag handle, no row picker and no id tooltip.
 */
const VisitorCard = memo(function VisitorCard({
  copy,
  card,
  pile = false,
  edge: edgeOnly = false,
  z,
  stackRow = -1,
  onSpread,
  onSection,
  onOpen,
}: {
  copy: Copy;
  card: Card;
  /** NEO-805: the card stands in a stacked row's pile: only its edge shows, so the first press spreads. */
  pile?: boolean;
  /** NEO-815: only a hairline of it shows (`StackSlot.edge`): drawn as a plain edge, not a whole card. */
  edge?: boolean;
  /** Its place in a stacked row's pile (the front card is on top), or undefined in a row that is not stacked. */
  z?: number;
  /** The stacked row it stands in. */
  stackRow?: number;
  onSpread?: (row: number) => void;
  /** In a box sorted by set, pressing a piled card does what pressing the divider heading its section does. */
  onSection?: () => void;
  onOpen: (card: Card, copy: Copy) => void;
}) {
  // A focused card is drawn whole even when only a hairline of it shows.
  const [focused, setFocused] = useState(false);
  const edge = edgeOnly && !focused;
  const { faceNode, onPress, onBlur: onPressBlur, pressed } = useCardPress({
    pile,
    stackRow,
    onSpread: onSpread ?? (() => undefined),
    onSection,
    open: () => onOpen(card, copy),
  });
  return (
    <li
      className="nb-box-card"
      data-pile={pile ? "true" : undefined}
      data-spread={z !== undefined && !pile ? "true" : undefined}
      style={z === undefined ? undefined : ({ "--z": z } as CSSProperties)}
    >
      <button
        ref={faceNode}
        type="button"
        onClick={onPress}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          onPressBlur?.();
        }}
        tabIndex={pile ? -1 : undefined}
        data-box-copy={copy.id}
        data-pressed={pressed ? "true" : undefined}
        aria-haspopup={pile ? undefined : "dialog"}
        aria-label={havePocketLabel(card, [copy])}
        className="nb-box-face"
      >
        {edge ? (
          <span aria-hidden="true" className="nb-box-edge" />
        ) : (
          <span className="block">
            <CardFace model={card} size="fill" />
          </span>
        )}
        {copy.quantity > 1 && !edge && (
          <span aria-hidden="true" className="nb-box-qty">
            ×{copy.quantity}
          </span>
        )}
      </button>
    </li>
  );
});

// ---------------------------------------------------------------------------
// The Up for Trade pile, drawn as a box (My Boxes)
// ---------------------------------------------------------------------------

interface TradeBoxProps {
  /** The Up for Trade pile (a system container, never a home). */
  pile: Container;
  /** Every flagged copy, binders' and boxes' alike, up to what the page has loaded. */
  copies: readonly Copy[];
  cards: CardsById;
  /** The shelf, to name a copy's home when the store did not. */
  homes?: readonly NamedBinder[];
  /** More copies than `copies` holds: offer to load more. */
  truncated: boolean;
  onMore: () => void;
  /** Open the card drawer on this copy. */
  onOpen: (card: Card, copy: Copy) => void;
  /** The copy a hunt led to: ringed and focused. */
  found: CopyId | null;
}

/**
 * The Up for Trade pile from the inventory side: one well, no rows (the pile
 * is not a home, so nothing is filed in it), the cards in box order. Each
 * card wears a tag under it saying where it lives: "In <binder>" for one
 * kept in the collection, the box's name for one for sale. Pressing a card
 * opens the drawer on that copy, where it comes off the pile.
 */
export function TradeBox({ pile, copies, cards, homes, truncated, onMore, onOpen, found }: TradeBoxProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!found) return;
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-box-copy="${CSS.escape(found)}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }, [found]);
  const shown = boxOrder(copies, cards).filter((c) => c.quantity > 0 && cards.has(c.cardId));
  const total = shown.reduce((n, c) => n + c.quantity, 0);

  return (
    <div ref={rootRef}>
      {/* One named group, with the count: a region around it would only say the pile's name twice. */}
      <div className="nb-box nb-box--pile">
        <div className="nb-box-well" role="group" aria-label={`${pile.name}, ${total} ${total === 1 ? "card" : "cards"}`}>
          {shown.length === 0 ? (
            <p className="nb-box-empty">Nothing up for trade yet. Hunt for a card below and put it on the pile.</p>
          ) : (
            <ul className="nb-box-cards">
              {shown.map((copy) => {
                const card = cards.get(copy.cardId)!;
                const where = binderText(copy, homes) || (copy.homeKind === "box" ? "a box" : "a binder");
                const tag = copy.homeKind === "box" ? where : `In ${where}`;
                return (
                  <li key={copy.id} className="nb-box-card">
                    <IdTooltip content={<IdLines title={cardCaption(card)} lines={[cardNumberLine(card), tag]} />}>
                      <button
                        type="button"
                        onClick={() => onOpen(card, copy)}
                        data-box-copy={copy.id}
                        data-found={found === copy.id ? "true" : undefined}
                        aria-haspopup="dialog"
                        aria-label={`${havePocketLabel(card, [copy])}, in ${where}`}
                        className="nb-box-face"
                      >
                        <span className="block">
                          <CardFace model={card} size="fill" serial={copy.serialNumber} />
                        </span>
                        {copy.quantity > 1 && (
                          <span aria-hidden="true" className="nb-box-qty">
                            ×{copy.quantity}
                          </span>
                        )}
                      </button>
                    </IdTooltip>
                    <span
                      aria-hidden="true"
                      className={`nb-box-where${copy.homeKind === "box" ? "" : " nb-box-where--binder"}`}
                    >
                      {tag}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      {truncated && (
        <NeonButton type="button" variant="secondary" outline onClick={onMore} className="mt-3 min-h-10 max-sm:min-h-11">
          Dig deeper into {pile.name}
        </NeonButton>
      )}
    </div>
  );
}
