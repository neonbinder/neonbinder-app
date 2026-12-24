/**
 * NEO-726 — `playerMerge`: merge a duplicate player into the one to keep.
 *
 * `mergePreview` reads two rows and writes nothing; `mergeStep` does one
 * bounded page of the move and says where the client goes next. Pinned here
 * (the planner's own rules are in `lib/playerMergePlan.test.ts`):
 *
 *   - cards: the id swaps in place in `playerIds` and `playerLinks`, a repeat is
 *     dropped (first wins), `nameOnCard` is never touched, both link tables
 *     follow, a cameo that is now the card's player is dropped, the description
 *     follows only when it is the builder's, the title never changes;
 *   - "Player on every card" defaults are rewritten along the moved cards'
 *     chains (cameo cards too), and left dangling elsewhere;
 *   - smart-binder rules swap and de-duplicate, and their fits are rescheduled;
 *   - the merged-away player's MLB questions go and other questions list the
 *     kept player as a candidate;
 *   - finish: facts merge onto the kept row, the merged-away row and its alias
 *     and sport rows are deleted; a card linked since hands back to `cards`; a
 *     repeat is `merged` with 0 moved; a changed fingerprint writes nothing;
 *   - admin only; a 50-card page stays inside the transaction budget.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import {
  MERGE_CARD_PAGE,
  MERGE_PLAYER_CHANGED,
  MERGE_PLAYER_MISSING,
  mergeCameosStep,
  mergeCardsStep,
} from "./playerMerge";
import { syncCardPlayerLinks } from "./cardPlayerLinks";
import { deleteOrphanCameoLink } from "./cardSecondaryPlayers";
import { syncPlayerAliases, syncPlayerSports } from "./players";
import { generateListingDescription } from "./features/generateListing";
import { listingInputsForStoredCard } from "./storedCardTitle";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { insertTestCard } from "../lib/testing/card-row";
import { addPlayer, addTeam, seedTidyWorld, type TidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_merge_admin", role: "admin" };
const MEMBER = { subject: "user_merge_member" };
type T = ReturnType<typeof convexTest>;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  vi.restoreAllMocks();
  for (const t of live.splice(0)) await cancelScheduled(t);
});

type World = TidyWorld & {
  keep: Id<"players">;
  away: Id<"players">;
  other: Id<"players">;
  football: Id<"selectorOptions">;
};

async function world(
  t: T,
  keepExtra: Partial<Doc<"players">> = {},
  awayExtra: Partial<Doc<"players">> = {},
): Promise<World> {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const keep = await addPlayer(ctx, w, "Enrique Bradfield Jr.", undefined, keepExtra);
    const away = await addPlayer(ctx, w, "Enrique Bradfield", undefined, awayExtra);
    const other = await addPlayer(ctx, w, "Vincent Jackson");
    const football = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    return { ...w, keep, away, other, football };
  });
}

type CardSeed = {
  number: string;
  players: Array<{ id: Id<"players">; name: string }>;
  cameos?: Array<Id<"players">>;
  leaf?: Id<"selectorOptions">;
  extra?: Record<string, unknown>;
};

/** A card with its `cardPlayerLinks` / `cardSecondaryPlayerLinks` rows, as the writers leave it. */
async function addCard(t: T, w: World, seed: CardSeed): Promise<Id<"cardChecklist">> {
  return t.run(async (ctx) => {
    const playerIds = seed.players.map((p) => p.id);
    const cardId = await insertTestCard(ctx, {
      selectorOptionId: seed.leaf ?? w.base,
      cardNumber: seed.number,
      cardName: `Card #${seed.number}`,
      platformData: {},
      sortOrder: Number(seed.number) || 0,
      lastUpdated: 1,
      listingTitle: `Original title ${seed.number}`,
      playerIds,
      playerLinks: seed.players.map((p) => ({ playerId: p.id, nameOnCard: p.name })),
      ...(seed.cameos ? { secondaryPlayerIds: seed.cameos } : {}),
      ...(seed.extra ?? {}),
    } as never);
    await syncCardPlayerLinks(ctx as never, cardId, playerIds, w.sport);
    for (const playerId of seed.cameos ?? []) {
      await ctx.db.insert("cardSecondaryPlayerLinks", { cardChecklistId: cardId, playerId, sportId: w.sport });
    }
    return cardId;
  });
}

const get = <K extends "cardChecklist" | "players" | "selectorOptions" | "collectionContainers">(
  t: T,
  id: Id<K>,
) => t.run((ctx) => ctx.db.get(id as never)) as Promise<Doc<K> | null>;

const preview = (t: T, w: World, keepId = w.keep, mergeId = w.away) =>
  t.withIdentity(ADMIN).query(api.playerMerge.mergePreview, { keepId, mergeId });

type Phase = "cards" | "cameos" | "binders" | "questions" | "finish";
const step = (
  t: T,
  w: World,
  fingerprint: string,
  phase: Phase,
  cursor: string | null = null,
  ids: { keepId?: Id<"players">; mergeId?: Id<"players"> } = {},
) =>
  t.withIdentity(ADMIN).mutation(api.playerMerge.mergeStep, {
    keepId: ids.keepId ?? w.keep,
    mergeId: ids.mergeId ?? w.away,
    fingerprint,
    phase,
    cursor,
  });

/** What the client does: preview, then step along `next` until merged. */
async function runMerge(t: T, w: World) {
  const p = (await preview(t, w))!;
  const trail: Array<{ phase: Phase; moved: number }> = [];
  let next: { phase: Phase; cursor: string | null } | null = { phase: "cards", cursor: null };
  let status = "working";
  for (let i = 0; next && i < 50; i++) {
    const out: Awaited<ReturnType<typeof step>> = await step(t, w, p.fingerprint, next.phase, next.cursor);
    trail.push({ phase: next.phase, moved: out.moved });
    status = out.status;
    next = out.next as typeof next;
  }
  return { status, trail, fingerprint: p.fingerprint };
}

const rows = <TName extends "cardPlayerLinks" | "cardSecondaryPlayerLinks" | "playerAliases" | "playerSports" | "mlbSyncSuggestions" | "collectionBinderFitsState">(
  t: T,
  table: TName,
) => t.run((ctx) => ctx.db.query(table).collect()) as Promise<Array<Doc<TName>>>;

const BRAD = "Enrique Bradfield Jr.";
const BRAD_OLD = "Enrique Bradfield";

