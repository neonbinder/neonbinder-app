/**
 * NEO-711 — "Drop Team when necessary" / "Drop Number when necessary" stored on
 * a checklist row (`titleDrops.setTitleDrop`), and the card fact attention reads
 * it against (`cardChecklist.listingTitleCutReason`), written beside the title
 * by every title writer.
 *
 * The fixture cards are found, not hard-coded: a player-name length is searched
 * for until the generator cuts exactly the team, the number, or both (read by
 * `TIDY_UP_STEP_TEAM` / `TIDY_UP_STEP_NUMBER`), so the tests keep holding when
 * the cut list is renumbered.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { titleForStoredCard } from "./storedCardTitle";
import { titleCutFields } from "./features/listingInputs";
import { TIDY_UP_STEP_NUMBER, TIDY_UP_STEP_TEAM } from "./features/generateListing";
import { deriveCardAttention, titleDropsOf } from "./features/cardAttention";
import { regenerateListingNow } from "./tidyListingText";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin_neo711", role: "admin" };
const SIGNED_IN = { subject: "user_plain_neo711" };
const NOW = 1_700_000_000_000;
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

async function seed(t: T) {
  return t.run(async (ctx) => {
    const row = (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId?: Id<"selectorOptions">,
      features?: Record<string, string>,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        ...(features ? { features } : {}),
        ...(level === "sport" ? { sportConfig: { skuCode: "BB", league: "MLB" } } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Topps Chrome", brand);
    const base = await row("variantType", "Base", set, { season: "2024", cardType: "Base" });
    const leagueId = await ctx.db.insert("leagues", {
      level: "major",
      name: "Major League Baseball",
      nameNormalized: "baseball league major",
      sportId: sport,
      lastUpdated: NOW,
    });
    const mets = await ctx.db.insert("teams", {
      name: "Mets",
      location: "New York",
      nameNormalized: normalizeEntityName("New York Mets"),
      sportId: sport,
      leagueId,
      lastUpdated: NOW,
    });
    return { sport, set, base, mets };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

type Want = { team: boolean; number: boolean };

/**
 * A card whose generated title cuts exactly `want` (and nothing else from the
 * Tidy Up line), stored as a title writer stores it: the title, its flag and
 * its reason. `withReason: false` stores it as a card written before NEO-711.
 */
async function cutCard(
  ctx: MutationCtx,
  s: Seed,
  want: Want,
  opts: { withReason?: boolean; letter?: string } = {},
): Promise<Id<"cardChecklist">> {
  const letter = opts.letter ?? "Q";
  for (let n = 30; n <= 90; n++) {
    const playerId = await ctx.db.insert("players", {
      name: letter.repeat(n),
      nameNormalized: normalizeEntityName(letter.repeat(n)),
      sportId: s.sport,
      lastUpdated: NOW,
    });
    const id = await insertTestCard(ctx, {
      selectorOptionId: s.base,
      cardNumber: "21",
      cardName: "Card #21",
      platformData: {},
      sortOrder: 0,
      lastUpdated: NOW,
      playerIds: [playerId],
      playerLinks: [{ playerId, nameOnCard: letter.repeat(n) }],
      teamOnCardIds: want.team ? [s.mets] : [],
      ...(want.team ? {} : { teamNoneConfirmedAt: NOW }),
    });
    const stored = await titleForStoredCard(ctx, (await ctx.db.get(id))!);
    const cut = titleCutFields(stored.inputs, stored, stored.title);
    const steps = stored.tidyUpSteps;
    if (
      cut.listingTitleCutReason !== undefined &&
      steps.includes(TIDY_UP_STEP_TEAM) === want.team &&
      steps.includes(TIDY_UP_STEP_NUMBER) === want.number &&
      steps.every((step) => step === TIDY_UP_STEP_TEAM || step === TIDY_UP_STEP_NUMBER)
    ) {
      await ctx.db.patch(id, {
        listingTitle: stored.title,
        listingTitleTruncated: cut.listingTitleTruncated,
        ...(opts.withReason === false ? {} : { listingTitleCutReason: cut.listingTitleCutReason }),
      });
      return id;
    }
    await ctx.db.delete(id);
    await ctx.db.delete(playerId);
  }
  throw new Error(`no fixture length cuts ${JSON.stringify(want)}`);
}

