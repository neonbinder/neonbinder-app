/**
 * NEO-773 — "Update Cards" (`cardFeaturesResolve`): the plan the confirm dialog
 * reads and the paged run that re-evaluates the attributes of the cards beneath
 * a row.
 *
 *   Baseball › 2024 › Topps (setName)
 *     › Base (variantType)
 *     › Inserts (variantType)
 *         › Chrome (insert) › Chrome Gold (parallel)
 *         › Heritage (insert)
 *
 * Jason, 2026-12-09: "if the Insert level set 20 but the specific insert
 * variant set it to 130 then the card should resolve to 130". Each card
 * resolves from the row it hangs from; the row pressed only sets the scope.
 * A value that row holds replaces the card's own, one it does not hold leaves
 * the card alone. A row with no cards is not a target, and no selector row is
 * ever written.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { generateListingDescription } from "./features/generateListing";
import { listingInputsForStoredCard, titleForStoredCard } from "./storedCardTitle";
import { teamRowFields } from "./lib/teamRow";
import {
  UPDATE_CARDS_CHECKLIST_CHANGED,
  UPDATE_CARDS_COUNT_CAP,
  UPDATE_CARDS_MAX_ROWS,
  UPDATE_CARDS_PAGE,
  UPDATE_CARDS_ROW_COUNT,
  UPDATE_CARDS_ROW_MISSING,
  UPDATE_CARDS_ROW_NOT_IN_SET,
  UPDATE_CARDS_TITLE_SAMPLES,
  UPDATE_CARDS_WRONG_LEVEL,
  updateCardsStoppedMessage,
  type UpdateCardsPage,
} from "./cardFeaturesResolve";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;
type CardId = Id<"cardChecklist">;

const ADMIN = { subject: "admin_neo773_update", role: "admin" };
const SIGNED_IN = { subject: "user_neo773_update" };
const NOW = 1_700_000_000_000;

let harnesses: T[] = [];
function harness(): T {
  const t = convexTest(schema, modules);
  harnesses.push(t);
  return t;
}

beforeEach(() => {
  harnesses = [];
  vi.stubGlobal("fetch", (async (url: string | URL) => {
    throw new Error(`NEO-773: test must not reach the network: ${String(url)}`);
  }) as unknown as typeof fetch);
});

afterEach(async () => {
  for (const t of harnesses) {
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.state.kind === "pending" || job.state.kind === "inProgress") {
          await ctx.scheduler.cancel(job._id);
        }
      }
    });
  }
  harnesses = [];
  vi.unstubAllGlobals();
});

type Rows = {
  sport: RowId;
  year: RowId;
  setName: RowId;
  base: RowId;
  inserts: RowId;
  chrome: RowId;
  gold: RowId;
  heritage: RowId;
};

async function seed(
  t: T,
  features: Partial<Record<keyof Rows, Record<string, string>>> = {},
  counts: Partial<Record<keyof Rows, number>> = {},
): Promise<Rows> {
  return t.run(async (ctx) => {
    const mk = async (
      key: keyof Rows,
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId: RowId | undefined,
    ) => {
      const id = await ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...(features[key] ? { features: features[key] } : {}),
        ...(counts[key] !== undefined ? { cardCount: counts[key] } : {}),
      });
      if (parentId) {
        const parent = await ctx.db.get(parentId);
        await ctx.db.patch(parentId, { children: [...(parent!.children ?? []), id] });
      }
      return id;
    };
    const sport = await mk("sport", "sport", "Baseball", undefined);
    const year = await mk("year", "year", "2024", sport);
    const setName = await mk("setName", "setName", "Topps", year);
    const base = await mk("base", "variantType", "Base", setName);
    const inserts = await mk("inserts", "variantType", "Inserts", setName);
    const chrome = await mk("chrome", "insert", "Chrome", inserts);
    const gold = await mk("gold", "parallel", "Chrome Gold", chrome);
    const heritage = await mk("heritage", "insert", "Heritage", inserts);
    return { sport, year, setName, base, inserts, chrome, gold, heritage };
  });
}

let cardSeq = 0;
async function card(t: T, selectorOptionId: RowId, extra: Partial<Doc<"cardChecklist">> = {}): Promise<CardId> {
  cardSeq++;
  return t.run((ctx) =>
    insertTestCard(ctx, {
      selectorOptionId,
      cardNumber: String(cardSeq),
      cardName: `Card ${cardSeq}`,
      platformData: {},
      sortOrder: cardSeq,
      lastUpdated: NOW,
      ...extra,
    }),
  );
}

const cardOf = (t: T, id: CardId) => t.run(async (ctx) => (await ctx.db.get(id))!);
const rowOf = (t: T, id: RowId) => t.run(async (ctx) => (await ctx.db.get(id))!);

/** Run every page from `rootId` and hand back each page. */
async function runAll(t: T, rootId: RowId): Promise<UpdateCardsPage[]> {
  const asAdmin = t.withIdentity(ADMIN);
  const pages: UpdateCardsPage[] = [];
  let cursor: string | null = null;
  do {
    const page: UpdateCardsPage = await asAdmin.mutation(api.cardFeaturesResolve.updateCardsPage, {
      selectorOptionId: rootId,
      cursor,
    });
    pages.push(page);
    cursor = page.cursor;
  } while (cursor !== null && pages.length < 50);
  return pages;
}

const MODERN = "Modern (1980-Now)";
const VINTAGE = "Vintage (1970-79)";

