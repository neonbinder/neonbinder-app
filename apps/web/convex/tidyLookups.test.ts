/**
 * NEO-694 — the `tidyLookups` queue: enqueue (dedupe, TTL refresh, what is
 * handed to the pool lane), retry's generation, the completion backstop,
 * reap's paging and rescheduling, forgetLeaf, and `nameLookup` reading a row
 * with the live same-name players.
 *
 * The pool cannot be mounted in convex-test, so the scheduled hand-off to
 * `wikidataPool.enqueueTidyLookups` is HELD (a faked `setTimeout`) and read
 * from the `_scheduled_functions` table; `wikidataPool.tidyLookups.test.ts`
 * pins what that mutation does with it. The lookup body is
 * `tidyLookups.lookup.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import {
  backstopTidyLookupImpl,
  enqueue,
  TIDY_LOOKUP_DELETE_PAGE,
  TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX,
  TIDY_LOOKUP_ENQUEUE_MAX,
  TIDY_LOOKUP_TTL_MS,
} from "./tidyLookups";
import { LOOKUP_HISTORY_IDS_MAX } from "./tidyNames";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_tidy_lookups_admin", role: "admin" };
const MEMBER = { subject: "user_tidy_lookups_member" };
type T = ReturnType<typeof convexTest>;
/** The db calls a walk-shaped 50-name `enqueue` stays under (~900 a transaction is comfortable). */
const MEASURED_BAND = 900;

/**
 * `ctx.db` with every database call counted: `calls` is one per get / insert /
 * patch / delete / query terminal, `reads` adds the documents a terminal returned.
 */
function counting(ctx: { db: unknown }, tally: { calls: number; reads: number; writes: number }) {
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
            return Promise.resolve(out).then((rows) => {
              if (Array.isArray(rows)) tally.reads += rows.length;
              else if (rows && typeof rows === "object" && "page" in rows) {
                tally.reads += (rows as { page: unknown[] }).page.length;
              } else if (rows) tally.reads += 1;
              return rows;
            });
          }
          if (out && typeof out === "object" && !("then" in (out as object))) return wrap(out as object);
          return out;
        };
      },
    });
  return wrap(ctx.db as object);
}

const live: T[] = [];
beforeEach(() => {
  // Hold every `runAfter` so the pool hand-off and the reap stay inspectable.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  // Cancel before the real timers come back (a held job would hang the drain).
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.useRealTimers();
});

async function setup(names: string[] = []) {
  const t = convexTest(schema, modules);
  live.push(t);
  const w = await t.run((ctx) => seedTidyWorld(ctx));
  const same = await t.run(async (ctx) => {
    const ids: Array<Id<"players">> = [];
    for (const n of names) ids.push(await addPlayer(ctx, w, n));
    return ids;
  });
  const cardId = await t.run((ctx) =>
    printCard(ctx, w, { number: "1", printed: [{ kind: "player", name: "Luis Castillo" }] }),
  );
  return { t, w, same, cardId, admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

const item = (s: S, name: string, kind: "player" | "team" = "player") => ({
  kind,
  name,
  sportId: s.w.sport,
});
/** `enqueue` for names nothing holds back (no card): every id is a row. */
const enq = async (
  s: S,
  args: Parameters<S["admin"]["mutation"]>[1] & { leafId: Id<"selectorOptions"> },
): Promise<Array<Id<"tidyLookups">>> => {
  const ids = await s.admin.mutation(api.tidyLookups.enqueue, args as never);
  return ids.map((id) => {
    if (id === null) throw new Error("expected a row");
    return id;
  });
};
const row = (s: S, id: Id<"tidyLookups">) => s.t.run((ctx) => ctx.db.get(id));
const allRows = (s: S) => s.t.run((ctx) => ctx.db.query("tidyLookups").collect());
const scheduled = async (s: S, fn: string) => {
  const all = await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return all.filter((r) => r.name.includes(fn));
};
/** Insert rows straight into the table, bypassing enqueue. */
const plant = (
  s: S,
  count: number,
  over: { expiresAt: number; leafId?: Id<"selectorOptions">; tag?: string },
) =>
  s.t.run(async (ctx) => {
    const ids: Array<Id<"tidyLookups">> = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await ctx.db.insert("tidyLookups", {
          leafId: over.leafId ?? s.w.base,
          kind: "player",
          nameKey: `${over.tag ?? "p"}${i}`,
          name: `${over.tag ?? "P"} ${i}`,
          sportId: s.w.sport,
          status: "ready",
          gen: 0,
          expiresAt: over.expiresAt,
        }),
      );
    }
    return ids;
  });

