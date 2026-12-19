/**
 * NEO-720 — the request engine (`convex/requests.ts`): the one thread per
 * request, for every kind. The kind modules' own paths are pinned beside them
 * (`syncReports.test.ts`, `collectionRequests.test.ts`); this file pins what is
 * the engine's: who can read or write a thread, unread, reopen, the caps, a
 * group close, and the drain's settle of a Mark-fixed request.
 */

import type { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema, { requestKindValidator } from "./schema";
import { postMessage, settleAwaitingRequests } from "./requests";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { REQUEST_KIND_LIST, REQUEST_KINDS } from "../lib/requests/kinds";
import {
  HOUR_MS,
  MAX_COLLECTOR_MESSAGES_PER_HOUR,
  MAX_COLLECTOR_THREAD_MESSAGES,
  MAX_REQUEST_BODY,
  MAX_REQUEST_GROUP,
  MAX_CREW_QUEUE,
  UNREAD_BADGE_CAP,
} from "../lib/requests/limits";

const { afterMessage } = vi.hoisted(() => ({ afterMessage: vi.fn(async (..._a: unknown[]) => undefined) }));
vi.mock("./requestNotifications", () => ({ afterMessage }));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const ADMIN = { subject: "admin_003", role: "admin" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM), admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

beforeEach(() => {
  afterMessage.mockReset();
  afterMessage.mockImplementation(async () => undefined);
});

/** Strictly increasing times for rows written straight in, so "oldest first" is the write order. */
let tick = Date.now() - 10 * 24 * 60 * 60 * 1000;
const next = () => (tick += 1000);

type Common = Partial<{
  ownerId: string;
  state: "open" | "closed";
  label: string;
  openedAt: number;
  activityAt: number;
  messageCount: number;
  collectorUnread: boolean;
  crewUnread: boolean;
  resolution: "fixed" | "notABug" | "added" | "declined";
  closedBy: "collector" | "crew";
  closedById: string;
  closedAt: number;
  crewMessageAt: number;
  lastMessageFrom: "collector" | "crew";
  awaitingSync: true;
}>;

/** A sync request written straight in, on one set and platform. */
function insertSync(
  s: S,
  o: Common & { variantId?: Id<"selectorOptions">; platform?: "bsc" | "ebay"; cards?: Id<"cardChecklist">[] } = {},
) {
  const at = next();
  const { variantId, platform, cards, ...rest } = o;
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ownerId: ME.subject,
      state: "open",
      label: "Topps Chrome",
      openedAt: at,
      activityAt: at,
      messageCount: 0,
      collectorUnread: false,
      crewUnread: false,
      lastUpdated: at,
      ...rest,
      kind: "sync",
      subject: { variantId: variantId ?? s.fx.baseId, platform: platform ?? "bsc" },
      detail: { cards: (cards ?? []).map((cardId) => ({ cardId, reason: "noLink" as const })), heldBack: (cards ?? []).length },
    } as never),
  );
}

/** A card request written straight in (no private card). */
function insertCard(s: S, o: Common = {}) {
  const at = next();
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ownerId: ME.subject,
      state: "open",
      label: "2024 Topps Chrome #7 Mike Piazza",
      openedAt: at,
      activityAt: at,
      messageCount: 0,
      collectorUnread: false,
      crewUnread: false,
      lastUpdated: at,
      ...o,
      kind: "card",
      subject: {},
      detail: {},
    } as never),
  );
}

const row = (s: S, id: Id<"requests">) => s.t.run((ctx) => ctx.db.get(id));
const messagesOf = (s: S, id: Id<"requests">) =>
  s.t.run((ctx) =>
    ctx.db
      .query("requestMessages")
      .withIndex("by_request_at", (q) => q.eq("requestId", id))
      .collect(),
  );
const allMessages = (s: S) => s.t.run((ctx) => ctx.db.query("requestMessages").collect());

/** `count` collector messages by `ownerId` written straight in at `at`, for the hourly cap. */
function collectorMessages(s: S, requestId: Id<"requests">, count: number, at: number, ownerId = ME.subject) {
  return s.t.run(async (ctx) => {
    for (let i = 0; i < count; i += 1) {
      await ctx.db.insert("requestMessages", { requestId, ownerId, from: "collector", body: `m${i}`, at });
    }
  });
}

/** The data of a refusal (`{ code, message }`). */
async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (e) {
    return (e as ConvexError<{ code: string; message: string }>).data;
  }
  throw new Error("expected a refusal");
}

const post = (s: S, args: Parameters<typeof postMessage>[1]) => s.t.run((ctx) => postMessage(ctx as never, args));
const COLLECTOR = { side: "collector" } as const;
const CREW = { side: "crew", authorId: ADMIN.subject } as const;

describe("the kind registry and the schema's kinds are one set", () => {
  test("requestKindValidator's members equal the registry's keys", () => {
    const members = requestKindValidator.members.map((m) => m.value as string).sort();
    expect(members).toEqual(Object.keys(REQUEST_KINDS).sort());
    expect(REQUEST_KIND_LIST.slice().sort()).toEqual(members);
  });

  test("a kind's thread resolutions are among its resolutions, and a note is only asked for one it can close with", () => {
    for (const info of Object.values(REQUEST_KINDS)) {
      for (const r of info.threadResolutions) expect(info.resolutions).toContain(r);
      for (const r of info.noteRequired) expect(info.threadResolutions).toContain(r);
    }
  });
});

