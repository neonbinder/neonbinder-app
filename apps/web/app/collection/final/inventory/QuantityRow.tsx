import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type Ref } from "react";
import { CheckIcon, ExclamationTriangleIcon, PlusIcon } from "@heroicons/react/20/solid";
import { InformationCircleIcon, QueueListIcon } from "@heroicons/react/24/outline";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { QUIET_BUTTON, useLiverySurface } from "../../prototypes/p1/ui";
import type { RowActions } from "../CardRows";
import { cardLabel, cardSubject, printRunLabel, setAndVariant, shortCardName, teamNames, teamTextColor } from "../data/labels";
import { inventoryCopies, useCollectionActions, useCopiesOf, useDefaultCondition, writeErrorMessage } from "../data/store";
import type { Card, Container, Copy, CopyId, QuantityResult } from "../data/types";
import { startWrite, usePageApi } from "../pageApi";
import { FeatureBadges } from "./badges";
import { useQuickEntry } from "./QuickEntry";
import {
  belowDetailedMessage,
  boxTotal,
  detailedQuantity,
  linesInBox,
  parseQuantity,
  QUANTITY_FIELD_DIGITS,
  QUANTITY_RANGE_MESSAGE,
  quantityInRange,
  setApartText,
  stockTotal,
} from "./targetBox";

/** Marks a row's quantity field, so Enter can find the next row's. */
const FIELD_ATTR = "data-qty-field";
/** Marks a row's other controls (Checklist, Details), reached with ← →. */
const ROW_CONTROL_ATTR = "data-qty-control";

/** Checklist / Details: a 44px icon square on a phone, a quiet word from sm up. */
const ROW_ICON_BUTTON = "inline-flex items-center justify-center max-sm:min-h-11 max-sm:min-w-11 max-sm:px-0";

/** What the status line says when a field is left blank: the number went back. */
export const BLANK_MESSAGE = "Nothing changed. Type 0 to clear it.";

/** How long the Saved mark stays after the last save lands. */
export const SAVED_MARK_MS = 2000;

/**
 * `saved` remembers what the row read before the save (`base`) and what it
 * should read once the save's own refresh of the copies lands (`expect`), as
 * `stock:boxTotal:detailed` keys. The mark holds while the copies read either
 * and drops when they read anything else: a change from somewhere else.
 */
type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; base: string; expect: string }
  | { kind: "error"; message: string };

const IDLE: Status = { kind: "idle" };

/**
 * What the status line says once a quantity lands. The server counts plain
 * copies only (`before` / `after`); `detailed` is the box's other copies, so
 * the line reports the box's total, the number the field shows.
 */
export function quantityMessage(
  name: string,
  box: Pick<Container, "name">,
  r: Pick<QuantityResult, "before" | "after" | "tookPhotos">,
  detailed = 0,
): string {
  const before = r.before + detailed;
  const after = r.after + detailed;
  if (after > before) return `Boxed ${after - before} more of ${name}. ${after} in ${box.name}.`;
  if (after < before) {
    return `Pulled ${before - after} of ${name} from ${box.name}${r.tookPhotos ? ", with its photos" : ""}. ${after} left.`;
  }
  return `${name} stays at ${after} in ${box.name}.`;
}

/**
 * The row's columns, shared with `QuantityHeader` so the headings sit over
 * what they name. Phone: in stock | name | controls, the card's copies under
 * the name; from sm the number gets a column; from md the copies sit beside
 * the name. The in-stock and controls columns are fixed widths, so every row
 * of a list lines up with one heading row.
 */
const GRID =
  "grid gap-x-1 gap-y-0 grid-cols-[2.75rem_minmax(0,1fr)_auto] sm:gap-x-2 sm:grid-cols-[3rem_auto_minmax(0,1fr)_auto] md:grid-cols-[3rem_auto_minmax(0,1fr)_10rem_auto]";