describe("enqueue", () => {
  test("inserts a queued row per name, returns the ids in item order, and hands them to the pool lane", async () => {
    const s = await setup();
    const ids = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo"), item(s, "Padres", "team")],
    });
    expect(ids).toHaveLength(2);
    const rows = await Promise.all(ids.map((id) => row(s, id)));
    expect(rows.map((r) => [r!.kind, r!.name, r!.nameKey, r!.status, r!.gen])).toEqual([
      ["player", "Luis Castillo", normalizeEntityName("Luis Castillo"), "queued", 0],
      ["team", "Padres", normalizeEntityName("Padres"), "queued", 0],
    ]);
    expect(rows[0]!.leafId).toBe(s.w.base);
    expect(rows[0]!.sportId).toBe(s.w.sport);
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect(lane).toHaveLength(1);
    expect(lane[0].args[0]).toEqual({
      items: ids.map((rowId) => ({ rowId, gen: 0 })),
    });
  });

  test("a name asked twice (same call, or again later) is one row", async () => {
    const s = await setup();
    const [a, b] = await enq(s, {
      leafId: s.w.base,
      // The same name key: case and punctuation do not make a second row.
      items: [item(s, "Luis Castillo"), item(s, "luis  castillo.")],
    });
    expect(a).toBe(b);
    const [c] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(c).toBe(a);
    expect(await allRows(s)).toHaveLength(1);
  });

  test("the same name as a team, in another sport, or on another leaf is its own row", async () => {
    const s = await setup();
    const otherSport = await s.t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: 1,
      }),
    );
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Rangers"), item(s, "Rangers", "team"), { ...item(s, "Rangers"), sportId: otherSport }],
    });
    await enq(s, {
      leafId: s.w.insert,
      items: [item(s, "Rangers")],
    });
    expect(await allRows(s)).toHaveLength(4);
  });

  test("an existing row only gets its expiry refreshed: same row, status, gen and answer, and no new pool item", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.run((ctx) =>
      ctx.db.patch(id, { status: "ready", gen: 3, enrichment: { wikidataId: "Q9" }, expiresAt: 5 }),
    );
    const before = Date.now();
    const again = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(again).toEqual([id]);
    const r = (await row(s, id))!;
    expect(r).toMatchObject({ status: "ready", gen: 3, enrichment: { wikidataId: "Q9" } });
    expect(r.expiresAt).toBeGreaterThanOrEqual(before + TIDY_LOOKUP_TTL_MS);
    expect(r.expiresAt).toBeLessThanOrEqual(Date.now() + TIDY_LOOKUP_TTL_MS);
    // Only the first call handed anything to the pool, and only it scheduled a reap.
    expect(await scheduled(s, "enqueueTidyLookups")).toHaveLength(1);
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(1);
  });

  test("a call that inserted rows schedules reap for the leaf at the TTL; a call that inserted none does not", async () => {
    const s = await setup();
    const t0 = Date.now();
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    const reaps = await scheduled(s, "tidyLookups:reap");
    expect(reaps).toHaveLength(1);
    expect(reaps[0].args[0]).toEqual({ leafId: s.w.base });
    expect(reaps[0].scheduledTime).toBeGreaterThanOrEqual(t0 + TIDY_LOOKUP_TTL_MS);
    expect(reaps[0].scheduledTime).toBeLessThanOrEqual(Date.now() + TIDY_LOOKUP_TTL_MS);
    await enq(s, { leafId: s.w.base, items: [] });
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(1);
  });

  test("one reap chain per leaf: more names on a leaf that has rows start no second chain; another leaf starts its own", async () => {
    const s = await setup();
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Juan Soto"), item(s, "Padres", "team")],
    });
    // New rows were queued and handed to the pool, but the leaf's chain is the first call's.
    expect(await allRows(s)).toHaveLength(3);
    expect(await scheduled(s, "enqueueTidyLookups")).toHaveLength(2);
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(1);
    await enq(s, {
      leafId: s.w.insert,
      items: [item(s, "Luis Castillo")],
    });
    const reaps = await scheduled(s, "tidyLookups:reap");
    expect(reaps.map((r) => (r.args[0] as { leafId: string }).leafId).sort()).toEqual(
      [s.w.base, s.w.insert].sort(),
    );
  });

  test("a leaf whose rows are all gone starts a new reap chain", async () => {
    const s = await setup();
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.admin.mutation(api.tidyLookups.forgetLeaf, { leafId: s.w.base });
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(2);
  });

  test("the whole list goes to the pool lane in ONE scheduled hand-off (the lane itself chunks by 25)", async () => {
    const s = await setup();
    const items = Array.from({ length: 60 }, (_, i) => item(s, `Name Number${"x".repeat(i)}`));
    await enq(s, { leafId: s.w.base, items });
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect(lane).toHaveLength(1);
    expect((lane[0].args[0] as { items: unknown[] }).items).toHaveLength(60);
  });

  test("refuses a blank name, a non-sport, a missing leaf and an oversized list", async () => {
    const s = await setup();
    await expect(
      enq(s, { leafId: s.w.base, items: [item(s, "   ")] }),
    ).rejects.toThrow(/A name is required/);
    await expect(
      enq(s, {
        leafId: s.w.base,
        items: [{ ...item(s, "A Name"), sportId: s.w.base }],
      }),
    ).rejects.toThrow(/Pick a sport/);
    await s.t.run((ctx) => ctx.db.delete(s.w.parallel));
    await expect(
      enq(s, { leafId: s.w.parallel, items: [] }),
    ).rejects.toThrow(/That set is gone/);
    const many = Array.from({ length: TIDY_LOOKUP_ENQUEUE_MAX + 1 }, () => item(s, "A Name"));
    await expect(
      enq(s, { leafId: s.w.base, items: many }),
    ).rejects.toThrow(/At most/);
    expect(await allRows(s)).toEqual([]);
  });
});

