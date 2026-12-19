/**
 * NEO-906 — Tidy Up's open pass, moved out of `components/SetSelector/tidy/walk-memory.tsx`
 * so the browser and the server run ONE implementation (NEO-884: the rule runs in
 * `convex/`, the client only displays it).
 *
 * What moved is the pure code: `runOpenPass` and `itemsFor` (bodies unchanged; the
 * one edit is that `runOpenPass` takes its tick from `pass.tick` instead of the
 * module-local `setTimeout(0)` one), `enqueueParts`, the name keys, `linkedPlayersByKey`,
 * the caps that were hand-copied in the web, and the pure cores of the three
 * `WalkMemory` methods the pass calls (`claimSetPickNames`, `defaultSportFor`,
 * `withHoldFacts`), which `WalkMemory` now delegates to.
 *
 * The pass talks to its memory through `PassMemory`. The browser's `WalkMemory`
 * implements it (holds, Edit hold-backs, a rendered open card); the server's
 * `ServerPassMemory` below has none of those (no holds, no Edit, no open card)
 * and re-reads the cards in its tick instead of waiting a `setTimeout(0)`.
 *
 * No server import in here: the web bundle imports this file (type-only imports
 * of `convex/_generated` and `./tidyAnswerDecisions` are erased).
 */
import type { Id } from "../_generated/dataModel";
import { normalizeEntityName } from "../../lib/entities/normalize-name";
import type { GateItem } from "./tidyAnswerDecisions";

export type { GateItem };

// ── the caps (one definition; the convex modules that own the rules import them) ──

/** Longest printed name accepted, in characters (`tidyNames.MAX_TIDY_NAME_LENGTH`). */
export const MAX_TIDY_NAME_LENGTH = 120;
/** Most cards one `tidyCards.linkOnOpenCards` call takes (NEO-694). */
export const LINK_ON_OPEN_CARDS_MAX = 50;
/** The most names one `tidyLookups.enqueue` takes. */
export const TIDY_LOOKUP_ENQUEUE_MAX = 200;
/** Of those, the ones carrying a card (`tidyLookups.TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX`). */
export const TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX = 50;

/** `enqueue` throws for the whole call above this length. */
const ENQUEUE_NAME_MAX = MAX_TIDY_NAME_LENGTH;
/** Cards one `linkOnOpenCards` call takes (the server's bound). */
const LINK_CHUNK = LINK_ON_OPEN_CARDS_MAX;
/** Names one `enqueue` call takes. */
const ENQUEUE_CHUNK = TIDY_LOOKUP_ENQUEUE_MAX;
/** Of those, the ones carrying a card. */
const ENQUEUE_CARD_ITEMS_CHUNK = TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX;

// ── shapes ──

export type NameItem = {
  kind: "player" | "team";
  name: string;
  sportId: Id<"selectorOptions">;
  /**
   * A player name's card and the set's facts for it (the history picks, the
   * preselect), so the server can read the hold rule before it queues the name:
   * a name `nameLookup` holds for the operator is not looked up until "Add anyway".
   */
  cardId?: Id<"cardChecklist">;
  historyPlayerIds?: Id<"players">[];
  preselect?: NonNullable<GateItem["preselect"]>;
};

/** The three calls that put a name's lookup row in motion (`useNameLookup` and the open pass). */
export type LookupIo = {
  enqueue: (args: {
    leafId: Id<"selectorOptions">;
    items: NameItem[];
  }) => Promise<ReadonlyArray<Id<"tidyLookups"> | null> | undefined | null>;
  retry: (args: { rowId: Id<"tidyLookups"> }) => Promise<unknown>;
  runNow: (args: { rowId: Id<"tidyLookups"> }) => Promise<unknown>;
};

/** What `tidyCards.linkSetPicks` answers: the lone matches it linked, each with its card. */
export type SetPickNotes = ReadonlyArray<{ cardId: string; printed: string; player: string }>;
export type LinkSetPicks = (args: {
  leafId: Id<"selectorOptions">;
  cards: Array<{ cardId: Id<"cardChecklist">; names: string[] }>;
}) => Promise<{ linked: SetPickNotes; wrote: boolean } | undefined | null>;

/** The row fields the open pass reads. */
export type PassRow = {
  _id: string;
  selectorOptionId?: Id<"selectorOptions">;
  pendingPlayerNames?: readonly string[];
  pendingTeamNames?: readonly string[];
  /** NEO-862: what the set-pick hint reads (the players the leaf links each name to). */
  playerLinks?: ReadonlyArray<{ nameOnCard: string; playerId?: string }>;
};

