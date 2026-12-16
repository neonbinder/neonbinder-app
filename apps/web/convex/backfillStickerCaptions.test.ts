/**
 * NEO-831 — `backfillStickerCaptions`: fill-only, dry run by default, both
 * arms required, counts by level, and nothing on the card but `stickerCaption`
 * (never `lastUpdated`, the title or the outbox).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc } from "./_generated/dataModel";
import { CONFIRM_TOKEN, ENV_FLAG } from "./backfillStickerCaptions";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Card = Doc<"cardChecklist">;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  // One card already carrying a hand-written caption.
  await t.run(async (ctx) => {
    await ctx.db.patch(fx.gold1, { stickerCaption: "Kept by hand" });
  });
  return { t, fx };
}

const allCards = (t: T) => t.run((ctx) => ctx.db.query("cardChecklist").collect());
const untouched = (c: Card) => ({
  listingTitle: c.listingTitle,
  listingDescription: c.listingDescription,
  lastUpdated: c.lastUpdated,
});

describe("arming", () => {
  test("a dry run is the default: it counts by level and writes nothing", async () => {
    const { t } = await setup();
    const before = await allCards(t);
    const result = await t.action(internal.backfillStickerCaptions.run, {});
    expect(result.armed).toBe(false);
    expect(result.message).toMatch(/^Dry run/);
    expect(result.counts.scanned).toBe(before.length);
    expect(result.counts.unchanged).toBe(1);
    expect(result.counts.filled).toBe(before.length - 1 - result.counts.empty);
    expect(result.counts.clean + result.counts.blue + result.counts.pink).toBe(result.counts.filled);
    expect(await allCards(t)).toEqual(before);
  });

  test("confirm on an unarmed deployment is refused and writes nothing", async () => {
    const { t } = await setup();
    const before = await allCards(t);
    const result = await t.action(internal.backfillStickerCaptions.run, { confirm: CONFIRM_TOKEN });
    expect(result.armed).toBe(false);
    expect(result.message).toContain("Refused");
    expect(result.message).toContain(ENV_FLAG);
    expect(await allCards(t)).toEqual(before);
  });

  test("the page mutation re-checks both arms itself", async () => {
    const { t } = await setup();
    const before = await allCards(t);
    const page = await t.mutation(internal.backfillStickerCaptions.backfillStickerCaptionsPage, {
      cursor: null,
      confirm: CONFIRM_TOKEN,
    });
    expect(page.armed).toBe(false);
    expect(await allCards(t)).toEqual(before);
  });
});

describe("an armed run", () => {
  test("fills only the cards with none, touches nothing else, and a second run writes nothing", async () => {
    const { t, fx } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const before = await allCards(t);
    const outboxBefore = await t.run((ctx) => ctx.db.query("listingOutbox").collect());

    const first = await t.action(internal.backfillStickerCaptions.run, { confirm: CONFIRM_TOKEN });
    expect(first.armed).toBe(true);
    expect(first.message).toMatch(/^Applied/);
    const after = await allCards(t);
    for (const card of after) {
      const was = before.find((b) => b._id === card._id)!;
      expect(untouched(card), card.cardNumber).toEqual(untouched(was));
      if (card._id === fx.gold1) expect(card.stickerCaption).toBe("Kept by hand");
      else expect(card.stickerCaption, card.cardNumber).toBeTruthy();
    }
    expect(await t.run((ctx) => ctx.db.query("listingOutbox").collect())).toEqual(outboxBefore);

    const second = await t.action(internal.backfillStickerCaptions.run, { confirm: CONFIRM_TOKEN });
    expect(second.counts.filled).toBe(0);
    expect(second.counts.unchanged).toBe(after.length - second.counts.empty);
    expect(second.samples).toEqual([]);
    expect(await allCards(t)).toEqual(after);
  });

  test("pages sum to the same totals and resume from the cursor", async () => {
    const { t } = await setup();
    vi.stubEnv(ENV_FLAG, "1");
    const total = (await allCards(t)).length;
    const first = await t.action(internal.backfillStickerCaptions.run, {
      confirm: CONFIRM_TOKEN,
      numItems: 2,
      maxPages: 1,
    });
    expect(first.isDone).toBe(false);
    expect(first.continueCursor).toBeDefined();
    const rest = await t.action(internal.backfillStickerCaptions.run, {
      confirm: CONFIRM_TOKEN,
      numItems: 2,
      cursor: first.continueCursor,
    });
    expect(rest.isDone).toBe(true);
    expect(first.counts.scanned + rest.counts.scanned).toBe(total);
  });

  test("the log line carries counts only, never card text", async () => {
    const { t } = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await t.action(internal.backfillStickerCaptions.run, {});
    const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("backfill_sticker_captions"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/Gooden|Strawberry|Topps/);
  });
});
