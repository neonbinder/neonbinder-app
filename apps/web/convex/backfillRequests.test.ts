/**
 * NEO-720 — the one-time backfill of `syncReports` and `cardRequests` into
 * `requests` + `requestMessages` (`backfillRequests.ts`): each legacy status,
 * the notes as messages, no unread flood, idempotence, the re-pointing of what
 * a request made, the merge of an open legacy report into a live request, the
 * two arms, and `verify`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const OWNER = "collector_me_001";
const ADMIN_ID = "admin_003";
/** After any legacy row written now, so the close sorts after the collector's note on the thread. */
const LATER = Date.now() + 60_000;

afterEach(() => vi.unstubAllEnvs());

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx };
}
type S = Awaited<ReturnType<typeof setup>>;

const armed = () => vi.stubEnv("ALLOW_REQUESTS_BACKFILL", "1");
const phase = (s: S, phase: "syncReports" | "cardRequests" | "privateSets" | "privateCards", confirm = true) =>
  s.t.mutation(internal.backfillRequests.run, { phase, ...(confirm ? { confirm: "BACKFILL" as const } : {}) });
/** The four phases, each to its end (the armed run pages itself; here the test drives them). */
async function runAll(s: S) {
  for (const p of ["syncReports", "cardRequests", "privateSets", "privateCards"] as const) await phase(s, p);
}

function legacyReport(s: S, o: Partial<Doc<"syncReports">> = {}) {
  return s.t.run((ctx) =>
    ctx.db.insert("syncReports", {
      ownerId: OWNER,
      platform: "bsc",
      variantId: s.fx.baseId,
      label: "2024 Topps Chrome",
      cards: [{ cardId: s.fx.gooden1, reason: "noLink" }],
      heldBack: 1,
      status: "open",
      lastUpdated: 111,
      ...o,
    }),
  );
}
function legacyRequest(s: S, o: Partial<Doc<"cardRequests">> = {}) {
  return s.t.run((ctx) =>
    ctx.db.insert("cardRequests", {
      ownerId: OWNER,
      kind: "card",
      status: "waiting",
      label: "2024 Topps Chrome #7 Mike Piazza",
      lastUpdated: 222,
      ...o,
    }),
  );
}
const privateCardOf = (s: S, requestId: Id<"cardRequests"> | Id<"requests">, privateSetId?: Id<"privateSets">) =>
  s.t.run((ctx) =>
    ctx.db.insert("privateCards", {
      ownerId: OWNER,
      requestId,
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      ...(privateSetId ? { privateSetId } : {}),
      cardNumber: "7",
      player: "Mike Piazza",
      lastUpdated: 0,
    }),
  );
const privateSetOf = (s: S, requestId: Id<"cardRequests"> | Id<"requests">) =>
  s.t.run((ctx) =>
    ctx.db.insert("privateSets", { ownerId: OWNER, requestId, sportId: s.fx.sportId, year: "1986", brand: "Topps", name: "Traded", lastUpdated: 0 }),
  );

const get = <T extends "requests" | "syncReports" | "cardRequests" | "privateCards" | "privateSets">(s: S, id: Id<T>) =>
  s.t.run((ctx) => ctx.db.get(id as never)) as Promise<Doc<T> | null>;
const messages = (s: S, id: Id<"requests">) =>
  s.t.run((ctx) =>
    ctx.db
      .query("requestMessages")
      .withIndex("by_request_at", (q) => q.eq("requestId", id))
      .collect(),
  );
const requestsAll = (s: S) => s.t.run((ctx) => ctx.db.query("requests").collect());
const migrated = async (s: S, id: Id<"syncReports">) => (await get(s, id))!.migratedTo as Id<"requests">;