/** What the leaf's facts call (`selectorOptions.tidyLeafFacts`) hands the memory. */
export type PassFacts = {
  gateItems: ReadonlyArray<GateItem>;
  setPickNames?: ReadonlyArray<string>;
};

/**
 * What `runOpenPass` calls on its memory. The browser's `WalkMemory` implements
 * it as it always did; `ServerPassMemory` is the server's.
 */
export interface PassMemory {
  /** The pass is still wanted (a closed walk's pass stops where it is). */
  isOpen(): boolean;
  /** The card on screen, for the pass's announcement (none on the server). */
  openCardId(): string | null;
  /** "Linked X to Y." said for a card that was linked before it was open. */
  addLinkNote(cardId: string, message: string): void;
  /** A guest card is looked up under the leaf it was printed in. */
  noteCardLeaf(cardId: string, leafId: Id<"selectorOptions"> | undefined): void;
  hasRow(leafId: string, item: NameItem): boolean;
  /** Remember the rows an `enqueue` answered for these items (ids come back in item order). */
  noteRowIds(
    leafId: Id<"selectorOptions">,
    items: readonly NameItem[],
    ids: ReadonlyArray<Id<"tidyLookups"> | null> | undefined | null,
  ): void;
  /** The pass's auto-link, per card: queued, sent (returns the write count), done. */
  queueBulk(cardIds: readonly string[]): void;
  sendBulk(cardIds: readonly string[]): number;
  finishBulk(cardIds: readonly string[], epoch: number): void;
  /** The rows may have changed under a caller about to read them: whoever reads re-reads. */
  refresh(): void;
  /** The names of `cardId` the operator took back with Edit (none on the server). */
  heldBackNames(cardId: string, kind: "player" | "team"): string[];
  heldBackForLaterCalls(cardId: string): string[];
  /** NEO-862: the names worth a `linkSetPicks` scan, claimed for the caller. */
  claimSetPickNames(
    cardId: string,
    names: readonly string[],
    linked?: ReadonlyMap<string, ReadonlySet<string>>,
  ): string[];
  settleSetPick(cardId: string, names: readonly string[]): void;
  /** The sport a name is first asked in: the facts', else the set's. */
  defaultSportFor(
    kind: "player" | "team",
    name: string,
    setSportId: Id<"selectorOptions"> | undefined,
  ): Id<"selectorOptions"> | undefined;
  /** `item` with the card and facts the server reads the hold rule from. */
  withHoldFacts(cardId: string, item: NameItem): NameItem;
}

// ── keys and chunking ──

/** `items` in the calls `enqueue` takes: at most 200 names, at most 50 of them with a card. */
export function enqueueParts<T extends object>(items: readonly T[]): T[][] {
  const parts: T[][] = [];
  let part: T[] = [];
  let withCard = 0;
  for (const item of items) {
    const carries = "cardId" in item && item.cardId !== undefined;
    if (part.length >= ENQUEUE_CHUNK || (carries && withCard >= ENQUEUE_CARD_ITEMS_CHUNK)) {
      parts.push(part);
      part = [];
      withCard = 0;
    }
    part.push(item);
    if (carries) withCard += 1;
  }
  if (part.length > 0) parts.push(part);
  return parts;
}

/** The one spelling of "this name" the walk keys on: its kind and the shared matcher's key. */
export function nameKeyOf(kind: "player" | "team", name: string): string {
  return `${kind}|${normalizeEntityName(name.trim())}`;
}

/** One lookup request: `cardId|kind|key|sportId`. */
export function lookupKeyOf(
  cardId: string,
  kind: "player" | "team",
  name: string,
  sportId: string,
): string {
  return `${cardId}|${nameKeyOf(kind, name)}|${sportId}`;
}

/** `leaf|kind|key|sport`: the key a queued `tidyLookups` row is remembered under. */
export function lookupRowKey(
  leafId: string,
  kind: "player" | "team",
  name: string,
  sportId: string,
): string {
  return `${leafId}|${nameKeyOf(kind, name)}|${sportId}`;
}

/**
 * For every player name printed on a linked player of these rows
 * (`playerLinks[].nameOnCard`), the players it is linked to: what the leaf has
 * answered so far. A name counts as the leaf's pick only with exactly one.
 */