describe("mergeStep: cards", () => {
  test("the merged-away id is swapped in place in playerIds and playerLinks, and nameOnCard is not touched", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, {
      number: "1",
      players: [
        { id: w.other, name: "V. Jackson" },
        { id: w.away, name: "E. Bradfield" },
      ],
    });
    await runMerge(t, w);
    const c = (await get(t, id))!;
    expect(c.playerIds).toEqual([w.other, w.keep]);
    expect(c.playerLinks).toEqual([
      { playerId: w.other, nameOnCard: "V. Jackson" },
      { playerId: w.keep, nameOnCard: "E. Bradfield" },
    ]);
  });

  test("a card that already carries the kept player ends with it once, the first place and spelling winning", async () => {
    const t = newT();
    const w = await world(t);
    const keepFirst = await addCard(t, w, {
      number: "1",
      players: [
        { id: w.keep, name: "Kept Spelling" },
        { id: w.away, name: "Away Spelling" },
      ],
    });
    const awayFirst = await addCard(t, w, {
      number: "2",
      players: [
        { id: w.away, name: "Away Spelling" },
        { id: w.keep, name: "Kept Spelling" },
      ],
    });
    await runMerge(t, w);
    const a = (await get(t, keepFirst))!;
    expect(a.playerIds).toEqual([w.keep]);
    expect(a.playerLinks).toEqual([{ playerId: w.keep, nameOnCard: "Kept Spelling" }]);
    const b = (await get(t, awayFirst))!;
    expect(b.playerIds).toEqual([w.keep]);
    expect(b.playerLinks).toEqual([{ playerId: w.keep, nameOnCard: "Away Spelling" }]);
  });

  test("the index follows: no cardPlayerLinks row names the merged-away player, the kept player has each card once", async () => {
    const t = newT();
    const w = await world(t);
    const both = await addCard(t, w, {
      number: "1",
      players: [
        { id: w.keep, name: BRAD },
        { id: w.away, name: BRAD },
      ],
    });
    const solo = await addCard(t, w, { number: "2", players: [{ id: w.away, name: BRAD }] });
    await runMerge(t, w);
    const links = await rows(t, "cardPlayerLinks");
    expect(links.filter((l) => l.playerId === w.away)).toEqual([]);
    expect(links.filter((l) => l.playerId === w.keep).map((l) => l.cardChecklistId).sort()).toEqual(
      [both, solo].sort(),
    );
  });

  test("the card's listing title is left as it was", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await runMerge(t, w);
    expect((await get(t, id))!.listingTitle).toBe("Original title 1");
  });

  test("a description that is the builder's follows the kept player; a hand-written one stays", async () => {
    const t = newT();
    const w = await world(t);
    const builders = await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    const handWritten = await addCard(t, w, {
      number: "2",
      players: [{ id: w.away, name: BRAD_OLD }],
      extra: { listingDescription: "Mint. Ships in a top loader." },
    });
    await t.run(async (ctx) => {
      const card = (await ctx.db.get(builders))!;
      const text = generateListingDescription((await listingInputsForStoredCard(ctx, card)).inputs);
      await ctx.db.patch(builders, { listingDescription: text });
    });
    const before = (await get(t, builders))!.listingDescription!;
    expect(before).toContain(BRAD_OLD);

    await runMerge(t, w);

    const after = (await get(t, builders))!.listingDescription!;
    expect(after).not.toBe(before);
    expect(after).toContain(BRAD);
    expect((await get(t, handWritten))!.listingDescription).toBe("Mint. Ships in a top loader.");
  });

  test("a cameo that is the card's player after the swap is dropped, in the card and in the cameo index", async () => {
    const t = newT();
    const w = await world(t);
    // The card's player is the merged-away row; the kept player is a cameo on it.
    const id = await addCard(t, w, {
      number: "1",
      players: [{ id: w.away, name: BRAD_OLD }],
      cameos: [w.keep, w.other],
    });
    await runMerge(t, w);
    const c = (await get(t, id))!;
    expect(c.playerIds).toEqual([w.keep]);
    expect(c.secondaryPlayerIds).toEqual([w.other]);
    const cameoLinks = await rows(t, "cardSecondaryPlayerLinks");
    expect(cameoLinks.map((l) => l.playerId)).toEqual([w.other]);
  });

  test("a card that names the merged-away player only as a cameo has the kept player there instead, in both tables", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, { number: "1", players: [{ id: w.other, name: "V. Jackson" }], cameos: [w.away] });
    const run = await runMerge(t, w);
    const c = (await get(t, id))!;
    expect(c.secondaryPlayerIds).toEqual([w.keep]);
    expect(c.playerIds).toEqual([w.other]);
    expect((await rows(t, "cardSecondaryPlayerLinks")).map((l) => l.playerId)).toEqual([w.keep]);
    expect(run.trail.find((s) => s.phase === "cameos")!.moved).toBe(1);
  });

  test("a card page is 50 cards: a bigger load is more than one cards step, then the cameos phase", async () => {
    const t = newT();
    const w = await world(t);
    for (let i = 1; i <= MERGE_CARD_PAGE + 2; i++) {
      await addCard(t, w, { number: String(i), players: [{ id: w.away, name: BRAD_OLD }] });
    }
    const p = (await preview(t, w))!;
    const first = await step(t, w, p.fingerprint, "cards");
    expect(first).toEqual({ status: "working", next: { phase: "cards", cursor: null }, moved: MERGE_CARD_PAGE });
    const second = await step(t, w, p.fingerprint, "cards");
    expect(second).toEqual({ status: "working", next: { phase: "cameos", cursor: null }, moved: 2 });
  });

  test("a link row whose card is gone is removed so the loop ends, and counts as nothing moved", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    const real = await addCard(t, w, { number: "2", players: [{ id: w.away, name: BRAD_OLD }] });
    await t.run((ctx) => ctx.db.delete(id));
    const p = (await preview(t, w))!;
    const out = await step(t, w, p.fingerprint, "cards");
    expect(out.moved).toBe(1);
    expect(out.next).toEqual({ phase: "cameos", cursor: null });
    expect((await rows(t, "cardPlayerLinks")).map((l) => l.cardChecklistId)).toEqual([real]);
  });

  test("a cameo link row whose card is gone is removed so the loop ends", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, { number: "1", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    await t.run((ctx) => ctx.db.delete(id));
    const p = (await preview(t, w))!;
    const out = await step(t, w, p.fingerprint, "cameos");
    expect(out).toEqual({ status: "working", next: { phase: "binders", cursor: null }, moved: 0 });
    expect(await rows(t, "cardSecondaryPlayerLinks")).toEqual([]);
  });

  test("deleteOrphanCameoLink removes a row only when its card is gone", async () => {
    const t = newT();
    const w = await world(t);
    const live = await addCard(t, w, { number: "1", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    const gone = await addCard(t, w, { number: "2", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    await t.run((ctx) => ctx.db.delete(gone));
    const [liveRow, goneRow] = [
      (await rows(t, "cardSecondaryPlayerLinks")).find((l) => l.cardChecklistId === live)!,
      (await rows(t, "cardSecondaryPlayerLinks")).find((l) => l.cardChecklistId === gone)!,
    ];
    const outcomes = await t.run(async (ctx) => [
      await deleteOrphanCameoLink(ctx, liveRow._id),
      await deleteOrphanCameoLink(ctx, goneRow._id),
      await deleteOrphanCameoLink(ctx, goneRow._id),
    ]);
    expect(outcomes).toEqual([false, true, false]);
    expect((await rows(t, "cardSecondaryPlayerLinks")).map((l) => l.cardChecklistId)).toEqual([live]);
  });

  test("a rerun after a partial run resumes: cards already moved are not touched again", async () => {
    const t = newT();
    const w = await world(t);
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    const p = (await preview(t, w))!;
    expect((await step(t, w, p.fingerprint, "cards")).moved).toBe(1);
    expect((await step(t, w, p.fingerprint, "cards")).moved).toBe(0);
  });
});

describe("mergeStep: the 'Player on every card' defaults", () => {
  test("every row on a moved card's chain that stores the merged-away player stores the kept one", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.set, { defaultPlayerIds: [w.away] });
      await ctx.db.patch(w.base, { defaultCameoIds: [w.away, w.other] });
    });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await runMerge(t, w);
    expect((await get(t, w.set))!.defaultPlayerIds).toEqual([w.keep]);
    expect((await get(t, w.base))!.defaultCameoIds).toEqual([w.keep, w.other]);
  });

  test("a chain default is rewritten for a moved cameo card too", async () => {
    const t = newT();
    const w = await world(t);
    await t.run((ctx) => ctx.db.patch(w.set, { defaultCameoIds: [w.away] }));
    await addCard(t, w, { number: "1", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    await runMerge(t, w);
    expect((await get(t, w.set))!.defaultCameoIds).toEqual([w.keep]);
  });

  test("a default whose kept player is already the row's cameo, or its player, is not stored twice", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.set, { defaultPlayerIds: [w.keep], defaultCameoIds: [w.away, w.other] });
    });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await runMerge(t, w);
    const set = (await get(t, w.set))!;
    expect(set.defaultPlayerIds).toEqual([w.keep]);
    expect(set.defaultCameoIds).toEqual([w.other]);
  });

  test("a row with no moved card beneath it keeps its default (the reader drops a missing id)", async () => {
    const t = newT();
    const w = await world(t);
    const elsewhere = await t.run(async (ctx) => {
      const set = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Unrelated",
        parentId: w.brand,
        platformData: {},
        children: [],
        lastUpdated: 1,
        defaultPlayerIds: [w.away],
      });
      return set;
    });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await runMerge(t, w);
    expect((await get(t, elsewhere))!.defaultPlayerIds).toEqual([w.away]);
  });
});

