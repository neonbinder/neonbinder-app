/**
 * NEO-536 — a collector's report of a held-back set (`syncReports.ts`) and
 * the dashboard's "with the crew" reads (`crewDesk.ts`), on the collection
 * fixture catalog. NEO-720: a report is a `requests` row of kind `sync`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { listedCleanlySince, SYNC_REPORT_QUEUE_SCAN } from "./syncReports";
import type { Doc } from "./_generated/dataModel";
import { CREW_DESK_REPORT_SCAN, CREW_DESK_SHOWN, CREW_DESK_WAITING } from "./crewDesk";
import { MAX_COLLECTOR_MESSAGES_PER_HOUR, MAX_COLLECTOR_THREAD_MESSAGES } from "../lib/requests/limits";
import {
  MAX_OPEN_SYNC_REPORTS,
  MAX_SYNC_REPORT_CARDS,
  MAX_SYNC_REPORT_DETAIL,
  SYNC_REPORT_GROUP_COUNT_CAP,
  heldBackSentence,
} from "../lib/collection/sync-report";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const ADMIN = { subject: "admin_003", role: "admin" };

type Reason =
  | "noLink"
  | "sharedLink"
  | "numberMismatch"
  | "noPrice"
  | "priceTooHigh"
  | "noCondition"
  | "graded"
  | "notOnSheet"
  | "rejected"
  | "missingAspect"
  | "noPhoto"
  | "setupIncomplete"
  | "noLeague"
  | "titleTooLong"
  | "sharedTitle";

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM), admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

function record(
  s: S,
  o: {
    ownerId?: string;
    platform?: "bsc" | "ebay";
    variantId?: Id<"selectorOptions">;
    status?: "idle" | "running" | "error";
    lastRunAt?: number;
    lastError?: string;
    problems?: Array<{ cardId?: Id<"cardChecklist">; reason: Reason; detail?: string }>;
    problemsTotal?: number;
  } = {},
) {
  return s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId: o.ownerId ?? ME.subject,
      variantId: o.variantId ?? s.fx.baseId,
      platform: o.platform ?? "bsc",
      status: o.status ?? "idle",
      lastRunAt: o.lastRunAt ?? 1000,
      ...(o.lastError !== undefined ? { lastError: o.lastError } : {}),
      problems: o.problems ?? [],
      ...(o.problemsTotal !== undefined ? { problemsTotal: o.problemsTotal } : {}),
      conditionsPushed: [],
      lastUpdated: 0,
    }),
  );
}

type SyncRow = Extract<Doc<"requests">, { kind: "sync" }>;

const allReports = async (s: S): Promise<SyncRow[]> =>
  (await s.t.run((ctx) => ctx.db.query("requests").collect())).filter((r): r is SyncRow => r.kind === "sync");
const messagesOf = (s: S, requestId: Id<"requests">) =>
  s.t.run((ctx) =>
    ctx.db
      .query("requestMessages")
      .withIndex("by_request_at", (q) => q.eq("requestId", requestId))
      .collect(),
  );

/** Strictly increasing `openedAt` for rows written straight in, so "oldest first" is the write order. */
let tick = 1_700_000_000_000;
const common = (ownerId: string, label: string) => {
  const at = (tick += 1000);
  return {
    ownerId,
    label,
    state: "open" as const,
    openedAt: at,
    activityAt: at,
    messageCount: 0,
    collectorUnread: false,
    crewUnread: false,
    lastUpdated: at,
  };
};
/** An open report of `ownerId`'s on one set and platform, written straight in. */
function openReport(s: S, ownerId: string, variantId: Id<"selectorOptions">, platform: "bsc" | "ebay", label?: string) {
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ...common(ownerId, label ?? `${variantId} ${platform}`),
      kind: "sync",
      subject: { variantId, platform },
      detail: { cards: [], heldBack: 1 },
    }),
  );
}

