import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { normalizeEntityName } from "@/lib/entities/normalize-name";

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
 *  - **Name lookups** (`adapters/wikidata.lookupTidyName`): what Wikidata (and
 *    the live same-name players) said about a name, keyed
 *    `cardId|kind|name|sportId`. A response lands under its own key, so one for
 *    a question the operator has since changed (the Sport chip) is never read.
 *  - **What the operator answered while a card is open**: "Not a player" (so
 *    Edit can take it back), a team link (so "Apply to all" knows what to
 *    copy) and a Sources pick (so "Using", Change and Apply-to-same still
 *    work once the card no longer carries the disagreement). Dropped when the
 *    walk leaves the card.
 */

type LookupResult = FunctionReturnType<typeof api.adapters.wikidata.lookupTidyName>;
type LookupArgs = {
  cardId: Id<"cardChecklist">;
  kind: "player" | "team";
  name: string;
  sportId: Id<"selectorOptions">;
  historyPlayerIds?: Array<Id<"players">>;
  preselect?: {
    playerId: Id<"players">;
    sportId: Id<"selectorOptions">;
    sportValue: string;
    reason: "priorYearProduct" | "onlyNamesake";
  };
  /** "Add anyway": ask Wikidata too, for a name the first answer held back from it. */
  full?: true;
};
type AskArgs = Omit<LookupArgs, "historyPlayerIds" | "preselect" | "full">;
export type LookupRunner = (args: LookupArgs) => Promise<LookupResult>;

/** What a name's lookup said. `pending` is "asked, not back yet" (and "held for the facts"). */
export type NameLookup = {
  status: "pending" | "ready" | "error";
  enrichment?: NonNullable<LookupResult["enrichment"]>;
};

export type LeafFacts = FunctionReturnType<typeof api.selectorOptions.tidyLeafFacts>;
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

type SettleHold = { baseline: number | undefined; timer: ReturnType<typeof setTimeout> | undefined };

export class WalkMemory {
  private lookups = new Map<string, NameLookup>();
  /** The newest request per lookup key: an older answer never overwrites a newer ask. */
  private seqs = new Map<string, number>();
  /** Keys the operator asked to look up in full ("Add anyway"). */
  private fullKeys = new Set<string>();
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
  private gateItems = new Map<string, GateItem>();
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
  /** Called when the call settles, whatever the outcome: a failure releases the hold. */
  endLinkOnOpen(cardId: string): void {
    if (this.linkingOnOpen.delete(cardId)) this.bump();
  }
  isLinkingOnOpen(cardId: string): boolean {
    return this.linkingOnOpen.has(cardId);
  }