const cardOf = (t: T, id: Id<"cardChecklist">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const rowOf = (t: T, id: Id<"selectorOptions">) => t.run(async (ctx) => (await ctx.db.get(id))!);

/** The generator's title for the card as stored now, and the reason it would write. */
const generatedNow = (t: T, id: Id<"cardChecklist">) =>
  t.run(async (ctx) => {
    const stored = await titleForStoredCard(ctx, (await ctx.db.get(id))!);
    return { title: stored.title, ...titleCutFields(stored.inputs, stored, stored.title) };
  });

/** Does the card wait in Tidy Up for its cut title, under its row's settings now? */
async function waitsForTitle(t: T, id: Id<"cardChecklist">): Promise<boolean> {
  const card = await cardOf(t, id);
  const leaf = await rowOf(t, card.selectorOptionId);
  return deriveCardAttention(card, { titleDrops: titleDropsOf(leaf.metadata) }).items.some(
    (i) => i.kind === "titleCut",
  );
}

describe("setTitleDrop (NEO-711)", () => {
  test("on writes true, off deletes the key; the two settings are independent", async () => {
    const t = newT();
    const s = await seed(t);
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    expect((await rowOf(t, s.base)).metadata).toEqual({ dropTeamWhenNecessary: true });
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "number", on: true });
    expect((await rowOf(t, s.base)).metadata).toEqual({
      dropTeamWhenNecessary: true,
      dropNumberWhenNecessary: true,
    });
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: false });
    expect((await rowOf(t, s.base)).metadata).toEqual({ dropNumberWhenNecessary: true });
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "number", on: false });
    expect((await rowOf(t, s.base)).metadata).toBeUndefined();
  });

  test("keeps the row's other metadata", async () => {
    const t = newT();
    const s = await seed(t);
    await t.run((ctx) => ctx.db.patch(s.base, { metadata: { cardNumberPrefix: "TC-" } }));
    await t.withIdentity(ADMIN).mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    await t.withIdentity(ADMIN).mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: false });
    expect((await rowOf(t, s.base)).metadata).toEqual({ cardNumberPrefix: "TC-" });
  });

  test("an insert and a parallel take it; a set, brand, year or sport row is refused", async () => {
    const t = newT();
    const s = await seed(t);
    const { insert, parallel } = await t.run(async (ctx) => {
      const inserts = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Inserts",
        parentId: s.set,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const insert = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Future Stars",
        parentId: inserts,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const parallel = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Gold",
        parentId: insert,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      return { insert, parallel };
    });
    const admin = t.withIdentity(ADMIN);
    for (const id of [insert, parallel]) {
      await admin.mutation(api.titleDrops.setTitleDrop, { id, which: "number", on: true });
      expect((await rowOf(t, id)).metadata?.dropNumberWhenNecessary).toBe(true);
    }
    await expect(
      admin.mutation(api.titleDrops.setTitleDrop, { id: s.set, which: "team", on: true }),
    ).rejects.toThrow(/Only a checklist with its own cards can drop a team or number/);
    await expect(
      admin.mutation(api.titleDrops.setTitleDrop, { id: s.sport, which: "team", on: true }),
    ).rejects.toThrow(/Only a checklist/);
    expect((await rowOf(t, s.set)).metadata).toBeUndefined();
  });

  test("the Base type takes it; an Inserts or Parallels type is refused and its metadata untouched", async () => {
    const t = newT();
    const s = await seed(t);
    const { inserts, parallels } = await t.run(async (ctx) => {
      const typeRow = (value: string) =>
        ctx.db.insert("selectorOptions", {
          level: "variantType",
          value,
          parentId: s.set,
          platformData: {},
          children: [],
          lastUpdated: NOW,
          metadata: { cardNumberPrefix: "X-" },
        });
      return { inserts: await typeRow("Inserts"), parallels: await typeRow("Parallels") };
    });
    const admin = t.withIdentity(ADMIN);
    for (const id of [inserts, parallels]) {
      await expect(
        admin.mutation(api.titleDrops.setTitleDrop, { id, which: "team", on: true }),
      ).rejects.toThrow(/Only a checklist with its own cards can drop a team or number/);
      expect((await rowOf(t, id)).metadata).toEqual({ cardNumberPrefix: "X-" });
      expect((await rowOf(t, id)).lastUpdated).toBe(NOW);
    }
    expect((await rowOf(t, s.base)).value).toBe("Base");
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "number", on: true });
    expect((await rowOf(t, s.base)).metadata).toEqual({ dropNumberWhenNecessary: true });
  });

  test("a row that is gone is refused", async () => {
    const t = newT();
    const s = await seed(t);
    const gone = await t.run(async (ctx) => {
      const id = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Gone",
        parentId: s.base,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.delete(id);
      return id;
    });
    await expect(
      t.withIdentity(ADMIN).mutation(api.titleDrops.setTitleDrop, { id: gone, which: "team", on: true }),
    ).rejects.toThrow(/That row is gone/);
  });

  test("a signed-out caller and a non-admin are refused and nothing is written", async () => {
    const t = newT();
    const s = await seed(t);
    await expect(
      t.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true }),
    ).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity(SIGNED_IN).mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true }),
    ).rejects.toThrow(/admin access required/i);
    expect((await rowOf(t, s.base)).metadata).toBeUndefined();
  });

  test("a toggle writes no card: titles, flags, reasons and lastUpdated stay exactly as they were", async () => {
    const t = newT();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await cutCard(ctx, s, { team: true, number: false });
      await cutCard(ctx, s, { team: false, number: true }, { letter: "N" });
    });
    const cards = () =>
      t.run((ctx) =>
        ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", s.base))
          .collect(),
      );
    const before = await cards();
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "number", on: true });
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: false });
    expect(await cards()).toEqual(before);
  });
});

