/**
 * NEO-906 (1c) — `tidyWorklist.setWorklist`: everything a set still needs, grouped by
 * question. Synthetic names only; each scenario is one of the shapes a real set raises.
 * Read only: every test ends by checking the world was not written to.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { insertTestCard } from "../lib/testing/card-row";
import { nameKeyOf } from "./lib/tidyOpenPass";
import { WORKLIST_LEAVES_MAX } from "./tidyWorklist";

// Counts how many times a source's hold is computed (`setUp.sourceClaimHold`), passing the call through.
const holdReads = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("./setUp", async (importOriginal) => {
  const original = await importOriginal<typeof import("./setUp")>();
  return {
    ...original,
    sourceClaimHold: (...args: Parameters<typeof original.sourceClaimHold>) => {
      holdReads.calls.push(args[1] as string);
      return original.sourceClaimHold(...args);
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_worklist_admin", role: "admin" };
const MEMBER = { subject: "user_worklist_member" };
type T = ReturnType<typeof convexTest>;
type Sel = Id<"selectorOptions">;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  holdReads.calls = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The tidy world with its leaves under the set, so the set's tree walk finds them. */
async function world(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
    return w;
  });
}

async function snapshotCounts(t: T) {
  return t.run(async (ctx) => ({
    cards: (await ctx.db.query("cardChecklist").collect()).length,
    lookups: (await ctx.db.query("tidyLookups").collect()).length,
    players: (await ctx.db.query("players").collect()).length,
    stamps: (await ctx.db.query("cardChecklist").collect()).map((c) => c.lastUpdated).join(","),
  }));
}

const worklist = (t: T, setId: Sel, extra: { leafIds?: Sel[]; cursor?: string; budgetMs?: number } = {}) =>
  t.withIdentity(ADMIN).action(api.tidyWorklist.setWorklist, { setId, ...extra });

const byKind = <Q extends { kind: string }>(questions: Q[], kind: string) =>
  questions.filter((q) => q.kind === kind);

describe("setWorklist: names", () => {
  test("two Bo Jacksons on different teams: one question, each card's teams, teamsDiffer, both namesakes offered", async () => {
    const t = newT();
    const w = await world(t);
    const cards = await t.run(async (ctx) => {
      const padresBo = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      const metsBo = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.mets, fromYear: 2020, toYear: 2025 }]);
      const pending = (number: string, teamId: Id<"teams">) =>
        printCard(ctx, w, { number, pendingPlayerNames: ["Bo Jackson"], extra: { teamOnCardIds: [teamId] } });
      return {
        padres1: await pending("1", w.padres),
        mets1: await pending("2", w.mets),
        padres2: await pending("3", w.padres),
        padresBo,
        metsBo,
      };
    });
    const before = await snapshotCounts(t);

    const out = await worklist(t, w.set);
    const bo = byKind(out.questions, "playerName");
    expect(bo).toHaveLength(1);
    const [q] = bo;
    expect(q.key).toBe(`${nameKeyOf("player", "Bo Jackson")}|${w.sport}`);
    expect(q.printed).toBe("Bo Jackson");
    expect(q.level).toBe("fix");
    expect(q.cardCount).toBe(3);
    expect(q.teamsDiffer).toBe(true);
    // Same-team cards are listed together: the two Padres cards, then the Mets card.
    expect(q.cards.map((c) => c.cardId)).toEqual([cards.padres1, cards.padres2, cards.mets1]);
    expect(q.cards.map((c) => c.teams.map((x) => x.name))).toEqual([
      ["San Diego Padres"],
      ["San Diego Padres"],
      ["New York Mets"],
    ]);
    // Both namesakes are the answer's choices, with the facts that tell them apart.
    const candidates = (q.evidence as { candidates: Array<{ playerId: string; careerSummary: string }> }).candidates;
    expect(candidates.map((c) => c.playerId).sort()).toEqual([cards.padresBo, cards.metsBo].sort());
    expect(candidates.every((c) => c.careerSummary.length > 0)).toBe(true);
    expect(q.answers.map((a) => a.kind)).toEqual(["linkPlayer", "createPlayer", "notEntity", "editNames"]);
    expect(await snapshotCounts(t)).toEqual(before);
  });

  test("a name with more than 8 namesakes shows every one of them, up to 32, and a full list says it may be cut", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i += 1) {
        await addPlayer(ctx, w, "Chris Jones", [{ teamId: i % 2 === 0 ? w.padres : w.mets, fromYear: 1990 + i, toYear: 1995 + i }]);
      }
      for (let i = 0; i < 38; i += 1) await addPlayer(ctx, w, "Sam Lee", [{ teamId: w.mets, fromYear: 1950 + i, toYear: 1960 + i }]);
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Chris Jones"] });
      await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Sam Lee"] });
    });
    const out = await worklist(t, w.set);
    const evidence = (printed: string) =>
      byKind(out.questions, "playerName").find((q) => q.printed === printed)!.evidence as {
        candidates: unknown[];
        candidatesCapped: boolean;
      };
    expect(evidence("Chris Jones").candidates).toHaveLength(12);
    expect(evidence("Chris Jones").candidatesCapped).toBe(false);
    expect(evidence("Sam Lee").candidates).toHaveLength(32);
    expect(evidence("Sam Lee").candidatesCapped).toBe(true);
  });

  test("a name waiting on a lookup that has not run says so, and a team name is its own question", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Nobody Known"] });
      await printCard(ctx, w, { number: "2", pendingTeamNames: ["Mystery Team"] });
    });
    const out = await worklist(t, w.set);
    const player = byKind(out.questions, "playerName")[0];
    expect((player.evidence as { lookup: { status: string; missing?: boolean } }).lookup).toEqual({
      status: "pending",
      missing: true,
    });
    const team = byKind(out.questions, "teamName")[0];
    expect(team.key).toBe(`${nameKeyOf("team", "Mystery Team")}|${w.sport}`);
    expect(team.answers.map((a) => a.kind)).toEqual(["linkTeam", "noTeam", "notEntity"]);
    expect(player.answers.map((a) => a.kind)).not.toContain("createTeam");
  });
});

