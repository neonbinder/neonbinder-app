/**
 * NEO-1002 / NEO-1016 / NEO-1086 / NEO-1094 — `set_questions`, `set_answer`, `set_cards`, `card_edit_preview`,
 * `card_edit` and `set_update_cards` against the REAL Convex functions (convex-test): each argument goes through
 * the tool's own input schema, as the server puts it, and each tool runs with the admin's own identity.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { CARD_EDIT_LIMITS, CHECKLIST_CHANGED } from "../cardEdits";
import { syncCardPlayerLinks } from "../cardPlayerLinks";
import { QUESTION_KEY_MAX } from "../lib/tidyQuestions";
import { cancelScheduled } from "../../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, stampGeneratedTitle } from "../../lib/testing/tidy-world";
import { toolByName, type WriteClient, type WriteToolContext } from "./registry";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

const ADMIN = { subject: "admin_neo1115_built_cards", role: "admin" };
const REF_SENTINEL = "MARKET_SENTINEL_ref_4c2a";
const SLOT_SENTINEL = "MARKET_SENTINEL_slot_9b7e";
const limits = { ...CARD_EDIT_LIMITS };

type T = ReturnType<typeof convexTest>;

let live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  Object.assign(CARD_EDIT_LIMITS, limits);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The tool as the server runs it: the input schema first, then `run` under the admin's identity. */
async function runTool(t: T, name: string, args: Record<string, unknown>) {
  const tool = toolByName(name)!;
  const client = t.withIdentity(ADMIN) as unknown as WriteClient;
  const ctx: WriteToolContext = { feedbackOffered: false, convex: async () => client };
  const out = await tool.run(z.object(tool.inputSchema).parse(args) as Record<string, unknown>, ctx);
  // What the server validates a result against before it is sent.
  if (tool.outputSchema) z.object(tool.outputSchema).parse(out.structured);
  return { text: out.text, out: out.structured as Record<string, any> };
}

const cardsOf = (t: T) => t.run((ctx) => ctx.db.query("cardChecklist").collect());

describe("set_questions, a page at a time", () => {
  /** Three checklists whose cards ask names (with a team) and one name still waiting for its lookup. */
  async function asking(t: T) {
    return t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
      let n = 0;
      for (const leaf of [w.base, w.insert, w.parallel]) {
        for (const name of ["Abe", "Bea", "Cal", "Dot"]) {
          n += 1;
          await printCard(ctx, w, {
            leaf,
            number: String(n),
            pendingPlayerNames: [`${name} Number${"abcdefghijkl"[n - 1]}`],
            extra: { teamOnCardIds: [w.padres] },
          });
        }
      }
      // Listed by a marketplace with no team yet: it waits.
      await printCard(ctx, w, {
        number: "40",
        pendingPlayerNames: ["Wes Waiting"],
        extra: { platformData: { bsc: { ref: REF_SENTINEL } } },
      });
      return w;
    });
  }

  async function everyPage(t: T, args: Record<string, unknown>) {
    const pages: Array<Record<string, any>> = [];
    let cursor: string | undefined;
    for (let i = 0; i < 100; i += 1) {
      const { out } = await runTool(t, "set_questions", { ...args, ...(cursor ? { cursor } : {}) });
      pages.push(out);
      if (out.complete) break;
      expect(out.continueCursor).not.toBe(cursor);
      cursor = out.continueCursor;
    }
    expect(pages[pages.length - 1].complete).toBe(true);
    return pages;
  }
  const keysOf = (pages: Array<Record<string, any>>) => pages.flatMap((p) => p.questions.map((q: { key: string }) => q.key));

  test("pages of one, two and five questions reach the same questions as one page, and lose none", async () => {
    const t = newT();
    const w = await asking(t);
    const whole = await runTool(t, "set_questions", { setId: w.set, limit: 500 });
    const all = whole.out.questions.map((q: { key: string }) => q.key);
    expect(all).toHaveLength(12);
    expect(whole.out.counts.namesAwaitingLookup).toBe(1);
    for (const limit of [1, 2, 5]) {
      const pages = await everyPage(t, { setId: w.set, limit });
      expect(pages.length, `limit ${limit}`).toBeGreaterThan(1);
      expect(new Set(keysOf(pages)), `limit ${limit}`).toEqual(new Set(all));
      for (const page of pages) expect(page.questions.length).toBeLessThanOrEqual(limit);
    }
  });

  test("rowId reads one row, rows false leaves the row list out, includeWaiting adds the waiting name", async () => {
    const t = newT();
    const w = await asking(t);
    const one = await runTool(t, "set_questions", { setId: w.set, rowId: w.insert });
    expect(one.out.leaves.map((l: { leafId: string }) => l.leafId)).toEqual([w.insert]);
    expect(one.out.questions).toHaveLength(4);
    const bare = await runTool(t, "set_questions", { setId: w.set, rows: false });
    expect(bare.out.leaves).toEqual([]);
    expect(bare.out.questions).toHaveLength(12);
    const waiting = await runTool(t, "set_questions", { setId: w.set, includeWaiting: true });
    expect(waiting.out.questions.find((q: { printed?: string }) => q.printed === "Wes Waiting")).toMatchObject({
      awaiting: true,
    });
    const pink = await runTool(t, "set_questions", { setId: w.set, mustFix: true });
    expect(pink.out.questions.every((q: { level: string }) => q.level === "fix")).toBe(true);
    const counts = await runTool(t, "set_questions", { setId: w.set, limit: 0 });
    expect(counts.out.questions).toEqual([]);
    expect(counts.out.counts.questions).toBe(12);
    for (const result of [one, bare, waiting, pink, counts]) expect(result.text).not.toContain(REF_SENTINEL);
  });

  test("a key shortened for a very long printed name is accepted back, and the name is repaired", async () => {
    const t = newT();
    const printed = `Bartholomew ${"Featherstonehaugh ".repeat(16)}Quill`;
    const w = await t.run(async (ctx) => {
      const seeded = await seedTidyWorld(ctx);
      await ctx.db.patch(seeded.set, { children: [seeded.base] });
      await printCard(ctx, seeded, {
        number: "1",
        pendingPlayerNames: [printed],
        extra: { teamOnCardIds: [seeded.padres] },
      });
      return seeded;
    });

    const asked = await runTool(t, "set_questions", { setId: w.set });
    const question = asked.out.questions[0];
    expect(question.printed).toBe(printed);
    // The whole key would be `player|<name>|<sport>`, past what an answer may echo.
    expect(`player|${printed}|${question.sportId}`.length).toBeGreaterThan(QUESTION_KEY_MAX);
    expect(question.key.length).toBeLessThanOrEqual(QUESTION_KEY_MAX);
    const cardId = question.cards[0].cardId;
    const answers = [{ kind: "editNames", key: question.key, cardIds: [cardId], cardId, text: "Bart Quill" }];

    const preview = await runTool(t, "set_answer_preview", { setId: w.set, answers });
    expect(preview.out.results).toEqual([expect.objectContaining({ key: question.key, status: "applied" })]);
    expect((await cardsOf(t))[0].pendingPlayerNames).toEqual([printed]);

    const applied = await runTool(t, "set_answer", { setId: w.set, answers });
    expect(applied.out.results).toEqual([expect.objectContaining({ key: question.key, status: "applied" })]);
    expect((await cardsOf(t))[0].pendingPlayerNames).toEqual(["Bart Quill"]);
  });
});