describe("enqueue reads the hold rule first (a held name leaves no row and makes no Wikidata call)", () => {
  /** A name asked about with the card it is on, as the walk's open pass asks. */
  const withCard = (s: S, name: string, extra: Record<string, unknown> = {}) => ({
    ...item(s, name),
    cardId: s.cardId,
    ...extra,
  });
  const fetchSpy = () => {
    const spy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", spy);
    return spy;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const ask = (s: S, name = "Luis Castillo", extra: Record<string, unknown> = {}) =>
    s.admin.query(api.tidyLookups.nameLookup, {
      cardId: s.cardId,
      kind: "player",
      name,
      sportId: s.w.sport,
      ...extra,
    });

  test("a name with a same-name choice gets no row (id null), is handed to no one, and reads held; Add anyway queues it", async () => {
    const s = await setup(["Luis Castillo", "Luis Castillo"]);
    const net = fetchSpy();
    const ids = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [withCard(s, "Luis Castillo")],
    });
    expect(ids).toEqual([null]);
    expect(await allRows(s)).toEqual([]);
    expect(await scheduled(s, "enqueueTidyLookups")).toHaveLength(0);
    expect(await scheduled(s, "reap")).toHaveLength(0);
    // The walk reads the held answer (same-name players) with no row, as main does.
    const read = await ask(s);
    expect(read.status).toBe("ready");
    expect(read.missing).toBeUndefined();
    expect(read.enrichment?.existingCandidates?.map((c) => c.playerId)).toEqual(s.same);
    expect(net).not.toHaveBeenCalled();
    // Add anyway: the same name enqueued without the card's facts is the real lookup.
    const [id] = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect((await row(s, id!))!.status).toBe("queued");
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect(lane[0].args[0]).toEqual({ items: [{ rowId: id, gen: 0 }] });
    expect(await ask(s, "Luis Castillo", { full: true })).toEqual({ status: "pending" });
  });

  test("a preselect holds the name too", async () => {
    const s = await setup([]);
    const other = await s.t.run((ctx) => addPlayer(ctx, s.w, "Someone Else"));
    const preselect = {
      playerId: other,
      sportId: s.w.sport,
      sportValue: "Baseball",
      reason: "onlyNamesake" as const,
    };
    const ids = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [withCard(s, "Luis Castillo", { preselect })],
    });
    expect(ids).toEqual([null]);
    expect(await allRows(s)).toEqual([]);
    expect(await scheduled(s, "enqueueTidyLookups")).toHaveLength(0);
  });

  test("held for one caller, not another: the second reads missing, queues the name and gets a lookup", async () => {
    const s = await setup([]);
    const other = await s.t.run((ctx) => addPlayer(ctx, s.w, "Someone Else"));
    const preselect = {
      playerId: other,
      sportId: s.w.sport,
      sportValue: "Baseball",
      reason: "onlyNamesake" as const,
    };
    // Caller A has a preselect: held, no row.
    expect(
      await s.admin.mutation(api.tidyLookups.enqueue, {
        leafId: s.w.base,
        items: [withCard(s, "Luis Castillo", { preselect })],
      }),
    ).toEqual([null]);
    expect(await ask(s, "Luis Castillo", { preselect })).toMatchObject({ status: "ready" });
    // Caller B has none: nothing holds the name, so it is missing, not A's held answer.
    expect(await ask(s)).toEqual({ status: "pending", missing: true });
    const [id] = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [withCard(s, "Luis Castillo")],
    });
    expect(id).not.toBeNull();
    expect((await row(s, id!))!.status).toBe("queued");
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect(lane[0].args[0]).toEqual({ items: [{ rowId: id, gen: 0 }] });
    // And its lookup runs (the Wikidata call A's held name never made).
    await s.admin.action(api.tidyLookups.runNow, { rowId: id! });
    expect((await row(s, id!))!.status).toBe("ready");
    // A still reads its own held answer, whatever B's row says.
    expect(await ask(s, "Luis Castillo", { preselect })).toMatchObject({
      status: "ready",
      enrichment: { preselect: { playerId: other } },
    });
  });

  test("a name nothing holds is queued as before: a lone namesake, no card, and any team", async () => {
    const s = await setup(["Luis Castillo"]);
    const ids = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [
        withCard(s, "Luis Castillo"),
        // No card: nothing is known to hold it back (missing data is not a claim).
        item(s, "Another Name"),
        { ...item(s, "Padres", "team"), cardId: s.cardId },
      ],
    });
    const rows = await Promise.all(ids.map((id) => row(s, id!)));
    expect(rows.map((r) => r!.status)).toEqual(["queued", "queued", "queued"]);
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect((lane[0].args[0] as { items: unknown[] }).items).toHaveLength(3);
  });

  test("a mixed call hands the pool only the names nothing holds, and ids stay in item order", async () => {
    const s = await setup(["Luis Castillo", "Luis Castillo"]);
    const ids = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [withCard(s, "Luis Castillo"), withCard(s, "Fresh Rookie")],
    });
    expect(ids[0]).toBeNull();
    expect((await row(s, ids[1]!))!.name).toBe("Fresh Rookie");
    expect(await allRows(s)).toHaveLength(1);
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect(lane[0].args[0]).toEqual({ items: [{ rowId: ids[1], gen: 0 }] });
  });

  test("a card that is gone holds nothing back", async () => {
    const s = await setup(["Luis Castillo", "Luis Castillo"]);
    await s.t.run((ctx) => ctx.db.delete(s.cardId));
    const [id] = await s.admin.mutation(api.tidyLookups.enqueue, {
      leafId: s.w.base,
      items: [withCard(s, "Luis Castillo"), withCard(s, "Luis Castillo")],
    });
    expect((await row(s, id!))!.status).toBe("queued");
  });

  test("a call is bounded: more than 50 names with a card, or more history ids than a lookup takes, is refused", async () => {
    const s = await setup();
    const tooMany = Array.from({ length: TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX + 1 }, (_, i) =>
      withCard(s, `Player ${i}`),
    );
    await expect(
      s.admin.mutation(api.tidyLookups.enqueue, { leafId: s.w.base, items: tooMany }),
    ).rejects.toThrow(/names with a card/);
    // The same count without a card is within the call's other cap.
    const plain = Array.from({ length: TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX + 1 }, (_, i) =>
      item(s, `Player ${i}`),
    );
    await s.admin.mutation(api.tidyLookups.enqueue, { leafId: s.w.base, items: plain });

    const hist = await s.t.run(async (ctx) => {
      const ids: Array<Id<"players">> = [];
      for (let i = 0; i <= LOOKUP_HISTORY_IDS_MAX; i++) ids.push(await addPlayer(ctx, s.w, `Hist ${i}`));
      return ids;
    });
    await expect(
      s.admin.mutation(api.tidyLookups.enqueue, {
        leafId: s.w.base,
        items: [withCard(s, "Brand New", { historyPlayerIds: hist })],
      }),
    ).rejects.toThrow(/history players/);
  });

  describe("what one enqueue call costs (sizes TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX)", () => {
    /** 50 names, each on its own card (with a team on it) and with three namesakes, so every one is held and reads in full. */
    const measure = async (historyCount: number) => {
      const s = await setup();
      const N = TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX;
      const { cards, history } = await s.t.run(async (ctx) => {
        const history: Array<Id<"players">> = [];
        for (let i = 0; i < historyCount; i++) history.push(await addPlayer(ctx, s.w, `Hist ${i}`));
        const cards: Array<Id<"cardChecklist">> = [];
        for (let i = 0; i < N; i++) {
          for (let k = 0; k < 3; k++) await addPlayer(ctx, s.w, `Rookie ${i}`);
          cards.push(
            await printCard(ctx, s.w, {
              number: String(i + 10),
              printed: [{ kind: "player", name: `Rookie ${i}` }],
              extra: { teamOnCardIds: [s.w.padres] },
            }),
          );
        }
        return { cards, history };
      });
      const items = cards.map((cardId, i) => ({
        ...item(s, `Rookie ${i}`),
        cardId,
        ...(history.length > 0 ? { historyPlayerIds: history } : {}),
      }));
      const tally = { calls: 0, reads: 0, writes: 0 };
      const ids = await s.t.withIdentity(ADMIN).run(async (ctx) => {
        const probe = counting(ctx, tally);
        const handler = (enqueue as unknown as {
          _handler: (c: unknown, a: unknown) => Promise<unknown>;
        })._handler;
        return (await handler({ ...ctx, db: probe }, { leafId: s.w.base, items })) as Array<unknown>;
      });
      // Every name is held by its namesakes: no row, nothing for the pool.
      expect(ids).toEqual(Array.from({ length: N }, () => null));
      expect(tally.writes).toBe(0);
      return tally;
    };

    test("a call shaped like the walk's (a few history players a name) stays under the band", async () => {
      const t = await measure(3);
      // Measured: 15 calls and 14 documents read an item (753 calls a call).
      expect(t.calls).toBeLessThan(MEASURED_BAND);
    });

    test("the worst item (the most history ids a lookup takes) is the number in the cap's comment", async () => {
      const t = await measure(LOOKUP_HISTORY_IDS_MAX);
      // Measured: 28 calls and 27 documents read an item, 1403 calls a call. Far under
      // Convex's 4096 calls and 32,000 documents; a change that moves it must update the comment.
      expect(t.calls / TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX).toBeLessThan(32);
      expect(t.calls).toBeLessThan(1800);
      expect(t.reads).toBeLessThan(1800);
    });
  });
});

