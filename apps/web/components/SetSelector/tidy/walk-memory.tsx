import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { normalizeEntityName } from "@/lib/entities/normalize-name";
import { MAX_CARD_PLAYERS } from "../../../convex/features/cardAttention";

/**
 * NEO-656 — what the Tidy Up walk keeps IN MEMORY, for the sitting.
 *
 * The card is the only record of its names: nothing here is stored, in
 * Convex, in `sessionStorage` or in `localStorage`. It is one object per open
 * walk (the Maps live on it, not in React state), and the walk dies with it.
 *
 *  - **Leaf facts** (`selectorOptions.tidyLeafFacts`, asked once when the walk
 *    opens): per pending name, the set-history picks, the obvious candidate
 *    (the preselect) and the team rows the name reached. Missing data is not a
 *    claim: a facts call that failed holds nothing back.
 *  - **Name lookups** (NEO-694, `tidyLookups`): every pending name of the leaf
 *    is queued when the walk opens (`enqueue`, after the open's link pass), the
 *    open card's rows are run at once (`runNow`), and a tile reads one name with
 *    a live query (`nameLookup`). The walk holds only which rows it asked for.
 *  - **Open pass** (NEO-694): when the walk opens it runs the auto-link over
 *    every pink card (`tidyCards.linkOnOpenCards`, 50 at a time), queues the
 *    names still pending. Cards whose names all link fall out of the walk. `pickHold` is what keeps the next-card pick off a card that
 *    is being resolved right now.
 *  - **A name the set already answered** (NEO-862): a hint, not a claim. Today's
 *    link call goes first, exactly as before. For a name that call left waiting,
 *    when the leaf's facts name it (`setPickNames`) or the leaf's rows link it to
 *    exactly one player, the walk then asks `tidyCards.linkSetPicks`, naming the
 *    names it may touch; the server scans the set and proves the pick. If that
 *    wrote anything, today's link call follows once more (a mutation resolves
 *    only after the client has seen its writes, an action does not), and only
 *    then is the card released. No hint, no extra call. A card and name are sent
 *    by one caller at a time (an in-flight claim, held until the trailing link has
 *    settled); nothing is remembered about a name the server declined.
 *  - **What the operator answered while a card is open**: "Not a player" (so
 *    Edit can take it back), a team link (so "Apply to all" knows what to
 *    copy) and a Sources pick (so "Using", Change and Apply-to-same still
 *    work once the card no longer carries the disagreement). Dropped when the
 *    walk leaves the card.
 */

