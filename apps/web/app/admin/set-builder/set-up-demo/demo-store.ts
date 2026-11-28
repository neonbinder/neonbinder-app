import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { CardChecklistRow } from "@/components/SetSelector/card-checklist-row";
import { needsTidyUp } from "@/components/SetSelector/card-attention";
import { IDS, optionId, type OptionId } from "./ids";
import { seedCards } from "./tidy-fixture";
import {
  INITIALLY_GROUPED,
  MANUFACTURER,
  ROWS,
  SET_FEATURES,
  SET_NAME,
  SPORT,
  YEAR,
  type VariantRow,
} from "./fixture";

/**
 * NEO-681 — the in-memory "database" the demo's fake Convex client answers
 * from. It holds the set's selectorOptions rows (the sport, year, brand, set,
 * its three variant types, and every insert and parallel under them), seeded
 * from the fixture. A mutation edits these rows and calls `notify`, so a real
 * component that subscribed to them redraws, exactly as a live query would.
 *
 * Only the rows persist (sessionStorage, so a refresh keeps the edits).
 */

export type Option = Doc<"selectorOptions">;
export type { OptionId } from "./ids";
export { IDS, optionId, rowIdOf } from "./ids";

const STORAGE_KEY = "nb.setUpDemo.store.v3";

export interface ChecklistState {
  checklistId: string;
  fileName: string;
  format: "xlsx" | "pdf" | "csv" | "tsv" | "txt";
  sectionCount: number;
  rowCount: number;
  byteSize: number;
  finishedAt: number;
}

interface Persisted {
  options: Option[];
  checklist: ChecklistState | null;
  cards: Record<string, CardChecklistRow[]>;
}

let creation = 1_780_000_000_000;
const nextTime = () => (creation += 1000);

function option(partial: Partial<Option> & Pick<Option, "_id" | "level" | "value">): Option {
  const at = nextTime();
  return {
    _creationTime: at,
    lastUpdated: at,
    platformData: {},
    ...partial,
  };
}

/** The parallel-level row for a grouped insert parallel, an insert-level row otherwise. */
function rowOption(row: VariantRow, parent: OptionId, level: "insert" | "parallel"): Option {
  const slot = (side: "bsc" | "sl") => (side === "bsc" ? row.bsc : row.sl);
  const bsc = slot("bsc");
  const sl = slot("sl");
  return option({
    _id: optionId(row.id),
    level,
    value: row.name,
    parentId: parent,
    platformData: {
      ...(bsc ? { bsc: { b0: bsc.id } } : {}),
      ...(sl ? { sportlots: { s0: sl.id } } : {}),
    },
    platformLabels: {
      ...(bsc ? { bsc: { b0: bsc.label } } : {}),
      ...(sl ? { sportlots: { s0: sl.label } } : {}),
    },
    primaryPlatformId: {
      ...(bsc ? { bsc: "b0" } : {}),
      ...(sl ? { sportlots: "s0" } : {}),
    },
    features: { ...SET_FEATURES, ...(row.features ?? {}) },
    ...(row.prefix ? { metadata: { cardNumberPrefix: row.prefix } } : {}),
  });
}

export function seedOptions(): Option[] {
  const out: Option[] = [];
  const insertChildren: OptionId[] = [];
  const parallelChildren: OptionId[] = [];

  const base = ROWS.find((r) => r.kind === "base")!;
  out.push(
    option({ _id: IDS.sport, level: "sport", value: SPORT, children: [IDS.year], sportConfig: { skuCode: "BB", league: "MLB" } }),
    option({ _id: IDS.year, level: "year", value: YEAR, parentId: IDS.sport, children: [IDS.manufacturer] }),
    option({
      _id: IDS.manufacturer,
      level: "manufacturer",
      value: MANUFACTURER,
      parentId: IDS.year,
      children: [IDS.set],
    }),
    option({
      _id: IDS.set,
      level: "setName",
      // The year is its own level above: the set row is "Bowman Chrome".
      value: SET_NAME.replace(`${YEAR} `, ""),
      parentId: IDS.manufacturer,
      children: [IDS.base, IDS.insertsType, IDS.parallelsType],
      features: { ...SET_FEATURES },
    }),
    option({
      ...rowOption(base, IDS.set, "insert"),
      _id: IDS.base,
      level: "variantType",
      value: "Base",
    }),
  );

  for (const row of ROWS) {
    if (row.kind === "base") continue;
    if (row.kind === "insert") {
      insertChildren.push(optionId(row.id));
      out.push(rowOption(row, IDS.insertsType, "insert"));
    } else if (row.kind === "baseParallel") {
      parallelChildren.push(optionId(row.id));
      out.push(rowOption(row, IDS.parallelsType, "insert"));
    } else {
      const grouped = INITIALLY_GROUPED[row.id];
      if (grouped) {
        out.push(rowOption(row, optionId(grouped), "parallel"));
      } else {
        insertChildren.push(optionId(row.id));
        out.push(rowOption(row, IDS.insertsType, "insert"));
      }
    }
  }

  // An insert's `children` lists the parallels grouped under it.
  for (const o of out) {
    if (o.level === "insert" && o.parentId === IDS.insertsType) {
      const kids = out.filter((k) => k.level === "parallel" && k.parentId === o._id).map((k) => k._id);
      if (kids.length > 0) o.children = kids;
    }
  }

  out.push(
    option({ _id: IDS.insertsType, level: "variantType", value: "Inserts", parentId: IDS.set, children: insertChildren }),
    option({ _id: IDS.parallelsType, level: "variantType", value: "Parallels", parentId: IDS.set, children: parallelChildren }),
  );
  return out;
}