describe("report", () => {
  test("copies only the reportable reasons from the caller's own record; the detail only for rejected and missingAspect, cut to 200", async () => {
    const s = await setup();
    const long = "x".repeat(MAX_SYNC_REPORT_DETAIL + 50);
    await record(s, {
      problems: [
        { cardId: s.fx.gooden1, reason: "noPrice", detail: "No price set." },
        { cardId: s.fx.strawberry2, reason: "noLink", detail: "should not be kept" },
        { cardId: s.fx.gooden1, reason: "rejected", detail: `  ${long}  ` },
        { cardId: s.fx.gooden1Sliding, reason: "missingAspect", detail: "Year Manufactured" },
        { reason: "notOnSheet" },
        { cardId: s.fx.strawberry2, reason: "noPhoto" },
      ],
    });
    // Theirs, on the same set: never read for my report.
    await record(s, { ownerId: THEM.subject, problems: [{ cardId: s.fx.gooden1, reason: "sharedLink" }] });

    const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "  look please  " });
    expect(out.already).toBe(false);
    const [row] = await allReports(s);
    expect(row).toMatchObject({
      _id: out.id,
      ownerId: ME.subject,
      kind: "sync",
      label: "2024 Topps Chrome",
      state: "open",
      subject: { variantId: s.fx.baseId, platform: "bsc" },
      detail: { heldBack: 3 },
    });
    expect(row.detail.failure).toBeUndefined();
    expect(row.detail.cards).toEqual([
      { cardId: s.fx.strawberry2, reason: "noLink" },
      { cardId: s.fx.gooden1, reason: "rejected", detail: long.slice(0, MAX_SYNC_REPORT_DETAIL) },
      { cardId: s.fx.gooden1Sliding, reason: "missingAspect", detail: "Year Manufactured" },
    ]);
    // The note is the thread's first message, from the collector.
    expect((await messagesOf(s, out.id)).map((m) => [m.from, m.body])).toEqual([["collector", "look please"]]);
  });

  test("NEO-535: a title too long to list is the crew's to shorten, so a set holding only that is reportable; it keeps no detail", async () => {
    const s = await setup();
    await record(s, {
      platform: "ebay",
      problems: [
        // A stray detail is never kept: the hold is NB's own and its sync records none.
        { cardId: s.fx.gooden1, reason: "titleTooLong", detail: "should not be kept" },
        { cardId: s.fx.strawberry2, reason: "noPrice" },
      ],
    });
    const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });
    const [row] = await allReports(s);
    expect(row).toMatchObject({ subject: { platform: "ebay" }, detail: { heldBack: 1 } });
    expect(row.detail.cards).toEqual([{ cardId: s.fx.gooden1, reason: "titleTooLong" }]);

    const review = await s.admin.query(api.syncReports.review, { id: out.id });
    expect(review!.cards).toEqual([
      { cardId: s.fx.gooden1, reason: "titleTooLong", cardNumber: "1", cardLabel: "Dwight Gooden" },
    ]);
  });

  test(`keeps at most ${MAX_SYNC_REPORT_CARDS} cards, and heldBack counts them all`, async () => {
    const s = await setup();
    await record(s, {
      // NEO-973: different words each, so none is a repeat of another.
      problems: Array.from({ length: MAX_SYNC_REPORT_CARDS + 7 }, (_, i) => ({
        cardId: s.fx.gooden1,
        reason: "noLink" as const,
        detail: `Field ${i}`,
      })),
    });
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const [row] = await allReports(s);
    expect(row.detail.cards).toHaveLength(MAX_SYNC_REPORT_CARDS);
    expect(row.detail.heldBack).toBe(MAX_SYNC_REPORT_CARDS + 7);
  });

  test("NEO-973: a card held twice for one reason is reported as one, as its set row counts it", async () => {
    const s = await setup();
    await record(s, {
      problems: [
        { cardId: s.fx.gooden1, reason: "noLink" },
        { cardId: s.fx.gooden1, reason: "noLink" },
      ],
    });
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const [row] = await allReports(s);
    expect(row.detail).toEqual({ cards: [{ cardId: s.fx.gooden1, reason: "noLink" }], heldBack: 1 });
  });

  test("NEO-720: a sync that didn't finish is reportable, with NB's failure sentence; the cards may be none", async () => {
    const s = await setup();
    await record(s, { status: "error", lastError: "We couldn't read the sheet this time.", problems: [] });
    const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const [row] = await allReports(s);
    expect(row.detail).toEqual({ cards: [], heldBack: 0, failure: "We couldn't read the sheet this time." });
    // The admin's review says it, and the queue marks the set as failed.
    expect((await s.admin.query(api.syncReports.review, { id: out.id }))).toMatchObject({
      failure: "We couldn't read the sheet this time.",
      heldBack: 0,
      cards: [],
    });
    expect((await s.admin.query(api.syncReports.queue, {})).reports[0]).toMatchObject({ failed: true });
  });

  test("a failed sync that also holds a reportable card reports both", async () => {
    const s = await setup();
    await record(s, { status: "error", lastError: "Sheet unreadable.", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const [row] = await allReports(s);
    expect(row.detail).toMatchObject({ heldBack: 1, failure: "Sheet unreadable." });
    expect(row.detail.cards).toEqual([{ cardId: s.fx.gooden1, reason: "noLink" }]);
  });

  test("refuses with no record (another collector's record is not mine), or a set that neither failed nor holds a reportable card", async () => {
    const s = await setup();
    await record(s, { ownerId: THEM.subject, problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await expect(s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" })).rejects.toThrow(
      /hasn't synced there yet/,
    );

    await record(s, {
      platform: "ebay",
      problems: [
        { cardId: s.fx.gooden1, reason: "noPrice" },
        { cardId: s.fx.gooden1, reason: "setupIncomplete" },
        // A reportable reason with no NB card names nothing to report.
        { reason: "noLink" },
      ],
    });
    await expect(s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" })).rejects.toThrow(
      /needs the crew/,
    );
    expect(await allReports(s)).toEqual([]);
  });

  test("refuses signed out, and a note over 500 characters", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await expect(s.t.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" })).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "y".repeat(501) }),
    ).rejects.toThrow(/too long/);
    expect(await allReports(s)).toEqual([]);
  });

  test("a second report of the same open set refreshes it; a note is one more message, a blank one none", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "first" });
    await s.t.run((ctx) =>
      ctx.db.patch(rec, {
        problems: [
          { cardId: s.fx.gooden1, reason: "noLink" },
          { cardId: s.fx.strawberry2, reason: "sharedLink" },
        ],
      }),
    );
    const again = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    expect(again).toEqual({ id: first.id, already: true });
    const [row] = await allReports(s);
    expect(row.detail.heldBack).toBe(2);
    expect(row.detail.cards.map((c) => c.cardId)).toEqual([s.fx.gooden1, s.fx.strawberry2]);
    expect(await messagesOf(s, first.id)).toHaveLength(1);

    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "  " });
    expect(await messagesOf(s, first.id)).toHaveLength(1);
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "second" });
    expect((await messagesOf(s, first.id)).map((m) => m.body)).toEqual(["first", "second"]);
    expect(await allReports(s)).toHaveLength(1);
  });

  test("a report sent again with nothing new writes nothing; a changed card list or failure does", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "missingAspect", detail: "Team" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    // Stamp a known time, so any write shows.
    await s.t.run((ctx) => ctx.db.patch(first.id, { lastUpdated: 7, activityAt: 7 }));
    const times = async () => {
      const [row] = await allReports(s);
      return [row.lastUpdated, row.activityAt];
    };

    expect(await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" })).toEqual({
      id: first.id,
      already: true,
    });
    expect(await times()).toEqual([7, 7]);

    // A changed detail on the same card is a change.
    await s.t.run((ctx) =>
      ctx.db.patch(rec, { problems: [{ cardId: s.fx.gooden1, reason: "missingAspect", detail: "Year Manufactured" }] }),
    );
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    expect((await times())[0]).toBeGreaterThan(7);
    expect((await allReports(s))[0].detail.cards).toEqual([{ cardId: s.fx.gooden1, reason: "missingAspect", detail: "Year Manufactured" }]);

    // So is a failure the report did not carry.
    await s.t.run((ctx) => ctx.db.patch(first.id, { lastUpdated: 7, activityAt: 7 }));
    await s.t.run((ctx) => ctx.db.patch(rec, { status: "error", lastError: "Sheet unreadable." }));
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    expect((await times())[0]).toBeGreaterThan(7);
    expect((await allReports(s))[0].detail.failure).toBe("Sheet unreadable.");
  });

  test("a closed report is refreshed and its thread reopened, not a second request", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.admin.mutation(api.requests.crewClose, { id: first.id, resolution: "fixed", body: "Fixed it." });
    let [row] = await allReports(s);
    expect(row).toMatchObject({ state: "closed", resolution: "fixed", awaitingSync: true });

    const second = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "still held" });
    expect(second).toEqual({ id: first.id, already: false });
    [row] = await allReports(s);
    expect(row).toMatchObject({ state: "open", resolution: "fixed", crewUnread: true });
    expect(row.awaitingSync).toBeUndefined();
    expect(row.closedAt).toBeUndefined();
    expect(await allReports(s)).toHaveLength(1);
    const msgs = await messagesOf(s, first.id);
    expect(msgs.map((m) => [m.from, m.event, m.body])).toEqual([
      ["crew", "closed", "Fixed it."],
      ["collector", "reopened", "still held"],
    ]);

    // With no note it reopens too, as an event alone.
    await s.admin.mutation(api.requests.crewClose, { id: first.id, resolution: "notABug", body: "Not ours." });
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    [row] = await allReports(s);
    expect(row.state).toBe("open");
    expect((await messagesOf(s, first.id)).at(-1)).toMatchObject({ from: "collector", event: "reopened" });
  });

  test("NEO-720: a closed report whose thread is full still refreshes and reopens; only the note is refused", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.admin.mutation(api.requests.crewClose, { id: first.id, resolution: "fixed", body: "Fixed it." });
    await s.t.run((ctx) => ctx.db.patch(first.id, { messageCount: MAX_COLLECTOR_THREAD_MESSAGES }));
    await s.t.run((ctx) =>
      ctx.db.patch(rec, {
        problems: [
          { cardId: s.fx.gooden1, reason: "noLink" },
          { cardId: s.fx.strawberry2, reason: "sharedLink" },
        ],
      }),
    );
    const before = (await messagesOf(s, first.id)).length;

    const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "still held" });
    expect(out).toEqual({ id: first.id, already: false, noteAdded: false, noteRefused: "full" });
    const [row] = await allReports(s);
    expect(row).toMatchObject({ state: "open", crewUnread: false });
    expect(row.detail.heldBack).toBe(2);
    const msgs = await messagesOf(s, first.id);
    expect(msgs).toHaveLength(before + 1);
    expect(msgs.at(-1)).toMatchObject({ from: "collector", event: "reopened" });
    expect(msgs.at(-1)?.body).toBeUndefined();

    // With room on the thread the note lands as before.
    await s.admin.mutation(api.requests.crewClose, { id: first.id, resolution: "fixed", body: "Again." });
    await s.t.run((ctx) => ctx.db.patch(first.id, { messageCount: 3 }));
    expect(await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "still held" })).toEqual({
      id: first.id,
      already: false,
    });
  });

  test("NEO-720: an open report whose thread is full still refreshes its snapshot; only a different note is refused", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "first" });
    await s.t.run((ctx) => ctx.db.patch(first.id, { messageCount: MAX_COLLECTOR_THREAD_MESSAGES }));
    await s.t.run((ctx) =>
      ctx.db.patch(rec, {
        problems: [
          { cardId: s.fx.gooden1, reason: "noLink" },
          { cardId: s.fx.strawberry2, reason: "sharedLink" },
        ],
      }),
    );
    const before = (await messagesOf(s, first.id)).length;

    const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "different" });
    expect(out).toEqual({ id: first.id, already: true, noteAdded: false, noteRefused: "full" });
    const [row] = await allReports(s);
    expect(row.detail.heldBack).toBe(2);
    expect(await messagesOf(s, first.id)).toHaveLength(before);

    // The note already there is not a refusal: nothing new was asked of the thread.
    expect(await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "first" })).toEqual({
      id: first.id,
      already: true,
    });
  });

  test("NEO-720: the same note again on an open report posts no new message; a different one does", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "  look please " });
    await s.t.run((ctx) => ctx.db.patch(rec, { problems: [{ cardId: s.fx.gooden1, reason: "sharedLink" }] }));
    // The crew answers in between: the newest COLLECTOR message is still the note.
    await s.admin.mutation(api.requests.crewReply, { id: first.id, body: "On it." });
    expect(await messagesOf(s, first.id)).toHaveLength(2);

    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "look please" });
    expect((await messagesOf(s, first.id)).map((m) => m.body)).toEqual(["look please", "On it."]);
    // The snapshot is still refreshed.
    expect((await allReports(s))[0].detail.cards.map((c) => c.reason)).toEqual(["sharedLink"]);

    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "different now" });
    expect((await messagesOf(s, first.id)).map((m) => m.body)).toEqual(["look please", "On it.", "different now"]);
  });

  test("NEO-720: the hourly cap lets a brand-new report's opening note through; a re-report's note is a reply and meets it", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLeague" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "one" });
    // Thirty collector messages in the last hour, as replies would make.
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_COLLECTOR_MESSAGES_PER_HOUR; i += 1) {
        await ctx.db.insert("requestMessages", { requestId: first.id, ownerId: ME.subject, from: "collector", body: `m${i}`, at: Date.now() });
      }
    });
    await expect(s.me.mutation(api.requests.reply, { id: first.id, body: "one more" })).rejects.toThrow(/slow down/);

    // A new report's opening note lands past the cap (and counts toward it).
    const second = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay", note: "opening" });
    expect((await messagesOf(s, second.id)).map((m) => m.body)).toEqual(["opening"]);
    // A re-report's note is refused, the snapshot still refreshes.
    await s.t.run((ctx) => ctx.db.patch(rec, { problems: [{ cardId: s.fx.gooden1, reason: "sharedLink" }] }));
    const refreshed = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "refresh" });
    expect(refreshed).toEqual({ id: first.id, already: true, noteAdded: false, noteRefused: "slowDown" });
    expect((await messagesOf(s, first.id)).map((m) => m.body)).not.toContain("refresh");
    expect((await allReports(s)).find((r) => r._id === first.id)?.detail.cards.map((c) => c.reason)).toEqual(["sharedLink"]);
  });

  test("NEO-720: alternating two notes on an open report stops at the hourly cap; the snapshot still refreshes", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "a" });
    // The opening note was message 1 of the 30; each different note is one more.
    for (let i = 1; i < MAX_COLLECTOR_MESSAGES_PER_HOUR; i += 1) {
      const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: i % 2 ? "b" : "a" });
      expect(out).toEqual({ id: first.id, already: true });
    }
    expect(await messagesOf(s, first.id)).toHaveLength(MAX_COLLECTOR_MESSAGES_PER_HOUR);

    await s.t.run((ctx) => ctx.db.patch(rec, { problems: [{ cardId: s.fx.gooden1, reason: "sharedLink" }] }));
    // The 29th message was "b", so "a" is the next different note.
    const over = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "a" });
    expect(over).toEqual({ id: first.id, already: true, noteAdded: false, noteRefused: "slowDown" });
    expect(await messagesOf(s, first.id)).toHaveLength(MAX_COLLECTOR_MESSAGES_PER_HOUR);
    expect((await allReports(s))[0].detail.cards.map((c) => c.reason)).toEqual(["sharedLink"]);
  });

  test("NEO-720: a closed report past the hourly cap still refreshes and reopens; only the note is refused", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "one" });
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_COLLECTOR_MESSAGES_PER_HOUR; i += 1) {
        await ctx.db.insert("requestMessages", { requestId: first.id, ownerId: ME.subject, from: "collector", body: `m${i}`, at: Date.now() });
      }
    });
    await s.admin.mutation(api.requests.crewClose, { id: first.id, resolution: "fixed", body: "Done." });
    const out = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "back again" });
    expect(out).toEqual({ id: first.id, already: false, noteAdded: false, noteRefused: "slowDown" });
    expect((await allReports(s))[0]).toMatchObject({ state: "open" });
    expect((await messagesOf(s, first.id)).at(-1)).toMatchObject({ from: "collector", event: "reopened" });
    expect((await messagesOf(s, first.id)).at(-1)?.body).toBeUndefined();
  });

  test(`caps open reports at ${MAX_OPEN_SYNC_REPORTS} per collector, a reopen included`, async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_OPEN_SYNC_REPORTS; i++) {
        await ctx.db.insert("requests", {
          ...common(ME.subject, `Set ${i}`),
          kind: "sync",
          subject: { variantId: s.fx.goldId, platform: "bsc" },
          detail: { cards: [], heldBack: 1 },
        });
      }
    });
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await expect(s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" })).rejects.toThrow(
      new RegExp(`${MAX_OPEN_SYNC_REPORTS} reports open`),
    );
    // A closed report of mine on the set reopens into the same cap.
    const closed = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ...common(ME.subject, "closed"),
        kind: "sync",
        state: "closed",
        resolution: "fixed",
        closedBy: "crew",
        closedAt: 5,
        subject: { variantId: s.fx.baseId, platform: "ebay" },
        detail: { cards: [], heldBack: 1 },
      }),
    );
    await expect(s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" })).rejects.toThrow(
      new RegExp(`${MAX_OPEN_SYNC_REPORTS} reports open`),
    );
    expect((await s.t.run((ctx) => ctx.db.get(closed)))!.state).toBe("closed");
    // Someone else is not capped by mine.
    await record(s, { ownerId: THEM.subject, platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await expect(s.them.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" })).resolves.toMatchObject({
      already: false,
    });
  });
});

