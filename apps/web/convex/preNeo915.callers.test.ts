/**
 * NEO-915 (existing text is never rewritten by the deploy) — text production
 * wrote for a card with a card-type chip (LL) or a staff code (HC), read at
 * every caller that decides "is this stored text the builder's own?", not only
 * the tag retitle (`attributeTags.preNeo915.test.ts`):
 *
 *   - a set-name change (`tidyCards.applySetNameToTitles` and its pages);
 *   - a player edit (`cardPlayersBulk.addPlayerToVariant`,
 *     `cardSecondaryPlayers.setSecondaryPlayers`);
 *   - the description refresh (`cardDescriptionRefresh`: a fact patch, and
 *     Regenerate).
 *
 * In each, the card whose text is production's follows the change and a
 * hand-edited twin does not. The strings are the ones origin/main's real
 * generator wrote (see `attributeTags.preNeo915.test.ts`), with the card's
 * number the only thing that varies.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { newStoredCardReadCache, titleForStoredCard } from "./storedCardTitle";
import { regeneratedDescription, refreshedListingDescription } from "./cardDescriptionRefresh";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_prenneo915_callers_admin", role: "admin" };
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
/** What today's builder writes for the stored card. */
const buildNow = (t: T, id: CardId) =>
  t.run(async (ctx) => titleForStoredCard(ctx as never, (await ctx.db.get(id))!, newStoredCardReadCache()));

type Text = { title: string; description: string };

const HEAD = "Chrome card of Bo Jackson, #1.";
const TAIL = "Team: San Diego Padres.\nSport: Baseball.";
/** What origin/main wrote, by the card's chips (same strings as attributeTags.preNeo915.test.ts). */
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
} as const satisfies Record<string, Text>;
type Kind = keyof typeof PRODUCTION;
const KINDS = Object.keys(PRODUCTION) as Kind[];
const ATTRIBUTES: Record<Kind, string[]> = { LL: ["LL"], HC: ["HC"], "LL+HC": ["LL", "HC"] };

const asCard = (n: string, text: Text): Text => ({
  title: text.title.replace("#1", `#${n}`),
  description: text.description.replace("#1.", `#${n}.`),
});
/** The same text for a card with no player yet: production's wording minus the name. */
const noPlayer = (text: Text): Text => ({
  title: text.title.replace(" Bo Jackson", ""),
  description: text.description.replace("card of Bo Jackson, #", "card #"),
});
const HAND = (kind: Kind): Text => ({ title: `${PRODUCTION[kind].title} nice`, description: "Typed by hand." });

/** One card per production kind with its own text, and a hand-edited twin of each. */
async function seed(t: T, opts: { player: boolean }) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const bo = await addPlayer(ctx, w, "Bo Jackson");
    const rose = await addPlayer(ctx, w, "Pete Rose");
    let n = 0;
    const mk = async (kind: Kind, text: Text) => {
      n += 1;
      const id = await printCard(ctx, w, {
        number: String(n),
        extra: {
          ...(opts.player
            ? { playerIds: [bo], playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }] }
            : {}),
          teamOnCardIds: [w.padres],
          attributes: ATTRIBUTES[kind],
        },
      });
      const own = asCard(String(n), text);
      await ctx.db.patch(id, { listingTitle: own.title, listingDescription: own.description });
      return id;
    };
    const made = {} as Record<Kind, { own: CardId; hand: CardId }>;
    for (const kind of KINDS) {
      made[kind] = {
        own: await mk(kind, opts.player ? PRODUCTION[kind] : noPlayer(PRODUCTION[kind])),
        hand: await mk(kind, HAND(kind)),
      };
    }
    const plain = await printCard(ctx, w, { number: "99", extra: { teamOnCardIds: [w.padres] } });
    return { w, bo, rose, made, plain };
  });
}