describe("syncReports: each legacy status becomes a request", () => {
  test("open: an open sync request with the collector's note as its one message, read on both sides", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s, { note: "Please look." });
    await phase(s, "syncReports");
    const req = (await get(s, await migrated(s, id)))!;
    expect(req).toMatchObject({
      kind: "sync",
      ownerId: OWNER,
      state: "open",
      label: "2024 Topps Chrome",
      subject: { variantId: s.fx.baseId, platform: "bsc" },
      detail: { cards: [{ cardId: s.fx.gooden1, reason: "noLink" }], heldBack: 1 },
      messageCount: 1,
      lastMessageFrom: "collector",
      collectorUnread: false,
      crewUnread: false,
    });
    expect(req.resolution).toBeUndefined();
    expect(req.awaitingSync).toBeUndefined();
    expect(req.closedAt).toBeUndefined();
    expect((await messages(s, req._id)).map((m) => [m.from, m.body, m.event])).toEqual([["collector", "Please look.", undefined]]);
  });

  test("open with no note has no messages and no last sender", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s);
    await phase(s, "syncReports");
    const req = (await get(s, await migrated(s, id)))!;
    expect(req).toMatchObject({ messageCount: 0 });
    expect(req.lastMessageFrom).toBeUndefined();
    expect(await messages(s, req._id)).toHaveLength(0);
  });

  test("fixed: closed by the crew with resolution fixed, the close note as a crew message, and never awaitingSync", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s, { status: "fixed", note: "help", closedBy: ADMIN_ID, closedAt: LATER, closeNote: "Linked." });
    await phase(s, "syncReports");
    const req = (await get(s, await migrated(s, id)))!;
    expect(req).toMatchObject({
      state: "closed",
      resolution: "fixed",
      closedBy: "crew",
      closedById: ADMIN_ID,
      closedAt: LATER,
      crewMessageAt: LATER,
      lastMessageFrom: "crew",
      messageCount: 2,
      collectorUnread: false,
      crewUnread: false,
    });
    expect(req.awaitingSync).toBeUndefined();
    const msgs = await messages(s, req._id);
    expect(msgs.map((m) => [m.from, m.body, m.event, m.resolution])).toEqual([
      ["collector", "help", undefined, undefined],
      ["crew", "Linked.", "closed", "fixed"],
    ]);
    expect(msgs[1].authorId).toBe(ADMIN_ID);
  });

  test("notABug: resolution notABug, and a close with no closedAt falls back to lastUpdated", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s, { status: "notABug", closeNote: "Their sheet." });
    await phase(s, "syncReports");
    const req = (await get(s, await migrated(s, id)))!;
    expect(req).toMatchObject({ state: "closed", resolution: "notABug", closedAt: 111, messageCount: 1 });
    expect((await messages(s, req._id)).map((m) => [m.body, m.resolution])).toEqual([["Their sheet.", "notABug"]]);
  });

  test("a closed report with no close note still gets its close event, with no body", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s, { status: "fixed", closedAt: 9 });
    await phase(s, "syncReports");
    const [m] = await messages(s, await migrated(s, id));
    expect(m).toMatchObject({ from: "crew", event: "closed", resolution: "fixed" });
    expect(m.body).toBeUndefined();
  });

  test("an open legacy report merges into a newer live request on the same set: its note joins that thread, openedAt moves back, no second request", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s, { note: "first words" });
    const legacyAt = (await get(s, id))!._creationTime;
    const liveId = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: OWNER,
        kind: "sync",
        state: "open",
        label: "live",
        openedAt: legacyAt + 10_000,
        activityAt: legacyAt + 10_000,
        messageCount: 1,
        collectorUnread: false,
        crewUnread: true,
        lastUpdated: 1,
        subject: { variantId: s.fx.baseId, platform: "bsc" },
        detail: { cards: [], heldBack: 1 },
      }),
    );
    const out = await phase(s, "syncReports");
    expect(out).toMatchObject({ merged: 1, migrated: 0 });
    expect(await migrated(s, id)).toBe(liveId);
    expect(await requestsAll(s)).toHaveLength(1);
    expect(await get(s, liveId)).toMatchObject({ openedAt: legacyAt, messageCount: 2, crewUnread: true });
    expect((await messages(s, liveId)).map((m) => m.body)).toEqual(["first words"]);
  });

  test("a closed legacy report is never merged into a live request, and an older live request is not merged into", async () => {
    const s = await setup();
    armed();
    const closed = await legacyReport(s, { status: "fixed", closedAt: 5 });
    const open = await legacyReport(s, { platform: "ebay" });
    await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: OWNER, kind: "sync", state: "open", label: "older", openedAt: 1, activityAt: 1, messageCount: 0,
        collectorUnread: false, crewUnread: false, lastUpdated: 1,
        subject: { variantId: s.fx.baseId, platform: "ebay" }, detail: { cards: [], heldBack: 1 },
      }),
    );
    const out = await phase(s, "syncReports");
    expect(out).toMatchObject({ merged: 0, migrated: 2 });
    expect(await migrated(s, closed)).not.toBe(await migrated(s, open));
    expect(await requestsAll(s)).toHaveLength(3);
  });
});

