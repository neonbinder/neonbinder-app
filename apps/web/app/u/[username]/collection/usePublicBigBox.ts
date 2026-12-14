import { useMemo } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { hydrateCatalogCard, hydratePublicOwnCard } from "@/app/collection/final/data/convexStore";
import type { BigBoxHandle, Card, Copy } from "@/app/collection/final/data/types";
import { useBigBoxWindow, type BigBoxReader } from "@/app/collection/final/binders/useBigBoxWindow";
import type { PublicCopy } from "./PublicCardOverlay";

/**
 * NEO-815 — a visitor's big box (a shared box of more than `BIG_BOX_LINES` lines): the same piles, spread and Show more
 * as the collector's own (`useBigBoxWindow`), over the public readers. Read only: no hunt, no move, no rebuild. The
 * server answers the same not-found for every reason `publicCollection.box` does, so a private box reads as loading
 * here and the page's own not-found screen is what the visitor sees.
 */

/** The card a public copy is of. Null by type only: the server leaves out a copy whose card has gone. */
export function publicCard(copy: PublicCopy): Card | null {
  return copy.card ? hydrateCatalogCard(copy.card) : copy.unlisted ? hydratePublicOwnCard(copy.key, copy.unlisted) : null;
}

/** A public copy in the shape the binder (or box) draws. The rest of a `Copy` is private and never reaches this page. */
export function asCopy(item: PublicCopy, card: Card, homeKind: "binder" | "box" = "binder"): Copy {
  return {
    id: item.key,
    cardId: card.id,
    quantity: item.quantity,
    slot: item.slot,
    graded: item.grading,
    upForTrade: item.upForTrade === true,
    homeKind,
  } as Copy;
}

/** The public copy a box line was made from, so a press on it opens the card without asking the server again. */
const rawOfCopy = new WeakMap<Copy, PublicCopy>();
export const publicCopyOf = (copy: Copy): PublicCopy | undefined => rawOfCopy.get(copy);

/**
 * A box line's card and copy, made once per line the server sent. A page that lands leaves the lines
 * before it as the same objects, so the tiles already drawn are not drawn again.
 */
const boxLines = new WeakMap<PublicCopy, { card: Card; copy: Copy } | null>();
export function boxLineOf(item: PublicCopy): { card: Card; copy: Copy } | null {
  if (boxLines.has(item)) return boxLines.get(item) ?? null;
  const card = publicCard(item);
  const line = card ? { card, copy: asCopy(item, card, "box") } : null;
  if (line) rawOfCopy.set(line.copy, item);
  boxLines.set(item, line);
  return line;
}

export function usePublicBigBox({
  username,
  path,
  enabled,
  sorted,
}: {
  username: string;
  path: string;
  enabled: boolean;
  sorted: boolean;
}): BigBoxHandle | undefined {
  const state = useQuery(api.publicCollection.boxSectionsState, enabled ? { username, path } : "skip");
  const convex = useConvex();
  const startSort = useMutation(api.publicCollection.startBoxSort);
  const reader = useMemo(
    (): BigBoxReader => ({
      async page(pile, fromSet, cursor, numItems) {
        const raw = await convex.query(api.publicCollection.boxSectionPage, {
          username,
          path,
          pile,
          ...(fromSet ? { fromSet } : {}),
          cursor,
          numItems,
        });
        const copies: Copy[] = [];
        const cards = new Map<string, Card>();
        for (const item of raw.copies as PublicCopy[]) {
          const line = boxLineOf(item);
          if (!line) continue;
          copies.push(line.copy);
          cards.set(line.card.id, line.card);
        }
        return { copies, cards: [...cards.values()], cursor: raw.cursor, done: raw.done };
      },
      sectionList: (cursor) => convex.query(api.publicCollection.boxSectionList, { username, path, cursor }),
      labels: (variantIds) => convex.query(api.publicCollection.boxSectionLabels, { username, path, variantIds }),
    }),
    [convex, username, path],
  );
  return useBigBoxWindow({
    boxId: enabled ? `${username}/${path}` : null,
    state,
    reader,
    sorted,
    find: null,
    refresh: 0,
    start: () => void startSort({ username, path }).catch(() => undefined),
  });
}
