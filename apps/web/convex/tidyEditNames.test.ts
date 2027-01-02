/**
 * NEO-706 — `tidyEditNames.editCardNames`: the admin edits a card's own text and
 * the card takes it as a new name (this card only): cardName written, links
 * cleared, the text split by the ingest splitter, waiting names linked again.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { syncPlayerAliases } from "./players";
import { careerGapPairs } from "./lib/careerGapPairs";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, WORLD_NOW } from "../lib/testing/tidy-world";
import {
  EDIT_NAMES_CARD_GONE,
  EDIT_NAMES_EMPTY,
  EDIT_NAMES_SOURCES_DISAGREE,
  EDIT_NAMES_TOO_LONG,
  EDIT_NAMES_TOO_MANY,
} from "./tidyEditNames";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_edit_names_admin", role: "admin" };
const MEMBER = { subject: "user_edit_names_member" };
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

const JUDGE = "Aaron Judge";
const SOTO = "Juan Soto";
const KIM = "Hye-Seong Kim";

const card = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));
const admin = (t: T) => t.withIdentity(ADMIN);
const edit = (t: T, cardId: Id<"cardChecklist">, text: string, skip?: string[]) =>
  t.withIdentity(ADMIN).mutation(api.tidyEditNames.editCardNames, {
    cardId,
    text,
    ...(skip ? { skip } : {}),
  });

describe("editCardNames", () => {
  test("splits the raw text into the players' names and links the names one player answers to, leaving cardName as it was (NEO-742)", async () => {
    const t = newT();
    const { id, judge, soto } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const judge = await addPlayer(ctx, w, JUDGE);
      const soto = await addPlayer(ctx, w, SOTO);
      return { id: await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Leaders"] }), judge, soto };
    });
    const cardNameBefore = (await card(t, id))!.cardName;
    const out = await edit(t, id, `${JUDGE} / ${SOTO} / Nobody Atall`);
    expect(out.names).toEqual([JUDGE, SOTO, "Nobody Atall"]);
    expect(out.linked).toEqual([
      { printed: JUDGE, player: JUDGE },
      { printed: SOTO, player: SOTO },
    ]);
    const c = (await card(t, id))!;
    expect(c.cardName).toBe(cardNameBefore);
    expect(c.playerIds).toEqual([judge, soto]);
    expect(c.pendingPlayerNames).toEqual(["Nobody Atall"]);
    expect(c.lastUpdated).toBeGreaterThan(WORLD_NOW);
  });

  test("clears the links the card had and matches again, leaving teams alone", async () => {
    const t = newT();
    const { id, soto, padres } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const judge = await addPlayer(ctx, w, JUDGE);
      const soto = await addPlayer(ctx, w, SOTO);
      const id = await printCard(ctx, w, {
        number: "2",
        extra: {
          playerIds: [judge],
          playerLinks: [{ playerId: judge, nameOnCard: JUDGE }],
          teamOnCardIds: [w.padres],
        },
      });
      return { id, soto, padres: w.padres };
    });
    await edit(t, id, SOTO);
    const c = (await card(t, id))!;
    expect(c.playerIds).toEqual([soto]);
    expect(c.playerLinks).toEqual([{ playerId: soto, nameOnCard: SOTO }]);
    expect(c.teamOnCardIds).toEqual([padres]);
  });

  test("a name the operator took back (skip) stays waiting", async () => {
    const t = newT();
    const { id, soto } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, JUDGE);
      const soto = await addPlayer(ctx, w, SOTO);
      return { id: await printCard(ctx, w, { number: "3" }), soto };
    });
    const out = await edit(t, id, `${JUDGE} / ${SOTO}`, [JUDGE]);
    expect(out.linked).toEqual([{ printed: SOTO, player: SOTO }]);
    const c = (await card(t, id))!;
    expect(c.playerIds).toEqual([soto]);
    expect(c.pendingPlayerNames).toEqual([JUDGE]);
  });

  test("a spelling that repeats under the name key is kept once, first spelling first", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "4" });
    });
    const out = await edit(t, id, "Wikelman Gonzalez / Wikelman González");
    expect(out.names).toEqual(["Wikelman Gonzalez"]);
    expect((await card(t, id))!.pendingPlayerNames).toEqual(["Wikelman Gonzalez"]);
  });

  test("text with no separator is one name, whatever it is", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "5" });
    });
    const cardNameBefore = (await card(t, id))!.cardName;
    const out = await edit(t, id, "Checklist");
    expect(out.names).toEqual(["Checklist"]);
    expect((await card(t, id))!.pendingPlayerNames).toEqual(["Checklist"]);
    expect((await card(t, id))!.cardName).toBe(cardNameBefore);
  });

  test("a trailing run of staff codes comes off before the text is split, and is stored in the card's attributes (NEO-871, NEO-915)", async () => {
    const t = newT();
    const cases: Array<[string, string[], string[]]> = [
      ["Brett Kennedy PC", ["Brett Kennedy"], ["PC"]],
      ["Jacoby Dale HC / TA", ["Jacoby Dale"], ["HC", "TA"]],
      ["Caitlin Haworth MP / N", ["Caitlin Haworth"], ["MP", "N"]],
      ["Brian Pozos CO", ["Brian Pozos"], ["CO"]],
      ["Mar-Kun / Rine-Chan / Zu-Chan MAS", ["Mar-Kun", "Rine-Chan", "Zu-Chan"], ["MAS"]],
      ["Jose Caceres / Brett Kennedy PC", ["Jose Caceres", "Brett Kennedy"], ["PC"]],
      ["Lena Valenzuela MGR / SAGM", ["Lena Valenzuela"], ["MGR", "SAGM"]],
      ["Pete Rose MGR", ["Pete Rose"], ["MGR"]],
    ];
    for (const [text, names, stored] of cases) {
      // A fresh card per case: the codes are unioned into what the card already has.
      const id = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        return printCard(ctx, w, { number: "6" });
      });
      const out = await edit(t, id, text);
      expect(out.names, text).toEqual(names);
      const c = (await card(t, id))!;
      expect(c.pendingPlayerNames, text).toEqual(names);
      expect(c.attributes, text).toEqual(stored);
    }
  });

  test("the codes are added to what the card already carries, none removed, and a typed LL comes off like any tag (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "9", extra: { attributes: ["RC", "HC"] } });
    });
    const out = await edit(t, id, "Pat Smith LL HC / PC");
    // LL is a tag on the Tags list like HC and PC (Jason, 2026-12-19: "work the
    // same"): the whole run comes off and is stored, once.
    expect(out.names).toEqual(["Pat Smith"]);
    expect((await card(t, id))!.attributes).toEqual(["RC", "HC", "LL", "PC"]);
    // Taking the same codes again adds nothing.
    await edit(t, id, "Pat Smith HC / PC");
    expect((await card(t, id))!.attributes).toEqual(["RC", "HC", "LL", "PC"]);
  });

  test("a code is stored once, whatever its case on the card (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "9", extra: { attributes: ["hc"] } });
    });
    await edit(t, id, "Pat Smith HC");
    expect((await card(t, id))!.attributes).toEqual(["hc"]);
  });

  test("no code taken leaves the card's attributes as they were (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "9", extra: { attributes: ["RC"] } });
    });
    await edit(t, id, "Pat Smith");
    expect((await card(t, id))!.attributes).toEqual(["RC"]);
    const bare = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "9" });
    });
    await edit(t, bare, "Pat Smith");
    expect((await card(t, bare))!.attributes).toBeUndefined();
  });

  test("a named code is stored on the card and named in its description (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "9" });
    });
    await admin(t).mutation(api.attributeTags.save, { token: "PC", name: "Pitching Coach" });
    await edit(t, id, "Pat Smith PC");
    const c = (await card(t, id))!;
    expect(c.attributes).toEqual(["PC"]);
    // A named tag is part of what a title says; a title that was written before the
    // code was stored would not know it. The stored description names the tag.
    expect(c.listingDescription ?? "").toContain("Pitching Coach");
  });

  test("MGR raises the manager career question for the card (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, "Pete Rose");
      return printCard(ctx, w, { number: "9", extra: { teamOnCardIds: [w.padres] } });
    });
    await edit(t, id, "Pete Rose MGR");
    const c = (await card(t, id))!;
    expect(c.attributes).toEqual(["MGR"]);
    expect(c.playerIds).toHaveLength(1);
    // The card's own pairs now ask the manager question, which a player-only card does not.
    expect(careerGapPairs([c]).map((pair) => pair.role)).toEqual(["manager"]);
    await edit(t, id, "Pete Rose");
    expect(careerGapPairs([(await card(t, id))!]).map((pair) => pair.role)).toEqual(["manager"]);
    const plain = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, "Pete Rose");
      return printCard(ctx, w, { number: "9", extra: { teamOnCardIds: [w.padres] } });
    });
    await edit(t, plain, "Pete Rose");
    expect(careerGapPairs([(await card(t, plain))!]).map((pair) => pair.role)).toEqual([undefined]);
  });

  test("the tags read are the Tags list's: an added tag comes off and a forgotten one stays (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "8" });
    });
    // A starting tag reads with no row; a tag not on the list is not yet one.
    expect((await edit(t, id, "Pat Smith TRAINR")).names).toEqual(["Pat Smith TRAINR"]);
    expect((await card(t, id))!.attributes).toBeUndefined();
    await admin(t).mutation(api.attributeTags.add, { token: "trainr" });
    expect((await edit(t, id, "Pat Smith TRAINR")).names).toEqual(["Pat Smith"]);
    expect((await edit(t, id, "Pat Smith HC / TRAINR")).names).toEqual(["Pat Smith"]);
    expect((await card(t, id))!.attributes).toEqual(["TRAINR", "HC"]);
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    expect((await edit(t, id, "Pat Smith HC")).names).toEqual(["Pat Smith HC"]);
    expect((await edit(t, id, "Pat Smith PC")).names).toEqual(["Pat Smith"]);
  });

  test("a forgotten card-type chip stays on the name, and is asked about again (NEO-915)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "8" });
    });
    expect((await edit(t, id, "Pat Smith LL")).names).toEqual(["Pat Smith"]);
    expect((await card(t, id))!.attributes).toEqual(["LL"]);
    await admin(t).mutation(api.attributeTags.forget, { token: "LL" });
    expect((await edit(t, id, "Pat Smith LL")).names).toEqual(["Pat Smith LL"]);
    // A mixed run comes off whole while every tag in it is on the list.
    expect((await edit(t, id, "Brian Pozos CO HC")).names).toEqual(["Brian Pozos"]);
    // The run stops at the forgotten chip: HC comes off, LL stays where it was typed.
    expect((await edit(t, id, "Brian Pozos LL HC")).names).toEqual(["Brian Pozos LL"]);
  });

  test("a lone N, other case, codes alone and a tag word inside a name are kept as typed (NEO-871, NEO-1109)", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "7" });
    });
    for (const [text, names] of [
      ["Pat Smith N", ["Pat Smith N"]],
      ["Pat HC Smith", ["Pat HC Smith"]],
      ["Pat Smith Mas", ["Pat Smith Mas"]],
      ["HC / TA", ["HC", "TA"]],
    ] as Array<[string, string[]]>) {
      expect((await edit(t, id, text)).names, text).toEqual(names);
    }
  });

  test("a typed name can be corrected: a tag word an ordinary word follows stays; at the end or between separators it comes off (NEO-1109)", async () => {
    const cases: Array<[string, string[], string[] | undefined]> = [
      ["BC Place Stadium", ["BC Place Stadium"], undefined],
      ["RB St. Clair", ["RB St. Clair"], undefined],
      ["Sunset AT Wrigley", ["Sunset AT Wrigley"], undefined],
      ["SUNSET AT WRIGLEY", ["SUNSET AT WRIGLEY"], undefined],
      ["Pat Smith, HC, Juan Soto", ["Pat Smith", "Juan Soto"], ["HC"]],
      ["BC Place Stadium PC", ["BC Place Stadium"], ["PC"]],
      // The code-table letters come off wherever they stand.
      ["Pat SP Smith", ["Pat Smith"], ["SP"]],
    ];
    for (const [text, names, stored] of cases) {
      const t = newT();
      const id = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        return printCard(ctx, w, { number: "8" });
      });
      expect((await edit(t, id, text)).names, text).toEqual(names);
      expect((await card(t, id))!.attributes, text).toEqual(stored);
    }
  });

  test("empty text, an over-long text and an over-full roster are refused and write nothing", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "6", pendingPlayerNames: ["Keep Me"] });
    });
    const before = await card(t, id);
    expect(EDIT_NAMES_EMPTY).toBe("Type the players' names on the card.");
    await expect(edit(t, id, "  ​ ")).rejects.toThrow(EDIT_NAMES_EMPTY);
    // The Edit names screen holds the players' names: its refusal says so, not "card name".
    expect(EDIT_NAMES_TOO_LONG).toBe("That's too long for the players' names. Trim it and try again.");
    await expect(edit(t, id, "x".repeat(121))).rejects.toThrow(EDIT_NAMES_TOO_LONG);
    // Refused on the raw text, before cleansing (MAX_PLAYER_NAME_LENGTH * 4).
    await expect(edit(t, id, "x".repeat(481))).rejects.toThrow(EDIT_NAMES_TOO_LONG);
    const many = Array.from({ length: 21 }, (_, i) => `N${String.fromCharCode(97 + i)}`).join(" / ");
    await expect(edit(t, id, many)).rejects.toThrow(EDIT_NAMES_TOO_MANY);
    expect(await card(t, id)).toEqual(before);
  });

  test("is refused while the card's sources disagree on its players", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, {
        number: "7",
        extra: {
          sourceDisagreements: [
            {
              field: "players",
              values: [
                { value: [JUDGE], sources: ["bsc"] },
                { value: [SOTO], sources: ["sportlots"] },
              ],
            },
          ],
        },
      });
    });
    await expect(edit(t, id, JUDGE)).rejects.toThrow(EDIT_NAMES_SOURCES_DISAGREE);
  });

  test("a card that is gone is refused", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const id = await printCard(ctx, w, { number: "8" });
      await ctx.db.delete(id);
      return id;
    });
    await expect(edit(t, id, JUDGE)).rejects.toThrow(EDIT_NAMES_CARD_GONE);
  });

  test("an alias-answered name links keeping the spelling the text gave", async () => {
    const t = newT();
    const { id, kim } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const kim = await addPlayer(ctx, w, "Kim Ha-Seong", undefined, { aliases: [KIM] });
      await syncPlayerAliases(ctx, { playerId: kim });
      return { id: await printCard(ctx, w, { number: "9" }), kim };
    });
    const out = await edit(t, id, KIM);
    expect(out.linked).toEqual([{ printed: KIM, player: "Kim Ha-Seong" }]);
    expect((await card(t, id))!.playerLinks).toEqual([{ playerId: kim, nameOnCard: KIM }]);
  });

  test("only an admin may edit", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return printCard(ctx, w, { number: "10" });
    });
    await expect(
      t.withIdentity(MEMBER).mutation(api.tidyEditNames.editCardNames, { cardId: id, text: JUDGE }),
    ).rejects.toThrow();
  });
});
