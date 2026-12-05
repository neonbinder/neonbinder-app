/**
 * NEO-645 T3 / NEO-656 — "“It Takes Two CPC”, Lindor as a cameo" on the Sources disagree
 * tile: when it is offered (`cardContext.cameoOffer`) and the one mutation that
 * settles the card (`tidyCameo.pickSourceAsCameo`). Nothing is stored about the
 * pick: the disagreement's entry leaves the card and the picked name is taken
 * off its pending list.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { CAMEO_SHAPED_BATCH, markCameoShapedConflicts } from "./selectorOptions";
import { MAX_CAMEO_SHAPED_PAIRS } from "./tidyCameo";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { deriveCardAttention } from "./features/cardAttention";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_tidy_cameo_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
type Entry = NonNullable<Doc<"cardChecklist">["sourceDisagreements"]>[number];

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const CPC = "It Takes Two CPC";
const LINDOR = "Francisco Lindor";

const entry = (a: string[], b: string[]): Entry => ({
  field: "players",
  values: [
    { value: a, sources: ["bsc"] },
    { value: b, sources: ["checklist"] },
  ],
});

async function setup(t: T, values: Entry = entry([CPC], [LINDOR]), extra: Record<string, unknown> = {}) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const lindor = await addPlayer(ctx, w, LINDOR);
    const card = await printCard(ctx, w, {
      number: "7",
      pendingPlayerNames: [],
      extra: { cardName: LINDOR, teamOnCardIds: [w.mets], sourceDisagreements: [values], ...extra },
    });
    return { w, lindor, card };
  });
}

const offer = async (t: T, cardId: Id<"cardChecklist">) =>
  (await t.withIdentity(ADMIN).query(api.tidyCards.cardContext, { cardId }))!.cameoOffer;
const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

describe("when the shortcut is offered", () => {
  test("one side is exactly one NB player and the other is not: the name, the surname", async () => {
    const t = newT();
    const { card, lindor } = await setup(t);
    expect(await offer(t, card)).toEqual({ playerId: lindor, surname: "Lindor", name: CPC });
  });

  test("whichever source says which", async () => {
    const t = newT();
    const { card, lindor } = await setup(t, entry([LINDOR], [CPC]));
    expect(await offer(t, card)).toEqual({ playerId: lindor, surname: "Lindor", name: CPC });
  });

  test("the surname drops a generational suffix and keeps accents; one word is whole", async () => {
    const t = newT();
    const acuna = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await addPlayer(ctx, w, "Ronald Acuña Jr.");
      const pele = await addPlayer(ctx, w, "Pelé");
      const mk = (name: string, other: string) =>
        printCard(ctx, w, {
          number: name === "Pelé" ? "2" : "1",
          pendingPlayerNames: [],
          extra: { sourceDisagreements: [entry([other], [name])] },
        });
      return { p, pele, a: await mk("Ronald Acuña Jr.", "Hopping to It CPC"), b: await mk("Pelé", CPC) };
    });
    expect(await offer(t, acuna.a)).toEqual({
      playerId: acuna.p,
      surname: "Acuña",
      name: "Hopping to It CPC",
    });
    expect(await offer(t, acuna.b)).toMatchObject({ playerId: acuna.pele, surname: "Pelé" });
  });

});

describe("when there is no button", () => {
  test("both sides are players", async () => {
    const t = newT();
    const { card, w } = await setup(t);
    await t.run((ctx) => addPlayer(ctx, w, CPC));
    expect(await offer(t, card)).toBeUndefined();
  });

  test("neither side is a player", async () => {
    const t = newT();
    const { card } = await setup(t, entry([CPC], ["Hopping to It CPC"]));
    expect(await offer(t, card)).toBeUndefined();
  });

  test("a player's name is shared by two players: not exactly one", async () => {
    const t = newT();
    const { card, w } = await setup(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("players", {
        name: LINDOR,
        nameNormalized: normalizeEntityName(LINDOR),
        sportId: w.sport,
        lastUpdated: 1,
      });
    });
    expect(await offer(t, card)).toBeUndefined();
  });

  test("a name only an alias answers to is a question, not a player", async () => {
    const t = newT();
    const { card, lindor, w } = await setup(t, entry([CPC], ["Paco Lindor"]));
    await t.run((ctx) =>
      ctx.db.insert("playerAliases", {
        playerId: lindor,
        sportId: w.sport,
        aliasNormalized: normalizeEntityName("Paco Lindor"),
      }),
    );
    expect(await offer(t, card)).toBeUndefined();
  });

  test("a near spelling of the player's own name is the same person, not a title", async () => {
    const t = newT();
    const { card } = await setup(t, entry(["Francisco Lindorr"], [LINDOR]));
    expect(await offer(t, card)).toBeUndefined();
    const merrill = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, "Jackson Merrill");
      return printCard(ctx, w, {
        number: "1",
        pendingPlayerNames: [],
        extra: { sourceDisagreements: [entry(["Jackson Merril"], ["Jackson Merrill"])] },
      });
    });
    expect(await offer(t, merrill)).toBeUndefined();
  });

  test("a value of several names, or three values", async () => {
    const t = newT();
    const several = await setup(t, entry([CPC, "Someone Else"], [LINDOR]));
    expect(await offer(t, several.card)).toBeUndefined();
    const three = await setup(t, {
      field: "players",
      values: [
        { value: [CPC], sources: ["bsc"] },
        { value: [LINDOR], sources: ["checklist"] },
        { value: ["Other CPC"], sources: ["sportlots"] },
      ],
    });
    expect(await offer(t, three.card)).toBeUndefined();
  });

  test("the player is already on the card, as its player or a cameo", async () => {
    const t = newT();
    const { card, lindor } = await setup(t);
    await t.run((ctx) => ctx.db.patch(card, { secondaryPlayerIds: [lindor] }));
    expect(await offer(t, card)).toBeUndefined();
    await t.run((ctx) =>
      ctx.db.patch(card, {
        secondaryPlayerIds: undefined,
        playerIds: [lindor],
        playerLinks: [{ playerId: lindor, nameOnCard: LINDOR }],
      }),
    );
    expect(await offer(t, card)).toBeUndefined();
  });

  test("a teams disagreement offers nothing", async () => {
    const t = newT();
    const { card } = await setup(t, {
      field: "teams",
      values: [
        { value: ["Mets"], sources: ["bsc"] },
        { value: ["Padres"], sources: ["checklist"] },
      ],
    });
    expect(await offer(t, card)).toBeUndefined();
  });
});

describe("pickSourceAsCameo", () => {
  test("names the card for the other side, adds the player as a cameo, settles it, leaves the player empty, rebuilds the text", async () => {
    const t = newT();
    const { card, lindor } = await setup(t, entry([CPC], [LINDOR]), { listingTitle: "Typed by hand" });
    const out = await t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card });
    expect(out).toEqual({ playerId: lindor, name: CPC });

    const c = (await get(t, card))!;
    // 1. the card's name follows the pick, as "Use “It Takes Two CPC”" does.
    expect(c.cardName).toBe(CPC);
    // 2. the player is a cameo, in the field and its index.
    expect(c.secondaryPlayerIds).toEqual([lindor]);
    const links = await t.run((ctx) =>
      ctx.db
        .query("cardSecondaryPlayerLinks")
        .withIndex("by_card", (q) => q.eq("cardChecklistId", card))
        .collect(),
    );
    expect(links.map((l) => l.playerId)).toEqual([lindor]);
    // 3. the disagreement is settled: the card keeps only the result.
    expect(c.sourceDisagreements).toBeUndefined();
    // 4. the card's own player stays empty, and the picked name is answered
    //    "not a player" in the same call, on this card: nothing is left pending.
    expect(c.playerIds).toBeUndefined();
    expect(c.pendingPlayerNames).toBeUndefined();
    // 5. the title and description are rebuilt: the card's name where a
    //    player's would go, the cameo after it (Jason, 2026-11-22).
    expect(c.listingTitle).not.toBe("Typed by hand");
    expect(c.listingTitle).toBe(`Chrome Base ${CPC} ${LINDOR} #7 New York Mets Baseball`);
    expect(c.listingDescription).toContain(LINDOR);
  });

  test("keeps the cameos the card already had", async () => {
    const t = newT();
    const { card, lindor, w } = await setup(t);
    const soto = await t.run((ctx) => addPlayer(ctx, w, "Juan Soto"));
    await t.run((ctx) => ctx.db.patch(card, { secondaryPlayerIds: [soto] }));
    await t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card });
    expect((await get(t, card))!.secondaryPlayerIds).toEqual([soto, lindor]);
  });

  test("one click finishes the card: the cameo, no main player, and nothing to stop on", async () => {
    const t = newT();
    const { card, lindor } = await setup(t);
    await t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card });
    const c = (await get(t, card))!;
    expect(c.playerIds).toBeUndefined();
    expect(c.secondaryPlayerIds).toEqual([lindor]);
    expect(deriveCardAttention(c).items).toEqual([]);
  });

  test("the not-a-player answer is this card's only: another card printing that exact name still waits on it", async () => {
    const t = newT();
    const { card, w } = await setup(t);
    const other = await t.run((ctx) =>
      printCard(ctx, w, {
        number: "8",
        printed: [{ kind: "player", name: CPC }],
        extra: { cardName: CPC },
      }),
    );
    await t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card });
    const o = (await get(t, other))!;
    expect(o.pendingPlayerNames).toEqual([CPC]);
    expect(o.playerIds).toBeUndefined();
  });

  test("the name the cameo pick answered 'not a player' leaves a card with no player and nothing to stop on; a second answer for it is refused (the card no longer holds it)", async () => {
    const t = newT();
    const { card } = await setup(t);
    await t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card });
    await expect(
      t.withIdentity(ADMIN).mutation(api.tidyNames.answerName, {
        cardId: card,
        kind: "player",
        name: CPC,
        sportId: (await t.run((ctx) => ctx.db.get(card)))!.sportId,
        answer: { kind: "notEntity" },
      }),
    ).rejects.toThrow(/isn't on this card/);
    const c = (await get(t, card))!;
    expect(c.playerIds).toBeUndefined();
    expect(c.pendingPlayerNames).toBeUndefined();
    expect(c.secondaryPlayerIds).toHaveLength(1);
    expect(deriveCardAttention(c).items).toEqual([]);
    // The title is the card's name, then the cameo.
    expect(c.listingTitle).toBe(`Chrome Base ${CPC} ${LINDOR} #7 New York Mets Baseball`);
  });

  describe("NEO-645: 2026 Topps #118, 'Hopping to It CPC' with Acuña as the cameo", () => {
    const HOPPING = "Hopping to It CPC";
    const ACUNA = "Ronald Acuña Jr.";
    const run = async (withTeam: boolean) => {
      const t = newT();
      const card = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx, { year: "2026" });
        await addPlayer(ctx, w, ACUNA);
        const braves = await addTeam(ctx, w, "Atlanta", "Braves");
        return printCard(ctx, w, {
          number: "118",
          pendingPlayerNames: [],
          extra: {
            cardName: ACUNA,
            features: { season: "2026", manufacturer: "Topps" },
            ...(withTeam ? { teamOnCardIds: [braves] } : {}),
            sourceDisagreements: [entry([HOPPING], [ACUNA])],
          },
        });
      });
      await t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card });
      return (await get(t, card))!;
    };

    test("the name, then the cameo, when it fits", async () => {
      const c = await run(false);
      expect(c.cardName).toBe(HOPPING);
      expect(c.playerIds).toBeUndefined();
      expect(c.listingTitle).toBe("2026 Topps Chrome Base Hopping to It CPC Ronald Acuña Jr. #118 Baseball");
    });

    // NEO-711 rewrote this case's purpose. It used to pin "the cameo is the
    // first thing left out when it does not fit, and the name stays". The cut
    // list now makes step 2 (Base) first, and the cameo is step 14 (13 until
    // NEO-711 put the generational suffixes there, 2026-12-01), after the
    // sport (9). With the team the title is 86: step 2 brings it to 81, and
    // trim 1 (the "#") brings it to 80 before step 3, so the cameo stays.
    test("NEO-711: with the team, Base (step 2) and the '#' trim fit first and the cameo stays", async () => {
      const c = await run(true);
      expect(c.listingTitle).toBe("2026 Topps Chrome Hopping to It CPC Ronald Acuña Jr. 118 Atlanta Braves Baseball");
      expect(c.listingTitle!.length).toBeLessThanOrEqual(80);
      expect(c.secondaryPlayerIds).toHaveLength(1);
    });
  });

  test("refused when the server would not offer it; nothing is written", async () => {
    const t = newT();
    const { card } = await setup(t, entry([CPC], ["Hopping to It CPC"]));
    await expect(
      t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card }),
    ).rejects.toThrow(/no cameo to offer/);
    const c = (await get(t, card))!;
    expect(c.sourceDisagreements).toHaveLength(1);
    expect(c.secondaryPlayerIds).toBeUndefined();
  });

  test("a full cameo list refuses the whole write: the pick is not half done", async () => {
    const t = newT();
    const { card, w } = await setup(t);
    const ids = await t.run(async (ctx) => {
      const out: Id<"players">[] = [];
      for (let i = 0; i < 20; i++) out.push(await addPlayer(ctx, w, `Cameo Person${String.fromCharCode(97 + i)}`));
      return out;
    });
    await t.run((ctx) => ctx.db.patch(card, { secondaryPlayerIds: ids }));
    await expect(
      t.withIdentity(ADMIN).mutation(api.tidyCameo.pickSourceAsCameo, { cardId: card }),
    ).rejects.toThrow();
    const c = (await get(t, card))!;
    expect(c.sourceDisagreements).toHaveLength(1);
    expect(c.cardName).toBe(LINDOR);
  });
});

// NEO-645 — a player a walk write makes the card's own is taken out of its cameos
// in the same write; the title and description are built without the cameo.
describe("a cameo who becomes the card's player stops being a cameo", () => {
  const TYPED = "Typed by hand, out of date";

  /** A card with the player as a cameo (field and index row) and a typed title. */
  async function withCameo(t: T, values: Entry = entry([CPC], [LINDOR]), extra: Record<string, unknown> = {}) {
    const s = await setup(t, values, { listingTitle: TYPED, ...extra });
    await t.run(async (ctx) => {
      await ctx.db.patch(s.card, { secondaryPlayerIds: [s.lindor] });
      await ctx.db.insert("cardSecondaryPlayerLinks", {
        cardChecklistId: s.card,
        playerId: s.lindor,
        sportId: s.w.sport,
      });
    });
    return s;
  }

  const cameoRows = (t: T, cardId: Id<"cardChecklist">) =>
    t.run((ctx) =>
      ctx.db
        .query("cardSecondaryPlayerLinks")
        .withIndex("by_card", (q) => q.eq("cardChecklistId", cardId))
        .collect(),
    );

  /** The title as the generator builds it for the card as stored now. */
  async function expectRebuilt(t: T, cardId: Id<"cardChecklist">, lindor: Id<"players">) {
    const c = (await get(t, cardId))!;
    expect(c.playerIds).toEqual([lindor]);
    expect(c.secondaryPlayerIds).toBeUndefined();
    expect(await cameoRows(t, cardId)).toEqual([]);
    expect(c.listingTitle).not.toBe(TYPED);
    expect(c.listingTitle).toContain("Lindor");
    // Named once, as the card's player; the description has no cameo line.
    expect(c.listingTitle!.match(/Lindor/g)).toHaveLength(1);
    expect(c.listingDescription).toContain(LINDOR);
    expect(c.listingDescription).not.toContain("Cameo");
    return c;
  }

  test("pickSourceValue taking the cameo's own name as the player", async () => {
    const t = newT();
    const { card, lindor } = await withCameo(t);
    await t
      .withIdentity(ADMIN)
      .mutation(api.tidyCards.pickSourceValue, { cardId: card, field: "players", value: [LINDOR] });
    await expectRebuilt(t, card, lindor);
  });

  test("answerName linking the card's printed name to the cameo", async () => {
    const t = newT();
    const { lindor, w } = await withCameo(t);
    const card = await t.run(async (ctx) => {
      const id = await printCard(ctx, w, {
        number: "9",
        printed: [{ kind: "player", name: CPC }],
        extra: { teamOnCardIds: [w.mets], listingTitle: TYPED, secondaryPlayerIds: [lindor] },
      });
      await ctx.db.insert("cardSecondaryPlayerLinks", {
        cardChecklistId: id,
        playerId: lindor,
        sportId: w.sport,
      });
      return id;
    });
    await t.withIdentity(ADMIN).mutation(api.tidyNames.answerName, {
      cardId: card,
      kind: "player",
      name: CPC,
      sportId: w.sport,
      answer: { kind: "linkPlayer", playerId: lindor },
    });
    await expectRebuilt(t, card, lindor);
  });

  test("updateCard with playerIds and the walk's flag", async () => {
    const t = newT();
    const { card, lindor } = await withCameo(t);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id: card,
      playerIds: [lindor],
      regenerateListing: true,
    });
    await expectRebuilt(t, card, lindor);
    // The player-links index follows the write (unchanged by the cameo drop).
    const own = await t.run((ctx) =>
      ctx.db
        .query("cardPlayerLinks")
        .withIndex("by_card", (q) => q.eq("cardChecklistId", card))
        .collect(),
    );
    expect(own.map((r) => r.playerId)).toEqual([lindor]);
  });

  test("a cameo who is NOT the new player is kept", async () => {
    const t = newT();
    const { card, lindor, w } = await withCameo(t);
    const soto = await t.run((ctx) => addPlayer(ctx, w, "Juan Soto"));
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id: card,
      playerIds: [soto],
      regenerateListing: true,
    });
    const c = (await get(t, card))!;
    expect(c.playerIds).toEqual([soto]);
    expect(c.secondaryPlayerIds).toEqual([lindor]);
    expect((await cameoRows(t, card)).map((r) => r.playerId)).toEqual([lindor]);
  });
});

