/**
 * NEO-773 (existing text is never rewritten) — a description the builder wrote
 * BEFORE the physical-feature lines and the Notes block, on a card that now
 * carries a non-default thickness or a note, is still the builder's own. The
 * next fact change rebuilds it with the new lines; hand-typed text is kept.
 * Pure forms: `features/generateListing.describedFeatures.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { listingInputsForStoredCard, newStoredCardReadCache } from "./storedCardTitle";
import { generateListingDescription, preNeo773Inputs } from "./features/generateListing";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_preneo773_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
type CardId = Id<"cardChecklist">;
const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});
const admin = (t: T) => t.withIdentity(ADMIN);
const cardOf = (t: T, id: CardId) => t.run((ctx) => ctx.db.get(id));

const TYPED = "Typed by hand.";

/** Cards with a player, the given extras, and a description as main wrote it. */
async function setup(t: T, extras: Record<string, unknown>[]) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const bo = await addPlayer(ctx, w, "Bo Jackson");
    const ids: CardId[] = [];
    let n = 0;
    for (const extra of extras) {
      n++;
      const id = await printCard(ctx, w, {
        number: String(n),
        extra: { playerIds: [bo], playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }], ...extra },
      });
      const stored = (await ctx.db.get(id))!;
      const { inputs } = await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache());
      await ctx.db.patch(id, { listingDescription: generateListingDescription(preNeo773Inputs(inputs)) });
      ids.push(id);
    }
    return ids;
  });
}

describe("the pre-NEO-773 text on a thick card", () => {
  test("is written without the thickness line, then a feature edit rebuilds it with the line", async () => {
    const t = newT();
    const [id] = await setup(t, [{ features: { cardThickness: "35" } }]);
    expect((await cardOf(t, id))!.listingDescription).not.toContain("Card thickness");

    await admin(t).mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: id,
      key: "cardSize",
      value: "Mini",
    });

    const after = (await cardOf(t, id))!.listingDescription!;
    expect(after).toContain("Card thickness: 35pt.");
    expect(after).toContain("Card size: Mini.");
  });

  test("a hand-typed description on the same card stays as typed", async () => {
    const t = newT();
    const [id] = await setup(t, [{ features: { cardThickness: "35" } }]);
    await t.run((ctx) => ctx.db.patch(id, { listingDescription: TYPED }));

    await admin(t).mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: id,
      key: "cardSize",
      value: "Mini",
    });

    expect((await cardOf(t, id))!.listingDescription).toBe(TYPED);
  });

  test("a language edit rebuilds it with the language and the thickness lines", async () => {
    const t = newT();
    const [id] = await setup(t, [{ features: { cardThickness: "130" } }]);
    await admin(t).mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: id,
      key: "language",
      value: "Spanish",
    });
    const after = (await cardOf(t, id))!.listingDescription!;
    expect(after).toContain("Card thickness: 130pt.");
    expect(after).toContain("Language: Spanish.");
  });
});

describe("the pre-NEO-773 text on a card with notes", () => {
  test("a notes edit rebuilds it with the Notes block", async () => {
    const t = newT();
    const [id] = await setup(t, [{ notes: "Corner ding" }]);
    expect((await cardOf(t, id))!.listingDescription).not.toContain("Notes:");

    await admin(t).mutation(api.selectorOptions.updateCard, { id, notes: "Corner ding, light crease" });

    expect((await cardOf(t, id))!.listingDescription!.endsWith("\nNotes:\nCorner ding, light crease")).toBe(true);
  });

  test("a notes clear takes the block out of the rebuilt text", async () => {
    const t = newT();
    const [id] = await setup(t, [{ notes: "Corner ding" }]);
    await admin(t).mutation(api.selectorOptions.updateCard, { id, notes: "" });
    const after = (await cardOf(t, id))!;
    expect(after.notes).toBeUndefined();
    expect(after.listingDescription).not.toContain("Notes:");
    expect(after.listingDescription).not.toContain("Corner ding");
  });

  test("another fact change rebuilds it and the note arrives", async () => {
    const t = newT();
    const [id] = await setup(t, [{ notes: "Corner ding\nSecond line" }]);
    await admin(t).mutation(api.selectorOptions.updateCard, { id, printRun: 99 });
    const after = (await cardOf(t, id))!.listingDescription!;
    expect(after).toContain("Serial numbered to 99 (/99).");
    expect(after.endsWith("\nNotes:\nCorner ding\nSecond line")).toBe(true);
  });

  test("a hand-typed description is kept through a notes edit", async () => {
    const t = newT();
    const [id] = await setup(t, [{ notes: "Corner ding" }]);
    await t.run((ctx) => ctx.db.patch(id, { listingDescription: TYPED }));
    await admin(t).mutation(api.selectorOptions.updateCard, { id, notes: "New note" });
    expect((await cardOf(t, id))!.listingDescription).toBe(TYPED);
  });
});