describe("updateCardsPlan", () => {
  test("lists the rows that hold cards in walk order, each counted against its own row", async () => {
    const t = harness();
    const rows = await seed(
      t,
      { chrome: { era: MODERN }, gold: { era: MODERN }, heritage: { era: MODERN } },
      { base: 0, inserts: 0, chrome: 2, gold: 1, heritage: 1 },
    );
    await card(t, rows.chrome, { features: { era: MODERN } });
    await card(t, rows.chrome, { features: { era: VINTAGE } });
    await card(t, rows.gold);
    await card(t, rows.heritage, { features: { era: MODERN } });

    const plan = await t.withIdentity(ADMIN).query(api.cardFeaturesResolve.updateCardsPlan, {
      selectorOptionId: rows.setName,
    });
    // Base and Inserts hold no cards (cardCount 0): never listed.
    expect(plan.targets.map((x) => [x.name, x.level, x.toChange])).toEqual([
      ["Chrome", "insert", 1],
      ["Chrome Gold", "parallel", 1],
      ["Heritage", "insert", 0],
    ]);
    expect(plan.cardsToChange).toBe(2);
    expect(plan.cardsMatching).toBe(2);
    expect(plan.walkTruncated).toBe(false);
    expect(plan.countTruncated).toBe(false);
    expect(Object.keys(plan).sort()).toEqual([
      "cardsMatching",
      "cardsToChange",
      "countTruncated",
      "targets",
      "walkTruncated",
    ]);
  });

  test("a card is counted against its own row, not the row pressed", async () => {
    const t = harness();
    // Chrome says 20, its parallel says 130: a card on the parallel already at
    // 130 matches even though the pressed row (Chrome) says 20.
    const rows = await seed(t, { chrome: { cardThickness: "20" }, gold: { cardThickness: "130" } });
    await card(t, rows.chrome, { features: { cardThickness: "20" } });
    await card(t, rows.gold, { features: { cardThickness: "130" } });
    await card(t, rows.gold, { features: { cardThickness: "20" } });
    const plan = await t.withIdentity(ADMIN).query(api.cardFeaturesResolve.updateCardsPlan, {
      selectorOptionId: rows.chrome,
    });
    expect(plan.cardsToChange).toBe(1);
    expect(plan.cardsMatching).toBe(2);
  });

  test("a row listed in children whose parentId is another row is not walked", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { era: MODERN } }, { base: 0 });
    const stray = await t.run(async (ctx) => {
      // Parented to the set, but also listed under Inserts.
      const id = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Stray",
        parentId: rows.base,
        platformData: {},
        children: [],
        features: { era: VINTAGE },
        lastUpdated: NOW,
      });
      const inserts = await ctx.db.get(rows.inserts);
      await ctx.db.patch(rows.inserts, { children: [...(inserts!.children ?? []), id] });
      return id;
    });
    await card(t, stray);
    const plan = await t.withIdentity(ADMIN).query(api.cardFeaturesResolve.updateCardsPlan, {
      selectorOptionId: rows.inserts,
    });
    expect(plan.targets.map((x) => x.name)).not.toContain("Stray");
  });

  test("a count past the cap is a floor", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { era: MODERN } }, { gold: 0, heritage: 0 });
    await t.run(async (ctx) => {
      for (let i = 0; i < UPDATE_CARDS_COUNT_CAP + 1; i++) {
        await insertTestCard(ctx, {
          selectorOptionId: rows.chrome,
          cardNumber: String(i),
          cardName: `Card ${i}`,
          platformData: {},
          sortOrder: i,
          lastUpdated: NOW,
        });
      }
    });
    const plan = await t.withIdentity(ADMIN).query(api.cardFeaturesResolve.updateCardsPlan, {
      selectorOptionId: rows.chrome,
    });
    expect(plan.countTruncated).toBe(true);
    expect(plan.cardsToChange).toBe(UPDATE_CARDS_COUNT_CAP);
  });
});

describe("updateCardsPage: Replace", () => {
  test("a held attribute replaces the card's; one the row does not hold, and the keys a card never takes, are left alone", async () => {
    const t = harness();
    const rows = await seed(
      t,
      {
        chrome: {
          era: MODERN,
          cardThickness: "35",
          // A row can hold these; a card never takes them from it.
          parallelName: "Base",
          signedBy: "Row Signer",
          cardType: "Insert",
          manufacturer: "Topps",
          autographFormat: "On Card",
          defaultPrintRun: "99",
          league: "MLB",
        },
      },
      { gold: 0 },
    );
    const a = await card(t, rows.chrome, {
      features: { era: VINTAGE, cardSize: "Standard", signedBy: "Card Signer", cardType: "Base" },
    });
    const b = await card(t, rows.chrome);

    const pages = await runAll(t, rows.chrome);
    // The empty parallel beneath holds no cards: it is not a target.
    expect(pages.map((p) => [p.updated, p.alreadyMatched])).toEqual([[2, 0]]);

    expect((await cardOf(t, a)).features).toEqual({
      era: MODERN,
      cardThickness: "35",
      cardSize: "Standard",
      signedBy: "Card Signer",
      cardType: "Base",
    });
    expect((await cardOf(t, b)).features).toEqual({ era: MODERN, cardThickness: "35" });
    // No selector row is written by the run.
    expect((await rowOf(t, rows.chrome)).lastUpdated).toBe(NOW);
    expect((await rowOf(t, rows.gold)).features).toBeUndefined();
  });

  test("an old Card Thickness \"20pt\" is applied as stored and does not throw", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { cardThickness: "20pt" } });
    const a = await card(t, rows.chrome);
    await runAll(t, rows.chrome);
    expect((await cardOf(t, a)).features).toEqual({ cardThickness: "20pt" });
  });

  test("trait toggles replace the chips: on adds, off removes, a toggle the row does not hold leaves the card alone", async () => {
    const t = harness();
    const rows = await seed(t, {
      chrome: {
        shortPrint: "SSP",
        isReprint: "false",
        isCaseHit: "true",
        isRelic: "false",
        // isProspect is not held: the card's PROSPECT chip stays.
      },
    });
    const a = await card(t, rows.chrome, { attributes: ["RC", "SP", "REPRINT", "PROSPECT", "RELIC"] });
    await runAll(t, rows.chrome);
    const after = await cardOf(t, a);
    expect(after.attributes).toEqual(["RC", "PROSPECT", "SSP", "CASEHIT"]);
    // A trait is a chip, never a feature.
    expect(after.features ?? {}).toEqual({});
  });

  test("the row's default Print run overwrites every card's run; no default leaves it alone", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { defaultPrintRun: "99" } });
    const a = await card(t, rows.chrome, { printRun: 25 });
    const b = await card(t, rows.chrome);
    await runAll(t, rows.chrome);
    expect((await cardOf(t, a)).printRun).toBe(99);
    expect((await cardOf(t, b)).printRun).toBe(99);

    const rows2 = await seed(t, { chrome: { era: MODERN } });
    const c = await card(t, rows2.chrome, { printRun: 25 });
    await runAll(t, rows2.chrome);
    expect((await cardOf(t, c)).printRun).toBe(25);
  });

  test("the pressed row only sets the scope: its own values are not laid on cards of a row that holds none", async () => {
    const t = harness();
    const rows = await seed(
      t,
      { setName: { defaultPrintRun: "99", era: VINTAGE, cardThickness: "20" }, chrome: { era: MODERN } },
      { base: 0, inserts: 0 },
    );
    const a = await card(t, rows.chrome, { printRun: 25 });
    await runAll(t, rows.setName);
    const after = await cardOf(t, a);
    expect(after.printRun).toBe(25);
    // Chrome says MODERN and holds no thickness: the set's VINTAGE and 20 are not applied.
    expect(after.features).toEqual({ era: MODERN });
  });

  test("Signed By is seeded when Autographed flips on, as setCardFeature does; an AU card takes its row's Autograph format where the row holds no value", async () => {
    const t = harness();
    const rows = await seed(t, {
      chrome: { autographed: "Sticker/Label" },
      // The Gold parallel holds no Autographed but names its format: its AU card takes it.
      gold: { autographFormat: "On Card" },
    });
    const signer = await t.run(async (ctx) => {
      const mkPlayer = (name: string) =>
        ctx.db.insert("players", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId: rows.sport,
          lastUpdated: NOW,
        });
      return [await mkPlayer("Pat Signer"), await mkPlayer("Sam Signer")];
    });
    const a = await card(t, rows.chrome, { playerIds: signer, features: { autographed: "None" } });
    const noPlayers = await card(t, rows.chrome);
    const gold = await card(t, rows.gold, {
      attributes: ["AU"],
      features: { autographed: "Sticker/Label" },
    });
    const goldNoChip = await card(t, rows.gold, { features: { autographed: "Sticker/Label" } });
    const goldPlain = await card(t, rows.gold);
    await runAll(t, rows.chrome);

    const after = await cardOf(t, a);
    expect(after.features).toEqual({ autographed: "Sticker/Label", signedBy: "Pat Signer, Sam Signer" });
    expect((await cardOf(t, noPlayers)).features).toEqual({ autographed: "Sticker/Label" });
    // The parallel's own format gives its signed cards their type. NEO-978: a card with a known
    // type is signed, chip or not; one with neither is never signed by a format.
    expect((await cardOf(t, gold)).features).toEqual({ autographed: "On Card" });
    expect((await cardOf(t, goldNoChip)).features).toEqual({ autographed: "On Card" });
    expect((await cardOf(t, goldNoChip)).attributes).toEqual(["AU"]);
    expect(await cardOf(t, goldPlain)).not.toHaveProperty("features.autographed");
    expect((await cardOf(t, goldPlain)).attributes ?? []).toEqual([]);
  });
});