describe("a set-name change retitles the cards production wrote", () => {
  test.each(KINDS)("%s: the untouched card is rebuilt under the new name", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    const stored = (await cardOf(t, s.made[kind].own))!.listingTitle;
    await admin(t).mutation(api.tidyCards.applySetNameToTitles, {
      leafId: s.w.base,
      cardId: s.plain,
      listingShortName: "Chrome Neon",
    });
    await drainScheduled(t);
    const after = (await cardOf(t, s.made[kind].own))!;
    expect(after.listingTitle).not.toBe(stored);
    expect(after.listingTitle).toBe((await buildNow(t, s.made[kind].own)).title);
  });

  test.each(KINDS)("%s: a hand-edited twin keeps its title and description", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    await admin(t).mutation(api.tidyCards.applySetNameToTitles, {
      leafId: s.w.base,
      cardId: s.plain,
      listingShortName: "Chrome Neon",
    });
    await drainScheduled(t);
    const after = (await cardOf(t, s.made[kind].hand))!;
    expect(after.listingTitle).toBe(asCard(String(KINDS.indexOf(kind) * 2 + 2), HAND(kind)).title);
    expect(after.listingDescription).toBe("Typed by hand.");
  });

  test("the open card itself, when production wrote its title, is rebuilt too", async () => {
    const t = newT();
    const s = await seed(t, { player: true });
    const open = s.made.LL.own;
    const out = await admin(t).mutation(api.tidyCards.applySetNameToTitles, {
      leafId: s.w.base,
      cardId: open,
      listingShortName: "Chrome Neon",
    });
    expect(out.openCardRetitled).toBe(true);
    expect((await cardOf(t, open))!.listingTitle).toBe((await buildNow(t, open)).title);
  });
});

describe("a bulk player edit refreshes the cards production wrote", () => {
  const run = (t: T, s: Awaited<ReturnType<typeof seed>>) =>
    admin(t).mutation(api.cardPlayersBulk.addPlayerToVariant, {
      variantId: s.w.base,
      playerId: s.bo,
      cursor: null,
    });

  test.each(KINDS)("%s: the untouched card gets the player in its title and description", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: false });
    await run(t, s);
    const after = (await cardOf(t, s.made[kind].own))!;
    const now = await buildNow(t, s.made[kind].own);
    expect(after.listingTitle).toBe(now.title);
    expect(after.listingTitle).toContain("Bo Jackson");
    expect(after.listingDescription).toContain("card of Bo Jackson");
  });

  test.each(KINDS)("%s: a hand-edited twin gets the player but keeps its text", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: false });
    await run(t, s);
    const after = (await cardOf(t, s.made[kind].hand))!;
    expect(after.playerIds).toEqual([s.bo]);
    expect(after.listingTitle).toBe(asCard(String(KINDS.indexOf(kind) * 2 + 2), HAND(kind)).title);
    expect(after.listingDescription).toBe("Typed by hand.");
  });
});

describe("a cameo edit refreshes the description production wrote", () => {
  const setCameo = (t: T, s: Awaited<ReturnType<typeof seed>>, id: CardId) =>
    admin(t).mutation(api.cardSecondaryPlayers.setSecondaryPlayers, { cardId: id, playerIds: [s.rose] });

  test.each(KINDS)("%s: the untouched card's description gains the cameo, the chip line is today's", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    await setCameo(t, s, s.made[kind].own);
    const after = (await cardOf(t, s.made[kind].own))!;
    expect(after.listingDescription).toContain("Pete Rose");
    expect(after.listingDescription).not.toContain("Attribute:");
    if (kind !== "HC") expect(after.listingDescription).toContain("League Leaders (LL).");
  });

  test.each(KINDS)("%s: a hand-typed description stays", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    await setCameo(t, s, s.made[kind].hand);
    expect((await cardOf(t, s.made[kind].hand))!.listingDescription).toBe("Typed by hand.");
  });
});

describe("the description refresh reads production's description as the builder's", () => {
  test.each(KINDS)("%s: a fact patch rebuilds the untouched description", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    const before = (await cardOf(t, s.made[kind].own))!;
    const next = await t.run((ctx) => refreshedListingDescription(ctx, before, { cardNumber: "77" }));
    expect(next).toContain("#77.");
    expect(next).not.toContain("Attribute:");
  });

  test.each(KINDS)("%s: a fact patch leaves a hand-typed description", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    const before = (await cardOf(t, s.made[kind].hand))!;
    const next = await t.run((ctx) => refreshedListingDescription(ctx, before, { cardNumber: "77" }));
    expect(next ?? undefined).toBeUndefined();
  });

  test.each(["HC", "LL+HC"] as const)("%s: Regenerate rewrites the old Attribute line", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    const card = (await cardOf(t, s.made[kind].own))!;
    const next = await t.run((ctx) => regeneratedDescription(ctx, card));
    expect(next).toBeDefined();
    expect(next).not.toContain("Attribute: HC");
  });

  test.each(KINDS)("%s: Regenerate leaves a hand-typed description", async (kind) => {
    const t = newT();
    const s = await seed(t, { player: true });
    const card = (await cardOf(t, s.made[kind].hand))!;
    expect((await t.run((ctx) => regeneratedDescription(ctx, card))) ?? undefined).toBeUndefined();
  });
});