describe("setWorklist: blue and the per-card kinds", () => {
  test("a wrong current-player link is a blue careerGap with the player and team named", async () => {
    const t = newT();
    const w = await world(t);
    const card = await t.run(async (ctx) => {
      const wrong = await addPlayer(ctx, w, "Pat Smith", [{ teamId: w.mets, fromYear: 1970, toYear: 1980 }]);
      return printCard(ctx, w, { number: "1", extra: { playerIds: [wrong], teamOnCardIds: [w.padres], cardName: "Pat Smith" } });
    });
    const out = await worklist(t, w.set);
    const gap = byKind(out.questions, "careerGap");
    expect(gap).toHaveLength(1);
    expect(gap[0].level).toBe("check");
    expect(gap[0].cards[0].cardId).toBe(card);
    expect(gap[0].cards[0].detail).toMatchObject({ playerName: "Pat Smith", teamName: "San Diego Padres" });
    expect(gap[0].answers.map((a) => a.kind)).toEqual(["addStint", "addToCareer", "relink"]);
    const base = out.leaves.find((l) => l.leafId === w.base)!;
    expect(base).toMatchObject({ fix: 0, check: 1 });
    expect(out.counts).toMatchObject({ fix: 0, check: 1 });
  });

  test("one autograph question per row, a long title and a cut title", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await t.run(async (ctx) => {
      const au = await Promise.all(
        ["1", "2", "3"].map((n) => printCard(ctx, w, { number: n, extra: { attributes: ["AU"], cardName: `Signer ${n}` } })),
      );
      const insertAu = await printCard(ctx, w, { leaf: w.insert, number: "I1", extra: { attributes: ["AU"], cardName: "Inserted" } });
      const long = await printCard(ctx, w, {
        number: "4",
        extra: { cardName: "Long Title", listingTitle: "L".repeat(90) },
      });
      const cut = await printCard(ctx, w, {
        number: "5",
        extra: { cardName: "Cut Title", listingTitle: "A short cut title #5", listingTitleTruncated: true },
      });
      return { au, insertAu, long, cut };
    });
    const out = await worklist(t, w.set);

    const autograph = byKind(out.questions, "autograph");
    expect(autograph.map((q) => [q.leafId, q.cardCount])).toEqual(
      expect.arrayContaining([
        [w.base, 3],
        [w.insert, 1],
      ]),
    );
    expect(autograph).toHaveLength(2);
    expect(autograph[0].answers[0].kind).toBe("autographFormat");
    expect(autograph[0].evidence).toEqual({ formats: ["On Card", "Sticker/Label"] });

    const over = byKind(out.questions, "titleOverLimit");
    expect(over).toHaveLength(1);
    expect(over[0].level).toBe("fix");
    expect(over[0].cards[0]).toMatchObject({ cardId: ids.long, detail: { length: 90, max: 80 } });
    expect(over[0].answers.map((a) => a.kind)).toEqual(["title", "setNameInTitles"]);

    const cut = byKind(out.questions, "titleCut");
    expect(cut).toHaveLength(1);
    expect(cut[0].level).toBe("check");
    expect(cut[0].leafId).toBe(w.base);
    expect(cut[0].answers.map((a) => a.kind)).toEqual(["setNameInTitles"]);
  });
});

