/**
 * NEO-856 — the ONLY reader of the `captionWords` table for a caption.
 *
 * Every caption writer reads the table once per transaction through
 * `CaptionWordRowsCache` (the `attributeTags` pattern) and hands the generator
 * a `CaptionWords` (`captionWordsFromRows`): the generator stays pure. The
 * admin list and the one writer (`captionWords.ts`) read through
 * `loadCaptionWordRows` too.
 *
 * A leaf module on purpose (types and the pure lib only): the stored-card reader
 * that calls it sits in an import chain with `players.ts` and
 * `selectorOptions.ts`.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { MAX_CAPTION_WORDS } from "./captionWords";
import type { CaptionWords } from "./stickerCaption";

/** All a reader needs: the database's `query`. */
export type CaptionWordReadCtx = { db: Pick<QueryCtx["db"], "query"> };

/** What a caption reads of a row. */
export type CaptionWordRow = Pick<
  Doc<"captionWords">,
  "kind" | "key" | "short" | "playerId"
>;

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
 * One transaction's reading of the table: read once, on the first caption that
 * needs it, and shared by every card the transaction captions. Never shared
 * across transactions: a later page must see a later save.
 */
export type CaptionWordRowsCache = { rows?: CaptionWordRow[] };

export function newCaptionWordRowsCache(): CaptionWordRowsCache {
  return {};
}

/** The table's rows through `cache` (one read per cache). */
export async function captionWordRows(
  ctx: CaptionWordReadCtx,
  cache?: CaptionWordRowsCache,
): Promise<CaptionWordRow[]> {
  if (cache?.rows) return cache.rows;
  const rows = (await loadCaptionWordRows(ctx)).map(({ kind, key, short, playerId }) => ({
    kind,
    key,
    short,
    playerId,
  }));
  if (cache) cache.rows = rows;
  return rows;
}

/** One of a card's own players, and every name the card's inputs carry for them. */
export type CardCaptionPlayer = { playerId: string; names: ReadonlyArray<string | undefined> };

/**
 * A new card's own players as `captionWordsFromRows` takes them: every id,
 * with the NB name `playerNames` holds at its index (only when the two lists
 * line up, as the writers' helpers return them) and each name printed on the
 * card for it.
 */
export function cardCaptionPlayers(card: {
  playerIds?: ReadonlyArray<Id<"players">>;
  playerLinks?: ReadonlyArray<{ playerId: Id<"players">; nameOnCard: string }>;
  playerNames?: ReadonlyArray<string>;
}): CardCaptionPlayer[] {
  const ids = card.playerIds ?? [];
  const aligned = card.playerNames !== undefined && card.playerNames.length === ids.length;
  return ids.map((playerId, index) => ({
    playerId: playerId as string,
    names: [
      aligned ? card.playerNames?.[index] : undefined,
      ...(card.playerLinks ?? []).filter((l) => l.playerId === playerId).map((l) => l.nameOnCard),
    ],
  }));
}

type TableWords = {
  abbreviations: Array<{ key: string; short: string }>;
  droppable: Set<string>;
  shortByPlayer: Map<string, string>;
};

/**
 * What the table says, sorted into its three kinds once per rows reading: every
 * card of a batch gets the same abbreviation list, which is what lets the
 * generator compile its pattern once for the batch (`stickerCaption.ts`). A
 * rows array is read from the cache and never changed, so it is the key.
 */
const tableOfRows = new WeakMap<ReadonlyArray<CaptionWordRow>, TableWords>();

function tableOf(rows: ReadonlyArray<CaptionWordRow>): TableWords {
  const known = tableOfRows.get(rows);
  if (known) return known;
  const table: TableWords = { abbreviations: [], droppable: new Set(), shortByPlayer: new Map() };
  for (const row of rows) {
    if (row.kind === "abbreviation" && row.short) table.abbreviations.push({ key: row.key, short: row.short });
    else if (row.kind === "droppable") table.droppable.add(row.key);
    else if (row.kind === "player" && row.short) table.shortByPlayer.set(row.key, row.short);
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
 * words, and the short names of THIS card's own players that have a row (found
 * by player id, never by name), keyed by each name the card carries for them,
 * except a name another player of the card carries too. `players` is every
 * player of the card, with a row or not, so that clash is seen. An empty table
 * is no words at all.
 */
export function captionWordsFromRows(
  rows: ReadonlyArray<CaptionWordRow>,
  players: ReadonlyArray<CardCaptionPlayer>,
): CaptionWords {
  const { abbreviations, droppable, shortByPlayer } = tableOf(rows);
  const playerShortNames = new Map<string, string>();
  for (const { playerId, names } of players) {
    const short = shortByPlayer.get(playerId);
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

/**
 * A player merge: the merged-away player's short name row moves to the survivor,
 * unless the survivor already has one (the survivor's own is kept and the other
 * is deleted), so no row names a player that is gone.
 */
export async function movePlayerCaptionWord(
  ctx: MutationCtx,
  fromId: Id<"players">,
  toId: Id<"players">,
): Promise<void> {
  const from = await ctx.db
    .query("captionWords")
    .withIndex("by_kind_key", (q) => q.eq("kind", "player").eq("key", fromId as string))
    .first();
  if (!from) return;
  const survivor = await ctx.db
    .query("captionWords")
    .withIndex("by_kind_key", (q) => q.eq("kind", "player").eq("key", toId as string))
    .first();
  if (survivor) await ctx.db.delete(from._id);
  else await ctx.db.patch(from._id, { key: toId as string, playerId: toId, lastUpdated: Date.now() });
}