describe("postMessage: unread, reopen and the afterMessage hook", () => {
  test("a collector message with a body sets the crew's unread, never the collector's own", async () => {
    const s = await setup();
    const id = await insertSync(s);
    await s.me.mutation(api.requests.reply, { id, body: "  any news?  " });
    expect(await row(s, id)).toMatchObject({ crewUnread: true, collectorUnread: false, lastMessageFrom: "collector", messageCount: 1 });
    expect((await messagesOf(s, id)).map((m) => [m.from, m.body])).toEqual([["collector", "any news?"]]);
  });

  test("a crew message with a body sets the collector's unread, never the crew's own, and stamps crewMessageAt once", async () => {
    const s = await setup();
    const id = await insertSync(s);
    await s.admin.mutation(api.requests.crewReply, { id, body: "On it." });
    const first = await row(s, id);
    expect(first).toMatchObject({ collectorUnread: true, crewUnread: false, lastMessageFrom: "crew", messageCount: 1 });
    expect(first?.crewMessageAt).toBeTypeOf("number");
    await s.t.run((ctx) => ctx.db.patch(id, { crewMessageAt: 42 }));
    await s.admin.mutation(api.requests.crewReply, { id, body: "Still on it." });
    expect((await row(s, id))?.crewMessageAt).toBe(42);
  });

  test("a message with no body (a close) leaves the other side's unread alone", async () => {
    const s = await setup();
    const id = await insertSync(s, { collectorUnread: false, crewUnread: false });
    await s.admin.mutation(api.requests.crewClose, { id, resolution: "fixed" });
    expect(await row(s, id)).toMatchObject({ state: "closed", collectorUnread: false });
    const other = await insertSync(s, { variantId: s.fx.insertsTypeId, collectorUnread: false });
    await s.me.mutation(api.requests.close, { id: other });
    expect(await row(s, other)).toMatchObject({ state: "closed", crewUnread: false });
  });

  test("a close with a body (Not a bug's note) does set the other side's unread", async () => {
    const s = await setup();
    const id = await insertSync(s);
    await s.admin.mutation(api.requests.crewClose, { id, resolution: "notABug", body: "Their sheet lacks it." });
    expect(await row(s, id)).toMatchObject({ state: "closed", collectorUnread: true });
  });

  test("a close clears the closing side's own unread: a collector's close, then a crew's", async () => {
    const s = await setup();
    const mine = await insertSync(s, { collectorUnread: true, crewUnread: true });
    await s.me.mutation(api.requests.close, { id: mine });
    expect(await row(s, mine)).toMatchObject({ collectorUnread: false, crewUnread: true, closedBy: "collector" });
    const theirs = await insertSync(s, { variantId: s.fx.insertsTypeId, collectorUnread: true, crewUnread: true });
    await s.admin.mutation(api.requests.crewClose, { id: theirs, resolution: "fixed" });
    expect(await row(s, theirs)).toMatchObject({ crewUnread: false, collectorUnread: true, closedBy: "crew" });
  });

  test("a reply on a closed request reopens it with a reopened event, and says so", async () => {
    const s = await setup();
    const id = await insertSync(s, { state: "closed", resolution: "fixed", closedBy: "crew", closedById: ADMIN.subject, closedAt: 5, awaitingSync: true });
    expect(await s.me.mutation(api.requests.reply, { id, body: "Still wrong." })).toEqual({ reopened: true });
    const after = await row(s, id);
    expect(after).toMatchObject({ state: "open", crewUnread: true });
    expect(after?.closedBy).toBeUndefined();
    expect(after?.closedById).toBeUndefined();
    expect(after?.closedAt).toBeUndefined();
    // A reopen ends the wait for a sync, and keeps what the crew decided.
    expect(after?.awaitingSync).toBeUndefined();
    expect(after?.resolution).toBe("fixed");
    expect((await messagesOf(s, id)).map((m) => [m.from, m.event, m.body])).toEqual([["collector", "reopened", "Still wrong."]]);
  });

  test("a crew reply on a closed request reopens it too, and a reply on an open one writes no event", async () => {
    const s = await setup();
    const closed = await insertSync(s, { state: "closed", closedBy: "collector", closedAt: 5 });
    await s.admin.mutation(api.requests.crewReply, { id: closed, body: "Reopening for a look." });
    expect(await row(s, closed)).toMatchObject({ state: "open", collectorUnread: true });
    const open = await insertSync(s, { variantId: s.fx.insertsTypeId });
    expect(await s.me.mutation(api.requests.reply, { id: open, body: "hi" })).toEqual({ reopened: false });
    expect((await messagesOf(s, open))[0].event).toBeUndefined();
  });

  test("a reopen with no body writes the event and no unread", async () => {
    const s = await setup();
    const id = await insertSync(s, { state: "closed", closedBy: "crew", closedAt: 5, resolution: "notABug" });
    const out = await post(s, { id, by: COLLECTOR, event: "reopened" });
    expect(out.reopened).toBe(true);
    expect(await row(s, id)).toMatchObject({ state: "open", crewUnread: false });
    expect((await messagesOf(s, id)).map((m) => [m.event, m.body])).toEqual([["reopened", undefined]]);
    expect(afterMessage).not.toHaveBeenCalled();
  });

  test("a body-less, event-less message is refused, and nothing is written", async () => {
    const s = await setup();
    const id = await insertSync(s);
    expect((await refusal(post(s, { id, by: COLLECTOR }))).code).toBe("REQUEST_INVALID");
    expect(await allMessages(s)).toHaveLength(0);
  });

  test("afterMessage runs once per body message, to the other side, and never for a body-less one", async () => {
    const s = await setup();
    const id = await insertSync(s);
    await s.me.mutation(api.requests.reply, { id, body: "one" });
    await s.admin.mutation(api.requests.crewReply, { id, body: "two" });
    expect(afterMessage).toHaveBeenCalledTimes(2);
    expect(afterMessage.mock.calls.map((c) => (c[1] as { to: string }).to)).toEqual(["crew", "collector"]);
    expect(afterMessage.mock.calls[0][1]).toMatchObject({ requestId: id });
    afterMessage.mockClear();
    await s.admin.mutation(api.requests.crewClose, { id, resolution: "fixed" });
    expect(afterMessage).not.toHaveBeenCalled();
  });

  test("a group reply calls afterMessage once per thread", async () => {
    const s = await setup();
    const a = await insertSync(s, { ownerId: ME.subject });
    const b = await insertSync(s, { ownerId: THEM.subject });
    await insertSync(s, { variantId: s.fx.insertsTypeId });
    expect(await s.admin.mutation(api.requests.crewReply, { id: a, body: "Fixing it.", alsoGroup: true })).toEqual({ sent: 2 });
    expect(afterMessage).toHaveBeenCalledTimes(2);
    expect(afterMessage.mock.calls.map((c) => (c[1] as { requestId: string }).requestId).sort()).toEqual([a, b].sort());
  });

  test("a throw from afterMessage is swallowed: the message and unread stay, the reply succeeds", async () => {
    const s = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    afterMessage.mockImplementationOnce(async () => {
      throw new Error("email is down");
    });
    const id = await insertSync(s);
    await expect(s.me.mutation(api.requests.reply, { id, body: "hello" })).resolves.toEqual({ reopened: false });
    expect(await row(s, id)).toMatchObject({ crewUnread: true, messageCount: 1 });
    expect(await messagesOf(s, id)).toHaveLength(1);
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).toContain("requests.afterMessage.failed");
    log.mockRestore();
  });

  test("a message on a gone request is refused as not found", async () => {
    const s = await setup();
    const id = await insertSync(s);
    await s.t.run((ctx) => ctx.db.delete(id));
    expect((await refusal(post(s, { id, by: COLLECTOR, body: "hi" }))).code).toBe("REQUEST_NOT_FOUND");
  });
});

describe("the caps", () => {
  test(`a body over ${MAX_REQUEST_BODY} characters is refused, exactly ${MAX_REQUEST_BODY} (after trimming) is taken, a blank one is empty`, async () => {
    const s = await setup();
    const id = await insertSync(s);
    expect((await refusal(s.me.mutation(api.requests.reply, { id, body: "x".repeat(MAX_REQUEST_BODY + 1) }))).code).toBe("REQUEST_INVALID");
    expect((await refusal(s.admin.mutation(api.requests.crewReply, { id, body: "x".repeat(MAX_REQUEST_BODY + 1) }))).code).toBe("REQUEST_INVALID");
    expect((await refusal(s.me.mutation(api.requests.reply, { id, body: "   " }))).message).toMatch(/Write a message/);
    expect(await allMessages(s)).toHaveLength(0);
    await s.me.mutation(api.requests.reply, { id, body: `  ${"x".repeat(MAX_REQUEST_BODY)}  ` });
    expect(await allMessages(s)).toHaveLength(1);
  });

  test(`a thread holding ${MAX_COLLECTOR_THREAD_MESSAGES} messages takes no more from the collector, but crew posts, closes and reopens still land`, async () => {
    const s = await setup();
    const id = await insertSync(s, { messageCount: MAX_COLLECTOR_THREAD_MESSAGES });
    const refused = await refusal(s.me.mutation(api.requests.reply, { id, body: "one more" }));
    expect(refused.code).toBe("REQUEST_LIMIT");
    expect(await allMessages(s)).toHaveLength(0);
    expect((await row(s, id))?.crewUnread).toBe(false);

    await s.admin.mutation(api.requests.crewReply, { id, body: "Noted." });
    await s.admin.mutation(api.requests.crewClose, { id, resolution: "fixed" });
    expect(await row(s, id)).toMatchObject({ state: "closed", messageCount: MAX_COLLECTOR_THREAD_MESSAGES + 2 });
    // The collector can still end a thread they cannot write on, and the event reopens it.
    expect((await refusal(s.me.mutation(api.requests.reply, { id, body: "again" }))).code).toBe("REQUEST_LIMIT");
    expect((await row(s, id))?.state).toBe("closed");
    await post(s, { id, by: COLLECTOR, event: "reopened" });
    expect((await row(s, id))?.state).toBe("open");
    await expect(s.me.mutation(api.requests.close, { id })).resolves.toBeNull();
  });

  test(`${MAX_COLLECTOR_THREAD_MESSAGES - 1} messages still take one more`, async () => {
    const s = await setup();
    const id = await insertSync(s, { messageCount: MAX_COLLECTOR_THREAD_MESSAGES - 1 });
    await s.me.mutation(api.requests.reply, { id, body: "last one" });
    expect((await row(s, id))?.messageCount).toBe(MAX_COLLECTOR_THREAD_MESSAGES);
  });

  test(`replies are capped at ${MAX_COLLECTOR_MESSAGES_PER_HOUR} an hour per owner, across threads`, async () => {
    const s = await setup();
    const a = await insertSync(s);
    const b = await insertSync(s, { variantId: s.fx.insertsTypeId });
    await collectorMessages(s, a, MAX_COLLECTOR_MESSAGES_PER_HOUR - 1, Date.now() - 60_000);
    await s.me.mutation(api.requests.reply, { id: b, body: "the thirtieth" });
    const refused = await refusal(s.me.mutation(api.requests.reply, { id: a, body: "the thirty-first" }));
    expect(refused.code).toBe("REQUEST_SLOW_DOWN");
    expect(refused.message).toMatch(/slow down/i);
  });

  test("the hourly count ignores messages older than an hour, the crew's, and another collector's", async () => {
    const s = await setup();
    const mine = await insertSync(s);
    const theirs = await insertSync(s, { ownerId: THEM.subject });
    await collectorMessages(s, mine, MAX_COLLECTOR_MESSAGES_PER_HOUR, Date.now() - HOUR_MS - 5000);
    await collectorMessages(s, theirs, MAX_COLLECTOR_MESSAGES_PER_HOUR, Date.now() - 1000, THEM.subject);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_COLLECTOR_MESSAGES_PER_HOUR; i += 1) {
        await ctx.db.insert("requestMessages", { requestId: mine, ownerId: ME.subject, from: "crew", body: "c", at: Date.now() - 1000 });
      }
    });
    await expect(s.me.mutation(api.requests.reply, { id: mine, body: "fine" })).resolves.toEqual({ reopened: false });
  });

  test("the hourly cap is for replies: a crew message and a reopen with no body ignore it", async () => {
    const s = await setup();
    const id = await insertSync(s, { state: "closed", closedBy: "crew", closedAt: 1, resolution: "fixed" });
    await collectorMessages(s, id, MAX_COLLECTOR_MESSAGES_PER_HOUR, Date.now() - 1000);
    await s.admin.mutation(api.requests.crewReply, { id, body: "crew is unaffected" });
    await s.t.run((ctx) => ctx.db.patch(id, { state: "closed", closedBy: "crew", closedAt: 1 }));
    await post(s, { id, by: COLLECTOR, event: "reopened" });
    expect((await row(s, id))?.state).toBe("open");
  });

  test("an opening note on a card request skips the hourly cap (the open-request caps guard creation)", async () => {
    const s = await setup();
    const other = await insertCard(s);
    await collectorMessages(s, other, MAX_COLLECTOR_MESSAGES_PER_HOUR, Date.now() - 1000);
    const { requestId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "9",
      player: "Someone",
      notes: "opening note",
    });
    expect((await messagesOf(s, requestId)).map((m) => m.body)).toEqual(["opening note"]);
    expect((await row(s, requestId))?.crewUnread).toBe(true);
  });
});

