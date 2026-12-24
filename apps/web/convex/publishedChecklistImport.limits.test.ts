/**
 * NEO-941 — a checklist piece is checked against the per-section byte limit
 * before anything is written, so a piece that needs two `addSections` calls
 * never lands its first call and fails on the second. `MAX_SECTION_BYTES` is
 * lowered here (no parseable row is big enough to reach the real one).
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

vi.mock("./lib/publishedChecklistSections", async (importOriginal) => {
  const original = await importOriginal<typeof import("./lib/publishedChecklistSections")>();
  return {
    ...original,
    get MAX_SECTION_BYTES() {
      return 2_000;
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin_a", role: "admin" };
const NOW = 1_700_000_000_000;
type SO = Id<"selectorOptions">;
const imp = api.publishedChecklistImport.import;

function newT() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}

async function seedSet(t: ReturnType<typeof newT>) {
  return t.run(async (ctx) => {
    const node = async (level: string, value: string, parentId?: SO): Promise<SO> =>
      ctx.db.insert("selectorOptions", {
        level: level as never,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await node("sport", "Baseball");
    const year = await node("year", "2026", sport);
    const brand = await node("manufacturer", "Topps", year);
    return node("setName", "Topps Chrome", brand);
  });
}

const sizes = (t: ReturnType<typeof newT>) =>
  t.run(async (ctx) => ({
    headers: (await ctx.db.query("publishedChecklists").collect()).length,
    sections: (await ctx.db.query("publishedChecklistSections").collect()).length,
    chunks: (await ctx.db.query("publishedChecklistChunks").collect()).length,
  }));

const small = (n: number) => `SECTION ${n}\n${n}\tPlayer ${n}\tNew York Mets`;
const big = (name: string) =>
  [name, ...Array.from({ length: 40 }, (_, i) => `${i + 1}\tPlayer Number ${i + 1}\tNew York Mets`)].join("\n");

describe("a piece with a section over the per-section byte limit", () => {
  test("is refused before its first call writes, whatever the piece and wherever the section sits", async () => {
    const t = newT();
    const setId = await seedSet(t);
    const who = t.withIdentity(ADMIN);
    // 100 small sections fill the first `addSections` call; the oversize one would be the second.
    const text = [...Array.from({ length: 100 }, (_, i) => small(i + 1)), big("HUGE SECTION")].join("\n");
    const message = "“HUGE SECTION” is too big to keep in one piece. Split it in the file, then upload it again.";
    expect(await who.action(imp, { setId, text, piece: "first" })).toEqual({ ok: false, message });
    expect(await sizes(t)).toEqual({ headers: 0, sections: 0, chunks: 0 });

    // The same on a next piece: the open upload keeps only what it had.
    expect(await who.action(imp, { setId, text: small(500), piece: "first" })).toMatchObject({ ok: true });
    const before = await sizes(t);
    expect(await who.action(imp, { setId, text, piece: "next" })).toEqual({ ok: false, message });
    expect(await who.action(imp, { setId, text, piece: "last" })).toEqual({ ok: false, message });
    expect(await sizes(t)).toEqual(before);
  });
});
