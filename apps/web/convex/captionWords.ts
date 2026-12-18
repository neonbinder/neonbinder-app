/**
 * NEO-856 — the sticker caption's word table, for Admin → Caption Words.
 *
 * Jason: "I would suggest we build a table in the admin section that holds
 * these accepted abbreviations for captions and only use those." And: "we will
 * need a list of 'droppable' words, Dual would be on that list ... We can add to
 * that list over time." Approved: Pete Crow-Armstrong -> PCA.
 *
 * Three kinds of row in the one table (`captionWords`, schema.ts):
 *  - `abbreviation`: a variant level's name and the short text for it;
 *  - `player`: a player's short name, used only when the last name makes the
 *    caption too long;
 *  - `droppable`: one word a caption may leave out of a variant level.
 *
 * Every function is `requireAdmin`. A saved caption is left alone when this
 * table changes (Jason, 2026-12-18): nothing here rewrites a card.
 */

import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import {
  CAPTION_WORDS_FULL_MESSAGE,
  CAPTION_WORD_GONE_MESSAGE,
  CAPTION_WORD_UNKNOWN_PLAYER_MESSAGE,
  CAPTION_WORD_WRONG_KIND_MESSAGE,
  MAX_CAPTION_WORDS,
  captionWordKey,
  droppableOneWordProblem,
  keyHeldMessage,
  normalizeCaptionShort,
  normalizeCaptionWordName,
  shortNotShorterProblem,
  type CaptionWordKind,
} from "./lib/captionWords";
import { loadCaptionWordRows } from "./lib/captionWordStore";
import { renderExistingPlayerCandidates } from "./players";

const listValidator = v.object({
  abbreviations: v.array(
    v.object({ id: v.id("captionWords"), name: v.string(), short: v.string() }),
  ),
  players: v.array(
    v.object({
      id: v.id("captionWords"),
      playerId: v.id("players"),
      playerName: v.string(),
      short: v.string(),
      /**
       * The facts the app already shows to tell namesakes apart (a birth year,
       * a ranked career line `Dodgers 2014–19 · Brewers 2020–21`), set ONLY on
       * a player whose name another listed player also has.
       */
      birthYear: v.optional(v.number()),
      careerSummary: v.optional(v.string()),
    }),
  ),
  droppable: v.array(v.object({ id: v.id("captionWords"), name: v.string() })),
});

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Every row, each list sorted by name. A row whose player is gone is left out.
 * Two listed players with one name also come with their birth year and career
 * line (`renderExistingPlayerCandidates`, the namesake lists' own reader), so the
 * screen can tell them apart; at most `MAX_CAPTION_WORDS` players, two team
 * reads each.
 */
export const list = query({
  args: {},
  returns: listValidator,
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await loadCaptionWordRows(ctx);
    const abbreviations: Array<{ id: Id<"captionWords">; name: string; short: string }> = [];
    const droppable: Array<{ id: Id<"captionWords">; name: string }> = [];
    const players: Array<{
      id: Id<"captionWords">;
      playerId: Id<"players">;
      playerName: string;
      short: string;
      birthYear?: number;
      careerSummary?: string;
    }> = [];
    const playerDocs = new Map<string, Doc<"players">>();
    for (const row of rows) {
      if (row.kind === "abbreviation" && row.name && row.short) {
        abbreviations.push({ id: row._id, name: row.name, short: row.short });
      } else if (row.kind === "droppable" && row.name) {
        droppable.push({ id: row._id, name: row.name });
      } else if (row.kind === "player" && row.playerId && row.short) {
        const player = await ctx.db.get(row.playerId);
        if (player) {
          players.push({ id: row._id, playerId: row.playerId, playerName: player.name, short: row.short });
          playerDocs.set(row.playerId as string, player);
        }
      }
    }
    abbreviations.sort(byName);
    droppable.sort(byName);
    players.sort((a, b) => byName({ name: a.playerName }, { name: b.playerName }));
    const sameName = players.filter((p) => players.some((o) => o.id !== p.id && o.playerName === p.playerName));
    if (sameName.length > 0) {
      const facts = await renderExistingPlayerCandidates(
        ctx,
        sameName.map((p) => playerDocs.get(p.playerId as string)!),
        "",
        new Set(),
        new Date().getFullYear(),
      );
      sameName.forEach((p, i) => {
        if (facts[i].birthYear !== undefined) p.birthYear = facts[i].birthYear;
        p.careerSummary = facts[i].careerSummary;
      });
    }
    return { abbreviations, players, droppable };
  },
});

/**
 * The row `id` names, when it is one of `kind`. A save with an `id` edits that
 * row; one without adds a row.
 */
async function ownRow(
  ctx: MutationCtx,
  kind: CaptionWordKind,
  id: Id<"captionWords"> | undefined,
): Promise<Doc<"captionWords"> | null> {
  if (id === undefined) return null;
  const row = await ctx.db.get(id);
  if (!row) throw new ConvexError(CAPTION_WORD_GONE_MESSAGE);
  if (row.kind !== kind) throw new ConvexError(CAPTION_WORD_WRONG_KIND_MESSAGE);
  return row;
}

/**
 * The write: refuses a key another row of the kind holds, and a new row past
 * the cap, then patches `own` or inserts. The read and the write are one
 * serialisable transaction, so two concurrent adds cannot both insert.
 */
