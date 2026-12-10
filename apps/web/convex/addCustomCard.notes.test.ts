/**
 * NEO-773 — a hand-added card (`addCustomCard`) is born with its description
 * ending in the Notes block, and with a line for a non-default thickness the
 * row beneath it sets. Harness: `addCustomCard.teamCard.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo773_quick_add", role: "admin" };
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

async function tree(t: T, leafFeatures: Record<string, string> = {}) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Chrome",
      platformData: {},
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Insert",
      platformData: {},
      features: { season: "2025", ...leafFeatures },
      parentId: setId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { leafId };
  });
}

const add = (t: T, leafId: Id<"selectorOptions">, over: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: leafId,
    cardNumber: "FS-3",
    cardName: "Checklist",
    ...over,
  });
const read = async (t: T, id: Id<"cardChecklist">) => (await t.run((ctx) => ctx.db.get(id)))!;

describe("addCustomCard: notes and thickness in the born description (NEO-773)", () => {
  test("a note it is born with ends its description under a Notes line", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const card = await read(t, await add(t, leafId, { notes: "Corner ding\nlight crease" }));
    expect(card.notes).toBe("Corner ding\nlight crease");
    expect(card.listingDescription!.endsWith("\nNotes:\nCorner ding\nlight crease")).toBe(true);
  });

  test("no note, no block", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const card = await read(t, await add(t, leafId));
    expect(card.listingDescription).not.toContain("Notes:");
  });

  test("a whitespace-only note is not stored and gives no block", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const card = await read(t, await add(t, leafId, { notes: "  \n " }));
    expect(card.notes).toBeUndefined();
    expect(card.listingDescription).not.toContain("Notes:");
  });

  test("a note is trimmed once, the same text in the card and the description", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const card = await read(t, await add(t, leafId, { notes: "  padded  " }));
    expect(card.notes).toBe("padded");
    expect(card.listingDescription!.endsWith("\nNotes:\npadded")).toBe(true);
  });

  test("a row that says thickness 35 gives the born card the thickness line, before its note", async () => {
    const t = newT();
    const { leafId } = await tree(t, { cardThickness: "35" });
    const card = await read(t, await add(t, leafId, { notes: "n" }));
    const lines = card.listingDescription!.split("\n");
    expect(lines).toContain("Card thickness: 35pt.");
    expect(lines.indexOf("Card thickness: 35pt.")).toBeLessThan(lines.indexOf("Notes:"));
  });
});