describe("the built-card tools", () => {
  /** Three built cards on the Base, each linked to a marketplace by values no tool may return. */
  async function built(t: T) {
    return t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await ctx.db.patch(w.set, { children: [w.base] });
      await ctx.db.patch(w.base, {
        features: { era: "Modern" },
        platformData: { bsc: { [SLOT_SENTINEL]: REF_SENTINEL } },
      });
      const cards: Array<Id<"cardChecklist">> = [];
      for (const [i, name] of ["Abe Alpha", "Bea Bravo", "Cal Charlie"].entries()) {
        const player = await addPlayer(ctx, w, name);
        const id = await printCard(ctx, w, {
          number: String(i + 1),
          pendingPlayerNames: [],
          extra: {
            cardName: name,
            playerIds: [player],
            playerLinks: [{ playerId: player, nameOnCard: name }],
            teamOnCardIds: [w.padres],
            platformData: { bsc: { ref: `${REF_SENTINEL}_${i}` } },
          },
        });
        await syncCardPlayerLinks(ctx, id, [player], w.sport);
        await stampGeneratedTitle(ctx, id);
        cards.push(id);
      }
      return { ...w, cards };
    });
  }
  const clean = (text: string) => {
    expect(text).not.toContain("MARKET_SENTINEL");
    expect(text).not.toMatch(/platformData|platformValue/);
  };

  test("set_cards reads every card a page at a time, and says only whether each is linked", async () => {
    const t = newT();
    const w = await built(t);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const { text, out } = await runTool(t, "set_cards", { setId: w.set, limit: 1, ...(cursor ? { cursor } : {}) });
      clean(text);
      for (const card of out.cards) {
        expect(card.linked).toEqual({ bsc: true, sportlots: false });
        seen.push(card.cardId);
      }
      cursor = out.continueCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(w.cards);
  });

  test("card_edit_preview pages to the end and writes nothing; card_edit starts over and writes", async () => {
    const t = newT();
    const w = await built(t);
    // One card a call, so both tools have to page.
    Object.assign(CARD_EDIT_LIMITS, { writesPerPage: 1, budgetMs: 0 });
    const input = { setId: w.set, edits: [{ cardIds: w.cards, set: { rookie: true } }] };
    const before = await cardsOf(t);

    const pages = async (name: string) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      let first: string | undefined;
      for (let i = 0; i < 20; i += 1) {
        const { text, out } = await runTool(t, name, { ...input, ...(cursor ? { cursor } : {}) });
        clean(text);
        expect(out.ok, out.message).toBe(true);
        seen.push(...out.cards.map((c: { cardId: string }) => c.cardId));
        if (out.complete) return { seen, first };
        cursor = out.continueCursor;
        first ??= out.continueCursor;
      }
      throw new Error("never completed");
    };

    const preview = await pages("card_edit_preview");
    expect(preview.seen).toEqual(w.cards);
    expect(preview.first).toBeDefined();
    expect(await cardsOf(t)).toEqual(before);

    // The preview's cursor is its own: an apply given it changes nothing.
    const refused = await runTool(t, "card_edit", { ...input, cursor: preview.first });
    expect(refused.out).toMatchObject({ ok: false, message: CHECKLIST_CHANGED });
    expect(await cardsOf(t)).toEqual(before);

    const applied = await pages("card_edit");
    expect(applied.seen).toEqual(w.cards);
    expect((await cardsOf(t)).map((c) => c.attributes)).toEqual([["RC"], ["RC"], ["RC"]]);
  });

  test("set_update_cards previews by default and writes only with apply", async () => {
    const t = newT();
    const w = await built(t);
    const before = await cardsOf(t);
    const input = { setId: w.set, rowIds: [w.base] };

    const preview = await runTool(t, "set_update_cards", input);
    clean(preview.text);
    expect(preview.out).toMatchObject({ ok: true, applied: false, complete: true });
    expect(preview.out.rows).toEqual([expect.objectContaining({ rowId: w.base, toChange: 3 })]);
    expect(await cardsOf(t)).toEqual(before);

    const applied = await runTool(t, "set_update_cards", { ...input, apply: true });
    clean(applied.text);
    expect(applied.out).toMatchObject({ ok: true, applied: true, complete: true });
    expect(applied.out.rows).toEqual([expect.objectContaining({ rowId: w.base, updated: 3 })]);
    expect((await cardsOf(t)).map((c) => c.features?.era)).toEqual(["Modern", "Modern", "Modern"]);
  });
});