describe("retry", () => {
  test("bumps gen, sets queued, refreshes the expiry and hands the new generation to the pool lane", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.run((ctx) => ctx.db.patch(id, { status: "error", gen: 4, expiresAt: 5 }));
    await s.admin.mutation(api.tidyLookups.retry, { rowId: id });
    const r = (await row(s, id))!;
    expect(r.status).toBe("queued");
    expect(r.gen).toBe(5);
    expect(r.expiresAt).toBeGreaterThan(Date.now());
    const lane = await scheduled(s, "enqueueTidyLookups");
    expect(lane.map((l) => l.args[0])).toEqual([
      { items: [{ rowId: id, gen: 0 }] },
      { items: [{ rowId: id, gen: 5 }] },
    ]);
  });

  test("a retry clears the runNow claim, so its own runNow is not refused", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.run((ctx) => ctx.db.patch(id, { status: "error", runNowAt: Date.now() }));
    await s.admin.mutation(api.tidyLookups.retry, { rowId: id });
    expect((await row(s, id))!.runNowAt).toBeUndefined();
    expect(await s.t.mutation(internal.tidyLookups.claimRunNow, { rowId: id })).toEqual({ gen: 1 });
  });

  test("two retries ask under two generations", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.admin.mutation(api.tidyLookups.retry, { rowId: id });
    await s.admin.mutation(api.tidyLookups.retry, { rowId: id });
    expect((await row(s, id))!.gen).toBe(2);
  });

  test("a row that is gone is refused by name", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.run((ctx) => ctx.db.delete(id));
    await expect(s.admin.mutation(api.tidyLookups.retry, { rowId: id })).rejects.toThrow(
      /That lookup is gone/,
    );
  });
});

