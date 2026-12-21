/**
 * NEO-743 (existing text is never rewritten) — a card stored BEFORE the
 * card-type chips, with "TC" in its title and "Attribute: TC." in its
 * description, is still the builder's own text. Every automatic refresh
 * (a player link, a team removal, a vocabulary save on another chip) rebuilds
 * it; a genuinely hand-edited title or description is left alone. NEO-915: the
 * rebuilt title says TC as the chip of the Team Card tag (every chip is in the
 * title), the description as its name.
 *
 * Pure forms are pinned in `features/preNeo743.forms.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { listingInputsForStoredCard, newStoredCardReadCache } from "./storedCardTitle";
import {
  assessListingTitle,
  generateListingDescription,
  preNeo743Inputs,
} from "./features/generateListing";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_preneo743_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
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
const card = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

const TYPED_DESCRIPTION = "Typed by hand.";

/**
 * Cards carrying a Team Card chip and a chip the vocabulary has no row for,
 * their text stamped as main wrote it (every chip in the title, "Attribute:
 * TOKEN." for each). `bare` has no player yet; `handEdited` has typed text.
 */
async function setup(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const bo = await addPlayer(ctx, w, "Bo Jackson");
    const mk = (n: string, withPlayer: boolean) =>
      printCard(ctx, w, {
        number: n,
        extra: {
          ...(withPlayer ? { playerIds: [bo], playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }] } : {}),
          teamOnCardIds: [w.padres],
          attributes: ["TC", "XYZ"],
        },
      });
    const generated = await mk("1", true);
    const bare = await mk("2", false);
    const handEdited = await mk("3", true);
    const stamp = async (id: Id<"cardChecklist">) => {
      const stored = (await ctx.db.get(id))!;
      const { inputs } = await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache());
      const pre = preNeo743Inputs(inputs);
      await ctx.db.patch(id, {
        listingTitle: assessListingTitle(pre).title,
        listingDescription: generateListingDescription(pre),
      });
    };
    for (const id of [generated, bare, handEdited]) await stamp(id);
    const hand = (await ctx.db.get(handEdited))!;
    await ctx.db.patch(handEdited, {
      listingTitle: `${hand.listingTitle} nice`,
      listingDescription: TYPED_DESCRIPTION,
    });
    return { w, bo, generated, bare, handEdited };
  });
}

describe("the stamped text is what main wrote", () => {
  test("TC sits in the title and has its own Attribute line", async () => {
    const t = newT();
    const s = await setup(t);
    const c = (await card(t, s.generated))!;
    expect(c.listingTitle).toMatch(/ TC XYZ$/);
    expect(c.listingDescription).toContain("Attribute: TC.\nAttribute: XYZ.");
  });
});

describe("a team removal refreshes it", () => {
  test("the title says the Team Card chip and the description names it, with no Padres", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.selectorOptions.updateCard, { id: s.generated, teamNone: true });
    const after = (await card(t, s.generated))!;
    expect(after.listingTitle).not.toContain("Padres");
    expect(after.listingTitle).toMatch(/\bTC XYZ$/);
    expect(after.listingDescription).toContain("Team Card (TC).");
    expect(after.listingDescription).not.toContain("Attribute: TC.");
    expect(after.listingDescription).not.toContain("Padres");
  });

  test("a hand-edited title and description are kept", async () => {
    const t = newT();
    const s = await setup(t);
    const before = (await card(t, s.handEdited))!;
    await admin(t).mutation(api.selectorOptions.updateCard, { id: s.handEdited, teamNone: true });
    const after = (await card(t, s.handEdited))!;
    expect(after.listingTitle).toBe(before.listingTitle);
    expect(after.listingDescription).toBe(TYPED_DESCRIPTION);
  });
});

describe("a player link refreshes it", () => {
  test("the player joins the title; the chip text is today's: TC is the chip of its tag", async () => {
    const t = newT();
    const s = await setup(t);
    const before = (await card(t, s.bare))!;
    expect(before.listingTitle).not.toContain("Bo Jackson");
    const out = await admin(t).mutation(api.cardPlayersBulk.addPlayerToVariant, {
      variantId: s.w.base,
      playerId: s.bo,
      cursor: null,
    });
    expect(out.titlesKept).toBe(0);
    const after = (await card(t, s.bare))!;
    expect(after.listingTitle).toContain("Bo Jackson");
    expect(after.listingTitle).toMatch(/\bTC XYZ$/);
    expect(after.listingDescription).toContain("Team Card (TC).");
    expect(after.listingDescription).not.toContain("Attribute: TC.");
  });
});

describe("a vocabulary save on the unknown chip retitles it", () => {
  test("the generated card follows; a hand-edited one stays as typed", async () => {
    const t = newT();
    const s = await setup(t);
    const was = (await card(t, s.handEdited))!;
    await admin(t).mutation(api.attributeTags.save, {
      token: "xyz",
      name: "Cross Zone",
      cardId: s.bare,
    });
    await drainScheduled(t);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingTitle).not.toContain("XYZ");
    expect(generated.listingTitle).toMatch(/\bTC$/);
    expect(generated.listingDescription).toContain("Team Card (TC).");
    expect(generated.listingDescription).toContain("Cross Zone (XYZ).");
    const hand = (await card(t, s.handEdited))!;
    expect(hand.listingTitle).toBe(was.listingTitle);
    expect(hand.listingDescription).toBe(TYPED_DESCRIPTION);
  });
});