  // ── leaf facts ────────────────────────────────────────────────────────────
  /** Asked once per walk: a second call, or one after a failure, does nothing. */
  loadFacts(run: () => Promise<LeafFacts>): void {
    this.runFacts = run;
    if (this.factsState !== "idle") return;
    this.factsState = "loading";
    this.bump();
    run().then(
      (facts) => {
        for (const item of facts.gateItems) this.gateItems.set(nameKeyOf(item.kind, item.name), item);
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
          const facts = await run();
          for (const item of facts.gateItems) this.gateItems.set(nameKeyOf(item.kind, item.name), item);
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

  // ── lookups ───────────────────────────────────────────────────────────────
  lookupFor(cardId: string, kind: "player" | "team", name: string, sportId: string): NameLookup | undefined {
    return this.lookups.get(lookupKeyOf(cardId, kind, name, sportId));
  }

  /** Ask once per key. Held while the facts load; the caller asks again when they land. */
  ask(args: AskArgs, run: LookupRunner): void {
    if (this.factsLoading()) return;
    const key = lookupKeyOf(args.cardId, args.kind, args.name, args.sportId);
    if (this.lookups.has(key)) return;
    this.lookups.set(key, { status: "pending" });
    this.bump();
    this.send(key, args, run, undefined);
  }

  private send(
    key: string,
    args: AskArgs,
    run: LookupRunner,
    before: NameLookup | undefined,
  ): void {
    const seq = (this.seqs.get(key) ?? 0) + 1;
    this.seqs.set(key, seq);
    const item = this.gateItemFor(args.kind, args.name);
    const history = item?.historyPlayerIds ?? [];
    const request: LookupArgs = {
      ...args,
      ...(history.length > 0 ? { historyPlayerIds: [...history] } : {}),
      ...(args.kind === "player" && item?.preselect ? { preselect: item.preselect } : {}),
      ...(args.kind === "player" && this.fullKeys.has(key) ? { full: true as const } : {}),
    };
    let answered: Promise<LookupResult>;
    try {
      answered = run(request);
    } catch {
      answered = Promise.reject(new Error("lookup"));
    }
    // A newer ask for the same key (Add anyway) outranks this one.
    const current = () => this.seqs.get(key) === seq;
    answered.then(
      (result) => {
        if (!current()) return;
        this.lookups.set(key, {
          status: result.status,
          ...(result.enrichment ? { enrichment: result.enrichment } : {}),
        });
        this.bump();
      },
      () => {
        if (!current()) return;
        this.lookups.set(key, {
          status: "error",
          ...(before?.enrichment ? { enrichment: before.enrichment } : {}),
        });
        this.bump();
      },
    );
  }

  /** "Try again": forget the answer and ask once more. */
  retry(args: AskArgs, run: LookupRunner): void {
    const key = lookupKeyOf(args.cardId, args.kind, args.name, args.sportId);
    this.lookups.delete(key);
    this.ask(args, run);
  }

  /**
   * "Add anyway" on a player whose first answer was a same-name choice or a
   * preselect: `lookupTidyName` held Wikidata back for it (main's
   * `awaitsOperatorBeforeLookup`), so ask again with `full: true`. What is
   * already shown stays on screen while it runs. Does nothing for a name whose
   * first answer already included the Wikidata call.
   */
  askFull(args: AskArgs, run: LookupRunner): void {
    if (args.kind !== "player") return;
    const key = lookupKeyOf(args.cardId, args.kind, args.name, args.sportId);
    if (this.fullKeys.has(key)) return;
    const before = this.lookups.get(key);
    const heldBack =
      (before?.enrichment?.existingCandidates?.length ?? 0) > 0 ||
      before?.enrichment?.preselect !== undefined;
    // Answered with Wikidata already (or failed with nothing held back): nothing to add.
    if (before && before.status !== "pending" && !heldBack) return;
    this.fullKeys.add(key);
    // The facts are still loading, or the first ask has not gone out: it goes out full.
    if (!before) return;
    this.lookups.set(key, {
      status: "pending",
      ...(before.enrichment ? { enrichment: before.enrichment } : {}),
    });
    this.bump();
    this.send(key, args, run, before);
  }

  // ── answers given on the open card ────────────────────────────────────────
  rememberAnswer(cardId: string, kind: "player" | "team", printed: string, answer: OpenAnswer): void {
    this.answers.set(`${cardId}|${nameKeyOf(kind, printed)}`, answer);
    this.bump();
  }
  forgetAnswer(cardId: string, kind: "player" | "team", printed: string): void {
    if (this.answers.delete(`${cardId}|${nameKeyOf(kind, printed)}`)) this.bump();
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

/** `lookupTidyName` as a stable function: the latest `useAction` result, behind one identity. */
export function useLookupRunner(): LookupRunner {
  const lookup = useAction(api.adapters.wikidata.lookupTidyName);
  const ref = useRef(lookup);
  useEffect(() => {
    ref.current = lookup;
  });
  const [runner] = useState<LookupRunner>(() => (args: LookupArgs) => ref.current(args));
  return runner;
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
 * One call per open of a card, however often the card re-renders; the server
 * re-reads the card and does nothing when nothing waits or nothing resolves.
 * The names the operator took back with Edit this sitting go along as `skip`,
 * so an Edit is never undone. A failed call holds nothing back (missing data is
 * not a claim): the names simply stay waiting. While the call is in flight the
 * card's Player rows hold (`memory.isLinkingOnOpen`), and any outcome releases
 * them. When names did link, `onLinked`
 * says so (one sentence for a screen reader) while the walk still sits on that
 * card: the row the operator may be on has just been replaced by its answer.
 */
export function useLinkOnOpen(
  memory: WalkMemory,
  card: { _id: Id<"cardChecklist">; pendingPlayerNames?: readonly string[] } | undefined,
  onLinked: (message: string) => void,
) {
  const linkOnOpen = useMutation(api.tidyCards.linkOnOpen);
  const waiting = card?.pendingPlayerNames;
  const latest = useRef({ linkOnOpen, waiting, onLinked });
  useEffect(() => {
    latest.current = { linkOnOpen, waiting, onLinked };
  });
  const cardId = card?._id;
  // NEO-680: held from the first render of a card the effect below will ask
  // about, so no row of it ever shows an unheld frame.
  if (cardId && (waiting?.length ?? 0) > 0) memory.holdForLinkOnOpen(cardId);
  useEffect(() => {
    if (!cardId) {
      memory.setLinkOnOpenCard(null);
      return;
    }
    if (memory.linkOnOpenCard() === cardId) return;
    memory.setLinkOnOpenCard(cardId);
    const names = latest.current.waiting ?? [];
    if (names.length === 0) return;
    const waitingKeys = new Set(names.map((n) => normalizeEntityName(n.trim())));
    const skip = memory
      .heldBackNames(cardId, "player")
      .filter((n) => waitingKeys.has(normalizeEntityName(n.trim())));
    // The rows hold while the call is in flight; any outcome releases them.
    memory.beginLinkOnOpen(cardId);
    latest.current
      .linkOnOpen({ cardId, ...(skip.length > 0 ? { skip } : {}) })
      .then((linked) => {
        if (!linked || linked.length === 0 || memory.linkOnOpenCard() !== cardId) return;
        latest.current.onLinked(
          linked.map((l) => `Linked ${l.printed} to ${l.player}.`).join(" "),
        );
      })
      .catch(() => {})
      .finally(() => memory.endLinkOnOpen(cardId));
  }, [memory, cardId]);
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
 * The open card's names are asked about when it opens, and the next card's as
 * well, so its tile has an answer by the time Save & next gets there. One try
 * per question; the tile offers Try again on an error. Each name is asked in
 * its own default sport (the facts', else the set's). The walk does not wait
 * on any of them.
 */
export function useCardNameLookups(
  memory: WalkMemory,
  setSportId: Id<"selectorOptions"> | undefined,
  cards: ReadonlyArray<{ id: Id<"cardChecklist">; names: readonly PendingName[] }>,
) {
  const run = useLookupRunner();
  useSyncExternalStore(memory.subscribe, memory.getVersion, memory.getVersion);
  const loading = memory.factsLoading();
  // The ids and names, flattened: the effect re-runs on what is asked, not on identity.
  const wanted = cards
    .flatMap((c) => c.names.map((n) => `${c.id}\u001f${n.kind}\u001f${n.name}`))
    .join("\u001e");
  useEffect(() => {
    if (loading) return;
    for (const card of cards) {
      for (const n of card.names) {
        const sportId = memory.defaultSportFor(n.kind, n.name, setSportId);
        if (sportId) memory.ask({ cardId: card.id, kind: n.kind, name: n.name, sportId }, run);
      }
    }
    // `wanted` stands for `cards`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memory, run, loading, setSportId, wanted]);
}

/**
 * One name's lookup for a tile: asked once its sport is known (and the facts
 * are in), read back by the same key. A change of sport is a new key, so the
 * answer to the old question is never shown for the new one.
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
  const run = useLookupRunner();
  const loading = memory.factsLoading();
  useEffect(() => {
    if (loading || !sportId) return;
    memory.ask({ cardId, kind, name, sportId }, run);
  }, [memory, run, loading, cardId, kind, name, sportId]);
  return {
    lookup: sportId ? memory.lookupFor(cardId, kind, name, sportId) : undefined,
    retry: () => {
      if (sportId) memory.retry({ cardId, kind, name, sportId }, run);
    },
    askFull: () => {
      if (sportId) memory.askFull({ cardId, kind, name, sportId }, run);
    },
  };
}
