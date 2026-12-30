/**
 * NEO-1098 — the signed-in price guidance reads (`convex/priceGuide`), for the
 * collector's own store.
 *
 * Everything a screen asks about goes in one call, in pages the server takes.
 * An answer already held stays up while a changed page is read again, so a
 * value never blinks out as another card arrives. A read that fails shows
 * nothing: this is guidance, and it never takes a screen down.
 */
import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { MAX_PRICE_CARDS_READ, MAX_PRICE_CHECKLISTS_READ } from "@/convex/lib/priceGuide";
import {
  cardPricesKey,
  type CardPrices,
  type CardPricesAsk,
  type PriceGuideExtension,
  type SuggestedPrice,
} from "./store";
import type { Condition, VariantId } from "./types";

type CardAnswer = FunctionReturnType<typeof api.priceGuide.forCards>;
type ChecklistAnswer = FunctionReturnType<typeof api.priceGuide.forChecklists>;

/** The keys asked, once each, in the server's pages. Each page is named by what it asks. */
function pagesOf(joined: string, size: number): { name: string; keys: string[] }[] {
  const keys = joined ? joined.split("\n") : [];
  const pages = [];
  for (let at = 0; at < keys.length; at += size) {
    const page = keys.slice(at, at + size);
    pages.push({ name: page.join("\n"), keys: page });
  }
  return pages;
}

/** `held` with the answered pages' values; `held` itself when nothing changed. */
function withAnswers<V>(
  held: ReadonlyMap<string, V>,
  answered: readonly { keys: readonly string[]; found: ReadonlyMap<string, V> }[],
  same: (a: V, b: V) => boolean,
): ReadonlyMap<string, V> {
  let next: Map<string, V> | null = null;
  for (const { keys, found } of answered) {
    for (const key of keys) {
      const now = found.get(key);
      const was = held.get(key);
      if (now === undefined ? was === undefined : was !== undefined && same(was, now)) continue;
      next ??= new Map(held);
      if (now === undefined) next.delete(key);
      else next.set(key, now);
    }
  }
  return next ?? held;
}

const sameCardPrices = (a: CardPrices, b: CardPrices) =>
  a.lastSoldCents === b.lastSoldCents && a.lowestListedCents === b.lowestListedCents;

const sameSuggestedPrice = (a: SuggestedPrice, b: SuggestedPrice) =>
  a.suggestedCents === b.suggestedCents && a.offer === b.offer;

function useCardPrices(asks: readonly CardPricesAsk[]): ReadonlyMap<string, CardPrices> {
  const joined = [...new Set(asks.map((ask) => cardPricesKey(ask.cardId, ask.condition, ask.graded)))].join("\n");
  const { pages, requests } = useMemo(() => {
    const pages = pagesOf(joined, MAX_PRICE_CARDS_READ);
    const requests = Object.fromEntries(
      pages.map(({ name, keys }) => [
        name,
        {
          query: api.priceGuide.forCards,
          args: {
            cards: keys.map((key) => {
              const [cardId, condition, graded] = key.split("|");
              return {
                cardId,
                ...(condition ? { condition: condition as Condition } : {}),
                ...(graded ? { graded: true } : {}),
              };
            }),
          },
        },
      ]),
    );
    return { pages, requests };
  }, [joined]);
  const answers = useQueries(requests);

  const [held, setHeld] = useState<ReadonlyMap<string, CardPrices>>(() => new Map());
  const next = withAnswers(
    held,
    pages.flatMap(({ name, keys }) => {
      const answer = answers[name] as CardAnswer | Error | undefined;
      if (!answer || answer instanceof Error) return [];
      const found = new Map<string, CardPrices>(
        answer.map(({ cardId, condition, lastSoldCents, lowestListedCents }) => [
          cardPricesKey(cardId, condition),
          { lastSoldCents, lowestListedCents },
        ]),
      );
      return [{ keys, found }];
    }),
    sameCardPrices,
  );
  if (next !== held) setHeld(next);
  return next;
}

function useSuggestedPrices(variantIds: readonly VariantId[]): ReadonlyMap<string, SuggestedPrice> {
  const joined = [...new Set(variantIds)].join("\n");
  const { pages, requests } = useMemo(() => {
    const pages = pagesOf(joined, MAX_PRICE_CHECKLISTS_READ);
    const requests = Object.fromEntries(
      pages.map(({ name, keys }) => [name, { query: api.priceGuide.forChecklists, args: { checklistIds: keys } }]),
    );
    return { pages, requests };
  }, [joined]);
  const answers = useQueries(requests);

  const [held, setHeld] = useState<ReadonlyMap<string, SuggestedPrice>>(() => new Map());
  const next = withAnswers(
    held,
    pages.flatMap(({ name, keys }) => {
      const answer = answers[name] as ChecklistAnswer | Error | undefined;
      if (!answer || answer instanceof Error) return [];
      const found = new Map<string, SuggestedPrice>(
        answer.map(({ checklistId, suggestedCents, offer }) => [checklistId, { suggestedCents, offer }]),
      );
      return [{ keys, found }];
    }),
    sameSuggestedPrice,
  );
  if (next !== held) setHeld(next);
  return next;
}

export const CONVEX_PRICE_GUIDE: PriceGuideExtension = { useCardPrices, useSuggestedPrices };
