/**
 * NEO-915 (existing text is never rewritten by the deploy) — a card whose text
 * production wrote before a tag had a chip is still the builder's own, so an
 * edit of the tag on the Tags page still retitles it, and a hand-edited card is
 * still left alone.
 *
 * The stamped texts below are NOT retyped from the new builder: they are what
 * origin/main's real generator wrote for these three cards (run from a bundle
 * of main's source on the cards' own inputs, as
 * `features/generateListing.preNeo915.test.ts` does for its fixture):
 *
 *   LL     title "... Padres Baseball"     (a card-type chip is out of the title)
 *          description "League Leaders (LL)."
 *   HC     title "... Padres Baseball HC"  (a staff code was unknown: the raw token)
 *          description "Attribute: HC."
 *   LL+HC  both of the above together
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_prenneo915_admin", role: "admin" };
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

/** The texts below are for card #1; the others differ in the number only. */
const asCard = (n: string, text: { title: string; description: string }) => ({
  title: text.title.replace("#1", `#${n}`),
  description: text.description.replace("#1.", `#${n}.`),
});

const HEAD = "Chrome card of Bo Jackson, #1.";
const TAIL = "Team: San Diego Padres.\nSport: Baseball.";
/** What origin/main wrote, by the card's chips. */
const PRODUCTION = {
  LL: {
    title: "Chrome Base Bo Jackson #1 San Diego Padres Baseball",
    description: `${HEAD}\nLeague Leaders (LL).\n${TAIL}`,
  },
  HC: {
    title: "Chrome Base Bo Jackson #1 San Diego Padres Baseball HC",
    description: `${HEAD}\nAttribute: HC.\n${TAIL}`,
  },
  "LL+HC": {
    title: "Chrome Base Bo Jackson #1 San Diego Padres Baseball HC",
    description: `${HEAD}\nLeague Leaders (LL).\nAttribute: HC.\n${TAIL}`,
  },
} as const;

async function setup(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const bo = await addPlayer(ctx, w, "Bo Jackson");
    const mk = async (n: string, attributes: string[], text: { title: string; description: string }) => {
      const id = await printCard(ctx, w, {
        number: n,
        extra: {
          playerIds: [bo],
          playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }],
          teamOnCardIds: [w.padres],
          attributes,
        },
      });
      const own = asCard(n, text);
      await ctx.db.patch(id, { listingTitle: own.title, listingDescription: own.description });
      return id;
    };
    return {
      open: await mk("1", ["LL"], PRODUCTION.LL),
      ll: await mk("2", ["LL"], PRODUCTION.LL),
      hc: await mk("3", ["HC"], PRODUCTION.HC),
      both: await mk("4", ["LL", "HC"], PRODUCTION["LL+HC"]),
      typedLl: await mk("5", ["LL"], {
        title: `${PRODUCTION.LL.title} nice`,
        description: "Typed by hand.",
      }),
      typedHc: await mk("6", ["HC"], {
        title: `${PRODUCTION.HC.title} nice`,
        description: "Typed by hand.",
      }),
    };
  });
}

describe("an edit of a tag retitles the cards production wrote", () => {
  test("a chip edited on a card-type tag: the untouched LL cards follow, a hand edit stays", async () => {
    const t = newT();
    const s = await setup(t);
    const typed = (await card(t, s.typedLl))!;
    await admin(t).mutation(api.attributeTags.save, { token: "LL", chip: "LdrL", name: "League Leaders", cardId: s.open });
    await drainScheduled(t);
    for (const id of [s.open, s.ll, s.both]) {
      const c = (await card(t, id))!;
      expect(c.listingTitle, String(id)).toMatch(/Baseball LdrL$/);
      expect(c.listingDescription).toContain("League Leaders (LL).");
    }
    const hand = (await card(t, s.typedLl))!;
    expect(hand.listingTitle).toBe(typed.listingTitle);
    expect(hand.listingDescription).toBe("Typed by hand.");
  });

  test("a rename of the name: the description line follows, the title as production wrote it is still the builder's", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.attributeTags.save, { token: "LL", chip: "LL", name: "League Leader", cardId: s.open });
    await drainScheduled(t);
    const c = (await card(t, s.ll))!;
    expect(c.listingDescription).toContain("League Leader (LL).");
    expect(c.listingDescription).not.toContain("League Leaders (LL).");
    expect(c.listingTitle).toMatch(/Baseball LL$/);
  });

  test("naming a staff code: the cards production wrote with the raw HC follow, a hand edit stays", async () => {
    const t = newT();
    const s = await setup(t);
    const typed = (await card(t, s.typedHc))!;
    await admin(t).mutation(api.attributeTags.save, { token: "HC", name: "Head Coach", cardId: s.hc });
    await drainScheduled(t);
    for (const id of [s.hc, s.both]) {
      const c = (await card(t, id))!;
      expect(c.listingTitle, String(id)).not.toMatch(/\bHC\b/);
      expect(c.listingDescription).toContain("Head Coach (HC).");
      expect(c.listingDescription).not.toContain("Attribute: HC.");
    }
    // The LL half of the combined card is still there, as the chip its tag says.
    expect((await card(t, s.both))!.listingTitle).toMatch(/Baseball LL$/);
    const hand = (await card(t, s.typedHc))!;
    expect(hand.listingTitle).toBe(typed.listingTitle);
    expect(hand.listingDescription).toBe("Typed by hand.");
  });

  test("giving a staff code a chip: the raw HC in the saved title becomes the chip, the Attribute line goes", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.attributeTags.save, { token: "HC", chip: "HC", cardId: s.hc });
    await drainScheduled(t);
    const c = (await card(t, s.hc))!;
    expect(c.listingTitle).toMatch(/Baseball HC$/);
    expect(c.listingDescription).not.toContain("HC");
  });
});
