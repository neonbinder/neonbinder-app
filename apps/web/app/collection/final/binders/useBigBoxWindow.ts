import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BigBoxFind, BigBoxHandle, Card, Copy, CopyId } from "../data/types";
import type { BigBoxSections, BigBoxWindow, BoxSection, PileKey, RowTotal, SectionLabel } from "./bigBoxTypes";
import type { CardsById } from "./model";

/**
 * NEO-815 — the store half of a big box (a box of more than `BIG_BOX_LINES` lines): everything the desk
 * (`BigBoxDesk`) is handed as a `BigBoxModel`, built over a `BigBoxReader` so the collector's box and a visitor's
 * share link run the very same code over different queries.
 *
 *   - the stored counts (`SectionsState`, subscribed by the caller: one document) become `BigBoxSections`; the
 *     section list a box sorted by set needs is read on demand, page by page, and again whenever `version` moves
 *     (a page whose version differs from the first page's restarts the read);
 *   - the labels of those sections are read on demand, at most `LABELS_PER_CALL` ids a call, and cached by variant id;
 *   - the front card of each row is its first line (one one-line page each, at most six);
 *   - the window is the ONE spread pile: its lines page in `PAGE_LINES` at a time through a cursor, in dealer order,
 *     and are read again (same start, same length) when something that changes them lands.
 *
 * The window is read on demand and never subscribed: a page holds hundreds of documents.
 */

/** Lines a spread (or a Show more) adds: the server's page size. */
export const PAGE_LINES = 200;
/** Variant ids one labels call takes at most (the server's cap). */
export const LABELS_PER_CALL = 200;
/** A hunt pages at most this many times (2,000 lines) before the drawer takes over. */
export const HUNT_PAGES = 10;
/** Page reads one press makes at most, however short the pages come back. */
const MAX_FILL_CALLS = 40;
/** Reads of the section list a moving `version` may restart before the desk waits for the next change. */
const LIST_ATTEMPTS = 5;
/** How long a window that disagrees with its counts waits for them to settle before it is read once more. */
export const DRIFT_SETTLE_MS = 1200;

/** Where a box's counts stand, as the subscribed query says. */
export type SectionsState =
  | { state: "absent" }
  | { state: "building"; sortedLines: number; totalLines: number | null }
  | { state: "built"; rows: readonly RowTotal[]; version: number };

/** One page of a pile, as the desk's types read it (the reader has done the converting). */
export interface BigPage {
  copies: readonly Copy[];
  /** The card of each line, once. */
  cards: readonly Card[];
  cursor: string | null;
  done: boolean;
}

/** One page of the section list. `version` is null when the box was not built at that read. */
export interface BoxSectionList {
  sections: readonly BoxSection[];
  version: number | null;
  cursor: string | null;
  done: boolean;
}

/** What a big box reads from its server: the collector's queries, or a visitor's. */
export interface BigBoxReader {
  page(pile: PileKey, fromSet: string | null, cursor: string | null, numItems: number): Promise<BigPage>;
  sectionList(cursor: string | null): Promise<BoxSectionList | null>;
  labels(variantIds: string[]): Promise<SectionLabel[]>;
}

export interface UseBigBoxArgs {
  /** The box. A new one starts the model over. Null: nothing asked for. */
  boxId: string | null;
  /** The subscribed counts: `undefined` while they load, `null` when there is no such box. */
  state: SectionsState | null | undefined;
  reader: BigBoxReader;
  sorted: boolean;
  find: BigBoxFind | null;
  /** Bump to read the spread pile again (the card drawer closed). */
  refresh: number;
  /** Start sorting the box (the owner's `ensureBoxSections`, a visitor's `startBoxSort`); idempotent on the server. */
  start(): void;
  /** Sort the box again from its lines (D7): absent for a visitor, who cannot. */
  rebuild?: () => void;
}

interface Win extends BigBoxWindow {
  cursor: string | null;
}

const EMPTY_CARDS: CardsById = new Map();
const EMPTY_LABELS: ReadonlyMap<string, SectionLabel> = new Map();
const EMPTY_GONE: ReadonlySet<string> = new Set();
const EMPTY_FRONTS: ReadonlyMap<string, { copy: Copy; card: Card }> = new Map();
const BUILDING: BigBoxSections = { state: "building", sortedLines: 0, totalLines: null };