describe("withdraw", () => {
  test("deletes the caller's own report and its messages; another collector's reads as not found", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const mine = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "help" });

    await expect(s.them.mutation(api.syncReports.withdraw, { id: mine.id })).rejects.toThrow(/isn't one of yours/);
    await expect(s.t.mutation(api.syncReports.withdraw, { id: mine.id })).rejects.toThrow(/Not authenticated/);
    expect(await allReports(s)).toHaveLength(1);

    await s.me.mutation(api.syncReports.withdraw, { id: mine.id });
    expect(await allReports(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.query("requestMessages").collect())).toEqual([]);
  });

  test("deletes a thread longer than one page of messages, every one of them", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const mine = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "help" });
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 600; i += 1) {
        await ctx.db.insert("requestMessages", { requestId: mine.id, ownerId: ME.subject, from: "collector", event: "reopened", at: Date.now() + i });
      }
    });
    await s.me.mutation(api.syncReports.withdraw, { id: mine.id });
    expect(await allReports(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.query("requestMessages").collect())).toEqual([]);
  });

  test("refuses a thread past the safe bound and deletes nothing", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const mine = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "help" });
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 1000; i += 1) {
        await ctx.db.insert("requestMessages", { requestId: mine.id, ownerId: ME.subject, from: "collector", event: "reopened", at: Date.now() + i });
      }
    });
    await expect(s.me.mutation(api.syncReports.withdraw, { id: mine.id })).rejects.toThrow(/too long to withdraw/);
    expect(await allReports(s)).toHaveLength(1);
    expect(await messagesOf(s, mine.id)).toHaveLength(1001);
  });

  test("is refused once the crew has posted, a reply or a close", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const replied = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const closed = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });
    await s.admin.mutation(api.requests.crewReply, { id: replied.id, body: "On it." });
    await s.admin.mutation(api.requests.crewClose, { id: closed.id, resolution: "fixed" });

    for (const id of [replied.id, closed.id]) {
      await expect(s.me.mutation(api.syncReports.withdraw, { id })).rejects.toThrow(/crew has answered/);
    }
    expect(await allReports(s)).toHaveLength(2);
  });

  test("another kind of request is not a report to withdraw", async () => {
    const s = await setup();
    const cardRequest = await s.t.run((ctx) =>
      ctx.db.insert("requests", { ...common(ME.subject, "card"), kind: "card", subject: {}, detail: {} }),
    );
    await expect(s.me.mutation(api.syncReports.withdraw, { id: cardRequest })).rejects.toThrow(/isn't one of yours/);
  });
});