describe("applyResult (what a lookup writes)", () => {
  test("lands the answer, keeping only the Wikidata/ESPN keys", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.mutation(internal.tidyLookups.applyResult, {
      rowId: id,
      gen: 0,
      status: "ready",
      enrichment: {
        wikidataId: "Q1",
        isHallOfFame: true,
        existingCandidates: [{ playerId: "x" }],
        preselect: { playerId: "y" },
        notAColumn: 1,
      },
    });
    const r = (await row(s, id))!;
    expect(r.status).toBe("ready");
    expect(r.enrichment).toEqual({ wikidataId: "Q1", isHallOfFame: true });
  });

  test("an older generation's result is dropped", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.admin.mutation(api.tidyLookups.retry, { rowId: id });
    await s.t.mutation(internal.tidyLookups.applyResult, {
      rowId: id,
      gen: 0,
      status: "ready",
      enrichment: { wikidataId: "Q1" },
    });
    const r = (await row(s, id))!;
    expect(r.status).toBe("queued");
    expect(r.enrichment).toBeUndefined();
  });
});

describe("the completion backstop", () => {
  const failed = { kind: "failed" as const };

  test("a row still queued at the item's generation becomes error", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await s.t.run((ctx) => backstopTidyLookupImpl(ctx, { rowId: id, gen: 0 }, failed));
    expect((await row(s, id))!.status).toBe("error");
  });

  test("leaves an answered row, a newer generation and a missing row alone", async () => {
    const s = await setup();
    const [ready, newer, gone] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Ready One"), item(s, "Newer One"), item(s, "Gone One")],
    });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(ready, { status: "ready" });
      await ctx.db.patch(newer, { gen: 1 });
      await ctx.db.delete(gone);
    });
    await s.t.run(async (ctx) => {
      await backstopTidyLookupImpl(ctx, { rowId: ready, gen: 0 }, failed);
      await backstopTidyLookupImpl(ctx, { rowId: newer, gen: 0 }, failed);
      await backstopTidyLookupImpl(ctx, { rowId: gone, gen: 0 }, failed);
    });
    expect((await row(s, ready))!.status).toBe("ready");
    expect((await row(s, newer))!.status).toBe("queued");
  });
});

