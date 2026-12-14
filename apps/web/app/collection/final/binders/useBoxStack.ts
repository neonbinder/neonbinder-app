import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { setLabel } from "../data/labels";
import { fits, MAX_AHEAD, MIN_EDGE, planRow, type RowPlan, type Section, type TileKind } from "./boxStack";
import { rowName, type CardsById } from "./model";
import type { FlowTile } from "./setFlow";

/**
 * NEO-805 — what an open box does about stacking, in one place so the owner's
 * `BoxDesk` and a visitor's `ReadOnlyBoxDesk` (NEO-804) behave the same:
 * which row or section is spread out, what the status line says about it, how
 * a row is planned, and what a press on a piled card does. State here is held
 * in the component only (nothing in the URL), and one row or section is open
 * at a time.
 */

/** What is spread out in this box: a whole row (`section` null), or the section a divider opens in a row. */
interface Spread {
  boxId: string;
  sorted: boolean;
  row: number;
  section: string | null;
  /** What the status line said when it was spread out, so it can be taken back. */
  said: string;
}

/** What a card or divider in a stacked row is told: its place in the pile, and whether it is spread out of it. */
export interface StackSlot {
  z: number;
  pile: boolean;
  row: number;
  /**
   * NEO-815: only a strip a few pixels wide of this card shows (a piled card that is not its section's front card,
   * in a row collapsed to edges), so it is drawn as a plain edge, not a whole card.
   */
  edge: boolean;
}

/**
 * A row's plan, and whether its piled cards are only ever an edge: the row as it stands, or as it could end up if every
 * line the box has yet to read landed in it (NEO-815).
 */
export type PlannedRow = RowPlan & { thin?: boolean };

const inSection = (section: Section | null, i: number) => section !== null && i >= section.start && i < section.end;

type DividerTile = Extract<FlowTile, { kind: "divider" }>;

/** What a divider in a stacked row is told: its place in the pile, whether its section is spread out, and what pressing it does. */
export interface DividerSpread {
  z: number;
  pile: boolean;
  open: boolean;
  onPress: () => void;
}

export function useBoxStack({
  boxId,
  sorted,
  width,
  tilesIn,
  cards,
  unread = 0,
}: {
  /** Another box, or the same box sorted the other way, stacks again whatever was spread out. */
  boxId: string;
  sorted: boolean;
  /** The measured width of a row's cards (`useRowWidth`), 0 when not measured. */
  width: number;
  /** How many tiles (cards and, in a sorted box, dividers) a row holds. */
  tilesIn: (row: number) => number;
  cards: CardsById;
  /**
   * NEO-815: how many lines the box holds that are not drawn yet (its stored count less the lines in hand). A box
   * reads itself in pages, so a row that is a hundred cards wide now can be a thousand by the last page; if it drew
   * its piled cards whole until then, they would flip to edges as the pages land. Every row is planned once more as
   * if they all came to it, and a pile that would be edges then is edges from the first paint. 0 when all is read.
   */
  unread?: number;
}) {
  /** Said when a row is spread out (and, for the owner, when an Alt+arrow hop has nowhere to go). */
  const [said, setSaid] = useState("");
  const [spreadState, setSpread] = useState<Spread | null>(null);
  // Another box, or the same box sorted the other way: whatever was spread out is stacked again. So is a section
  // that a resize has made fit: its divider is a plain label now, and there is nothing behind it to spread.
  const spread =
    spreadState &&
    spreadState.boxId === boxId &&
    spreadState.sorted === sorted &&
    !(spreadState.section !== null && fits(tilesIn(spreadState.row), width))
      ? spreadState
      : null;
  if (spreadState && !spread) {
    setSpread(null);
    setSaid((now) => (now === spreadState.said ? "" : now));
  }

  const spreadRow = useCallback(
    (row: number) => {
      const said = `${rowName(row)} is spread out.`;
      setSpread({ boxId, sorted, row, section: null, said });
      setSaid(said);
    },
    [boxId, sorted],
  );
  const restack = useCallback(() => {
    setSpread(null);
    setSaid("");
  }, []);
  const toggleRow = (row: number) => (spread?.row === row && spread.section === null ? restack() : spreadRow(row));
  const toggleSection = (row: number, tile: DividerTile, set: string | null) => {
    if (spread?.row === row && spread.section === tile.key) return restack();
    // A set's divider is named by the set; a variant's by the set it stands in and then its own name.
    const said = `${tile.role !== "base" && set ? `${set} ${tile.text}` : tile.text} is spread out.`;
    setSpread({ boxId, sorted, row, section: tile.key, said });
    setSaid(said);
  };

  // A spread row that a resize makes fit is drawn as any row that fits; what was said about it goes.
  const status = spread !== null && fits(tilesIn(spread.row), width) && said === spread.said ? "" : said;

  /** How a row is drawn: as it always was when it fits (or is spread out), stacked when it does not. */
  const planOf = (row: number, kinds: readonly TileKind[], at = -1): PlannedRow => {
    const open = spread?.row === row && spread.section === null;
    const section = at >= 0 ? at : null;
    const plan = planRow(kinds, width, open, section);
    if (plan.mode !== "stacked") return plan;
    // The row as it will be once what is unread has landed (`unread`): a pile that is edges then is edges now.
    const ahead =
      unread > 0
        ? planRow([...kinds, ...Array.from({ length: Math.min(unread, MAX_AHEAD) }, (): TileKind => "card")], width, open, section)
        : plan;
    return { ...plan, thin: ahead.mode === "stacked" && (ahead.edge !== null || ahead.step < MIN_EDGE) };
  };
  const slotOf = (plan: PlannedRow, row: number, i: number, n: number, front = i === 0): StackSlot | undefined => {
    if (plan.mode !== "stacked") return undefined;
    const pile = !inSection(plan.spread, i);
    // Only an edge shows when the row is collapsed to strips (dividers edge-on) or its cards step by under `MIN_EDGE`.
    return { z: n - i, pile, row, edge: pile && !front && (plan.thin ?? (plan.edge !== null || plan.step < MIN_EDGE)) };
  };
  /** What is spread out in this row: the whole row, a divider's section, or nothing. */
  const spreadOf = (row: number) => (spread?.row === row ? (spread.section === null ? "row" : "section") : null);
  /** The index of the divider whose section is spread out in this row, or -1. */
  const sectionAt = (row: number, list: readonly FlowTile[]) =>
    spread?.row === row && spread.section !== null ? list.findIndex((t) => t.kind === "divider" && t.key === spread.section) : -1;

  /** The set a divider stands in: its first card's. */
  const setBehind = (list: readonly FlowTile[], i: number): string | null => {
    for (let k = i; k < list.length; k++) {
      const t = list[k];
      if (t.kind === "copy") {
        const card = cards.get(t.copy.cardId);
        return card ? setLabel(card.set) : null;
      }
    }
    return null;
  };
  /**
   * A card in a row: its slot, and (in a box sorted by set) what a press on it does while it is piled: as its divider's
   * press does, the divider heading its section.
   */
  const copyTile = (plan: PlannedRow, row: number, i: number, list: readonly FlowTile[]) => {
    const slot = slotOf(plan, row, i, list.length, i === 0 || list[i - 1].kind === "divider");
    let d = i - 1;
    while (d >= 0 && list[d].kind !== "divider") d--;
    const head = d >= 0 ? list[d] : null;
    const onSection = sorted && slot?.pile && head?.kind === "divider" ? () => toggleSection(row, head, setBehind(list, d)) : undefined;
    return { slot, onSection };
  };
  /** A divider in a row: present only when the row stacks, where it is a button. */
  const dividerSpread = (plan: PlannedRow, row: number, i: number, list: readonly FlowTile[], t: DividerTile): DividerSpread | undefined => {
    const slot = slotOf(plan, row, i, list.length);
    return slot
      ? { z: slot.z, pile: slot.pile, open: spread?.row === row && spread.section === t.key, onPress: () => toggleSection(row, t, setBehind(list, i)) }
      : undefined;
  };

  return { said, setSaid, status, restack, spreadRow, toggleRow, planOf, slotOf, spreadOf, sectionAt, copyTile, dividerSpread };
}

