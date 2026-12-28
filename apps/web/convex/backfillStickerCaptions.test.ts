/**
 * NEO-831 — `backfillStickerCaptions`: dry run by default, both arms required,
 * counts by level, and nothing on the card but `stickerCaption` (never
 * `lastUpdated`, the title or the outbox). It fills a card with no caption and,
 * since NEO-1056, rebuilds one the generator made under the old drop order, or
 * under either order before the card had its print run; any other stored
 * caption is kept.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc } from "./_generated/dataModel";
import { CONFIRM_TOKEN, ENV_FLAG, planCaption } from "./backfillStickerCaptions";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { stickerCaptionBeforeNeo1056, stickerCaptionResult } from "./lib/stickerCaption";
import {
  captionWordsForStoredCard,
  listingInputsForStoredCard,
  newStoredCardReadCache,
} from "./storedCardTitle";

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
    expect(result.counts.kept).toBe(1);
    expect(result.counts.current).toBe(0);
    expect(result.counts.rebuilt).toBe(0);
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

  test.each([
    ["the action with no confirm", (t: T) => t.action(internal.backfillStickerCaptions.run, {})],
    [
      "the page mutation with no confirm",
      (t: T) => t.mutation(internal.backfillStickerCaptions.backfillStickerCaptionsPage, { cursor: null }),
    ],
    [
      "the page mutation with a wrong confirm",
      (t: T) =>
        t.mutation(internal.backfillStickerCaptions.backfillStickerCaptionsPage, {
          cursor: null,
          confirm: "backfill",
        }),
    ],
  ])("an armed deployment still writes nothing: %s", async (_door, call) => {
    const { t, fx } = await setup();
    // An old-order caption, which an armed run would rebuild.
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.futureStar, { stickerCaption: "Future Star Gooden" });
    });
    vi.stubEnv(ENV_FLAG, "1");
    const before = await allCards(t);

    const result = await call(t);

    expect(result.armed).toBe(false);
    expect(result.counts.rebuilt).toBe(1);
    expect(await allCards(t)).toEqual(before);
  });
});

describe("an armed run", () => {
  test("fills the cards with none, keeps a hand-written caption, and a second run writes nothing", async () => {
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
    expect(second.counts.rebuilt).toBe(0);
    expect(second.counts.kept).toBe(1);
    expect(second.counts.current).toBe(after.length - 1 - second.counts.empty);
    expect(second.samples).toEqual([]);
    expect(await allCards(t)).toEqual(after);
  });

  test("rebuilds an old-order caption, leaves a current one and a hand edit, and is idempotent", async () => {
    const { t, fx } = await setup();
    // futureStar and gold1 are cards the two drop orders caption differently.
    const read = (id: Card["_id"]) =>
      t.run(async (ctx) => {
        const card = (await ctx.db.get(id))!;
        const cache = newStoredCardReadCache();
        const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
        const words = await captionWordsForStoredCard(ctx, card, cache);
        return { old: stickerCaptionBeforeNeo1056(inputs, words), next: stickerCaptionResult(inputs, words).caption };
      });
    const stale = await read(fx.futureStar);
    expect(stale).toEqual({ old: "Future Star Gooden", next: "Future Star FS-1" });
    const gold = await read(fx.gold1);
    expect(gold).toEqual({ old: "Gold Refractor /50", next: "Gold Refractor 1 /50" });
    // The hand edit is one character off the old-order caption: still the operator's.
    const typed = `${gold.old}!`;
    const current = (await read(fx.strawberry2)).next;
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.futureStar, { stickerCaption: stale.old });
      await ctx.db.patch(fx.gold1, { stickerCaption: typed });
      await ctx.db.patch(fx.strawberry2, { stickerCaption: current });
    });
    const before = await allCards(t);

    const dry = await t.action(internal.backfillStickerCaptions.run, {});
    expect(dry.counts).toMatchObject({ rebuilt: 1, current: 1, kept: 1, filled: before.length - 3 });
    expect(dry.counts.clean + dry.counts.blue + dry.counts.pink).toBe(dry.counts.filled + 1);
    expect(dry.samples).toContainEqual(
      expect.objectContaining({ cardId: fx.futureStar, oldCaption: stale.old, caption: stale.next }),
    );
    expect(await allCards(t)).toEqual(before);

    vi.stubEnv(ENV_FLAG, "1");
    const first = await t.action(internal.backfillStickerCaptions.run, { confirm: CONFIRM_TOKEN });
    expect(first.counts).toEqual(dry.counts);
    const after = await allCards(t);
    const captionOf = (id: Card["_id"]) => after.find((c) => c._id === id)!.stickerCaption;
    expect(captionOf(fx.futureStar)).toBe(stale.next);
    expect(captionOf(fx.gold1)).toBe(typed);
    expect(captionOf(fx.strawberry2)).toBe(current);
    for (const card of after) {
      expect(untouched(card), card.cardNumber).toEqual(untouched(before.find((b) => b._id === card._id)!));
    }

    const second = await t.action(internal.backfillStickerCaptions.run, { confirm: CONFIRM_TOKEN });
    expect(second.counts).toMatchObject({ filled: 0, rebuilt: 0, kept: 1, current: after.length - 1 });
    expect(second.samples).toEqual([]);
    expect(await allCards(t)).toEqual(after);
  });

  // A print run typed in the card drawer doesn't rebuild the stored caption.
  test("rebuilds a caption either rule made before the card had its print run", async () => {
    const { t, fx } = await setup();
    const made = await t.run(async (ctx) => {
      const card = (await ctx.db.get(fx.gold1))!;
      const cache = newStoredCardReadCache();
      const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
      const words = await captionWordsForStoredCard(ctx, card, cache);
      const noRun = { ...inputs, printRun: undefined };
      return {
        today: stickerCaptionResult(inputs, words).caption,
        noRun: stickerCaptionResult(noRun, words).caption,
        oldNoRun: stickerCaptionBeforeNeo1056(noRun, words),
      };
    });
    const planned = (stored: string) =>
      t.run(async (ctx) => {
        await ctx.db.patch(fx.gold1, { stickerCaption: stored });
        return planCaption(ctx, (await ctx.db.get(fx.gold1))!, newStoredCardReadCache());
      });
    for (const stored of [made.noRun, made.oldNoRun]) {
      expect(stored).not.toContain("/50");
      expect(await planned(stored), stored).toMatchObject({ action: "rebuilt", was: stored, next: made.today });
    }
    expect(await planned(`${made.noRun}!`)).toMatchObject({ action: "kept", next: `${made.noRun}!` });
  });

  test("a card the generator has no piece for counts as empty and gets no caption", async () => {
    const { t, fx } = await setup();
    // A row with no year, set or variant above it, and a card with no number or player.
    const bare = await t.run(async (ctx) => {
      const row = (await ctx.db.get(fx.sportId))!;
      const { _id, _creationTime, ...fields } = row;
      const rowId = await ctx.db.insert("selectorOptions", { ...fields, value: "Bare", children: [] });
      const seeded = (await ctx.db.get(fx.gold1))!;
      return await ctx.db.insert("cardChecklist", {
        selectorOptionId: rowId,
        cardNumber: "NNO",
        cardName: "",
        listingTitle: "",
        sportId: fx.sportId,
        platformData: {},
        sortOrder: 0,
        lastUpdated: seeded.lastUpdated,
      });
    });
    vi.stubEnv(ENV_FLAG, "1");

    const result = await t.action(internal.backfillStickerCaptions.run, { confirm: CONFIRM_TOKEN });

    expect(result.counts.empty).toBe(1);
    const card = (await t.run((ctx) => ctx.db.get(bare)))!;
    expect(card.stickerCaption).toBeUndefined();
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