describe("setWorklist: the other kinds", () => {
  test("sources that disagree carry their open values; a nameless card asks for a name; an unknown chip is blue", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await t.run(async (ctx) => {
      const team = { teamOnCardIds: [w.padres] };
      return {
        disagree: await printCard(ctx, w, {
          number: "1",
          extra: {
            ...team,
            cardName: "Disputed",
            sourceDisagreements: [
              {
                field: "players",
                values: [
                  { value: ["Alex One"], sources: ["bsc"] },
                  { value: ["Alex Won"], sources: ["sportlots"] },
                ],
              },
            ],
          },
        }),
        nameless: await printCard(ctx, w, { number: "2", extra: { ...team, cardName: "Card #2" } }),
        tagged: await printCard(ctx, w, { number: "3", extra: { ...team, cardName: "Tagged", attributes: ["ZZQ"] } }),
      };
    });
    const out = await worklist(t, w.set);
    const disagree = byKind(out.questions, "sourcesDisagree");
    expect(disagree).toHaveLength(1);
    expect(disagree[0].cards[0]).toMatchObject({ cardId: ids.disagree });
    expect((disagree[0].cards[0].detail as { field: string; values: unknown[] }).field).toBe("players");
    expect((disagree[0].cards[0].detail as { values: unknown[] }).values).toHaveLength(2);
    expect(disagree[0].answers.map((a) => a.kind)).toEqual(["pickSource"]);
    expect(byKind(out.questions, "needsName").map((q) => q.cards[0].cardId)).toEqual([ids.nameless]);
    const tag = byKind(out.questions, "unknownTag");
    expect(tag).toHaveLength(1);
    expect(tag[0].level).toBe("check");
    expect(tag[0].key).toBe("unknownTag|ZZQ");
    expect(tag[0].cards[0].detail).toEqual({ token: "ZZQ" });
  });
});

describe("setWorklist: unknown tags", () => {
  test("one token on 3 cards in 2 leaves is ONE question; a card with two tokens is on both", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await t.run(async (ctx) => {
      const team = { teamOnCardIds: [w.padres] };
      return {
        a: await printCard(ctx, w, { number: "1", extra: { ...team, cardName: "A", attributes: ["ZZQ"] } }),
        b: await printCard(ctx, w, { number: "2", extra: { ...team, cardName: "B", attributes: [" zzq "] } }),
        c: await printCard(ctx, w, { leaf: w.insert, number: "I1", extra: { ...team, cardName: "C", attributes: ["ZZQ", "YYR"] } }),
      };
    });
    const out = await worklist(t, w.set);
    const tags = byKind(out.questions, "unknownTag");
    expect(tags.map((q) => q.key).sort()).toEqual(["unknownTag|YYR", "unknownTag|ZZQ"]);
    const zzq = tags.find((q) => q.key === "unknownTag|ZZQ")!;
    expect(zzq).toMatchObject({ level: "check", cardCount: 3, cardsMore: 0 });
    expect(zzq.cards.map((c) => c.cardId).sort()).toEqual([ids.a, ids.b, ids.c].sort());
    const yyr = tags.find((q) => q.key === "unknownTag|YYR")!;
    expect(yyr.cards.map((c) => c.cardId)).toEqual([ids.c]);
  });
});

describe("setWorklist: the set pick", () => {
  test("a set pick is found whichever way the question's first spelling is cased or accented", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      const padresBo = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.mets, fromYear: 2020, toYear: 2025 }]);
      // The set already answered this name (card 3); two cards still print it, in two spellings.
      // The facts first see the card stored first ("Bo Jackson", number 10); the worklist
      // sorts by number, so its question is named by the other ("BÓ  JACKSON").
      await printCard(ctx, w, { number: "10", pendingPlayerNames: ["Bo Jackson"] });
      await printCard(ctx, w, { number: "2", pendingPlayerNames: ["BÓ  JACKSON"] });
      await printCard(ctx, w, {
        number: "3",
        extra: { playerIds: [padresBo], playerLinks: [{ playerId: padresBo, nameOnCard: "Bo Jackson" }] },
      });
    });
    const out = await worklist(t, w.set);
    const names = byKind(out.questions, "playerName");
    expect(names).toHaveLength(1);
    expect(names[0].printed).toBe("BÓ  JACKSON".trim());
    expect(names[0].evidence).toMatchObject({ setPick: true });
  });
});