/**
 * What pressing a card does, for a card in a box row: a card in a pile spreads (its section in a sorted box, else its
 * row) and keeps the keyboard on it; the next press, now it is spread, opens it. The card is ringed (the keyboard's
 * ring, for a pointer too) until focus leaves it, and scrolled into view once the row is spread, since the cards
 * below it have moved. `activator` is a drag handle's ref on the owner's side; a visitor has none.
 */
export function useCardPress({
  pile,
  stackRow,
  onSpread,
  onSection,
  open,
  activator,
}: {
  /** The card stands in a stacked row's pile: only its edge shows, so the first press spreads. */
  pile: boolean;
  /** The stacked row it stands in. */
  stackRow: number;
  onSpread: (row: number) => void;
  /** In a box sorted by set, pressing a piled card does what pressing the divider heading its section does. */
  onSection?: () => void;
  open: () => void;
  activator?: (node: HTMLElement | null) => void;
}) {
  const faceRef = useRef<HTMLButtonElement | null>(null);
  const [pressed, setPressed] = useState(false);
  const scrollOnSpread = useRef(false);
  const faceNode = useCallback(
    (node: HTMLButtonElement | null) => {
      faceRef.current = node;
      activator?.(node);
    },
    [activator],
  );
  useEffect(() => {
    if (pile) return;
    if (scrollOnSpread.current) {
      scrollOnSpread.current = false;
      faceRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [pile]);
  // The press that spreads the row keeps the keyboard on this card; the next one opens it.
  const onPress = (e: MouseEvent<HTMLButtonElement>) => {
    if (!pile) return open();
    if (onSection) {
      // As the divider's own press does: the keyboard goes to its button, which Escape finds.
      let prev = e.currentTarget.closest("li")?.previousElementSibling ?? null;
      while (prev && !prev.classList.contains("nb-box-divcard")) prev = prev.previousElementSibling;
      prev?.querySelector("button")?.focus({ preventScroll: true });
      return onSection();
    }
    e.currentTarget.focus({ preventScroll: true });
    scrollOnSpread.current = true;
    setPressed(true);
    onSpread(stackRow);
  };
  return { faceNode, onPress, onBlur: pressed ? () => setPressed(false) : undefined, pressed: pressed && !pile };
}
