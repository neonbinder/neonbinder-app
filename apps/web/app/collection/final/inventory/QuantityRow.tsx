import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { CheckIcon, ExclamationTriangleIcon, PlusIcon } from "@heroicons/react/20/solid";
import { InformationCircleIcon, QueueListIcon } from "@heroicons/react/24/outline";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { movesIntoTakeDown } from "@/components/modules/TakeDownDialog";
import { isTakeDownDeclined } from "@/lib/marketplace/take-down";
import { FOCUS, QUIET_BUTTON, useLiverySurface } from "../../prototypes/p1/ui";
import type { RowActions } from "../CardRows";
import { cardLabel, cardSubject, printRunLabel, setAndVariant, setLabel, shortCardName, teamNames, teamTextColor, variantLabel } from "../data/labels";
import {
  inventoryCopies,
  useCollectionActions,
  useCommonPrices,
  useCopiesOf,
  useDefaultCondition,
  writeErrorMessage,
} from "../data/store";
import type { Card, Container, Copy, CopyId, Undo } from "../data/types";
import { startWrite, usePageApi } from "../pageApi";
import CommonPriceHold from "./CommonPriceHold";
import { FeatureBadges, GRADE_CHIP, noteChips } from "./badges";
import { useQuickEntry } from "./QuickEntry";
import {
  linesInBox,
  parseQuantity,
  priceRange,
  QUANTITY_FIELD_DIGITS,
  QUANTITY_RANGE_MESSAGE,
  quantityInRange,
  rawRecords,
  rawTotal,
  gradedCopies,
  SPLIT_RECORDS_MESSAGE,
  type RawRecord,
} from "./targetBox";

/**
 * What a quantity write changes: all of a box's plain copies (set to
 * `quantity`), or one copy that is not plain (a lowering only).
 */
type Route = { kind: "box"; box: Container; quantity: number } | { kind: "copy"; record: Extract<RawRecord, { kind: "line" }> };

/** Marks a row's quantity field, so Enter can find the next row's. */
const FIELD_ATTR = "data-qty-field";
/** Marks a row's other controls (graded chips, Checklist, Details), reached with ← →. */
const ROW_CONTROL_ATTR = "data-qty-control";

/** Checklist: a 44px icon square on a phone, a quiet word from sm up. */
const ROW_ICON_BUTTON = "inline-flex items-center justify-center max-sm:min-h-11 max-sm:min-w-11 max-sm:px-0";
/** Details: the quiet icon at every width, 44px on a phone. */
const DETAILS_ICON_BUTTON = `${QUIET_BUTTON} inline-flex items-center justify-center px-0 max-sm:min-h-11 max-sm:min-w-11 sm:min-h-9 sm:min-w-9`;

/** What the status line says when a field is left blank: the number went back. */
export const BLANK_MESSAGE = "Nothing changed. Type 0 to clear it.";

/** How long the Saved mark stays after the last save lands. */
export const SAVED_MARK_MS = 2000;

/**
 * `saved` remembers what the row read before the save (`base`) and what it
 * should read once the save's own refresh of the copies lands (`expect`), as
 * raw counts. The mark holds while the copies read either and drops when
 * they read anything else: a change from somewhere else.
 */
type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; base: number; expect: number }
  | { kind: "error"; message: string };

const IDLE: Status = { kind: "idle" };

/**
 * What the status line says once a quantity lands: how many raw copies of the
 * card the record that was written (a box's plain copies, or one copy) held
 * before and after, and the box it sits in.
 */
export function quantityMessage(
  name: string,
  box: Pick<Container, "name">,
  r: { before: number; after: number; tookPhotos?: boolean },
): string {
  const { before, after } = r;
  if (after > before) return `Boxed ${after - before} more of ${name}. ${after} in ${box.name}.`;
  if (after < before) {
    return `Pulled ${before - after} of ${name} from ${box.name}${r.tookPhotos ? ", with its photos" : ""}. ${after} left.`;
  }
  return `${name} stays at ${after} in ${box.name}.`;
}