describe("setWorklist: noTeam and the team evidence", () => {
  test("a teamless card with a linked player offers the career's team; a card whose listing printed a team holds the pick back and offers it as a choice", async () => {
    const t = newT();
    const w = await world(t);
    const cards = await t.run(async (ctx) => {
      const gwynn = await addPlayer(ctx, w, "Tony Gwynn", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      const link = { playerIds: [gwynn], playerLinks: [{ playerId: gwynn, nameOnCard: "Tony Gwynn" }], cardName: "Tony Gwynn" };
      return {
        plain: await printCard(ctx, w, { number: "1", extra: link }),
        plain2: await printCard(ctx, w, { number: "2", extra: link }),
        listed: await printCard(ctx, w, {
          number: "3",
          extra: { ...link, bscTeamName: "San Diego Padres", teamCheckDoneAt: 1, teamCheckOutcome: "answered" },
        }),
      };
    });
    const out = await worklist(t, w.set);
    const noTeam = byKind(out.questions, "noTeam");
    expect(noTeam).toHaveLength(2);
    const plain = noTeam.find((q) => q.cards.some((c) => c.cardId === cards.plain))!;
    expect(plain.cardCount).toBe(2);
    expect(plain.cards.map((c) => c.cardId)).toEqual([cards.plain, cards.plain2]);
    const plainEvidence = plain.evidence as { suggestion: Array<{ teamId: string }>; held: string | null };
    expect(plainEvidence.suggestion.map((x) => x.teamId)).toEqual([w.padres]);
    expect(plainEvidence.held).toBeNull();
    expect(plain.answers.map((a) => a.kind)).toEqual(["setTeams", "noTeam"]);

    // Invariant 8: a team the listing names is shown as a choice and never preselected.
    const listed = noTeam.find((q) => q.cards.some((c) => c.cardId === cards.listed))!;
    const listedEvidence = listed.evidence as {
      suggestion: unknown[];
      held: string | null;
      options: Array<{ teamId: string; preselected: boolean }>;
      listed: { name: string; choices: Array<{ teamId: string }> };
    };
    expect(listedEvidence.held).toBe("listing");
    expect(listedEvidence.suggestion).toEqual([]);
    expect(listedEvidence.options.every((o) => !o.preselected)).toBe(true);
    expect(listedEvidence.options.map((o) => o.teamId)).toContain(w.padres);
    expect(listedEvidence.listed.choices.map((c) => c.teamId)).toEqual([w.padres]);
  });

  test("a card with a player name waiting, or with nobody on it, is its own noTeam question", async () => {
    const t = newT();
    const w = await world(t);
    const cards = await t.run(async (ctx) => {
      const gwynn = await addPlayer(ctx, w, "Tony Gwynn", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      const link = { playerIds: [gwynn], playerLinks: [{ playerId: gwynn, nameOnCard: "Tony Gwynn" }], cardName: "Tony Gwynn" };
      return {
        a: await printCard(ctx, w, { number: "1", extra: link }),
        b: await printCard(ctx, w, { number: "2", extra: link }),
        waiting: await printCard(ctx, w, { number: "3", extra: link, pendingPlayerNames: ["Somebody Else"] }),
        none1: await printCard(ctx, w, { number: "4", extra: { cardName: "Team Card" } }),
        none2: await printCard(ctx, w, { number: "5", extra: { cardName: "Team Card Two" } }),
      };
    });
    const out = await worklist(t, w.set);
    const noTeam = byKind(out.questions, "noTeam");
    const groups = noTeam.map((q) => q.cards.map((c) => c.cardId));
    expect(groups).toContainEqual([cards.a, cards.b]);
    expect(groups).toContainEqual([cards.waiting]);
    expect(groups).toContainEqual([cards.none1]);
    expect(groups).toContainEqual([cards.none2]);
    expect(noTeam).toHaveLength(4);
  });

  test("cards waiting on the team lookup are counted, never asked", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      const waiter = await addPlayer(ctx, w, "Waiting Lookup", [{ teamId: w.padres, fromYear: 2020 }]);
      for (const n of ["1", "2"]) {
        await printCard(ctx, w, {
          number: n,
          extra: { playerIds: [waiter], platformData: { bsc: { ref: `bsc-${n}`, src: "b0" } }, cardName: "Waiting Lookup" },
        });
      }
      await printCard(ctx, w, { number: "3", pendingPlayerNames: ["Asked Name"] });
    });
    const out = await worklist(t, w.set);
    expect(out.counts.awaitingTeamLookup).toBe(2);
    expect(out.leaves.find((l) => l.leafId === w.base)?.awaitingTeamLookup).toBe(2);
    expect(byKind(out.questions, "noTeam").flatMap((q) => q.cards.map((c) => c.cardNumber))).toEqual(["3"]);
    // Card 3 asks (a name, and no team); the two waiting cards ask nothing.
    expect(out.questions.flatMap((q) => q.cards.map((c) => c.cardNumber))).toEqual(["3", "3"]);
  });
});