describe("updateCardsPage: each card resolves from its own row", () => {
  test("Jason's case: the insert type says 20, the specific insert says 130, so the card resolves to 130", async () => {
    const t = harness();
    const rows = await seed(
      t,
      {
        inserts: { cardThickness: "20" },
        chrome: { cardThickness: "130" },
        gold: { cardThickness: "130" },
        heritage: { cardThickness: "20" },
      },
      { base: 0 },
    );
    const chromeCard = await card(t, rows.chrome, { features: { cardThickness: "20" } });
    const goldCard = await card(t, rows.gold, { features: { cardThickness: "20" } });
    const heritageCard = await card(t, rows.heritage, { features: { cardThickness: "35" } });

    await runAll(t, rows.inserts);

    expect((await cardOf(t, chromeCard)).features?.cardThickness).toBe("130");
    expect((await cardOf(t, goldCard)).features?.cardThickness).toBe("130");
    expect((await cardOf(t, heritageCard)).features?.cardThickness).toBe("20");
  });

  test("the set goes 20 to 35 after the inserts exist: rows beneath follow the edit, an override keeps 130, and pressing at the set updates every card", async () => {
    const t = harness();
    const rows = await seed(
      t,
      {
        setName: { cardThickness: "20" },
        base: { cardThickness: "20" },
        inserts: { cardThickness: "20" },
        chrome: { cardThickness: "20" },
        gold: { cardThickness: "130" },
        heritage: { cardThickness: "20" },
      },
      {},
    );
    const baseCard = await card(t, rows.base, { features: { cardThickness: "20" } });
    const chromeCard = await card(t, rows.chrome, { features: { cardThickness: "20" } });
    const goldCard = await card(t, rows.gold, { features: { cardThickness: "130" } });
    const heritageCard = await card(t, rows.heritage, { features: { cardThickness: "20" } });

    await t.withIdentity(ADMIN).mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: rows.setName,
      key: "cardThickness",
      value: "35",
    });
    // The edit alone changes no card.
    expect((await cardOf(t, chromeCard)).features?.cardThickness).toBe("20");

    await runAll(t, rows.setName);

    expect((await cardOf(t, baseCard)).features?.cardThickness).toBe("35");
    expect((await cardOf(t, chromeCard)).features?.cardThickness).toBe("35");
    expect((await cardOf(t, heritageCard)).features?.cardThickness).toBe("35");
    expect((await cardOf(t, goldCard)).features?.cardThickness).toBe("130");
  });

  test("a row with no cards (cardCount 0) is never a target, and a row never counted still is", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { era: MODERN } }, { base: 0, inserts: 0, gold: 0 });
    await card(t, rows.chrome);
    await card(t, rows.heritage);
    const pages = await runAll(t, rows.setName);
    expect(pages.map((p) => p.targetId)).toEqual([rows.chrome, rows.heritage]);
    expect(pages.every((p) => p.targetCount === 2)).toBe(true);
  });
});