describe("mergeStep: smart binders", () => {
  const rule = (...playerIds: Array<Id<"players">>) => ({
    version: 1 as const,
    match: "all" as const,
    terms: [{ test: { kind: "player" as const, playerIds } }],
  });
  const binder = (t: T, name: string, r?: ReturnType<typeof rule>) =>
    t.run((ctx) =>
      ctx.db.insert("collectionContainers", {
        ownerId: "collector_1",
        kind: "binder",
        name,
        lastUpdated: 1,
        ...(r ? { rule: r } : {}),
      } as never),
    );

  test("a rule naming the merged-away player names the kept one, deduplicated, and its fits are rescheduled", async () => {
    const t = newT();
    const w = await world(t);
    const swapped = await binder(t, "A", rule(w.away, w.other));
    const doubled = await binder(t, "B", rule(w.keep, w.away));
    const untouched = await binder(t, "C", rule(w.other));
    const plain = await binder(t, "D");
    await runMerge(t, w);
    const terms = async (id: Id<"collectionContainers">) =>
      ((await get(t, id))!.rule?.terms[0].test as { playerIds: Array<Id<"players">> } | undefined)?.playerIds;
    expect(await terms(swapped)).toEqual([w.keep, w.other]);
    expect(await terms(doubled)).toEqual([w.keep]);
    expect(await terms(untouched)).toEqual([w.other]);
    expect((await get(t, plain))!.rule).toBeUndefined();
    // Only the two rewritten binders were queued for a recompute.
    const states = await rows(t, "collectionBinderFitsState");
    expect(states.map((s) => s.binderId).sort()).toEqual([swapped, doubled].sort());
    expect(states.every((s) => s.pending === true)).toBe(true);
    expect((await get(t, untouched))!.lastUpdated).toBe(1);
  });

  test("the binders phase reports how many rules it rewrote", async () => {
    const t = newT();
    const w = await world(t);
    await binder(t, "A", rule(w.away));
    const p = (await preview(t, w))!;
    const out = await step(t, w, p.fingerprint, "binders");
    expect(out.moved).toBe(1);
    expect(out.next).toEqual({ phase: "questions", cursor: null });
  });
});

describe("mergeStep: MLB questions", () => {
  const identity = (targetId: Id<"players">, other: Array<Id<"players">>, mlbamId: number) => ({
    kind: "playerIdentity" as const,
    targetId,
    season: 2026,
    reason: "nameTie" as const,
    mlbamId,
    mlbName: "Someone",
    otherPlayerIds: other,
    updatedAt: 1,
  });

  test("the merged-away player's own questions of every player kind are deleted; others' stay", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("mlbSyncSuggestions", { kind: "playerName", targetId: w.away, season: 2026, mlbName: "X", updatedAt: 1 });
      await ctx.db.insert("mlbSyncSuggestions", { kind: "playerBirthDate", targetId: w.away, season: 2026, mlbBirthDate: "2001-01-01", updatedAt: 1 });
      await ctx.db.insert("mlbSyncSuggestions", identity(w.away, [], 11));
      await ctx.db.insert("mlbSyncSuggestions", { kind: "managerPlayingOverlap", targetId: w.away, season: 2026, teamId: w.padres, playingStints: [], updatedAt: 1 });
      await ctx.db.insert("mlbSyncSuggestions", { kind: "playerName", targetId: w.other, season: 2026, mlbName: "Y", updatedAt: 1 });
    });
    await runMerge(t, w);
    const left = await rows(t, "mlbSyncSuggestions");
    expect(left).toHaveLength(1);
    expect(left[0].targetId).toBe(w.other);
  });

  test("another question that lists the merged-away player lists the kept player in the same place, once", async () => {
    const t = newT();
    const w = await world(t);
    const third = await t.run((ctx) => addPlayer(ctx, w, "Third Person"));
    await t.run(async (ctx) => {
      await ctx.db.insert("mlbSyncSuggestions", identity(w.other, [w.away, third], 21));
      await ctx.db.insert("mlbSyncSuggestions", identity(third, [w.keep, w.away], 22));
    });
    await runMerge(t, w);
    const byMlb = new Map((await rows(t, "mlbSyncSuggestions")).map((r) => [r.kind === "playerIdentity" ? r.mlbamId : 0, r]));
    const ids = (n: number) => {
      const r = byMlb.get(n)!;
      return r.kind === "playerIdentity" ? r.otherPlayerIds : [];
    };
    expect(ids(21)).toEqual([w.keep, third]);
    expect(ids(22)).toEqual([w.keep]);
  });

  test("a candidate that becomes the question's own player is dropped from its list", async () => {
    const t = newT();
    const w = await world(t);
    await t.run((ctx) => ctx.db.insert("mlbSyncSuggestions", identity(w.keep, [w.away, w.other], 31)));
    await runMerge(t, w);
    const [row] = await rows(t, "mlbSyncSuggestions");
    expect(row.kind === "playerIdentity" && row.otherPlayerIds).toEqual([w.other]);
  });
});

const patchPlayer = (t: T, id: Id<"players">, fields: Partial<Doc<"players">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const player = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));