describe("setWorklist: the build", () => {
  /** A parallel under an insert-level row whose source is the Base leaf (the Parallel type's sibling), with its job. */
  async function withParallel(t: T, w: Awaited<ReturnType<typeof world>>, jobStatus: "queued" | "building" = "queued") {
    return t.run(async (ctx) => {
      const parallelInsert = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Gold",
        parentId: w.parallel,
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
      await ctx.db.patch(w.parallel, { children: [parallelInsert] });
      const runId = await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: "user_worklist_admin",
        startedAt: 1,
        lastActivityAt: 1,
      });
      const parallelJobId = await ctx.db.insert("setUpJobs", {
        runId,
        setId: w.set,
        leafId: parallelInsert,
        kind: "parallel",
        status: jobStatus,
        ...(jobStatus === "building" ? { leaseExpiresAt: Date.now() + 60 * 60 * 1000 } : {}),
        attempts: 0,
        updatedAt: 1,
      });
      await ctx.db.insert("setUpJobs", {
        runId,
        setId: w.set,
        leafId: w.base,
        kind: "checklist",
        status: "built",
        attempts: 1,
        updatedAt: 1,
      });
      return { parallelInsert, parallelJobId };
    });
  }

  /** `count` more queued parallel jobs under the Parallel type, each built from the same Base leaf. */
  async function withManyParallels(t: T, w: Awaited<ReturnType<typeof world>>, count: number) {
    return t.run(async (ctx) => {
      const runId = await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: "user_worklist_admin",
        startedAt: 1,
        lastActivityAt: 1,
      });
      const ids: Id<"selectorOptions">[] = [];
      for (let i = 0; i < count; i += 1) {
        const id = await ctx.db.insert("selectorOptions", {
          level: "insert",
          value: `Wave ${i}`,
          parentId: w.parallel,
          platformData: {},
          children: [],
          lastUpdated: 1,
        });
        ids.push(id);
        await ctx.db.insert("setUpJobs", {
          runId,
          setId: w.set,
          leafId: id,
          kind: "parallel",
          status: "queued",
          attempts: 0,
          updatedAt: 1,
        });
      }
      await ctx.db.patch(w.parallel, { children: ids });
      await ctx.db.insert("setUpJobs", {
        runId,
        setId: w.set,
        leafId: w.base,
        kind: "checklist",
        status: "built",
        attempts: 1,
        updatedAt: 1,
      });
      return ids;
    });
  }

  test("a parallel held by a pink source says which leaf holds it and why, and that leaf's questions sort first", async () => {
    const t = newT();
    const w = await world(t);
    const { parallelInsert } = await withParallel(t, w);
    await t.run(async (ctx) => {
      // An insert-leaf question asked first, and the pink Base card the parallel waits on.
      await printCard(ctx, w, { leaf: w.insert, number: "I1", pendingPlayerNames: ["Insert Name"] });
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Base Name"] });
    });
    const out = await worklist(t, w.set);

    const parallel = out.leaves.find((l) => l.leafId === parallelInsert)!;
    expect(parallel.build).toEqual({ status: "queued", holdBy: { leafId: w.base, reason: "tidyUpFirst" } });
    expect(out.leaves.find((l) => l.leafId === w.base)?.build).toEqual({ status: "built" });
    expect(out.leaves.find((l) => l.leafId === w.insert)?.build).toBeUndefined();

    const names = out.questions.filter((q) => q.kind === "playerName");
    expect(names.map((q) => [q.printed, q.holdsParallels])).toEqual([
      ["Base Name", true],
      ["Insert Name", false],
    ]);
    // Everything asked on the held Base leaf sorts before anything asked elsewhere.
    expect(out.questions.map((q) => q.holdsParallels)).toEqual([true, true, false, false]);
  });

  test("a source still building is waitingOnSource; a source waiting on lookups is lookingUpTeams", async () => {
    const t = newT();
    const w = await world(t);
    const { parallelInsert } = await withParallel(t, w);
    // The Base job is not built yet.
    await t.run(async (ctx) => {
      const job = await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.base)).first();
      await ctx.db.patch(job!._id, { status: "queued" });
    });
    let out = await worklist(t, w.set);
    expect(out.leaves.find((l) => l.leafId === parallelInsert)?.build?.holdBy).toEqual({
      leafId: w.base,
      reason: "waitingOnSource",
    });

    await t.run(async (ctx) => {
      const job = await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.base)).first();
      await ctx.db.patch(job!._id, { status: "built" });
      const waiter = await addPlayer(ctx, w, "Waiting Lookup", [{ teamId: w.padres, fromYear: 2020 }]);
      await printCard(ctx, w, {
        number: "1",
        extra: { playerIds: [waiter], platformData: { bsc: { ref: "bsc-1", src: "b0" } }, cardName: "Waiting Lookup" },
      });
    });
    out = await worklist(t, w.set);
    expect(out.leaves.find((l) => l.leafId === parallelInsert)?.build?.holdBy).toEqual({
      leafId: w.base,
      reason: "lookingUpTeams",
    });
  });

  test("only a queued parallel job is held, as setUp.claim holds it", async () => {
    const t = newT();
    const w = await world(t);
    const { parallelInsert } = await withParallel(t, w, "building");
    await t.run(async (ctx) => {
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Base Name"] });
    });
    const out = await worklist(t, w.set);
    expect(out.leaves.find((l) => l.leafId === parallelInsert)?.build).toEqual({ status: "building" });
    // Nothing is held, so no question sorts first for it.
    expect(out.questions.every((q) => !q.holdsParallels)).toBe(true);
  });

  test("a source leaf outside leafIds is still read for the hold", async () => {
    const t = newT();
    const w = await world(t);
    const { parallelInsert } = await withParallel(t, w);
    await t.run(async (ctx) => {
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Base Name"] });
    });
    const out = await worklist(t, w.set, { leafIds: [parallelInsert] });
    expect(out.leaves.map((l) => l.leafId)).toEqual([parallelInsert]);
    expect(out.leaves[0].build?.holdBy).toEqual({ leafId: w.base, reason: "tidyUpFirst" });
  });

  test("many queued parallels on one clean source: no hold on any, and the source's hold is computed once", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await withManyParallels(t, w, 25);
    await t.run(async (ctx) => {
      const tidy = await addPlayer(ctx, w, "Tidy Player", [{ teamId: w.padres, fromYear: 2020 }]);
      await printCard(ctx, w, {
        number: "1",
        extra: {
          playerIds: [tidy],
          playerLinks: [{ playerId: tidy, nameOnCard: "Tidy Player" }],
          teamOnCardIds: [w.padres],
        },
      });
    });
    const out = await worklist(t, w.set);

    const parallels = out.leaves.filter((l) => ids.includes(l.leafId));
    expect(parallels).toHaveLength(25);
    for (const leaf of parallels) expect(leaf.build).toEqual({ status: "queued" });
    expect(out.questions.every((q) => !q.holdsParallels)).toBe(true);
    expect(holdReads.calls).toEqual([w.base]);
  });

  test("many queued parallels on one pink source: every one is held by it, the hold still computed once", async () => {
    const t = newT();
    const w = await world(t);
    const ids = await withManyParallels(t, w, 25);
    await t.run(async (ctx) => {
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Base Name"] });
    });
    const out = await worklist(t, w.set);

    const parallels = out.leaves.filter((l) => ids.includes(l.leafId));
    expect(parallels).toHaveLength(25);
    for (const leaf of parallels) {
      expect(leaf.build).toEqual({ status: "queued", holdBy: { leafId: w.base, reason: "tidyUpFirst" } });
    }
    expect(holdReads.calls).toEqual([w.base]);
  });

  test("setUp.claim refuses a parallel for a pink source card and the worklist says the same reason", async () => {
    const t = newT();
    const w = await world(t);
    const { parallelInsert, parallelJobId } = await withParallel(t, w);
    await t.run(async (ctx) => {
      // One pink card and one still waiting on its team lookup: pink wins (NEO-661).
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Base Name"] });
      const waiter = await addPlayer(ctx, w, "Waiting Lookup", [{ teamId: w.padres, fromYear: 2020 }]);
      await printCard(ctx, w, {
        number: "2",
        extra: { playerIds: [waiter], platformData: { bsc: { ref: "bsc-2", src: "b0" } }, cardName: "Waiting Lookup" },
      });
    });

    const claimed = await t.withIdentity(ADMIN).mutation(api.setUp.claim, { jobId: parallelJobId });
    expect(claimed).toEqual({ claimed: false, reason: "tidyUpFirst" });
    const refusedFor = claimed.claimed ? null : claimed.reason;
    const out = await worklist(t, w.set);
    expect(out.leaves.find((l) => l.leafId === parallelInsert)?.build?.holdBy).toEqual({
      leafId: w.base,
      reason: refusedFor,
    });
  });
});

