/**
 * NEO-856 — the ONLY reader of the `captionWords` table for a caption, and of a
 * card's players' short caption names.
 *
 * Every caption writer reads the table once per transaction through
 * `CaptionWordRowsCache` (the `attributeTags` pattern), reads each of the
 * card's own players' `shortCaptionName` once per transaction through the same
 * cache (by player id, never by name), and hands the generator a `CaptionWords`
 * (`captionWordsFromRows`): the generator stays pure. The admin list and the
 * one writer (`captionWords.ts`) read through `loadCaptionWordRows` too.
 *
 * A leaf module on purpose (types and the pure lib only): the stored-card reader
 * that calls it sits in an import chain with `players.ts` and
 * `selectorOptions.ts`.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_CAPTION_WORDS } from "./captionWords";
import type { CaptionWords } from "./stickerCaption";

/** All a reader needs: the database's `query` (the table) and `get` (a player). */
export type CaptionWordReadCtx = { db: Pick<QueryCtx["db"], "query" | "get"> };

/** What a caption reads of a row. */
export type CaptionWordRow = Pick<Doc<"captionWords">, "kind" | "key" | "short">;

/** The whole table, bounded by `MAX_CAPTION_WORDS`, in (kind, key) order. */
export async function loadCaptionWordRows(
  ctx: CaptionWordReadCtx,
): Promise<Array<Doc<"captionWords">>> {
  return await ctx.db
    .query("captionWords")
    .withIndex("by_kind_key")
    .take(MAX_CAPTION_WORDS);
}

/**
 * One transaction's reading of the table and of the players' short names: read
 * once, on the first caption that needs each, and shared by every card the
 * transaction captions. Never shared across transactions: a later page must see
 * a later save. `shortNames` holds a player id whether or not the player has one
 * (undefined), so a player is never read twice.
 */
export type CaptionWordRowsCache = {
  rows?: CaptionWordRow[];
  shortNames: Map<string, string | undefined>;
};

export function newCaptionWordRowsCache(): CaptionWordRowsCache {
  return { shortNames: new Map() };
}

/** The table's rows through `cache` (one read per cache). */
export async function captionWordRows(
  ctx: CaptionWordReadCtx,
  cache?: CaptionWordRowsCache,
): Promise<CaptionWordRow[]> {
  if (cache?.rows) return cache.rows;
  const rows = (await loadCaptionWordRows(ctx)).map(({ kind, key, short }) => ({ kind, key, short }));
  if (cache) cache.rows = rows;
  return rows;
}

/**
 * The `shortCaptionName` of each player id that has one, read by id (one `get`
 * per id not already in `cache`; a player that is gone has none).
 */
export async function shortCaptionNames(
  ctx: CaptionWordReadCtx,
  playerIds: ReadonlyArray<Id<"players">>,
  cache?: CaptionWordRowsCache,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const id of playerIds) {
    const key = id as string;
    if (found.has(key)) continue;
    let short: string | undefined;
    if (cache?.shortNames.has(key)) short = cache.shortNames.get(key);
    else {
      short = (await ctx.db.get(id))?.shortCaptionName;
      cache?.shortNames.set(key, short);
    }
    if (short) found.set(key, short);
  }
  return found;
}

/**
 * One of a card's own players: every name the card's inputs carry for them, and
 * their short caption name when the player record has one.
 */
export type CardCaptionPlayer = {
  playerId: string;
  names: ReadonlyArray<string | undefined>;
  short: string | undefined;
};

/**
 * A new card's own players as `captionWordsFromRows` takes them: every id,
 * with the NB name `playerNames` holds at its index (only when the two lists
 * line up, as the writers' helpers return them), each name printed on the
 * card for it, and the short name `shortNames` (`shortCaptionNames`) holds for
 * the id. `shortNames` is required, so a caller cannot leave it out.
 */
export function cardCaptionPlayers(
  card: {
    playerIds?: ReadonlyArray<Id<"players">>;
    playerLinks?: ReadonlyArray<{ playerId: Id<"players">; nameOnCard: string }>;
    playerNames?: ReadonlyArray<string>;
  },
  shortNames: ReadonlyMap<string, string>,
): CardCaptionPlayer[] {
  const ids = card.playerIds ?? [];
  const aligned = card.playerNames !== undefined && card.playerNames.length === ids.length;
  return ids.map((playerId, index) => ({
    playerId: playerId as string,
    names: [
      aligned ? card.playerNames?.[index] : undefined,
      ...(card.playerLinks ?? []).filter((l) => l.playerId === playerId).map((l) => l.nameOnCard),
    ],
    short: shortNames.get(playerId as string),
  }));
}

/**
 * The words a NEW card's caption is built with: the table (once per cache) and
 * the short names of the card's own players (read by id, once per cache).
 */
export async function captionWordsForNewCard(
  ctx: CaptionWordReadCtx,
  card: Parameters<typeof cardCaptionPlayers>[0],
  cache?: CaptionWordRowsCache,
): Promise<CaptionWords> {
  const rows = await captionWordRows(ctx, cache);
  const shortNames = await shortCaptionNames(ctx, card.playerIds ?? [], cache);
  return captionWordsFromRows(rows, cardCaptionPlayers(card, shortNames));
}

type TableWords = {
  abbreviations: Array<{ key: string; short: string }>;
  droppable: Set<string>;
};

/**
 * What the table says, sorted into its two kinds once per rows reading: every
 * card of a batch gets the same abbreviation list, which is what lets the
 * generator compile its pattern once for the batch (`stickerCaption.ts`). A
 * rows array is read from the cache and never changed, so it is the key.
 */
const tableOfRows = new WeakMap<ReadonlyArray<CaptionWordRow>, TableWords>();

function tableOf(rows: ReadonlyArray<CaptionWordRow>): TableWords {
  const known = tableOfRows.get(rows);
  if (known) return known;
  const table: TableWords = { abbreviations: [], droppable: new Set() };
  for (const row of rows) {
    if (row.kind === "abbreviation" && row.short) table.abbreviations.push({ key: row.key, short: row.short });
    else if (row.kind === "droppable") table.droppable.add(row.key);
  }
  tableOfRows.set(rows, table);
  return table;
}

/** A name as the title tells two names apart (`distinctNames`, generateListing.ts): any case, single spaces. */
function foldedName(name: string): string {
  return name.trim().split(/\s+/).join(" ").toLowerCase();
}

/**
 * The generator's words for one card: the table's abbreviations and droppable
 * words, and the short names of THIS card's own players that have one (read off
 * the player record by id, never by name), keyed by each name the card carries
 * for them, except a name another player of the card carries too. `players` is
 * every player of the card, with a short name or not, so that clash is seen. An empty table
 * is no words at all.
 */
export function captionWordsFromRows(
  rows: ReadonlyArray<CaptionWordRow>,
  players: ReadonlyArray<CardCaptionPlayer>,
): CaptionWords {
  const { abbreviations, droppable } = tableOf(rows);
  const playerShortNames = new Map<string, string>();
  for (const { playerId, names, short } of players) {
    if (short === undefined) continue;
    for (const name of names) {
      if (!name) continue;
      // A name another player of this card also carries (NB or printed) says no short name: the
      // generator finds a player by name, so it could not tell which of the two it meant.
      const said = foldedName(name);
      const sharedWithAnother = players.some(
        (other) => other.playerId !== playerId && other.names.some((n) => n !== undefined && foldedName(n) === said),
      );
      if (!sharedWithAnother) playerShortNames.set(name, short);
    }
  }
  return { abbreviations, droppable, playerShortNames };
}