describe("updateCardsPage: paging and reruns", () => {
  test("250 cards over 3 rows take 7 pages, the cursor resumes where it stopped, and a rerun finds every card matched and writes nothing", async () => {
    const t = harness();
    const rows = await seed(
      t,
      { chrome: { era: MODERN }, gold: { era: MODERN }, heritage: { era: MODERN } },
      { base: 0, inserts: 0 },
    );
    await t.run(async (ctx) => {
      const mkCards = async (rowId: RowId, n: number) => {
        for (let i = 0; i < n; i++) {
          await insertTestCard(ctx, {
            selectorOptionId: rowId,
            cardNumber: `${rowId}-${i}`,
            cardName: `Card ${i}`,
            platformData: {},
            sortOrder: i,
            lastUpdated: NOW,
          });
        }
      };
      await mkCards(rows.chrome, 130);
      await mkCards(rows.gold, 60);
      await mkCards(rows.heritage, 60);
    });

    const pages = await runAll(t, rows.inserts);
    expect(pages.map((p) => [p.targetIndex, p.scanned, p.updated])).toEqual([
      [0, UPDATE_CARDS_PAGE, UPDATE_CARDS_PAGE],
      [0, UPDATE_CARDS_PAGE, UPDATE_CARDS_PAGE],
      [0, 30, 30],
      [1, UPDATE_CARDS_PAGE, UPDATE_CARDS_PAGE],
      [1, 10, 10],
      [2, UPDATE_CARDS_PAGE, UPDATE_CARDS_PAGE],
      [2, 10, 10],
    ]);
    expect(pages.map((p) => p.targetCount)).toEqual([3, 3, 3, 3, 3, 3, 3]);
    expect(pages[pages.length - 1].cursor).toBeNull();
    const total = await t.run(async (ctx) => {
      const all = await ctx.db.query("cardChecklist").collect();
      return all.filter((c) => c.features?.era === MODERN).length;
    });
    expect(total).toBe(250);

    // Rerun: nothing to write, so nothing is written.
    const stamp = await t.run(async (ctx) => (await ctx.db.query("cardChecklist").first())!.lastUpdated);
    await new Promise((r) => setTimeout(r, 5));
    const again = await runAll(t, rows.inserts);
    expect(again.reduce((n, p) => n + p.updated, 0)).toBe(0);
    expect(again.reduce((n, p) => n + p.alreadyMatched, 0)).toBe(250);
    const stampAfter = await t.run(async (ctx) => (await ctx.db.query("cardChecklist").first())!.lastUpdated);
    expect(stampAfter).toBe(stamp);
  });

  test("a checklist that changed between pages is refused, and so is a cursor no page handed out", async () => {
    const t = harness();
    const rows = await seed(t, { inserts: { era: MODERN } }, { base: 0, inserts: 0 });
    await card(t, rows.chrome);
    await card(t, rows.gold);
    await card(t, rows.heritage);
    const asAdmin = t.withIdentity(ADMIN);

    const first = await asAdmin.mutation(api.cardFeaturesResolve.updateCardsPage, {
      selectorOptionId: rows.inserts,
      cursor: null,
    });
    expect(first.cursor).not.toBeNull();
    // Chrome leaves the checklist: the row the cursor names moved.
    await t.run(async (ctx) => {
      const inserts = await ctx.db.get(rows.inserts);
      await ctx.db.patch(rows.inserts, {
        children: (inserts!.children ?? []).filter((id) => id !== rows.chrome),
      });
    });
    await expect(
      asAdmin.mutation(api.cardFeaturesResolve.updateCardsPage, {
        selectorOptionId: rows.inserts,
        cursor: first.cursor,
      }),
    ).rejects.toThrow(UPDATE_CARDS_CHECKLIST_CHANGED);

    for (const cursor of ["nope", JSON.stringify({ i: 0, t: rows.chrome, c: null, r: rows.chrome })]) {
      await expect(
        asAdmin.mutation(api.cardFeaturesResolve.updateCardsPage, { selectorOptionId: rows.inserts, cursor }),
      ).rejects.toThrow(UPDATE_CARDS_CHECKLIST_CHANGED);
    }
  });

  test("a row with no cards beneath has nothing to walk", async () => {
    const t = harness();
    const rows = await seed(t, { base: { era: MODERN } }, { base: 0 });
    const pages = await runAll(t, rows.base);
    expect(pages).toEqual([
      {
        targetId: null,
        targetIndex: 0,
        targetCount: 0,
        scanned: 0,
        updated: 0,
        alreadyMatched: 0,
        cursor: null,
      },
    ]);
  });
});

describe("updateCardsPage: the listing description", () => {
  async function builderDescription(t: T, id: CardId): Promise<string> {
    return t.run(async (ctx) => {
      const c = (await ctx.db.get(id))!;
      return generateListingDescription((await listingInputsForStoredCard(ctx, c)).inputs);
    });
  }
  async function setDescription(t: T, id: CardId, text: string): Promise<void> {
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { listingDescription: text });
    });
  }

  test("an unedited description is rebuilt in the same write; a hand-written one stays", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { defaultPrintRun: "99", isRelic: "true" } });
    const plain = await card(t, rows.chrome);
    const edited = await card(t, rows.chrome);
    await setDescription(t, plain, await builderDescription(t, plain));
    await setDescription(t, edited, "Mint condition. Ships in a top loader.");

    await runAll(t, rows.chrome);

    const after = (await cardOf(t, plain)).listingDescription;
    expect(after).toBe(await builderDescription(t, plain));
    expect(after).toContain("/99");
    expect((await cardOf(t, edited)).listingDescription).toBe("Mint condition. Ships in a top loader.");
  });

  test("NEO-773: a thickness of 130 reaches an unedited description as its own line; a hand-written one stays", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { cardThickness: "130" } });
    const plain = await card(t, rows.chrome, { features: { cardThickness: "20" } });
    const edited = await card(t, rows.chrome, { features: { cardThickness: "20" } });
    await setDescription(t, plain, await builderDescription(t, plain));
    await setDescription(t, edited, "Mint condition. Ships in a top loader.");
    expect(await builderDescription(t, plain)).not.toContain("Card thickness");

    await runAll(t, rows.chrome);

    const after = (await cardOf(t, plain)).listingDescription!;
    expect(after).toContain("\nCard thickness: 130pt.");
    expect(after).toBe(await builderDescription(t, plain));
    expect((await cardOf(t, edited)).listingDescription).toBe("Mint condition. Ships in a top loader.");
  });

  test("the title is not regenerated and no listing is queued", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { isRelic: "true", defaultPrintRun: "99" } });
    const a = await card(t, rows.chrome, { listingTitle: "Hand typed title" });
    await runAll(t, rows.chrome);
    expect((await cardOf(t, a)).listingTitle).toBe("Hand typed title");
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs).toEqual([]);
  });
});

