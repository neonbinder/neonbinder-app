/**
 * NEO-720 — `crewDesk.ts` (the dashboard's "with the crew" reads) on rows
 * written straight into `requests`. `syncReports.test.ts` pins the
 * end-to-end flows through `report` and `crewClose`; this file pins the
 * boundaries (the caps, the scans) and the notice states those flows skip.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { CREW_DESK_REPORT_SCAN, CREW_DESK_SHOWN, CREW_DESK_UNREAD_SCAN, CREW_DESK_WAITING } from "./crewDesk";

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
type Platform = "bsc" | "ebay";

/** Strictly increasing times for rows written straight in, so "oldest first" is the write order. */
let tick = 1_700_000_000_000;
const common = (ownerId: string, label: string, over: { collectorUnread?: boolean; crewUnread?: boolean } = {}) => {
  const at = (tick += 1000);
  return {
    ownerId,
    label,
    state: "open" as const,
    openedAt: at,
    activityAt: at,
    messageCount: 0,
    collectorUnread: over.collectorUnread ?? false,
    crewUnread: over.crewUnread ?? false,
    lastUpdated: at,
  };
};

type Over = { collectorUnread?: boolean; crewUnread?: boolean; failure?: string; crewMessageAt?: number };

function sync(s: S, ownerId: string, variantId: Id<"selectorOptions">, platform: Platform, over: Over = {}) {
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ...common(ownerId, `${ownerId} ${platform}`, over),
      kind: "sync",
      subject: { variantId, platform },
      detail: { cards: [], heldBack: 1, ...(over.failure !== undefined ? { failure: over.failure } : {}) },
      ...(over.crewMessageAt !== undefined ? { crewMessageAt: over.crewMessageAt } : {}),
    }),
  );
}

/** A closed sync request; `fixedAt` makes it a Mark-fixed one waiting on a sync. */
function closedSync(
  s: S,
  ownerId: string,
  variantId: Id<"selectorOptions">,
  platform: Platform,
  o: { fixedAt?: number; unread?: boolean } = {},
) {
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ...common(ownerId, `${ownerId} ${platform} closed`, { collectorUnread: o.unread ?? false }),
      state: "closed",
      kind: "sync",
      subject: { variantId, platform },
      detail: { cards: [], heldBack: 1 },
      resolution: o.fixedAt !== undefined ? "fixed" : "notABug",
      closedAt: o.fixedAt ?? tick,
      ...(o.fixedAt !== undefined ? { awaitingSync: true as const } : {}),
    }),
  );
}

function catalog(s: S, ownerId: string, kind: "card" | "set", over: Over & { closed?: boolean } = {}) {
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ...common(ownerId, `${ownerId} ${kind}`, over),
      ...(over.closed ? { state: "closed" as const, resolution: "declined" as const, closedAt: tick } : {}),
      kind,
      subject: {},
      detail: {},
    }),
  );
}

function crewMessage(s: S, requestId: Id<"requests">, ownerId: string, at: number, body?: string, from: "crew" | "collector" = "crew") {
  return s.t.run((ctx) =>
    ctx.db.insert("requestMessages", {
      requestId,
      ownerId,
      from,
      ...(body !== undefined ? { body } : { event: "closed" as const }),
      at,
    }),
  );
}

function syncRecord(s: S, ownerId: string, variantId: Id<"selectorOptions">, platform: Platform, status: "idle" | "running" | "error", lastRunAt: number) {
  return s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId,
      variantId,
      platform,
      status,
      lastRunAt,
      problems: [],
      conditionsPushed: [],
      lastUpdated: 0,
    }),
  );
}