export function linkedPlayersByKey(rows: ReadonlyMap<string, unknown>): Map<string, Set<string>> {
  const byKey = new Map<string, Set<string>>();
  for (const row of rows.values()) {
    const links = (
      row as { playerLinks?: ReadonlyArray<{ nameOnCard: string; playerId?: string }> } | undefined
    )?.playerLinks;
    for (const link of links ?? []) {
      const key = normalizeEntityName(link.nameOnCard.trim());
      if (!key) continue;
      const players = byKey.get(key) ?? new Set<string>();
      players.add(link.playerId ?? "");
      byKey.set(key, players);
    }
  }
  return byKey;
}

// ── the pure cores of the memory's methods ──

/** Remember the rows an `enqueue` answered for these items (ids come back in item order). */
export function noteRowIdsInto(
  rowIds: Map<string, Id<"tidyLookups">>,
  leafId: Id<"selectorOptions">,
  items: readonly NameItem[],
  ids: ReadonlyArray<Id<"tidyLookups"> | null> | undefined | null,
): void {
  if (!ids) return;
  items.forEach((item, at) => {
    const id = ids[at];
    if (id) rowIds.set(lookupRowKey(leafId, item.kind, item.name, item.sportId), id);
  });
}

/** Keep what a facts answer says: the name facts, and the names the set has a pick for. */
export function takeFactsInto(
  facts: PassFacts,
  gateItems: Map<string, GateItem>,
  setPickKeys: Set<string>,
): void {
  for (const item of facts.gateItems) gateItems.set(nameKeyOf(item.kind, item.name), item);
  for (const name of facts.setPickNames ?? []) {
    const key = normalizeEntityName(name.trim());
    if (key) setPickKeys.add(key);
  }
}

/**
 * NEO-862: of the names still waiting on `cardId`, those worth asking `linkSetPicks`
 * about right now, claimed for the caller (give them back with `settleSetPick`). A name
 * qualifies when the leaf's facts name it (`setPickKeys`) or the leaf's rows link it to
 * exactly one player (`linked`: `linkedPlayersByKey`), the leaf's rows do not link it to
 * two or more (the server would only decline it, after a scan), it is not one the
 * operator took back with Edit (`heldBackNames`), and no other call has it in flight
 * (`setPickClaims`). Only a hint: it decides whether a scan is worth the reads, never
 * what is linked.
 */
export function claimSetPickNamesFrom(
  memory: {
    heldBackNames: readonly string[];
    setPickKeys: ReadonlySet<string>;
    setPickClaims: Set<string>;
  },
  cardId: string,
  names: readonly string[],
  linked: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const heldBack = new Set(memory.heldBackNames.map((n) => normalizeEntityName(n.trim())));
  const claimed: string[] = [];
  for (const name of names) {
    const key = normalizeEntityName(name.trim());
    if (!key || heldBack.has(key)) continue;
    const players = linked.get(key)?.size ?? 0;
    if (players >= 2) continue;
    if (!memory.setPickKeys.has(key) && players !== 1) continue;
    const id = `${cardId}|${key}`;
    if (memory.setPickClaims.has(id)) continue;
    memory.setPickClaims.add(id);
    claimed.push(name);
  }
  return claimed;
}

/** The claims for `names` are over: they are released. True when any was held. */
export function releaseSetPickClaims(
  setPickClaims: Set<string>,
  cardId: string,
  names: readonly string[],
): boolean {
  let released = false;
  for (const name of names) {
    if (setPickClaims.delete(`${cardId}|${normalizeEntityName(name.trim())}`)) released = true;
  }
  return released;
}

/** The sport a name is first asked in: the facts' (an auto-linked player's home sport), else the set's. */
export function defaultSportFrom(
  fact: GateItem | undefined,
  setSportId: Id<"selectorOptions"> | undefined,
): Id<"selectorOptions"> | undefined {
  return fact?.sportId ?? setSportId;
}

/** `item` with the card and facts the server reads the hold rule from (players only; a team is never held). */
export function withHoldFactsFrom(
  gateItemFor: (kind: "player" | "team", name: string) => GateItem | undefined,
  cardId: string,
  item: NameItem,
): NameItem {
  if (item.kind !== "player") return item;
  const facts = gateItemFor("player", item.name);
  return {
    ...item,
    cardId: cardId as Id<"cardChecklist">,
    ...((facts?.historyPlayerIds?.length ?? 0) > 0 ? { historyPlayerIds: [...facts!.historyPlayerIds!] } : {}),
    ...(facts?.preselect ? { preselect: facts.preselect } : {}),
  };
}

// ── the open pass ──