describe("cardRequests: each legacy status becomes a request, and what it made is re-pointed", () => {
  test("waiting: an open card request, its note a message, its private card re-pointed", async () => {
    const s = await setup();
    armed();
    const id = await legacyRequest(s, { notes: "gold foil", searched: "piazza 7" });
    const card = await privateCardOf(s, id);
    await s.t.run((ctx) => ctx.db.patch(id, { privateCardId: card }));
    const out = await phase(s, "cardRequests");
    expect(out).toMatchObject({ migrated: 1, repointed: 1 });
    const req = (await get(s, (await get(s, id))!.migratedTo!))!;
    expect(req).toMatchObject({
      kind: "card",
      state: "open",
      subject: { privateCardId: card },
      detail: { searched: "piazza 7" },
      messageCount: 1,
      lastMessageFrom: "collector",
      collectorUnread: false,
      crewUnread: false,
    });
    expect(req.resolution).toBeUndefined();
    expect((await get(s, card))!.requestId).toBe(req._id);
    expect((await messages(s, req._id)).map((m) => [m.from, m.body])).toEqual([["collector", "gold foil"]]);
  });

  test("added: resolution added, the decision note a crew message, the added card kept in the detail", async () => {
    const s = await setup();
    armed();
    const id = await legacyRequest(s, { status: "added", notes: "n", decidedBy: ADMIN_ID, decidedAt: LATER, decisionNote: "Added it.", addedCardId: s.fx.gooden1 });
    await phase(s, "cardRequests");
    const req = (await get(s, (await get(s, id))!.migratedTo!))!;
    expect(req).toMatchObject({
      state: "closed",
      resolution: "added",
      closedBy: "crew",
      closedById: ADMIN_ID,
      closedAt: LATER,
      crewMessageAt: LATER,
      detail: { addedCardId: s.fx.gooden1 },
      messageCount: 2,
    });
    expect((await messages(s, req._id)).map((m) => [m.from, m.body, m.event, m.resolution])).toEqual([
      ["collector", "n", undefined, undefined],
      ["crew", "Added it.", "closed", "added"],
    ]);
  });

  test("declined: resolution declined with its note; a set request keeps its private set, whose cards are all re-pointed", async () => {
    const s = await setup();
    armed();
    const id = await legacyRequest(s, { kind: "set", status: "declined", decidedAt: 8000, decisionNote: "No." });
    const set = await privateSetOf(s, id);
    const a = await privateCardOf(s, id, set);
    const b = await privateCardOf(s, id, set);
    const stray = await privateCardOf(s, await legacyRequest(s), set);
    await s.t.run((ctx) => ctx.db.patch(id, { privateSetId: set }));
    const out = await phase(s, "cardRequests");
    const newId = (await get(s, id))!.migratedTo!;
    expect(out.repointed).toBe(3);
    expect(await get(s, newId)).toMatchObject({ kind: "set", state: "closed", resolution: "declined", subject: { privateSetId: set } });
    expect((await get(s, set))!.requestId).toBe(newId);
    expect([(await get(s, a))!.requestId, (await get(s, b))!.requestId]).toEqual([newId, newId]);
    // A card in the set that names some other request is not this one's to move.
    expect((await get(s, stray))!.requestId).not.toBe(newId);
    expect((await messages(s, newId)).map((m) => [m.body, m.resolution])).toEqual([["No.", "declined"]]);
  });

  test("a closed request with no notes: one close event, last message from the crew, nothing awaiting", async () => {
    const s = await setup();
    armed();
    const id = await legacyRequest(s, { status: "declined" });
    await phase(s, "cardRequests");
    const req = (await get(s, (await get(s, id))!.migratedTo!))!;
    expect(req).toMatchObject({ messageCount: 1, lastMessageFrom: "crew", closedAt: 222 });
    expect(req).not.toHaveProperty("awaitingSync");
  });
});