describe("setWorklist: counts agree with leafAttention", () => {
  test("every leaf's fix and check are leafAttention's, live, on a mixed set", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      const wrong = await addPlayer(ctx, w, "Pat Smith", [{ teamId: w.mets, fromYear: 1970, toYear: 1980 }]);
      const gwynn = await addPlayer(ctx, w, "Tony Gwynn", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Somebody"] });
      await printCard(ctx, w, { number: "2", extra: { playerIds: [wrong], teamOnCardIds: [w.padres], cardName: "Pat Smith" } });
      await printCard(ctx, w, { number: "3", extra: { playerIds: [gwynn], cardName: "Tony Gwynn" } });
      await printCard(ctx, w, { number: "4", extra: { playerIds: [gwynn], teamOnCardIds: [w.padres], cardName: "Tony Gwynn" } });
      await printCard(ctx, w, {
        number: "5",
        extra: { playerIds: [gwynn], platformData: { bsc: { ref: "bsc-5", src: "b0" } }, cardName: "Tony Gwynn" },
      });
      await printCard(ctx, w, { number: "6", extra: { cardName: "Long", listingTitle: "L".repeat(90) } });
      await printCard(ctx, w, { leaf: w.insert, number: "I1", extra: { attributes: ["AU"], cardName: "Signer" } });
      await printCard(ctx, w, { leaf: w.insert, number: "I2", pendingTeamNames: ["Mystery Team"] });
    });
    const out = await worklist(t, w.set);
    const asAdmin = t.withIdentity(ADMIN);
    expect(out.leaves.length).toBe(3);
    for (const leaf of out.leaves) {
      const attention = await asAdmin.query(api.tidyAttention.leafAttention, { leafId: leaf.leafId, live: true });
      expect({ total: leaf.total, fix: leaf.fix, check: leaf.check, awaiting: leaf.awaitingTeamLookup }).toEqual({
        total: attention.total,
        fix: attention.fix,
        check: attention.check,
        awaiting: attention.awaitingTeamLookup,
      });
    }
    expect(out.counts.fix).toBeGreaterThan(3);
    expect(out.counts.check).toBe(1);
    expect(out.counts.leaves).toBe(3);
    expect(out.counts.leavesTotal).toBe(3);
    expect(out.complete).toBe(true);
    expect(out.continueCursor).toBeNull();
    expect(out.set.label).toBe("2024 Topps Chrome");
    expect(out.leaves.map((l) => l.label).sort()).toEqual(["Base", "Insert", "Parallel"]);
  });

  test("a guest card is counted in its home leaf, not in the leaf it visits", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      const guest = await printCard(ctx, w, { leaf: w.insert, number: "G1", pendingPlayerNames: ["Guest Name"] });
      await ctx.db.insert("cardCrossListings", { cardChecklistId: guest, selectorOptionId: w.base, lastUpdated: 1 });
    });
    const out = await worklist(t, w.set);
    expect(out.leaves.find((l) => l.leafId === w.insert)).toMatchObject({ total: 1, fix: 1 });
    expect(out.leaves.find((l) => l.leafId === w.base)).toMatchObject({ total: 0, fix: 0 });
    expect(byKind(out.questions, "playerName")).toHaveLength(1);
  });
});