export function seedChecklist(fileName: string, sectionCount: number, rowCount: number, byteSize: number): ChecklistState {
  return {
    checklistId: "pc_demo",
    fileName,
    format: "xlsx",
    sectionCount,
    rowCount,
    byteSize,
    finishedAt: Date.UTC(2026, 10, 18, 15, 0, 0),
  };
}

export class DemoStore {
  version = 0;
  private listeners = new Set<() => void>();
  options = new Map<string, Option>();
  checklist: ChecklistState | null = null;
  /** The cards each leaf holds that Tidy Up walks, by leaf id. */
  cards: Record<string, CardChecklistRow[]> = {};

  constructor(initialChecklist: ChecklistState) {
    const saved = this.load();
    if (saved) {
      saved.options.forEach((o) => this.options.set(o._id, o));
      this.checklist = saved.checklist;
      this.cards = saved.cards;
    } else {
      this.cards = seedCards();
      seedOptions().forEach((o) => this.options.set(o._id, o));
      this.checklist = initialChecklist;
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  private load(): Persisted | null {
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Persisted) : null;
    } catch {
      return null;
    }
  }

  private save() {
    try {
      const data: Persisted = { options: [...this.options.values()], checklist: this.checklist, cards: this.cards };
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Storage unavailable: the demo just forgets on refresh.
    }
  }

  /** Tell every watcher the data moved. */
  notify() {
    this.version += 1;
    this.save();
    for (const listener of [...this.listeners]) listener();
  }

  cardsFor(leafId: string): CardChecklistRow[] {
    return this.cards[leafId] ?? [];
  }

  /** Cards on a leaf that still need a person, by the production rule. */
  tidyCountFor(leafId: string): number {
    return this.cardsFor(leafId).filter((c) => needsTidyUp(c)).length;
  }

  /** Every card the demo holds, with the leaf it sits on. */
  allCards(): Array<{ leafId: string; card: CardChecklistRow }> {
    return Object.entries(this.cards).flatMap(([leafId, rows]) => rows.map((card) => ({ leafId, card })));
  }

  findCard(cardId: string): { leafId: string; card: CardChecklistRow } | null {
    return this.allCards().find((c) => c.card._id === cardId) ?? null;
  }

  patchCard(cardId: string, fn: (card: CardChecklistRow) => CardChecklistRow) {
    const found = this.findCard(cardId);
    if (!found) throw new Error(`Set Up demo: no card ${cardId}`);
    this.cards = {
      ...this.cards,
      [found.leafId]: this.cards[found.leafId].map((c) => (c._id === cardId ? fn(c) : c)),
    };
  }

  /** NEO-681: Tidy Up's Delete card: the card leaves its leaf (the demo has no collectors to refuse it). */
  removeCard(cardId: string) {
    const found = this.findCard(cardId);
    if (!found) throw new Error(`Set Up demo: no card ${cardId}`);
    this.cards = {
      ...this.cards,
      [found.leafId]: this.cards[found.leafId].filter((c) => c._id !== cardId),
    };
  }

  get(id: string): Option | null {
    return this.options.get(id) ?? null;
  }

  childrenOf(level: Option["level"], parentId: string | undefined): Option[] {
    return [...this.options.values()].filter((o) => o.level === level && o.parentId === parentId);
  }

  /** The chain from the sport down to `id`, root first, the way `getAncestorChain` reports it. */
  chain(id: string): Option[] {
    const out: Option[] = [];
    let cursor = this.get(id);
    while (cursor) {
      out.unshift(cursor);
      cursor = cursor.parentId ? this.get(cursor.parentId) : null;
    }
    return out;
  }

  patch(id: string, fn: (o: Option) => Option) {
    const current = this.options.get(id);
    if (!current) throw new Error(`Set Up demo: no row ${id}`);
    this.options.set(id, fn(current));
  }

  /** Forget the saved demo (a fresh start). */
  static reset() {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // nothing to forget
    }
  }
}