describe("crewDesk.mine", () => {
  test("a collector with nothing open gets empty lists and zero totals", async () => {
    const s = await setup();
    expect(await s.me.query(api.crewDesk.mine, {})).toEqual({
      requests: [],
      requestsTotal: 0,
      reports: [],
      reportsTotal: 0,
      reportedKeys: [],
      requestKeys: [],
      notices: [],
      awaitingKeys: [],
      noticesMore: 0,
    });
  });

  test(`exactly ${CREW_DESK_SHOWN} open requests are all listed, one more is only counted`, async () => {
    const s = await setup();
    for (let i = 0; i < CREW_DESK_SHOWN; i++) await catalog(s, ME.subject, i % 2 === 0 ? "card" : "set");
    let out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requests).toHaveLength(CREW_DESK_SHOWN);
    expect(out.requestsTotal).toBe(CREW_DESK_SHOWN);
    await catalog(s, ME.subject, "card");
    out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requests).toHaveLength(CREW_DESK_SHOWN);
    expect(out.requestsTotal).toBe(CREW_DESK_SHOWN + 1);
  });

  test(`exactly ${CREW_DESK_SHOWN} closed notices have no "more"; one more is counted`, async () => {
    const s = await setup();
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId];
    for (const variantId of sets) {
      for (const platform of ["bsc", "ebay"] as const) await closedSync(s, ME.subject, variantId, platform, { unread: true });
    }
    let out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toHaveLength(CREW_DESK_SHOWN);
    expect(out.noticesMore).toBe(0);
    await closedSync(s, ME.subject, s.fx.setId, "bsc", { unread: true });
    out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toHaveLength(CREW_DESK_SHOWN);
    expect(out.noticesMore).toBe(1);
  });

  test("an unread crew reply on an open card request is a notice with the crew's whole words and no platform", async () => {
    const s = await setup();
    const id = await catalog(s, ME.subject, "card", { collectorUnread: true });
    const words = `${"y".repeat(1900)} end`;
    await crewMessage(s, id, ME.subject, tick, words);
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toHaveLength(1);
    expect(out.notices[0]).toMatchObject({ _id: id, kind: "card", state: "open", unread: true, crewText: words });
    expect(out.notices[0]).not.toHaveProperty("platform");
    expect(out.notices[0]).not.toHaveProperty("awaiting");
    // The open row stays in `requests` too; the notice overlays it.
    expect(out.requests.map((r) => r._id)).toEqual([id]);
  });

  test("an unread crew reply on a closed set request is a closed notice and is not an open request", async () => {
    const s = await setup();
    const id = await catalog(s, ME.subject, "set", { collectorUnread: true, closed: true });
    await crewMessage(s, id, ME.subject, tick, "Added it.");
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requestsTotal).toBe(0);
    expect(out.notices.map((n) => [n._id, n.state, n.unread, n.crewText])).toEqual([[id, "closed", true, "Added it."]]);
  });

  test("crewText is the crew's newest body, skipping later collector messages and body-less crew events", async () => {
    const s = await setup();
    const id = await catalog(s, ME.subject, "card", { collectorUnread: true });
    await crewMessage(s, id, ME.subject, tick + 1, "Older crew words.");
    await crewMessage(s, id, ME.subject, tick + 2, "Newest crew words.");
    await crewMessage(s, id, ME.subject, tick + 3, undefined); // crew event, no body
    await crewMessage(s, id, ME.subject, tick + 4, "Collector chimes in.", "collector");
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices[0].crewText).toBe("Newest crew words.");
  });

  test(`reads at most the newest ${CREW_DESK_UNREAD_SCAN} unread requests; the oldest past it is dropped`, async () => {
    const s = await setup();
    const ids: Id<"requests">[] = [];
    for (let i = 0; i < CREW_DESK_UNREAD_SCAN; i++) ids.push(await catalog(s, ME.subject, "card", { collectorUnread: true }));
    let out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toHaveLength(CREW_DESK_UNREAD_SCAN);
    // One more, newer: the oldest unread falls off the scan.
    ids.push(await catalog(s, ME.subject, "card", { collectorUnread: true }));
    out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toHaveLength(CREW_DESK_UNREAD_SCAN);
    expect(out.notices.map((n) => n._id)).not.toContain(ids[0]);
    expect(out.notices.map((n) => n._id)).toContain(ids[ids.length - 1]);
  });

  test("a Mark-fixed report is syncToSee until a clean run after the fix, then stillHeld; other states stay syncToSee", async () => {
    const s = await setup();
    const fixedAt = 5_000;
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId, s.fx.year1986Id];
    const [noRun, ranBefore, running, failed, ranAfter] = sets;
    const ids: Record<string, Id<"requests">> = {};
    for (const [name, variantId] of Object.entries({ noRun, ranBefore, running, failed, ranAfter })) {
      ids[name] = await closedSync(s, ME.subject, variantId, "bsc", { fixedAt });
      await crewMessage(s, ids[name], ME.subject, fixedAt, `words ${name}`);
    }
    await syncRecord(s, ME.subject, ranBefore, "bsc", "idle", fixedAt - 1);
    await syncRecord(s, ME.subject, running, "bsc", "running", fixedAt + 100);
    await syncRecord(s, ME.subject, failed, "bsc", "error", fixedAt + 100);
    await syncRecord(s, ME.subject, ranAfter, "bsc", "idle", fixedAt + 100);
    // Another collector's finished run on the same set never settles mine.
    await syncRecord(s, THEM.subject, noRun, "bsc", "idle", fixedAt + 100);

    const out = await s.me.query(api.crewDesk.mine, {});
    const byId = new Map(out.notices.map((n) => [n._id, n]));
    for (const name of ["noRun", "ranBefore", "running", "failed"]) {
      expect(byId.get(ids[name]), name).toMatchObject({ awaiting: "syncToSee", crewText: `words ${name}`, unread: false });
    }
    // Read and landed-but-still-held: the notice stays, with no words (a row shows them only unread or waiting to sync).
    expect(byId.get(ids.ranAfter)?.awaiting).toBe("stillHeld");
    expect(byId.get(ids.ranAfter)).not.toHaveProperty("crewText");
    expect(out.noticesMore).toBe(0);
    // Sync status reads the same states by set and platform.
    expect(out.awaitingKeys).toHaveLength(5);
    expect(out.awaitingKeys.find((k) => k.variantId === ranAfter)).toMatchObject({
      platform: "bsc",
      requestId: ids.ranAfter,
      awaiting: "stillHeld",
    });
    expect(out.awaitingKeys.find((k) => k.variantId === noRun)).toMatchObject({ requestId: ids.noRun, awaiting: "syncToSee" });
  });

  test("two Mark-fixed reports on one set and platform give one awaiting key: the newest", async () => {
    const s = await setup();
    const older = await closedSync(s, ME.subject, s.fx.baseId, "bsc", { fixedAt: 100 });
    const newer = await closedSync(s, ME.subject, s.fx.baseId, "bsc", { fixedAt: 100 });
    await closedSync(s, ME.subject, s.fx.baseId, "ebay", { fixedAt: 100 });
    const out = await s.me.query(api.crewDesk.mine, {});
    const bsc = out.awaitingKeys.filter((k) => k.variantId === s.fx.baseId && k.platform === "bsc");
    expect(bsc.map((k) => k.requestId)).toEqual([newer]);
    expect(bsc.map((k) => k.requestId)).not.toContain(older);
    // The other platform on the same set is its own key.
    expect(out.awaitingKeys).toHaveLength(2);
    // Both reports are still notices: only the key is one per set and platform.
    expect(out.notices.map((n) => n._id)).toEqual(expect.arrayContaining([older, newer]));
  });

  test("another collector's unread and awaiting requests never reach a notice", async () => {
    const s = await setup();
    const theirs = await catalog(s, THEM.subject, "card", { collectorUnread: true });
    await crewMessage(s, theirs, THEM.subject, tick, "Hi them.");
    await closedSync(s, THEM.subject, s.fx.baseId, "bsc", { fixedAt: 100 });
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.notices).toEqual([]);
    expect(out.requests).toEqual([]);
  });

  test("reports mark crewReplied only where the crew has posted", async () => {
    const s = await setup();
    const quiet = await sync(s, ME.subject, s.fx.baseId, "bsc");
    const replied = await sync(s, ME.subject, s.fx.baseId, "ebay", { crewMessageAt: tick });
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(Object.fromEntries(out.reports.map((r) => [r._id, r.crewReplied]))).toEqual({ [quiet]: false, [replied]: true });
  });

  test("requestKeys: an open report wins over a newer closed one on the same set and platform; the newest closed stands otherwise", async () => {
    const s = await setup();
    // Same set+platform: open one written first, a closed one after it (newer).
    const open = await sync(s, ME.subject, s.fx.baseId, "bsc");
    await closedSync(s, ME.subject, s.fx.baseId, "bsc");
    // Another: two closed, the newer stands.
    await closedSync(s, ME.subject, s.fx.goldId, "bsc");
    const newerClosed = await closedSync(s, ME.subject, s.fx.goldId, "bsc");
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requestKeys).toEqual([
      { variantId: s.fx.baseId, platform: "bsc", requestId: open, state: "open" },
      { variantId: s.fx.goldId, platform: "bsc", requestId: newerClosed, state: "closed" },
    ]);
    expect(out.reportedKeys).toEqual([{ variantId: s.fx.baseId, platform: "bsc", requestId: open, state: "open" }]);
  });
});