describe("mergeStep: finish", () => {
  test("the merged-away row, its alias rows and sport rows go; its facts, name, stints and sports are on the kept row", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.away, {
      birthYear: 2001,
      isHallOfFame: true,
      aliases: ["Quique"],
      teamYears: [{ teamId: w.padres, fromYear: 2024, toYear: 2025 }],
      externalIds: { wikidataId: "Q42" },
    });
    await patchPlayer(t, w.keep, { teamYears: [{ teamId: w.mets, fromYear: 2026 }] });
    await t.run(async (ctx) => {
      await syncPlayerAliases(ctx as never, { playerId: w.away });
      await syncPlayerSports(ctx as never, w.away, [w.football]);
    });

    const out = await runMerge(t, w);

    expect(out.status).toBe("merged");
    expect(await player(t, w.away)).toBeNull();
    const kept = (await player(t, w.keep))!;
    expect(kept.name).toBe(BRAD);
    expect(kept.birthYear).toBe(2001);
    expect(kept.isHallOfFame).toBe(true);
    expect(kept.externalIds?.wikidataId).toBe("Q42");
    expect(kept.aliases).toEqual(["Quique", BRAD_OLD]);
    expect(kept.teamYears).toEqual([
      { teamId: w.padres, fromYear: 2024, toYear: 2025 },
      { teamId: w.mets, fromYear: 2026 },
    ]);
    expect(kept.alsoSportIds).toEqual([w.football]);
    const sports = await rows(t, "playerSports");
    expect(sports.map((r) => [r.playerId, r.sportId])).toEqual([[w.keep, w.football]]);
    const aliasRows = await rows(t, "playerAliases");
    // The kept row's alias index answers the merged-away name in every sport it plays.
    const normalized = aliasRows.filter((r) => r.playerId === w.keep).map((r) => r.aliasNormalized);
    expect(new Set(normalized).size).toBe(2);
    expect(aliasRows.filter((r) => r.playerId === w.keep).map((r) => r.sportId).sort()).toEqual(
      [w.sport, w.sport, w.football, w.football].sort(),
    );
  });

  test("a merged-away row with aliases and no extra sport leaves no alias row behind", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.away, { aliases: ["Quique"] });
    await t.run((ctx) => syncPlayerAliases(ctx as never, { playerId: w.away }));
    expect((await rows(t, "playerAliases")).filter((r) => r.playerId === w.away)).toHaveLength(1);
    await runMerge(t, w);
    expect((await rows(t, "playerAliases")).filter((r) => r.playerId === w.away)).toEqual([]);
  });

  test("a merged-away row with aliases AND an extra sport leaves no alias row behind", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.away, { aliases: ["Quique"] });
    await t.run(async (ctx) => {
      await syncPlayerSports(ctx as never, w.away, [w.football]);
      await syncPlayerAliases(ctx as never, { playerId: w.away });
    });
    await runMerge(t, w);
    expect((await rows(t, "playerAliases")).filter((r) => r.playerId === w.away)).toEqual([]);
  });

  test("the kept value wins and nothing of the merged-away row's overwrites it", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { birthYear: 2001, birthDate: "2001-03-04", isHallOfFame: false, externalIds: { wikidataId: "Q1" } });
    await patchPlayer(t, w.away, { birthYear: 2002, birthDate: "2002-03-04", isHallOfFame: true, externalIds: { wikidataId: "Q1" } });
    await runMerge(t, w);
    const kept = (await player(t, w.keep))!;
    expect(kept).toMatchObject({ birthYear: 2001, birthDate: "2001-03-04", isHallOfFame: false });
    expect(kept.externalIds).toEqual({ wikidataId: "Q1" });
  });

  test("NEO-792: country, career years and league follow birthYear's rule, and a gained league re-settles the cards", async () => {
    const t = newT();
    const w = await world(t);
    const [atp, wta] = await t.run(async (ctx) => {
      const league = (name: string) =>
        ctx.db.insert("leagues", {
          level: "major",
          name,
          nameNormalized: name.toLowerCase(),
          sportId: w.sport,
          lastUpdated: 1,
        });
      return [await league("ATP"), await league("WTA")] as const;
    });
    // Kept holds a country and a league; the merged-away row differs on both,
    // and holds career years the kept row lacks.
    await patchPlayer(t, w.keep, { country: "Spain", leagueId: atp });
    await patchPlayer(t, w.away, { country: "Mallorca", leagueId: wta, careerYears: { from: 2001, to: 2022 } });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });

    const p = (await preview(t, w))!;
    expect(p.conflicts.map((c) => c.field)).toEqual(["Country", "League"]);
    expect(p.conflicts[1]).toEqual({ field: "League", kept: "ATP", dropped: "WTA" });
    expect(p.result).toMatchObject({ country: "Spain", league: "ATP", careerYears: { from: 2001, to: 2022 } });
    expect(p.merge).toMatchObject({ country: "Mallorca", league: "WTA" });
    expect(p.keep.careerYears).toBeNull();

    await runMerge(t, w);
    const kept = (await player(t, w.keep))!;
    expect(kept).toMatchObject({ country: "Spain", leagueId: atp, careerYears: { from: 2001, to: 2022 } });
    // The kept league did not change, so nothing is re-settled.
    const jobs = async () =>
      (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
        f.name.includes("recomputePlayerCards"),
      );
    expect(await jobs()).toEqual([]);
  });

  test("NEO-792: a league the kept player gains schedules the recompute for the cards now on it", async () => {
    const t = newT();
    const w = await world(t);
    const wta = await t.run((ctx) =>
      ctx.db.insert("leagues", { level: "major", name: "WTA", nameNormalized: "wta", sportId: w.sport, lastUpdated: 1 }),
    );
    await patchPlayer(t, w.away, { leagueId: wta });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await runMerge(t, w);
    expect((await player(t, w.keep))!.leagueId).toBe(wta);
    const jobs = (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
      f.name.includes("recomputePlayerCards"),
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0].args[0]).toEqual({ playerId: w.keep });
  });

  test("NEO-792: a league in another sport than the kept row's does not move, and is a conflict line", async () => {
    const t = newT();
    const w = await world(t);
    const foreign = await t.run((ctx) =>
      ctx.db.insert("leagues", { level: "major", name: "NFL", nameNormalized: "nfl", sportId: w.football, lastUpdated: 1 }),
    );
    await patchPlayer(t, w.away, { leagueId: foreign });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });

    const p = (await preview(t, w))!;
    expect(p.conflicts).toEqual([{ field: "League", kept: "None", dropped: "NFL" }]);
    expect(p.result.league).toBeNull();

    await runMerge(t, w);
    expect((await player(t, w.keep))!.leagueId).toBeUndefined();
    const jobs = (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
      f.name.includes("recomputePlayerCards"),
    );
    expect(jobs).toEqual([]);
  });

  test("the MLB id moves when the kept row has none, beside the kept row's other ids", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { externalIds: { wikidataId: "Q1" } });
    await patchPlayer(t, w.away, { externalIds: { mlbamId: 700001 } });
    await runMerge(t, w);
    expect((await player(t, w.keep))!.externalIds).toEqual({ wikidataId: "Q1", mlbamId: 700001 });
    const holders = await t.run((ctx) =>
      ctx.db.query("players").withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", 700001)).collect(),
    );
    expect(holders.map((p) => p._id)).toEqual([w.keep]);
  });

  test("two different MLB links, or two different Wikidata ids, refuse every step and write nothing", async () => {
    for (const [keepIds, awayIds, text] of [
      [{ mlbamId: 700001 }, { mlbamId: 700002 }, /different MLB players/],
      [{ wikidataId: "Q1" }, { wikidataId: "Q2" }, /different Wikidata ids/],
    ] as const) {
      const t = newT();
      const w = await world(t);
      await patchPlayer(t, w.keep, { externalIds: keepIds });
      await patchPlayer(t, w.away, { externalIds: awayIds });
      const cardId = await addCard(t, w, { number: "1", players: [{ id: w.away, name: "E. Bradfield" }] });
      const p = (await preview(t, w))!;
      expect(p.refusal).toMatch(text);
      if ("mlbamId" in keepIds) expect(JSON.stringify(p)).not.toMatch(/70000[12]/);
      for (const phase of ["cards", "finish"] as const) {
        const err = await step(t, w, p.fingerprint, phase).then(
          () => null,
          (e: unknown) => e as Error,
        );
        expect(err?.message).toMatch(text);
        if ("mlbamId" in keepIds) expect(err!.message).not.toMatch(/70000[12]/);
        // No card link moved: the card still names the merged-away player.
        expect((await get(t, cardId))!.playerIds).toEqual([w.away]);
      }
      expect(await player(t, w.away)).not.toBeNull();
      expect((await player(t, w.keep))!.externalIds).toEqual(keepIds);
    }
  });

  test("a link only the merged-away row has still moves", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { externalIds: { wikidataId: "Q1" } });
    await patchPlayer(t, w.away, { externalIds: { mlbamId: 700002 } });
    const p = (await preview(t, w))!;
    expect(p.refusal).toBeUndefined();
    await runMerge(t, w);
    expect((await player(t, w.keep))!.externalIds).toEqual({ wikidataId: "Q1", mlbamId: 700002 });
  });

  test("a birth date that moves and contradicts the kept birth year raises the birth-year question", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { birthYear: 2001 });
    await patchPlayer(t, w.away, { birthDate: "2002-03-04" });
    await runMerge(t, w);
    const questions = await rows(t, "mlbSyncSuggestions");
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ kind: "playerBirthDate", targetId: w.keep });
    expect((questions[0] as { mlbBirthDate?: string }).mlbBirthDate).toBeUndefined();
  });

  test("a birth date that moves and agrees with the kept birth year raises nothing", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { birthYear: 2001 });
    await patchPlayer(t, w.away, { birthDate: "2001-03-04" });
    await runMerge(t, w);
    expect(await rows(t, "mlbSyncSuggestions")).toEqual([]);
  });

  test("no birth date moved: a contradiction the kept row already held is not raised by the merge", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { birthYear: 2001, birthDate: "2002-03-04" });
    await patchPlayer(t, w.away, { birthDate: "2003-01-01" });
    await runMerge(t, w);
    expect(await rows(t, "mlbSyncSuggestions")).toEqual([]);
  });

  test("a question raised against the merged-away player after the questions phase is cleared before the delete", async () => {
    const t = newT();
    const w = await world(t);
    const p = (await preview(t, w))!;
    await t.run((ctx) =>
      ctx.db.insert("mlbSyncSuggestions", { kind: "playerName", targetId: w.away, season: 2026, mlbName: "Late", updatedAt: 1 }),
    );
    const out = await step(t, w, p.fingerprint, "finish");
    expect(out.status).toBe("merged");
    expect(await rows(t, "mlbSyncSuggestions")).toEqual([]);
  });

  test("a card linked to the merged-away player since the cards step hands back to cards, deleting nothing", async () => {
    const t = newT();
    const w = await world(t);
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    const p = (await preview(t, w))!;
    const out = await step(t, w, p.fingerprint, "finish");
    expect(out).toEqual({ status: "working", next: { phase: "cards", cursor: null }, moved: 0 });
    expect(await player(t, w.away)).not.toBeNull();
  });

  test("a cameo link left on the merged-away player hands back to cameos, deleting nothing", async () => {
    const t = newT();
    const w = await world(t);
    await addCard(t, w, { number: "1", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    const p = (await preview(t, w))!;
    const out = await step(t, w, p.fingerprint, "finish");
    expect(out).toEqual({ status: "working", next: { phase: "cameos", cursor: null }, moved: 0 });
    expect(await player(t, w.away)).not.toBeNull();
  });

  test("the full run reports each phase and ends merged with next null", async () => {
    const t = newT();
    const w = await world(t);
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    const out = await runMerge(t, w);
    expect(out.trail.map((s) => s.phase)).toEqual(["cards", "cameos", "binders", "questions", "finish"]);
    expect(out.trail[0].moved).toBe(1);
    expect(out.status).toBe("merged");
  });

  test("a repeat finish on a merged pair answers merged with nothing moved; another phase is refused", async () => {
    const t = newT();
    const w = await world(t);
    const out = await runMerge(t, w);
    expect(await step(t, w, out.fingerprint, "finish")).toEqual({ status: "merged", next: null, moved: 0 });
    await expect(step(t, w, out.fingerprint, "cards")).rejects.toThrow(MERGE_PLAYER_MISSING);
  });

  test("a finish with the kept row gone is refused, not reported merged", async () => {
    const t = newT();
    const w = await world(t);
    const p = (await preview(t, w))!;
    await t.run((ctx) => ctx.db.delete(w.keep));
    await expect(step(t, w, p.fingerprint, "finish")).rejects.toThrow(MERGE_PLAYER_MISSING);
  });
});

