/**
 * NEO-925 — the Add cards "Fits" suggestions: which of the collector's smart
 * binders each scanned card fits, so one tap files it there instead of the
 * run's home.
 *
 * The rule lives on the server (`binderRules.smartBindersFor`); this module
 * only decides when to ask. The answer is READ ONCE per card, never
 * subscribed: the screen saves all the time, and a subscription testing up to
 * 50 cards against every smart binder would be re-run on each save. The read
 * goes on the one-off lane (the caller hands in the reader), so a slow answer
 * holds no save back either.
 *
 * - Asked: the cards of the open tiles that have one (identified, not saved,
 *   not set aside), each card once, in batches of `MAX_SUGGEST_CARDS`.
 * - Kept: by card, for as long as the scope holds. A new scope (the run's
 *   home, or the shelf's smart binders and their settings, changed) starts
 *   over.
 * - Asked again: a card once a copy of it is saved (`forget`), so the copies
 *   setting can leave a binder out. Its last answer stays shown until the new
 *   one lands, so its Fits buttons never vanish mid-read (focus stays put).
 * - A failed read keeps nothing new, and is asked again with the next change.
 * - Pending (`pendingOf`): a card on a tile that is being asked and has no
 *   answer yet, so the tile can say it is checking. A forgotten card keeps
 *   its last answer, so it is not pending; nor is one whose read failed.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_SUGGEST_CARDS } from "@/lib/collection/binder-rule";
import type { Container } from "../data/types";

/** One smart binder a card fits, as the server names it. */
export interface SuggestedBinder {
  id: Id<"collectionContainers">;
  name: string;
  /** The card fits this binder only as a cameo (NEO-528). */
  secondary?: true;
}

export type FitsAnswer = ReadonlyArray<{ cardId: Id<"cardChecklist">; binders: SuggestedBinder[] }>;

/** Asks the server about up to `MAX_SUGGEST_CARDS` cards. */
export type FitsReader = (cardIds: Id<"cardChecklist">[]) => Promise<FitsAnswer>;

/** The cards worth asking about, each once, in tile order: the rows that have a card. */
export function cardsToAsk(rows: ReadonlyArray<{ cardId?: Id<"cardChecklist"> | null }>): Id<"cardChecklist">[] {
  const seen = new Set<string>();
  const out: Id<"cardChecklist">[] = [];
  for (const row of rows) {
    if (!row.cardId || seen.has(row.cardId)) continue;
    seen.add(row.cardId);
    out.push(row.cardId);
  }
  return out;
}

/** `ids` cut into reads the server takes (`MAX_SUGGEST_CARDS` each). */
export function batchesOf<T>(ids: readonly T[], size = MAX_SUGGEST_CARDS): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < ids.length; at += size) out.push(ids.slice(at, at + size));
  return out;
}

/**
 * What the answers depend on besides the card: the run's home (never
 * suggested) and every smart binder on the shelf, with its name, rule and
 * settings. Null when the shelf has no smart binder but the run's home, so
 * nothing is asked at all (the server would answer nothing), or while the
 * shelf loads.
 */
export function fitsScope(
  containers: ReadonlyArray<Pick<Container, "id" | "name" | "smartRule" | "settings">> | undefined,
  homeId: string,
): string | null {
  if (!containers) return null;
  const smart = containers.filter((c) => c.smartRule && c.id !== homeId);
  if (smart.length === 0) return null;
  return JSON.stringify([homeId, smart.map((c) => [c.id, c.name, c.smartRule, c.settings ?? null])]);
}

function emptyCache(scope: string): Cache {
  return { scope, byCard: new Map(), stale: new Set(), round: 0, failed: new Set() };
}

interface Cache {
  scope: string;
  byCard: ReadonlyMap<string, SuggestedBinder[]>;
  /** Cards forgotten since their answer: still shown, but asked again. */
  stale: ReadonlySet<string>;
  /** Bumped by `forget`, so a card forgotten while its read was out is asked again. */
  round: number;
  /** Cards whose last read failed with no answer kept: not shown as pending. */
  failed: ReadonlySet<string>;
}