export const pileKeyOf = (p: PileKey): string => (p.kind === "row" ? `row:${p.slot ?? "none"}` : `section:${p.setId ?? ""}|${p.variantId ?? ""}`);

/** A function whose latest version is always the one called, whatever the render that made it. */
function useLatest<T>(value: T): { current: T } {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** What a pile is meant to hold, by the stored counts: lines and physical cards. */
export function expectedOf(pile: PileKey, rows: readonly RowTotal[] | null, list: readonly BoxSection[] | null): { lines: number; copies: number } | null {
  if (pile.kind === "row") {
    if (!rows) return null;
    const row = rows.find((r) => r.slot === pile.slot);
    return { lines: row?.lines ?? 0, copies: row?.copies ?? 0 };
  }
  if (!list) return null;
  let lines = 0;
  let copies = 0;
  for (const s of list) {
    if (s.setId === pile.setId && s.variantId === pile.variantId) {
      lines += s.lines;
      copies += s.copies;
    }
  }
  return { lines, copies };
}

const sig = (e: { lines: number; copies: number } | null) => (e ? `${e.lines}:${e.copies}` : null);

export function useBigBoxWindow({ boxId, state, reader, sorted, find, refresh, start, rebuild }: UseBigBoxArgs): BigBoxHandle | undefined {
  const readerRef = useLatest(reader);
  const startRef = useLatest(start);
  const rebuildRef = useLatest(rebuild);
  const built = state?.state === "built" ? state : null;
  const rows = built?.rows ?? null;
  const version = built?.version ?? null;

  // -- the section list (a box sorted by set) -----------------------------------
  const [list, setList] = useState<{ boxId: string; version: number; sections: readonly BoxSection[] } | null>(null);
  const listed = list && list.boxId === boxId ? list : null;
  const wantList = sorted && boxId !== null && version !== null;
  const haveVersion = listed?.version ?? null;
  useEffect(() => {
    if (!wantList || boxId === null || version === null || haveVersion === version) return;
    let alive = true;
    void (async () => {
      for (let attempt = 0; attempt < LIST_ATTEMPTS; attempt++) {
        const all: BoxSection[] = [];
        let first: number | null = null;
        let cursor: string | null = null;
        let steady = true;
        for (;;) {
          let page: BoxSectionList | null;
          try {
            page = await readerRef.current.sectionList(cursor);
          } catch {
            return;
          }
          if (!alive) return;
          // Not built at this read: the subscription will say so, and this runs again when it is.
          if (!page || page.version === null) return;
          if (first === null) first = page.version;
          else if (page.version !== first) {
            steady = false;
            break;
          }
          all.push(...page.sections);
          if (page.done) break;
          cursor = page.cursor;
        }
        if (steady && first !== null) {
          setList({ boxId, version: first, sections: all });
          return;
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [wantList, boxId, version, haveVersion, readerRef]);

  // -- labels, by variant id, kept for the life of the page ------------------------
  const [labels, setLabels] = useState<ReadonlyMap<string, SectionLabel>>(EMPTY_LABELS);
  const [goneLabels, setGoneLabels] = useState<ReadonlySet<string>>(EMPTY_GONE);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!listed) return;
    const missing = [...new Set(listed.sections.flatMap((s) => (s.variantId ? [s.variantId] : [])))].filter((id) => !asked.current.has(id));
    for (let i = 0; i < missing.length; i += LABELS_PER_CALL) {
      const part = missing.slice(i, i + LABELS_PER_CALL);
      part.forEach((id) => asked.current.add(id));
      readerRef.current.labels(part).then(
        (got) => {
          // An id the read finished without is gone: told apart from one still on its way.
          const have = new Set(got.map((l) => l.variantId));
          const absent = part.filter((id) => !have.has(id));
          if (absent.length > 0) setGoneLabels((prev) => new Set([...prev, ...absent]));
          if (got.length === 0) return;
          setLabels((prev) => {
            const next = new Map(prev);
            for (const l of got) next.set(l.variantId, l);
            return next;
          });
        },
        // Asked again the next time the list changes.
        () => part.forEach((id) => asked.current.delete(id)),
      );
    }
  }, [listed, readerRef]);

  // -- state the window and the effects below share --------------------------------
  const [fronts, setFronts] = useState<ReadonlyMap<string, { copy: Copy; card: Card }>>(EMPTY_FRONTS);
  const frontSig = useRef(new Map<string, string>());
  const [hunt, setHunt] = useState<BigBoxHandle["hunt"]>(null);
  const huntFor = useRef<BigBoxFind | null>(null);
  const startedFor = useRef<string | null>(null);

  // -- the window: the one spread pile ----------------------------------------------
  const [win, setWin] = useState<Win | null>(null);
  const winRef = useRef<Win | null>(null);
  const put = useCallback((w: Win | null) => {
    winRef.current = w;
    setWin(w);
  }, []);
  /** Which run owns the window: a newer spread, restack or hunt makes every older read drop what it holds. */
  const run = useRef(0);
  const rereading = useRef(false);
  const again = useRef<{ recheck: boolean } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drifted = useRef<string | null>(null);
  const lastCount = useRef<string | null>(null);

  const expected = useCallback((pile: PileKey) => expectedOf(pile, rows, listed?.sections ?? null), [rows, listed]);
  const expectedRef = useLatest(expected);

  /** Reads pages into `base` until `enough` says so, or the pile is done. Null once another run has taken over. */
  const pump = useCallback(
    async (
      id: number,
      base: Win,
      enough: (got: { copies: readonly Copy[]; added: number; calls: number }) => boolean,
      publish: ((w: Win) => void) | null,
    ): Promise<Win | null> => {
      let w = base;
      let added = 0;
      let calls = 0;
      const seen = new Set(w.copies.map((c) => c.id));
      while (!w.done && !enough({ copies: w.copies, added, calls }) && calls < MAX_FILL_CALLS) {
        let page: BigPage;
        try {
          page = await readerRef.current.page(w.pile, w.fromSet, w.cursor, PAGE_LINES);
        } catch {
          // The press can be made again: Show more is still there.
          return run.current === id ? { ...w, loading: false } : null;
        }
        if (run.current !== id) return null;
        const fresh = page.copies.filter((c) => !seen.has(c.id));
        for (const c of fresh) seen.add(c.id);
        const cards = new Map(w.cards);
        for (const c of page.cards) cards.set(c.id, c);
        w = { ...w, copies: fresh.length > 0 ? [...w.copies, ...fresh] : w.copies, cards, cursor: page.cursor, done: page.done };
        added += fresh.length;
        calls += 1;
        publish?.({ ...w, loading: true });
      }
      return { ...w, loading: false };
    },
    [readerRef],
  );

  /**
   * D7: a pile read to its end whose lines differ from what its counts say. A write landing between the two reads
   * would say the same, so it is read once more after the counts settle; only a second disagreement, on counts that did
   * not move, sorts the box again, and then once per disagreement.
   */
  const checkDrift = useCallback(
    (w: Win, at: string | null, recheck: boolean, reread: (recheck: boolean) => void) => {
      if (w.fromSet !== null || !w.done) return;
      const now = expectedRef.current(w.pile);
      if (!now || at === null || sig(now) !== at) return;
      if (w.copies.length === now.lines) return;
      if (!recheck) {
        if (settle.current) clearTimeout(settle.current);
        settle.current = setTimeout(() => {
          settle.current = null;
          reread(true);
        }, DRIFT_SETTLE_MS);
        return;
      }
      const key = `${pileKeyOf(w.pile)}:${w.copies.length}:${now.lines}`;
      if (drifted.current === key) return;
      drifted.current = key;
      rebuildRef.current?.();
    },
    [expectedRef, rebuildRef],
  );

  const reread = useCallback(
    (recheck = false) => {
      const w = winRef.current;
      if (!w) return;
      if (rereading.current) {
        again.current = { recheck: recheck || again.current?.recheck === true };
        return;
      }
      rereading.current = true;
      const id = run.current;
      const target = Math.max(w.copies.length, 1);
      const at = sig(expectedRef.current(w.pile));
      lastCount.current = at;
      const fresh: Win = { pile: w.pile, fromSet: w.fromSet, copies: [], cards: EMPTY_CARDS, cursor: null, done: false, loading: false };
      void pump(id, fresh, ({ copies }) => copies.length >= target, null).then((next) => {
        rereading.current = false;
        const now = winRef.current;
        if (next && run.current === id && now && pileKeyOf(now.pile) === pileKeyOf(next.pile)) {
          put(next);
          checkDrift(next, at, recheck, reread);
        }
        const more = again.current;
        again.current = null;
        if (more) reread(more.recheck);
      });
    },
    [pump, put, expectedRef, checkDrift],
  );
  const rereadRef = useLatest(reread);

  const spread = useCallback(
    (pile: PileKey | null) => {
      const id = ++run.current;
      setHunt(null);
      if (settle.current) clearTimeout(settle.current);
      if (!pile) {
        put(null);
        return;
      }
      const base: Win = { pile, fromSet: null, copies: [], cards: EMPTY_CARDS, cursor: null, done: false, loading: true };
      const at = sig(expectedRef.current(pile));
      lastCount.current = at;
      put(base);
      void pump(id, base, ({ added }) => added >= PAGE_LINES, put).then((w) => {
        if (!w || run.current !== id) return;
        put(w);
        checkDrift(w, at, false, (r) => rereadRef.current(r));
      });
    },
    [put, pump, expectedRef, checkDrift, rereadRef],
  );

  const showMore = useCallback(() => {
    const w = winRef.current;
    if (!w || w.loading || w.done) return;
    const id = ++run.current;
    const at = sig(expectedRef.current(w.pile));
    const base = { ...w, loading: true };
    put(base);
    void pump(id, base, ({ added }) => added >= PAGE_LINES, put).then((next) => {
      if (!next || run.current !== id) return;
      put(next);
      checkDrift(next, at, false, (r) => rereadRef.current(r));
    });
  }, [put, pump, expectedRef, checkDrift, rereadRef]);

  const moved = useCallback(
    (copyId: CopyId) => {
      const w = winRef.current;
      if (!w) return;
      if (w.copies.some((c) => c.id === copyId)) put({ ...w, copies: w.copies.filter((c) => c.id !== copyId) });
      rereadRef.current(false);
    },
    [put, rereadRef],
  );

  // A new box starts over; so does a box sorted the other way (its piles are another kind).
  useEffect(() => {
    run.current += 1;
    rereading.current = false;
    again.current = null;
    drifted.current = null;
    if (settle.current) clearTimeout(settle.current);
    put(null);
    setList(null);
    setFronts(EMPTY_FRONTS);
    frontSig.current.clear();
    setHunt(null);
    huntFor.current = null;
    startedFor.current = null;
  }, [boxId, put]);
  useEffect(() => {
    const w = winRef.current;
    if (w && (w.pile.kind === "section") !== sorted) {
      run.current += 1;
      put(null);
      setHunt(null);
    }
  }, [sorted, put]);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );

  // The counts are not (or no longer) built: nothing is spread.
  const isBuilt = built !== null;
  useEffect(() => {
    if (!isBuilt && winRef.current) {
      run.current += 1;
      put(null);
    }
  }, [isBuilt, put]);

  // Read again (same start, same length) when this pile's own counts move, or the card drawer closed.
  const here = win ? sig(expected(win.pile)) : null;
  useEffect(() => {
    if (!here) return;
    if (lastCount.current !== null && lastCount.current !== here) rereadRef.current(false);
    lastCount.current = here;
  }, [here, rereadRef]);
  const seenRefresh = useRef(refresh);
  useEffect(() => {
    if (seenRefresh.current === refresh) return;
    seenRefresh.current = refresh;
    rereadRef.current(false);
  }, [refresh, rereadRef]);

  // -- opening the box: sort it when it is not sorted -------------------------------
  const stateName = state?.state ?? null;
  useEffect(() => {
    if (boxId === null) return;
    if (stateName === "built") startedFor.current = null;
    else if ((stateName === "absent" || stateName === "building") && startedFor.current !== boxId) {
      startedFor.current = boxId;
      startRef.current();
    }
  }, [boxId, stateName, startRef]);

  // -- the front of each row (row mode): its first line --------------------------------
  const frontRows = !sorted ? rows : null;
  useEffect(() => {
    if (!frontRows) return;
    for (const r of frontRows) {
      const key = String(r.slot ?? "none");
      if (r.lines <= 0) {
        if (frontSig.current.delete(key)) {
          setFronts((prev) => {
            const next = new Map(prev);
            next.delete(key);
            return next;
          });
        }
        continue;
      }
      const at = `${r.lines}:${r.copies}`;
      if (frontSig.current.get(key) === at) continue;
      frontSig.current.set(key, at);
      const generation = run.current;
      void readerRef.current.page({ kind: "row", slot: r.slot }, null, null, 1).then(
        (page) => {
          const copy = page.copies[0];
          const card = copy ? page.cards.find((c) => c.id === copy.cardId) : undefined;
          if (!copy || !card) return;
          // A different box began while this was read: its fronts are not this box's.
          if (generation !== run.current && frontSig.current.get(key) !== at) return;
          setFronts((prev) => new Map(prev).set(key, { copy, card }));
        },
        () => frontSig.current.delete(key),
      );
    }
  }, [frontRows, readerRef]);

  // -- a hunt: spread the card's row at its set (or its section) until the copy is in ----------
  useEffect(() => {
    if (!find) {
      huntFor.current = null;
      setHunt(null);
      return;
    }
    if (huntFor.current === find || state === undefined || state === null) return;
    huntFor.current = find;
    // Still being sorted: nothing can be spread, so the drawer opens on the copy.
    if (!isBuilt) {
      setHunt({ copyId: find.copyId, state: "missed" });
      return;
    }
    const pile: PileKey = sorted ? { kind: "section", setId: find.setId, variantId: find.variantId } : { kind: "row", slot: find.slot };
    const fromSet = sorted ? null : find.setId;
    const has = (copies: readonly Copy[]) => copies.some((c) => c.id === find.copyId);
    const cur = winRef.current;
    if (cur && pileKeyOf(cur.pile) === pileKeyOf(pile) && has(cur.copies)) {
      setHunt({ copyId: find.copyId, state: "in" });
      return;
    }
    const id = ++run.current;
    const base: Win = { pile, fromSet, copies: [], cards: EMPTY_CARDS, cursor: null, done: false, loading: true };
    lastCount.current = sig(expectedRef.current(pile));
    put(base);
    setHunt({ copyId: find.copyId, state: "pending" });
    void pump(id, base, ({ copies, calls }) => has(copies) || calls >= HUNT_PAGES, put).then((w) => {
      if (!w || run.current !== id) return;
      put(w);
      setHunt({ copyId: find.copyId, state: has(w.copies) ? "in" : "missed" });
    });
  }, [find, state, isBuilt, sorted, put, pump, expectedRef]);

  // -- the model the desk is handed ----------------------------------------------------------
  const sections = useMemo((): BigBoxSections | null => {
    if (state === undefined || state === null) return null;
    if (state.state === "built") {
      return { state: "built", rows: state.rows, sections: sorted ? (listed?.sections ?? null) : null, version: state.version };
    }
    return state.state === "building" ? state : BUILDING;
  }, [state, sorted, listed]);

  return useMemo((): BigBoxHandle | undefined => {
    if (!sections) return undefined;
    return {
      sections,
      labels,
      goneLabels,
      fronts,
      window: win,
      spread,
      showMore,
      moved,
      hunt,
    };
  }, [sections, labels, goneLabels, fronts, win, spread, showMore, moved, hunt]);
}

/** The find a hunt hands the store, from where the copy lives: the row (or null) and the NB set and variant of its card. */
export function findOf(copyId: CopyId, row: number | null, card: Pick<Card, "set" | "variant" | "own">): BigBoxFind {
  return { copyId, slot: row, setId: card.own ? null : card.set.id, variantId: card.own ? null : card.variant.id };
}