/**
 * `names` as `enqueue` takes them: a usable name, once, in the sport it is first asked in,
 * a player with the card it is on and the set's facts for it (the hold rule is read from those).
 */
function itemsFor(
  memory: Pick<PassMemory, "defaultSportFor" | "withHoldFacts">,
  setSportId: Id<"selectorOptions"> | undefined,
  cardId: string,
  names: ReadonlyArray<{ kind: "player" | "team"; name: string }>,
): NameItem[] {
  const seen = new Set<string>();
  const items: NameItem[] = [];
  for (const { kind, name } of names) {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > ENQUEUE_NAME_MAX || !normalizeEntityName(trimmed)) continue;
    const sportId = memory.defaultSportFor(kind, name, setSportId);
    if (!sportId) continue;
    const key = `${nameKeyOf(kind, name)}|${sportId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(memory.withHoldFacts(cardId, { kind, name, sportId }));
  }
  return items;
}

/**
 * NEO-694 — what the walk does when it opens, once. Jason: "queue up all of the
 * look ups as soon as we open Tidy Up". For the leaf's pink cards, in walk
 * order, 50 at a time and one chunk at a time:
 *
 *   1. the auto-link (`linkOnOpenCards`, fed its `unvisited` until none is left),
 *      with each card's held-back names as `skip`;
 *   2. the names of the chunk still waiting once the cards say so are queued
 *      (`tidyLookups.enqueue`), each in its default sport.
 *
 * A call that fails holds nothing back (missing data is not a claim): the cards
 * are released and the names stay waiting. The open card's own lookups are run
 * at once by its rows (`useNameLookup`), so it goes first.
 */
export async function runOpenPass(
  memory: PassMemory,
  pass: {
    setSportId: Id<"selectorOptions"> | undefined;
    leafId: Id<"selectorOptions">;
    /** The pink cards, in walk order, as they were when the pass started. */
    cardIds: readonly string[];
    /** The walk's rows now (read after each chunk, once the cards reflect it). */
    rows: () => ReadonlyMap<string, PassRow>;
    link: (cards: Array<{ cardId: Id<"cardChecklist">; skip?: string[] }>) => Promise<
      | {
          linked: Array<{ cardId: string; printed: string; player: string }>;
          unvisited: string[];
        }
      | undefined
      | null
    >;
    /**
     * NEO-862: `tidyCards.linkSetPicks`, asked after the chunk's link for the cards
     * that still hold a name the set may already have answered. Absent, or failing,
     * the cards are released as they were.
     */
    linkSetPicks?: LinkSetPicks;
    io: Pick<LookupIo, "enqueue">;
    /** Said for the open card only (the others' notes wait until they open). */
    onLinked: (message: string) => void;
    /**
     * NEO-906: the pass waits one tick after a chunk's writes for the rows to reflect them.
     * The browser's is `setTimeout(0)` (the cards arrive through its live query); the server's
     * is an awaited re-read of the cards. Injected so the body is the same on both.
     */
    tick: () => Promise<void>;
  },
): Promise<void> {
  const nextTick = pass.tick;
  const start = pass.rows();
  const targets = pass.cardIds.filter((id) => {
    const row = start.get(id);
    return !!row && (row.pendingPlayerNames?.length ?? 0) + (row.pendingTeamNames?.length ?? 0) > 0;
  });
  memory.queueBulk(targets);
  const say = (linked: SetPickNotes | undefined | null) => {
    const byCard = new Map<string, string[]>();
    for (const l of linked ?? []) {
      byCard.set(l.cardId, [...(byCard.get(l.cardId) ?? []), `Linked ${l.printed} to ${l.player}.`]);
    }
    for (const [cardId, lines] of byCard) {
      if (memory.openCardId() === cardId) pass.onLinked(lines.join(" "));
      else memory.addLinkNote(cardId, lines.join(" "));
    }
  };
  // The names of the chunk still waiting, queued for lookup, each in its leaf.
  const queueLookups = async (ids: readonly string[]): Promise<boolean> => {
    const after = pass.rows();
    const leaves = new Map<string, NameItem[]>();
    for (const id of ids) {
      const row = after.get(id);
      if (!row) continue;
      const leafId = row.selectorOptionId ?? pass.leafId;
      memory.noteCardLeaf(id, leafId);
      const own = itemsFor(
        memory,
        pass.setSportId,
        id,
        [
          ...(row.pendingPlayerNames ?? []).map((name) => ({ kind: "player" as const, name })),
          ...(row.pendingTeamNames ?? []).map((name) => ({ kind: "team" as const, name })),
        ],
      ).filter((item) => !memory.hasRow(leafId, item));
      const list = leaves.get(leafId) ?? [];
      for (const item of own) {
        if (!list.some((l) => l.kind === item.kind && l.sportId === item.sportId && nameKeyOf(l.kind, l.name) === nameKeyOf(item.kind, item.name))) {
          list.push(item);
        }
      }
      leaves.set(leafId, list);
    }
    for (const [leafId, items] of leaves) {
      for (const part of enqueueParts(items)) {
        if (!memory.isOpen()) return false;
        try {
          memory.noteRowIds(leafId as Id<"selectorOptions">, part, await pass.io.enqueue({ leafId: leafId as Id<"selectorOptions">, items: part }));
        } catch {
          // The open card's rows queue their own names; the rest wait for the card.
        }
      }
    }
    return true;
  };
  // The set-pick scans (NEO-862), one at a time and off the loop's path: a later chunk's link and
  // lookups never wait for an earlier chunk's scan (production queues lookups as soon as the walk
  // opens). Each scan holds only its own cards; the pass ends when the last one has.
  let scans: Promise<void> = Promise.resolve();
  try {
    for (let at = 0; at < targets.length; at += LINK_CHUNK) {
      if (!memory.isOpen()) return;
      const chunk = targets.slice(at, at + LINK_CHUNK);
      const rows = pass.rows();
      const epoch = memory.sendBulk(chunk);
      // The names each card has waiting when the chunk is sent; the first call's `skip` is built
      // from them at the moment it is sent, so an Edit pressed meanwhile is held back.
      const waitingKeys = new Map<string, Set<string>>();
      for (const id of chunk) {
        const waiting = rows.get(id)?.pendingPlayerNames ?? [];
        if (waiting.length > 0) waitingKeys.set(id, new Set(waiting.map((n) => normalizeEntityName(n.trim()))));
      }
      // Today's link call, fed its `unvisited` until none is left. Only the very first call keeps
      // production's args; every later one (another round, the call after a set pick) carries all
      // the names held back on the card, so a name taken back with Edit meanwhile is never relinked.
      const linkRounds = async (ids: readonly string[], first: boolean) => {
        let todo = ids.filter((id) => waitingKeys.has(id));
        for (let round = 0; todo.length > 0 && round <= chunk.length; round += 1) {
          const result = await pass.link(
            todo.map((id) => {
              const skip =
                first && round === 0
                  ? memory.heldBackNames(id, "player").filter((n) => (waitingKeys.get(id) as Set<string>).has(normalizeEntityName(n.trim())))
                  : memory.heldBackForLaterCalls(id);
              return { cardId: id as Id<"cardChecklist">, ...(skip.length > 0 ? { skip } : {}) };
            }),
          );
          say(result?.linked);
          const left = new Set<string>(result?.unvisited ?? []);
          todo = todo.filter((id) => left.has(id));
        }
      };
      try {
        await linkRounds(chunk, true);
      } catch {
        // Not a claim: the names simply stay waiting.
      }
      if (!memory.isOpen()) {
        memory.finishBulk(chunk, epoch);
        return;
      }
      // The cards say what is still waiting once the link's writes have reached the client:
      // tell the store they may have changed, then read them after the tick (as production does).
      memory.refresh();
      await nextTick();
      // NEO-862: of those, the cards holding a name the set may already have answered. The rest are
      // released and their lookups queued now; a scan of the set never holds them.
      const after = pass.rows();
      const linkedNow = linkedPlayersByKey(after);
      const picks = pass.linkSetPicks
        ? chunk.flatMap((id) => {
            const names = memory.claimSetPickNames(id, after.get(id)?.pendingPlayerNames ?? [], linkedNow);
            return names.length > 0 ? [{ cardId: id as Id<"cardChecklist">, names }] : [];
          })
        : [];
      const asking = picks.map((c) => c.cardId as string);
      if (picks.length > 0) {
        // Started now, whoever is in front of it: the claims and the holds below are released in
        // its `finally`, whatever happens to the walk or the call.
        const scan = async () => {
          try {
            let answer: Awaited<ReturnType<LinkSetPicks>> | null = null;
            if (memory.isOpen()) {
              try {
                answer = (await pass.linkSetPicks?.({ leafId: pass.leafId, cards: picks })) ?? null;
              } catch {
                // Not a claim: the names stay waiting.
              }
              say(answer?.linked);
              // An action resolves before the client has seen its writes, a mutation after: today's
              // call once more holds the cards until the linked rows are on screen.
              if (answer?.wrote) {
                try {
                  await linkRounds(asking, false);
                } catch {
                  // Not a claim: the names simply stay waiting.
                }
              }
            }
          } finally {
            // Only now, after the trailing link has settled, do the claims and the holds go.
            for (const c of picks) memory.settleSetPick(c.cardId, c.names);
            memory.finishBulk(asking, epoch);
          }
          if (!memory.isOpen()) return;
          await nextTick();
          await queueLookups(asking);
        };
        scans = scans.then(scan).catch(() => {});
      }
      const free = chunk.filter((id) => !asking.includes(id));
      memory.finishBulk(free, epoch);
      if (!(await queueLookups(free))) return;
    }
  } finally {
    await scans;
  }
}

// ── the server's memory ──

/**
 * The open pass's memory on the server (`tidyOpenPass.runLeaf`): the same facts, the
 * same claims, the same lookup-row keys as `WalkMemory`, with nothing that exists only
 * because a person is looking at a card: no holds on the next-card pick, no Edit
 * hold-backs, no open card (so every "Linked X to Y." note is kept for the summary).
 * Nothing here is stored; it lives for one pass.
 */
export class ServerPassMemory implements PassMemory {
  private rowIds = new Map<string, Id<"tidyLookups">>();
  private gateItems = new Map<string, GateItem>();
  private setPickKeys = new Set<string>();
  private setPickClaims = new Set<string>();
  private cardLeaves = new Map<string, Id<"selectorOptions">>();
  private notes: string[] = [];
  private writeEpoch = 0;

  constructor(private readonly leafId: Id<"selectorOptions">) {}

  /** Keep what the leaf's facts say (`takeFacts` on the web). */
  takeFacts(facts: PassFacts): void {
    takeFactsInto(facts, this.gateItems, this.setPickKeys);
  }
  /** The names the pass linked, one sentence per card, in the order they were said. */
  linkNotes(): readonly string[] {
    return this.notes;
  }
  /** The lookup rows the pass queued or found queued. */
  queuedRows(): number {
    return this.rowIds.size;
  }
  /** The leaf a card's lookup rows are keyed by: its own `selectorOptionId`, else the leaf's. */
  leafFor(cardId: string): Id<"selectorOptions"> {
    return this.cardLeaves.get(cardId) ?? this.leafId;
  }

  isOpen(): boolean {
    return true;
  }
  openCardId(): string | null {
    return null;
  }
  addLinkNote(_cardId: string, message: string): void {
    this.notes.push(message);
  }
  noteCardLeaf(cardId: string, leafId: Id<"selectorOptions"> | undefined): void {
    if (leafId && leafId !== this.leafId) this.cardLeaves.set(cardId, leafId);
  }
  hasRow(leafId: string, item: NameItem): boolean {
    return this.rowIds.has(lookupRowKey(leafId, item.kind, item.name, item.sportId));
  }
  noteRowIds(
    leafId: Id<"selectorOptions">,
    items: readonly NameItem[],
    ids: ReadonlyArray<Id<"tidyLookups"> | null> | undefined | null,
  ): void {
    noteRowIdsInto(this.rowIds, leafId, items, ids);
  }
  queueBulk(): void {}
  sendBulk(): number {
    return this.writeEpoch;
  }
  finishBulk(): void {}
  refresh(): void {}
  heldBackNames(): string[] {
    return [];
  }
  heldBackForLaterCalls(): string[] {
    return [];
  }
  claimSetPickNames(
    cardId: string,
    names: readonly string[],
    linked: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ): string[] {
    return claimSetPickNamesFrom(
      { heldBackNames: [], setPickKeys: this.setPickKeys, setPickClaims: this.setPickClaims },
      cardId,
      names,
      linked,
    );
  }
  settleSetPick(cardId: string, names: readonly string[]): void {
    releaseSetPickClaims(this.setPickClaims, cardId, names);
  }
  private gateItemFor(kind: "player" | "team", name: string): GateItem | undefined {
    return this.gateItems.get(nameKeyOf(kind, name));
  }
  defaultSportFor(
    kind: "player" | "team",
    name: string,
    setSportId: Id<"selectorOptions"> | undefined,
  ): Id<"selectorOptions"> | undefined {
    return defaultSportFrom(this.gateItemFor(kind, name), setSportId);
  }
  withHoldFacts(cardId: string, item: NameItem): NameItem {
    return withHoldFactsFrom((kind, name) => this.gateItemFor(kind, name), cardId, item);
  }
}