export interface BinderFits {
  /** The binders a card fits; undefined while it is being asked (or not asked). */
  fitsOf: (cardId: Id<"cardChecklist"> | null | undefined) => SuggestedBinder[] | undefined;
  /** The card is on a tile and its first answer has not landed yet (and its read has not failed). */
  pendingOf: (cardId: Id<"cardChecklist"> | null | undefined) => boolean;
  /** A copy of the card was saved: it is asked again if it is still on a tile, its last answer shown meanwhile. */
  forget: (cardId: Id<"cardChecklist">) => void;
}

/**
 * The per-card answers for `cardIds`. `read` null asks nothing (signed out,
 * or no smart binder to suggest); it must keep one identity per scope, or
 * every render would count as a change.
 */
export function useBinderFits({
  cardIds,
  read,
  scope,
}: {
  cardIds: readonly Id<"cardChecklist">[];
  read: FitsReader | null;
  scope: string | null;
}): BinderFits {
  const [cache, setCache] = useState<Cache>(() => emptyCache(scope ?? ""));
  // A new scope starts over (set while rendering, so no render shows the old answers).
  const current = scope ?? "";
  if (cache.scope !== current) setCache(emptyCache(current));
  const byCard = cache.scope === current ? cache.byCard : null;
  const stale = cache.scope === current ? cache.stale : null;
  const failed = cache.scope === current ? cache.failed : null;

  /** `scope|cardId` → the read that is asking for it now. A newer read, or a forget, supersedes it. */
  const asking = useRef(new Map<string, number>());
  const nextRead = useRef(0);

  const missingKey = useMemo(
    () =>
      read && scope !== null && byCard && stale ? cardIds.filter((id) => !byCard.has(id) || stale.has(id)).join(",") : "",
    [cardIds, byCard, stale, read, scope],
  );

  useEffect(() => {
    if (!read || scope === null || !missingKey) return;
    const keyOf = (id: string) => `${scope}|${id}`;
    const missing = (missingKey.split(",") as Id<"cardChecklist">[]).filter((id) => !asking.current.has(keyOf(id)));
    for (const batch of batchesOf(missing)) {
      const token = ++nextRead.current;
      for (const id of batch) asking.current.set(keyOf(id), token);
      // Only the cards this read still answers for: not forgotten, not asked again since.
      const stillMine = () => {
        const mine = batch.filter((id) => asking.current.get(keyOf(id)) === token);
        for (const id of mine) asking.current.delete(keyOf(id));
        return mine;
      };
      read(batch).then(
        (answer) => {
          const mine = stillMine();
          if (mine.length === 0) return;
          const got = new Map<string, SuggestedBinder[]>(answer.map((a) => [a.cardId, a.binders]));
          setCache((prev) => {
            if (prev.scope !== scope) return prev;
            const next = new Map(prev.byCard);
            const nextStale = new Set(prev.stale);
            const nextFailed = new Set(prev.failed);
            for (const id of mine) {
              next.set(id, got.get(id) ?? []);
              nextStale.delete(id);
              nextFailed.delete(id);
            }
            return { ...prev, byCard: next, stale: nextStale, failed: nextFailed };
          });
        },
        // Keep nothing new (a forgotten card keeps showing its last answer): asked again with the next change.
        // A card with no answer stops reading as pending, so its tile does not say "checking" for good.
        () => {
          const mine = stillMine();
          if (mine.length === 0) return;
          setCache((prev) => (prev.scope !== scope ? prev : { ...prev, failed: new Set([...prev.failed, ...mine]) }));
        },
      );
    }
  }, [missingKey, read, scope, cache.round]);

  return {
    fitsOf: (cardId) => (cardId && byCard ? byCard.get(cardId) : undefined),
    pendingOf: (cardId) =>
      !!cardId &&
      read !== null &&
      scope !== null &&
      !!byCard &&
      !byCard.has(cardId) &&
      !failed?.has(cardId) &&
      cardIds.includes(cardId),
    forget: (cardId) => {
      if (scope !== null) asking.current.delete(`${scope}|${cardId}`);
      setCache((prev) => ({ ...prev, stale: new Set(prev.stale).add(cardId), round: prev.round + 1 }));
    },
  };
}