describe("closing is the engine's: Mark fixed and Not a bug settle the whole group", () => {
  async function twoReports(s: S) {
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { ownerId: THEM.subject, problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    // Mine on the other platform: a different group.
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const mine = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const theirs = await s.them.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const other = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });
    return { mine: mine.id, theirs: theirs.id, other: other.id };
  }

  test("is admin-only and writes nothing for anyone else", async () => {
    const s = await setup();
    const ids = await twoReports(s);
    await expect(s.t.mutation(api.requests.crewClose, { id: ids.mine, resolution: "fixed" })).rejects.toThrow(/Not authenticated/);
    await expect(s.me.mutation(api.requests.crewClose, { id: ids.mine, resolution: "fixed" })).rejects.toThrow(
      /Admin access required/,
    );
    expect((await allReports(s)).map((r) => r.state)).toEqual(["open", "open", "open"]);
  });

  test("closes every open report on the set and platform, whoever sent it, and nothing else", async () => {
    const s = await setup();
    const ids = await twoReports(s);
    expect(await s.admin.mutation(api.requests.crewClose, { id: ids.theirs, resolution: "fixed" })).toEqual({ closed: 2 });
    const by = new Map((await allReports(s)).map((r) => [r._id, r]));
    for (const id of [ids.mine, ids.theirs]) {
      expect(by.get(id)).toMatchObject({ state: "closed", resolution: "fixed", closedBy: "crew", closedById: ADMIN.subject, awaitingSync: true });
      expect(by.get(id)!.closedAt).toBeTypeOf("number");
    }
    expect(by.get(ids.other)!.state).toBe("open");
    await expect(s.admin.mutation(api.requests.crewClose, { id: ids.mine, resolution: "fixed" })).rejects.toThrow(/closed already/);
  });

  test("Not a bug needs a note, and the collector reads it (never who closed it)", async () => {
    const s = await setup();
    const ids = await twoReports(s);
    await expect(s.admin.mutation(api.requests.crewClose, { id: ids.mine, resolution: "notABug" })).rejects.toThrow(/Add a note/);
    expect((await allReports(s)).every((r) => r.state === "open")).toBe(true);

    await s.admin.mutation(api.requests.crewClose, { id: ids.mine, resolution: "notABug", body: " That card isn't on their sheet. " });
    const thread = await s.me.query(api.requests.thread, { id: ids.mine });
    expect(thread!.request).toMatchObject({ state: "closed", resolution: "notABug", closedBy: "crew" });
    expect(thread!.messages.at(-1)).toMatchObject({ from: "crew", event: "closed", body: "That card isn't on their sheet." });
    expect(JSON.stringify(thread)).not.toContain(ADMIN.subject);
    expect(await allReports(s).then((rows) => rows.find((r) => r._id === ids.mine)!.awaitingSync)).toBeUndefined();
  });
});