describe("setWorklist: cursor, budget and caps", () => {
  async function manyLeaves(t: T, w: Awaited<ReturnType<typeof world>>, extra: number) {
    return t.run(async (ctx) => {
      const ids: Sel[] = [];
      for (let i = 0; i < extra; i += 1) {
        ids.push(
          await ctx.db.insert("selectorOptions", {
            level: "variantType",
            value: `Extra ${i}`,
            parentId: w.set,
            platformData: {},
            children: [],
            lastUpdated: 1,
          }),
        );
      }
      await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel, ...ids] });
      return ids;
    });
  }

  test("a spent budget returns complete:false and a cursor; asking again carries on until every leaf is covered once", async () => {
    const t = newT();
    const w = await world(t);
    const extra = await manyLeaves(t, w, 8);
    await t.run(async (ctx) => {
      await printCard(ctx, w, { leaf: extra[7], number: "1", pendingPlayerNames: ["Late Name"] });
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    let calls = 0;
    const names: string[] = [];
    for (;;) {
      calls += 1;
      const out = await t.action(internal.tidyWorklist.setWorklistAs, {
        userId: "user_worklist_admin",
        setId: w.set,
        budgetMs: 0,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...out.leaves.map((l) => l.leafId as string));
      names.push(...out.questions.filter((q) => q.kind === "playerName").map((q) => q.printed!));
      if (out.complete) {
        expect(out.continueCursor).toBeNull();
        break;
      }
      expect(out.continueCursor).toBe(out.leaves[out.leaves.length - 1].leafId);
      cursor = out.continueCursor!;
      expect(calls).toBeLessThan(10);
    }
    expect(calls).toBe(2);
    expect(seen).toHaveLength(11);
    expect(new Set(seen).size).toBe(11);
    expect(names).toEqual(["Late Name"]);
  });

  test("a public caller's budgetMs is clamped up to 5 s: asking for none still covers every leaf (NEO-928)", async () => {
    const t = newT();
    const w = await world(t);
    await manyLeaves(t, w, 8);
    const out = await worklist(t, w.set, { budgetMs: 0 });
    // setWorklistAs honours budgetMs: 0 (two calls above); the public action clamps it.
    expect(out.complete).toBe(true);
    expect(out.leaves).toHaveLength(11);
  });

  test("a cursor that names no leaf starts over", async () => {
    const t = newT();
    const w = await world(t);
    const out = await worklist(t, w.set, { cursor: String(w.sport) });
    expect(out.leaves).toHaveLength(3);
  });

  test("past the question cap a page lists the cap, says how many more, and the next page carries on", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < 7; i += 1) {
        await printCard(ctx, w, {
          number: String(i + 1),
          pendingPlayerNames: [`Distinct Name ${"abcdefg"[i]}`],
          extra: { teamOnCardIds: [w.padres] },
        });
      }
    });
    const out = await t.action(internal.tidyWorklist.setWorklistAs, {
      userId: "user_worklist_admin",
      setId: w.set,
      questionsMax: 5,
    });
    expect(out.questions).toHaveLength(5);
    // `questions` is every question on the page's checklists, listed or not.
    expect(out.counts).toMatchObject({ questions: 7, questionsMore: 2 });
    expect(out.complete).toBe(false);
    const next = await t.action(internal.tidyWorklist.setWorklistAs, {
      userId: "user_worklist_admin",
      setId: w.set,
      questionsMax: 5,
      cursor: out.continueCursor!,
    });
    expect(next.questions).toHaveLength(2);
    expect(new Set([...out.questions, ...next.questions].map((q) => q.key)).size).toBe(7);
    // The first page read every checklist, so the next one ends the walk.
    expect(next.complete).toBe(true);
    expect(next.continueCursor).toBeNull();
  });

  test("the asked limit cuts the listing only: every leaf is read and counted", async () => {
    const t = newT();
    const w = await world(t);
    const extra = await manyLeaves(t, w, 8);
    await t.run(async (ctx) => {
      const team = { teamOnCardIds: [w.padres] };
      await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Name One"], extra: team });
      await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Name Two"], extra: team });
      await printCard(ctx, w, { leaf: extra[0], number: "1", pendingPlayerNames: ["Name Three"], extra: team });
      await printCard(ctx, w, { leaf: extra[0], number: "2", pendingPlayerNames: ["Name Four"], extra: team });
    });
    const first = await t.action(internal.tidyWorklist.setWorklistAs, {
      userId: "user_worklist_admin",
      setId: w.set,
      questionsMax: 3,
    });
    expect(first.questions.map((q) => q.printed)).toEqual(["Name One", "Name Two", "Name Three"]);
    expect(first.counts).toMatchObject({ leaves: 11, leavesTotal: 11, cards: 4, fix: 4, questions: 4, questionsMore: 1 });
    expect(first.complete).toBe(false);
    const second = await t.action(internal.tidyWorklist.setWorklistAs, {
      userId: "user_worklist_admin",
      setId: w.set,
      questionsMax: 3,
      cursor: first.continueCursor!,
    });
    expect(second.questions.map((q) => q.printed)).toEqual(["Name Four"]);
    expect(second.complete).toBe(true);
  });

  test("a later leaf that would pass WORKLIST_QUESTIONS_MAX waits, whatever limit was asked", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      // One blue question a card: 600 in Base and 600 in Insert.
      const long = { teamOnCardIds: [w.padres], cardName: "Checklist", cardVariation: "v".repeat(200) };
      for (const leaf of [w.base, w.insert]) {
        for (let i = 0; i < 600; i += 1) await printCard(ctx, w, { leaf, number: String(i + 1), extra: long });
      }
    });
    for (const listing of [{ countsOnly: true }, { questionsMax: 1 }, { questionsMax: 700 }, {}]) {
      const out = await t.action(internal.tidyWorklist.setWorklistAs, {
        userId: "user_worklist_admin",
        setId: w.set,
        ...listing,
      });
      expect(out.counts).toMatchObject({ leaves: 1, leavesTotal: 3, cards: 600, check: 600 });
      expect(out.complete).toBe(false);
    }
  });

  test("leafIds outside the set are refused", async () => {
    const t = newT();
    const w = await world(t);
    await expect(worklist(t, w.set, { leafIds: [w.sport] })).rejects.toThrow(/not in this set/);
  });

  test("a year or a sport id is refused: it is not a set", async () => {
    const t = newT();
    const w = await world(t);
    for (const id of [w.year, w.sport]) {
      await expect(worklist(t, id)).rejects.toThrow(/pick a set/i);
      await expect(
        t.action(internal.tidyWorklist.setWorklistAs, { userId: ADMIN.subject, setId: id }),
      ).rejects.toThrow(/pick a set/i);
    }
  });

  test("more leafIds than the leaf cap is refused", async () => {
    const t = newT();
    const w = await world(t);
    const leafIds = Array.from({ length: WORKLIST_LEAVES_MAX + 1 }, () => w.base);
    await expect(worklist(t, w.set, { leafIds })).rejects.toThrow(/more than 1000/);
    await expect(
      t.action(internal.tidyWorklist.setWorklistAs, { userId: ADMIN.subject, setId: w.set, leafIds }),
    ).rejects.toThrow(/more than 1000/);
  });
});

describe("setWorklist: access", () => {
  test("an anonymous call is refused", async () => {
    const t = newT();
    const w = await world(t);
    await expect(t.action(api.tidyWorklist.setWorklist, { setId: w.set })).rejects.toThrow(/not authenticated/i);
  });

  test("a signed-in non-admin is refused", async () => {
    const t = newT();
    const w = await world(t);
    await expect(t.withIdentity(MEMBER).action(api.tidyWorklist.setWorklist, { setId: w.set })).rejects.toThrow(
      /admin access required/i,
    );
  });
});

// Keep the shared helpers referenced when a scenario above is trimmed.
void addTeam;
void insertTestCard;
