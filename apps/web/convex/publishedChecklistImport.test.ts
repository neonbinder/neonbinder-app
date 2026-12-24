/**
 * NEO-941 (D8) — the server's checklist import: text through `preview` and
 * `import`, a link refused while no host is proved, the D7 "never replace"
 * refusal, S3's three proofs (a refused read writes nothing; one read in flight
 * per user), and the stored result equal to what the panel's parse gives.
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { CHECKLIST_ALREADY_THERE } from "./publishedChecklists";
import { planChecklistBatches } from "./lib/publishedChecklistUpload";
import { readImportText } from "./lib/checklists/importRead";
import { MAX_CHECKLIST_BYTES, MAX_CHECKLIST_ROWS } from "./lib/publishedChecklistSections";
import { TEXT_TOO_BIG } from "./lib/checklists/pastedChecklistText";
import { READ_IN_FLIGHT, releaseChecklistRead, takeChecklistRead } from "./lib/checklists/readLimiter";
import { STARTING_NAME_TAGS } from "../lib/cards/staff-code-tokens";
import { readChecklistSections } from "../lib/checklists/read-checklist-file";

// Delegates to the real planner; one test makes it plan a call the server refuses, which no parse can produce.
vi.mock("./lib/publishedChecklistUpload", async (importOriginal) => {
  const real = await importOriginal<typeof import("./lib/publishedChecklistUpload")>();
  return { ...real, planChecklistBatches: vi.fn(real.planChecklistBatches) };
});

// Delegates to the real reader; one test pads a parse with more sections than the parser ever returns (it stops at the
// checklist's limit), to reach the server's own guard.
vi.mock("./lib/checklists/importRead", async (importOriginal) => {
  const real = await importOriginal<typeof import("./lib/checklists/importRead")>();
  return { ...real, readImportText: vi.fn(real.readImportText) };
});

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
      finished: true,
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

// ── NEO-941: a checklist sent in pieces of whole sections ──────────────────

const PIECE_STARS = ["FUTURE STARS", "FS-1\tJuan Soto\tNew York Mets", "FS-2\tAaron Judge\tNew York Yankees"].join("\n");
const PIECE_BASE = ["BASE SET", "1\tJuan Soto\tNew York Mets", "2\tAaron Judge\tNew York Yankees"].join("\n");
const PIECE_ROOKIES = ["ROOKIES", "R-1\tGunnar Henderson\tNew York Mets", "R-2\tJackson Holliday\tNew York Yankees"].join("\n");
const WHOLE = [PIECE_STARS, PIECE_BASE, PIECE_ROOKIES].join("\n");
const OTHER_ADMIN = { subject: "user_admin_b", role: "admin" };
const imp = api.publishedChecklistImport.import;
const prev = api.publishedChecklistImport.preview;

const headers = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("publishedChecklists").collect()).map((h) => ({
      status: h.status,
      by: h.createdByUserId,
      sourceKind: h.sourceKind,
      sectionCount: h.sectionCount,
      rowCount: h.rowCount,
    })),
  );

const storedSections = (t: T) =>
  t.run(async (ctx) => {
    const all = await ctx.db.query("publishedChecklistSections").collect();
    return all.sort((a, b) => a.ordinal - b.ordinal).map((s) => [s.name, s.rowCount] as const);
  });

const collision = (name: string) =>
  `A section named "${name}" is already saved with different cards. Send the first piece again and put sections that share a heading together in one piece.`;
const PARTLY_STORED =
  "Some of this piece's sections are already saved and some are not, so it is only partly stored. Send the first piece again to start over. Send sections that share a heading together in one piece.";

describe("a checklist sent in pieces", () => {
  test("first, next, last build one ready agentText checklist with summed counts, equal to the whole paste", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    const one = await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first", fileName: "Pieces" });
    expect(one).toEqual({
      ok: true,
      fileName: "Pieces",
      format: "paste",
      sourceKind: "agentText",
      sectionCount: 1,
      rowCount: 2,
      summary: "1 section, 2 cards",
      finished: false,
    });
    expect(await headers(t)).toEqual([
      { status: "uploading", by: ADMIN.subject, sourceKind: "agentText", sectionCount: 1, rowCount: 2 },
    ]);
    const two = await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(two).toMatchObject({ ok: true, sectionCount: 2, rowCount: 4, summary: "1 section, 2 cards", finished: false });
    const three = await who.action(imp, { setId: f.set, text: PIECE_ROOKIES, piece: "last" });
    expect(three).toMatchObject({ ok: true, sectionCount: 3, rowCount: 6, summary: "1 section, 2 cards", finished: true });
    expect(await headers(t)).toEqual([
      { status: "ready", by: ADMIN.subject, sourceKind: "agentText", sectionCount: 3, rowCount: 6 },
    ]);

    // The same sections, in the same order, with the same rows as one whole paste of the same text.
    const pieces = await t.run(async (ctx) => {
      const [header] = await ctx.db.query("publishedChecklists").collect();
      const sections = await ctx.db
        .query("publishedChecklistSections")
        .withIndex("by_checklist_and_ordinal", (q) => q.eq("checklistId", header._id))
        .collect();
      const chunks = await ctx.db.query("publishedChecklistChunks").collect();
      return {
        names: sections.map((s) => [s.ordinal, s.name, s.rowCount]),
        rows: chunks.flatMap((c) => c.rows.map((r) => [r.number, r.players, r.teams])),
      };
    });
    const panel = readChecklistSections({ kind: "text", text: WHOLE }, { setYear: "2026", nameTags: STARTING_NAME_TAGS });
    expect(pieces.names).toEqual(panel.sections.map((s, i) => [i, s.name, s.rows.length]));
    expect(pieces.rows).toEqual(panel.sections.flatMap((s) => s.rows.map((r) => [r.number, r.players, r.teams])));
  });

  test("the pieces' own sections can be one or several, and a first piece alone stores nothing visible", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: [PIECE_STARS, PIECE_BASE].join("\n"), piece: "first" });
    expect(await who.query(api.publishedChecklists.getForSet, { setId: f.set })).toBeNull();
    expect(await who.action(imp, { setId: f.set, text: PIECE_ROOKIES, piece: "last" })).toMatchObject({
      ok: true,
      sectionCount: 3,
      finished: true,
    });
    expect(await who.query(api.publishedChecklists.getForSet, { setId: f.set })).not.toBeNull();
  });

  test("next and last with no open upload are refused, and write nothing", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece })).toEqual({
        ok: false,
        message: 'No checklist upload of yours is open on this set. Send the first piece with piece "first".',
      });
    }
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("another admin's open upload is never added to, and is left as it was", async () => {
    const t = newT();
    const f = await seedTree(t);
    await t.withIdentity(ADMIN).action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const before = await headers(t);
    const out = await t.withIdentity(OTHER_ADMIN).action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("No checklist upload of yours is open") });
    expect(await headers(t)).toEqual(before);
    expect(await storedSections(t)).toEqual([["FUTURE STARS", 2]]);
  });

  test("the same user's browser upload (no sourceKind) is never added to", async () => {
    const t = newT();
    const f = await seedTree(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("publishedChecklists", {
        setId: f.set,
        status: "uploading",
        fileName: "browser.csv",
        format: "csv",
        createdByUserId: ADMIN.subject,
        startedAt: NOW,
        lastActivityAt: NOW,
        sectionCount: 0,
        rowCount: 0,
        byteSize: 0,
      });
    });
    const out = await t.withIdentity(ADMIN).action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("No checklist upload of yours is open") });
    expect(await sizes(t)).toEqual({ headers: 1, sections: 0, chunks: 0 });
  });

  test("a piece after the checklist is finished gets CHECKLIST_ALREADY_THERE, whatever its kind", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "last" });
    const before = await sizes(t);
    for (const piece of ["first", "next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: PIECE_ROOKIES, piece })).toEqual({
        ok: false,
        message: CHECKLIST_ALREADY_THERE,
      });
    }
    expect(await sizes(t)).toEqual(before);
  });

  test("a section already received is refused, and the counts do not change", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const before = await headers(t);
    // A resend of the same piece.
    const resend = await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "next" });
    expect(resend).toEqual({
      ok: false,
      message:
        'Section "FUTURE STARS" already arrived in an earlier piece. Send each section once; if this piece was already saved, send the next one.',
    });
    // The same heading with different spacing and different cards, and a new section beside it: a different section
    // under the same heading, so it is refused as a collision (it would be skipped), and nothing is written.
    const folded = await who.action(imp, {
      setId: f.set,
      text: ["FUTURE   STARS", "FS-9\tA Guy\tNew York Mets"].join("\n") + "\n" + PIECE_ROOKIES,
      piece: "last",
    });
    expect(folded).toEqual({ ok: false, message: collision("FUTURE STARS") });
    // The same heading with the same cards, and a new section beside it: the resent section is held and one is
    // new, so it is only partly stored and the agent is told to start over.
    const mixed = await who.action(imp, {
      setId: f.set,
      text: [PIECE_STARS.replace("FUTURE STARS", "FUTURE   STARS"), PIECE_ROOKIES].join("\n"),
      piece: "last",
    });
    expect(mixed).toEqual({ ok: false, message: PARTLY_STORED });
    expect(await headers(t)).toEqual(before);
    expect(await storedSections(t)).toEqual([["FUTURE STARS", 2]]);
    // A fresh section is still accepted afterwards.
    expect(await who.action(imp, { setId: f.set, text: PIECE_ROOKIES, piece: "last" })).toMatchObject({
      ok: true,
      sectionCount: 2,
      finished: true,
    });
  });

  test("a heading printed under two variant types, sent in different pieces, is refused (a whole paste renames the second)", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    const stars = (group: string) =>
      [
        group,
        "STARS",
        `${group[0]}-1\tJuan Soto\tNew York Mets`,
        `${group[0]}-2\tAaron Judge\tNew York Yankees`,
        `${group[0]}-3\tGunnar Henderson\tNew York Mets`,
      ].join("\n");
    expect(await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "first" })).toMatchObject({ ok: true, sectionCount: 1 });
    // The second type's piece holds the colliding heading and another section: the held one has different cards, so it
    // is refused as a collision and nothing more is written.
    const out = await who.action(imp, { setId: f.set, text: [stars("PARALLEL"), PIECE_ROOKIES].join("\n"), piece: "last" });
    expect(out).toEqual({ ok: false, message: collision("STARS") });
    expect(await storedSections(t)).toEqual([["STARS", 3]]);
    // Starting over works.
    expect(await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "first" })).toMatchObject({ ok: true, sectionCount: 1 });
    // Sent in one piece, the same two types store both, the second named by its group.
    const t2 = newT();
    const f2 = await seedTree(t2);
    expect(
      await t2.withIdentity(ADMIN).action(imp, { setId: f2.set, text: [stars("INSERT"), stars("PARALLEL")].join("\n"), piece: "first" }),
    ).toMatchObject({ ok: true, sectionCount: 2, rowCount: 6 });
    expect(await storedSections(t2)).toEqual([["STARS", 3], ["PARALLEL STARS", 3]]);
  });

  test("a piece holding only a heading that is already stored with different cards is refused as a collision, not as a resend", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    const stars = (group: string) =>
      [
        group,
        "STARS",
        `${group[0]}-1\tJuan Soto\tNew York Mets`,
        `${group[0]}-2\tAaron Judge\tNew York Yankees`,
        `${group[0]}-3\tGunnar Henderson\tNew York Mets`,
      ].join("\n");
    await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "first" });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    // A different variant type's STARS, alone in its piece, whether `next` or `last`.
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: stars("PARALLEL"), piece })).toEqual({
        ok: false,
        message: collision("STARS"),
      });
    }
    // The same heading with the same number of rows but one different card is still a collision.
    const oneOff = stars("INSERT").replace("Gunnar Henderson", "Jackson Holliday");
    expect(await who.action(imp, { setId: f.set, text: oneOff, piece: "next" })).toEqual({
      ok: false,
      message: collision("STARS"),
    });
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
    // A true, exact resend of it is still the "already arrived" refusal.
    expect(await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "next" })).toEqual({
      ok: false,
      message:
        'Section "STARS" already arrived in an earlier piece. Send each section once; if this piece was already saved, send the next one.',
    });
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
  });

  test("the same cards under two variant types, sent in separate pieces, are a collision, not a resend", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    // Identical card lists under one heading; only the group (the variant type) differs.
    const stars = (group: string) =>
      [group, "STARS", "1\tJuan Soto\tNew York Mets", "2\tAaron Judge\tNew York Yankees"].join("\n");
    expect(await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "first" })).toMatchObject({ ok: true, sectionCount: 1 });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: stars("PARALLEL"), piece })).toEqual({
        ok: false,
        message: collision("STARS"),
      });
    }
    // The same group's resend is still a resend, and a resent `last` finishes the upload.
    expect(await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "next" })).toEqual({
      ok: false,
      message:
        'Section "STARS" already arrived in an earlier piece. Send each section once; if this piece was already saved, send the next one.',
    });
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
    expect(await who.action(imp, { setId: f.set, text: stars("INSERT"), piece: "last" })).toMatchObject({
      ok: true,
      finished: true,
      sectionCount: 1,
      rowCount: 2,
    });
  });

  test("a section that differs from the stored one in a single field (its print run) is a collision, not a resend", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    // The stored section's second card carries a print run the resent text does not; every other field is equal.
    await t.run(async (ctx) => {
      const chunk = (await ctx.db.query("publishedChecklistChunks").collect())[0];
      await ctx.db.patch(chunk._id, { rows: chunk.rows.map((r, i) => (i === 1 ? { ...r, printRun: 5 } : r)) });
    });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: PIECE_STARS, piece })).toEqual({
        ok: false,
        message: collision("FUTURE STARS"),
      });
    }
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
  });

  test("a resent last piece whose sections are all stored finishes an upload that never finished", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    // The last piece's sections landed but its finish never reached the server: the same as a `next` piece.
    await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect((await headers(t)).map((h) => h.status)).toEqual(["uploading"]);
    // Sent again as the last piece, it finishes with what arrived instead of saying "send the next one".
    expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "last" })).toEqual({
      ok: true,
      fileName: expect.any(String),
      format: "paste",
      sourceKind: "agentText",
      sectionCount: 2,
      rowCount: 4,
      summary: "1 section, 2 cards",
      finished: true,
    });
    expect((await headers(t)).map((h) => [h.status, h.sectionCount, h.rowCount])).toEqual([["ready", 2, 4]]);
    expect(await who.query(api.publishedChecklists.getForSet, { setId: f.set })).not.toBeNull();
    // And once stored, a further resend is refused as before.
    expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "last" })).toEqual({
      ok: false,
      message: CHECKLIST_ALREADY_THERE,
    });
  });

  test("an earlier piece resent as the last piece is refused and does not finish the upload", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    // Piece 1 again, labelled last: its section is stored, but it is not the upload's final one.
    expect(await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "last" })).toEqual({
      ok: false,
      message:
        'Section "FUTURE STARS" already arrived in an earlier piece. Send each section once; if this piece was already saved, send the next one.',
    });
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
    expect((await headers(t)).map((h) => h.status)).toEqual(["uploading"]);
    expect(await who.query(api.publishedChecklists.getForSet, { setId: f.set })).toBeNull();
    // The true last piece, resent, still finishes it.
    expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "last" })).toMatchObject({
      ok: true,
      sectionCount: 2,
      finished: true,
    });
    expect((await headers(t)).map((h) => h.status)).toEqual(["ready"]);
  });

  test("a resent last piece is refused when the set became ready between the resend and the finish", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    const other = t.withIdentity({ subject: "user_admin_b", role: "admin" });
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    const before = await headers(t);
    // The resend passes the action's early look (no checklist yet); while it reads, another admin stores one.
    vi.mocked(readImportText).mockImplementationOnce(((...args: Parameters<typeof readImportText>) =>
      (async () => {
        await other.action(imp, { setId: f.set, text: PIECE_ROOKIES, piece: "first" });
        await other.action(imp, { setId: f.set, text: PIECE_BASE, piece: "last" });
        return vi.mocked(readImportText).getMockImplementation()!(...args);
      })()) as unknown as typeof readImportText);
    expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "last" })).toEqual({
      ok: false,
      message: CHECKLIST_ALREADY_THERE,
    });
    // This upload stayed unfinished; the other admin's checklist is the one that is stored.
    expect((await headers(t)).map((h) => h.status).sort()).toEqual(["ready", "uploading"]);
    expect((await headers(t)).filter((h) => h.status === "uploading")).toEqual(
      before.filter((h) => h.status === "uploading"),
    );
  });

  test("a piece over the section limit is refused before any held section is looked up", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    // The parser stops at the limit, so the reader is made to hand back 1,001 sections. The first one's heading is
    // held with different cards: were the held sections looked up first, this would be the collision refusal.
    const colliding = ["FUTURE STARS", "FS-9\tA Guy\tNew York Mets"].join("\n");
    for (const piece of ["next", "last"] as const) {
      vi.mocked(readImportText).mockImplementationOnce((...args) => {
        const real = vi.mocked(readImportText).getMockImplementation()!(...args);
        if (!real.ok) return real;
        const [first] = real.parsed.sections;
        const rest = Array.from({ length: 1000 }, (_, i) => ({
          name: `SECTION ${i + 1}`,
          rows: [{ ...first.rows[0], number: `${i + 1}` }],
        }));
        return { ...real, parsed: { ...real.parsed, sections: [first, ...rest] } };
      });
      expect(await who.action(imp, { setId: f.set, text: colliding, piece })).toEqual({
        ok: false,
        message: "That's more than 1,000 sections, more than one set holds. Upload just this set's checklist.",
      });
    }
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
    // Without the padding the same text is the collision it is.
    expect(await who.action(imp, { setId: f.set, text: colliding, piece: "next" })).toEqual({
      ok: false,
      message: collision("FUTURE STARS"),
    });
  });

  test("a piece holding a section `addSections` would refuse is refused up front, with none of its sections stored", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    // 101 sections plan as two `addSections` calls; the last one is the bad one, so without the up-front check the
    // first call would land 100 sections before the second refused. No parse yields such a section, so the reader is
    // made to hand one back.
    const fix = " Fix it in the file, then upload it again.";
    type Damage = (s: { name: string; group?: string; rows: unknown[] }, row: unknown) => void;
    const cases: Array<[string, Damage]> = [
      [
        `Row 1 of section “SECTION 101” has a card number with characters a card number never has.${fix}`,
        (s, row) => void (s.rows = [{ ...(row as object), number: "1!" }]),
      ],
      [`Section “SECTION 101” has no rows.${fix}`, (s) => void (s.rows = [])],
      [
        "“SECTION 101” has 2,001 cards, and one section holds up to 2,000. Split it in the file, then upload it again.",
        (s, row) => void (s.rows = Array.from({ length: 2001 }, () => row)),
      ],
      [
        `Section 102's name has a hidden direction or zero-width character in it.${fix}`,
        (s) => void (s.name = "BAD\u200bNAME"),
      ],
      [`The group of section “SECTION 101” is over 120 characters.${fix}`, (s) => void (s.group = "G".repeat(121))],
    ];
    const many = Array.from({ length: 101 }, (_, i) => `SECTION ${i + 1}\n${i + 1}\tPlayer ${i + 1}\tNew York Mets`).join("\n");
    for (const [message, damage] of cases) {
      for (const piece of ["next", "last"] as const) {
        vi.mocked(readImportText).mockImplementationOnce((...args) => {
          const real = vi.mocked(readImportText).getMockImplementation()!(...args);
          if (!real.ok) return real;
          const sections = real.parsed.sections.map((s) => ({ ...s }));
          damage(sections[100] as never, sections[100].rows[0]);
          return { ...real, parsed: { ...real.parsed, sections } };
        });
        expect(await who.action(imp, { setId: f.set, text: many, piece })).toEqual({ ok: false, message });
        expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
      }
    }
  });

  test("a piece that would take the rows past the checklist's limit is refused with the row-limit sentence, and writes nothing", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    await t.run(async (ctx) => {
      const [h] = await ctx.db.query("publishedChecklists").collect();
      await ctx.db.patch(h._id, { rowCount: MAX_CHECKLIST_ROWS });
    });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece })).toEqual({
        ok: false,
        message: "That's more than 50,000 cards, more than one set holds. Upload just this set's checklist.",
      });
    }
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
    // A piece of two `addSections` calls whose first call fits and whose second goes over: refused before the first
    // lands (the server alone would store that first call and then stop).
    await t.run(async (ctx) => {
      const [h] = await ctx.db.query("publishedChecklists").collect();
      await ctx.db.patch(h._id, { rowCount: MAX_CHECKLIST_ROWS - 100 });
    });
    const two = Array.from({ length: 101 }, (_, i) => `SECTION ${i + 1}\n${i + 1}\tPlayer ${i + 1}\tNew York Mets`).join("\n");
    const beforeTwo = { headers: await headers(t), sizes: await sizes(t) };
    expect(await who.action(imp, { setId: f.set, text: two, piece: "next" })).toEqual({
      ok: false,
      message: "That's more than 50,000 cards, more than one set holds. Upload just this set's checklist.",
    });
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(beforeTwo);
  });

  test("a next piece that takes several addSections calls lands its sections in order, after the ones already received", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    // 101 sections take two `addSections` calls (a call holds 100 sections): the second starts at batch ordinal 100.
    const many = Array.from({ length: 101 }, (_, i) => `SECTION ${i + 1}\n${i + 1}\tPlayer ${i + 1}\tNew York Mets`).join("\n");
    expect(await who.action(imp, { setId: f.set, text: many, piece: "next" })).toMatchObject({
      ok: true,
      sectionCount: 102,
      rowCount: 103,
      finished: false,
    });
    const stored = await t.run(async (ctx) => {
      const [h] = await ctx.db.query("publishedChecklists").collect();
      const sections = await ctx.db
        .query("publishedChecklistSections")
        .withIndex("by_checklist_and_ordinal", (q) => q.eq("checklistId", h._id))
        .collect();
      return { header: h, ordinals: sections.map((s) => s.ordinal), names: sections.map((s) => s.name) };
    });
    expect(stored.ordinals).toEqual(Array.from({ length: 102 }, (_, i) => i));
    expect(stored.names).toEqual(["FUTURE STARS", ...Array.from({ length: 101 }, (_, i) => `SECTION ${i + 1}`)]);
    expect(stored.header).toMatchObject({ status: "uploading", sectionCount: 102, rowCount: 103 });
    // And the last piece after it finishes with the summed counts.
    expect(await who.action(imp, { setId: f.set, text: PIECE_ROOKIES, piece: "last" })).toMatchObject({
      ok: true,
      sectionCount: 103,
      rowCount: 105,
      finished: true,
    });
  });

  test("a piece the save refuses part way is refused with the save-failure message, and the upload is not finished", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const before = { headers: await headers(t), sizes: await sizes(t) };
    // No parse yields a call the server refuses, so the planner is made to start the batch at the wrong ordinal:
    // `addSections` throws, inside the save's try.
    for (const piece of ["next", "last"] as const) {
      vi.mocked(planChecklistBatches).mockImplementationOnce((sections, limits) =>
        planChecklistBatches.getMockImplementation()!(sections, limits).map((b) => ({ ...b, firstOrdinal: 5 })),
      );
      expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece })).toEqual({
        ok: false,
        message: "The save stopped partway. Try again and we'll pick up where it left off.",
      });
    }
    // Nothing of the refused calls landed, and the upload is still open (not finished).
    expect({ headers: await headers(t), sizes: await sizes(t) }).toEqual(before);
    expect((await headers(t)).map((h) => h.status)).toEqual(["uploading"]);
    expect(await who.query(api.publishedChecklists.getForSet, { setId: f.set })).toBeNull();
  });

  test("a piece that half-landed is refused when resent, with the start-over message and nothing written", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    // 101 sections take two `addSections` calls (a call holds 100). The action stopped after the first of them:
    // the 101st section, and the counts that went with it, never landed.
    const many = Array.from({ length: 101 }, (_, i) => `SECTION ${i + 1}\n${i + 1}\tPlayer ${i + 1}\tNew York Mets`).join("\n");
    expect(await who.action(imp, { setId: f.set, text: many, piece: "next" })).toMatchObject({ ok: true, sectionCount: 102 });
    await t.run(async (ctx) => {
      const last = await ctx.db
        .query("publishedChecklistSections")
        .collect()
        .then((all) => all.find((s) => s.name === "SECTION 101")!);
      for (const chunk of await ctx.db.query("publishedChecklistChunks").collect()) {
        if (chunk.sectionId === last._id) await ctx.db.delete(chunk._id);
      }
      await ctx.db.delete(last._id);
      const [h] = await ctx.db.query("publishedChecklists").collect();
      await ctx.db.patch(h._id, { sectionCount: h.sectionCount - 1, rowCount: h.rowCount - 1, byteSize: h.byteSize - last.byteSize });
    });
    const before = { headers: await headers(t), sections: await sizes(t) };
    expect(await who.action(imp, { setId: f.set, text: many, piece: "next" })).toEqual({ ok: false, message: PARTLY_STORED });
    expect(await who.action(imp, { setId: f.set, text: many, piece: "last" })).toEqual({ ok: false, message: PARTLY_STORED });
    expect({ headers: await headers(t), sections: await sizes(t) }).toEqual(before);
    // The first piece again starts over, as the message says.
    expect(await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" })).toMatchObject({ ok: true, sectionCount: 1 });
    expect((await headers(t)).map((h) => [h.status, h.sectionCount])).toEqual([
      ["retired", 101],
      ["uploading", 1],
    ]);
  });

  test("a next or last piece that starts under no heading is refused, with the count", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const headless = ["FS-3\tA Guy\tNew York Mets", "FS-4\tB Guy\tNew York Mets", PIECE_BASE].join("\n");
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: headless, piece })).toEqual({
        ok: false,
        message:
          "2 card lines in this piece sit under no section heading, so it starts partway through a section. Start each piece at a section heading (for a table, repeat its column header line).",
      });
    }
    expect(await headers(t)).toEqual([
      { status: "uploading", by: ADMIN.subject, sourceKind: "agentText", sectionCount: 1, rowCount: 2 },
    ]);
  });

  test("a first piece with leading card lines saves as a whole paste of it does", async () => {
    const t = newT();
    const f = await seedTree(t);
    const text = ["FS-0\tA Guy\tNew York Mets", PIECE_STARS].join("\n");
    const whole = await t.withIdentity(ADMIN).action(imp, { setId: f.set, text });
    expect(whole).toMatchObject({ ok: true, sectionCount: 1, rowCount: 2 });
    const t2 = newT();
    const f2 = await seedTree(t2);
    const first = await t2.withIdentity(ADMIN).action(imp, { setId: f2.set, text, piece: "first" });
    expect(first).toMatchObject({ ok: true, sectionCount: 1, rowCount: 2, finished: false });
  });

  test("a piece over the text limit is refused as a whole paste is; a piece with a link is refused", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    expect(await who.action(imp, { setId: f.set, text: "a".repeat(2 * 1024 * 1024 + 1), piece: "first" })).toEqual({
      ok: false,
      message: TEXT_TOO_BIG,
    });
    expect(await who.action(imp, { setId: f.set, url: "https://files.test/a.csv", piece: "first" })).toEqual({
      ok: false,
      message: "A link is read whole; send pieces as text.",
    });
    expect(await sizes(t)).toEqual(NOTHING);
  });

  test("a second first piece retires the caller's earlier pieces and starts again", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "first" })).toMatchObject({
      ok: true,
      sectionCount: 1,
      rowCount: 2,
    });
    expect((await headers(t)).map((h) => [h.status, h.sectionCount])).toEqual([
      ["retired", 2],
      ["uploading", 1],
    ]);
    // The old section is free to arrive again, in the new upload.
    expect(await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "last" })).toMatchObject({
      ok: true,
      sectionCount: 2,
      finished: true,
    });
  });

  test("a piece that would take the totals past a limit is refused before anything is written", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    // The open upload says it already holds the most sections one checklist may.
    await t.run(async (ctx) => {
      const [h] = await ctx.db.query("publishedChecklists").collect();
      await ctx.db.patch(h._id, { sectionCount: 1_000 });
    });
    const before = await sizes(t);
    const out = await who.action(imp, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("more than 1,000 sections") });
    expect(await sizes(t)).toEqual(before);
  });

  test("a piece that would take the bytes past the checklist's limit is refused before anything is written", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    // The open upload says it already holds all but one byte of what one checklist may.
    await t.run(async (ctx) => {
      const [h] = await ctx.db.query("publishedChecklists").collect();
      await ctx.db.patch(h._id, { byteSize: MAX_CHECKLIST_BYTES - 1 });
    });
    const before = await sizes(t);
    for (const piece of ["next", "last"] as const) {
      expect(await who.action(imp, { setId: f.set, text: PIECE_BASE, piece })).toEqual({
        ok: false,
        message: "This checklist is too big to keep. Leave out the sections this set doesn't need, then upload it again.",
      });
    }
    expect(await sizes(t)).toEqual(before);
  });

  test("one read in flight per user applies to a piece, and the slot comes back", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    expect(await t.run((ctx) => takeChecklistRead(ctx, ADMIN.subject))).toBe(true);
    expect(await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" })).toEqual({
      ok: false,
      message: READ_IN_FLIGHT,
    });
    expect(await who.action(prev, { setId: f.set, text: PIECE_STARS, piece: "first" })).toEqual({
      ok: false,
      message: READ_IN_FLIGHT,
    });
    expect(await sizes(t)).toEqual(NOTHING);
    await t.run((ctx) => releaseChecklistRead(ctx, ADMIN.subject));
    expect(await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" })).toMatchObject({ ok: true });
  });

  test("the preview of a piece: what has been received, and the headless problem", async () => {
    const t = newT();
    const f = await seedTree(t);
    const who = t.withIdentity(ADMIN);
    const first = await who.action(prev, { setId: f.set, text: PIECE_STARS, piece: "first" });
    expect(first).toMatchObject({ ok: true, preview: { canSave: true, summary: "1 section, 2 cards" } });
    expect(first).not.toHaveProperty("received");
    // A preview writes nothing, a whole preview has no `received` either.
    expect(await sizes(t)).toEqual(NOTHING);
    await who.action(imp, { setId: f.set, text: PIECE_STARS, piece: "first" });
    const next = await who.action(prev, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(next).toMatchObject({ ok: true, received: { sectionCount: 1, rowCount: 2 }, preview: { canSave: true } });
    const headless = await who.action(prev, {
      setId: f.set,
      text: ["FS-3\tA Guy\tNew York Mets", PIECE_BASE].join("\n"),
      piece: "last",
    });
    expect(headless).toMatchObject({
      ok: true,
      received: { sectionCount: 1, rowCount: 2 },
      preview: { canSave: false, problem: expect.stringContaining("1 card line in this piece sits under no section heading") },
    });
    expect(await who.action(prev, { setId: f.set, text: PIECE_BASE })).not.toHaveProperty("received");
    // Another admin's preview of a next piece sees nothing received.
    const other = await t.withIdentity(OTHER_ADMIN).action(prev, { setId: f.set, text: PIECE_BASE, piece: "next" });
    expect(other).not.toHaveProperty("received");
  });
});