describe("crewDesk.mine: who wrote last, and how a closed notice ended", () => {
  const setLast = (s: S, id: Id<"requests">, from: "collector" | "crew") =>
    s.t.run((ctx) => ctx.db.patch(id, { lastMessageFrom: from }));

  test("a request, a report and a notice each carry lastMessageFrom, collector or crew", async () => {
    const s = await setup();
    const request = await catalog(s, ME.subject, "card");
    const report = await sync(s, ME.subject, s.fx.baseId, "bsc");
    const notice = await sync(s, ME.subject, s.fx.goldId, "ebay", { collectorUnread: true });
    await setLast(s, request, "collector");
    await setLast(s, report, "crew");
    await setLast(s, notice, "crew");
    let out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requests.find((r) => r._id === request)?.lastMessageFrom).toBe("collector");
    expect(out.reports.find((r) => r._id === report)?.lastMessageFrom).toBe("crew");
    expect(out.notices.find((r) => r._id === notice)?.lastMessageFrom).toBe("crew");
    await setLast(s, request, "crew");
    await setLast(s, report, "collector");
    await setLast(s, notice, "collector");
    out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requests.find((r) => r._id === request)?.lastMessageFrom).toBe("crew");
    expect(out.reports.find((r) => r._id === report)?.lastMessageFrom).toBe("collector");
    expect(out.notices.find((r) => r._id === notice)?.lastMessageFrom).toBe("collector");
  });

  test("a row with no message has no lastMessageFrom key at all", async () => {
    const s = await setup();
    await catalog(s, ME.subject, "card");
    await sync(s, ME.subject, s.fx.baseId, "bsc");
    await sync(s, ME.subject, s.fx.goldId, "ebay", { collectorUnread: true });
    const out = await s.me.query(api.crewDesk.mine, {});
    for (const row of [...out.requests, ...out.reports, ...out.notices]) expect(row).not.toHaveProperty("lastMessageFrom");
  });

  test("closed notices carry resolution fixed or notABug; an open one has no resolution key", async () => {
    const s = await setup();
    const fixed = await closedSync(s, ME.subject, s.fx.baseId, "bsc", { fixedAt: tick, unread: true });
    const notABug = await closedSync(s, ME.subject, s.fx.goldId, "ebay", { unread: true });
    const open = await sync(s, ME.subject, s.fx.goldId, "bsc", { collectorUnread: true });
    const out = await s.me.query(api.crewDesk.mine, {});
    const byId = new Map(out.notices.map((n) => [n._id, n]));
    expect(byId.get(fixed)?.resolution).toBe("fixed");
    expect(byId.get(notABug)?.resolution).toBe("notABug");
    expect(byId.get(open)).not.toHaveProperty("resolution");
  });
});