/** The in-stock column's number, and its heading. */
const STOCK_CELL = "col-start-1 row-start-1 flex min-w-0 flex-col items-center text-center";
/** The box field's column: the field and its +, then room for the Saved mark. */
const FIELD_CELL = "w-24 shrink-0 sm:w-40";
/** Details, the row's last column (a search hit adds Checklist and widens it). */
const ACTIONS_CELL = "flex w-11 shrink-0 justify-end gap-1 sm:w-16";
const CONTROLS_CELL = "flex gap-1 sm:gap-2";
const CONTROLS_AT = "col-start-3 row-start-1 sm:col-start-4 md:col-start-5";

/**
 * The column headings, once above a list of `QuantityRow`s: "In stock" over
 * the number, "In <box>" over the field. Labels for the sighted: every cell
 * already names itself to a reader ("3 in stock", "Quantity of ... in <box>"),
 * so this row is hidden from one.
 */
export function QuantityHeader({ boxName }: { boxName: string }) {
  return (
    <div
      aria-hidden="true"
      className={`${GRID} items-end border border-transparent px-2 pb-1 text-xs text-ink-3 sm:px-2.5`}
    >
      <span className={`${STOCK_CELL} justify-end`}>In stock</span>
      <span className={`${CONTROLS_CELL} ${CONTROLS_AT} items-end`}>
        <span className={`${FIELD_CELL} min-w-0 wrap-anywhere leading-tight`}>In {boxName}</span>
        <span className={ACTIONS_CELL} />
      </span>
    </div>
  );
}

