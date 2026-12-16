/**
 * NEO-852 (existing text is never rewritten) — a title the builder wrote
 * BEFORE the team row carried `titleShortNames` is still the builder's own
 * after the list is saved. Every path that refreshes generated text rebuilds
 * it (a player link, No Team, a tag's meaning, the set-name box) and a
 * hand-typed title on the same row is left alone. Saving the list itself
 * rewrites nothing (`teams.titleShortNames.test.ts`).
 *
 * The title is stamped by the generator while the team has no list, then the
 * list is saved on the team row: that is the order of events in production.
 * Pure forms: `features/preNeo852.forms.test.ts`. The parallel copy's
 * `carriedTitleRest` is pinned there at the helper level only; a real parallel
 * build needs `parallelChecklistBuild`'s marketplace stubs and is out of scope.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, addTeam, printCard, seedTidyWorld, stampGeneratedTitle } from "../lib/testing/tidy-world";
import { newStoredCardReadCache, titleForStoredCard } from "./storedCardTitle";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_preneo852_admin", role: "admin" };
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
/** What the generator builds for the stored card today. */
const buildNow = (t: T, id: CardId) =>
  t.run(async (ctx) => (await titleForStoredCard(ctx as never, (await ctx.db.get(id))!, newStoredCardReadCache())).title);

const LIST = ["Eagles"];
/** A hand edit: the stored title with a word the builder never writes. */
const HAND = " autographed";
const SET = "Fan Stars League PL Promo V1 Gold Foil Edition";

/**
 * The world: a set long enough that a card's team gives up its Location, and a
 * team ("Tohoku" / "Rakuten Golden Eagles") with no list. Cards whose title the
 * generator wrote before the list: `bare` (team only; its title says the
 * nickname), `attr` (the same plus an unknown chip), and a hand-typed twin of
 * each. Then the list is saved, which makes today's build say "Eagles" instead
 * of the nickname, so none of the stored titles equals today's build.
 */
async function setup(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { value: SET });
    const eagles = await addTeam(ctx, w, "Tohoku", "Rakuten Golden Eagles");
    const naoto = await addPlayer(ctx, w, "Naoto Nishiguchi");
    let n = 0;
    const mk = async (extra: Record<string, unknown>, hand: boolean) => {
      n++;
      const id = await printCard(ctx, w, {
        number: `BBP01-0${70 + n}`,
        extra: { teamOnCardIds: [eagles], ...extra },
      });
      const stamped = await stampGeneratedTitle(ctx, id);
      if (hand) await ctx.db.patch(id, { listingTitle: `${stamped}${HAND}` });
      return id;
    };
    const bare = await mk({}, false);
    const bareHand = await mk({}, true);
    const attr = await mk({ attributes: ["XYZ"] }, false);
    const attrHand = await mk({ attributes: ["XYZ"] }, true);
    const before: Record<string, string> = {};
    for (const id of [bare, bareHand, attr, attrHand]) {
      before[id] = (await ctx.db.get(id))!.listingTitle!;
    }
    // The operator saves the list afterwards.
    await ctx.db.patch(eagles, { titleShortNames: LIST });
    return { w, eagles, naoto, bare, bareHand, attr, attrHand, before };
  });
}

describe("the stamped titles are what the builder wrote before the list", () => {
  test("the stored title says the nickname; today's build says the listed name", async () => {
    const t = newT();
    const s = await setup(t);
    expect(s.before[s.bare]).toBe(`${SET} #BBP01-071 Rakuten Golden Eagles`);
    expect(await buildNow(t, s.bare)).toBe(`${SET} Base #BBP01-071 Eagles Baseball`);
  });
});

describe("a player link refreshes it", () => {
  test("the bare card's title is rebuilt with the player and the listed name; the hand-typed twin is kept", async () => {
    const t = newT();
    const s = await setup(t);
    const out = await admin(t).mutation(api.cardPlayersBulk.addPlayerToVariant, {
      variantId: s.w.base,
      playerId: s.naoto,
      cursor: null,
    });
    expect(out.titlesKept).toBe(2);
    const after = (await cardOf(t, s.bare))!;
    expect(after.listingTitle).toBe(await buildNow(t, s.bare));
    expect(after.listingTitle).toContain("Naoto Nishiguchi");
    expect(after.listingTitle).toMatch(/ Eagles$/);
    expect(after.listingTitle).not.toContain("Rakuten Golden");
    expect((await cardOf(t, s.bareHand))!.listingTitle).toBe(s.before[s.bareHand]);
  });
});

describe("No Team refreshes it", () => {
  test("the generated card loses the team; the hand-typed twin is kept", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.selectorOptions.updateCard, { id: s.bare, teamNone: true });
    await admin(t).mutation(api.selectorOptions.updateCard, { id: s.bareHand, teamNone: true });
    const after = (await cardOf(t, s.bare))!;
    expect(after.listingTitle).toBe(await buildNow(t, s.bare));
    expect(after.listingTitle).not.toContain("Eagles");
    expect(after.listingTitle).not.toBe(s.before[s.bare]);
    expect((await cardOf(t, s.bareHand))!.listingTitle).toBe(s.before[s.bareHand]);
  });
});

describe("a tag's meaning refreshes it", () => {
  test("the generated card follows the new meaning with the listed name; the hand-typed twin stays", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.attributeTags.define, {
      token: "xyz",
      name: "Cross Zone",
      cardId: s.attr,
    });
    await drainScheduled(t);
    const after = (await cardOf(t, s.attr))!;
    expect(after.listingTitle).not.toBe(s.before[s.attr]);
    expect(after.listingTitle).toBe(await buildNow(t, s.attr));
    expect(after.listingTitle).toContain("Eagles");
    expect(after.listingTitle).not.toContain("Rakuten Golden");
    expect((await cardOf(t, s.attrHand))!.listingTitle).toBe(s.before[s.attrHand]);
  });
});

describe("the set-name box refreshes it", () => {
  test("the open card and the rest are rebuilt; a hand-typed title that shows no left-out line is kept", async () => {
    const t = newT();
    const s = await setup(t);
    const out = await admin(t).mutation(api.tidyCards.applySetNameToTitles, {
      leafId: s.w.base,
      cardId: s.bare,
      listingShortName: "FSL PL V1",
    });
    expect(out.openCardRetitled).toBe(true);
    await drainScheduled(t);
    const open = (await cardOf(t, s.bare))!;
    expect(open.listingTitle).toBe(await buildNow(t, s.bare));
    expect(open.listingTitle).toContain("Eagles");
    expect(open.listingTitle).not.toContain("Rakuten Golden");
    // Another generated card on the leaf, written before the list, followed too.
    const other = (await cardOf(t, s.attr))!;
    expect(other.listingTitle).toBe(await buildNow(t, s.attr));
    expect((await cardOf(t, s.bareHand))!.listingTitle).toBe(s.before[s.bareHand]);
    expect((await cardOf(t, s.attrHand))!.listingTitle).toBe(s.before[s.attrHand]);
  });
});