describe("the whole run", () => {
  test("every migrated row starts read on both sides and never awaitingSync, whatever its status", async () => {
    const s = await setup();
    armed();
    await legacyReport(s, { note: "a" });
    await legacyReport(s, { platform: "ebay", status: "fixed", note: "b", closeNote: "c", closedAt: 3 });
    await legacyRequest(s, { notes: "d" });
    await legacyRequest(s, { status: "added", notes: "e", decisionNote: "f", decidedAt: 4 });
    await runAll(s);
    const rows = await requestsAll(s);
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.collectorUnread).toBe(false);
      expect(r.crewUnread).toBe(false);
      expect(r.awaitingSync).toBeUndefined();
    }
  });

  test("a second run changes nothing: legacy rows with migratedTo are skipped, and messages are not doubled", async () => {
    const s = await setup();
    armed();
    await legacyReport(s, { note: "a" });
    const req = await legacyRequest(s, { notes: "d" });
    const card = await privateCardOf(s, req);
    await s.t.run((ctx) => ctx.db.patch(req, { privateCardId: card }));
    await runAll(s);
    const snapshot = JSON.stringify([await requestsAll(s), await s.t.run((ctx) => ctx.db.query("requestMessages").collect())]);
    const again = await phase(s, "syncReports");
    expect(again).toMatchObject({ alreadyMigrated: 1, migrated: 0, merged: 0 });
    expect(await phase(s, "cardRequests")).toMatchObject({ alreadyMigrated: 1, migrated: 0, repointed: 0 });
    await phase(s, "privateSets");
    await phase(s, "privateCards");
    expect(JSON.stringify([await requestsAll(s), await s.t.run((ctx) => ctx.db.query("requestMessages").collect())])).toBe(snapshot);
  });

  test("the sweep re-points a straggler private card through its legacy row, and counts one with no migratedTo as orphaned, never guessing", async () => {
    const s = await setup();
    armed();
    const moved = await legacyRequest(s);
    await phase(s, "cardRequests");
    const stragglerSet = await privateSetOf(s, moved);
    const straggler = await privateCardOf(s, moved);
    const unmoved = await legacyRequest(s);
    const orphan = await privateCardOf(s, unmoved);
    const target = (await get(s, moved))!.migratedTo!;
    await phase(s, "privateSets");
    const out = await phase(s, "privateCards");
    expect((await get(s, stragglerSet))!.requestId).toBe(target);
    expect((await get(s, straggler))!.requestId).toBe(target);
    expect(out).toMatchObject({ repointed: 1, orphaned: 1 });
    expect((await get(s, orphan))!.requestId).toBe(unmoved);
  });

  test("a card already on a request id is left alone by the sweep", async () => {
    const s = await setup();
    armed();
    const req = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: OWNER, kind: "card", state: "open", label: "x", openedAt: 1, activityAt: 1, messageCount: 0,
        collectorUnread: false, crewUnread: false, lastUpdated: 1, subject: {}, detail: {},
      }),
    );
    await privateCardOf(s, req);
    expect(await phase(s, "privateCards")).toMatchObject({ scanned: 1, repointed: 0, orphaned: 0 });
  });
});