describe("updateCardsPage: a row's known autograph type signs its cards (NEO-978)", () => {
  async function generatedTitle(t: T, id: CardId): Promise<string> {
    return t.run(async (ctx) => (await titleForStoredCard(ctx, (await ctx.db.get(id))!)).title);
  }

  test("AU goes on with the type, a generated title gains AUTO, a typed one stays, and a second run writes nothing", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { autographed: "Sticker/Label" } });
    const plain = await card(t, rows.chrome);
    const typed = await card(t, rows.chrome, { listingTitle: "Hand typed title" });
    const before = await generatedTitle(t, plain);
    expect(before).not.toContain("AUTO");
    await t.run((ctx) => ctx.db.patch(plain, { listingTitle: before }));

    await runAll(t, rows.chrome);

    for (const id of [plain, typed]) {
      const after = await cardOf(t, id);
      expect(after.attributes).toEqual(["AU"]);
      expect(after.features?.autographed).toBe("Sticker/Label");
    }
    const title = (await cardOf(t, plain)).listingTitle;
    expect(title).toContain("AUTO");
    expect(title).toBe(await generatedTitle(t, plain));
    expect((await cardOf(t, typed)).listingTitle).toBe("Hand typed title");

    const again = await runAll(t, rows.chrome);
    expect(again.reduce((n, p) => n + p.updated, 0)).toBe(0);
  });

  test("a card it signs and a held card it answers are each queued for eBay, never BSC; a second run queues nothing", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { autographed: "On Card" } });
    const links = { platformData: { bsc: { ref: "bsc-1", src: "b0" }, sportlots: { ref: "sl-1", src: "s0" } } };
    const unsigned = await card(t, rows.chrome, links);
    const held = await card(t, rows.chrome, { ...links, attributes: ["AU"] });
    await t.run(async (ctx) => {
      const ownerId = "collector_neo978_update";
      for (const platform of ["bsc", "ebay"] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId, platform, listingStartedAt: NOW, lastUpdated: NOW });
      }
      const homeId = await ctx.db.insert("collectionContainers", { ownerId, kind: "box", name: "Box", lastUpdated: NOW });
      for (const cardId of [unsigned, held]) {
        await ctx.db.insert("collectionCopies", {
          ownerId,
          cardId,
          variantId: rows.chrome,
          setId: rows.setName,
          homeId,
          quantity: 1,
          lastUpdated: NOW,
        });
      }
    });
    const outbox = () => t.run((ctx) => ctx.db.query("listingOutbox").collect());

    await runAll(t, rows.chrome);
    await drainScheduled(t);

    const queued = await outbox();
    expect(queued.map((r) => `${r.cardId} ${r.platform}`).sort()).toEqual(
      [`${unsigned} ebay`, `${held} ebay`].sort(),
    );

    await runAll(t, rows.chrome);
    await drainScheduled(t);
    expect(await outbox()).toEqual(queued);
  });

  test("a row's None never takes a known type off a card, and a mixed insert's format signs nobody", async () => {
    const t = harness();
    const rows = await seed(t, {
      chrome: { autographed: "None" },
      heritage: { autographed: "None", autographFormat: "On Card" },
    });
    const signed = await card(t, rows.chrome, { attributes: ["AU"], features: { autographed: "Sticker/Label" } });
    const mixedSigned = await card(t, rows.heritage, { attributes: ["AU"], features: { autographed: "None" } });
    const mixedPlain = await card(t, rows.heritage, { attributes: ["RC"], features: { autographed: "None" } });
    await runAll(t, rows.inserts);
    expect((await cardOf(t, signed)).features?.autographed).toBe("Sticker/Label");
    expect((await cardOf(t, mixedSigned)).features?.autographed).toBe("On Card");
    expect((await cardOf(t, mixedPlain)).attributes).toEqual(["RC"]);
    expect((await cardOf(t, mixedPlain)).features?.autographed).toBe("None");
  });

  test("a full page of cards to sign, titles included, is one page's work", async () => {
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 170 } });
    harnesses.push(t);
    const rows = await seed(t, { chrome: { autographed: "On Card" } }, { base: 0, inserts: 0 });
    for (let i = 0; i < UPDATE_CARDS_PAGE; i++) await card(t, rows.chrome);
    const [first] = await runAll(t, rows.chrome);
    expect(first.updated).toBe(UPDATE_CARDS_PAGE);
  });
});

describe("updateCardsPage: the cost of a page", () => {
  test("a full page of 50 cards, each with its own player, team and description to rebuild, stays inside 170 documents", async () => {
    // Measured on NEO-978: the page passes at a cap of 165 and fails at 160: the
    // walk's row reads, the 50 cards, the shared team and the 50 players, plus
    // the 50 patches counted as
    // reads. The cap is Convex's per-execution document limit made small enough
    // to fail if the page ever reads a card's chain per card.
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 170 } });
    harnesses.push(t);
    const rows = await seed(t, { chrome: { era: MODERN, defaultPrintRun: "99", isRelic: "true" } }, {
      base: 0,
      inserts: 0,
    });
    const ids = await t.run(async (ctx) => {
      const team = await ctx.db.insert("teams", {
        ...teamRowFields({ location: "New York", name: "Yankees" }),
        sportId: rows.sport,
        lastUpdated: NOW,
      });
      const made: CardId[] = [];
      for (let i = 0; i < UPDATE_CARDS_PAGE; i++) {
        const player = await ctx.db.insert("players", {
          name: `Player ${i}`,
          nameNormalized: `player ${i}`,
          sportId: rows.sport,
          lastUpdated: NOW,
        });
        made.push(
          await insertTestCard(ctx, {
            selectorOptionId: rows.chrome,
            sportId: rows.sport,
            cardNumber: String(i),
            cardName: `Player ${i}`,
            platformData: {},
            sortOrder: i,
            lastUpdated: NOW,
            playerIds: [player],
            teamOnCardIds: [team],
          }),
        );
      }
      return made;
    });
    // Each card carries the builder's description, so the write rebuilds it.
    for (let i = 0; i < ids.length; i += 10) {
      await t.run(async (ctx) => {
        for (const id of ids.slice(i, i + 10)) {
          const c = (await ctx.db.get(id))!;
          const text = generateListingDescription((await listingInputsForStoredCard(ctx, c)).inputs);
          await ctx.db.patch(id, { listingDescription: text });
        }
      });
    }
    const page = await t.withIdentity(ADMIN).mutation(api.cardFeaturesResolve.updateCardsPage, {
      selectorOptionId: rows.chrome,
      cursor: null,
    });
    expect(page.updated).toBe(UPDATE_CARDS_PAGE);
    const rebuilt = await t.run(async (ctx) => (await ctx.db.get(ids[0]))!.listingDescription);
    expect(rebuilt).toContain("/99");
  });
});

