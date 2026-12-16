/**
 * NEO-815 audit (N3) — `ensureBoxSections({ rebuild: true })` is the desk's repair, and it throws the rows away. While
 * a build is alive (its last step under `BOX_SECTION_STUCK_MS` old) it does nothing: a second repair would only take
 * the running chain's token and start it over.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { BOX_SECTION_STUCK_MS } from "./collectionBoxSections";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { expectSectionsMatchRecount } from "./collectionBoxSections.test-helpers";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_livebuild_me" };
const zero = { lines: 0, copies: 0 };
const building = (token: string, lastTime: number) => ({
  state: "building" as const,
  token,
  phase: "walk" as const,
  slot: 0,
  time: 0,
  lastTime,
  rows: [zero, zero, zero, zero, zero],
  unplaced: zero,
  version: 5,
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const boxId = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
  await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: boxId, slot: 1 } as never });
  await me.mutation(api.collection.addLineItem, { cardId: fx.strawberry2, details: { quantity: 1, homeId: boxId, slot: 2 } as never });
  const sections = () => t.run(async (ctx) => (await ctx.db.get(boxId))?.sections);
  const scheduled = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length);
  return { t, me, boxId, sections, scheduled };
}

describe("ensureBoxSections({ rebuild: true }) while a build is alive", () => {
  test("a build whose last step is recent keeps its token, its rows and the scheduler", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => ctx.db.patch(s.boxId, { sections: building("live-token", Date.now() - 1000) }));
    const rows = await s.t.run(async (ctx) => await ctx.db.query("collectionBoxSections").collect());
    expect(rows.length).toBeGreaterThan(0);
    const before = await s.sections();
    const scheduledBefore = await s.scheduled();

    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxId, rebuild: true });

    expect(await s.sections()).toEqual(before);
    expect(await s.scheduled()).toBe(scheduledBefore);
    expect(await s.t.run(async (ctx) => await ctx.db.query("collectionBoxSections").collect())).toEqual(rows);
  });

  test("a build gone quiet, a built box and an unbuilt box are all rebuilt (the repair still works)", async () => {
    const s = await setup();
    // Dead: its last step is older than the limit.
    await s.t.run(async (ctx) => ctx.db.patch(s.boxId, { sections: building("dead-token", Date.now() - BOX_SECTION_STUCK_MS - 1000) }));
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxId, rebuild: true });
    expect(await s.sections()).not.toMatchObject({ token: "dead-token" });
    await drainScheduled(s.t);
    expect(await s.sections()).toMatchObject({ state: "built" });
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxId });

    // Built: thrown away and counted again, with a new version.
    const built = await s.sections();
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxId, rebuild: true });
    await drainScheduled(s.t);
    const rebuilt = await s.sections();
    expect(rebuilt).toMatchObject({ state: "built" });
    expect(rebuilt!.version).toBeGreaterThan(built!.version);

    // Absent.
    await s.t.run(async (ctx) => ctx.db.patch(s.boxId, { sections: undefined }));
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxId, rebuild: true });
    await drainScheduled(s.t);
    expect(await s.sections()).toMatchObject({ state: "built" });
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxId });
  });
});