describe("the two arms", () => {
  test("without confirm it is a dry run: counts, writes nothing, schedules nothing, even on an armed deployment", async () => {
    const s = await setup();
    armed();
    const id = await legacyReport(s, { note: "a" });
    const out = await phase(s, "syncReports", false);
    expect(out).toMatchObject({ armed: false, refused: false, migrated: 1 });
    expect(await requestsAll(s)).toHaveLength(0);
    expect((await get(s, id))!.migratedTo).toBeUndefined();
    expect(await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(0);
  });

  test("confirm on a deployment without the flag is refused, not thrown, and writes nothing", async () => {
    const s = await setup();
    vi.stubEnv("ALLOW_REQUESTS_BACKFILL", "");
    const id = await legacyReport(s);
    const out = await phase(s, "syncReports");
    expect(out).toMatchObject({ armed: false, refused: true });
    expect(await requestsAll(s)).toHaveLength(0);
    expect((await get(s, id))!.migratedTo).toBeUndefined();
    vi.stubEnv("ALLOW_REQUESTS_BACKFILL", "0");
    expect((await phase(s, "syncReports")).refused).toBe(true);
  });

  test('the flag reads "1" or "true" and nothing else', async () => {
    const s = await setup();
    await legacyReport(s);
    vi.stubEnv("ALLOW_REQUESTS_BACKFILL", "yes");
    expect((await phase(s, "syncReports")).armed).toBe(false);
    vi.stubEnv("ALLOW_REQUESTS_BACKFILL", "true");
    expect((await phase(s, "syncReports")).armed).toBe(true);
  });

  test("armed, a page that is not the last schedules the next one; the last phase's last page schedules nothing", async () => {
    const s = await setup();
    armed();
    await legacyReport(s);
    const first = await phase(s, "syncReports");
    expect(first.isDone).toBe(false);
    const scheduled = await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].args[0]).toMatchObject({ confirm: "BACKFILL", phase: "cardRequests" });
    const last = await phase(s, "privateCards");
    expect(last.isDone).toBe(true);
    expect(await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(1);
  });

  test("a dry run never logs a note, body or label", async () => {
    const s = await setup();
    armed();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await legacyReport(s, { note: "SECRET-NOTE", label: "SECRET-LABEL" });
    await phase(s, "syncReports");
    await phase(s, "syncReports", false);
    const out = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("backfillRequests");
    expect(out).not.toContain("SECRET");
    log.mockRestore();
  });
});

describe("verify", () => {
  const verify = (s: S) => s.t.action(internal.backfillRequests.verify, {});

  test("counts what is left before the run, and every gating count reads zero after", async () => {
    const s = await setup();
    armed();
    await legacyReport(s, { note: "a" });
    const req = await legacyRequest(s);
    const set = await legacyRequest(s, { kind: "set" });
    const ps = await privateSetOf(s, set);
    await privateCardOf(s, req);
    await privateCardOf(s, set, ps);
    expect(await verify(s)).toMatchObject({
      syncReportsUnmigrated: 1,
      cardRequestsUnmigrated: 2,
      privateCardsOnLegacy: 2,
      privateSetsOnLegacy: 1,
      mismatched: 0,
      syncReports: 1,
      cardRequests: 2,
    });
    await s.t.run((ctx) => ctx.db.patch(req, { privateCardId: undefined }));
    await runAll(s);
    expect(await verify(s)).toEqual({
      syncReportsUnmigrated: 0,
      cardRequestsUnmigrated: 0,
      privateCardsOnLegacy: 0,
      privateSetsOnLegacy: 0,
      mismatched: 0,
      targetGone: 0,
      syncReports: 1,
      cardRequests: 2,
    });
  });

  test("a migrated request later withdrawn is targetGone (reported, not gating); a wrong owner or kind is mismatched", async () => {
    const s = await setup();
    armed();
    const a = await legacyReport(s);
    const b = await legacyRequest(s);
    const c = await legacyRequest(s, { kind: "set" });
    await runAll(s);
    await s.t.run(async (ctx) => {
      await ctx.db.delete((await ctx.db.get(a))!.migratedTo!);
      await ctx.db.patch((await ctx.db.get(b))!.migratedTo!, { ownerId: "someone_else" });
      await ctx.db.patch(c, { kind: "card" });
    });
    expect(await verify(s)).toMatchObject({ targetGone: 1, mismatched: 2, syncReportsUnmigrated: 0, cardRequestsUnmigrated: 0 });
  });
});