describe("the row's settings release its own cards (NEO-711)", () => {
  test("team: on releases the team-cut card, off brings it back; the number-cut card needs its own", async () => {
    const t = newT();
    const s = await seed(t);
    const { team, number } = await t.run(async (ctx) => ({
      team: await cutCard(ctx, s, { team: true, number: false }),
      number: await cutCard(ctx, s, { team: false, number: true }, { letter: "N" }),
    }));
    const admin = t.withIdentity(ADMIN);
    expect(await waitsForTitle(t, team)).toBe(true);
    expect(await waitsForTitle(t, number)).toBe(true);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    expect(await waitsForTitle(t, team)).toBe(false);
    expect(await waitsForTitle(t, number)).toBe(true);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "number", on: true });
    expect(await waitsForTitle(t, number)).toBe(false);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: false });
    expect(await waitsForTitle(t, team)).toBe(true);
    expect(await waitsForTitle(t, number)).toBe(false);
  });

  test("a card that lost both waits until both settings are on", async () => {
    const t = newT();
    const s = await seed(t);
    const both = await t.run((ctx) => cutCard(ctx, s, { team: true, number: true }));
    expect((await cardOf(t, both)).listingTitleCutReason?.releasedBy).toEqual({
      team: false,
      number: false,
      both: true,
    });
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    expect(await waitsForTitle(t, both)).toBe(true);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "number", on: true });
    expect(await waitsForTitle(t, both)).toBe(false);
  });

  test("a card written before NEO-711 (no reason) is never released: no backfill", async () => {
    const t = newT();
    const s = await seed(t);
    const old = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }, { withReason: false }));
    await t.withIdentity(ADMIN).mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    expect(await waitsForTitle(t, old)).toBe(true);
  });
});

describe("getCardChecklist returns the reason (NEO-711)", () => {
  test("a row carrying listingTitleCutReason passes the strict returns validator", async () => {
    const t = newT();
    const s = await seed(t);
    const id = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }));
    const stored = await cardOf(t, id);
    expect(stored.listingTitleCutReason).toBeDefined();
    const rows = await t.withIdentity(ADMIN).query(api.selectorOptions.getCardChecklist, {
      selectorOptionId: s.base,
    });
    const row = rows.find((r) => r._id === id)!;
    expect(row.listingTitleCutReason).toEqual(stored.listingTitleCutReason);
  });
});

