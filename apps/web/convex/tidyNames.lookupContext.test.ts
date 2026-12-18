/**
 * NEO-656 — the on-demand lookup's inputs (ported from the old lookup tests that
 * pinned "history candidates come first, are not repeated and carry the
 * preselect"). Nothing here is stored: `lookupContext` is a read, and
 * `mergeLookupEnrichment` is a pure fold of what the lookup returned with those
 * reads.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { mergeLookupEnrichment } from "./tidyNames";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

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

const id = (s: string) => s as unknown as Id<"players">;
const cand = (playerId: string, extra: Record<string, unknown> = {}) => ({
  playerId: id(playerId),
  name: "Luis Castillo",
  careerSummary: "",
  ...extra,
});

describe("mergeLookupEnrichment", () => {
  test("history candidates come first, and a live candidate already in history is not repeated", () => {
    const out = mergeLookupEnrichment({
      incoming: undefined,
      history: [cand("h1", { sportValue: "Baseball" }), cand("h2", { sportValue: "Football" })],
      live: [cand("l1"), cand("h2"), cand("l2")],
      preselect: undefined,
    });
    expect(out?.existingCandidates?.map((c) => c.playerId)).toEqual(["h1", "h2", "l1", "l2"]);
  });

  test("a history candidate with no sport label is dropped (it cannot be shown)", () => {
    const out = mergeLookupEnrichment({
      incoming: undefined,
      history: [cand("h1")],
      live: [cand("l1")],
      preselect: undefined,
    });
    expect(out?.existingCandidates?.map((c) => c.playerId)).toEqual(["l1"]);
  });

  test("the preselect rides along, with or without candidates and with or without an incoming lookup", () => {
    const preselect = {
      playerId: id("p1"),
      name: "Luis Castillo",
      sportId: "s1" as unknown as Id<"selectorOptions">,
      sportValue: "Baseball",
      reason: "priorYearProduct" as const,
    };
    expect(
      mergeLookupEnrichment({ incoming: undefined, history: [], live: [], preselect })?.preselect,
    ).toEqual(preselect);
    const withBoth = mergeLookupEnrichment({
      incoming: { wikidataId: "Q42" },
      history: [],
      live: [cand("l1")],
      preselect,
    });
    expect(withBoth).toMatchObject({ wikidataId: "Q42", preselect });
    expect(withBoth?.existingCandidates).toHaveLength(1);
  });

  test("the lookup's own fields survive the merge; with nothing to add it returns the lookup untouched", () => {
    const incoming = { wikidataId: "Q42", careerTeams: [{ name: "Mariners", fromYear: 2022 }] };
    expect(mergeLookupEnrichment({ incoming, history: [], live: [], preselect: undefined })).toEqual(incoming);
    expect(
      mergeLookupEnrichment({ incoming, history: [], live: [cand("l1")], preselect: undefined }),
    ).toMatchObject(incoming);
  });

  test("nothing at all merges to nothing", () => {
    expect(
      mergeLookupEnrichment({ incoming: undefined, history: [], live: [], preselect: undefined }),
    ).toBeUndefined();
  });
});

describe("tidyNames.lookupContext", () => {
  async function world(t: T) {
    return t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const football = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
      const one = await addPlayer(ctx, w, "Luis Castillo");
      const two = await addPlayer(ctx, w, "Luis Castillo");
      const card = await printCard(ctx, w, { number: "1", printed: [{ kind: "player", name: "Luis Castillo" }] });
      return { w, football, one, two, card };
    });
  }

  test("every same-name player in the sport is a live candidate; no history means none", async () => {
    const t = newT();
    const { w, one, two, card } = await world(t);
    const out = await t.query(internal.tidyNames.lookupContext, {
      cardId: card,
      kind: "player",
      name: "Luis Castillo",
      sportId: w.sport,
    });
    expect(out.history).toEqual([]);
    expect(out.live.map((c) => c.playerId).sort()).toEqual([one, two].sort());
  });

  // NEO-865: the list the operator picks from is not cut at 8.
  test("13 same-name players are all live candidates; 33 give the first 32", async () => {
    const t = newT();
    const { w, card } = await world(t);
    const more = (count: number) =>
      t.run(async (ctx) => {
        const out: Id<"players">[] = [];
        for (let i = 0; i < count; i++) out.push(await addPlayer(ctx, w, "Luis Castillo"));
        return out;
      });
    const ask = () =>
      t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Luis Castillo",
        sportId: w.sport,
      });

    // The world holds two; 11 more make 13.
    const added = await more(11);
    const thirteen = await ask();
    expect(thirteen.live).toHaveLength(13);
    expect(thirteen.live.map((c) => c.playerId)).toContain(added[10]);

    // 31 more make 44; the list is the first 32.
    await more(31);
    expect((await ask()).live).toHaveLength(32);
  });

  test("history ids come back in the order the gate gave them, ahead of the live list", async () => {
    const t = newT();
    const { w, one, two, card } = await world(t);
    const out = await t.query(internal.tidyNames.lookupContext, {
      cardId: card,
      kind: "player",
      name: "Luis Castillo",
      sportId: w.sport,
      historyPlayerIds: [two, one],
    });
    expect(out.history.map((c) => c.playerId)).toEqual([two, one]);
    const merged = mergeLookupEnrichment({
      incoming: undefined,
      history: out.history,
      live: out.live,
      preselect: undefined,
    });
    // Each player once, history order kept.
    expect(merged?.existingCandidates?.map((c) => c.playerId)).toEqual([two, one]);
  });

  test("a team name has no candidates", async () => {
    const t = newT();
    const { w, card } = await world(t);
    const out = await t.query(internal.tidyNames.lookupContext, {
      cardId: card,
      kind: "team",
      name: "San Diego Padres",
      sportId: w.sport,
    });
    expect(out).toEqual({ history: [], live: [] });
  });

  test("a card that is gone and a sport that is not a sport are refused", async () => {
    const t = newT();
    const { w, card } = await world(t);
    await expect(
      t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Luis Castillo",
        sportId: w.base,
      }),
    ).rejects.toThrow(/Pick a sport/);
    await t.run((ctx) => ctx.db.delete(card));
    await expect(
      t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Luis Castillo",
        sportId: w.sport,
      }),
    ).rejects.toThrow(/gone/);
  });
  // NEO-681 (Jason, 2026-11-28): a Dodgers card with two Max Muncys. The flag
  // is a fact about each row; the walk preselects only when exactly one has it.
  describe("onCardTeamInSetYear", () => {
    async function muncys(t: T, cardTeams: "dodgers" | "athletics" | "none") {
      return t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx, { year: "2026" });
        const dodgers = await addTeam(ctx, w, "Los Angeles", "Dodgers");
        const athletics = await addTeam(ctx, w, "Athletics", "Athletics", { location: undefined });
        const young = await addPlayer(ctx, w, "Max Muncy", [{ teamId: athletics, fromYear: 2025 }], {
          birthYear: 2002,
        });
        const old = await addPlayer(
          ctx,
          w,
          "Max Muncy",
          [
            { teamId: dodgers, fromYear: 2018 },
            { teamId: athletics, fromYear: 2015, toYear: 2016 },
          ],
          { birthYear: 1990 },
        );
        const teams = { dodgers: [dodgers], athletics: [athletics], none: [] }[cardTeams];
        const card = await printCard(ctx, w, {
          number: "CHAMP-13",
          printed: [{ kind: "player", name: "Max Muncy" }],
          extra: teams.length > 0 ? { teamOnCardIds: teams } : {},
        });
        return { w, young, old, card, athletics };
      });
    }
    const flagged = (out: { live: Array<{ playerId: unknown; onCardTeamInSetYear?: boolean }> }) =>
      out.live.filter((c) => c.onCardTeamInSetYear === true).map((c) => c.playerId);

    test("flags only the Muncy with a Dodgers stint covering the set's year", async () => {
      const t = newT();
      const { w, old, card } = await muncys(t, "dodgers");
      const out = await t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Max Muncy",
        sportId: w.sport,
      });
      expect(flagged(out)).toEqual([old]);
    });

    test("flags the other one when the card's team is the one he is on", async () => {
      const t = newT();
      const { w, young, card } = await muncys(t, "athletics");
      const out = await t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Max Muncy",
        sportId: w.sport,
      });
      // Both Muncys have an Athletics stint covering 2026 (the 2015-16 one does
      // not): the old one's 2015-16 stint is over, so only the young one counts.
      expect(flagged(out)).toEqual([young]);
    });

    test("flags the history candidates the same way", async () => {
      const t = newT();
      const { w, old, young, card } = await muncys(t, "dodgers");
      const out = await t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Max Muncy",
        sportId: w.sport,
        historyPlayerIds: [young, old],
      });
      expect(out.history.filter((c) => c.onCardTeamInSetYear).map((c) => c.playerId)).toEqual([old]);
    });

    test("a card with no team flags nobody", async () => {
      const t = newT();
      const { w, card } = await muncys(t, "none");
      const out = await t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Max Muncy",
        sportId: w.sport,
      });
      expect(flagged(out)).toEqual([]);
    });

    test("an undated stint, or one that ended before the year, is not on the team that year", async () => {
      const t = newT();
      const out = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx, { year: "2026" });
        const dodgers = await addTeam(ctx, w, "Los Angeles", "Dodgers");
        await addPlayer(ctx, w, "Max Muncy", [{ teamId: dodgers }]);
        await addPlayer(ctx, w, "Max Muncy", [{ teamId: dodgers, fromYear: 2018, toYear: 2020 }]);
        const card = await printCard(ctx, w, {
          number: "1",
          printed: [{ kind: "player", name: "Max Muncy" }],
          extra: { teamOnCardIds: [dodgers] },
        });
        return { w, card };
      });
      const res = await t.query(internal.tidyNames.lookupContext, {
        cardId: out.card,
        kind: "player",
        name: "Max Muncy",
        sportId: out.w.sport,
      });
      expect(flagged(res)).toEqual([]);
    });

    test("two on the team that year are both flagged: a tie, left to the walk to leave unchosen", async () => {
      const t = newT();
      const { w, card, old, young, athletics } = await muncys(t, "athletics");
      // Give the old one an open Athletics stint too.
      await t.run(async (ctx) => {
        const p = (await ctx.db.get(old))!;
        await ctx.db.patch(old, { teamYears: [...(p.teamYears ?? []), { teamId: athletics, fromYear: 2025 }] });
      });
      const out = await t.query(internal.tidyNames.lookupContext, {
        cardId: card,
        kind: "player",
        name: "Max Muncy",
        sportId: w.sport,
      });
      expect(flagged(out).sort()).toEqual([old, young].sort());
    });
  });
});