// NEO-1115: what an agent reads at the tool itself, beside the guide and the skill.
describe("the corrections rule, as each tool and field says it", () => {
  const described = (name: string) => toolByName(name)!.description;
  const inputs = (name: string) => z.toJSONSchema(z.object(toolByName(name)!.inputSchema), { io: "input" }) as any;
  const OWN_CALL =
    "With enough evidence, correct one card or a whole set without asking; ask the admin only when the evidence isn't enough. Put every correction in your report.";
  const OTHER_SPORT = "allowed but rare, and possibly a mistake. Check it against your source and list each one in your report as a possible error.";

  test("card_edit, its preview and set_update_cards", () => {
    expect(described("card_edit")).toContain(OWN_CALL);
    expect(described("card_edit")).toContain(OTHER_SPORT);
    expect(described("card_edit")).toContain("`counts.otherSport` is how many of this call's cards carry it");
    expect(described("card_edit_preview")).toContain(OTHER_SPORT);
    expect(described("card_edit_preview")).toContain("`counts.otherSport` is how many of this call's changed cards carry that mark");
    expect(described("set_update_cards")).toContain(
      "Apply without asking when your evidence is enough, and ask the admin, with the counts, when it isn't. Put every correction in your report.",
    );
    for (const name of ["card_edit", "card_edit_preview", "set_update_cards"]) {
      expect(described(name)).not.toMatch(/admin's ask|admin said/);
    }
  });

  test("the two typed-title fields, on both card tools", () => {
    for (const name of ["card_edit", "card_edit_preview"]) {
      const { properties } = inputs(name);
      expect(properties.edits.items.properties.replaceTypedTitle.description).toContain(
        "Without asking only when it repeats the wrong fact you are correcting (put the old title in your report), or when the admin said to.",
      );
      expect(properties.replaceTypedTitles.description).toContain(
        "Without asking only when each repeats the wrong fact you are correcting (put the old titles in your report), or when the admin said to.",
      );
    }
  });

  test("counts.otherSport survives the output schema", () => {
    const counts = { applied: 1, alreadySo: 0, refused: 0, typedTitleKept: 0, otherSport: 1 };
    for (const name of ["card_edit", "card_edit_preview"]) {
      const out = z.object(toolByName(name)!.outputSchema!).parse({
        ok: true,
        dryRun: false,
        complete: true,
        continueCursor: null,
        counts,
        cards: [],
        cardsMore: 0,
        notCarried: [],
      }) as { counts: unknown };
      expect(out.counts).toEqual(counts);
    }
  });
});