describe("mergeStep: guards", () => {
  test("a fingerprint from before either row changed is refused and nothing is written", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    const p = (await preview(t, w))!;
    await patchPlayer(t, w.away, { birthYear: 1999 });
    const before = await t.run(async (ctx) => ({
      card: await ctx.db.get(id),
      links: await ctx.db.query("cardPlayerLinks").collect(),
    }));
    await expect(step(t, w, p.fingerprint, "cards")).rejects.toThrow(MERGE_PLAYER_CHANGED);
    const after = await t.run(async (ctx) => ({
      card: await ctx.db.get(id),
      links: await ctx.db.query("cardPlayerLinks").collect(),
    }));
    expect(after).toEqual(before);
    // Every phase checks it, the last one too.
    await expect(step(t, w, p.fingerprint, "finish")).rejects.toThrow(MERGE_PLAYER_CHANGED);
    expect(await player(t, w.away)).not.toBeNull();
  });

  test("a plan that refuses (over the alias cap) refuses every step", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { aliases: Array.from({ length: 32 }, (_, i) => `Alias ${String.fromCharCode(65 + (i % 26))}${i}`) });
    const p = (await preview(t, w))!;
    expect(p.refusal).toContain("33");
    await expect(step(t, w, p.fingerprint, "cards")).rejects.toThrow(/33 aliases/);
  });

  test("a player cannot be merged into themselves", async () => {
    const t = newT();
    const w = await world(t);
    expect(await preview(t, w, w.keep, w.keep)).toBeNull();
    await expect(step(t, w, "x", "cards", null, { mergeId: w.keep })).rejects.toThrow(MERGE_PLAYER_MISSING);
  });

  test("a missing player is refused", async () => {
    const t = newT();
    const w = await world(t);
    const p = (await preview(t, w))!;
    await t.run((ctx) => ctx.db.delete(w.away));
    await expect(step(t, w, p.fingerprint, "cards")).rejects.toThrow(MERGE_PLAYER_MISSING);
  });

  test("a signed-in member who is not an admin cannot preview or step", async () => {
    const t = newT();
    const w = await world(t);
    await expect(
      t.withIdentity(MEMBER).query(api.playerMerge.mergePreview, { keepId: w.keep, mergeId: w.away }),
    ).rejects.toThrow(/Admin access required/);
    await expect(
      t.withIdentity(MEMBER).mutation(api.playerMerge.mergeStep, {
        keepId: w.keep,
        mergeId: w.away,
        fingerprint: "x",
        phase: "cards",
        cursor: null,
      }),
    ).rejects.toThrow(/Admin access required/);
    expect(await player(t, w.away)).not.toBeNull();
  });

  test("each step logs one JSON line with ids only", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.away, { externalIds: { mlbamId: 700123 }, aliases: ["Secret Alias"] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runMerge(t, w);
    const lines = log.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes("player_merge_step"))
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.phase)).toEqual(["cards", "cameos", "binders", "questions", "finish"]);
    expect(lines[0]).toMatchObject({ msg: "player_merge_step", keepId: w.keep, mergeId: w.away, status: "working" });
    expect(lines[4].status).toBe("merged");
    const all = JSON.stringify(lines);
    expect(all).not.toContain("700123");
    expect(all).not.toContain("Secret Alias");
    expect(all).not.toContain(BRAD);
  });
});