type LookupResult = FunctionReturnType<typeof api.tidyLookups.nameLookup>;
type NameItem = {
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

/**
 * The longest name `tidyLookups.enqueue` takes (it throws for the whole call
 * above it). Hand copy of `tidyNames.MAX_TIDY_NAME_LENGTH`; keep in step. A
 * client cannot import that module (its server graph would ride in the bundle).
 */
const ENQUEUE_NAME_MAX = 120;
/** Cards one `linkOnOpenCards` call takes (the server's bound). */
const LINK_CHUNK = 50;
/** Names one `enqueue` call takes (`tidyLookups.TIDY_LOOKUP_ENQUEUE_MAX`). */
const ENQUEUE_CHUNK = 200;
/** Of those, the ones carrying a card (`tidyLookups.TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX`). */
const ENQUEUE_CARD_ITEMS_CHUNK = 50;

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

/** What a name's lookup said. `pending` is "asked, not back yet" (and "held for the facts"). */
export type NameLookup = {
  status: "pending" | "ready" | "error";
  enrichment?: NonNullable<LookupResult["enrichment"]>;
  /** `pending` because there is no row at all (it expired or was reaped), not because it is queued. */
  missing?: true;
};

export type LeafFacts = FunctionReturnType<typeof api.selectorOptions.tidyLeafFacts>;
/** What `tidyCards.linkSetPicks` answers: the lone matches it linked, each with its card. */
export type SetPickNotes = ReadonlyArray<{ cardId: string; printed: string; player: string }>;
type LinkSetPicks = (args: {
  leafId: Id<"selectorOptions">;
  cards: Array<{ cardId: Id<"cardChecklist">; names: string[] }>;
}) => Promise<{ linked: SetPickNotes; wrote: boolean } | undefined | null>;
export type GateItem = LeafFacts["gateItems"][number];
type FactsState = "idle" | "loading" | "ready" | "failed";

/** An answer given on the open card that the card itself no longer shows. */
export type OpenAnswer =
  | { kind: "notEntity"; printed: string }
  | { kind: "linkTeam"; printed: string; teamId: Id<"teams"> };

/** One source disagreement the operator settled on the open card. */
export type KeptPick = {
  field: "players" | "teams";
  /** What the sources said (the entry the card used to carry). */
  values: ReadonlyArray<{ value: readonly string[]; sources: readonly string[] }>;
  /** What the operator picked. */
  picked: readonly string[];
  typed: boolean;
};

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

/**
 * NEO-681: how long a settle that linked something keeps the Team "Apply to all"
 * held after its action resolves, if the card list never shows the result.
 */
export const SETTLE_GRACE_MS = 1500;

/** Why the next-card pick waits on a card (`pickHold`). */
export type CardHold = "linking" | "resolving" | "check";

/**
 * NEO-694: an Apply to all keeps the cards it is resolving out of the next-card
 * pick: until their live row changes, or this long after the call resolves.
 * The call itself is held no longer than `RESOLVE_HOLD_MAX_MS`.
 */
export const RESOLVE_HOLD_MAX_MS = 20000;

/** A skeleton that has stood this long gives way to the card (an Apply to all keeps its own, longer cap). */
export const SKELETON_MAX_MS = 5000;

type ResolveHold = {
  /** Card id -> what its row looked like when the call started. */
  ids: Map<string, string | undefined>;
  timer: ReturnType<typeof setTimeout> | undefined;
  max: ReturnType<typeof setTimeout> | undefined;
};

/** A row's content, for "has its live row changed". Not an identity: every query result is a fresh object. */
function fingerprint(row: unknown): string | undefined {
  return row === undefined ? undefined : JSON.stringify(row);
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

type SettleHold = { baseline: number | undefined; timer: ReturnType<typeof setTimeout> | undefined };

export class WalkMemory {
  /** The checklist the walk is on, and the leaf a guest card was printed in (its own `selectorOptionId`). */
  private leafId: Id<"selectorOptions"> | undefined;
  private cardLeaves = new Map<string, Id<"selectorOptions">>();
  /** `leaf|kind|key|sport` -> the `tidyLookups` row the walk queued for it. */
  private rowIds = new Map<string, Id<"tidyLookups">>();
  /** Rows `runNow` was asked about this sitting: once per row. */
  private ran = new Set<string>();
  private answers = new Map<string, OpenAnswer>();
  /**
   * NEO-680: `cardId|kind|key` -> printed spelling, for each linked name the
   * operator took back with Edit. The walk links a waiting name by itself when
   * it opens a card; these are sent along so it never links one of them again
   * in this sitting. Kept past `leaveCard` (a card opened again is still this
   * sitting); in memory only, nothing stored.
   */
  private heldBack = new Map<string, string>();
  /**
   * NEO-680: the cards whose link-on-open call is in flight. A waiting Player
   * row holds ("Checking for players by that name…") until it settles, so no
   * answer can be given a moment before the name links by itself.
   */
  private linkingOnOpen = new Set<string>();
  /**
   * The link-on-open calls out per card (Skip then Back opens a card again while the
   * first open's calls are still in flight). The card stays held while any is out.
   */
  private linkClaims = new Map<string, number>();
  /**
   * NEO-694: the open pass's auto-link, per card: "queued" (its chunk has not
   * been sent), "inflight" (its chunk is out), "done". A card that is "inflight"
   * is being linked right now, so the next-card pick waits for it.
   */
  private bulk = new Map<string, "queued" | "inflight" | "done">();
  /** The walk's writes so far; a card checked at an older count is checked again before it is shown. */
  private writeEpoch = 0;
  /** `cardId` -> the write count it was last checked at (the open pass or the card's own link on open). */
  private checked = new Map<string, number>();
  /** "Linked X to Y." said for a card that was linked before it was open, held until it opens. */
  private linkNotes = new Map<string, string>();
  /** The card on screen, for the open pass's announcement. */
  private openCard: string | null = null;
  private opened = true;
  private pipelineStarted = false;
  /** Apply-to-all calls in flight (and their grace): the cards they are resolving. */
  private resolvers = new Set<ResolveHold>();
  /** The walk's live rows, for "its live row changed" (`noteRows`). */
  private liveRows: ReadonlyMap<string, unknown> = new Map();
  /**
   * NEO-681: settles in flight (`settleTeamNames`, started by a team made or an
   * alias saved in the walk). While one runs the Team tile offers no "Apply to
   * all": the settle is linking those cards, and the card list has not caught up.
   */
  private settling = 0;
  /** Settles that resolved having linked something, held until the card list shows it. */
  private holds = new Set<SettleHold>();
  /** The last count the card list reported; undefined until something reports it. */
  private teamNamesWaiting: number | undefined;
  private picks = new Map<string, KeptPick>();
  /** `cardId|playerId` for each player made on an open card (NEO-657's prefilled stint). */
  private madePlayers = new Set<string>();
  /**
   * `cardId|playerId|teamId` for each career gap whose stint form the operator
   * emptied (Clear, or by hand): the card keeps its team and the player's career
   * gets no stint for it. Kept past `leaveCard`, so Back to the card in this
   * sitting still reads it; in memory only, never stored.
   */
  private clearedGaps = new Set<string>();
  private gateItems = new Map<string, GateItem>();
  /**
   * NEO-862: the keys of the pending player names the leaf's facts say the set
   * has already linked to exactly one player (`tidyLeafFacts.setPickNames`). A
   * HINT that a scan of the set is worth asking for (`linkSetPicks`), nothing
   * more: the server proves every pick again. In memory only.
   */
  private setPickKeys = new Set<string>();
  /**
   * NEO-862: the `cardId|nameKey` a set-pick call is in flight for (one caller at a time),
   * released only once the trailing link has settled (`settleSetPick`).
   */
  private setPickClaims = new Set<string>();
  private focusOwed: string | null = null;
  private factsState: FactsState = "idle";
  /** The walk's own facts call (this leaf), kept so a re-opened name can ask again. */
  private runFacts: (() => Promise<LeafFacts>) | null = null;
  /** Re-opened names whose facts are on their way: lookups wait for them like for the first ask. */
  private refreshing = 0;
  private version = 0;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getVersion = (): number => this.version;
  private bump() {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  // ── settle in flight ─────────────────────────────────────────────────────
  beginSettle(): void {
    this.settling += 1;
    this.bump();
  }
  /**
   * Called when the settle action resolves. Convex does not promise the query
   * updates its mutations caused reach the client before the action's promise
   * resolves, so a settle that linked something keeps its hold until the walk's
   * card list shows it (`noteTeamNamesWaiting` sees fewer waiting team names than
   * when the action resolved) or `SETTLE_GRACE_MS` passes. A settle that linked
   * nothing, or failed, releases at once.
   */
  endSettle(linked = 0): void {
    if (this.settling === 0) return;
    if (linked <= 0) {
      this.releaseSettle();
      return;
    }
    const hold: SettleHold = { baseline: this.teamNamesWaiting, timer: undefined };
    hold.timer = setTimeout(() => this.dropHold(hold), SETTLE_GRACE_MS);
    this.holds.add(hold);
  }
  /**
   * The live card list's count of team names still waiting (`pendingTeamNames`,
   * summed over the leaf), reported by whatever shows the list. A drop below what
   * it was when a settle resolved is that settle reaching the client.
   */
  noteTeamNamesWaiting(count: number): void {
    this.teamNamesWaiting = count;
    for (const hold of [...this.holds]) {
      if (hold.baseline === undefined) hold.baseline = count;
      else if (count < hold.baseline) this.dropHold(hold);
    }
  }
  private dropHold(hold: SettleHold): void {
    if (!this.holds.delete(hold)) return;
    clearTimeout(hold.timer);
    this.releaseSettle();
  }
  private releaseSettle(): void {
    if (this.settling === 0) return;
    this.settling -= 1;
    this.bump();
  }
  isSettling(): boolean {
    return this.settling > 0;
  }

  // ── link on open ─────────────────────────────────────────────────────────
  beginLinkOnOpen(cardId: string): void {
    this.linkClaims.set(cardId, (this.linkClaims.get(cardId) ?? 0) + 1);
    if (this.linkingOnOpen.has(cardId)) return;
    this.linkingOnOpen.add(cardId);
    this.bump();
  }
  /**
   * The same hold, taken while the walk renders a card it is about to ask
   * about: the card's rows render later in that pass, so their first committed
   * DOM is already held (an effect would only hold them a frame later). It
   * only adds to the set, never notifies, and the call's effect (or its
   * settling) is what releases it.
   */
  holdForLinkOnOpen(cardId: string): void {
    if (this.linkOpenedCard !== cardId) this.linkingOnOpen.add(cardId);
  }
  /** The card the walk last asked link-on-open about (null when none is open). */
  private linkOpenedCard: string | null = null;
  linkOnOpenCard(): string | null {
    return this.linkOpenedCard;
  }
  setLinkOnOpenCard(cardId: string | null): void {
    this.linkOpenedCard = cardId;
  }
  /**
   * Called when a call (`beginLinkOnOpen`) settles, whatever the outcome: a failure releases
   * its claim. The card stays held while another claim for it is out.
   */
  endLinkOnOpen(cardId: string): void {
    const left = (this.linkClaims.get(cardId) ?? 0) - 1;
    if (left > 0) {
      this.linkClaims.set(cardId, left);
      return;
    }
    this.linkClaims.delete(cardId);
    if (this.linkingOnOpen.delete(cardId)) this.bump();
  }
  /** A card the walk held at render and then needs no call for: released unless a claim is out. */
  releaseLinkHold(cardId: string): void {
    if (this.linkClaims.has(cardId)) return;
    if (this.linkingOnOpen.delete(cardId)) this.bump();
  }
  /** The walk's rows may have changed under a caller about to read them: whoever reads re-reads. */
  refresh(): void {
    this.bump();
  }
  isLinkingOnOpen(cardId: string): boolean {
    return this.linkingOnOpen.has(cardId) || this.bulk.get(cardId) === "inflight";
  }

  // ── leaf facts ────────────────────────────────────────────────────────────
  /** Keep what a facts answer says: the name facts, and the names the set has a pick for. */
  private takeFacts(facts: LeafFacts): void {
    for (const item of facts.gateItems) this.gateItems.set(nameKeyOf(item.kind, item.name), item);
    for (const name of facts.setPickNames ?? []) {
      const key = normalizeEntityName(name.trim());
      if (key) this.setPickKeys.add(key);
    }
  }
  /**
   * The names still waiting on `cardId`, read from the walk's live row (undefined when the
   * memory has no row for it), so a name a call just linked is never taken for waiting.
   */
  waitingPlayerNames(cardId: string): readonly string[] | undefined {
    const row = this.liveRows.get(cardId) as { pendingPlayerNames?: readonly string[] } | undefined;
    return row ? (row.pendingPlayerNames ?? []) : undefined;
  }
  /** The checklist the walk is on (null before it says). */
  currentLeaf(): Id<"selectorOptions"> | null {
    return this.leafId ?? null;
  }
  /**
   * NEO-862: of the names still waiting on `cardId`, those worth asking `linkSetPicks`
   * about right now, claimed for the caller (give them back with `settleSetPick`). A name
   * qualifies when the leaf's facts name it (`setPickNames`) or the leaf's rows link it to
   * exactly one player (`linked`: `linkedPlayersByKey`), the leaf's rows do not link it to
   * two or more (the server would only decline it, after a scan), it is not one the
   * operator took back with Edit, and no other call has it in flight. Only a hint: it
   * decides whether a scan is worth the reads, never what is linked.
   */
  claimSetPickNames(
    cardId: string,
    names: readonly string[],
    linked: ReadonlyMap<string, ReadonlySet<string>> = linkedPlayersByKey(this.liveRows),
  ): string[] {
    const heldBack = new Set(
      this.heldBackNames(cardId, "player").map((n) => normalizeEntityName(n.trim())),
    );
    const claimed: string[] = [];
    for (const name of names) {
      const key = normalizeEntityName(name.trim());
      if (!key || heldBack.has(key)) continue;
      const players = linked.get(key)?.size ?? 0;
      if (players >= 2) continue;
      if (!this.setPickKeys.has(key) && players !== 1) continue;
      const id = `${cardId}|${key}`;
      if (this.setPickClaims.has(id)) continue;
      this.setPickClaims.add(id);
      claimed.push(name);
    }
    return claimed;
  }
  /**
   * The calls for `names` (from `claimSetPickNames`) are over, the trailing link
   * included: the claims are released, and whoever reads the store re-reads.
   */
  settleSetPick(cardId: string, names: readonly string[]): void {
    let released = false;
    for (const name of names) {
      if (this.setPickClaims.delete(`${cardId}|${normalizeEntityName(name.trim())}`)) released = true;
    }
    if (released) this.bump();
  }
  /**
   * The names of `cardId` held back from linking, for a link call sent after the first one
   * of a card's open: the operator may have taken a name back with Edit since the walk read
   * the card. At most `MAX_CARD_PLAYERS`, the newest (as `CardNamesEdit` sends them).
   */
  heldBackForLaterCalls(cardId: string): string[] {
    return this.heldBackNames(cardId, "player").slice(-MAX_CARD_PLAYERS);
  }
  /** Asked once per walk: a second call, or one after a failure, does nothing. */
  loadFacts(run: () => Promise<LeafFacts>): void {
    this.runFacts = run;
    if (this.factsState !== "idle") return;
    this.factsState = "loading";
    this.bump();
    run().then(
      (facts) => {
        this.takeFacts(facts);
        this.factsState = "ready";
        this.bump();
      },
      () => {
        // Not a claim: the normal rules go on without it.
        this.factsState = "failed";
        this.bump();
      },
    );
  }
  /** Lookups wait for the facts: the history picks and the preselect ride on the first ask. */
  /** The facts call has answered (or failed): the open pass can run. */
  factsSettled(): boolean {
    return this.factsState === "ready" || this.factsState === "failed";
  }
  factsLoading(): boolean {
    return this.factsState === "loading" || this.refreshing > 0;
  }
  /**
   * Edit on a LINKED name puts it back to waiting. The walk's facts were asked
   * for the names pending when it opened, so a name that was linked then (a
   * set-history link made at commit) has none: its sport and its set-history
   * pick would be gone, and it would be asked in the set's sport as new to NB.
   * So the facts are asked again once the write has re-opened the name, and
   * lookups wait for them (as they do for the first ask). Nothing is stored; a
   * name the facts already hold is not asked about again; a failed call holds
   * nothing back (missing data is not a claim). Resolves to the write's result.
   */
  async reopenName(
    kind: "player" | "team",
    name: string,
    write: () => Promise<boolean>,
  ): Promise<boolean> {
    const run = this.runFacts;
    if (!run || this.gateItemFor(kind, name)) return write();
    this.refreshing += 1;
    this.bump();
    try {
      const ok = await write();
      if (ok) {
        try {
          this.takeFacts(await run());
        } catch {
          // Not a claim: the normal rules go on without it.
        }
      }
      return ok;
    } finally {
      this.refreshing -= 1;
      this.bump();
    }
  }
  /**
   * NEO-706: Edit names writes the card's whole list of names, so every name it
   * leaves waiting is new to the walk: the facts are asked again once the write
   * has landed (as `reopenName` does for one name), and lookups wait for them.
   * A failed call holds nothing back (missing data is not a claim). The write's
   * own throw passes through to the caller untouched.
   */
  async reopenNames<T>(_kind: "player" | "team", write: () => Promise<T>): Promise<T> {
    const run = this.runFacts;
    if (!run) return write();
    this.refreshing += 1;
    this.bump();
    try {
      const result = await write();
      try {
        this.takeFacts(await run());
      } catch {
        // Not a claim: the normal rules go on without it.
      }
      return result;
    } finally {
      this.refreshing -= 1;
      this.bump();
    }
  }
  gateItemFor(kind: "player" | "team", name: string): GateItem | undefined {
    return this.gateItems.get(nameKeyOf(kind, name));
  }
  /** The sport a name is first asked in: the facts' (an auto-linked player's home sport), else the set's. */
  defaultSportFor(
    kind: "player" | "team",
    name: string,
    setSportId: Id<"selectorOptions"> | undefined,
  ): Id<"selectorOptions"> | undefined {
    return this.gateItemFor(kind, name)?.sportId ?? setSportId;
  }

  // ── the walk's place ─────────────────────────────────────────────────────
  setLeaf(leafId: Id<"selectorOptions">): void {
    this.leafId = leafId;
  }
  /** A guest card (printed in another product) is looked up under the leaf it belongs to. */
  noteCardLeaf(cardId: string, leafId: Id<"selectorOptions"> | undefined): void {
    if (leafId && leafId !== this.leafId) this.cardLeaves.set(cardId, leafId);
  }
  /** The walk's leaf and every guest card's own: the leaves whose lookup rows this walk may have queued. */
  leaves(): Array<Id<"selectorOptions">> {
    const out = new Set<Id<"selectorOptions">>(this.cardLeaves.values());
    if (this.leafId) out.add(this.leafId);
    return [...out];
  }
  /** The leaf a card's lookup rows are keyed by: its own `selectorOptionId`, else the walk's. */
  leafFor(cardId: string): Id<"selectorOptions"> | undefined {
    return this.cardLeaves.get(cardId) ?? this.leafId;
  }
  setOpenCard(cardId: string | null): void {
    this.openCard = cardId;
  }
  openCardId(): string | null {
    return this.openCard;
  }
  /** The walk is mounted (a closed walk's open pass stops where it is). */
  open(): void {
    this.opened = true;
  }
  close(): void {
    this.opened = false;
  }
  isOpen(): boolean {
    return this.opened;
  }
  /** The open pass runs once per walk; true to the first caller. */
  startPipeline(): boolean {
    if (this.pipelineStarted) return false;
    this.pipelineStarted = true;
    return true;
  }

  // ── lookups (NEO-694: queued rows, read with `nameLookup`) ───────────────
  private rowKey(leafId: string, kind: "player" | "team", name: string, sportId: string): string {
    return `${leafId}|${nameKeyOf(kind, name)}|${sportId}`;
  }
  /** Remember the rows an `enqueue` answered for these items (ids come back in item order). */
  noteRowIds(
    leafId: Id<"selectorOptions">,
    items: readonly NameItem[],
    ids: ReadonlyArray<Id<"tidyLookups"> | null> | undefined | null,
  ): void {
    if (!ids) return;
    items.forEach((item, at) => {
      const id = ids[at];
      if (id) this.rowIds.set(this.rowKey(leafId, item.kind, item.name, item.sportId), id);
    });
  }
  /** `item` with the card and facts the server reads the hold rule from (players only; a team is never held). */
  withHoldFacts(cardId: string, item: NameItem): NameItem {
    if (item.kind !== "player") return item;
    const facts = this.gateItemFor("player", item.name);
    return {
      ...item,
      cardId: cardId as Id<"cardChecklist">,
      ...((facts?.historyPlayerIds?.length ?? 0) > 0 ? { historyPlayerIds: [...facts!.historyPlayerIds!] } : {}),
      ...(facts?.preselect ? { preselect: facts.preselect } : {}),
    };
  }
  hasRow(leafId: string, item: NameItem): boolean {
    return this.rowIds.has(this.rowKey(leafId, item.kind, item.name, item.sportId));
  }
  /**
   * The row for a name, queueing it when the open pass has not (a Sport chip, a card that joined late).
   * `held` (the default) sends the card's facts, so the server may hold the name back: it makes no
   * row for a name the hold rule holds (`undefined` here). "Add anyway" and "Try again" send none.
   */
  private async rowFor(
    cardId: string,
    item: NameItem,
    io: Pick<LookupIo, "enqueue">,
    held = true,
  ): Promise<Id<"tidyLookups"> | undefined> {
    const leafId = this.leafFor(cardId);
    if (!leafId) return undefined;
    const key = this.rowKey(leafId, item.kind, item.name, item.sportId);
    const known = this.rowIds.get(key);
    if (known) return known;
    const queued = held ? this.withHoldFacts(cardId, item) : item;
    const ids = await io.enqueue({ leafId, items: [queued] });
    this.noteRowIds(leafId, [queued], ids);
    return this.rowIds.get(key);
  }
  /**
   * The open card's row is run at once, rather than waiting its turn in the
   * pool: once per row per sitting, while its lookup reads "pending". A row that
   * cannot be queued or run is left to the pool; the tile offers Try again on an error.
   *
   * `missing`: the server has no row for the name (it expired), so the row id
   * and the "already ran" mark held for it are dropped and the name is queued
   * again, which makes a fresh row with a fresh expiry.
   */
  async ensureRun(cardId: string, item: NameItem, io: LookupIo, missing = false): Promise<void> {
    const leafId = this.leafFor(cardId);
    if (!leafId) return;
    const key = this.rowKey(leafId, item.kind, item.name, item.sportId);
    if (missing) {
      this.rowIds.delete(key);
      this.ran.delete(key);
    }
    if (this.ran.has(key)) return;
    this.ran.add(key);
    try {
      const rowId = await this.rowFor(cardId, item, io);
      if (rowId) await io.runNow({ rowId });
    } catch {
      // Left to the pool.
    }
  }
  /**
   * "Try again" and "Add anyway": the row goes back to queued and runs now.
   * `queued` is called once the row is queued again (or could not be), before the
   * lookup runs, so a caller can start reading the row's real answer.
   * `anyway` ("Add anyway"): the name is queued without the card's facts, so nothing holds it back.
   */
  async retryLookup(
    cardId: string,
    item: NameItem,
    io: LookupIo,
    queued?: () => void,
    anyway = false,
  ): Promise<void> {
    let told = false;
    const tell = () => {
      if (told) return;
      told = true;
      queued?.();
    };
    try {
      const leafId = this.leafFor(cardId);
      if (!leafId) return;
      const rowId = await this.rowFor(cardId, item, io, !anyway);
      if (!rowId) return;
      this.ran.add(this.rowKey(leafId, item.kind, item.name, item.sportId));
      await io.retry({ rowId });
      tell();
      await io.runNow({ rowId });
    } catch {
      // The row's own answer says whether it took.
    } finally {
      tell();
    }
  }
  /** The walk closed (or ended) and told the server to forget its rows: nothing it queued is known any more. */
  forgetRows(): void {
    this.rowIds.clear();
    this.ran.clear();
  }

  // ── the open pass: link state, writes, holds on the next-card pick ───────
  /** A write the walk made (an answer, an Apply to all, a saved stint): cards are checked again before they are shown. */
  noteWrite(): void {
    this.writeEpoch += 1;
  }
  queueBulk(cardIds: readonly string[]): void {
    for (const id of cardIds) if (!this.bulk.has(id)) this.bulk.set(id, "queued");
    this.bump();
  }
  sendBulk(cardIds: readonly string[]): number {
    for (const id of cardIds) this.bulk.set(id, "inflight");
    this.bump();
    return this.writeEpoch;
  }
  finishBulk(cardIds: readonly string[], epoch: number): void {
    for (const id of cardIds) {
      this.bulk.set(id, "done");
      const was = this.checked.get(id);
      if (was === undefined || was < epoch) this.checked.set(id, epoch);
    }
    this.bump();
  }
  /** Every card's link pass is over (or was never started): nothing in `bulk` is queued or in flight. */
  addLinkNote(cardId: string, message: string): void {
    const now = this.linkNotes.get(cardId);
    this.linkNotes.set(cardId, now ? `${now} ${message}` : message);
  }
  takeLinkNote(cardId: string): string | undefined {
    const note = this.linkNotes.get(cardId);
    this.linkNotes.delete(cardId);
    return note;
  }
  /** The card's waiting names have been looked at since the walk's last write. */
  isCheckedSinceWrite(cardId: string): boolean {
    const at = this.checked.get(cardId);
    return at !== undefined && at >= this.writeEpoch;
  }
  /**
   * The card's own link-on-open call (`useLinkOnOpen`) has answered, whatever the
   * outcome (missing data is not a claim): its waiting names were looked at at
   * write count `epoch`, so the card is no longer held for a check.
   */
  markChecked(cardId: string, epoch: number): void {
    const was = this.checked.get(cardId);
    if (was === undefined || was < epoch) this.checked.set(cardId, epoch);
    this.bump();
  }
  /** The walk's write count now (see `markChecked`). */
  writes(): number {
    return this.writeEpoch;
  }

  /**
   * Why the pick must not land on this card yet, if it must not: an Apply to all
   * is resolving it ("resolving"), the open pass's link is in flight on it
   * ("linking"), or it has waiting player names nobody has checked since the
   * walk's last write ("check": its own link on open settles it).
   */
  pickHold(cardId: string, waitingPlayerNames: number): CardHold | null {
    for (const hold of this.resolvers) if (hold.ids.has(cardId)) return "resolving";
    if (this.bulk.get(cardId) === "inflight") return "linking";
    if (waitingPlayerNames > 0 && !this.isCheckedSinceWrite(cardId)) return "check";
    return null;
  }

  /**
   * An Apply to all is about to resolve these cards (`ids`, or every card the
   * walk knows). The pick holds off them until their live row changes, or until
   * `SETTLE_GRACE_MS` after the call resolves (nothing changed), or
   * `RESOLVE_HOLD_MAX_MS` whatever happens. Returns the call's end.
   */
  beginResolving(ids: readonly string[] | "all"): () => void {
    const list = ids === "all" ? [...this.liveRows.keys()] : ids;
    const hold: ResolveHold = {
      ids: new Map(list.map((id) => [id, fingerprint(this.liveRows.get(id))])),
      timer: undefined,
      max: undefined,
    };
    this.resolvers.add(hold);
    hold.max = setTimeout(() => this.dropResolver(hold), RESOLVE_HOLD_MAX_MS);
    this.bump();
    return () => {
      if (!this.resolvers.has(hold)) return;
      hold.timer = setTimeout(() => this.dropResolver(hold), SETTLE_GRACE_MS);
    };
  }
  private dropResolver(hold: ResolveHold): void {
    if (!this.resolvers.delete(hold)) return;
    clearTimeout(hold.timer);
    clearTimeout(hold.max);
    this.bump();
  }
  /** The walk's live rows: a held card whose row has changed is released. */
  noteRows(rows: ReadonlyMap<string, unknown>): void {
    this.liveRows = rows;
    let released = false;
    for (const hold of [...this.resolvers]) {
      for (const [id, before] of hold.ids) {
        if (before !== undefined && fingerprint(rows.get(id)) !== before) {
          hold.ids.delete(id);
          released = true;
        }
      }
      if (hold.ids.size === 0) this.dropResolver(hold);
    }
    // A card released from a hold that still holds others: whoever waits on it re-reads.
    if (released) this.bump();
  }

  // ── answers given on the open card ────────────────────────────────────────
  rememberAnswer(cardId: string, kind: "player" | "team", printed: string, answer: OpenAnswer): void {
    this.answers.set(`${cardId}|${nameKeyOf(kind, printed)}`, answer);
    this.bump();
  }
  forgetAnswer(cardId: string, kind: "player" | "team", printed: string): void {
    if (this.answers.delete(`${cardId}|${nameKeyOf(kind, printed)}`)) this.bump();
  }
  /** Every answer given on this card for `kind`: its names were rewritten, so they answer nothing now. */
  forgetAnswersOn(cardId: string, kind: "player" | "team"): void {
    const prefix = `${cardId}|${kind}|`;
    let any = false;
    for (const key of [...this.answers.keys()]) {
      if (key.startsWith(prefix)) {
        this.answers.delete(key);
        any = true;
      }
    }
    if (any) this.bump();
  }
  /** Edit on a linked player name: it is not linked by itself again this sitting. */
  holdBackFromLink(cardId: string, kind: "player" | "team", printed: string): void {
    this.heldBack.set(`${cardId}|${nameKeyOf(kind, printed)}`, printed);
  }
  /** The names (as printed) of `cardId` held back from linking. */
  heldBackNames(cardId: string, kind: "player" | "team"): string[] {
    const prefix = `${cardId}|${kind}|`;
    return [...this.heldBack.entries()].filter(([key]) => key.startsWith(prefix)).map(([, name]) => name);
  }
  /**
   * NEO-737: the operator has given an answer, kept a source pick or taken a linked name
   * back on this card, this sitting. Any of the walk's per-card records counts; the walk
   * never steps off a card that has one.
   */
  hasOperatorWork(cardId: string): boolean {
    const prefix = `${cardId}|`;
    for (const key of this.answers.keys()) if (key.startsWith(prefix)) return true;
    for (const key of this.picks.keys()) if (key.startsWith(prefix)) return true;
    for (const key of this.heldBack.keys()) if (key.startsWith(prefix)) return true;
    return false;
  }
  /** What was answered on this card, in the order it was answered. */
  answersOn(cardId: string, kind: "player" | "team"): OpenAnswer[] {
    const prefix = `${cardId}|${kind}|`;
    return [...this.answers.entries()].filter(([key]) => key.startsWith(prefix)).map(([, a]) => a);
  }

  // ── a player made on the open card ────────────────────────────────────────
  /** "Add as new player" made this player on this card; the Career tile opens its stint prefilled. */
  rememberMadePlayer(cardId: string, playerId: string): void {
    this.madePlayers.add(`${cardId}|${playerId}`);
    this.bump();
  }
  madeOnCard(cardId: string, playerId: string): boolean {
    return this.madePlayers.has(`${cardId}|${playerId}`);
  }

  // ── a career gap the operator cleared ─────────────────────────────────────
  /**
   * The gap's stint form was emptied (Clear, or by hand): Save & next adds no
   * stint for that (player, team), and the form does not open by itself. False
   * forgets it: the form holds something again, or "Add to career" was pressed.
   */
  setGapCleared(cardId: string, playerId: string, teamId: string, cleared: boolean): void {
    const key = `${cardId}|${playerId}|${teamId}`;
    if (cleared === this.clearedGaps.has(key)) return;
    if (cleared) this.clearedGaps.add(key);
    else this.clearedGaps.delete(key);
    this.bump();
  }
  gapCleared(cardId: string, playerId: string, teamId: string): boolean {
    return this.clearedGaps.has(`${cardId}|${playerId}|${teamId}`);
  }

  // ── a Sources pick ────────────────────────────────────────────────────────
  keepPick(cardId: string, pick: KeptPick): void {
    this.picks.set(`${cardId}|${pick.field}`, pick);
    this.bump();
  }
  pickFor(cardId: string, field: "players" | "teams"): KeptPick | undefined {
    return this.picks.get(`${cardId}|${field}`);
  }
  dropPick(cardId: string, field: "players" | "teams"): void {
    if (this.picks.delete(`${cardId}|${field}`)) this.bump();
  }

  // ── focus owed to a re-opened name ────────────────────────────────────────
  /**
   * Edit on a ruled-out name puts the name back to waiting; the row that
   * re-opens takes focus on its first control (`useReopenedFocus`). The ruled-out
   * row is gone by then, so the owing is held here, not in the row.
   */
  oweFocus(cardId: string, kind: "player" | "team", printed: string): void {
    this.focusOwed = `${cardId}|${nameKeyOf(kind, printed)}`;
  }
  /** True once, to the row that is owed focus. */
  takeFocusOwed(cardId: string, kind: "player" | "team", printed: string): boolean {
    const key = `${cardId}|${nameKeyOf(kind, printed)}`;
    if (this.focusOwed !== key) return false;
    this.focusOwed = null;
    return true;
  }

  /** The walk has left this card: what it held for it goes. Lookups stay for the sitting. */
  leaveCard(cardId: string): void {
    let changed = false;
    for (const key of [...this.answers.keys()]) {
      if (key.startsWith(`${cardId}|`)) changed = this.answers.delete(key) || changed;
    }
    for (const key of [...this.picks.keys()]) {
      if (key.startsWith(`${cardId}|`)) changed = this.picks.delete(key) || changed;
    }
    for (const key of [...this.madePlayers]) {
      if (key.startsWith(`${cardId}|`)) changed = this.madePlayers.delete(key) || changed;
    }
    if (changed) this.bump();
  }
}

const WalkMemoryContext = createContext<WalkMemory | null>(null);
export const WalkMemoryProvider = WalkMemoryContext.Provider;

/** One memory for the open walk. */
export function useWalkMemoryStore(): WalkMemory {
  const [memory] = useState(() => new WalkMemory());
  return memory;
}

/**
 * The walk's memory, re-rendering the caller whenever it changes. A tile
 * rendered alone (no walk) gets a memory of its own, so nothing here needs a
 * provider to run.
 */
export function useWalkMemory(): WalkMemory {
  const provided = useContext(WalkMemoryContext);
  const [own] = useState(() => (provided ? null : new WalkMemory()));
  const memory = provided ?? own!;
  useSyncExternalStore(memory.subscribe, memory.getVersion, memory.getVersion);
  return memory;
}

/**
 * The walk asks once, when it opens: what the set's history and the name rules
 * say about the pending names of this leaf. Held in memory (`WalkMemory`).
 */
export function useLeafFacts(memory: WalkMemory, leafId: Id<"selectorOptions">) {
  const tidyLeafFacts = useAction(api.selectorOptions.tidyLeafFacts);
  const ref = useRef(tidyLeafFacts);
  useEffect(() => {
    ref.current = tidyLeafFacts;
  });
  useEffect(() => {
    memory.loadFacts(() => ref.current({ selectorOptionId: leafId }));
  }, [memory, leafId]);
}

/**
 * NEO-680: when the walk opens a card, each player name still waiting on it
 * that exactly one player answers to links by itself (`tidyCards.linkOnOpen`).
 * NEO-694: the open pass already did this for every pink card of the leaf, so
 * this stays for a card pinned by the URL before its chunk has run, and for one
 * whose names were last looked at before a later write.
 * One call per open of a card, however often the card re-renders; the server
 * re-reads the card and does nothing when nothing waits or nothing resolves.
 * The names the operator took back with Edit this sitting go along as `skip`,
 * so an Edit is never undone. A failed call holds nothing back (missing data is
 * not a claim): the names simply stay waiting. While the call is in flight the
 * card's Player rows hold (`memory.isLinkingOnOpen`), and any outcome releases
 * them. NEO-862: after that call, a name it left waiting that the set may have
 * answered goes to `linkSetPicks` (see `WalkMemory.claimSetPickNames`); when that
 * wrote anything the call is made once more before the release, so the linked
 * row is on screen first. When names did link, `onLinked`
 * says so (one sentence for a screen reader) while the walk still sits on that
 * card: the row the operator may be on has just been replaced by its answer.
 */
export function useLinkOnOpen(
  memory: WalkMemory,
  card: { _id: Id<"cardChecklist">; pendingPlayerNames?: readonly string[] } | undefined,
  onLinked: (message: string) => void,
) {
  const linkOnOpen = useMutation(api.tidyCards.linkOnOpen);
  const linkSetPicks = useAction(api.tidyCards.linkSetPicks);
  const waiting = card?.pendingPlayerNames;
  const latest = useRef({ linkOnOpen, linkSetPicks, waiting, onLinked });
  useEffect(() => {
    latest.current = { linkOnOpen, linkSetPicks, waiting, onLinked };
  });
  const cardId = card?._id;
  // NEO-680: held from the first render of a card the effect below will ask
  // about, so no row of it ever shows an unheld frame.
  if (cardId && (waiting?.length ?? 0) > 0 && !memory.isCheckedSinceWrite(cardId)) {
    memory.holdForLinkOnOpen(cardId);
  }
  useEffect(() => {
    if (!cardId) {
      memory.setLinkOnOpenCard(null);
      return;
    }
    if (memory.linkOnOpenCard() === cardId) return;
    memory.setLinkOnOpenCard(cardId);
    // NEO-694: a card the open pass (or the pick's own check) linked ahead says so now it is open.
    const note = memory.takeLinkNote(cardId);
    if (note) latest.current.onLinked(note);
    const names = latest.current.waiting ?? [];
    if (names.length === 0) return;
    // Its names have been looked at since the walk's last write: nothing to ask again.
    if (memory.isCheckedSinceWrite(cardId)) {
      memory.releaseLinkHold(cardId);
      return;
    }
    const waitingKeys = new Set(names.map((n) => normalizeEntityName(n.trim())));
    // Built at the moment each call is sent. The first keeps production's args (the names that were
    // waiting). A later one carries every name held back on the card: one linked when the card opened
    // and taken back with Edit during the scan is not waiting then, and must never be linked again.
    const link = (later: boolean) => {
      const skip = later
        ? memory.heldBackForLaterCalls(cardId)
        : memory
            .heldBackNames(cardId, "player")
            .filter((n) => waitingKeys.has(normalizeEntityName(n.trim())));
      return latest.current.linkOnOpen({ cardId, ...(skip.length > 0 ? { skip } : {}) });
    };
    // Each call's notes are said as it returns, so a later failure cannot drop them.
    const say = (linked: ReadonlyArray<{ printed: string; player: string }> | null | undefined) => {
      if (!linked || linked.length === 0 || memory.linkOnOpenCard() !== cardId) return;
      latest.current.onLinked(linked.map((l) => `Linked ${l.printed} to ${l.player}.`).join(" "));
    };
    // The rows hold while the calls are in flight; any outcome releases them.
    memory.beginLinkOnOpen(cardId);
    const epoch = memory.writes();
    void (async () => {
      let may: string[] = [];
      try {
        say(await link(false));
        // NEO-862: a name that call left waiting and the set may already have answered
        // goes to `linkSetPicks` (which the server proves). With no hint, nothing more.
        const leafId = memory.currentLeaf();
        if (leafId === null) return;
        // The rows are read after the tick: tell the store they may have changed first.
        memory.refresh();
        await nextTick();
        // The live row first, not the names from when the card opened: the call above may have
        // linked one, and an Edit may have taken another back, after the walk has left the card.
        // With no row: the open card's own waiting names, else the names it opened with.
        const left =
          memory.waitingPlayerNames(cardId) ??
          (memory.linkOnOpenCard() === cardId ? (latest.current.waiting ?? []) : names);
        may = memory.claimSetPickNames(cardId, left);
        if (may.length === 0) return;
        let answer: Awaited<ReturnType<typeof latest.current.linkSetPicks>> | null = null;
        try {
          answer = await latest.current.linkSetPicks({ leafId, cards: [{ cardId, names: may }] });
        } catch {
          // Not a claim: the names stay waiting.
        }
        say(answer?.linked.map(({ printed, player }) => ({ printed, player })));
        // An action resolves before the client has seen its writes, a mutation after:
        // today's call once more holds the card until the linked row is on screen.
        if (answer?.wrote) say(await link(true));
      } catch {
        // Not a claim: the names simply stay waiting.
      } finally {
        // The claims go only now, after the trailing link has settled (a card opened again meanwhile
        // never sends the same name at once).
        memory.settleSetPick(cardId, may);
        // NEO-694: looked at since the walk's last write, so a pick that lands on it is no longer held for a check.
        memory.markChecked(cardId, epoch);
        memory.endLinkOnOpen(cardId);
      }
    })();
  }, [memory, cardId]);
}

/** The row fields the open pass reads. */
type PassRow = {
  _id: string;
  selectorOptionId?: Id<"selectorOptions">;
  pendingPlayerNames?: readonly string[];
  pendingTeamNames?: readonly string[];
  /** NEO-862: what the set-pick hint reads (the players the leaf links each name to). */
  playerLinks?: ReadonlyArray<{ nameOnCard: string; playerId?: string }>;
};

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * `names` as `enqueue` takes them: a usable name, once, in the sport it is first asked in,
 * a player with the card it is on and the set's facts for it (the hold rule is read from those).
 */
function itemsFor(
  memory: WalkMemory,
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
  memory: WalkMemory,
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
    io: LookupIo;
    /** Said for the open card only (the others' notes wait until they open). */
    onLinked: (message: string) => void;
  },
): Promise<void> {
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

/**
 * Starts the open pass once the facts are in (`ready`). The pass reads the
 * walk's rows and the open card through refs, so nothing it started chases a
 * render.
 */
export function useOpenPass(
  memory: WalkMemory,
  {
    leafId,
    setSportId,
    ready,
    cardIds,
    rows,
    onLinked,
  }: {
    leafId: Id<"selectorOptions">;
    setSportId: Id<"selectorOptions"> | undefined;
    ready: boolean;
    /** The pink cards in walk order (read when the pass starts). */
    cardIds: readonly string[];
    rows: ReadonlyMap<string, PassRow>;
    onLinked: (message: string) => void;
  },
) {
  const linkCards = useMutation(api.tidyCards.linkOnOpenCards);
  const enqueue = useMutation(api.tidyLookups.enqueue);
  const retry = useMutation(api.tidyLookups.retry);
  const runNow = useAction(api.tidyLookups.runNow);
  const linkSetPicks = useAction(api.tidyCards.linkSetPicks);
  const latest = useRef({ linkCards, linkSetPicks, enqueue, retry, runNow, rows, cardIds, onLinked, setSportId });
  useEffect(() => {
    latest.current = { linkCards, linkSetPicks, enqueue, retry, runNow, rows, cardIds, onLinked, setSportId };
  });
  useEffect(() => {
    if (!ready || !memory.startPipeline()) return;
    const now = latest.current;
    void runOpenPass(memory, {
      leafId,
      setSportId: now.setSportId,
      cardIds: now.cardIds,
      rows: () => latest.current.rows,
      link: (cards) => latest.current.linkCards({ cards }),
      linkSetPicks: (args) => latest.current.linkSetPicks(args),
      io: {
        enqueue: (args) => latest.current.enqueue(args),
        retry: (args) => latest.current.retry(args),
        runNow: (args) => latest.current.runNow(args),
      },
      onLinked: (message) => latest.current.onLinked(message),
    }).catch(() => {});
  }, [memory, leafId, ready]);
}

/** A pending name on a card, as the lookup hooks take it. */
export type PendingName = { kind: "player" | "team"; name: string };

export function pendingNamesOf(row: {
  pendingPlayerNames?: readonly string[];
  pendingTeamNames?: readonly string[];
}): PendingName[] {
  return [
    ...(row.pendingPlayerNames ?? []).map((name) => ({ kind: "player" as const, name })),
    ...(row.pendingTeamNames ?? []).map((name) => ({ kind: "team" as const, name })),
  ].filter((n) => n.name.trim().length > 0);
}

/**
 * One name's lookup for a tile: a live read of `tidyLookups.nameLookup` once its
 * sport is known (and the facts are in), so the answer is whatever the queue has
 * landed by now. A change of sport is a new question and a new row. While the
 * lookup reads "pending" this card's row is run at once (`ensureRun`), once per
 * row per sitting. "Try again" is `retry` plus `runNow`; "Add anyway" is the
 * local `full` flag on the query.
 */
export function useNameLookup({
  memory,
  cardId,
  kind,
  name,
  sportId,
}: {
  memory: WalkMemory;
  cardId: Id<"cardChecklist">;
  kind: "player" | "team";
  name: string;
  sportId: Id<"selectorOptions"> | undefined;
}): { lookup: NameLookup | undefined; retry: () => void; askFull: () => void } {
  const enqueue = useMutation(api.tidyLookups.enqueue);
  const retryRow = useMutation(api.tidyLookups.retry);
  const runNow = useAction(api.tidyLookups.runNow);
  const io = useRef<LookupIo>({ enqueue, retry: retryRow, runNow });
  useEffect(() => {
    io.current = { enqueue, retry: retryRow, runNow };
  });
  const loading = memory.factsLoading();
  const key = sportId ? lookupKeyOf(cardId, kind, name, sportId) : undefined;
  // "Add anyway", for this question only (a new sport is a new key).
  const [fullFor, setFullFor] = useState<string | null>(null);
  const item = memory.gateItemFor(kind, name);
  const history = item?.historyPlayerIds ?? [];
  const lookup = useQuery(
    api.tidyLookups.nameLookup,
    sportId && !loading
      ? {
          cardId,
          kind,
          name,
          sportId,
          ...(history.length > 0 ? { historyPlayerIds: [...history] } : {}),
          ...(kind === "player" && item?.preselect ? { preselect: item.preselect } : {}),
          ...(kind === "player" && fullFor === key ? { full: true as const } : {}),
        }
      : "skip",
  );
  // Add anyway re-asks with `full`, and a query with new args reads `undefined`
  // while it loads: keep the last answer for this question on screen until the
  // full one lands (what is shown stays shown, as `askFull` did on main).
  const [shown, setShown] = useState<{ key: string; fingerprint: string; lookup: NameLookup } | null>(null);
  if (lookup !== undefined && key !== undefined) {
    const next = JSON.stringify(lookup);
    if (shown?.key !== key || shown.fingerprint !== next) {
      setShown({ key, fingerprint: next, lookup });
    }
  }
  const asked = fullFor !== null && fullFor === key;
  const held: NameLookup | undefined =
    lookup === undefined && asked && shown?.key === key
      ? { ...shown.lookup, status: "pending" }
      : lookup;
  const status = lookup?.status;
  const missing = lookup?.missing === true;
  useEffect(() => {
    if (!sportId || loading || status !== "pending") return;
    void memory.ensureRun(cardId, { kind, name, sportId }, io.current, missing);
  }, [memory, cardId, kind, name, sportId, loading, status, missing]);
  return {
    lookup: held,
    retry: () => {
      if (sportId) void memory.retryLookup(cardId, { kind, name, sportId }, io.current);
    },
    askFull: () => {
      // Main's guard: an answer that is settled and held nothing back (no
      // same-name choice, no preselect) has nothing to add. No answer yet, or a
      // pending one, goes out full.
      const heldBack =
        (lookup?.enrichment?.existingCandidates?.length ?? 0) > 0 ||
        lookup?.enrichment?.preselect !== undefined;
      if (lookup && lookup.status !== "pending" && !heldBack) return;
      if (!key || kind !== "player") return;
      // A name held for the operator was never looked up: Add anyway queues the real lookup
      // and runs it now, and the query reads the full answer once it is queued.
      if (heldBack && sportId) {
        void memory.retryLookup(cardId, { kind, name, sportId }, io.current, () => setFullFor(key), true);
      } else setFullFor(key);
    },
  };
}