function stop(fn: () => void) {
  return (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
}

/** The field `step` rows away from this one in the same list, if any. */
function fieldBeside(from: HTMLElement, step: 1 | -1): HTMLInputElement | null {
  const list = from.closest("[data-qty-list], ul");
  if (!list) return null;
  const fields = [...list.querySelectorAll<HTMLInputElement>(`input[${FIELD_ATTR}]`)];
  const i = fields.indexOf(from as HTMLInputElement);
  return i < 0 ? null : (fields[i + step] ?? null);
}

/** The row's controls in order: the field, then Checklist / Details. */
function rowControls(from: HTMLElement): HTMLElement[] {
  const row = from.closest("li");
  if (!row) return [];
  return [...row.querySelectorAll<HTMLElement>(`input[${FIELD_ATTR}], [${ROW_CONTROL_ATTR}]`)];
}

/**
 * NEO-364 (D9–D11), NEO-844 — one checklist card on the inventory side: what
 * the dealer has, and a quantity field to add to the target box.
 *
 * The row leads with IN STOCK: every copy of the card in any of the dealer's
 * boxes (the `copies` prop spans boxes and leaves binders out), read-only,
 * bold when owned, muted when not. The card's name follows; what sets its
 * copies apart ("1 PSA 9", "has a note", "3 in Monster Box") sits beside it,
 * or under it on a phone. The box field is the secondary part, at the right
 * with its +: it shows EVERY copy of the card in the target box (a graded or
 * noted copy included), and typing sets that total. The server's
 * `setBoxQuantity` still sets only PLAIN copies, so the row sends the typed
 * total less the box's detailed copies (raw, nothing noted, not up for
 * trade: see `isPlainLine`); a photo alone sets no copy apart, NEO-431.
 * Higher adds plain copies, lower removes only plain ones, and a total
 * below the detailed copies is refused with nothing written (they go in
 * Details). Leaving the field writes in one go, through the page's commit
 * queue, so Tab never waits on a write.
 *
 * Keyboard: the field is the row's only Tab stop, so Tab walks field to
 * field. → at the end of the field reaches Details (and Checklist on a search
 * hit), ← comes back. Enter commits and moves to the next row's field,
 * Shift+Enter to the one above; Escape puts back what was there, in place.
 * Ctrl/⌘+Z with nothing typed takes back the page's last change (the status
 * line's Undo); once something is typed it is the field's own text undo.
 * Left blank, the field puts its number back and the status line says so
 * (unless it is still offering an Undo: that stays). A count past 999 is
 * refused on the spot, in the server's words, and never cut down to fit.
 *
 * The + right after the field boxes one more plain copy, through the same
 * write, status line and Undo as a typed number. It is for the pointer and
 * the screen reader only (no Tab stop, not on the arrows), so quick entry's
 * keyboard is exactly the field's.
 *
 * Saving shows beside the field: a dot while the write is on its way, a check
 * (and, from sm up, the word Saved) when it lands, for about two seconds, or
 * the server's reason and the old number back when it is refused. The page's
 * status line says what changed, with one Undo.
 */
export default function QuantityRow({
  card,
  copies,
  showSet = false,
  labelled = false,
  isSelected = false,
  highlighted = false,
  onOpen,
  onRowClick,
  onOpenChecklist,
  groupRef,
  raiseHeld,
}: {
  card: Card;
  /** The card's box copies (any box; never a binder copy). `undefined` while they load. */
  copies: Copy[] | undefined;
  /** Search results span sets: say which set and variant on the subline. */
  showSet?: boolean;
  /**
   * The row names its own columns ("In stock", "In <box>"): for a list with
   * no `QuantityHeader` above it, such as search results.
   */
  labelled?: boolean;
  isSelected?: boolean;
  highlighted?: boolean;
  /** Details: the card drawer, on this line item when there is one. */
  /** `edit`: open the drawer editing the card's line (when it has exactly one). */
  onOpen: (copyId?: CopyId, edit?: boolean) => void;
  /** A click on the row's body. Default: put the caret in the field. */
  onRowClick?: () => void;
  /** Search results: the opener for the card's checklist. */
  onOpenChecklist?: () => void;
  groupRef?: Ref<HTMLLIElement>;
  /**
   * NEO-370 — raising this box's count is held (the listing gate): `noteId` is
   * the note saying why, which the field points at; `message` is what a typed
   * raise says when it is refused. The + is off. Lowering always writes:
   * taking cards out is never blocked (Jason, 2026-11-01).
   */
  raiseHeld?: { noteId: string; message: string };
}) {
  const api = usePageApi();
  const writes = useCollectionActions();
  const { box, queue } = useQuickEntry();
  const panel = useLiverySurface("raised");
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const othersId = useId();

  const lines = linesInBox(copies, box?.id);
  const defaultCondition = useDefaultCondition();
  /** What the field shows: every copy in the box. */
  const count = boxTotal(lines);
  /** The copies in the box a typed number never changes. */
  const detailed = detailedQuantity(lines, defaultCondition);
  const ready = copies !== undefined && box !== undefined;
  const inStock = copies === undefined ? undefined : stockTotal(copies);
  const setApart = ready ? setApartText(copies, box.id, defaultCondition) : null;

  /** What is typed and not yet settled, for the box it was typed for. */
  const [draft, setDraft] = useState<{ text: string; boxId: string } | null>(null);
  const [status, setStatus] = useState<Status>(IDLE);
  const seq = useRef(0);
  const pending = useRef(0);
  const lastSent = useRef<number | null>(null);
  /** What the row read when the write now on its way began. */
  const before = useRef<{ stock: number; total: number } | null>(null);
  const shownDraft = draft && box && draft.boxId === box.id ? draft.text : null;
  const value = shownDraft ?? (ready ? String(count) : "");

  // The Saved mark goes about two seconds after the last save lands. A new
  // write or an edit changes `status` first, which drops the timer with it.
  useEffect(() => {
    if (status.kind !== "saved") return;
    const timer = setTimeout(() => setStatus(IDLE), SAVED_MARK_MS);
    return () => clearTimeout(timer);
  }, [status]);
  // ...and it goes sooner when the copies change from somewhere else. The
  // save's own refresh reads as the key the save expected, so it never does.
  const readKey = ready ? `${inStock}:${count}:${detailed}` : "";
  const view: Status = status.kind === "saved" && readKey !== status.base && readKey !== status.expect ? IDLE : status;

  const name = showSet ? cardLabel(card) : shortCardName(card);
  const label = box ? `Quantity of ${name} in ${box.name}` : `Quantity of ${name}`;
  const addLabel = box ? `Add one ${name} to ${box.name}` : `Add one ${name}`;

  /** The number the next write builds on: the one still on its way, else the box's. */
  const latest = () => (pending.current > 0 && lastSent.current !== null ? lastSent.current : count);

  /** Refused here, as the server would: nothing written, the number back. */
  const refuse = (base: number, boxId: string, message: string) => {
    setDraft(pending.current > 0 ? { text: String(base), boxId } : null);
    setStatus({ kind: "error", message });
    api.notify(`${shortCardName(card)} didn't change. ${message}`);
  };

  /** Writes what is typed, if it changed. False only when it was refused. */
  const commit = (): boolean => {
    if (shownDraft === null || !box || copies === undefined) return true;
    const base = latest();
    const quantity = parseQuantity(shownDraft);
    if (quantity === null || quantity === base) {
      // Blank, unreadable or unchanged: nothing to write. The number goes
      // back, and a blank one says so on the status line (the row's own
      // text stays quiet, so it is announced once), unless the line still
      // offers the last count's Undo, which an aside never replaces.
      setDraft(pending.current > 0 ? { text: String(base), boxId: box.id } : null);
      if (quantity === null) api.inform(BLANK_MESSAGE);
      return true;
    }
    if (!quantityInRange(quantity)) {
      refuse(base, box.id, QUANTITY_RANGE_MESSAGE);
      return false;
    }
    if (quantity < detailed) {
      // Lower than the copies a count cannot touch: they are removed in Details.
      refuse(base, box.id, belowDetailedMessage(lines, defaultCondition));
      return false;
    }
    if (raiseHeld && quantity > base) {
      // A raise the listing gate holds: nothing written, the number goes back.
      refuse(base, box.id, raiseHeld.message);
      return false;
    }
    send(quantity, box);
    return true;
  };

  /**
   * The + beside the field: one more plain copy, written exactly as a typed
   * number is. It builds on the newest number, the one still on its way
   * included, so rapid clicks never lose a count. Anything typed and not yet
   * left (the field keeps the focus, see `onMouseDown` below) goes first.
   */
  const addOne = () => {
    if (!box || copies === undefined || raiseHeld) return;
    // A typed number the cap refused stays refused: the + adds nothing to it.
    if (!commit()) return;
    const base = latest();
    if (!quantityInRange(base + 1)) {
      refuse(base, box.id, QUANTITY_RANGE_MESSAGE);
      return;
    }
    send(base + 1, box);
  };

  /**
   * Writes the box's new TOTAL through the page's commit queue and reports
   * how it went. The server sets plain copies, so it is sent the total less
   * the detailed copies that stay as they are.
   */
  const send = (total: number, target: Container) => {
    const mine = ++seq.current;
    // What the row read before the first write of a run: the save's expected
    // read (the Saved mark's own refresh) is worked from it.
    if (pending.current === 0) before.current = { stock: inStock ?? 0, total: count };
    const from = before.current ?? { stock: inStock ?? 0, total: count };
    pending.current += 1;
    lastSent.current = total;
    setDraft({ text: String(total), boxId: target.id });
    setStatus({ kind: "saving" });
    // NEO-460: the line's last Undo goes now, never pressed while this saves.
    const ticket = startWrite(api);
    const settle = () => {
      pending.current -= 1;
      if (mine !== seq.current) return false;
      lastSent.current = null;
      setDraft(null);
      return true;
    };
    void queue
      .enqueue(() => writes.setBoxQuantity(card, target, total - detailed))
      .then(
        (result) => {
          if (settle()) {
            setStatus({
              kind: "saved",
              base: `${from.stock}:${from.total}:${detailed}`,
              expect: `${from.stock + total - from.total}:${total}:${detailed}`,
            });
          }
          ticket.done(quantityMessage(shortCardName(card), target, result, detailed), result.undo);
        },
        (error: unknown) => {
          const message = writeErrorMessage(error);
          if (settle()) setStatus({ kind: "error", message });
          ticket.refused(`${shortCardName(card)} didn't change. ${message}`);
        },
      );
  };

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (e.key === "Enter") {
      e.preventDefault();
      const next = fieldBeside(el, e.shiftKey ? -1 : 1);
      // Leaving the field commits it; with nowhere to go, commit in place.
      if (next) next.focus();
      else commit();
    } else if (e.key === "Escape" && shownDraft !== null) {
      e.preventDefault();
      setDraft(null);
    } else if (
      shownDraft === null &&
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "z"
    ) {
      // Nothing typed here yet: Ctrl/⌘+Z takes back the last count, as the
      // status line's Undo does. While typing it stays the field's own undo.
      e.preventDefault();
      api.undoLast();
    } else if (e.key === "ArrowRight" && !e.shiftKey && el.selectionEnd === el.value.length) {
      // At the end of the field, or with all of it selected (as it is on arrival).
      const controls = rowControls(el);
      const next = controls[controls.indexOf(el) + 1];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    }
  };

  const onControlKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const controls = rowControls(e.currentTarget);
    const next = controls[controls.indexOf(e.currentTarget) + (e.key === "ArrowRight" ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const team = card.teams[0];
  const run = printRunLabel(card);
  const sub: string[] = [];
  if (showSet) sub.push(setAndVariant(card));
  if (run) sub.push(run);
  if (card.cardVariation) sub.push(`${card.cardVariation} variation`);
  const describedBy = [raiseHeld?.noteId ?? null, status.kind === "error" ? errorId : null, setApart ? othersId : null]
    .filter(Boolean)
    .join(" ");
  const owned = inStock === undefined || inStock > 0;
  /** A card in a variation sits in its own indent, so the columns still line up. */
  const indent = Boolean(card.cardVariation);
  /** A search hit's name is long (it carries its set): on a phone its controls take a line of their own. */
  const wide = showSet;
  const microLabel = "text-xs leading-tight text-ink-3";

  return (
    <li
      ref={groupRef}
      className={`overflow-hidden rounded-md border border-rule-strong ${
        card.cardVariation ? "border-l-2 border-l-control" : ""
      } ${isSelected || highlighted ? "border-selection bg-pick-blue/10 ring-2 ring-selection" : ""}`}
    >
      {/* In stock first, then the card; what sets its copies apart under the
          name (beside it from md up); the box field and Details at the right.
          A search hit's controls take the line below its name on a phone. */}
      <div
        className={`${GRID} cursor-pointer items-center px-2 py-1.5 hover:bg-list-hover-raised sm:p-2.5`}
        onClick={() => (onRowClick ? onRowClick() : field.current?.focus())}
      >
        <span className={`${STOCK_CELL} ${wide ? "sm:row-span-2" : "row-span-2"} justify-center gap-0.5 self-center`}>
          {labelled && (
            <span aria-hidden="true" className={microLabel}>
              In stock
            </span>
          )}
          {inStock === undefined ? (
            <>
              <span aria-hidden="true" className="text-base text-ink-3">
                –
              </span>
              <span className="sr-only">Loading stock</span>
            </>
          ) : (
            <>
              <span
                aria-hidden="true"
                className={`text-base tabular-nums ${inStock > 0 ? "font-bold text-ink" : "font-normal text-ink-3"}`}
              >
                {inStock}
              </span>
              <span className="sr-only">{inStock} in stock</span>
            </>
          )}
        </span>
        <span
          className={`min-w-12 shrink-0 whitespace-nowrap text-right font-mono text-sm text-ink-3 max-sm:hidden sm:col-start-2 sm:row-start-1 ${
            indent ? "sm:ml-5" : ""
          }`}
        >
          #{card.cardNumber}
        </span>
        <div
          className={`min-w-0 row-start-1 ${wide ? "col-start-2 max-sm:col-span-2" : "col-start-2"} sm:col-start-3 ${
            indent ? "max-sm:ml-3" : ""
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className={`min-w-0 break-words sm:truncate text-sm font-medium ${owned ? "text-ink" : "text-ink-3"}`}>
                <span className="font-mono font-normal text-ink-3 sm:hidden">#{card.cardNumber} </span>
                {cardSubject(card) || "Player unknown"}
              </div>
              <div className="flex min-h-[1rem] min-w-0 items-center gap-1.5 text-xs text-ink-3">
                <span className="min-w-0 break-words sm:truncate">
                  {team && (
                    <span
                      style={{ color: teamTextColor(team, panel) }}
                      title={team.location ? `${team.location} ${team.name}` : team.name}
                    >
                      {teamNames(card)}
                    </span>
                  )}
                  {sub.length > 0 && (
                    <span>
                      {team ? " · " : ""}
                      {sub.join(" · ")}
                    </span>
                  )}
                </span>
                <span className="contents sm:hidden">
                  <FeatureBadges card={card} />
                </span>
              </div>
            </div>
            <span className="contents max-sm:hidden">
              <FeatureBadges card={card} />
            </span>
          </div>
        </div>
        {/* What sets the card's copies apart, and where the rest sit. It wraps,
            never clips. Nothing to say, nothing drawn. */}
        {setApart && (
          <span
            id={othersId}
            className={`min-w-0 wrap-anywhere text-xs text-ink-2 ${
              wide
                ? "max-sm:col-span-3 max-sm:col-start-1 max-sm:row-start-2 max-sm:pt-0.5"
                : "col-span-2 col-start-2 row-start-2 pt-0.5"
            } sm:col-span-2 sm:col-start-3 sm:row-start-2 md:col-span-1 md:col-start-4 md:row-start-1 md:pt-0`}
          >
            {setApart}
          </span>
        )}
        <span
          className={`${CONTROLS_CELL} ${CONTROLS_AT} items-center ${
            wide ? "max-sm:col-span-3 max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-end max-sm:pt-1" : ""
          }`}
        >
          <span className={`${FIELD_CELL} flex flex-col gap-0.5`} onClick={(e) => e.stopPropagation()}>
            {labelled && (
              <span aria-hidden="true" className={`${microLabel} wrap-anywhere`}>
                In {box?.name ?? "the box"}
              </span>
            )}
            <span className="relative flex items-center gap-1 sm:gap-1.5">
              <Input
                ref={field}
                bare
                surface="panel"
                data-qty-field=""
                aria-label={label}
                aria-describedby={describedBy || undefined}
                aria-invalid={status.kind === "error" || undefined}
                aria-keyshortcuts="Control+Z Meta+Z ArrowRight"
                inputMode="numeric"
                pattern="[0-9]*"
                enterKeyHint="next"
                autoComplete="off"
                spellCheck={false}
                readOnly={!ready}
                value={value}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  if (!box) return;
                  setDraft({ text: e.target.value.replace(/\D/g, "").slice(0, QUANTITY_FIELD_DIGITS), boxId: box.id });
                  if (status.kind !== "saving") setStatus(IDLE);
                }}
                onBlur={commit}
                onKeyDown={onFieldKey}
                className={`min-h-11 w-12 px-2 py-1 text-right text-sm font-normal tabular-nums sm:min-h-9 sm:w-14 ${
                  shownDraft !== null ? "ring-1 ring-neon-yellow-text" : ""
                }`}
              />
              {/* Pointer-only on purpose: never a Tab stop and not in the ← → ring,
                  so the keyboard still walks field to field. A mousedown keeps the
                  focus where it was (no ring left on the +, a typed number stays
                  in its field until the click writes it). */}
              <NeonButton
                type="button"
                variant="secondary"
                outline
                size="1"
                tabIndex={-1}
                aria-label={addLabel}
                disabled={!ready || raiseHeld !== undefined}
                // Held: the reason, for the pointer (title) and for anyone who reaches it.
                aria-describedby={raiseHeld?.noteId}
                title={raiseHeld?.message}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  addOne();
                }}
                // Square, and the field's height: 44px on a phone, 36px from sm up.
                className="min-h-11 min-w-11 shrink-0 sm:min-h-9 sm:min-w-9"
              >
                <PlusIcon aria-hidden="true" className="h-4 w-4" />
              </NeonButton>
              <SaveMark status={view} />
            </span>
          </span>
          {/* A word from sm up, an icon on a phone; the name says it either way. */}
          <span className={`${onOpenChecklist ? "flex shrink-0 justify-end gap-1" : ACTIONS_CELL} ${labelled ? "self-end" : ""}`}>
            {onOpenChecklist && (
              <button
                type="button"
                tabIndex={-1}
                data-qty-control=""
                onKeyDown={onControlKey}
                onClick={stop(onOpenChecklist)}
                aria-label={`Open the checklist for ${cardLabel(card)}`}
                className={`${QUIET_BUTTON} ${ROW_ICON_BUTTON}`}
              >
                <QueueListIcon aria-hidden="true" className="h-5 w-5 sm:hidden" />
                <span className="max-sm:hidden">Checklist</span>
              </button>
            )}
            <button
              type="button"
              tabIndex={-1}
              data-qty-control=""
              onKeyDown={onControlKey}
              onClick={stop(() => (lines[0] ? onOpen(lines[0].id, true) : onOpen(undefined)))}
              aria-label={`Details for ${name}`}
              className={`${QUIET_BUTTON} ${ROW_ICON_BUTTON}`}
            >
              <InformationCircleIcon aria-hidden="true" className="h-5 w-5 sm:hidden" />
              <span className="max-sm:hidden">Details</span>
            </button>
          </span>
        </span>
      </div>
      {status.kind === "error" && (
        <p id={errorId} className="flex items-start gap-1.5 px-2.5 pb-2 text-xs text-notice-danger-ink">
          <ExclamationTriangleIcon aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            Didn&apos;t save: {status.message} Back to {count}.
          </span>
        </p>
      )}
    </li>
  );
}

/**
 * Beside the field: a dot while its write is on the way, a check once it
 * lands (with the word Saved from sm up, room kept for it so nothing shifts),
 * the triangle when it is refused. On a phone it rides the +'s top corner as
 * a badge instead of taking a slot of its own, so the player's name keeps
 * that width, and the word is for a reader only.
 */
function SaveMark({ status }: { status: Status }) {
  return (
    <span
      className={`flex h-4 w-4 shrink-0 items-center justify-center gap-1 max-sm:pointer-events-none max-sm:absolute max-sm:-right-1.5 max-sm:-top-1.5 max-sm:rounded-full sm:w-14 sm:justify-start ${
        status.kind === "idle" ? "" : "max-sm:bg-raised"
      }`}
      title={markTitle(status)}
    >
      {status.kind === "saving" && (
        <>
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-neon-yellow" />
          <span className="sr-only">Saving</span>
        </>
      )}
      {status.kind === "saved" && (
        <>
          <CheckIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-neon-green-text" />
          <span className="text-xs text-neon-green-text max-sm:sr-only">Saved</span>
        </>
      )}
      {status.kind === "error" && <ExclamationTriangleIcon aria-hidden="true" className="h-4 w-4 text-notice-danger-ink" />}
    </span>
  );
}

function markTitle(status: Status): string | undefined {
  if (status.kind === "saving") return "Saving";
  if (status.kind === "saved") return "Saved";
  if (status.kind === "error") return "Didn't save";
  return undefined;
}

/**
 * A search hit on the inventory side: reads its own copies (a result list
 * spans checklists) and keeps only the box ones (the hard line).
 */
export function InventorySearchHitRow({
  card,
  actions,
  showSet,
  isSelected,
  highlighted,
  onRowClick,
  onOpenChecklist,
  groupRef,
}: {
  card: Card;
  actions: Pick<RowActions, "open">;
  showSet?: boolean;
  isSelected?: boolean;
  highlighted?: boolean;
  onRowClick?: (copyId?: CopyId) => void;
  onOpenChecklist?: () => void;
  groupRef?: Ref<HTMLLIElement>;
}) {
  const copies = inventoryCopies(useCopiesOf(card.id));
  return (
    <QuantityRow
      card={card}
      copies={copies}
      showSet={showSet}
      labelled
      isSelected={isSelected}
      highlighted={highlighted}
      onOpen={(copyId, edit) => actions.open(card, copyId, undefined, edit)}
      onRowClick={onRowClick ? () => onRowClick() : undefined}
      onOpenChecklist={onOpenChecklist}
      groupRef={groupRef}
    />
  );
}