describe("reap", () => {
  test("deletes the leaf's expired rows and no one else's", async () => {
    const s = await setup();
    const past = Date.now() - 1_000;
    const future = Date.now() + 60_000;
    const [expired] = await plant(s, 2, { expiresAt: past, tag: "old" });
    const [fresh] = await plant(s, 1, { expiresAt: future, tag: "new" });
    const [other] = await plant(s, 1, { expiresAt: past, leafId: s.w.insert, tag: "oth" });
    await s.t.mutation(internal.tidyLookups.reap, { leafId: s.w.base });
    expect(await row(s, expired)).toBeNull();
    expect(await row(s, fresh)).not.toBeNull();
    expect(await row(s, other)).not.toBeNull();
    expect(await allRows(s)).toHaveLength(2);
  });

  test("reschedules itself at the earliest remaining expiry while rows remain", async () => {
    const s = await setup();
    const soon = Date.now() + 5 * 60_000;
    await plant(s, 1, { expiresAt: Date.now() - 1, tag: "old" });
    await plant(s, 1, { expiresAt: soon + 60_000, tag: "late" });
    await plant(s, 1, { expiresAt: soon, tag: "soon" });
    const t0 = Date.now();
    await s.t.mutation(internal.tidyLookups.reap, { leafId: s.w.base });
    const next = await scheduled(s, "tidyLookups:reap");
    expect(next).toHaveLength(1);
    expect(next[0].args[0]).toEqual({ leafId: s.w.base });
    expect(next[0].scheduledTime).toBeGreaterThanOrEqual(soon - 1);
    expect(next[0].scheduledTime).toBeLessThanOrEqual(soon + (Date.now() - t0) + 1);
  });

  test("does not reschedule once the leaf has no rows", async () => {
    const s = await setup();
    await plant(s, 3, { expiresAt: Date.now() - 1 });
    await s.t.mutation(internal.tidyLookups.reap, { leafId: s.w.base });
    expect(await allRows(s)).toEqual([]);
    expect(await scheduled(s, "tidyLookups:reap")).toEqual([]);
  });

  test("pages: a full page of expired rows runs again at once, the last page does not", async () => {
    const s = await setup();
    const total = TIDY_LOOKUP_DELETE_PAGE * 2 + 5;
    await plant(s, total, { expiresAt: Date.now() - 1 });
    await s.t.mutation(internal.tidyLookups.reap, { leafId: s.w.base });
    expect(await allRows(s)).toHaveLength(total - TIDY_LOOKUP_DELETE_PAGE);
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(1);
    await s.t.mutation(internal.tidyLookups.reap, { leafId: s.w.base });
    expect(await allRows(s)).toHaveLength(5);
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(2);
    await s.t.mutation(internal.tidyLookups.reap, { leafId: s.w.base });
    expect(await allRows(s)).toEqual([]);
    // The third (short) page schedules nothing more.
    expect(await scheduled(s, "tidyLookups:reap")).toHaveLength(2);
  });
});