describe("access", () => {
  test("the plan and the page are for an admin: an anonymous or ordinary caller is refused and nothing is written", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { era: MODERN } });
    const a = await card(t, rows.chrome);
    for (const caller of [t, t.withIdentity(SIGNED_IN)]) {
      await expect(
        caller.query(api.cardFeaturesResolve.updateCardsPlan, { selectorOptionId: rows.chrome }),
      ).rejects.toThrow();
      await expect(
        caller.mutation(api.cardFeaturesResolve.updateCardsPage, { selectorOptionId: rows.chrome, cursor: null }),
      ).rejects.toThrow();
    }
    expect((await cardOf(t, a)).features).toBeUndefined();
    expect((await rowOf(t, rows.chrome)).features).toEqual({ era: MODERN });
  });

  test("a sport, year or brand is refused, and so is a row that is gone", async () => {
    expect(UPDATE_CARDS_WRONG_LEVEL).toBe("Update Cards works on a set or a part of one.");
    const t = harness();
    const rows = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    for (const id of [rows.sport, rows.year]) {
      await expect(
        asAdmin.query(api.cardFeaturesResolve.updateCardsPlan, { selectorOptionId: id }),
      ).rejects.toThrow(UPDATE_CARDS_WRONG_LEVEL);
      await expect(
        asAdmin.mutation(api.cardFeaturesResolve.updateCardsPage, { selectorOptionId: id, cursor: null }),
      ).rejects.toThrow(UPDATE_CARDS_WRONG_LEVEL);
    }
    await t.run(async (ctx) => {
      await ctx.db.delete(rows.heritage);
    });
    await expect(
      asAdmin.query(api.cardFeaturesResolve.updateCardsPlan, { selectorOptionId: rows.heritage }),
    ).rejects.toThrow(UPDATE_CARDS_ROW_MISSING);
    await expect(
      asAdmin.mutation(api.cardFeaturesResolve.updateCardsPage, { selectorOptionId: rows.heritage, cursor: null }),
    ).rejects.toThrow(UPDATE_CARDS_ROW_MISSING);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-992 / NEO-1016
// ───────────────────────────────────────────────────────────────────────────

const builtTitle = (t: T, id: CardId) =>
  t.run(async (ctx) => (await titleForStoredCard(ctx, (await ctx.db.get(id))!)).title);

/** A card carrying the builder's own title, as a committed card does. */
async function titledCard(
  t: T,
  rowId: RowId,
  extra: Partial<Doc<"cardChecklist">> = {},
): Promise<CardId> {
  const id = await card(t, rowId, extra);
  const title = await builtTitle(t, id);
  await t.run((ctx) => ctx.db.patch(id, { listingTitle: title }));
  return id;
}

/** A card the run has already been over, so its row has nothing more to give it. */
async function settledCard(
  t: T,
  rowId: RowId,
  extra: Partial<Doc<"cardChecklist">> = {},
): Promise<CardId> {
  const id = await card(t, rowId, extra);
  await runAll(t, rowId);
  return id;
}

/** One collector who lists on eBay and BSC and holds each card in a box. */
async function boxed(t: T, rows: Rows, cardIds: CardId[]): Promise<void> {
  await t.run(async (ctx) => {
    const ownerId = "collector_neo1016";
    for (const platform of ["bsc", "ebay"] as const) {
      await ctx.db.insert("marketplaceListingStates", { ownerId, platform, listingStartedAt: NOW, lastUpdated: NOW });
    }
    const homeId = await ctx.db.insert("collectionContainers", { ownerId, kind: "box", name: "Box", lastUpdated: NOW });
    for (const cardId of cardIds) {
      await ctx.db.insert("collectionCopies", {
        ownerId,
        cardId,
        variantId: rows.chrome,
        setId: rows.setName,
        homeId,
        quantity: 1,
        lastUpdated: NOW,
      });
    }
  });
}

const outbox = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("listingOutbox").collect()).map((r) => `${r.cardId} ${r.platform}`).sort());
const pending = (t: T) =>
  t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

describe("updateCardsPage: pageSize (NEO-992)", () => {
  const page = (t: T, rowId: RowId, cursor: string | null, pageSize?: number) =>
    t.withIdentity(ADMIN).mutation(api.cardFeaturesResolve.updateCardsPage, {
      selectorOptionId: rowId,
      cursor,
      ...(pageSize !== undefined ? { pageSize } : {}),
    });

  test("reads that many, and the same cursor may be asked at another size", async () => {
    const t = harness();
    const rows = await seed(t, { base: { era: MODERN } });
    for (let i = 0; i < 5; i++) await card(t, rows.base);

    const first = await page(t, rows.base, null, 2);
    expect(first).toMatchObject({ scanned: 2, updated: 2 });
    const second = await page(t, rows.base, first.cursor, 1);
    expect(second).toMatchObject({ scanned: 1, updated: 1 });
    const third = await page(t, rows.base, second.cursor);
    expect(third).toMatchObject({ scanned: 2, updated: 2, cursor: null });
  });

  test("is held to 1..UPDATE_CARDS_PAGE", async () => {
    const t = harness();
    const rows = await seed(t, { chrome: { era: MODERN } });
    for (let i = 0; i < UPDATE_CARDS_PAGE + 1; i++) await card(t, rows.chrome);

    expect((await page(t, rows.chrome, null, 500)).scanned).toBe(UPDATE_CARDS_PAGE);
    expect((await page(t, rows.chrome, null, 0)).scanned).toBe(1);
    expect((await page(t, rows.chrome, null, -3)).scanned).toBe(1);
  });
});

describe("updateCardsPage: rebuildTitles (NEO-1016)", () => {
  const FEATURES = { chrome: { defaultPrintRun: "99" } };

  async function cards(t: T, rows: Rows) {
    const links = { platformData: { bsc: { ref: "bsc-ref-1", src: "b0" } } };
    const matched = await settledCard(t, rows.chrome, { ...links, listingTitle: "Stale title" });
    const plain = await titledCard(t, rows.chrome, links);
    const typed = await card(t, rows.chrome, { ...links, listingTitle: "Hand typed title" });
    await boxed(t, rows, [plain, typed, matched]);
    return { plain, typed, matched };
  }

  test("a generated title is rebuilt and queued for eBay; a typed one stays and is counted", async () => {
    const t = harness();
    const rows = await seed(t, FEATURES);
    const { plain, typed, matched } = await cards(t, rows);
    const result = await t.withIdentity(ADMIN).mutation(api.cardFeaturesResolve.updateCardsPage, {
      selectorOptionId: rows.chrome,
      cursor: null,
      rebuildTitles: true,
    });
    await drainScheduled(t);

    expect(result).toMatchObject({ updated: 2, alreadyMatched: 1, typedTitlesKept: 1 });
    const after = await cardOf(t, plain);
    expect(after.listingTitle).toContain("/99");
    expect(after.listingTitle).toBe(await builtTitle(t, plain));
    expect((await cardOf(t, typed)).listingTitle).toBe("Hand typed title");
    expect((await cardOf(t, typed)).printRun).toBe(99);
    // A card already carrying every value is not touched, stale title or not.
    expect((await cardOf(t, matched)).listingTitle).toBe("Stale title");
    expect(await outbox(t)).toEqual([`${plain} ebay`]);
  });

  test("without it no title moves, nothing is queued and no count is sent", async () => {
    const t = harness();
    const rows = await seed(t, FEATURES);
    const { plain } = await cards(t, rows);
    const before = (await cardOf(t, plain)).listingTitle;

    const result = await t.withIdentity(ADMIN).mutation(api.cardFeaturesResolve.updateCardsPage, {
      selectorOptionId: rows.chrome,
      cursor: null,
    });
    await drainScheduled(t);

    expect(result).not.toHaveProperty("typedTitlesKept");
    expect((await cardOf(t, plain)).listingTitle).toBe(before);
    expect(await outbox(t)).toEqual([]);
  });
});