describe("mergePreview", () => {
  test("a missing row on either side, or the same row twice, is null", async () => {
    const t = newT();
    const w = await world(t);
    await t.run((ctx) => ctx.db.delete(w.other));
    expect(await preview(t, w, w.keep, w.other)).toBeNull();
    expect(await preview(t, w, w.other, w.keep)).toBeNull();
    expect(await preview(t, w, w.keep, w.keep)).toBeNull();
  });

  test("it describes both rows and the result, writes nothing, and never carries an MLB id", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, { birthYear: 2001 });
    await patchPlayer(t, w.away, {
      birthYear: 2002,
      isHallOfFame: true,
      aliases: ["Quique"],
      teamYears: [{ teamId: w.padres, fromYear: 2024 }],
      externalIds: { mlbamId: 700002, wikidataId: "Q9" },
    });
    await t.run(async (ctx) => {
      await syncPlayerSports(ctx as never, w.away, [w.football]);
    });
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await addCard(t, w, { number: "2", players: [{ id: w.away, name: BRAD_OLD }, { id: w.keep, name: BRAD }] });
    await addCard(t, w, { number: "3", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    const snapshot = () => t.run(async (ctx) => ({
      players: await ctx.db.query("players").collect(),
      links: await ctx.db.query("cardPlayerLinks").collect(),
    }));
    const before = await snapshot();

    const p = (await preview(t, w))!;

    expect(await snapshot()).toEqual(before);
    expect(p.keep).toMatchObject({ id: w.keep, name: BRAD, sport: "Baseball", birthYear: 2001, linkedToMlb: false, cardCount: 1, cameoCount: 0 });
    expect(p.merge).toMatchObject({
      id: w.away,
      name: BRAD_OLD,
      birthYear: 2002,
      isHallOfFame: true,
      wikidataId: "Q9",
      linkedToMlb: true,
      aliases: ["Quique"],
      extraSports: ["Football"],
      cardCount: 2,
      cameoCount: 1,
    });
    expect(p.merge.stints).toEqual([
      { teamId: w.padres, team: "San Diego Padres", fromYear: 2024, toYear: null, role: null },
    ]);
    expect(p.result).toMatchObject({
      id: w.keep,
      name: BRAD,
      birthYear: 2001,
      aliases: ["Quique", BRAD_OLD],
      extraSports: ["Football"],
      // Card 2 carries both players: it counts once.
      cardCount: 2,
      cameoCount: 1,
    });
    expect(p.result.stints).toHaveLength(1);
    expect(p.result.linkedToMlb).toBe(true);
    expect(p.conflicts.map((c) => c.field)).toEqual(["Birth year"]);
    expect(p.refusal).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain("700002");
  });

  test("it says whether the names or the home sports differ, and still lets the merge run", async () => {
    const t = newT();
    const w = await world(t);
    // Vincent Jackson is a different name; same home sport until patched below.
    const sameSport = (await preview(t, w, w.keep, w.other))!;
    expect(sameSport.differs).toEqual({ names: true, sports: false });
    await patchPlayer(t, w.other, { sportId: w.football });
    const both = (await preview(t, w, w.keep, w.other))!;
    expect(both.differs).toEqual({ names: true, sports: true });
    expect(both.refusal).toBeUndefined();
    await patchPlayer(t, w.other, { name: BRAD });
    expect((await preview(t, w, w.keep, w.other))!.differs).toEqual({ names: false, sports: true });
    await patchPlayer(t, w.other, { sportId: w.sport });
    expect((await preview(t, w, w.keep, w.other))!.differs).toEqual({ names: false, sports: false });
  });

  test("each side carries its home sport's managing-stint label; the result carries the kept row's (NEO-771)", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.football, { sportConfig: { managingStintLabel: "Head coach" } } as never);
    });
    await patchPlayer(t, w.other, { sportId: w.football });
    // The football row is kept: it and the result read "Head coach".
    const keptFootball = (await preview(t, w, w.other, w.keep))!;
    expect(keptFootball.keep.managingStintLabel).toBe("Head coach");
    expect(keptFootball.merge.managingStintLabel).toBe("Manager");
    expect(keptFootball.result.managingStintLabel).toBe("Head coach");
    // The other way round: the baseball row (no label on its sport) is kept.
    const keptBaseball = (await preview(t, w, w.keep, w.other))!;
    expect(keptBaseball.keep.managingStintLabel).toBe("Manager");
    expect(keptBaseball.merge.managingStintLabel).toBe("Head coach");
    expect(keptBaseball.result.managingStintLabel).toBe("Manager");
  });

  test("a refusal rides in the preview", async () => {
    const t = newT();
    const w = await world(t);
    await patchPlayer(t, w.keep, {
      teamYears: Array.from({ length: 64 }, (_, i) => ({ teamId: w.padres, fromYear: 1900 + i })),
    });
    await patchPlayer(t, w.away, { teamYears: [{ teamId: w.mets, fromYear: 2000 }] });
    const p = (await preview(t, w))!;
    expect(p.refusal).toContain("65");
  });

  test("the fingerprint is the planner's: the same rows give the same one, a changed row another", async () => {
    const t = newT();
    const w = await world(t);
    const a = (await preview(t, w))!.fingerprint;
    expect((await preview(t, w))!.fingerprint).toBe(a);
    await patchPlayer(t, w.keep, { birthYear: 2001 });
    expect((await preview(t, w))!.fingerprint).not.toBe(a);
  });

  test("the combined count is distinct cards: a card carrying both players counts once, as a card and as a cameo", async () => {
    const t = newT();
    const w = await world(t);
    await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await addCard(t, w, { number: "2", players: [{ id: w.away, name: BRAD_OLD }, { id: w.keep, name: BRAD }] });
    await addCard(t, w, { number: "3", players: [{ id: w.keep, name: BRAD }] });
    await addCard(t, w, { number: "4", players: [{ id: w.other, name: "V" }], cameos: [w.away, w.keep] });
    await addCard(t, w, { number: "5", players: [{ id: w.other, name: "V" }], cameos: [w.away] });
    const p = (await preview(t, w))!;
    expect(p.keep).toMatchObject({ cardCount: 2, cameoCount: 1 });
    expect(p.merge).toMatchObject({ cardCount: 2, cameoCount: 2 });
    expect(p.result).toMatchObject({ cardCount: 3, cardCountCapped: false, cameoCount: 2, cameoCountCapped: false });
  });

  test("the combined count keeps the cap and its flag", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await t.run(async (ctx) => {
      const out: Id<"cardChecklist">[] = [];
      for (let i = 0; i < 1001; i++) {
        out.push(await insertTestCard(ctx, {
          selectorOptionId: w.base, cardNumber: String(i + 10), cardName: `Card ${i}`, platformData: {}, sortOrder: i, lastUpdated: 1,
        } as never));
      }
      for (const cardChecklistId of out) {
        await ctx.db.insert("cardPlayerLinks", { cardChecklistId, playerId: w.away, sportId: w.sport });
      }
      return out;
    });
    expect(ids).toHaveLength(1001);
    const p = (await preview(t, w))!;
    expect(p.result.cardCount).toBe(1000);
    expect(p.result.cardCountCapped).toBe(true);
  });

  test("a count past the cap is shown as the cap, flagged", async () => {
    const t = newT();
    const w = await world(t);
    const id = await addCard(t, w, { number: "1", players: [{ id: w.away, name: BRAD_OLD }] });
    await t.run(async (ctx) => {
      for (let i = 0; i < 1000; i++) {
        await ctx.db.insert("cardPlayerLinks", { cardChecklistId: id, playerId: w.away, sportId: w.sport });
      }
    });
    const p = (await preview(t, w))!;
    expect(p.merge.cardCount).toBe(1000);
    expect(p.merge.cardCountCapped).toBe(true);
    expect(p.keep.cardCountCapped).toBe(false);
  });
});