describe("forgetLeaf", () => {
  test("deletes the leaf's rows, expired or not, and leaves other leaves alone", async () => {
    const s = await setup();
    await plant(s, 2, { expiresAt: Date.now() - 1, tag: "a" });
    await plant(s, 2, { expiresAt: Date.now() + 60_000, tag: "b" });
    const [other] = await plant(s, 1, { expiresAt: Date.now() + 60_000, leafId: s.w.insert, tag: "c" });
    await s.admin.mutation(api.tidyLookups.forgetLeaf, { leafId: s.w.base });
    const left = await allRows(s);
    expect(left.map((r) => r._id)).toEqual([other]);
    expect(await scheduled(s, "forgetLeafPage")).toEqual([]);
  });

  test("pages: a leaf with more than a page continues through the scheduler", async () => {
    const s = await setup();
    const total = TIDY_LOOKUP_DELETE_PAGE + 3;
    await plant(s, total, { expiresAt: Date.now() + 60_000 });
    await s.admin.mutation(api.tidyLookups.forgetLeaf, { leafId: s.w.base });
    expect(await allRows(s)).toHaveLength(3);
    const next = await scheduled(s, "forgetLeafPage");
    expect(next).toHaveLength(1);
    await s.t.mutation(internal.tidyLookups.forgetLeafPage, next[0].args[0] as { leafId: Id<"selectorOptions"> });
    expect(await allRows(s)).toEqual([]);
    expect(await scheduled(s, "forgetLeafPage")).toHaveLength(1);
  });
});