describe("the collector only ever reads and writes their own", () => {
  test("thread: another collector's, a malformed id, another table's id and a gone one all read null", async () => {
    const s = await setup();
    const theirs = await insertSync(s, { ownerId: THEM.subject });
    const gone = await insertSync(s);
    await s.t.run((ctx) => ctx.db.delete(gone));
    for (const id of [theirs, "not-an-id", "", s.fx.baseId, gone, "k17abc"]) {
      expect(await s.me.query(api.requests.thread, { id })).toBeNull();
    }
    expect(await s.them.query(api.requests.thread, { id: theirs })).not.toBeNull();
  });

  test("reply and close on another collector's request refuse as not found and write nothing", async () => {
    const s = await setup();
    const theirs = await insertSync(s, { ownerId: THEM.subject, collectorUnread: true });
    for (const id of [theirs, "not-an-id", s.fx.baseId]) {
      expect((await refusal(s.me.mutation(api.requests.reply, { id, body: "hi" }))).code).toBe("REQUEST_NOT_FOUND");
      expect((await refusal(s.me.mutation(api.requests.close, { id }))).code).toBe("REQUEST_NOT_FOUND");
    }
    expect(await row(s, theirs)).toMatchObject({ state: "open", messageCount: 0, crewUnread: false });
    expect(await allMessages(s)).toHaveLength(0);
  });

  test("markRead on another collector's request or a malformed id is a quiet no-op that clears nothing", async () => {
    const s = await setup();
    const theirs = await insertSync(s, { ownerId: THEM.subject, collectorUnread: true });
    await expect(s.me.mutation(api.requests.markRead, { id: theirs })).resolves.toBeNull();
    await expect(s.me.mutation(api.requests.markRead, { id: "not-an-id" })).resolves.toBeNull();
    expect((await row(s, theirs))?.collectorUnread).toBe(true);
    const mine = await insertSync(s, { collectorUnread: true, crewUnread: true });
    await s.me.mutation(api.requests.markRead, { id: mine });
    await s.me.mutation(api.requests.markRead, { id: mine });
    expect(await row(s, mine)).toMatchObject({ collectorUnread: false, crewUnread: true });
  });

  test("mine lists only the caller's, by status, and counts only their unread", async () => {
    const s = await setup();
    const open = await insertSync(s, { collectorUnread: true });
    const closed = await insertCard(s, { state: "closed", closedBy: "collector", closedAt: 1 });
    await insertSync(s, { ownerId: THEM.subject, collectorUnread: true });
    await insertCard(s, { ownerId: THEM.subject, collectorUnread: true });
    expect((await s.me.query(api.requests.mine, { show: "open" })).rows.map((r) => r._id)).toEqual([open]);
    expect((await s.me.query(api.requests.mine, { show: "closed" })).rows.map((r) => r._id)).toEqual([closed]);
    expect((await s.me.query(api.requests.mine, { show: "newReply" })).rows.map((r) => r._id)).toEqual([open]);
    expect(await s.me.query(api.requests.counts, {})).toEqual({ unread: 1, more: false });
    expect(await s.them.query(api.requests.counts, {})).toEqual({ unread: 2, more: false });
  });

  test("mine's kind chip filters, and chips name only the kinds the caller has, in display order", async () => {
    const s = await setup();
    await insertCard(s, { state: "closed", closedBy: "collector", closedAt: 1 });
    expect((await s.me.query(api.requests.mine, { show: "open" })).chips).toEqual(["catalog"]);
    const sync = await insertSync(s);
    const out = await s.me.query(api.requests.mine, { show: "open" });
    expect(out.chips).toEqual(["listings", "catalog"]);
    expect(out.rows.map((r) => r._id)).toEqual([sync]);
    expect((await s.me.query(api.requests.mine, { show: "open", kind: "catalog" })).rows).toEqual([]);
    expect((await s.me.query(api.requests.mine, { show: "closed", kind: "catalog" })).rows).toHaveLength(1);
    expect((await s.them.query(api.requests.mine, { show: "open" })).chips).toEqual([]);
  });

  test("the unread badge counts to the cap and says more past it", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const at = Date.now();
      for (let i = 0; i < UNREAD_BADGE_CAP; i += 1) {
        await ctx.db.insert("requests", {
          ownerId: ME.subject, kind: "card", state: "open", label: "x", openedAt: at, activityAt: at, messageCount: 0,
          collectorUnread: true, crewUnread: true, lastUpdated: at, subject: {}, detail: {},
        });
      }
    });
    expect(await s.me.query(api.requests.counts, {})).toEqual({ unread: UNREAD_BADGE_CAP, more: false });
    expect(await s.admin.query(api.requests.crewCounts, {})).toEqual({ unread: UNREAD_BADGE_CAP, more: false });
    await insertCard(s, { collectorUnread: true, crewUnread: true });
    expect(await s.me.query(api.requests.counts, {})).toEqual({ unread: UNREAD_BADGE_CAP, more: true });
    expect(await s.admin.query(api.requests.crewCounts, {})).toEqual({ unread: UNREAD_BADGE_CAP, more: true });
  });

  test("no collector projection carries an author, the closer, the owner, the other side's unread or a group count", async () => {
    const s = await setup();
    const mine = await insertSync(s, { ownerId: ME.subject, state: "closed", resolution: "fixed", closedBy: "crew", closedById: ADMIN.subject, closedAt: 5, awaitingSync: true });
    await insertSync(s, { ownerId: THEM.subject });
    await s.t.run((ctx) =>
      ctx.db.insert("requestMessages", { requestId: mine, ownerId: ME.subject, from: "crew", authorId: ADMIN.subject, body: "Fixed.", event: "closed", resolution: "fixed", at: 5 }),
    );
    const thread = JSON.stringify(await s.me.query(api.requests.thread, { id: mine }));
    const list = JSON.stringify(await s.me.query(api.requests.mine, { show: "closed" }));
    const desk = JSON.stringify(await s.me.query(api.crewDesk.mine, {}));
    const status = JSON.stringify(await s.me.query(api.syncReports.myStatus, { id: mine }));
    for (const out of [thread, list, desk, status]) {
      for (const word of ["authorId", "closedById", "ownerId", "crewUnread", "alsoReportedBy", ADMIN.subject, THEM.subject]) {
        expect(out).not.toContain(word);
      }
    }
    expect(thread).toContain("Fixed.");
  });

  test("a collector cannot reach any crew function", async () => {
    const s = await setup();
    const id = await insertSync(s);
    const calls = [
      () => s.me.query(api.requests.queue, { view: "open" }),
      () => s.me.query(api.requests.queue, { view: "closed", kind: "catalog" }),
      () => s.me.query(api.requests.crewThread, { id }),
      () => s.me.mutation(api.requests.crewReply, { id, body: "x" }),
      () => s.me.mutation(api.requests.crewClose, { id, resolution: "fixed" }),
      () => s.me.mutation(api.requests.crewMarkRead, { id }),
      () => s.me.query(api.requests.crewCounts, {}),
      () => s.me.query(api.requests.crewOpenCounts, {}),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Admin access required/);
    expect(await row(s, id)).toMatchObject({ state: "open", messageCount: 0 });
  });
});