/**
 * `ctx.db` with every database call counted (the shape of
 * `tidyNames.applyToAll.test.ts`): `calls` is one per get / insert / patch /
 * delete / query terminal, `reads` adds the documents a terminal returned.
 */
function counting(ctx: { db: unknown }) {
  const tally = { calls: 0, reads: 0, writes: 0 };
  const TERMINAL = new Set(["first", "unique", "take", "collect", "paginate"]);
  const wrap = (target: object): object =>
    new Proxy(target, {
      get(obj, prop) {
        const value = Reflect.get(obj, prop);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const name = String(prop);
          const out = value.apply(obj, args);
          if (name === "get") {
            tally.calls += 1;
            tally.reads += 1;
            return out;
          }
          if (name === "insert" || name === "patch" || name === "replace" || name === "delete") {
            tally.calls += 1;
            tally.writes += 1;
            return out;
          }
          if (TERMINAL.has(name)) {
            tally.calls += 1;
            return Promise.resolve(out).then((found) => {
              if (Array.isArray(found)) tally.reads += found.length;
              else if (found && typeof found === "object" && "page" in found) {
                tally.reads += (found as { page: unknown[] }).page.length;
              } else if (found) tally.reads += 1;
              return found;
            });
          }
          if (out && typeof out === "object" && !("then" in (out as object))) return wrap(out as object);
          return out;
        };
      },
    });
  return { db: wrap(ctx.db as object), tally };
}

describe("what one 50-card page costs (sizes MERGE_CARD_PAGE)", () => {
  /** 50 cards, each naming the merged-away player, two players of its own that no other card names, and a builder description. */
  async function fullPage(t: T, w: World, cameo: boolean) {
    const ids: Array<Id<"cardChecklist">> = [];
    await t.run((ctx) => ctx.db.patch(w.set, { defaultPlayerIds: [w.away], defaultCameoIds: [w.away] }));
    for (let i = 1; i <= MERGE_CARD_PAGE; i++) {
      const mates = await t.run(async (ctx) => [
        await addPlayer(ctx, w, `Mate ${i} A`),
        await addPlayer(ctx, w, `Mate ${i} B`),
      ]);
      const id = await addCard(t, w, {
        number: String(i),
        players: cameo
          ? [{ id: mates[0], name: `Mate ${i} A` }]
          : [
              { id: w.away, name: BRAD_OLD },
              { id: mates[0], name: `Mate ${i} A` },
            ],
        cameos: cameo ? [w.away, mates[1]] : [mates[1]],
      });
      await t.run(async (ctx) => {
        const card = (await ctx.db.get(id))!;
        const text = generateListingDescription((await listingInputsForStoredCard(ctx, card)).inputs);
        await ctx.db.patch(id, { listingDescription: text });
      });
      ids.push(id);
    }
    return ids;
  }

  const measure = (t: T, w: World, run: typeof mergeCardsStep) =>
    t.run(async (ctx) => {
      const probe = counting(ctx);
      const result = await run({ ...ctx, db: probe.db } as never, w.keep, w.away, "op");
      return { result, tally: probe.tally };
    });

  test("a cards page of 50 moves every card inside the transaction budget", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await fullPage(t, w, false);
    const m = await measure(t, w, mergeCardsStep);
    expect(m.result.moved).toBe(MERGE_CARD_PAGE);
    expect(m.result.next).toEqual({ phase: "cards", cursor: null });
    for (const id of ids) expect((await get(t, id))!.playerIds).toContain(w.keep);
    // The transaction allows ~4,000 database calls, 16,384 documents read and 8,192 written.
    expect(m.tally.calls).toBeLessThan(4000);
    expect(m.tally.reads).toBeLessThan(16_000);
    expect(m.tally.writes).toBeLessThan(8000);
    // Measured at about 13 calls a card (666 for the page; 2 of them NEO-939's
    // match-key read and its one write); past 15, revisit MERGE_CARD_PAGE (the
    // worst case is 4,000 / 50 = 80).
    expect(m.tally.calls / MERGE_CARD_PAGE).toBeGreaterThan(3);
    expect(m.tally.calls / MERGE_CARD_PAGE).toBeLessThan(15);
  });

  test("a cameos page of 50 stays inside the budget too", async () => {
    const t = newT();
    const w = await world(t);
    await fullPage(t, w, true);
    const m = await measure(t, w, mergeCameosStep);
    expect(m.result.moved).toBe(MERGE_CARD_PAGE);
    expect(m.tally.calls / MERGE_CARD_PAGE).toBeLessThan(15);
    expect(m.tally.calls).toBeLessThan(4000);
    expect(m.tally.reads).toBeLessThan(16_000);
    expect(m.tally.writes).toBeLessThan(8000);
  });
});