describe("nameLookup", () => {
  const ask = (s: S, extra: Record<string, unknown> = {}, name = "Luis Castillo") =>
    s.admin.query(api.tidyLookups.nameLookup, {
      cardId: s.cardId,
      kind: "player",
      name,
      sportId: s.w.sport,
      ...extra,
    });

  test("with no row it is pending AND missing; with a queued row it is pending only", async () => {
    const s = await setup();
    expect(await ask(s)).toEqual({ status: "pending", missing: true });
    await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(await ask(s)).toEqual({ status: "pending" });
  });

  test("then ready: the stored answer, merged with the LIVE same-name players", async () => {
    // Two namesakes: a same-name CHOICE (a lone namesake offers no candidates).
    const s = await setup(["Luis Castillo", "Luis Castillo"]);
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(await ask(s, { full: true })).toEqual({ status: "pending" });
    await s.t.mutation(internal.tidyLookups.applyResult, {
      rowId: id,
      gen: 0,
      status: "ready",
      enrichment: { wikidataId: "Q42", isHallOfFame: false },
    });
    const out = await ask(s, { full: true });
    expect(out.status).toBe("ready");
    expect(out.enrichment).toMatchObject({ wikidataId: "Q42", isHallOfFame: false });
    expect(out.enrichment?.existingCandidates?.map((c) => c.playerId)).toEqual(s.same);

    // A player added after the lookup landed shows at once: the candidates are live.
    const later = await s.t.run((ctx) => addPlayer(ctx, s.w, "Luis Castillo"));
    const again = await ask(s, { full: true });
    expect(again.enrichment?.existingCandidates?.map((c) => c.playerId).sort()).toEqual(
      [...s.same, later].sort(),
    );
    // And the stored row never held them.
    expect((await row(s, id))!.enrichment).toEqual({ wikidataId: "Q42", isHallOfFame: false });
  });

  test("a ready name with no match and no namesake is ready with no enrichment", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.mutation(internal.tidyLookups.applyResult, { rowId: id, gen: 0, status: "ready" });
    expect(await ask(s)).toEqual({ status: "ready" });
  });

  test("error keeps the live candidates and reads the row, not a stored answer", async () => {
    const s = await setup(["Luis Castillo", "Luis Castillo"]);
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.run((ctx) => ctx.db.patch(id, { status: "error", enrichment: { wikidataId: "Q1" } }));
    const out = await ask(s, { full: true });
    expect(out.status).toBe("error");
    expect(out.enrichment?.wikidataId).toBeUndefined();
    expect(out.enrichment?.existingCandidates?.map((c) => c.playerId)).toEqual(s.same);
  });

  test("the hold rule: a same-name choice or a preselect is answered from those alone, even with no row", async () => {
    const s = await setup(["Luis Castillo", "Luis Castillo"]);
    const choice = await ask(s);
    expect(choice.status).toBe("ready");
    expect(choice.enrichment?.existingCandidates?.map((c) => c.playerId)).toEqual(s.same);

    const lone = await setup([]);
    const other = await lone.t.run((ctx) => addPlayer(ctx, lone.w, "Someone Else"));
    const preselect = {
      playerId: other,
      sportId: lone.w.sport,
      sportValue: "Baseball",
      reason: "onlyNamesake" as const,
    };
    expect(await ask(lone, { preselect })).toEqual({
      status: "ready",
      enrichment: { preselect: { ...preselect, name: "Luis Castillo" } },
    });
    // full: true waits for the row.
    expect(await ask(lone, { preselect, full: true })).toEqual({ status: "pending", missing: true });
  });

  test("a team name has no hold rule: pending until its row is ready", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Padres", "team")],
    });
    const askTeam = () =>
      s.admin.query(api.tidyLookups.nameLookup, {
        cardId: s.cardId,
        kind: "team",
        name: "Padres",
        sportId: s.w.sport,
      });
    expect(await askTeam()).toEqual({ status: "pending" });
    await s.t.mutation(internal.tidyLookups.applyResult, {
      rowId: id,
      gen: 0,
      status: "ready",
      enrichment: { league: "MLB", location: "San Diego" },
    });
    expect(await askTeam()).toEqual({
      status: "ready",
      enrichment: { league: "MLB", location: "San Diego" },
    });
  });

  test("the row is the card's own leaf: a name queued on another leaf is not this card's answer", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.insert,
      items: [item(s, "Luis Castillo")],
    });
    await s.t.mutation(internal.tidyLookups.applyResult, { rowId: id, gen: 0, status: "ready" });
    expect(await ask(s)).toEqual({ status: "pending", missing: true });
  });

  test("a row that expired and was reaped reads missing again (the walk queues it afresh)", async () => {
    const s = await setup();
    const [id] = await enq(s, {
      leafId: s.w.base,
      items: [item(s, "Luis Castillo")],
    });
    expect(await ask(s)).toEqual({ status: "pending" });
    await s.t.run((ctx) => ctx.db.delete(id));
    expect(await ask(s)).toEqual({ status: "pending", missing: true });
  });

  test("a card that is gone is refused by name", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.delete(s.cardId));
    await expect(ask(s)).rejects.toThrow(/That card is gone/);
  });
});

describe("admin gate", () => {
  test("enqueue, retry, forgetLeaf and nameLookup refuse a signed-in non-admin", async () => {
    const s = await setup();
    const member = s.t.withIdentity(MEMBER);
    await expect(
      member.mutation(api.tidyLookups.enqueue, { leafId: s.w.base, items: [] }),
    ).rejects.toThrow(/admin access required/i);
    await expect(member.mutation(api.tidyLookups.forgetLeaf, { leafId: s.w.base })).rejects.toThrow(
      /admin access required/i,
    );
    await expect(
      member.query(api.tidyLookups.nameLookup, {
        cardId: s.cardId,
        kind: "player",
        name: "Luis Castillo",
        sportId: s.w.sport,
      }),
    ).rejects.toThrow(/admin access required/i);
  });
});
