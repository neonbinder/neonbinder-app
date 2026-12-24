/**
 * NEO-787 — named usage events for the PostHog daily-usage dashboard
 * (`convex/usageEvents.ts`): the helper's gates, `cardAddedEvents`, and the
 * public `record` mutation.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import {
  cardAddedEvents,
  copyVersionChangedEvent,
  intakeCheckStoppedEvent,
  intakeVersionActedEvent,
  intakeVersionShownEvent,
  recordUsageEvent,
} from "./usageEvents";
import { scheduledUsageEvents, usageEventEnvOff, usageEventEnvOn } from "../lib/testing/usage-events";

vi.mock("posthog-node", () => ({
  PostHog: class {
    capture() {}
    async shutdown() {}
  },
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const USER = { subject: "user_usage_001" };
const ADMIN = { subject: "user_admin_001", role: "admin" };

beforeEach(() => {
  // Scheduled captures stay queued so the test can read them.
  vi.useFakeTimers();
  usageEventEnvOn();
  process.env.CONVEX_CLOUD_URL = "https://happy-otter-123.convex.cloud";
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  usageEventEnvOff();
  delete process.env.CONVEX_CLOUD_URL;
  vi.restoreAllMocks();
});

describe("recordUsageEvent", () => {
  test("schedules one capture with the distinctId, deployment and is_admin from the role", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(ADMIN).run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "spine_printed", props: { labels: 3 } });
    });
    await t.withIdentity(USER).run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "label_printed", props: { kind: "address" } });
    });
    const sent = await scheduledUsageEvents(t);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      distinctId: ADMIN.subject,
      event: "spine_printed",
      properties: { labels: 3 },
      set: { is_admin: true },
    });
    expect(sent[0].properties.deployment).toBe("happy-otter-123");
    expect(sent[1].set).toEqual({ is_admin: false });
  });

  test("superadmin counts as an admin", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity({ subject: "user_s", role: "superadmin" }).run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "sign_up" });
    });
    expect((await scheduledUsageEvents(t))[0].set).toEqual({ is_admin: true });
  });

  test("a background caller names the owner and sends no $set", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "listing_sent", distinctId: "owner_1", props: { platform: "ebay" } });
    });
    const [e] = await scheduledUsageEvents(t);
    expect(e.distinctId).toBe("owner_1");
    expect(e.set).toBeUndefined();
  });

  test("an event with no identity and no distinctId sends nothing", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "sign_up" });
    });
    expect(await scheduledUsageEvents(t)).toHaveLength(0);
  });

  test("sends nothing when TESTING_RESET_SECRET is set or POSTHOG_API_KEY is unset", async () => {
    const t = convexTest(schema, modules);
    process.env.TESTING_RESET_SECRET = "x";
    await t.withIdentity(USER).run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "sign_up" });
    });
    delete process.env.TESTING_RESET_SECRET;
    delete process.env.POSTHOG_API_KEY;
    await t.withIdentity(USER).run(async (ctx) => {
      await recordUsageEvent(ctx, { event: "sign_up" });
    });
    expect(await scheduledUsageEvents(t)).toHaveLength(0);
  });

  test("never throws, even when the scheduler does", async () => {
    const ctx = {
      auth: { getUserIdentity: async () => ({ subject: "u" }) },
      scheduler: {
        runAfter: async () => {
          throw new Error("boom");
        },
      },
    };
    await expect(
      recordUsageEvent(ctx as unknown as Parameters<typeof recordUsageEvent>[0], { event: "sign_up" }),
    ).resolves.toBeUndefined();
  });
});

describe("cardAddedEvents", () => {
  test("a net-zero or lowering change sends nothing", async () => {
    const t = convexTest(schema, modules);
    const box = await t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", {
        ownerId: "o1",
        kind: "box",
        name: "B", lastUpdated: 0,
      } as never),
    );
    await t.run(async (ctx) => {
      await cardAddedEvents(
        ctx,
        "o1",
        [{ before: { homeId: box, quantity: 3 }, after: { homeId: box, quantity: 1 } }],
        "box_quantity",
      );
    });
    expect(await scheduledUsageEvents(t)).toHaveLength(0);
  });

  test("one event per side with the summed copies", async () => {
    const t = convexTest(schema, modules);
    const { box, binder } = await t.run(async (ctx) => ({
      box: await ctx.db.insert("collectionContainers", { ownerId: "o1", kind: "box", name: "B", lastUpdated: 0 } as never),
      binder: await ctx.db.insert("collectionContainers", { ownerId: "o1", kind: "binder", name: "N", lastUpdated: 0 } as never),
    }));
    await t.run(async (ctx) => {
      await cardAddedEvents(
        ctx,
        "o1",
        [
          { before: null, after: { homeId: binder, quantity: 1 } },
          { before: null, after: { homeId: binder, quantity: 2 } },
          { before: null, after: { homeId: box, quantity: 4 } },
        ],
        "pasted_range",
      );
    });
    const sent = await scheduledUsageEvents(t, "card_added");
    expect(sent.map((e) => e.properties)).toEqual([
      expect.objectContaining({ copies: 3, side: "collection", source: "pasted_range" }),
      expect.objectContaining({ copies: 4, side: "inventory", source: "pasted_range" }),
    ]);
  });
});

describe("record (browser-only events)", () => {
  test("refuses a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.usageEvents.record, { event: "sign_up" })).rejects.toThrow();
  });

  test("refuses an event it does not know", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(USER).mutation(api.usageEvents.record, { event: "card_added" as never }),
    ).rejects.toThrow();
  });

  test("sends the three client events with their small properties", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(USER);
    await me.mutation(api.usageEvents.record, { event: "sign_up" });
    await me.mutation(api.usageEvents.record, { event: "spine_printed", labels: 5 });
    await me.mutation(api.usageEvents.record, { event: "label_printed", kind: "blackout" });
    const sent = await scheduledUsageEvents(t);
    expect(sent.map((e) => e.event)).toEqual(["sign_up", "spine_printed", "label_printed"]);
    expect(sent[1].properties.labels).toBe(5);
    expect(sent[2].properties.kind).toBe("blackout");
  });

  test("refuses a labels count outside 1 to 200", async () => {
    const t = convexTest(schema, modules).withIdentity(USER);
    for (const labels of [0, 201, 1.5]) {
      await expect(t.mutation(api.usageEvents.record, { event: "spine_printed", labels })).rejects.toThrow();
    }
  });
});

describe("NEO-939 wide pick events", () => {
  test("carry feature words and counts only, for the owner named", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await intakeVersionShownEvent(ctx, "owner_1", {
        band: "likelyBase",
        decidedBy: "haiku",
        pickLevel: "setName",
        references: 3,
      });
      await intakeVersionShownEvent(ctx, "owner_1", {
        band: "checkThis",
        decidedBy: null,
        pickLevel: "any",
        references: 0,
      });
      await intakeVersionActedEvent(ctx, "owner_1", { action: "set_aside", band: "matched", cards: 4 });
      await intakeCheckStoppedEvent(ctx, "owner_1", { outcome: "capped", cards: 2 });
      await copyVersionChangedEvent(ctx, "owner_1");
    });
    const sent = await scheduledUsageEvents(t);
    expect(sent.map((e) => e.distinctId)).toEqual(Array(5).fill("owner_1"));
    const props = sent.map((e) => {
      const { deployment: _deployment, ...rest } = e.properties;
      return [e.event, rest];
    });
    expect(props).toEqual([
      ["intake_version_shown", { band: "likelyBase", decided_by: "haiku", pick_level: "setName", references: 3 }],
      ["intake_version_shown", { band: "checkThis", decided_by: "none", pick_level: "any", references: 0 }],
      ["intake_version_acted", { action: "set_aside", band: "matched", cards: 4 }],
      ["intake_check_stopped", { outcome: "capped", cards: 2 }],
      ["copy_version_changed", {}],
    ]);
  });

  test("nothing is sent for no cards", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await intakeVersionActedEvent(ctx, "owner_1", { action: "kept", band: "matched", cards: 0 });
      await intakeCheckStoppedEvent(ctx, "owner_1", { outcome: "failed", cards: 0 });
    });
    expect(await scheduledUsageEvents(t)).toEqual([]);
  });
});