describe("mergeStep: NEO-771 outside-source ids", () => {
  const sourceRows = (t: T) => t.run((ctx) => ctx.db.query("playerSourceIds").collect());
  const plant = (t: T, playerId: Id<"players">, slot: PlayerSourceSlot, value: string) =>
    t.run((ctx) => ctx.db.insert("playerSourceIds", { playerId, slot, value }));

  test("the merged-away row's ids move onto the kept row; an equal one is not doubled", async () => {
    const t = newT();
    const w = await world(t);
    await plant(t, w.away, "gsisId", "00-0091234");
    await plant(t, w.away, "espnAthleteId", "4431611");
    await plant(t, w.keep, "espnAthleteId", "4431611");
    const p = (await preview(t, w))!;
    expect(p.refusal).toBeUndefined();
    // Slot names may reach the fingerprint; values never reach the preview.
    expect(JSON.stringify(p)).not.toMatch(/00-0091234|4431611/);

    const out = await runMerge(t, w);

    expect(out.status).toBe("merged");
    expect(await player(t, w.away)).toBeNull();
    const left = (await sourceRows(t)).map((r) => [r.playerId, r.slot, r.value]).sort();
    expect(left).toEqual(
      [
        [w.keep, "espnAthleteId", "4431611"],
        [w.keep, "gsisId", "00-0091234"],
      ].sort(),
    );
  });

  test("NEO-822: different CFBD athlete ids merge and the kept row ends with all of them", async () => {
    const t = newT();
    const w = await world(t);
    await plant(t, w.keep, "cfbdAthleteId", "4431611");
    await plant(t, w.away, "cfbdAthleteId", "4431612");
    await plant(t, w.away, "cfbdAthleteId", "4431611");
    const p = (await preview(t, w))!;
    expect(p.refusal).toBeUndefined();
    expect(JSON.stringify(p)).not.toMatch(/443161/);

    const out = await runMerge(t, w);

    expect(out.status).toBe("merged");
    expect(await player(t, w.away)).toBeNull();
    const left = (await sourceRows(t)).map((r) => [r.playerId, r.slot, r.value]).sort();
    expect(left).toEqual(
      [
        [w.keep, "cfbdAthleteId", "4431611"],
        [w.keep, "cfbdAthleteId", "4431612"],
      ].sort(),
    );
  });

  test("NEO-822: different CFBD ids do not hide a different gsis id; the merge still refuses", async () => {
    const t = newT();
    const w = await world(t);
    await plant(t, w.keep, "cfbdAthleteId", "4431611");
    await plant(t, w.away, "cfbdAthleteId", "4431612");
    await plant(t, w.keep, "gsisId", "00-0091234");
    await plant(t, w.away, "gsisId", "00-0095678");
    const p = (await preview(t, w))!;
    expect(p.refusal).toMatch(/different NFL player ids/);
    expect(p.refusal).not.toMatch(/college player id/);
  });

  test.each(["espnMcbbAthleteId", "espnWcbbAthleteId"] as const)(
    "NEO-835: different %s values merge; the kept row ends with all of them, an equal one once",
    async (slot) => {
      const t = newT();
      const w = await world(t);
      await plant(t, w.keep, slot, "9300001");
      await plant(t, w.away, slot, "9300002");
      await plant(t, w.away, slot, "9300001");
      expect((await preview(t, w))!.refusal).toBeUndefined();

      const out = await runMerge(t, w);

      expect(out.status).toBe("merged");
      expect(await player(t, w.away)).toBeNull();
      const left = (await sourceRows(t)).map((r) => [r.playerId, r.slot, r.value]).sort();
      expect(left).toEqual(
        [
          [w.keep, slot, "9300001"],
          [w.keep, slot, "9300002"],
        ].sort(),
      );
    },
  );

  test.each([
    ["espnMcbbCoachId", /different men's college basketball coach link/],
    ["espnWcbbCoachId", /different women's college basketball coach link/],
  ] as const)("NEO-835: two different %s values refuse and write nothing", async (slot, words) => {
    const t = newT();
    const w = await world(t);
    await plant(t, w.keep, slot, "9300");
    await plant(t, w.away, slot, "9301");
    const p = (await preview(t, w))!;
    expect(p.refusal).toMatch(words);
    await expect(step(t, w, p.fingerprint, "finish")).rejects.toThrow(words);
    expect(await player(t, w.away)).not.toBeNull();
    expect(await sourceRows(t)).toHaveLength(2);
  });

  test("two different values in one slot refuse every step and write nothing", async () => {
    const t = newT();
    const w = await world(t);
    await plant(t, w.keep, "gsisId", "00-0091234");
    await plant(t, w.away, "gsisId", "00-0095678");
    const p = (await preview(t, w))!;
    expect(p.refusal).toMatch(/different NFL player ids/);
    expect(JSON.stringify(p)).not.toMatch(/00-009/);
    for (const phase of ["cards", "finish"] as const) {
      const err = await step(t, w, p.fingerprint, phase).then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(err?.message).toMatch(/different NFL player ids/);
    }
    expect(await player(t, w.away)).not.toBeNull();
    expect((await sourceRows(t)).map((r) => r.playerId).sort()).toEqual([w.keep, w.away].sort());
  });

  test("an id linked after the preview changes the fingerprint, so the merge writes nothing", async () => {
    const t = newT();
    const w = await world(t);
    const p = (await preview(t, w))!;
    await plant(t, w.away, "gsisId", "00-0091234");
    await expect(step(t, w, p.fingerprint, "finish")).rejects.toThrow(MERGE_PLAYER_CHANGED);
    expect(await player(t, w.away)).not.toBeNull();
  });
});

describe("mergeStep: NEO-856 short caption name", () => {
  test("the merged-away player's short caption name moves to the kept player when the kept one has none", async () => {
    const t = newT();
    const w = await world(t, {}, { shortCaptionName: "AW" });
    const p = (await preview(t, w))!;
    expect(p.conflicts).toEqual([]);

    const out = await runMerge(t, w);

    expect(out.status).toBe("merged");
    expect((await player(t, w.keep))!.shortCaptionName).toBe("AW");
    expect(await player(t, w.away)).toBeNull();
  });

  test("when both hold different ones, the kept player's stays and the preview lists the conflict", async () => {
    const t = newT();
    const w = await world(t, { shortCaptionName: "KP" }, { shortCaptionName: "AW" });
    const p = (await preview(t, w))!;
    expect(p.conflicts).toEqual([{ field: "Short caption name", kept: "KP", dropped: "AW" }]);

    const out = await runMerge(t, w);

    expect(out.status).toBe("merged");
    expect((await player(t, w.keep))!.shortCaptionName).toBe("KP");
  });

  test("a kept player's own short caption name is left alone when the merged-away one has none", async () => {
    const t = newT();
    const w = await world(t, { shortCaptionName: "KP" });
    await runMerge(t, w);
    expect((await player(t, w.keep))!.shortCaptionName).toBe("KP");
  });
});