describe("updateCards: several rows of one set (NEO-1016)", () => {
  const FEATURES = {
    base: { defaultPrintRun: "10" },
    chrome: { defaultPrintRun: "99" },
    gold: { defaultPrintRun: "50" },
    heritage: { defaultPrintRun: "25" },
  };

  type Args = { setId: RowId; rowIds: RowId[]; apply?: boolean; cursor?: string };
  const run = (t: T, args: Args) =>
    t.withIdentity(ADMIN).action(api.cardFeaturesResolve.updateCards, args);

  async function stocked(t: T) {
    const rows = await seed(t, FEATURES);
    const done = await settledCard(t, rows.base);
    const a = await titledCard(t, rows.base);
    const typed = await card(t, rows.base, { listingTitle: "Hand typed title" });
    const g = await titledCard(t, rows.gold);
    const h = await titledCard(t, rows.heritage);
    await boxed(t, rows, [a, typed, g, h]);
    // Three rows, none inside another.
    return { rows, a, typed, done, g, h, rowIds: [rows.base, rows.gold, rows.heritage] };
  }

  const snapshot = (t: T) =>
    t.run(async (ctx) => JSON.stringify(await ctx.db.query("cardChecklist").collect()));

  test("previews by default: counts and titles, nothing written or scheduled", async () => {
    const t = harness();
    const { rows, rowIds, a } = await stocked(t);
    const before = await snapshot(t);

    const out = await run(t, { setId: rows.setName, rowIds });

    expect(out).toMatchObject({ ok: true, applied: false, complete: true, continueCursor: null });
    expect(out.rows).toEqual([
      { rowId: rows.base, name: "Base", toChange: 2, alreadyMatched: 1, typedTitlesKept: 1 },
      { rowId: rows.gold, name: "Chrome Gold", toChange: 1, alreadyMatched: 0, typedTitlesKept: 0 },
      { rowId: rows.heritage, name: "Heritage", toChange: 1, alreadyMatched: 0, typedTitlesKept: 0 },
    ]);
    expect(out.titles.map((x) => x.cardId)).toContain(a);
    expect(out.titles).toHaveLength(3);
    expect(out.countTruncated).toBe(false);
    expect(out.walkTruncated).toBe(false);
    expect(await snapshot(t)).toBe(before);
    expect(await pending(t)).toEqual([]);
    expect(await outbox(t)).toEqual([]);
  });

  test("applies what the preview said, titles rebuilt and the moved ones queued", async () => {
    const t = harness();
    const { rows, rowIds, a, typed, g, h } = await stocked(t);
    const preview = await run(t, { setId: rows.setName, rowIds });

    const out = await run(t, { setId: rows.setName, rowIds, apply: true });
    await drainScheduled(t);

    expect(out).toMatchObject({ ok: true, applied: true, complete: true, continueCursor: null });
    expect(out.titles).toEqual(preview.titles);
    expect(out.rows.map((r) => [r.updated, r.alreadyMatched, r.typedTitlesKept])).toEqual(
      preview.rows.map((r) => [r.toChange, r.alreadyMatched, r.typedTitlesKept]),
    );
    for (const title of out.titles) {
      expect((await cardOf(t, title.cardId)).listingTitle).toBe(title.after);
    }
    expect((await cardOf(t, typed)).listingTitle).toBe("Hand typed title");
    expect((await cardOf(t, g)).listingTitle).toContain("/50");
    expect(await outbox(t)).toEqual([a, g, h].map((id) => `${id} ebay`).sort());
  });

  test("past its time it hands back a cursor, and the next calls finish the rows", async () => {
    const t = harness();
    const rows = await seed(t, FEATURES);
    for (let i = 0; i < UPDATE_CARDS_PAGE + 2; i++) await card(t, rows.base);
    await card(t, rows.heritage);
    const args = { setId: rows.setName, rowIds: [rows.base, rows.heritage], apply: true };

    const start = Date.now();
    let ticks = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => start + 30_000 * ticks++);
    const calls = [];
    let cursor: string | undefined;
    try {
      do {
        const out = await run(t, { ...args, ...(cursor ? { cursor } : {}) });
        calls.push(out);
        cursor = out.continueCursor ?? undefined;
      } while (cursor !== undefined && calls.length < 10);
    } finally {
      clock.mockRestore();
    }

    expect(calls.map((c) => c.complete)).toEqual([false, false, true]);
    expect(calls.map((c) => c.rows.map((r) => [r.name, r.updated]))).toEqual([
      [["Base", UPDATE_CARDS_PAGE]],
      [["Base", 2]],
      [["Heritage", 1]],
    ]);
  });

  test("a preview past its time carries on from the next row", async () => {
    const t = harness();
    const { rows, rowIds } = await stocked(t);
    const start = Date.now();
    let ticks = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => start + 30_000 * ticks++);
    const names: string[][] = [];
    let cursor: string | undefined;
    try {
      do {
        const out = await run(t, { setId: rows.setName, rowIds, ...(cursor ? { cursor } : {}) });
        names.push(out.rows.map((r) => r.name));
        cursor = out.continueCursor ?? undefined;
      } while (cursor !== undefined && names.length < 10);
    } finally {
      clock.mockRestore();
    }
    expect(names).toEqual([["Base"], ["Chrome Gold"], ["Heritage"]]);
  });

  test("a preview of a row longer than one page gives no typed-title count", async () => {
    const t = harness();
    const rows = await seed(t, FEATURES);
    for (let i = 0; i < UPDATE_CARDS_PAGE + 1; i++) await card(t, rows.chrome, { listingTitle: "Typed" });
    const out = await run(t, { setId: rows.setName, rowIds: [rows.chrome] });
    expect(out.rows[0]).toMatchObject({ toChange: UPDATE_CARDS_PAGE + 1 });
    expect(out.rows[0]).not.toHaveProperty("typedTitlesKept");
  });

  test(`shows at most ${UPDATE_CARDS_TITLE_SAMPLES} titles`, async () => {
    const t = harness();
    const rows = await seed(t, FEATURES);
    for (let i = 0; i < UPDATE_CARDS_TITLE_SAMPLES + 3; i++) await titledCard(t, rows.chrome);
    const out = await run(t, { setId: rows.setName, rowIds: [rows.chrome], apply: true });
    expect(out.rows[0].updated).toBe(UPDATE_CARDS_TITLE_SAMPLES + 3);
    expect(out.titles).toHaveLength(UPDATE_CARDS_TITLE_SAMPLES);
  });

  test("a page that fails is asked again at fewer cards (NEO-992)", async () => {
    const limits = { documentsRead: 100_000 };
    const t = convexTest({ schema, modules, transactionLimits: limits });
    harnesses.push(t);
    const rows = await seed(t, { chrome: { era: MODERN } }, { base: 0, inserts: 0 });
    for (let i = 0; i < 40; i++) await card(t, rows.chrome);
    // 40 cards and their patches pass this; 10 do not.
    limits.documentsRead = 70;

    const out = await run(t, { setId: rows.setName, rowIds: [rows.chrome], apply: true });

    expect(out).toMatchObject({ ok: true, complete: true });
    expect(out.rows[0].updated).toBe(40);
  });

  test("a page that fails even at one card stops, names the row and keeps the cursor", async () => {
    const limits = { documentsRead: 100_000 };
    const t = convexTest({ schema, modules, transactionLimits: limits });
    harnesses.push(t);
    const rows = await seed(t, { chrome: { era: MODERN } }, { base: 0, inserts: 0 });
    await card(t, rows.chrome);
    // Enough to check the row, not to run a page of it.
    limits.documentsRead = 6;

    const out = await run(t, { setId: rows.setName, rowIds: [rows.chrome], apply: true });

    expect(out).toMatchObject({
      ok: false,
      complete: false,
      message: updateCardsStoppedMessage("Chrome"),
      rows: [],
    });
    expect(out.continueCursor).not.toBeNull();
    limits.documentsRead = 100_000;
    const again = await run(t, {
      setId: rows.setName,
      rowIds: [rows.chrome],
      apply: true,
      cursor: out.continueCursor!,
    });
    expect(again.rows[0].updated).toBe(1);
  });

  test("refuses a row of another set, a row that is gone, no rows and too many, writing nothing", async () => {
    const t = harness();
    const { rows, rowIds } = await stocked(t);
    const { other, gone } = await t.run(async (ctx) => {
      const mk = (value: string, level: "setName" | "variantType", parentId: RowId) =>
        ctx.db.insert("selectorOptions", { level, value, parentId, platformData: {}, children: [], lastUpdated: NOW });
      const otherSet = await mk("Bowman", "setName", rows.year);
      const other = await mk("Base", "variantType", otherSet);
      const gone = await mk("Gone", "variantType", rows.setName);
      await ctx.db.delete(gone);
      return { other, gone };
    });
    const before = await snapshot(t);
    const refused = async (ids: RowId[], message: string) => {
      const out = await run(t, { setId: rows.setName, rowIds: ids, apply: true });
      expect(out).toEqual({
        ok: false,
        message,
        applied: false,
        complete: false,
        continueCursor: null,
        rows: [],
        titles: [],
        countTruncated: false,
        walkTruncated: false,
      });
    };

    // The good row comes first: every row is checked before any is written.
    await refused([rows.base, other], UPDATE_CARDS_ROW_NOT_IN_SET);
    await refused([rows.base, rows.sport], UPDATE_CARDS_ROW_NOT_IN_SET);
    await refused([rows.base, gone], UPDATE_CARDS_ROW_MISSING);
    await refused([], UPDATE_CARDS_ROW_COUNT);
    const many = await t.run(async (ctx) => {
      const ids: RowId[] = [];
      for (let i = 0; i <= UPDATE_CARDS_MAX_ROWS; i++) {
        ids.push(
          await ctx.db.insert("selectorOptions", {
            level: "variantType",
            value: `Type ${i}`,
            parentId: rows.setName,
            platformData: {},
            children: [],
            lastUpdated: NOW,
          }),
        );
      }
      return ids;
    });
    await refused(many, UPDATE_CARDS_ROW_COUNT);
    expect(await snapshot(t)).toBe(before);
    expect(rowIds).toHaveLength(3);
  });

  test("a cursor continues only the call it was handed out for", async () => {
    const t = harness();
    const { rows, rowIds } = await stocked(t);
    const start = Date.now();
    let ticks = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => start + 30_000 * ticks++);
    let cursor: string;
    try {
      cursor = (await run(t, { setId: rows.setName, rowIds })).continueCursor!;
    } finally {
      clock.mockRestore();
    }
    const before = await snapshot(t);

    for (const args of [
      { setId: rows.setName, rowIds, apply: true, cursor },
      { setId: rows.setName, rowIds: [rows.base, rows.heritage], cursor },
      { setId: rows.setName, rowIds, cursor: "not a cursor" },
    ]) {
      const out = await run(t, args);
      expect(out).toMatchObject({ ok: false, message: UPDATE_CARDS_CHECKLIST_CHANGED, rows: [] });
    }
    expect(await snapshot(t)).toBe(before);
  });

  test("answers with no marketplace id and no user id", async () => {
    const t = harness();
    const rows = await seed(t, FEATURES);
    await t.run((ctx) =>
      ctx.db.patch(rows.chrome, { platformData: { bsc: "bsc-slot-SECRET", sportlots: "sl-slot-SECRET" } }),
    );
    await titledCard(t, rows.chrome, {
      platformData: { bsc: { ref: "bsc-ref-SECRET", src: "b0" }, sportlots: { ref: "sl-ref-SECRET", src: "s0" } },
    });
    for (const apply of [false, true]) {
      const out = await run(t, { setId: rows.setName, rowIds: [rows.chrome], apply });
      expect(out.ok).toBe(true);
      const text = JSON.stringify(out);
      expect(text).not.toContain("SECRET");
      expect(text).not.toContain(ADMIN.subject);
    }
  });
});