describe("crewDesk.waiting", () => {
  test("is admin-only, and empty with nothing open", async () => {
    const s = await setup();
    await expect(s.me.query(api.crewDesk.waiting, {})).rejects.toThrow(/Admin access required/);
    expect(await s.admin.query(api.crewDesk.waiting, {})).toEqual({
      requests: [],
      requestsMore: false,
      reports: [],
      reportsMore: false,
    });
  });

  test(`${CREW_DESK_WAITING + 1} open requests list ${CREW_DESK_WAITING} and say more; the unread newest one is kept over the oldest`, async () => {
    const s = await setup();
    const ids: Id<"requests">[] = [];
    for (let i = 0; i < CREW_DESK_WAITING; i++) ids.push(await catalog(s, ME.subject, "card"));
    const unread = await catalog(s, THEM.subject, "card", { crewUnread: true });
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requestsMore).toBe(true);
    expect(out.requests).toHaveLength(CREW_DESK_WAITING);
    // The newest (unread) displaces the newest of the plain ones, not the oldest.
    expect(out.requests.map((r) => r._id)).toEqual([...ids.slice(0, CREW_DESK_WAITING - 1), unread]);
    expect(out.requests[CREW_DESK_WAITING - 1].crewUnread).toBe(true);
  });

  test("the remaining slots fill with the oldest open requests, and closed ones never appear", async () => {
    const s = await setup();
    const plain: Id<"requests">[] = [];
    for (let i = 0; i < CREW_DESK_WAITING; i++) plain.push(await catalog(s, ME.subject, i % 2 === 0 ? "card" : "set"));
    const unreadSet = await catalog(s, THEM.subject, "set", { crewUnread: true });
    await catalog(s, THEM.subject, "card", { crewUnread: true, closed: true });
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requests).toHaveLength(CREW_DESK_WAITING);
    const ids = out.requests.map((r) => r._id);
    expect(ids).toContain(unreadSet);
    expect(ids).not.toContain(plain[CREW_DESK_WAITING - 1]);
    expect(out.requests.map((r) => r.requestedAt)).toEqual([...out.requests.map((r) => r.requestedAt)].sort((a, b) => a - b));
  });

  test("waiting rows leave lastMessageFrom out, even where the row has one (the admin's own flag is crewUnread)", async () => {
    const s = await setup();
    const request = await catalog(s, ME.subject, "card");
    const report = await sync(s, ME.subject, s.fx.baseId, "bsc");
    await s.t.run(async (ctx) => {
      await ctx.db.patch(request, { lastMessageFrom: "collector" });
      await ctx.db.patch(report, { lastMessageFrom: "collector" });
    });
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requests).toHaveLength(1);
    expect(out.reports).toHaveLength(1);
    expect(out.requests[0]).not.toHaveProperty("lastMessageFrom");
    expect(out.reports[0]).not.toHaveProperty("lastMessageFrom");
  });

  test("a report row carries failed only when the report names a failed sync", async () => {
    const s = await setup();
    const plain = await sync(s, ME.subject, s.fx.baseId, "bsc");
    const failed = await sync(s, ME.subject, s.fx.goldId, "bsc", { failure: "Login expired." });
    const out = await s.admin.query(api.crewDesk.waiting, {});
    const byId = new Map(out.reports.map((r) => [r._id, r]));
    expect(byId.get(failed)?.failed).toBe(true);
    expect(byId.get(plain)).not.toHaveProperty("failed");
  });

  test(`an unread report is reached through the unread scan of ${CREW_DESK_REPORT_SCAN}: the ${CREW_DESK_REPORT_SCAN}th is, the ${CREW_DESK_REPORT_SCAN + 1}th is not`, async () => {
    const s = await setup();
    const sets = [s.fx.baseId, s.fx.futureStarsId, s.fx.goldId, s.fx.setId, s.fx.year1986Id];
    // More groups than the list draws, each with a plain report; the last group's oldest report is read.
    const groups: Array<[Id<"selectorOptions">, Platform]> = sets.flatMap((v) => (["bsc", "ebay"] as const).map((p) => [v, p] as [Id<"selectorOptions">, Platform]));
    expect(groups.length).toBeGreaterThan(CREW_DESK_WAITING + 1);
    const plain: Id<"requests">[] = [];
    for (const [v, p] of groups) plain.push(await sync(s, ME.subject, v, p));
    const lastGroup = groups[groups.length - 1];
    // Unread catalog requests older than the unread report fill the scan.
    for (let i = 0; i < CREW_DESK_REPORT_SCAN - 1; i++) await catalog(s, THEM.subject, i % 2 === 0 ? "card" : "set", { crewUnread: true });
    const lastUnread = await sync(s, THEM.subject, lastGroup[0], lastGroup[1], { crewUnread: true });

    // The unread report is the 100th unread row: read, so its group is drawn, showing it.
    let out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.reports.map((r) => r._id)).toContain(lastUnread);
    expect(out.reports.find((r) => r._id === lastUnread)?.crewUnread).toBe(true);

    // One more unread, older, pushes it to the 101st: past the scan, its group is not drawn.
    await s.t.run(async (ctx) => {
      await ctx.db.insert("requests", {
        ...common(THEM.subject, "late", { crewUnread: true }),
        activityAt: 1,
        kind: "card",
        subject: {},
        detail: {},
      });
    });
    out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.reports.map((r) => r._id)).not.toContain(lastUnread);
    expect(out.reports).toHaveLength(CREW_DESK_WAITING);
    expect(out.reports.map((r) => r._id)).toEqual(plain.slice(0, CREW_DESK_WAITING));
  });
});

