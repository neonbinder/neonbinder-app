/**
 * NEO-941 (D8) — the server's checklist import: text through `preview` and
 * `import`, a link refused while no host is proved, the D7 "never replace"
 * refusal, S3's three proofs (a refused read writes nothing; one read in flight
 * per user), and the stored result equal to what the panel's parse gives.
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { CHECKLIST_ALREADY_THERE } from "./publishedChecklists";
import { READ_IN_FLIGHT, releaseChecklistRead, takeChecklistRead } from "./lib/checklists/readLimiter";
import { STARTING_NAME_TAGS } from "../lib/cards/staff-code-tokens";
import { readChecklistSections } from "../lib/checklists/read-checklist-file";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin_a", role: "admin" };
const MEMBER = { subject: "member", role: "member" };
const NOW = 1_700_000_000_000;
type SO = Id<"selectorOptions">;

const TEXT = [
  "FUTURE STARS",
  "FS-1\tJuan Soto\tNew York Mets",
  "FS-2\tAaron Judge\tNew York Yankees",
  "NNO\tShohei Ohtani\tLos Angeles Dodgers",
  "BASE SET",
  "1\tJuan Soto\tNew York Mets",
  "2\tAaron Judge\tNew York Yankees",
].join("\n");

function newT() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}
type T = ReturnType<typeof newT>;

async function seedTree(t: T) {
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
    const set = await node("setName", "Topps Chrome", brand);
    return { sport, year, brand, set };
  });
}

const sizes = (t: T) =>
  t.run(async (ctx) => ({
    headers: (await ctx.db.query("publishedChecklists").collect()).length,
    sections: (await ctx.db.query("publishedChecklistSections").collect()).length,
    chunks: (await ctx.db.query("publishedChecklistChunks").collect()).length,
  }));
const NOTHING = { headers: 0, sections: 0, chunks: 0 };

describe("preview", () => {
  test("says what the panel's preview says, and writes nothing", async () => {
    const t = newT();
    const f = await seedTree(t);
    const out = await t.withIdentity(ADMIN).action(api.publishedChecklistImport.preview, { setId: f.set, text: TEXT });
    expect(out).toMatchObject({
      ok: true,
      alreadyHasChecklist: false,
      preview: {
        fileName: "Pasted checklist",
        format: "paste",
        sourceKind: "agentText",
        summary: "2 sections, 5 cards",
        canSave: true,
      },
    });
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("a soft hyphen or zero-width space is stripped and the paste is accepted", async () => {
    const t = newT();
    const f = await seedTree(t);
    const out = await t.withIdentity(ADMIN).action(api.publishedChecklistImport.preview, {
      setId: f.set,
      text: TEXT.replace("Soto", "So\u200Bto").replace("Judge", "Jud\u00ADge"),
    });
    expect(out).toMatchObject({ ok: true, preview: { summary: "2 sections, 5 cards", canSave: true } });
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("something that is not a set is refused", async () => {
    const t = newT();
    const f = await seedTree(t);
    const out = await t.withIdentity(ADMIN).action(api.publishedChecklistImport.preview, { setId: f.year, text: TEXT });
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("only be added to a set") });
  });
});

describe("import", () => {
  test("text is saved as the panel's parse reads it, stamped as an agent's text", async () => {
    const t = newT();
    const f = await seedTree(t);
    const out = await t.withIdentity(ADMIN).action(api.publishedChecklistImport.import, {
      setId: f.set,
      text: TEXT,
      fileName: "2026 Chrome list",
    });
    expect(out).toEqual({
      ok: true,
      fileName: "2026 Chrome list",
      format: "paste",
      sourceKind: "agentText",
      sectionCount: 2,
      rowCount: 5,
      summary: "2 sections, 5 cards",
    });
    const stored = await t.run(async (ctx) => {
      const [header] = await ctx.db.query("publishedChecklists").collect();
      const sections = await ctx.db
        .query("publishedChecklistSections")
        .withIndex("by_checklist_and_ordinal", (q) => q.eq("checklistId", header._id))
        .collect();
      const chunks = await ctx.db.query("publishedChecklistChunks").collect();
      return { header, sections, rows: chunks.flatMap((c) => c.rows) };
    });
    expect(stored.header).toMatchObject({
      status: "ready",
      fileName: "2026 Chrome list",
      format: "paste",
      sourceKind: "agentText",
      sectionCount: 2,
      rowCount: 5,
      createdByUserId: ADMIN.subject,
    });
    // The same sections and rows the panel's parse of the same text gives.
    const panel = readChecklistSections({ kind: "text", text: TEXT }, { setYear: "2026", nameTags: STARTING_NAME_TAGS });
    expect(stored.sections.map((s) => s.name)).toEqual(panel.sections.map((s) => s.name));
    expect(stored.rows.map((r) => [r.number, r.players, r.teams])).toEqual(
      panel.sections.flatMap((s) => s.rows.map((r) => [r.number, r.players, r.teams])),
    );
  });

  test("a set that already has a checklist is refused, in the action and in the write", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    expect(await who.action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT })).toMatchObject({ ok: true });
    const before = await sizes(t);
    const out = await who.action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT.replace("Soto", "Alonso") });
    expect(out).toEqual({ ok: false, message: CHECKLIST_ALREADY_THERE });
    expect(await sizes(t)).toEqual(before);
    const view = await who.action(api.publishedChecklistImport.preview, { setId: f.set, text: TEXT });
    expect(view).toMatchObject({ ok: true, alreadyHasChecklist: true });
  });

  test("a link says to paste the text instead while no host is proved, and writes nothing", async () => {
    const t = newT();
    const f = await seedTree(t);
    const out = await t.withIdentity(ADMIN).action(api.publishedChecklistImport.import, {
      setId: f.set,
      url: "https://www.topps.com/files/2026-chrome.xlsx",
    });
    expect(out).toEqual({ ok: false, message: "Paste the checklist's text instead." });
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("exactly one of text and link", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    for (const args of [{}, { text: TEXT, url: "https://x.test/a.csv" }]) {
      const out = await who.action(api.publishedChecklistImport.import, { setId: f.set, ...args });
      expect(out).toMatchObject({ ok: false, message: expect.stringContaining("either the checklist's text or a link") });
    }
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("nothing to save (no section heading) is refused in the panel's words", async () => {
    const t = newT();
    const f = await seedTree(t);
    const out = await t.withIdentity(ADMIN).action(api.publishedChecklistImport.import, {
      setId: f.set,
      text: "1\tJuan Soto\tNew York Mets\n2\tAaron Judge\tNew York Yankees",
    });
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("No sections found") });
    expect(await sizes(t)).toEqual(NOTHING);
  });
});

describe("S3: a refused read writes nothing, and a user reads one thing at a time", () => {
  test("every refused read leaves the tables as they were", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    for (const args of [
      { text: "   " },
      { text: "a".repeat(2 * 1024 * 1024 + 1) },
      { text: TEXT, fileName: "x​.csv" },
      { text: TEXT, fileName: "n".repeat(81) },
      { url: "https://files.test/a.pdf" },
    ]) {
      const out = await who.action(api.publishedChecklistImport.import, { setId: f.set, ...args });
      expect(out.ok).toBe(false);
    }
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("a second read while one is in flight is refused; the slot comes back when it ends", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    // A read of the same user's is in flight: its slot is taken.
    expect(await t.run((ctx) => takeChecklistRead(ctx, ADMIN.subject))).toBe(true);
    expect(await who.action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT })).toEqual({
      ok: false,
      message: READ_IN_FLIGHT,
    });
    expect(await who.action(api.publishedChecklistImport.preview, { setId: f.set, text: TEXT })).toEqual({
      ok: false,
      message: READ_IN_FLIGHT,
    });
    expect(await sizes(t)).toEqual(NOTHING);
    // Another user is not held up by it.
    const other = await t.withIdentity({ subject: "user_admin_b", role: "admin" }).action(
      api.publishedChecklistImport.preview,
      { setId: f.set, text: TEXT },
    );
    expect(other.ok).toBe(true);
    // When it ends, the next read runs.
    await t.run((ctx) => releaseChecklistRead(ctx, ADMIN.subject));
    expect(await who.action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT })).toMatchObject({ ok: true });
    // And that one gave its slot back too: a second, sequential read is not refused for the first.
    expect(await who.action(api.publishedChecklistImport.preview, { setId: f.set, text: TEXT })).toMatchObject({
      ok: true,
      alreadyHasChecklist: true,
    });
  });

  test("a refused read gives the slot back", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    expect(await who.action(api.publishedChecklistImport.import, { setId: f.set, text: " " })).toMatchObject({ ok: false });
    expect(await who.action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT })).toMatchObject({ ok: true });
  });
});

describe("who may call it", () => {
  test("signed out and a member are refused, and write nothing", async () => {
    const t = newT();
    const f = await seedTree(t);
    await expect(
      t.action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t.withIdentity(MEMBER).action(api.publishedChecklistImport.import, { setId: f.set, text: TEXT }),
    ).rejects.toThrow(/Admin access required/);
    await expect(
      t.withIdentity(MEMBER).action(api.publishedChecklistImport.preview, { setId: f.set, text: TEXT }),
    ).rejects.toThrow(/Admin access required/);
    expect(await sizes(t)).toEqual(NOTHING);
  });
});