describe("title writers store and clear the reason with the title (NEO-711)", () => {
  test("Regenerate (updateCard with the generator's title) stores the flag and reason; with the setting on the card stays released (S3)", async () => {
    const t = newT();
    const s = await seed(t);
    const id = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }));
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: true });
    // An operator types over it: both cleared, so nothing waits.
    await admin.mutation(api.selectorOptions.updateCard, { id, listingTitle: "A title somebody typed #21" });
    let card = await cardOf(t, id);
    expect(card.listingTitleTruncated).toBeUndefined();
    expect(card.listingTitleCutReason).toBeUndefined();
    // Regenerate sends the generator's own title back.
    const now = await generatedNow(t, id);
    await admin.mutation(api.selectorOptions.updateCard, { id, listingTitle: now.title });
    card = await cardOf(t, id);
    expect(card.listingTitle).toBe(now.title);
    expect(card.listingTitleTruncated).toBe(true);
    expect(card.listingTitleCutReason).toEqual(now.listingTitleCutReason);
    expect(await waitsForTitle(t, id)).toBe(false);
    // Switching the setting off is the way back.
    await admin.mutation(api.titleDrops.setTitleDrop, { id: s.base, which: "team", on: false });
    expect(await waitsForTitle(t, id)).toBe(true);
  });

  test("a typed title clears both fields", async () => {
    const t = newT();
    const s = await seed(t);
    const id = await t.run((ctx) => cutCard(ctx, s, { team: true, number: true }));
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id,
      listingTitle: "Somebody typed this #21",
    });
    const card = await cardOf(t, id);
    expect("listingTitleTruncated" in card).toBe(false);
    expect("listingTitleCutReason" in card).toBe(false);
  });

  test("the walker's reviewed save clears both fields", async () => {
    const t = newT();
    const s = await seed(t);
    const id = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }));
    const card = await cardOf(t, id);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id,
      listingTitle: card.listingTitle,
      titleReviewed: true,
    });
    const after = await cardOf(t, id);
    expect(after.listingTitle).toBe(card.listingTitle);
    expect("listingTitleTruncated" in after).toBe(false);
    expect("listingTitleCutReason" in after).toBe(false);
  });

  test("No Team rebuilds the title and its reason from the card without its team", async () => {
    const t = newT();
    const s = await seed(t);
    const id = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }));
    expect((await cardOf(t, id)).listingTitleCutReason?.cut.team).toBe(true);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id, teamNone: true });
    const card = await cardOf(t, id);
    const now = await generatedNow(t, id);
    expect(card.listingTitle).toBe(now.title);
    expect(card.listingTitleTruncated).toBe(now.listingTitleTruncated);
    expect(card.listingTitleCutReason).toEqual(now.listingTitleCutReason);
    // No team left on the card, so no team chip.
    expect(card.listingTitleCutReason?.cut.team ?? false).toBe(false);
  });

  test("the walk's rebuild (regenerateListingNow) writes a missing reason and replaces a stale one", async () => {
    const t = newT();
    const s = await seed(t);
    const missing = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }, { withReason: false }));
    const stale = await t.run(async (ctx) => {
      const id = await cutCard(ctx, s, { team: false, number: true }, { letter: "N" });
      await ctx.db.patch(id, {
        listingTitleCutReason: {
          title: "stale",
          cut: { team: true, number: true },
          releasedBy: { team: true, number: true, both: true },
        },
      });
      return id;
    });
    await t.run(async (ctx) => {
      await regenerateListingNow(ctx, missing);
      await regenerateListingNow(ctx, stale);
    });
    for (const id of [missing, stale]) {
      const card = await cardOf(t, id);
      const now = await generatedNow(t, id);
      expect(card.listingTitle).toBe(now.title);
      expect(card.listingTitleCutReason).toEqual(now.listingTitleCutReason);
      expect(card.listingTitleCutReason?.title).toBe(card.listingTitle);
    }
  });

  test("the walk's rebuild clears the reason once the title fits", async () => {
    const t = newT();
    const s = await seed(t);
    const id = await t.run((ctx) => cutCard(ctx, s, { team: true, number: false }));
    await t.run(async (ctx) => {
      const card = (await ctx.db.get(id))!;
      const playerId = card.playerIds![0];
      await ctx.db.patch(playerId, { name: "Dwight Gooden", nameNormalized: normalizeEntityName("Dwight Gooden") });
      await ctx.db.patch(id, { playerLinks: [{ playerId, nameOnCard: "Dwight Gooden" }] });
      await regenerateListingNow(ctx, id);
    });
    const card = await cardOf(t, id);
    expect(card.listingTitle).toContain("Dwight Gooden");
    expect("listingTitleTruncated" in card).toBe(false);
    expect("listingTitleCutReason" in card).toBe(false);
  });

  test("addCustomCard writes the reason beside the flag it is born with", async () => {
    const t = newT();
    const s = await seed(t);
    const admin = t.withIdentity(ADMIN);
    let sawNumberCut = false;
    for (let n = 50; n <= 75; n++) {
      const id = (await admin.mutation(api.selectorOptions.addCustomCard, {
        selectorOptionId: s.base,
        cardNumber: String(100 + n),
        cardName: "Card #1",
        players: ["P".repeat(n)],
      })) as Id<"cardChecklist">;
      const card = await cardOf(t, id);
      const now = await generatedNow(t, id);
      expect(card.listingTitle).toBe(now.title);
      expect(card.listingTitleTruncated).toBe(now.listingTitleTruncated);
      expect(card.listingTitleCutReason).toEqual(now.listingTitleCutReason);
      if (card.listingTitleCutReason?.cut.number) sawNumberCut = true;
    }
    expect(sawNumberCut).toBe(true);
  });
});