describe("myStatus", () => {
  test("each reported card by number, player and parallel or insert, live from the caller's own sync record", async () => {
    const s = await setup();
    const rec = await record(s, {
      variantId: s.fx.goldId,
      lastRunAt: 2000,
      problems: [
        { cardId: s.fx.gold1, reason: "noLink" },
        // Held back, but the collector's own to fix: never in the report.
        { cardId: s.fx.futureStar, reason: "noPrice" },
      ],
    });
    await s.t.run((ctx) => ctx.db.patch(rec, { lastSuccessAt: 2000 }));
    // Mine reports one card on the set; the other collector's record is not read.
    await record(s, { ownerId: THEM.subject, variantId: s.fx.goldId, problems: [] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.goldId, platform: "bsc" });

    const held = await s.me.query(api.syncReports.myStatus, { id: r.id });
    expect(held).toMatchObject({
      variantId: s.fx.goldId,
      platform: "bsc",
      lastFinishedAt: 2000,
      lastRunFailed: false,
    });
    expect(held!.cards).toEqual([
      {
        key: s.fx.gold1,
        number: "1",
        player: "Dwight Gooden",
        variation: "Gold Refractor",
        reason: "BuySportsCards has no match for this card yet, so there's nowhere to list it.",
        state: "held",
      },
    ]);
    expect(held!.failure).toBeUndefined();
    expect(held!.awaiting).toBeUndefined();

    // A later sync no longer holds it back: listed.
    await s.t.run((ctx) => ctx.db.patch(rec, { lastRunAt: 3000, lastSuccessAt: 3000, problems: [] }));
    const listed = await s.me.query(api.syncReports.myStatus, { id: r.id });
    expect(listed!.cards[0].state).toBe("listed");
    expect(listed!.lastFinishedAt).toBe(3000);
  });

  test("NEO-720: the thread says noLeague without the Report prompt (the card is reported already); the dashboard's words are unchanged", async () => {
    const s = await setup();
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLeague" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });
    const held = await s.me.query(api.syncReports.myStatus, { id: r.id });
    expect(held!.cards[0].reason).toBe("eBay listings need a league, and this card doesn't have one yet.");
    expect(held!.cards[0].reason).not.toMatch(/report/i);
    expect(heldBackSentence({ reason: "noLeague" }, "ebay")).toBe(
      "eBay listings need a league, and this card doesn't have one yet. Report it and our crew sets it.",
    );
  });

  test("NEO-816: the variation reads the Display Name when one is typed, and an insert the parallel already says is not said twice", async () => {
    const s = await setup();
    await record(s, { variantId: s.fx.goldId, problems: [{ cardId: s.fx.gold1, reason: "noLink" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.goldId, platform: "bsc" });
    const variation = async () => (await s.me.query(api.syncReports.myStatus, { id: r.id }))!.cards[0].variation;
    expect(await variation()).toBe("Gold Refractor");

    // An insert row: its Display Name in place of its full name.
    await s.t.run((ctx) => ctx.db.patch(s.fx.goldId, { metadata: { displayName: "Gold" } }));
    expect(await variation()).toBe("Gold");

    // A parallel under an insert: both names, the insert once.
    const parallelId = await s.t.run(async (ctx) => {
      const id = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Gold Wave",
        parentId: s.fx.futureStarsId,
        platformData: {},
        isCustom: false,
        children: [],
        lastUpdated: 0,
      } as never);
      await ctx.db.patch(s.fx.gold1, { selectorOptionId: id });
      return id;
    });
    expect(await variation()).toBe("Future Stars Gold Wave");
    // The parallel's own name opens with the insert's whole name: the insert is dropped.
    await s.t.run((ctx) => ctx.db.patch(parallelId, { value: "Future Stars Gold Wave" }));
    expect(await variation()).toBe("Future Stars Gold Wave");
    // Display Names stand in for both, and the repeat rule reads the insert's Display Name too.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.fx.futureStarsId, { metadata: { displayName: "Stars" } });
      await ctx.db.patch(parallelId, { metadata: { displayName: "Gold Wave" } });
    });
    expect(await variation()).toBe("Stars Gold Wave");
    await s.t.run((ctx) => ctx.db.patch(parallelId, { metadata: { displayName: "Stars Gold Wave" } }));
    expect(await variation()).toBe("Stars Gold Wave");
  });

  test("a base card has no variation; a held-back list cut at the writer's cap never says listed", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.t.run((ctx) => ctx.db.patch(rec, { problems: [], problemsTotal: 5 }));
    const out = await s.me.query(api.syncReports.myStatus, { id: r.id });
    expect(out!.cards).toHaveLength(1);
    expect(out!.cards[0]).not.toHaveProperty("variation");
    expect(out!.cards[0].state).toBe("held");
  });

  test("a failed last run says so, with NB's sentence; a card gone from NB is left out", async () => {
    const s = await setup();
    const rec = await record(s, {
      problems: [
        { cardId: s.fx.gooden1, reason: "noLink" },
        { cardId: s.fx.strawberry2, reason: "noLink" },
      ],
    });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.t.run((ctx) => ctx.db.patch(rec, { status: "error", lastError: "We couldn't read the sheet." }));
    await s.t.run((ctx) => ctx.db.delete(s.fx.strawberry2));
    const out = await s.me.query(api.syncReports.myStatus, { id: r.id });
    expect(out).toMatchObject({ lastRunFailed: true, failure: "We couldn't read the sheet." });
    expect(out!.cards.map((c) => c.key)).toEqual([s.fx.gooden1]);
  });

  test("a Mark-fixed report says where it waits: a sync to see it land, or still held after one", async () => {
    const s = await setup();
    const rec = await record(s, { lastRunAt: 1000, problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.admin.mutation(api.requests.crewClose, { id: r.id, resolution: "fixed" });
    const fixedAt = (await allReports(s))[0].closedAt!;
    expect((await s.me.query(api.syncReports.myStatus, { id: r.id }))!.awaiting).toBe("syncToSee");
    // A clean finish after the fix that still holds the card: still held.
    await s.t.run((ctx) => ctx.db.patch(rec, { lastRunAt: fixedAt + 10 }));
    expect((await s.me.query(api.syncReports.myStatus, { id: r.id }))!.awaiting).toBe("stillHeld");
  });

  test("the caller's own only: a foreign, malformed, gone or card-request id reads as null; signed out is refused", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const cardRequest = await s.t.run((ctx) =>
      ctx.db.insert("requests", { ...common(ME.subject, "card"), kind: "card", subject: {}, detail: {} }),
    );
    expect(await s.them.query(api.syncReports.myStatus, { id: r.id })).toBeNull();
    expect(await s.admin.query(api.syncReports.myStatus, { id: r.id })).toBeNull();
    for (const id of ["", "not-an-id", cardRequest]) expect(await s.me.query(api.syncReports.myStatus, { id })).toBeNull();
    await s.me.mutation(api.syncReports.withdraw, { id: r.id });
    expect(await s.me.query(api.syncReports.myStatus, { id: r.id })).toBeNull();
    await expect(s.t.query(api.syncReports.myStatus, { id: r.id })).rejects.toThrow(/Not authenticated/);
  });
});