/**
 * NEO-736 — Match Cards shows no name pills for a players difference the cameo
 * button would offer. The server reads it with the button's own rule
 * (`cameoOfferForValues`) and stamps `cameoShaped` on the disagreement.
 */
describe("cameoShapedForSet: the same rule, on a disagreement still in Match Cards", () => {
  const askShaped = async (
    t: T,
    selectorOptionId: Id<"selectorOptions">,
    pairs: Array<{ first: string[]; second: string[] }>,
  ) => t.query(internal.tidyCameo.cameoShapedForSet, { selectorOptionId, pairs });

  test("a player against a name nobody answers to: yes, whichever side says which", async () => {
    const t = newT();
    const { w } = await setup(t);
    expect(
      await askShaped(t, w.set, [
        { first: [CPC], second: [LINDOR] },
        { first: [LINDOR], second: [CPC] },
      ]),
    ).toEqual([true, true]);
  });

  test("agrees with the Tidy Up button on the same values", async () => {
    const t = newT();
    const { w, card } = await setup(t);
    expect(!!(await offer(t, card))).toBe(true);
    expect(await askShaped(t, w.set, [{ first: [CPC], second: [LINDOR] }])).toEqual([true]);
  });

  test("a near spelling of the player's own name is the same person: no", async () => {
    const t = newT();
    const { w, card } = await setup(t, entry(["Francisco Lindorr"], [LINDOR]));
    expect(await offer(t, card)).toBeUndefined();
    expect(
      await askShaped(t, w.set, [{ first: ["Francisco Lindorr"], second: [LINDOR] }]),
    ).toEqual([false]);
  });

  test("a name only an alias answers to is a question, not a player: no", async () => {
    const t = newT();
    const { lindor, w } = await setup(t);
    await t.run((ctx) =>
      ctx.db.insert("playerAliases", {
        playerId: lindor,
        sportId: w.sport,
        aliasNormalized: normalizeEntityName("Paco Lindor"),
      }),
    );
    expect(await askShaped(t, w.set, [{ first: [CPC], second: ["Paco Lindor"] }])).toEqual([
      false,
    ]);
  });

  test("two players, no player at all, several names: no", async () => {
    const t = newT();
    const { w } = await setup(t);
    await t.run((ctx) => addPlayer(ctx, w, CPC));
    expect(
      await askShaped(t, w.set, [
        { first: [CPC], second: [LINDOR] },
        { first: ["Hopping to It CPC"], second: ["Other CPC"] },
        { first: ["Someone Else", LINDOR], second: ["Nobody CPC"] },
      ]),
    ).toEqual([false, false, false]);
  });

  test("a set with no sport above it answers no for every pair", async () => {
    const t = newT();
    const orphan = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "year",
        value: "2024",
        platformData: {},
        children: [],
        lastUpdated: 1,
      }),
    );
    expect(await askShaped(t, orphan, [{ first: [CPC], second: [LINDOR] }])).toEqual([false]);
  });

  // The fetch's cards, as `markCameoShapedConflicts` reads them.
  const fetched = (
    cardNumber: string,
    players: { marketplace: string[]; checklist: string[] },
    extra: {
      playersConflict?: { bsc: string[]; sportlots: string[] };
      platformData?: { bsc?: unknown; sportlots?: unknown };
    } = {},
  ) => ({ cardNumber, ...extra, checklistConflict: { players } });
  const runQueryOn = (t: T, asked?: number[]) =>
    ({
      runQuery: ((fn: unknown, args: { pairs: unknown[] }) => {
        asked?.push(args.pairs.length);
        return (t.query as unknown as (f: unknown, a: unknown) => Promise<unknown>)(fn, args);
      }) as never,
    }) as const;

  test("the fetch's helper stamps only the cameo-shaped disagreements, and only one-name ones are asked", async () => {
    const t = newT();
    const { w } = await setup(t);
    const cameo = fetched("1", { marketplace: [CPC], checklist: [LINDOR] });
    const plain = fetched("2", { marketplace: ["Dax Kilby"], checklist: ["Max Kilby"] });
    const several = fetched("3", { marketplace: [CPC, "Someone Else"], checklist: [LINDOR] });
    const teamsOnly = { cardNumber: "4", checklistConflict: { teams: { marketplace: ["Mets"] } } };
    const asked: number[] = [];
    await markCameoShapedConflicts(runQueryOn(t, asked), w.set, [cameo, plain, several, teamsOnly]);
    expect(asked).toEqual([2]);
    expect(cameo.checklistConflict.players).toMatchObject({ cameoShaped: true });
    expect(plain.checklistConflict.players).not.toHaveProperty("cameoShaped");
    expect(several.checklistConflict.players).not.toHaveProperty("cameoShaped");
  });

  // Tidy Up's button reads the stored entry, which `buildDisagreements` makes
  // from BSC's, SportLots' and the checklist's names: three values offer nothing.
  test("BSC one name, SportLots another, the checklist a third: not marked, it keeps its pills", async () => {
    const t = newT();
    const { w } = await setup(t);
    const platformData = { bsc: { ref: "b" }, sportlots: { ref: "s" } };
    const three = fetched(
      "5",
      { marketplace: [CPC], checklist: [LINDOR] },
      { playersConflict: { bsc: [CPC], sportlots: ["Other CPC"] }, platformData },
    );
    // The same card without the SportLots roster is the two-value cameo shape.
    const two = fetched("6", { marketplace: [CPC], checklist: [LINDOR] }, { platformData });
    // BSC and SportLots disagree, but the checklist names one of them: two values.
    const folded = fetched(
      "7",
      { marketplace: [CPC], checklist: [LINDOR] },
      { playersConflict: { bsc: [CPC], sportlots: [LINDOR] }, platformData },
    );
    const asked: number[] = [];
    await markCameoShapedConflicts(runQueryOn(t, asked), w.set, [three, two, folded]);
    expect(asked).toEqual([2]);
    expect(three.checklistConflict.players).not.toHaveProperty("cameoShaped");
    expect(two.checklistConflict.players).toMatchObject({ cameoShaped: true });
    expect(folded.checklistConflict.players).toMatchObject({ cameoShaped: true });
  });

  test("a lookup that fails marks nothing and logs one line without a name", async () => {
    const t = newT();
    const { w } = await setup(t);
    const cameo = fetched("1", { marketplace: [CPC], checklist: [LINDOR] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await markCameoShapedConflicts(
        {
          runQuery: (() => {
            throw new TypeError("down");
          }) as never,
        },
        w.set,
        [cameo],
      );
      expect(cameo.checklistConflict.players).not.toHaveProperty("cameoShaped");
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(JSON.parse(line)).toMatchObject({
        msg: "cameo_shaped_check_skipped",
        batchSize: CAMEO_SHAPED_BATCH,
        failedBatches: 1,
        errorClass: "TypeError",
      });
      expect(line).not.toContain(CPC);
      expect(line).not.toContain(LINDOR);
    } finally {
      warn.mockRestore();
    }
  });

  test("the fetch's batch size is the query's own cap", () => {
    expect(CAMEO_SHAPED_BATCH).toBe(MAX_CAMEO_SHAPED_PAIRS);
  });
});