describe("the crew's reads", () => {
  test("queue (open): collector messages the crew has not opened first, then oldest first; a chip filters; no collector ids", async () => {
    const s = await setup();
    const oldest = await insertSync(s);
    const unread = await insertSync(s, { variantId: s.fx.insertsTypeId, crewUnread: true });
    const card = await insertCard(s);
    await insertSync(s, { state: "closed", closedBy: "crew", closedAt: 1, resolution: "fixed" });
    const out = await s.admin.query(api.requests.queue, { view: "open" });
    expect(out.rows.map((r) => r._id)).toEqual([unread, oldest, card]);
    expect(out.more).toBe(false);
    expect((await s.admin.query(api.requests.queue, { view: "open", kind: "catalog" })).rows.map((r) => r._id)).toEqual([card]);
    expect(JSON.stringify(out)).not.toMatch(/ownerId|closedById|authorId|collector_/);
  });

  test("queue (open): every kind in one list, each row carrying what it says (note, photos, earlier resolution); sync-only fields stay on sync", async () => {
    const s = await setup();
    const sync = await insertSync(s);
    const card = await insertCard(s, { resolution: "declined" });
    const at = next();
    const photo = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: ME.subject, state: "open", label: "Photo", openedAt: at, activityAt: at, messageCount: 0,
        collectorUnread: false, crewUnread: false, lastUpdated: at, kind: "photo",
        subject: { cardId: s.fx.gooden1 }, detail: { sides: ["front"] },
      } as never),
    );
    const set = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: ME.subject, state: "open", label: "A set", openedAt: next(), activityAt: at, messageCount: 0,
        collectorUnread: false, crewUnread: false, lastUpdated: at, kind: "set", subject: {}, detail: {},
      } as never),
    );
    // A crew reply between the collector's words does not hide the collector's note.
    await s.t.run(async (ctx) => {
      for (const [id, from, body, when] of [
        [card, "collector", "Please add it.", 1],
        [card, "crew", "On it.", 2],
        [sync, "collector", "Cards held back.", 1],
      ] as const) {
        await ctx.db.insert("requestMessages", { requestId: id, ownerId: ME.subject, from, body, at: when });
        const was = (await ctx.db.get(id))!;
        await ctx.db.patch(id, { messageCount: was.messageCount + 1, lastMessageFrom: from });
      }
    });
    const { rows } = await s.admin.query(api.requests.queue, { view: "open" });
    expect(rows.map((r) => r._id)).toEqual([sync, card, photo, set]);
    const by = (id: Id<"requests">) => rows.find((r) => r._id === id)!;
    expect(by(card)).toMatchObject({ kind: "card", note: "Please add it.", hasPhotos: false, resolution: "declined" });
    expect(by(photo)).toMatchObject({ kind: "photo", hasPhotos: true });
    expect(by(photo).note).toBeUndefined();
    expect(by(set)).toMatchObject({ kind: "set", hasPhotos: false });
    expect(by(sync)).toMatchObject({ kind: "sync", note: "Cards held back.", heldBack: 0 });
    expect(by(sync).hasPhotos).toBeUndefined();
    expect(by(card).heldBack).toBeUndefined();
    expect(JSON.stringify(rows)).not.toMatch(/ownerId|collector_/);
    // The catalog chip is the card, set and photo requests only.
    expect((await s.admin.query(api.requests.queue, { view: "open", kind: "catalog" })).rows.map((r) => r._id)).toEqual([card, photo, set]);
  });

  test("crewOpenCounts: every kind's open requests, none closed, to the cap and more past it", async () => {
    const s = await setup();
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 0, more: false });
    await insertSync(s);
    await insertCard(s);
    await insertCard(s, { state: "closed", closedBy: "collector", closedAt: 1 });
    // Unread has nothing to do with it: a quiet open request counts.
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 2, more: false });
    await s.t.run(async (ctx) => {
      const at = Date.now();
      for (let i = 0; i < UNREAD_BADGE_CAP - 2; i += 1) {
        await ctx.db.insert("requests", {
          ownerId: ME.subject, kind: "set", state: "open", label: "x", openedAt: at, activityAt: at, messageCount: 0,
          collectorUnread: false, crewUnread: false, lastUpdated: at, subject: {}, detail: {},
        } as never);
      }
    });
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: UNREAD_BADGE_CAP, more: false });
    await insertSync(s);
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: UNREAD_BADGE_CAP, more: true });
  });

  test("crewOpenCounts: one budget across the kinds, so a few of each add up and stop at the cap", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const at = Date.now();
      for (const [kind, count] of [["set", 60], ["card", 60]] as const) {
        for (let i = 0; i < count; i += 1) {
          await ctx.db.insert("requests", {
            ownerId: ME.subject, kind, state: "open", label: "x", openedAt: at, activityAt: at, messageCount: 0,
            collectorUnread: false, crewUnread: false, lastUpdated: at, subject: {}, detail: {},
          } as never);
        }
      }
    });
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: UNREAD_BADGE_CAP, more: true });
  });

  test("queue (closed) lists one resolution, or with none every one the chip's kinds close with, newest decided first, and never a collector's own close", async () => {
    const s = await setup();
    const a = await insertSync(s, { state: "closed", resolution: "fixed", closedBy: "crew", closedAt: 10 });
    const b = await insertSync(s, { variantId: s.fx.insertsTypeId, state: "closed", resolution: "fixed", closedBy: "crew", closedAt: 20 });
    await insertSync(s, { state: "closed", closedBy: "collector", closedAt: 30 });
    const c = await insertSync(s, { state: "closed", resolution: "notABug", closedBy: "crew", closedAt: 40 });
    const added = await insertCard(s, { state: "closed", resolution: "added", closedBy: "crew", closedAt: 50 });
    const declined = await insertCard(s, { state: "closed", resolution: "declined", closedBy: "crew", closedAt: 15 });
    await insertSync(s); // open: never in the closed view
    expect((await s.admin.query(api.requests.queue, { view: "closed", resolution: "fixed" })).rows.map((r) => r._id)).toEqual([b, a]);
    expect((await s.admin.query(api.requests.queue, { view: "closed", resolution: "added" })).rows.map((r) => r._id)).toEqual([added]);
    // No resolution: the sync chip's fixed and not-a-bug together, newest decided first, each saying when.
    const sync = (await s.admin.query(api.requests.queue, { view: "closed", kind: "listings" })).rows;
    expect(sync.map((r) => [r._id, r.resolution, r.closedAt])).toEqual([
      [c, "notABug", 40],
      [b, "fixed", 20],
      [a, "fixed", 10],
    ]);
    // The catalog chip's added and declined; a sync resolution never shows on it.
    expect((await s.admin.query(api.requests.queue, { view: "closed", kind: "catalog" })).rows.map((r) => [r._id, r.resolution])).toEqual([
      [added, "added"],
      [declined, "declined"],
    ]);
    expect((await s.admin.query(api.requests.queue, { view: "closed", kind: "catalog", resolution: "fixed" })).rows).toEqual([]);
    // Every kind at once, still newest first, and no collector id.
    const all = await s.admin.query(api.requests.queue, { view: "closed" });
    expect(all.rows.map((r) => r._id)).toEqual([added, c, b, declined, a]);
    expect(JSON.stringify(all)).not.toMatch(/ownerId|closedById|authorId|collector_/);
  });

  /** `count` closed card requests (alternating added and declined), closed at 1000 + i. */
  const insertClosedCards = (s: S, count: number) =>
    s.t.run(async (ctx) => {
      for (let i = 0; i < count; i += 1) {
        const at = 1000 + i;
        await ctx.db.insert("requests", {
          ownerId: ME.subject, kind: "card", state: "closed", resolution: i % 2 === 0 ? "added" : "declined", closedBy: "crew", closedAt: at,
          label: `c${i}`, openedAt: 1, activityAt: at, messageCount: 0, collectorUnread: false, crewUnread: false, lastUpdated: at,
          subject: {}, detail: {},
        } as never);
      }
    });

  test("queue (closed) returns 50 by default across resolutions, newest first, and says more past them", async () => {
    const s = await setup();
    await insertClosedCards(s, 50);
    let out = await s.admin.query(api.requests.queue, { view: "closed", kind: "catalog" });
    expect(out.rows).toHaveLength(50);
    expect(out.more).toBe(false);
    await insertCard(s, { state: "closed", resolution: "declined", closedBy: "crew", closedAt: 5000 });
    out = await s.admin.query(api.requests.queue, { view: "closed", kind: "catalog" });
    expect(out.rows).toHaveLength(50);
    expect(out.more).toBe(true);
    expect(out.rows[0].closedAt).toBe(5000);
  });

  test("queue (closed) takes a limit, clamped to 1..500, applied across the merged list", async () => {
    const s = await setup();
    await insertClosedCards(s, MAX_CREW_QUEUE + 5);
    const at = async (limit: number) => s.admin.query(api.requests.queue, { view: "closed", kind: "catalog", limit });
    // 75 of the newest, taken from both resolutions together.
    const seventyFive = await at(75);
    expect(seventyFive.rows.map((r) => r.closedAt)).toEqual(Array.from({ length: 75 }, (_, i) => 1000 + MAX_CREW_QUEUE + 4 - i));
    expect(new Set(seventyFive.rows.map((r) => r.resolution))).toEqual(new Set(["added", "declined"]));
    expect(seventyFive.more).toBe(true);
    // Past what there is: all of it, no more.
    const all = await at(500);
    expect(all.rows).toHaveLength(MAX_CREW_QUEUE + 5);
    expect(all.more).toBe(false);
    expect((await at(MAX_CREW_QUEUE + 5)).more).toBe(false);
    expect((await at(MAX_CREW_QUEUE + 4)).more).toBe(true);
    // Below one reads as one; a fraction is floored; past 500 reads as 500.
    for (const low of [0, -3]) expect((await at(low)).rows).toHaveLength(1);
    expect((await at(2.9)).rows).toHaveLength(2);
    expect((await at(1e9)).rows).toHaveLength(MAX_CREW_QUEUE + 5);
  });

  test("queue (closed) never reads more than limit + 1 per kind and resolution", async () => {
    const s = await setup();
    await insertClosedCards(s, 20);
    // 10 added, 10 declined: limit 3 still lists the newest 3 of the two together and says more.
    const out = await s.admin.query(api.requests.queue, { view: "closed", kind: "catalog", limit: 3 });
    expect(out.rows.map((r) => r.closedAt)).toEqual([1019, 1018, 1017]);
    expect(out.more).toBe(true);
  });

  test("queue (closed) rows carry hasPhotos as the open ones do; a sync row has none", async () => {
    const s = await setup();
    const backOnly = await s.t.run(async (ctx) => {
      const at = Date.now();
      const requestId = await ctx.db.insert("requests", {
        ownerId: ME.subject, kind: "card", state: "closed", resolution: "declined", closedBy: "crew", closedAt: at, label: "back only",
        openedAt: 1, activityAt: at, messageCount: 0, collectorUnread: false, crewUnread: false, lastUpdated: at,
        subject: {}, detail: {},
      } as never);
      const privateCardId = await ctx.db.insert("privateCards", {
        ownerId: ME.subject, requestId, cardNumber: "7", player: "Mike Piazza", lastUpdated: at,
        backImageId: await ctx.storage.store(new Blob(["b"], { type: "image/png" })),
      });
      await ctx.db.patch(requestId, { subject: { privateCardId } } as never);
      return requestId;
    });
    const plain = await insertCard(s, { state: "closed", resolution: "added", closedBy: "crew", closedAt: 1 });
    const sync = await insertSync(s, { state: "closed", resolution: "fixed", closedBy: "crew", closedAt: 2 });
    const { rows } = await s.admin.query(api.requests.queue, { view: "closed" });
    const by = (id: Id<"requests">) => rows.find((r) => r._id === id)!;
    expect(by(backOnly).hasPhotos).toBe(true);
    expect(by(plain).hasPhotos).toBe(false);
    expect(by(sync).hasPhotos).toBeUndefined();
  });

  test("queue (open): a card request whose private card holds only a back image carries photos", async () => {
    const s = await setup();
    const id = await s.t.run(async (ctx) => {
      const at = Date.now();
      const requestId = await ctx.db.insert("requests", {
        ownerId: ME.subject, kind: "card", state: "open", label: "back only", openedAt: at, activityAt: at, messageCount: 0,
        collectorUnread: false, crewUnread: false, lastUpdated: at, subject: {}, detail: {},
      } as never);
      const privateCardId = await ctx.db.insert("privateCards", {
        ownerId: ME.subject, requestId, cardNumber: "7", player: "Mike Piazza", lastUpdated: at,
        backImageId: await ctx.storage.store(new Blob(["b"], { type: "image/png" })),
      });
      await ctx.db.patch(requestId, { subject: { privateCardId } } as never);
      return requestId;
    });
    const { rows } = await s.admin.query(api.requests.queue, { view: "open" });
    expect(rows.find((r) => r._id === id)?.hasPhotos).toBe(true);
  });

  test("queue (open): past MAX_CREW_QUEUE rows it lists that many and says more", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_CREW_QUEUE + 1; i += 1) {
        const at = 1000 + i;
        await ctx.db.insert("requests", {
          ownerId: ME.subject, kind: "set", state: "open", label: `s${i}`, openedAt: at, activityAt: at, messageCount: 0,
          collectorUnread: false, crewUnread: false, lastUpdated: at, subject: {}, detail: {},
        } as never);
      }
    });
    const out = await s.admin.query(api.requests.queue, { view: "open" });
    expect(out.rows).toHaveLength(MAX_CREW_QUEUE);
    expect(out.more).toBe(true);
    expect(out.rows[0].label).toBe("s0");
  });

  test("queue (open): the note is the collector's newest words, however the thread ends", async () => {
    const s = await setup();
    const thread = (id: Id<"requests">, messages: [from: "collector" | "crew", body: string | undefined][], counted = messages.length) =>
      s.t.run(async (ctx) => {
        let at = 1;
        for (const [from, body] of messages) {
          await ctx.db.insert("requestMessages", {
            requestId: id, ownerId: ME.subject, from, at: (at += 1),
            ...(body !== undefined ? { body } : { event: "closed" as const }),
          });
        }
        await ctx.db.patch(id, { messageCount: counted, lastMessageFrom: messages.at(-1)![0] });
      });
    // The last message is the collector's, with words: that one.
    const lastIsCollector = await insertCard(s);
    await thread(lastIsCollector, [["collector", "first"], ["crew", "ok"], ["collector", "second"]]);
    // The last is the collector's but has no body: the scan finds the one before.
    const bodiless = await insertCard(s);
    await thread(bodiless, [["collector", "earlier"], ["crew", "ok"], ["collector", undefined]]);
    // The last is the crew's: the scan finds the collector's.
    const crewLast = await insertCard(s);
    await thread(crewLast, [["collector", "asked"], ["crew", "on it"]]);
    // No messages counted: nothing is read.
    const quiet = await insertCard(s);
    await s.t.run((ctx) => ctx.db.insert("requestMessages", { requestId: quiet, ownerId: ME.subject, from: "collector", body: "uncounted", at: 1 }));
    const { rows } = await s.admin.query(api.requests.queue, { view: "open" });
    const note = (id: Id<"requests">) => rows.find((r) => r._id === id)?.note;
    expect(note(lastIsCollector)).toBe("second");
    expect(note(bodiless)).toBe("earlier");
    expect(note(crewLast)).toBe("asked");
    expect(note(quiet)).toBeUndefined();
  });

  test("crewThread: a malformed or another table's id reads null; the open sync group is counted", async () => {
    const s = await setup();
    const a = await insertSync(s);
    await insertSync(s, { ownerId: THEM.subject });
    expect(await s.admin.query(api.requests.crewThread, { id: "not-an-id" })).toBeNull();
    expect(await s.admin.query(api.requests.crewThread, { id: s.fx.baseId })).toBeNull();
    const out = await s.admin.query(api.requests.crewThread, { id: a });
    expect(out?.alsoReportedBy).toBe(1);
    expect(out?.request.ownerId).toBe(ME.subject);
  });

  test("crewMarkRead is idempotent and quiet for a malformed id", async () => {
    const s = await setup();
    const id = await insertSync(s, { crewUnread: true, collectorUnread: true });
    await expect(s.admin.mutation(api.requests.crewMarkRead, { id: "not-an-id" })).resolves.toBeNull();
    await s.admin.mutation(api.requests.crewMarkRead, { id });
    await s.admin.mutation(api.requests.crewMarkRead, { id });
    expect(await row(s, id)).toMatchObject({ crewUnread: false, collectorUnread: true });
  });

  test("every crew function refuses a signed-out caller and writes nothing", async () => {
    const s = await setup();
    const id = await insertSync(s, { crewUnread: true });
    await expect(s.t.query(api.requests.queue, { view: "open" })).rejects.toThrow(/Not authenticated/);
    await expect(s.t.mutation(api.requests.crewReply, { id, body: "x" })).rejects.toThrow(/Not authenticated/);
    await expect(s.t.mutation(api.requests.crewClose, { id, resolution: "fixed" })).rejects.toThrow(/Not authenticated/);
    await expect(s.t.mutation(api.requests.crewMarkRead, { id })).rejects.toThrow(/Not authenticated/);
    expect(await row(s, id)).toMatchObject({ state: "open", crewUnread: true, messageCount: 0 });
  });
});