async function writeRow(
  ctx: MutationCtx,
  kind: CaptionWordKind,
  own: Doc<"captionWords"> | null,
  key: string,
  heldName: string,
  fields: { name?: string; short?: string; playerId?: Id<"players"> },
): Promise<void> {
  const holder = await ctx.db
    .query("captionWords")
    .withIndex("by_kind_key", (q) => q.eq("kind", kind).eq("key", key))
    .first();
  if (holder && holder._id !== own?._id) {
    // The row already there, as the list shows it; a player row stores no name.
    throw new ConvexError(keyHeldMessage(kind, holder.name ?? heldName));
  }
  const lastUpdated = Date.now();
  if (own) {
    await ctx.db.patch(own._id, { key, ...fields, lastUpdated });
    return;
  }
  const rows = await ctx.db.query("captionWords").withIndex("by_kind_key").take(MAX_CAPTION_WORDS);
  if (rows.length >= MAX_CAPTION_WORDS) throw new ConvexError(CAPTION_WORDS_FULL_MESSAGE);
  await ctx.db.insert("captionWords", { kind, key, ...fields, lastUpdated });
}

export const saveAbbreviation = mutation({
  args: { id: v.optional(v.id("captionWords")), name: v.string(), short: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const name = normalizeCaptionWordName(args.name, "the name");
    if (!name.ok) throw new ConvexError(name.message);
    const short = normalizeCaptionShort(args.short);
    if (!short.ok) throw new ConvexError(short.message);
    const tooLong = shortNotShorterProblem(short.short, name.name);
    if (tooLong) throw new ConvexError(tooLong);
    const own = await ownRow(ctx, "abbreviation", args.id);
    await writeRow(ctx, "abbreviation", own, captionWordKey(name.name), name.name, {
      name: name.name,
      short: short.short,
    });
    return null;
  },
});

export const savePlayer = mutation({
  args: { id: v.optional(v.id("captionWords")), playerId: v.id("players"), short: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const short = normalizeCaptionShort(args.short);
    if (!short.ok) throw new ConvexError(short.message);
    const player = await ctx.db.get(args.playerId);
    if (!player) throw new ConvexError(CAPTION_WORD_UNKNOWN_PLAYER_MESSAGE);
    const tooLong = shortNotShorterProblem(short.short, player.name);
    if (tooLong) throw new ConvexError(tooLong);
    const own = await ownRow(ctx, "player", args.id);
    await writeRow(ctx, "player", own, args.playerId as string, player.name, {
      short: short.short,
      playerId: args.playerId,
    });
    return null;
  },
});

export const saveDroppable = mutation({
  args: { id: v.optional(v.id("captionWords")), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const name = normalizeCaptionWordName(args.name, "the word");
    if (!name.ok) throw new ConvexError(name.message);
    const oneWord = droppableOneWordProblem(name.name);
    if (oneWord) throw new ConvexError(oneWord);
    const own = await ownRow(ctx, "droppable", args.id);
    await writeRow(ctx, "droppable", own, captionWordKey(name.name), name.name, { name: name.name });
    return null;
  },
});

export const remove = mutation({
  args: { id: v.id("captionWords") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.id);
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});

/** The rows a fresh deployment starts with (Jason: "We can add to that list over time"). */
const STARTING_ABBREVIATIONS = [{ name: "Diamond King", short: "DK" }] as const;
const STARTING_DROPPABLE = ["Dual", "Refractor"] as const;
const STARTING_PLAYERS = [{ playerName: "Pete Crow-Armstrong", short: "PCA" }] as const;

/**
 * Run by hand after deploy: adds the starting rows that are not there yet and
 * says what it added and what it skipped. The player row is added only when
 * exactly one player row has the name.
 */
export const seedStartingRows = internalMutation({
  args: {},
  returns: v.object({ added: v.array(v.string()), skipped: v.array(v.string()) }),
  handler: async (ctx) => {
    const added: string[] = [];
    const skipped: string[] = [];
    const has = async (kind: CaptionWordKind, key: string) =>
      (await ctx.db
        .query("captionWords")
        .withIndex("by_kind_key", (q) => q.eq("kind", kind).eq("key", key))
        .first()) !== null;
    const count = async () =>
      (await ctx.db.query("captionWords").withIndex("by_kind_key").take(MAX_CAPTION_WORDS)).length;
    const add = async (
      label: string,
      kind: CaptionWordKind,
      key: string,
      fields: { name?: string; short?: string; playerId?: Id<"players"> },
    ) => {
      if (await has(kind, key)) skipped.push(`${label} (already there)`);
      else if ((await count()) >= MAX_CAPTION_WORDS) skipped.push(`${label} (table full)`);
      else {
        await ctx.db.insert("captionWords", { kind, key, ...fields, lastUpdated: Date.now() });
        added.push(label);
      }
    };
    for (const { name, short } of STARTING_ABBREVIATIONS) {
      await add(`abbreviation ${name} -> ${short}`, "abbreviation", captionWordKey(name), { name, short });
    }
    for (const name of STARTING_DROPPABLE) {
      await add(`droppable ${name}`, "droppable", captionWordKey(name), { name });
    }
    for (const { playerName, short } of STARTING_PLAYERS) {
      const label = `player ${playerName} -> ${short}`;
      const matches = await ctx.db
        .query("players")
        .withIndex("by_name_normalized", (q) => q.eq("nameNormalized", normalizeEntityName(playerName)))
        .take(2);
      if (matches.length !== 1) {
        skipped.push(`${label} (${matches.length === 0 ? "no player has that name" : "more than one player has that name"})`);
        continue;
      }
      await add(label, "player", matches[0]._id as string, { short, playerId: matches[0]._id });
    }
    return { added, skipped };
  },
});