describe("crewDesk: stock photo suggestions (NEO-381)", () => {
  /** An open (or closed) photo suggestion on the fixture's Gooden #1, written straight in like the other asks. */
  function photo(s: S, ownerId: string, over: { closed?: boolean } = {}) {
    return s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ...common(ownerId, `${ownerId} photo`),
        ...(over.closed ? { state: "closed" as const, resolution: "declined" as const, closedAt: tick } : {}),
        kind: "photo",
        subject: { cardId: s.fx.gooden1 },
        detail: { sides: ["front"] },
      }),
    );
  }

  test("an open photo suggestion is one of the collector's open requests, with kind photo", async () => {
    const s = await setup();
    const id = await photo(s, ME.subject);
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requests).toEqual([expect.objectContaining({ _id: id, kind: "photo", label: `${ME.subject} photo` })]);
    expect(out.requestsTotal).toBe(1);
  });

  test("another collector's photo suggestion and a closed one are not the collector's open requests", async () => {
    const s = await setup();
    await photo(s, THEM.subject);
    await photo(s, ME.subject, { closed: true });
    const out = await s.me.query(api.crewDesk.mine, {});
    expect(out.requests).toEqual([]);
    expect(out.requestsTotal).toBe(0);
  });

  test("an open photo suggestion waits for the admin with kind photo, beside card and set requests", async () => {
    const s = await setup();
    const card = await catalog(s, ME.subject, "card");
    const id = await photo(s, THEM.subject);
    await photo(s, THEM.subject, { closed: true });
    const out = await s.admin.query(api.crewDesk.waiting, {});
    expect(out.requests.map((r) => [r._id, r.kind])).toEqual([
      [card, "card"],
      [id, "photo"],
    ]);
    expect(out.requestsMore).toBe(false);
  });
});