describe("queue and review", () => {
  test("admin-only; one row per set and platform, oldest first, with how many others reported it; no collector ids", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { ownerId: THEM.subject, problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { variantId: s.fx.goldId, platform: "ebay", problems: [{ cardId: s.fx.gold1, reason: "rejected", detail: "Blurry" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "help" });
    await s.them.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const gold = await s.me.mutation(api.syncReports.report, { variantId: s.fx.goldId, platform: "ebay" });

    await expect(s.t.query(api.syncReports.queue, {})).rejects.toThrow(/Not authenticated/);
    await expect(s.me.query(api.syncReports.queue, {})).rejects.toThrow(/Admin access required/);
    const out = await s.admin.query(api.syncReports.queue, {});
    expect(out.more).toBe(false);
    expect(out.reports.map((r) => [r._id, r.platform, r.alsoReportedBy])).toEqual([
      [first.id, "bsc", 1],
      [gold.id, "ebay", 0],
    ]);
    expect(JSON.stringify(out)).not.toContain(ME.subject);
    expect(JSON.stringify(out)).not.toContain(THEM.subject);
  });

  test(`queue: reads at most ${SYNC_REPORT_QUEUE_SCAN} + 1 open reports and counts each set among them; past that, "more"`, async () => {
    const s = await setup();
    // The oldest set, then enough reports on a second set to run past the scan.
    const old = await openReport(s, ME.subject, s.fx.goldId, "bsc", "gold");
    await s.t.run(async (ctx) => {
      for (let i = 0; i < SYNC_REPORT_QUEUE_SCAN + 2; i++) {
        await ctx.db.insert("requests", {
          ...common(`collector_${i}`, "base"),
          kind: "sync",
          subject: { variantId: s.fx.baseId, platform: "bsc" },
          detail: { cards: [], heldBack: 1 },
        });
      }
    });
    // Newest of all, on the oldest set: past the scan, so not counted here (the review counts it).
    await openReport(s, THEM.subject, s.fx.goldId, "bsc", "gold");
    const out = await s.admin.query(api.syncReports.queue, {});
    expect(out.more).toBe(true);
    expect(out.reports.map((r) => [r.label, r.alsoReportedBy])).toEqual([
      ["gold", 0],
      ["base", SYNC_REPORT_GROUP_COUNT_CAP],
    ]);
    expect((await s.admin.query(api.syncReports.review, { id: old }))!.alsoReportedBy).toBe(1);
  });

  test("the crew's open list quotes the collector's newest message, past a crew reply; a report with none shows none", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLeague" }] });
    const withNote = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "  it won't list " });
    await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc", note: "a later thought" });
    const bare = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });
    const quoted = async () => {
      const out = await s.admin.query(api.requests.queue, { view: "open", kind: "listings" });
      return new Map(out.rows.map((r) => [r._id as string, r]));
    };
    expect((await quoted()).get(withNote.id)?.note).toBe("a later thought");
    // The crew writing last does not hide what the collector last said.
    await s.admin.mutation(api.requests.crewReply, { id: withNote.id, body: "On it." });
    const byId = await quoted();
    expect(byId.get(withNote.id)?.note).toBe("a later thought");
    expect(byId.get(bare.id)).toBeDefined();
    expect(byId.get(bare.id)).not.toHaveProperty("note");
  });

  test("queue note: the collector's note is quoted only while it is among the newest 5 messages; the newest collector message wins", async () => {
    const s = await setup();
    const held = [{ cardId: s.fx.gooden1, reason: "noLink" as const }];
    await record(s, { problems: held });
    const mk = async (variantId: Id<"selectorOptions">) => (await s.me.mutation(api.syncReports.report, { variantId, platform: "bsc" })).id;
    const crewOnly = await mk(s.fx.baseId);
    await record(s, { variantId: s.fx.goldId, problems: held });
    const withCrew = await mk(s.fx.goldId);
    let at = 2_000_000_000_000;
    // Counted as the engine counts them: the queue reads a thread only when `messageCount` says it has messages.
    const post = (id: Id<"requests">, from: "collector" | "crew", body: string) =>
      s.t.run(async (ctx) => {
        await ctx.db.insert("requestMessages", { requestId: id, ownerId: ME.subject, from, body, at: (at += 1000) });
        const was = (await ctx.db.get(id))!;
        await ctx.db.patch(id, { messageCount: was.messageCount + 1, lastMessageFrom: from });
      });
    const noteOf = async (id: Id<"requests">) =>
      (await s.admin.query(api.requests.queue, { view: "open", kind: "listings" })).rows.find((r) => r._id === id)?.note;
    // Collector note, then 5 crew replies: it is the 6th newest, out of reach.
    await post(crewOnly, "collector", "buried");
    for (let i = 0; i < 5; i++) await post(crewOnly, "crew", `crew ${i}`);
    expect(await noteOf(crewOnly)).toBeUndefined();
    // Collector note, then 4 crew replies: it is the 5th newest, still quoted.
    await post(withCrew, "collector", "old note");
    await post(withCrew, "collector", "newest note");
    for (let i = 0; i < 4; i++) await post(withCrew, "crew", `crew ${i}`);
    expect(await noteOf(withCrew)).toBe("newest note");
  });

  test("review: a malformed id, or another table's id, reads as not there rather than throwing", async () => {
    const s = await setup();
    const cardRequest = await s.t.run((ctx) =>
      ctx.db.insert("requests", { ...common(ME.subject, "card"), kind: "card", subject: {}, detail: {} }),
    );
    const privateCard = await s.t.run((ctx) =>
      ctx.db.insert("privateCards", {
        ownerId: ME.subject,
        requestId: cardRequest,
        setId: s.fx.setId,
        variantId: s.fx.baseId,
        cardNumber: "9",
        player: "X",
        lastUpdated: 0,
      }),
    );
    for (const id of ["", " ", "not-an-id", "%00", "j57".repeat(40), privateCard, cardRequest]) {
      expect(await s.admin.query(api.syncReports.review, { id })).toBeNull();
    }
  });

  test("review: the held cards by NB number and name (gone ones counted), the owner, the group, and null for a bad id", async () => {
    const s = await setup();
    await record(s, {
      problems: [
        { cardId: s.fx.strawberry2, reason: "noLink" },
        { cardId: s.fx.gooden1, reason: "rejected", detail: "Too blurry" },
      ],
    });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.t.run((ctx) => ctx.db.delete(s.fx.strawberry2));

    await expect(s.me.query(api.syncReports.review, { id: r.id })).rejects.toThrow(/Admin access required/);
    const out = await s.admin.query(api.syncReports.review, { id: r.id });
    expect(out).toMatchObject({
      _id: r.id,
      state: "open",
      label: "2024 Topps Chrome",
      ownerId: ME.subject,
      heldBack: 2,
      cardsGone: 1,
      alsoReportedBy: 0,
    });
    expect(out!.cards).toEqual([
      { cardId: s.fx.gooden1, reason: "rejected", detail: "Too blurry", cardNumber: "1", cardLabel: "Dwight Gooden" },
    ]);
    // Still held back on the owner's record: not listed cleanly.
    expect(out!.listedCleanlySince).toBeUndefined();
    expect(await s.admin.query(api.syncReports.review, { id: "not-an-id" })).toBeNull();
  });

  test("review: listedCleanlySince is the owner's last run once it no longer holds a reported card back", async () => {
    const s = await setup();
    const rec = await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    // A later run that holds back only a card nobody reported.
    await s.t.run((ctx) =>
      ctx.db.patch(rec, { lastRunAt: 5000, problems: [{ cardId: s.fx.strawberry2, reason: "noPrice" }], problemsTotal: 1 }),
    );
    expect((await s.admin.query(api.syncReports.review, { id: r.id }))!.listedCleanlySince).toBe(5000);
    // It stays open: nothing closes on its own.
    expect((await allReports(s))[0].state).toBe("open");
  });
});