describe("crewReply and crewClose", () => {
  test("a group reply goes to every open request on the set and platform, and only those", async () => {
    const s = await setup();
    const a = await insertSync(s);
    const b = await insertSync(s, { ownerId: THEM.subject });
    const other = await insertSync(s, { platform: "ebay" });
    const closed = await insertSync(s, { ownerId: "collector_third", state: "closed", closedBy: "crew", closedAt: 1 });
    expect(await s.admin.mutation(api.requests.crewReply, { id: a, body: "Fixing it.", alsoGroup: true })).toEqual({ sent: 2 });
    expect((await messagesOf(s, a)).length + (await messagesOf(s, b)).length).toBe(2);
    expect(await messagesOf(s, other)).toHaveLength(0);
    expect(await messagesOf(s, closed)).toHaveLength(0);
    expect((await row(s, b))?.collectorUnread).toBe(true);
  });

  test("alsoGroup on a card request, or a closed sync request, sends to that one only", async () => {
    const s = await setup();
    const card = await insertCard(s);
    const closed = await insertSync(s, { state: "closed", closedBy: "crew", closedAt: 1, resolution: "fixed" });
    const open = await insertSync(s, { ownerId: THEM.subject });
    expect(await s.admin.mutation(api.requests.crewReply, { id: card, body: "x", alsoGroup: true })).toEqual({ sent: 1 });
    expect(await s.admin.mutation(api.requests.crewReply, { id: closed, body: "x", alsoGroup: true })).toEqual({ sent: 1 });
    expect(await messagesOf(s, open)).toHaveLength(0);
  });

  test("crewReply on a malformed or gone id refuses as not found", async () => {
    const s = await setup();
    expect((await refusal(s.admin.mutation(api.requests.crewReply, { id: "not-an-id", body: "x" }))).code).toBe("REQUEST_NOT_FOUND");
    expect((await refusal(s.admin.mutation(api.requests.crewClose, { id: "not-an-id", resolution: "fixed" }))).code).toBe("REQUEST_NOT_FOUND");
  });

  test("Mark fixed closes the whole group with one message each, sets awaitingSync on each, and records the admin server-side only", async () => {
    const s = await setup();
    const a = await insertSync(s);
    const b = await insertSync(s, { ownerId: THEM.subject });
    const other = await insertSync(s, { platform: "ebay" });
    expect(await s.admin.mutation(api.requests.crewClose, { id: a, resolution: "fixed", body: "Linked it." })).toEqual({ closed: 2 });
    for (const id of [a, b]) {
      expect(await row(s, id)).toMatchObject({ state: "closed", resolution: "fixed", closedBy: "crew", closedById: ADMIN.subject, awaitingSync: true, messageCount: 1 });
      const [m] = await messagesOf(s, id);
      expect(m).toMatchObject({ from: "crew", event: "closed", resolution: "fixed", body: "Linked it.", authorId: ADMIN.subject });
    }
    expect(await row(s, other)).toMatchObject({ state: "open", messageCount: 0 });
    expect(afterMessage).toHaveBeenCalledTimes(2);
  });

  test("Not a bug closes the group with the note and sets no awaitingSync", async () => {
    const s = await setup();
    const a = await insertSync(s);
    const b = await insertSync(s, { ownerId: THEM.subject });
    await s.admin.mutation(api.requests.crewClose, { id: b, resolution: "notABug", body: "  Not ours.  " });
    for (const id of [a, b]) {
      const after = await row(s, id);
      expect(after).toMatchObject({ state: "closed", resolution: "notABug" });
      expect(after?.awaitingSync).toBeUndefined();
      expect((await messagesOf(s, id)).map((m) => m.body)).toEqual(["Not ours."]);
    }
  });

  test("Not a bug with no note, or a blank one, is refused and closes nothing", async () => {
    const s = await setup();
    const a = await insertSync(s);
    const b = await insertSync(s, { ownerId: THEM.subject });
    for (const body of [undefined, "   "]) {
      const refused = await refusal(s.admin.mutation(api.requests.crewClose, { id: a, resolution: "notABug", ...(body !== undefined ? { body } : {}) }));
      expect(refused.message).toMatch(/Add a note/);
    }
    expect([(await row(s, a))?.state, (await row(s, b))?.state]).toEqual(["open", "open"]);
    expect(await allMessages(s)).toHaveLength(0);
  });

  test("a resolution the kind does not take is refused; a card or set request is not closed from the thread", async () => {
    const s = await setup();
    const sync = await insertSync(s);
    const card = await insertCard(s);
    expect((await refusal(s.admin.mutation(api.requests.crewClose, { id: sync, resolution: "added" }))).message).toMatch(/can't be closed that way/);
    expect((await refusal(s.admin.mutation(api.requests.crewClose, { id: sync, resolution: "declined" }))).code).toBe("REQUEST_INVALID");
    expect((await refusal(s.admin.mutation(api.requests.crewClose, { id: card, resolution: "declined" }))).message).toMatch(/own review/);
    expect([(await row(s, sync))?.state, (await row(s, card))?.state]).toEqual(["open", "open"]);
  });

  test("a closed request cannot be closed again", async () => {
    const s = await setup();
    const id = await insertSync(s, { state: "closed", closedBy: "collector", closedAt: 1 });
    expect((await refusal(s.admin.mutation(api.requests.crewClose, { id, resolution: "fixed" }))).message).toMatch(/closed already/);
  });

  test(`a group of ${MAX_REQUEST_GROUP} closes together; one more is refused and closes none`, async () => {
    const s = await setup();
    const ids: Id<"requests">[] = [];
    for (let i = 0; i < MAX_REQUEST_GROUP; i += 1) ids.push(await insertSync(s, { ownerId: `collector_${i}` }));
    expect(await s.admin.mutation(api.requests.crewClose, { id: ids[0], resolution: "fixed" })).toEqual({ closed: MAX_REQUEST_GROUP });
    expect((await allMessages(s))).toHaveLength(MAX_REQUEST_GROUP);

    const t2 = await setup();
    const more: Id<"requests">[] = [];
    for (let i = 0; i < MAX_REQUEST_GROUP + 1; i += 1) more.push(await insertSync(t2, { ownerId: `collector_${i}` }));
    const refused = await refusal(t2.admin.mutation(api.requests.crewClose, { id: more[0], resolution: "fixed" }));
    expect(refused.code).toBe("REQUEST_LIMIT");
    expect(await allMessages(t2)).toHaveLength(0);
    expect((await refusal(t2.admin.mutation(api.requests.crewReply, { id: more[0], body: "x", alsoGroup: true }))).code).toBe("REQUEST_LIMIT");
    expect(await allMessages(t2)).toHaveLength(0);
  });

  test("a full collector thread in the group does not stop the group close", async () => {
    const s = await setup();
    const full = await insertSync(s, { messageCount: MAX_COLLECTOR_THREAD_MESSAGES });
    const other = await insertSync(s, { ownerId: THEM.subject });
    expect(await s.admin.mutation(api.requests.crewClose, { id: other, resolution: "notABug", body: "Not a bug." })).toEqual({ closed: 2 });
    expect(await row(s, full)).toMatchObject({ state: "closed", messageCount: MAX_COLLECTOR_THREAD_MESSAGES + 1 });
  });
});

describe("settleAwaitingRequests: a Mark-fixed request lands when a clean sync after the fix holds none of its cards", () => {
  const CLOSED_AT = 1_000_000;
  const LATER = CLOSED_AT + 5000;

  function record(
    s: S,
    o: {
      ownerId?: string;
      platform?: "bsc" | "ebay";
      status?: "idle" | "running" | "error";
      lastRunAt?: number | null;
      held?: Id<"cardChecklist">[];
      problemsTotal?: number;
    } = {},
  ) {
    return s.t.run((ctx) =>
      ctx.db.insert("marketplaceListingSyncs", {
        ownerId: o.ownerId ?? ME.subject,
        variantId: s.fx.baseId,
        platform: o.platform ?? "bsc",
        status: o.status ?? "idle",
        ...(o.lastRunAt === null ? {} : { lastRunAt: o.lastRunAt ?? LATER }),
        problems: (o.held ?? []).map((cardId) => ({ cardId, reason: "noLink" as const })),
        ...(o.problemsTotal !== undefined ? { problemsTotal: o.problemsTotal } : {}),
        conditionsPushed: [],
        lastUpdated: 0,
      }),
    );
  }
  const fixed = (s: S, o: Parameters<typeof insertSync>[1] = {}) =>
    insertSync(s, { state: "closed", resolution: "fixed", closedBy: "crew", closedAt: CLOSED_AT, awaitingSync: true, ...o });
  const settle = (s: S, ownerId = ME.subject, platform: "bsc" | "ebay" = "bsc") =>
    s.t.run((ctx) => settleAwaitingRequests(ctx as never, { ownerId, variantId: s.fx.baseId, platform }));
  const awaiting = async (s: S, id: Id<"requests">) => (await row(s, id))?.awaitingSync;

  test("a clean finish after the fix with no reported card held lands it, and touches nothing else on the row", async () => {
    const s = await setup();
    const id = await fixed(s, { cards: [s.fx.gooden1] });
    await record(s, { held: [s.fx.strawberry2] });
    const before = await row(s, id);
    await settle(s);
    const after = await row(s, id);
    expect(after?.awaitingSync).toBeUndefined();
    expect(after).toMatchObject({ state: "closed", resolution: "fixed", closedAt: CLOSED_AT, messageCount: 0 });
    expect(after?.lastUpdated).toBeGreaterThan(before!.lastUpdated);
  });

  test("a run that still holds a reported card keeps it awaiting", async () => {
    const s = await setup();
    const id = await fixed(s, { cards: [s.fx.gooden1] });
    await record(s, { held: [s.fx.gooden1] });
    await settle(s);
    expect(await awaiting(s, id)).toBe(true);
  });

  test("a held-back list cut at the writer's cap could hide a card, so it keeps it awaiting", async () => {
    const s = await setup();
    const id = await fixed(s, { cards: [s.fx.gooden1] });
    await record(s, { held: [], problemsTotal: 5 });
    await settle(s);
    expect(await awaiting(s, id)).toBe(true);
  });

  test("a failed or still-running sync changes nothing", async () => {
    const s = await setup();
    const id = await fixed(s, { cards: [s.fx.gooden1] });
    const none = await fixed(s, { variantId: s.fx.baseId });
    const rec = await record(s, { status: "error" });
    await settle(s);
    await s.t.run((ctx) => ctx.db.patch(rec, { status: "running" }));
    await settle(s);
    expect([await awaiting(s, id), await awaiting(s, none)]).toEqual([true, true]);
  });

  test("a run that started at or before the fix says nothing about it", async () => {
    const s = await setup();
    const id = await fixed(s, { cards: [s.fx.gooden1] });
    const rec = await record(s, { lastRunAt: CLOSED_AT });
    await settle(s);
    await s.t.run((ctx) => ctx.db.patch(rec, { lastRunAt: CLOSED_AT - 1 }));
    await settle(s);
    expect(await awaiting(s, id)).toBe(true);
    await s.t.run((ctx) => ctx.db.patch(rec, { lastRunAt: CLOSED_AT + 1 }));
    await settle(s);
    expect(await awaiting(s, id)).toBeUndefined();
  });

  test("a failed-sync request that names no card lands on any clean finish, whatever else the run held", async () => {
    const s = await setup();
    const id = await fixed(s, { cards: [] });
    await record(s, { held: [s.fx.gooden1], problemsTotal: 9 });
    await settle(s);
    expect(await awaiting(s, id)).toBeUndefined();
  });

  test("only the owner's request on that set and platform settles", async () => {
    const s = await setup();
    const mine = await fixed(s);
    const theirs = await fixed(s, { ownerId: THEM.subject });
    const ebay = await fixed(s, { platform: "ebay" });
    await record(s);
    await record(s, { ownerId: THEM.subject, status: "error" });
    await record(s, { platform: "ebay", status: "running" });
    await settle(s);
    expect([await awaiting(s, mine), await awaiting(s, theirs), await awaiting(s, ebay)]).toEqual([undefined, true, true]);
  });

  test("it never throws: no record, no run time, a record of another set, a row with no closedAt, or a failing read", async () => {
    const s = await setup();
    const id = await fixed(s);
    await settle(s);
    expect(await awaiting(s, id)).toBe(true);
    const rec = await record(s, { lastRunAt: null });
    await settle(s);
    expect(await awaiting(s, id)).toBe(true);
    await s.t.run((ctx) => ctx.db.patch(rec, { lastRunAt: LATER }));
    await s.t.run((ctx) => ctx.db.patch(id, { closedAt: undefined }));
    await settle(s);
    expect(await awaiting(s, id)).toBe(true);

    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(
      settleAwaitingRequests(
        { db: { query: () => { throw new Error("boom"); } } } as never,
        { ownerId: ME.subject, variantId: s.fx.baseId, platform: "bsc" },
      ),
    ).resolves.toBeUndefined();
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).toContain("requests.settle.failed");
    log.mockRestore();
  });

  test("a request the collector closed, or one reopened, is never awaiting, so settle leaves it alone", async () => {
    const s = await setup();
    const id = await insertSync(s, { state: "closed", closedBy: "collector", closedAt: CLOSED_AT });
    await record(s);
    await settle(s);
    expect(await row(s, id)).toMatchObject({ state: "closed" });
  });

  describe("where a Mark-fixed request stands, as its owner reads it", () => {
    const standing = async (s: S, id: Id<"requests">) => {
      const out = await s.me.query(api.requests.thread, { id });
      const listed = (await s.me.query(api.requests.mine, { show: "closed" })).rows.find((r) => r._id === id);
      expect(listed?.awaiting).toBe(out?.request.kind === "sync" ? out.request.awaiting : undefined);
      return out?.request.kind === "sync" ? out.request.awaiting : undefined;
    };

    test("syncToSee: no record, no run since the fix, a run in flight or a failed one", async () => {
      const s = await setup();
      const id = await fixed(s, { cards: [s.fx.gooden1] });
      expect(await standing(s, id)).toBe("syncToSee");
      const rec = await record(s, { lastRunAt: CLOSED_AT, held: [s.fx.gooden1] });
      expect(await standing(s, id)).toBe("syncToSee");
      await s.t.run((ctx) => ctx.db.patch(rec, { lastRunAt: LATER, status: "running" }));
      expect(await standing(s, id)).toBe("syncToSee");
      await s.t.run((ctx) => ctx.db.patch(rec, { status: "error" }));
      expect(await standing(s, id)).toBe("syncToSee");
    });

    test("stillHeld: a run finished cleanly after the fix and the request is still awaiting", async () => {
      const s = await setup();
      const id = await fixed(s, { cards: [s.fx.gooden1] });
      await record(s, { held: [s.fx.gooden1] });
      expect(await standing(s, id)).toBe("stillHeld");
    });

    test("another collector's record never decides it", async () => {
      const s = await setup();
      const id = await fixed(s, { cards: [s.fx.gooden1] });
      await record(s, { ownerId: THEM.subject, held: [s.fx.gooden1] });
      expect(await standing(s, id)).toBe("syncToSee");
    });

    test("a request that is not awaiting says nothing: landed, collector-closed, or a card request", async () => {
      const s = await setup();
      const landed = await fixed(s);
      await s.t.run((ctx) => ctx.db.patch(landed, { awaitingSync: undefined }));
      const byMe = await insertSync(s, { variantId: s.fx.insertsTypeId, state: "closed", closedBy: "collector", closedAt: CLOSED_AT });
      const card = await insertCard(s, { state: "closed", closedBy: "crew", closedAt: CLOSED_AT, resolution: "added" });
      for (const id of [landed, byMe, card]) expect(await standing(s, id)).toBeUndefined();
    });
  });
});