/**
 * The row's columns, shared with `QuantityHeader` so the headings sit over
 * what they name. Phone: the name on a line of its own, then one strip of
 * chips, price, count and Details that wraps only when it must. From sm one
 * line: number | name | chips | price | count | Details. The price, count and
 * Details columns are fixed widths, so every row of a list lines up with one
 * heading row (md up) and only the name gives way to the chips.
 */
const GRID =
  "grid grid-cols-1 gap-x-2 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)_auto_4.5rem_10rem_auto]";
/** The raw field's column: the field and its +, then room for the Saved mark. */
const FIELD_CELL = "w-24 shrink-0 sm:w-40";
/** Details, the row's last column (a search hit adds Checklist and widens it). */
const ACTIONS_CELL = "flex shrink-0 justify-end gap-1 sm:col-start-6 sm:row-start-1";

/**
 * The column headings, once above a list of `QuantityRow`s, from md up:
 * "Price" over the price, "Raw" over the field. Labels for the sighted: every
 * cell already names itself to a reader ("Price $0.18", "Quantity of ..."),
 * so this row is hidden from one.
 */
export function QuantityHeader() {
  return (
    <div
      aria-hidden="true"
      className={`${GRID} items-end border border-transparent px-2 pb-1 text-xs text-ink-3 max-md:hidden sm:px-2.5`}
    >
      <span className="col-start-4 text-right">Price</span>
      <span className={`${FIELD_CELL} col-start-5 min-w-0 wrap-anywhere leading-tight`}>Raw</span>
      <span className="col-start-6 w-11 sm:w-9" />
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

/** The row's controls in order: the graded chips, the field, then Checklist / Details. */
function rowControls(from: HTMLElement): HTMLElement[] {
  const row = from.closest("li");
  if (!row) return [];
  return [...row.querySelectorAll<HTMLElement>(`input[${FIELD_ATTR}], [${ROW_CONTROL_ATTR}]`)];
}

/**
 * NEO-364 (D9–D11), NEO-844 — one checklist card on the inventory side: what
 * the dealer has, and a RAW quantity field to add to.
 *
 * The row reads at a glance: "#12 Name, team" and its badges (a note shows as
 * an icon-only chip among them), then one chip per GRADED copy in stock
 * ("PSA 9"; two copies are two chips), the price of the RAW copies in stock
 * (each copy's own minimum price, else the checklist's common price: one
 * price, or lowest to highest), the raw count with its +, and the Details
 * icon. The name is muted when the dealer has no copy of the card at all. The
 * `copies` prop spans the dealer's boxes and leaves binders out. A graded chip
 * is a button that opens the card's details with THAT copy's form open. A
 * click anywhere else on the row does what the Details icon does (the field
 * and + keep their own clicks, a text selection is left alone).
 *
 * The field is the card's RAW count: every ungraded copy in every box. The
 * copies read as raw RECORDS (`rawRecords`): all of one box's plain lines
 * together, and each raw line that is not plain on its own.
 *  - No record, or one: a RAISE (a higher number, or the +) adds that many
 *    PLAIN copies to the target ("Adding to") box, through the server's
 *    `setBoxQuantity` (the box's plain count plus the raise), whatever the one
 *    record is and wherever it sits. A plain record in the target box merges
 *    with them; any other stays as it is and the card then has two records,
 *    which the field leaves to Details. The + and the status line name that box.
 *  - One record: a LOWER changes THAT record in place, wherever it sits. A
 *    plain one is `setBoxQuantity` on its own box; any other is that copy's
 *    quantity (`updateCopy`), and 0 removes it (`removeCopy`). Each write has
 *    its Undo.
 *  - Two or more: the number is their sum, and the field and the + open
 *    Details (the card's copies, nothing written) instead of editing: a click
 *    on either, or Enter or a digit in the field. Tabbing onto it opens
 *    nothing. This holds even where raising is held, since nothing is added.
 * Leaving the field writes in one go, through the page's commit queue, so Tab
 * never waits on a write. A raise the listing gate holds, or one with no
 * common price on the checklist (`raiseHeld`), is refused and the number goes
 * back; a lower is never held.
 *
 * Keyboard: the field is the row's only Tab stop, so Tab walks field to
 * field. → at the end of the field reaches Details (and Checklist on a search
 * hit), ← at its start reaches the graded chips, and ← → walk between them. Enter commits and moves to the next row's field,
 * Shift+Enter to the one above; Escape puts back what was there, in place.
 * Ctrl/⌘+Z with nothing typed takes back the page's last change (the status
 * line's Undo); once something is typed it is the field's own text undo.
 * Left blank, the field puts its number back and the status line says so
 * (unless it is still offering an Undo: that stays). A count past 999 is
 * refused on the spot, in the server's words, and never cut down to fit.
 *
 * The + right after the field adds one plain copy, through the same write,
 * status line and Undo as a typed number. It is for the pointer and the
 * screen reader only (no Tab stop, not on the arrows), so quick entry's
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
  commonPrice,
  showSet = false,
  labelled = false,
  isSelected = false,
  highlighted = false,
  onOpen,
  onOpenChecklist,
  groupRef,
  raiseHeld,
  below,
}: {
  card: Card;
  /** The card's box copies (any box; never a binder copy). `undefined` while they load. */
  copies: Copy[] | undefined;
  /**
   * The checklist's common price, dollars: what a copy with no price of its
   * own sells at. `null`: none set; `undefined`: not known yet.
   */
  commonPrice?: number | null;
  /** Search results span sets: say which set and variant on the subline. */
  showSet?: boolean;
  /**
   * The row names its own columns ("Price", "Raw"): for a list with no
   * `QuantityHeader` above it, such as search results.
   */
  labelled?: boolean;
  isSelected?: boolean;
  highlighted?: boolean;
  /**
   * Details: the card drawer. `copyId` names a line; `edit` opens that line's
   * form when it is the card's one line, "copy" whatever else the card holds.
   */
  onOpen: (copyId?: CopyId, edit?: boolean | "copy") => void;
  /** Search results: the opener for the card's checklist. */
  onOpenChecklist?: () => void;
  groupRef?: Ref<HTMLLIElement>;
  /**
   * NEO-370, NEO-844 — raising the count is held: the listing gate, or no
   * common price on the checklist. `noteId` is the note saying why, which the
   * field points at (left off, the row carries the reason itself for a
   * reader); `message` is what a typed raise says when it is refused. The +
   * is off. Lowering always writes: taking cards out is never blocked (Jason,
   * 2026-11-01).
   *
   * `onPress`: the host shows what lifts the hold (the common price choices).
   * The + then stays pressable, and a press of it, or a typed raise, asks the
   * host with the element the keyboard came from, writing nothing.
   */
  raiseHeld?: { noteId?: string; message: string; onPress?: (from: HTMLElement | null) => void };
  /** Under the row, inside its card: what a held add shows in place. */
  below?: ReactNode;
}) {
  const api = usePageApi();
  const writes = useCollectionActions();
  const { box, queue } = useQuickEntry();
  const panel = useLiverySurface("raised");
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const othersId = useId();
  const lockedId = useId();
  const heldId = useId();

  const defaultCondition = useDefaultCondition();
  const ready = copies !== undefined && box !== undefined;
  const records = ready ? rawRecords(copies, defaultCondition) : [];
  /** What the field shows: every raw copy, in every box. */
  const count = rawTotal(records);
  /** Two or more records: the number is their sum, changed in Details. */
  const locked = records.length > 1;
  const owned = copies === undefined || copies.some((c) => c.quantity > 0);
  const price = copies === undefined ? null : priceRange(copies, commonPrice);
  const graded = gradedCopies(copies);
  const notes = noteChips(copies);
  /** The lines of the card in the target box: what Details opens on. */
  const lines = linesInBox(copies, box?.id);

  /**
   * What a LOWER reaches: the one record, wherever it sits (a plain record's
   * box takes `quantity`, any other record is that copy). `undefined` while
   * loading, or when locked.
   */
  const lowerRoute = (quantity: number): Route | undefined => {
    if (!box || locked) return undefined;
    const [only] = records;
    if (!only) return { kind: "box", box, quantity };
    if (only.kind === "line") return { kind: "copy", record: only };
    if (only.boxId === box.id) return { kind: "box", box, quantity };
    return { kind: "box", box: { id: only.boxId, kind: "box", name: only.boxName, count: null }, quantity };
  };

  /** What is typed and not yet settled, for the target box it was typed under. */
  const [draft, setDraft] = useState<{ text: string; boxId: string } | null>(null);
  const [status, setStatus] = useState<Status>(IDLE);
  const seq = useRef(0);
  const pending = useRef(0);
  const lastSent = useRef<number | null>(null);
  /**
   * What the writes still on their way will leave, for the next write to build
   * on (the row's own copies lag them): the target box's plain count, and
   * whether a raise has made a second record. Only read while `pending`.
   */
  const projected = useRef<{ plain: { boxId: string; quantity: number } | null; split: boolean }>({ plain: null, split: false });
  /** What the row read when the write now on its way began. */
  const before = useRef<number | null>(null);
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
  const readKey = ready ? count : null;
  const view: Status = status.kind === "saved" && readKey !== status.base && readKey !== status.expect ? IDLE : status;

  const name = showSet ? cardLabel(card) : shortCardName(card);
  const label = `Quantity of ${name}`;
  const addLabel = box ? `Add one ${name} to ${box.name}` : `Add one ${name}`;

  /** The number the next write builds on: the one still on its way, else the raw count. */
  const latest = () => (pending.current > 0 && lastSent.current !== null ? lastSent.current : count);

  /** Refused here, as the server would: nothing written, the number back. */
  const refuse = (base: number, boxId: string, message: string) => {
    setDraft(pending.current > 0 ? { text: String(base), boxId } : null);
    setStatus({ kind: "error", message });
    api.notify(`${shortCardName(card)} didn't change. ${message}`);
  };

  /** Writes what is typed, if it changed. False only when it was refused. */
  const commit = (): boolean => {
    if (shownDraft === null || !box || copies === undefined || locked) return true;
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
    if (quantity > base) {
      if (raiseHeld) {
        // A raise the listing gate or the missing common price holds: nothing written, the number goes back.
        refuse(base, box.id, raiseHeld.message);
        raiseHeld.onPress?.(field.current);
        return false;
      }
      raise(quantity, base, box);
      return true;
    }
    return lower(quantity, base, box);
  };

  /**
   * A raise to `total` (from `base`): the difference is added as plain copies
   * to the target box, whatever the one record is. The box's plain count goes
   * up by it; a record that is not that box's plain copies is left as it is.
   */
  const raise = (total: number, base: number, target: Container) => {
    const [only] = records;
    const mergesIn = !only || (only.kind === "plain" && only.boxId === target.id);
    const mid = pending.current > 0;
    const plainNow =
      mid && projected.current.plain?.boxId === target.id
        ? projected.current.plain.quantity
        : only?.kind === "plain" && only.boxId === target.id
          ? only.quantity
          : 0;
    const quantity = plainNow + (total - base);
    projected.current = {
      plain: { boxId: target.id, quantity },
      split: (mid && projected.current.split) || !mergesIn,
    };
    send(total, base, { kind: "box", box: target, quantity }, target);
  };

  /** A lowering to `total`: the one record, in place, wherever it sits. False only when refused. */
  const lower = (total: number, base: number, target: Container): boolean => {
    const route = lowerRoute(total);
    if (!route) return true;
    if (pending.current > 0 && projected.current.split) {
      // A raise still on its way has made a second record: that is for Details.
      refuse(base, target.id, SPLIT_RECORDS_MESSAGE);
      return false;
    }
    if (route.kind === "box") projected.current = { ...projected.current, plain: { boxId: route.box.id, quantity: total } };
    send(total, base, route, target);
    return true;
  };

  /**
   * The + beside the field: one more plain copy in the target box, written
   * exactly as a typed raise is. It builds on the newest number, the one still
   * on its way included, so rapid clicks never lose a count. Anything typed and
   * not yet left (the field keeps the focus, see `onMouseDown` below) goes first.
   */
  const addOne = (from: HTMLElement | null) => {
    if (!box || copies === undefined || locked) return;
    // A typed number the cap refused (or the hold refused) stays refused: the + adds nothing to it.
    if (!commit()) return;
    if (raiseHeld) {
      // Held, with the choices to lift it on offer: the + asks for them and says why. Nothing is added.
      if (raiseHeld.onPress) {
        api.notify(`${shortCardName(card)} didn't change. ${raiseHeld.message}`);
        raiseHeld.onPress(from);
      }
      return;
    }
    const base = latest();
    if (!quantityInRange(base + 1)) {
      refuse(base, box.id, QUANTITY_RANGE_MESSAGE);
      return;
    }
    raise(base + 1, base, box);
  };

  /**
   * Writes the new raw TOTAL through the page's commit queue and reports how
   * it went: the target box's plain copies (or the one record's) per `route`.
   */
  const send = (total: number, base: number, route: Route, target: Container) => {
    const mine = ++seq.current;
    // What the row read before the first write of a run: the save's expected
    // read (the Saved mark's own refresh) is worked from it.
    if (pending.current === 0) before.current = count;
    const from = before.current ?? count;
    pending.current += 1;
    lastSent.current = total;
    setDraft({ text: String(total), boxId: target.id });
    setStatus({ kind: "saving" });
    // NEO-460: the line's last Undo goes now, never pressed while this saves.
    const ticket = startWrite(api);
    const settle = () => {
      pending.current -= 1;
      if (pending.current === 0) projected.current = { plain: null, split: false };
      if (mine !== seq.current) return false;
      lastSent.current = null;
      setDraft(null);
      return true;
    };
    const write = async (): Promise<{ message: string; undo: Undo }> => {
      const short = shortCardName(card);
      if (route.kind === "box") {
        const result = await writes.setBoxQuantity(card, route.box, route.quantity);
        return { message: quantityMessage(short, route.box, result), undo: result.undo };
      }
      const { copy, boxName } = route.record;
      const result = total === 0 ? await writes.removeCopy(copy) : await writes.updateCopy(copy, { quantity: total });
      return { message: quantityMessage(short, { name: boxName }, { before: base, after: total }), undo: result.undo };
    };
    void queue.enqueue(write).then(
      (result) => {
        if (settle()) {
          setStatus({
            kind: "saved",
            base: from,
            expect: total,
          });
        }
        ticket.done(result.message, result.undo);
      },
      (error: unknown) => {
        // NEO-973 — a no at the take-down warning: nothing written, the number back.
        if (isTakeDownDeclined(error)) {
          if (settle()) setStatus(IDLE);
          ticket.declined();
          return;
        }
        const message = writeErrorMessage(error);
        if (settle()) setStatus({ kind: "error", message });
        ticket.refused(`${shortCardName(card)} didn't change. ${message}`);
      },
    );
  };

  /**
   * Details, as the icon opens it: the card's one line in the target box with
   * its form (a card with several lines there highlights the first, as it
   * always did), else just the card.
   */
  const openDetails = () => {
    if (lines.length === 1) onOpen(lines[0].id, true);
    else if (lines[0]) onOpen(lines[0].id);
    else onOpen(undefined);
  };
  /** A click on the row's body is the Details icon's click; selecting text in it is not a click. */
  const onRowBodyClick = () => {
    if (window.getSelection()?.toString()) return;
    openDetails();
  };

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (locked && (e.key === "Enter" || (/^\d$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey))) {
      // Split across records: Enter or a digit opens the card's copies, nothing is typed or written.
      e.preventDefault();
      onOpen(undefined);
    } else if (e.key === "Enter") {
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
    } else if (
      !e.shiftKey &&
      ((e.key === "ArrowRight" && el.selectionEnd === el.value.length) || (e.key === "ArrowLeft" && el.selectionStart === 0))
    ) {
      // At the end (→) or the start (←) of the field, or with all of it selected (as it is on arrival).
      const controls = rowControls(el);
      const next = controls[controls.indexOf(el) + (e.key === "ArrowRight" ? 1 : -1)];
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
  const heldNoteId = raiseHeld ? (raiseHeld.noteId ?? heldId) : undefined;
  const describedBy = [heldNoteId ?? null, locked ? lockedId : null, status.kind === "error" ? errorId : null]
    .filter(Boolean)
    .join(" ");
  /** A card in a variation sits in its own indent, so the columns still line up. */
  const indent = Boolean(card.cardVariation);
  const microLabel = "text-xs leading-tight text-ink-3";

  return (
    <li
      ref={groupRef}
      className={`overflow-hidden rounded-md border border-rule-strong ${
        card.cardVariation ? "border-l-2 border-l-control" : ""
      } ${isSelected || highlighted ? "border-selection bg-pick-blue/10 ring-2 ring-selection" : ""}`}
    >
      {/* The card and its badges, then (one strip on a phone, columns from sm)
          the graded chips, the raw copies' price, the raw count and Details.
          The whole row opens Details; the chips, the field cell and the
          Checklist and Details buttons keep their own clicks. */}
      <div
        className={`${GRID} cursor-pointer items-center px-2 py-1.5 hover:bg-list-hover-raised sm:p-2.5`}
        onClick={onRowBodyClick}
      >
        <span
          className={`min-w-12 shrink-0 whitespace-nowrap text-right font-mono text-sm text-ink-3 max-sm:hidden sm:col-start-1 sm:row-start-1 ${
            indent ? "sm:ml-5" : ""
          }`}
        >
          #{card.cardNumber}
        </span>
        <div className={`min-w-0 sm:col-start-2 sm:row-start-1 ${indent ? "max-sm:ml-3" : ""}`}>
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className={`min-w-0 break-words text-sm font-medium ${owned ? "text-ink" : "text-ink-3"}`}>
                <span className="font-mono font-normal text-ink-3 sm:hidden">#{card.cardNumber} </span>
                {cardSubject(card) || "Player unknown"}
              </div>
              <div className="flex min-h-[1rem] min-w-0 items-center gap-1.5 text-xs text-ink-3">
                <span className="min-w-0 break-words">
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
                  <FeatureBadges card={card} chips={notes} />
                </span>
              </div>
            </div>
            <span className="contents max-sm:hidden">
              <FeatureBadges card={card} chips={notes} />
            </span>
          </div>
        </div>
        <div
          className={`flex flex-wrap gap-x-2 gap-y-1 max-sm:items-center max-sm:justify-end sm:contents ${indent ? "max-sm:pl-3" : ""} ${
            labelled ? "max-sm:items-end" : ""
          }`}
        >
          {graded.length > 0 && (
            <span className="flex flex-wrap items-center gap-x-1 sm:col-start-3 sm:row-start-1 sm:justify-end">
              {graded.map(({ copy, grade }, i) => (
                // A button that looks like a chip: the hit area (44px on a phone) is the button's, the chip is what it holds.
                <button
                  key={`${copy.id}:${i}`}
                  type="button"
                  tabIndex={-1}
                  data-qty-control=""
                  onKeyDown={onControlKey}
                  onClick={stop(() => onOpen(copy.id, "copy"))}
                  aria-label={`${grade}, open details for this copy of ${name}`}
                  className={`inline-flex items-center justify-center rounded-sm min-h-6 min-w-6 max-sm:min-h-11 max-sm:min-w-11 ${FOCUS}`}
                >
                  <span aria-hidden="true" className={`${GRADE_CHIP} hover:brightness-110`}>
                    {grade}
                  </span>
                </button>
              ))}
            </span>
          )}
          {price && (
            <span className="flex min-w-0 flex-col sm:col-start-4 sm:row-start-1 sm:items-end">
              {labelled && (
                <span aria-hidden="true" className={microLabel}>
                  Price
                </span>
              )}
              <span aria-hidden="true" className="text-sm font-semibold tabular-nums text-ink">
                {price.text}
              </span>
              <span className="sr-only">{price.spoken}</span>
            </span>
          )}
          <span className={`${FIELD_CELL} flex flex-col gap-0.5 sm:col-start-5 sm:row-start-1`} onClick={(e) => e.stopPropagation()}>
            {labelled && (
              <span aria-hidden="true" className={`${microLabel} wrap-anywhere`}>
                Raw
              </span>
            )}
            <span className="relative flex items-center gap-1 sm:gap-1.5">
              <Input
                ref={field}
                bare
                surface="panel"
                data-qty-field=""
                aria-label={label}
                aria-roledescription={locked ? "details opener" : undefined}
                aria-describedby={describedBy || undefined}
                aria-invalid={status.kind === "error" || undefined}
                aria-keyshortcuts="Control+Z Meta+Z ArrowRight ArrowLeft"
                inputMode="numeric"
                pattern="[0-9]*"
                enterKeyHint="next"
                autoComplete="off"
                spellCheck={false}
                readOnly={!ready || locked}
                title={locked ? SPLIT_RECORDS_MESSAGE : undefined}
                value={value}
                onFocus={(e) => e.currentTarget.select()}
                onClick={locked ? () => onOpen(undefined) : undefined}
                onChange={(e) => {
                  if (!box || locked) return;
                  setDraft({ text: e.target.value.replace(/\D/g, "").slice(0, QUANTITY_FIELD_DIGITS), boxId: box.id });
                  if (status.kind !== "saving") setStatus(IDLE);
                }}
                // NEO-973 — the take-down warning taking the keyboard is not leaving the field.
                onBlur={(e) => {
                  if (!movesIntoTakeDown(e.relatedTarget)) commit();
                }}
                onKeyDown={onFieldKey}
                className={`min-h-11 w-12 px-2 py-1 text-right text-sm font-normal tabular-nums sm:min-h-9 sm:w-14 ${
                  shownDraft !== null ? "ring-1 ring-neon-yellow-text" : ""
                }`}
              />
              {/* Pointer-only on purpose: never a Tab stop and not in the ← → ring,
                  so the keyboard still walks field to field. A mousedown keeps the
                  focus where it was (no ring left on the +, a typed number stays
                  in its field until the click writes it). Split across records it
                  opens Details instead, as the field does. */}
              <NeonButton
                type="button"
                variant="secondary"
                outline
                size="1"
                tabIndex={-1}
                aria-label={locked ? `Open details to add one ${name}` : addLabel}
                disabled={!ready || (!locked && raiseHeld !== undefined && !raiseHeld.onPress)}
                // Held: the reason, for the pointer (title) and for anyone who reaches it.
                aria-describedby={locked ? lockedId : heldNoteId}
                title={locked ? SPLIT_RECORDS_MESSAGE : raiseHeld?.message}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (locked) onOpen(undefined);
                  else addOne(e.currentTarget);
                }}
                // Square, and the field's height: 44px on a phone, 36px from sm up.
                className="min-h-11 min-w-11 shrink-0 sm:min-h-9 sm:min-w-9"
              >
                <PlusIcon aria-hidden="true" className="h-4 w-4" />
              </NeonButton>
              <SaveMark status={view} />
              {locked && (
                <span id={lockedId} className="sr-only">
                  {SPLIT_RECORDS_MESSAGE}
                </span>
              )}
              {raiseHeld && !raiseHeld.noteId && (
                <span id={heldId} className="sr-only">
                  {raiseHeld.message}
                </span>
              )}
            </span>
          </span>
          {/* The Details icon at every width (the row's keyboard and reader way in); Checklist, on a search hit, is a word from sm up. */}
          <span className={`${ACTIONS_CELL} ${labelled ? "self-end" : ""}`}>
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
              onClick={stop(openDetails)}
              aria-label={`Details for ${name}`}
              className={DETAILS_ICON_BUTTON}
            >
              <InformationCircleIcon aria-hidden="true" className="h-5 w-5" />
            </button>
          </span>
        </div>
      </div>
      {status.kind === "error" && (
        <p id={errorId} className="flex items-start gap-1.5 px-2.5 pb-2 text-xs text-notice-danger-ink">
          <ExclamationTriangleIcon aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            Didn&apos;t save: {status.message} Back to {count}.
          </span>
        </p>
      )}
      {below}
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

/** A search hit has no field for the common price: it says where it is set, and offers the choices under the row. */
export const HIT_NO_PRICE_MESSAGE = "Set a common price on this card's checklist first to box more.";
/** The common price is still on its way: nothing is raised until it is known. */
export const PRICE_LOADING_MESSAGE = "Checking the common price. Try again in a moment.";

/**
 * A search hit on the inventory side: reads its own copies (a result list
 * spans checklists) and keeps only the box ones (the hard line), and the
 * common price of its variant, which a raise needs (NEO-844). A click on the
 * row opens Details, like any row; jumping to the checklist is the Checklist
 * control's.
 *
 * With no common price, pressing the + (or typing a raise) adds nothing and
 * shows the same price choices as anywhere an add is held, in place under the
 * row: the keyboard goes to the first choice, and once a price is set the
 * choices go and the keyboard returns to the field or the + it came from
 * (unless the collector has moved it on).
 */
export function InventorySearchHitRow({
  card,
  actions,
  showSet,
  isSelected,
  highlighted,
  onOpenChecklist,
  groupRef,
}: {
  card: Card;
  actions: Pick<RowActions, "open">;
  showSet?: boolean;
  isSelected?: boolean;
  highlighted?: boolean;
  onOpenChecklist?: () => void;
  groupRef?: Ref<HTMLLIElement>;
}) {
  const copies = inventoryCopies(useCopiesOf(card.id));
  const prices = useCommonPrices([card.variant.id]);
  const commonPrice = prices === undefined ? undefined : (prices[card.variant.id] ?? null);
  const holdRef = useRef<HTMLDivElement>(null);
  /** The choices are on show: a held add was pressed. `asked` counts presses, so each one takes the keyboard to them. */
  const [hold, setHold] = useState<{ asked: number } | null>(null);
  /** Where the keyboard came from, to go back to once the price is set. */
  const from = useRef<HTMLElement | null>(null);
  // The price is set (here or elsewhere): the choices have done their work.
  if (hold !== null && typeof commonPrice === "number") setHold(null);
  const showHold = hold !== null && commonPrice === null;
  const asked = hold?.asked;
  useEffect(() => {
    if (asked !== undefined) holdRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [asked]);
  const wasShown = useRef(false);
  useEffect(() => {
    if (wasShown.current && !showHold) {
      // The keyboard that was in the choices (now nowhere) goes back to what asked; one the collector moved is left.
      const active = document.activeElement;
      if ((!active || active === document.body) && from.current?.isConnected) from.current.focus();
      from.current = null;
    }
    wasShown.current = showHold;
  }, [showHold]);
  const title = `${setLabel(card.set)} ${variantLabel(card.variant)}`;
  const raiseHeld =
    commonPrice === undefined
      ? { message: PRICE_LOADING_MESSAGE }
      : commonPrice === null
        ? {
            message: HIT_NO_PRICE_MESSAGE,
            onPress: (el: HTMLElement | null) => {
              from.current = el;
              setHold((now) => ({ asked: (now?.asked ?? 0) + 1 }));
            },
          }
        : undefined;
  return (
    <QuantityRow
      card={card}
      copies={copies}
      commonPrice={commonPrice}
      raiseHeld={raiseHeld}
      below={
        showHold && (
          <div
            onKeyDown={(e) => {
              // Escape puts the choices away (the price field keeps its own Escape, which cancels the edit first).
              if (e.key !== "Escape" || e.defaultPrevented) return;
              e.preventDefault();
              e.stopPropagation();
              setHold(null);
            }}
          >
            <CommonPriceHold variantId={card.variant.id} title={title} holdRef={holdRef} className="mx-2.5 mb-2.5" />
          </div>
        )
      }
      showSet={showSet}
      labelled
      isSelected={isSelected}
      highlighted={highlighted}
      onOpen={(copyId, edit) => actions.open(card, copyId, undefined, edit)}
      onOpenChecklist={onOpenChecklist}
      groupRef={groupRef}
    />
  );
}