describe("listedCleanlySince (pure)", () => {
  const reported = [{ cardId: "c1" }];
  test("only a finished run whose whole held-back list names none of the reported cards", () => {
    expect(listedCleanlySince(null, reported)).toBeUndefined();
    expect(listedCleanlySince({ status: "idle", lastRunAt: 9, problems: [] }, reported)).toBe(9);
    expect(listedCleanlySince({ status: "running", lastRunAt: 9, problems: [] }, reported)).toBeUndefined();
    expect(listedCleanlySince({ status: "error", lastRunAt: 9, problems: [] }, reported)).toBeUndefined();
    expect(listedCleanlySince({ status: "idle", problems: [] }, reported)).toBeUndefined();
    expect(
      listedCleanlySince({ status: "idle", lastRunAt: 9, problems: [{ cardId: "c1" as never, reason: "noPrice" }] }, reported),
    ).toBeUndefined();
    // Cut at the writer's cap: a reported card could hide past it.
    expect(listedCleanlySince({ status: "idle", lastRunAt: 9, problems: [], problemsTotal: 3 }, reported)).toBeUndefined();
  });
});

describe("crewDesk", () => {
  /** Open card and set requests written straight in, alternating kinds, oldest first. */
  async function requests(s: S, ownerId: string, n: number, status: "waiting" | "added" | "declined" = "waiting") {
    await s.t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        const base = { ...common(ownerId, `${ownerId} ${status} ${i}`), ...(status === "waiting" ? {} : { state: "closed" as const }) };
        const resolution = status === "waiting" ? {} : { resolution: status };
        if (i % 2 === 0) await ctx.db.insert("requests", { ...base, ...resolution, kind: "card", subject: {}, detail: {} });
        else await ctx.db.insert("requests", { ...base, ...resolution, kind: "set", subject: {}, detail: {} });
      }
    });
  }

  test("mine: only the caller's open requests and open reports, newest first, capped with totals", async () => {
    const s = await setup();
    await requests(s, ME.subject, CREW_DESK_SHOWN + 2);
    await requests(s, ME.subject, 2, "declined");
    await requests(s, ME.subject, 1, "added");
    await requests(s, THEM.subject, 3);
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { ownerId: THEM.subject, problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const bsc = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const ebay = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });
    await s.them.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    // Closed: not on the dashboard's open asks.
    await s.admin.mutation(api.requests.crewClose, { id: ebay.id, resolution: "fixed" });

    await expect(s.t.query(api.crewDesk.mine, {})).rejects.toThrow(/Not authenticated/);
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requestsTotal).toBe(CREW_DESK_SHOWN + 2);
    expect(out.requests).toHaveLength(CREW_DESK_SHOWN);
    expect(out.requests[0].label).toBe(`${ME.subject} waiting ${CREW_DESK_SHOWN + 1}`);
    expect(out.requests.every((r) => r.label.startsWith(`${ME.subject} waiting`))).toBe(true);
    expect(out.reportsTotal).toBe(1);
    expect(out.reports.map((r) => [r.platform, r.label, r.heldBack])).toEqual([["bsc", "2024 Topps Chrome", 1]]);
    // Only the open one is a reported set; never theirs, never a closed one.
    expect(out.reportedKeys).toEqual([{ variantId: s.fx.baseId, platform: "bsc", requestId: bsc.id, state: "open" }]);
    // The newest request on each set, in either state, so a closed one still links.
    expect(out.requestKeys).toEqual([
      { variantId: s.fx.baseId, platform: "bsc", requestId: bsc.id, state: "open" },
      { variantId: s.fx.baseId, platform: "ebay", requestId: ebay.id, state: "closed" },
    ]);
  });

  test("mine: notices name a request with an unopened crew reply (open or closed) and a fixed report waiting on a sync, with the crew's words", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { platform: "ebay", problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const bsc = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const ebay = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "ebay" });

    // Nothing from the crew yet: no notice, Withdraw still possible.
    let out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toEqual([]);
    expect(out.reports.every((r) => r.crewReplied === false)).toBe(true);

    // A plain reply on the open bsc report; Mark fixed (with words) on ebay.
    await s.admin.mutation(api.requests.crewReply, { id: bsc.id, body: "Looking at it." });
    await s.admin.mutation(api.requests.crewClose, { id: ebay.id, resolution: "fixed", body: "League's set." });
    out = await s.me.query(api.crewDesk.mine, {});
    const byId = new Map(out.notices.map((n) => [n._id, n]));
    expect(byId.get(bsc.id)).toMatchObject({
      state: "open",
      unread: true,
      crewReplied: true,
      crewText: "Looking at it.",
    });
    expect(byId.get(bsc.id)?.awaiting).toBeUndefined();
    expect(byId.get(ebay.id)).toMatchObject({
      state: "closed",
      platform: "ebay",
      unread: true,
      awaiting: "syncToSee",
      crewText: "League's set.",
    });
    expect(out.reports.find((r) => r._id === bsc.id)?.crewReplied).toBe(true);
    expect(out.noticesMore).toBe(0);

    // Opening both: the plain reply's notice goes; the fixed report keeps waiting on a sync, with its words.
    await s.me.mutation(api.requests.markRead, { id: bsc.id });
    await s.me.mutation(api.requests.markRead, { id: ebay.id });
    out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices.map((n) => [n._id, n.unread, n.awaiting, n.crewText])).toEqual([
      [ebay.id, false, "syncToSee", "League's set."],
    ]);

    // Never another collector's.
    expect((await s.them.query(api.crewDesk.mine, {})).notices).toEqual([]);
  });

  test("mine: a Not a bug close is a closed row only while unopened, and the crew's words come whole", async () => {
    const s = await setup();
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const r = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    const words = `${"x".repeat(1500)} the end`;
    await s.admin.mutation(api.requests.crewClose, { id: r.id, resolution: "notABug", body: words });
    let out = await s.me.query(api.crewDesk.mine, {});
    expect(out.reportsTotal).toBe(0);
    expect(out.notices).toHaveLength(1);
    expect(out.notices[0]).toMatchObject({ state: "closed", unread: true });
    expect(out.notices[0].awaiting).toBeUndefined();
    expect(out.notices[0].crewText).toBe(words);
    await s.me.mutation(api.requests.markRead, { id: r.id });
    out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toEqual([]);
  });

  test(`mine: closed notices past ${CREW_DESK_SHOWN} are counted, not listed`, async () => {
    const s = await setup();
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId, s.fx.year1986Id];
    for (const variantId of sets) {
      for (const platform of ["bsc", "ebay"] as const) {
        const id = await openReport(s, ME.subject, variantId, platform);
        await s.admin.mutation(api.requests.crewClose, { id, resolution: "notABug", body: "No." });
      }
    }
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toHaveLength(CREW_DESK_SHOWN);
    expect(out.noticesMore).toBe(sets.length * 2 - CREW_DESK_SHOWN);
  });

  test(`mine: reportedKeys names every open report, past the ${CREW_DESK_SHOWN} rows shown`, async () => {
    const s = await setup();
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId];
    for (const variantId of sets) {
      for (const platform of ["bsc", "ebay"] as const) await openReport(s, ME.subject, variantId, platform);
    }
    await openReport(s, THEM.subject, s.fx.year1986Id, "bsc");
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(sets.length * 2).toBeGreaterThan(CREW_DESK_SHOWN);
    expect(out.reports).toHaveLength(CREW_DESK_SHOWN);
    expect(out.reportsTotal).toBe(sets.length * 2);
    const keys = new Set(out.reportedKeys.map((k) => `${k.platform}|${k.variantId}`));
    expect(keys.size).toBe(sets.length * 2);
    for (const variantId of sets) {
      expect(keys.has(`bsc|${variantId}`)).toBe(true);
      expect(keys.has(`ebay|${variantId}`)).toBe(true);
    }
    expect(keys.has(`bsc|${s.fx.year1986Id}`)).toBe(false);
  });

  test(`waiting: each report row counts the other collectors with that set open, to ${SYNC_REPORT_GROUP_COUNT_CAP}`, async () => {
    const s = await setup();
    // The oldest of the group stands for it; the others are counted.
    const first = await openReport(s, ME.subject, s.fx.baseId, "bsc");
    for (let i = 0; i < SYNC_REPORT_GROUP_COUNT_CAP + 3; i++) await openReport(s, `collector_${i}`, s.fx.baseId, "bsc");
    // The same set on the other platform is its own group.
    const ebay = await openReport(s, THEM.subject, s.fx.baseId, "ebay");
    const alone = await openReport(s, THEM.subject, s.fx.goldId, "bsc");
    const out = await s.admin.query(api.crewDesk.waiting, {});
    const queue = await s.admin.query(api.syncReports.queue, {});
    expect(out.reports.map((r) => [r._id, r.alsoReportedBy])).toEqual([
      [first, SYNC_REPORT_GROUP_COUNT_CAP],
      [ebay, 0],
      [alone, 0],
    ]);
    // The same count the admin queue gives.
    expect(out.reports.map((r) => r.alsoReportedBy)).toEqual(queue.reports.map((r) => r.alsoReportedBy));
  });

  test(`waiting: lists ${CREW_DESK_WAITING} of each kind, what the dashboard draws, and says there is more`, async () => {
    const s = await setup();
    await requests(s, ME.subject, CREW_DESK_WAITING + 2);
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId, s.fx.year1986Id];
    const oldest: Id<"requests">[] = [];
    for (const variantId of sets) {
      for (const platform of ["bsc", "ebay"] as const) {
        oldest.push(await openReport(s, ME.subject, variantId, platform));
        // A second report on the set: one row stands for both.
        await openReport(s, THEM.subject, variantId, platform);
      }
    }
    expect(oldest.length).toBeGreaterThan(CREW_DESK_WAITING);
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requests).toHaveLength(CREW_DESK_WAITING);
    expect(out.requestsMore).toBe(true);
    expect(out.reports.map((r) => r._id)).toEqual(oldest.slice(0, CREW_DESK_WAITING));
    expect(out.reports.every((r) => r.alsoReportedBy === 1)).toBe(true);
    expect(out.reportsMore).toBe(true);
  });

  test("waiting: an unread request newer than the oldest few still reaches the list, requests and reports alike", async () => {
    const s = await setup();
    await requests(s, ME.subject, CREW_DESK_WAITING + 4);
    const newest = (await s.t.run((ctx) => ctx.db.query("requests").collect())).sort((a, b) => b.openedAt - a.openedAt)[0];
    await s.t.run((ctx) => ctx.db.patch(newest._id, { crewUnread: true }));
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId, s.fx.year1986Id];
    const reports: Id<"requests">[] = [];
    for (const variantId of sets) {
      for (const platform of ["bsc", "ebay"] as const) reports.push(await openReport(s, ME.subject, variantId, platform));
    }
    const lastReport = reports[reports.length - 1];
    await s.t.run((ctx) => ctx.db.patch(lastReport, { crewUnread: true }));

    const out = await s.admin.query(api.crewDesk.waiting, {});
    const row = out.requests.find((r) => r._id === newest._id);
    expect(row?.crewUnread).toBe(true);
    expect(out.requests).toHaveLength(CREW_DESK_WAITING);
    expect(out.requestsMore).toBe(true);
    const shown = out.reports.find((r) => r._id === lastReport);
    expect(shown?.crewUnread).toBe(true);
    expect(out.reports).toHaveLength(CREW_DESK_WAITING);
    // Still oldest first.
    expect(out.requests.map((r) => r.requestedAt)).toEqual([...out.requests.map((r) => r.requestedAt)].sort((a, b) => a - b));
    expect(out.reports.map((r) => r.reportedAt)).toEqual([...out.reports.map((r) => r.reportedAt)].sort((a, b) => a - b));
  });

  test(`waiting: exactly ${CREW_DESK_WAITING} of each is not "more"`, async () => {
    const s = await setup();
    await requests(s, ME.subject, CREW_DESK_WAITING);
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId];
    for (const variantId of sets) {
      for (const platform of ["bsc", "ebay"] as const) await openReport(s, ME.subject, variantId, platform);
    }
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requests).toHaveLength(CREW_DESK_WAITING);
    expect(out.reports).toHaveLength(CREW_DESK_WAITING);
    expect(out.requestsMore).toBe(false);
    expect(out.reportsMore).toBe(false);
  });

  test(`waiting: stops reading reports at ${CREW_DESK_REPORT_SCAN}, and says "more" rather than guess past them`, async () => {
    const s = await setup();
    for (let i = 0; i < CREW_DESK_REPORT_SCAN + 1; i++) await openReport(s, `collector_${i}`, s.fx.baseId, "bsc");
    await openReport(s, THEM.subject, s.fx.goldId, "bsc");
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.reports.map((r) => r.variantId)).toEqual([s.fx.baseId]);
    expect(out.reportsMore).toBe(true);
  });

  test("waiting: admin-only; everyone's open asks oldest first, one report per set and platform, no collector ids", async () => {
    const s = await setup();
    await requests(s, ME.subject, 2);
    await requests(s, THEM.subject, 1);
    await requests(s, THEM.subject, 1, "declined");
    await record(s, { problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    await record(s, { ownerId: THEM.subject, problems: [{ cardId: s.fx.gooden1, reason: "noLink" }] });
    const first = await s.me.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });
    await s.them.mutation(api.syncReports.report, { variantId: s.fx.baseId, platform: "bsc" });

    await expect(s.t.query(api.crewDesk.waiting, {})).rejects.toThrow(/Not authenticated/);
    await expect(s.me.query(api.crewDesk.waiting, {})).rejects.toThrow(/Admin access required/);
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requests.map((r) => r.label)).toEqual([
      `${ME.subject} waiting 0`,
      `${ME.subject} waiting 1`,
      `${THEM.subject} waiting 0`,
    ]);
    expect(out.reports.map((r) => [r._id, r.alsoReportedBy])).toEqual([[first.id, 1]]);
    expect(out.requestsMore).toBe(false);
    expect(out.reportsMore).toBe(false);
    for (const item of [...out.requests, ...out.reports]) expect(item).not.toHaveProperty("ownerId");
  });
});