describe("NEO-381: photo suggestions on the thread", () => {
  /** A photo request written straight in, on the fixture's #1 Gooden. */
  function insertPhoto(s: S, o: Common = {}) {
    const at = next();
    return s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: ME.subject,
        state: "open",
        label: "2024 Topps Chrome #1 Doc Gooden",
        openedAt: at,
        activityAt: at,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: at,
        ...o,
        kind: "photo",
        subject: { cardId: s.fx.gooden1 },
        detail: { sides: ["front", "back"] },
      } as never),
    );
  }

  /** A suggested side of `requestId`, in `status`. */
  function insertSide(s: S, requestId: Id<"requests">, side: "front" | "back", status: "pending" | "submitted" | "live" | "failed") {
    return s.t.run((ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId: s.fx.gooden1,
        side,
        token: `${side}${status}`.padEnd(32, "0"),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status,
        since: Date.now(),
        source: "suggestion",
        addedBy: ME.subject,
        requestId,
      }),
    );
  }
  const declined = { state: "closed", resolution: "declined", closedBy: "crew", closedById: ADMIN.subject, closedAt: 5 } as const;
  const sidesOf = (s: S, requestId: Id<"requests">) =>
    s.t.run(async (ctx) => (await ctx.db.query("catalogCardPhotos").collect()).filter((r) => r.requestId === requestId));

  test("a collector's reply on a declined photo request posts but never reopens it", async () => {
    const s = await setup();
    const id = await insertPhoto(s, declined);
    expect(await s.me.mutation(api.requests.reply, { id, body: "Why not?" })).toEqual({ reopened: false });
    expect(await row(s, id)).toMatchObject({ state: "closed", resolution: "declined", crewUnread: true });
    expect((await messagesOf(s, id)).map((m) => [m.from, m.event, m.body])).toEqual([["collector", undefined, "Why not?"]]);
  });

  test("a crew reply on a declined photo request stays closed too", async () => {
    const s = await setup();
    const id = await insertPhoto(s, declined);
    await s.admin.mutation(api.requests.crewReply, { id, body: "Suggest a sharper one." });
    expect(await row(s, id)).toMatchObject({ state: "closed", resolution: "declined", collectorUnread: true });
    expect((await messagesOf(s, id)).map((m) => m.event)).toEqual([undefined]);
  });

  test("a declined card request still reopens on a reply, as before", async () => {
    const s = await setup();
    const id = await insertCard(s, declined);
    expect(await s.me.mutation(api.requests.reply, { id, body: "It does exist." })).toEqual({ reopened: true });
    expect(await row(s, id)).toMatchObject({ state: "open", resolution: "declined" });
  });

  test("a declined set request still reopens on a reply, as before", async () => {
    const s = await setup();
    const at = next();
    const id = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: ME.subject,
        label: "1999 Upper Deck",
        openedAt: at,
        activityAt: at,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: at,
        ...declined,
        kind: "set",
        subject: {},
        detail: {},
      } as never),
    );
    expect(await s.me.mutation(api.requests.reply, { id, body: "Please?" })).toEqual({ reopened: true });
    expect((await row(s, id))?.state).toBe("open");
  });

  test("an added photo request stays closed on a collector's reply: no photo request reopens", async () => {
    const s = await setup();
    const id = await insertPhoto(s, { ...declined, resolution: "added" });
    expect(await s.me.mutation(api.requests.reply, { id, body: "Thanks!" })).toEqual({ reopened: false });
    expect(await row(s, id)).toMatchObject({ state: "closed", resolution: "added", crewUnread: true });
    expect((await messagesOf(s, id)).map((m) => [m.from, m.event, m.body])).toEqual([["collector", undefined, "Thanks!"]]);
  });

  test("an added photo request stays closed on a crew reply too", async () => {
    const s = await setup();
    const id = await insertPhoto(s, { ...declined, resolution: "added" });
    await s.admin.mutation(api.requests.crewReply, { id, body: "Looks great." });
    expect(await row(s, id)).toMatchObject({ state: "closed", resolution: "added", collectorUnread: true });
    expect((await messagesOf(s, id)).map((m) => m.event)).toEqual([undefined]);
  });

  test("a photo request the collector closed (no resolution) stays closed on their reply", async () => {
    const s = await setup();
    const id = await insertPhoto(s);
    await s.me.mutation(api.requests.close, { id });
    expect(await s.me.mutation(api.requests.reply, { id, body: "Oops, meant to keep it." })).toEqual({ reopened: false });
    const after = await row(s, id);
    expect(after).toMatchObject({ state: "closed", closedBy: "collector" });
    expect(after?.resolution).toBeUndefined();
    expect((await messagesOf(s, id)).map((m) => m.event)).toEqual(["closed", undefined]);
  });

  test("an added card request still reopens on a reply, as before", async () => {
    const s = await setup();
    const id = await insertCard(s, { ...declined, resolution: "added" });
    expect(await s.me.mutation(api.requests.reply, { id, body: "One more question." })).toEqual({ reopened: true });
    expect((await row(s, id))?.state).toBe("open");
  });

  test("the collector closing their photo request deletes its non-live rows and their files; a live side stays", async () => {
    const s = await setup();
    const id = await insertPhoto(s);
    const pending = await insertSide(s, id, "front", "pending");
    const submitted = await insertSide(s, id, "back", "submitted");
    const failed = await insertSide(s, id, "front", "failed");
    const live = await insertSide(s, id, "back", "live");
    await s.me.mutation(api.requests.close, { id });
    expect((await sidesOf(s, id)).map((r) => r._id)).toEqual([live]);
    const queued = await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const keys = queued.flatMap((f) => (f.args[0] as { keys?: string[] }).keys ?? []);
    expect(keys).toHaveLength(6);
    for (const token of ["frontpending", "backsubmitted", "frontfailed"]) {
      expect(keys).toContain(`catalog-photos/${token.padEnd(32, "0")}/image.jpg`);
    }
    expect(keys.join(" ")).not.toContain("backlive");
    for (const gone of [pending, submitted, failed]) expect(await s.t.run((ctx) => ctx.db.get(gone))).toBeNull();
    await drainScheduled(s.t);
  });

  test("closing a card request touches no stock photo rows", async () => {
    const s = await setup();
    const photo = await insertPhoto(s);
    const side = await insertSide(s, photo, "front", "submitted");
    const card = await insertCard(s);
    await s.me.mutation(api.requests.close, { id: card });
    expect((await sidesOf(s, photo)).map((r) => r._id)).toEqual([side]);
  });
});
