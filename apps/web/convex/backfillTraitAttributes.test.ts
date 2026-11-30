/**
 * NEO-693 — the one-time backfill that moves card traits onto chips.
 *
 * Pins every class (RC, RELIC, SP/SSP, AU, REPRINT, CASEHIT, PROSPECT), the
 * column-wins rule, the never-remove rule, the strip of trait keys / "None" /
 * columns, unknown `autographed` values being left and listed, dry run =
 * armed run, an unarmed armed call refused, paging on the write bound, a
 * second walk writing nothing, and no text field or other row touched.
 */

import { convexTest } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { planCardTraitMove } from "./backfillTraitAttributes";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ENV_FLAG = "ALLOW_TRAIT_ATTRIBUTE_BACKFILL";
const SEEDED_AT = 1_700_000_000_000;
const TITLE = "2021 Topps Some Player #1";
const DESCRIPTION = "Typed by an operator.";

type T = ReturnType<typeof convexTest>;
type Page = FunctionReturnType<typeof internal.backfillTraitAttributes.run>;
type Counts = Page["counts"];

afterEach(() => {
  delete process.env[ENV_FLAG];
});

async function seedLeaf(t: T): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: SEEDED_AT,
    });
    return ctx.db.insert("selectorOptions", {
      level: "insert",
      value: "Base",
      platformData: {},
      parentId: sportId,
      children: [],
      features: { isRookie: "true", shortPrint: "SP" },
      lastUpdated: SEEDED_AT,
    });
  });
}

async function seedCard(
  t: T,
  leafId: Id<"selectorOptions">,
  n: number,
  fields: Partial<Doc<"cardChecklist">> = {},
): Promise<Id<"cardChecklist">> {
  return t.run(async (ctx) =>
    insertTestCard(ctx, {
      selectorOptionId: leafId,
      cardNumber: String(n),
      cardName: `Card ${n}`,
      platformData: {},
      sortOrder: n,
      listingTitle: TITLE,
      listingDescription: DESCRIPTION,
      lastUpdated: SEEDED_AT,
      ...fields,
    }),
  );
}

const get = (t: T, id: Id<"cardChecklist">) =>
  t.run(async (ctx) => ctx.db.get(id));
const snapshot = (t: T) =>
  t.run(async (ctx) => ctx.db.query("cardChecklist").collect());

const sum = (a: Counts, b: Counts): Counts => {
  const out = { ...a };
  for (const k of Object.keys(b) as Array<keyof Counts>) out[k] += b[k];
  return out;
};

async function walk(
  t: T,
  args: { confirm?: string; scanLimit?: number; writeLimit?: number } = {},
) {
  let totals: Counts | undefined;
  const unknown = new Set<string>();
  let cursor: number | null = null;
  let pages = 0;
  for (;;) {
    const page: Page = await t.mutation(internal.backfillTraitAttributes.run, {
      ...args,
      ...(cursor !== null ? { cursor } : {}),
    });
    pages++;
    totals = totals ? sum(totals, page.counts) : { ...page.counts };
    for (const value of page.autographedUnknownValues) unknown.add(value);
    if (page.done) {
      expect(page.cursor).toBeNull();
      return { totals: totals!, unknown, pages, last: page };
    }
    expect(page.cursor).not.toBeNull();
    expect(page.cursor).not.toBe(cursor);
    cursor = page.cursor;
    if (pages > 50) throw new Error("walk did not converge");
  }
}

/** One card per class, plus the awkward ones. */
async function seedFixture(t: T) {
  const leaf = await seedLeaf(t);
  const ids = {
    rcColumn: await seedCard(t, leaf, 1, { isRookie: true }),
    rcFeature: await seedCard(t, leaf, 2, {
      features: { isRookie: "true", keep: "me" },
    }),
    // column false beats the feature
    rcColumnFalseBeatsFeature: await seedCard(t, leaf, 3, {
      isRookie: false,
      features: { isRookie: "true" },
    }),
    // column false, chip present: chip kept and counted
    rcColumnFalseChip: await seedCard(t, leaf, 4, {
      isRookie: false,
      attributes: ["RC"],
    }),
    relicColumn: await seedCard(t, leaf, 5, { isRelic: true }),
    relicFeature: await seedCard(t, leaf, 6, { features: { isRelic: "true" } }),
    relicColumnFalseChip: await seedCard(t, leaf, 7, {
      isRelic: false,
      attributes: ["relic"],
    }),
    sp: await seedCard(t, leaf, 8, { features: { shortPrint: "SP" } }),
    ssp: await seedCard(t, leaf, 9, { features: { shortPrint: "SSP" } }),
    auOnCard: await seedCard(t, leaf, 10, {
      features: { autographed: "On Card" },
    }),
    auSticker: await seedCard(t, leaf, 11, {
      attributes: ["NUM"],
      features: { autographed: "Sticker/Label" },
    }),
    auNone: await seedCard(t, leaf, 12, { features: { autographed: "None" } }),
    auUnknown: await seedCard(t, leaf, 13, {
      features: { autographed: "Unknown" },
    }),
    reprint: await seedCard(t, leaf, 14, { features: { isReprint: "true" } }),
    reprintFalse: await seedCard(t, leaf, 15, {
      features: { isReprint: "false" },
    }),
    caseHit: await seedCard(t, leaf, 16, { features: { isCaseHit: "true" } }),
    prospect: await seedCard(t, leaf, 17, { features: { isProspect: "true" } }),
    everything: await seedCard(t, leaf, 18, {
      attributes: ["rc", "VAR"],
      isRookie: true,
      isRelic: true,
      features: {
        isRookie: "true",
        isRelic: "true",
        shortPrint: "SSP",
        isReprint: "true",
        isCaseHit: "true",
        isProspect: "true",
        autographed: "On Card",
        signedBy: "Someone",
      },
    }),
    clean: await seedCard(t, leaf, 19, {
      attributes: ["RC"],
      features: { signedBy: "Someone" },
    }),
    bare: await seedCard(t, leaf, 20),
  };
  return { leaf, ids };
}

describe("planCardTraitMove (the one rule)", () => {
  test("column wins; feature only when the column is unset", () => {
    expect(planCardTraitMove({ isRookie: true }).chipsAdded).toEqual(["RC"]);
    expect(
      planCardTraitMove({ isRookie: false, features: { isRookie: "true" } })
        .chipsAdded,
    ).toEqual([]);
    expect(
      planCardTraitMove({ features: { isRookie: "true" } }).chipsAdded,
    ).toEqual(["RC"]);
    expect(
      planCardTraitMove({ features: { isRookie: "false" } }).chipsAdded,
    ).toEqual([]);
    expect(planCardTraitMove({ isRelic: true }).chipsAdded).toEqual(["RELIC"]);
    expect(
      planCardTraitMove({ features: { isRelic: "true" } }).chipsAdded,
    ).toEqual(["RELIC"]);
  });

  test("SSP wins over SP; only SP/SSP count", () => {
    expect(
      planCardTraitMove({ features: { shortPrint: "SSP" } }).chipsAdded,
    ).toEqual(["SSP"]);
    expect(
      planCardTraitMove({ features: { shortPrint: "SP" } }).chipsAdded,
    ).toEqual(["SP"]);
    const other = planCardTraitMove({ features: { shortPrint: "Short" } });
    expect(other.chipsAdded).toEqual([]);
    expect(other.keysStripped).toEqual(["shortPrint"]);
  });

  test("a chip the card already carries is matched case-insensitively and not doubled", () => {
    const plan = planCardTraitMove({
      attributes: ["rc", "au"],
      isRookie: true,
      features: { autographed: "On Card" },
    });
    expect(plan.chipsAdded).toEqual([]);
    // only the column goes; the format stays and features is not rewritten
    expect(plan.patch).toEqual({ isRookie: undefined });
    expect("features" in plan.patch!).toBe(false);
  });

  test("a card with nothing to move has no patch", () => {
    const plan = planCardTraitMove({
      attributes: ["RC"],
      features: { signedBy: "x", autographed: "On Card", other: "y" },
    });
    // a real format with no AU chip moves: AU is added
    expect(plan.chipsAdded).toEqual(["AU"]);
    expect(
      planCardTraitMove({ attributes: ["RC", "AU"], features: { signedBy: "x" } })
        .patch,
    ).toBeUndefined();
    expect(planCardTraitMove({}).patch).toBeUndefined();
  });

  test("features left empty is unset; other features survive", () => {
    expect(
      planCardTraitMove({ features: { isRookie: "true" } }).patch?.features,
    ).toBeUndefined();
    expect(
      "features" in planCardTraitMove({ features: { isRookie: "true" } }).patch!,
    ).toBe(true);
    expect(
      planCardTraitMove({ features: { isRookie: "true", signedBy: "x" } }).patch
        ?.features,
    ).toEqual({ signedBy: "x" });
  });
});

describe("backfillTraitAttributes", () => {
  test("a dry run writes nothing and reports every class", async () => {
    const t = convexTest(schema, modules);
    await seedFixture(t);
    const before = await snapshot(t);

    const { totals, unknown, last } = await walk(t);
    expect(last.armed).toBe(false);
    expect(last.message).toMatch(/^Dry run/);
    expect(await snapshot(t)).toEqual(before);

    expect(totals).toEqual({
      rowsWritten: 18,
      rcAdded: 2, // 1, 2 (18 already has "rc")
      relicAdded: 3, // 5, 6, 18
      spAdded: 1,
      sspAdded: 2, // 9, 18
      auAdded: 4, // 10, 11, 13 (any non-None value), 18
      reprintAdded: 2, // 14, 18
      caseHitAdded: 2, // 16, 18
      prospectAdded: 2, // 17, 18
      shortPrintKeyStripped: 3, // 8, 9, 18
      isRookieKeyStripped: 3, // 2, 3, 18
      isRelicKeyStripped: 2, // 6, 18
      isReprintKeyStripped: 3, // 14, 15, 18
      isCaseHitKeyStripped: 2,
      isProspectKeyStripped: 2,
      autographedNoneStripped: 1, // 12
      isRookieColumnStripped: 4, // 1, 3, 4, 18
      isRelicColumnStripped: 3, // 5, 7, 18
      rookieColumnFalseChipKept: 1, // 4
      relicColumnFalseChipKept: 1, // 7
      autographedUnknownValue: 1, // 13
    });
    expect([...unknown]).toEqual(["Unknown"]);
  });

  test("an armed run applies exactly what the dry run reported", async () => {
    const dry = convexTest(schema, modules);
    await seedFixture(dry);
    const dryReport = await walk(dry);

    const t = convexTest(schema, modules);
    const { ids } = await seedFixture(t);
    process.env[ENV_FLAG] = "1";
    const armed = await walk(t, { confirm: "BACKFILL" });
    expect(armed.last.armed).toBe(true);
    expect(armed.last.message).toMatch(/^Applied/);
    expect(armed.totals).toEqual(dryReport.totals);
    expect([...armed.unknown]).toEqual([...dryReport.unknown]);

    const rc = await get(t, ids.rcColumn);
    expect(rc!.attributes).toEqual(["RC"]);
    expect(rc!.isRookie).toBeUndefined();
    expect("isRookie" in rc!).toBe(false);

    const rcFeature = await get(t, ids.rcFeature);
    expect(rcFeature!.attributes).toEqual(["RC"]);
    expect(rcFeature!.features).toEqual({ keep: "me" });

    // column false beats the feature: no chip, but the keys are gone
    const falseWins = await get(t, ids.rcColumnFalseBeatsFeature);
    expect(falseWins!.attributes ?? []).toEqual([]);
    expect(falseWins!.features).toBeUndefined();
    expect("isRookie" in falseWins!).toBe(false);

    // never removes a chip
    const kept = await get(t, ids.rcColumnFalseChip);
    expect(kept!.attributes).toEqual(["RC"]);
    expect("isRookie" in kept!).toBe(false);
    const keptRelic = await get(t, ids.relicColumnFalseChip);
    expect(keptRelic!.attributes).toEqual(["relic"]);

    expect((await get(t, ids.relicColumn))!.attributes).toEqual(["RELIC"]);
    expect((await get(t, ids.relicFeature))!.attributes).toEqual(["RELIC"]);
    expect((await get(t, ids.sp))!.attributes).toEqual(["SP"]);
    expect((await get(t, ids.ssp))!.attributes).toEqual(["SSP"]);

    // the format stays; AU is added; "None" goes
    const au = await get(t, ids.auOnCard);
    expect(au!.attributes).toEqual(["AU"]);
    expect(au!.features).toEqual({ autographed: "On Card" });
    const sticker = await get(t, ids.auSticker);
    expect(sticker!.attributes).toEqual(["NUM", "AU"]);
    expect(sticker!.features).toEqual({ autographed: "Sticker/Label" });
    expect((await get(t, ids.auNone))!.features).toBeUndefined();

    // an unknown value is left alone
    const unknown = await get(t, ids.auUnknown);
    expect(unknown!.features).toEqual({ autographed: "Unknown" });
    // Production read any non-None value as autographed, so the chip is added;
    // the value itself stays, and is reported.
    expect(unknown!.attributes).toEqual(["AU"]);

    expect((await get(t, ids.reprint))!.attributes).toEqual(["REPRINT"]);
    expect((await get(t, ids.reprintFalse))!.attributes).toBeUndefined();
    expect((await get(t, ids.reprintFalse))!.features).toBeUndefined();
    expect((await get(t, ids.caseHit))!.attributes).toEqual(["CASEHIT"]);
    expect((await get(t, ids.prospect))!.attributes).toEqual(["PROSPECT"]);

    const all = await get(t, ids.everything);
    // "rc" already there (case-insensitive), "VAR" kept, the rest appended
    expect(all!.attributes).toEqual([
      "rc",
      "VAR",
      "AU",
      "RELIC",
      "SSP",
      "REPRINT",
      "CASEHIT",
      "PROSPECT",
    ]);
    expect(all!.features).toEqual({
      autographed: "On Card",
      signedBy: "Someone",
    });
    expect("isRookie" in all!).toBe(false);
    expect("isRelic" in all!).toBe(false);

    // untouched rows are byte-for-byte what they were
    const clean = await get(t, ids.clean);
    expect(clean!.lastUpdated).toBe(SEEDED_AT);
    expect(clean!.attributes).toEqual(["RC"]);
    expect((await get(t, ids.bare))!.lastUpdated).toBe(SEEDED_AT);
  });

  test("no title or description is touched, and no node row", async () => {
    const t = convexTest(schema, modules);
    const { leaf } = await seedFixture(t);
    process.env[ENV_FLAG] = "1";
    await walk(t, { confirm: "BACKFILL" });
    for (const row of await snapshot(t)) {
      expect(row.listingTitle).toBe(TITLE);
      expect(row.listingDescription).toBe(DESCRIPTION);
    }
    // the node keeps its trait defaults (D3)
    const node = await t.run(async (ctx) => ctx.db.get(leaf));
    expect(node!.features).toEqual({ isRookie: "true", shortPrint: "SP" });
    expect(node!.lastUpdated).toBe(SEEDED_AT);
    // nothing queued
    const scheduled = await t.run(async (ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    expect(scheduled).toEqual([]);
  });

  test("an armed call on an unarmed deployment is refused with the report", async () => {
    const t = convexTest(schema, modules);
    await seedFixture(t);
    const before = await snapshot(t);
    const { last, totals } = await walk(t, { confirm: "BACKFILL" });
    expect(last.armed).toBe(false);
    expect(last.message).toMatch(/^Refused/);
    expect(totals.rowsWritten).toBe(18);
    expect(await snapshot(t)).toEqual(before);
  });

  test("anything but the confirm token is a dry run, even on an armed deployment", async () => {
    const t = convexTest(schema, modules);
    await seedFixture(t);
    const before = await snapshot(t);
    process.env[ENV_FLAG] = "1";
    const { last } = await walk(t, { confirm: "yes" });
    expect(last.armed).toBe(false);
    expect(await snapshot(t)).toEqual(before);
  });

  test("a second armed walk writes nothing (unknown values are only reported)", async () => {
    const t = convexTest(schema, modules);
    await seedFixture(t);
    process.env[ENV_FLAG] = "1";
    await walk(t, { confirm: "BACKFILL" });
    const after = await snapshot(t);

    const second = await walk(t, { confirm: "BACKFILL" });
    expect(second.totals.rowsWritten).toBe(0);
    for (const [key, value] of Object.entries(second.totals)) {
      if (key === "autographedUnknownValue") continue;
      expect(value, key).toBe(0);
    }
    expect(second.totals.autographedUnknownValue).toBe(1);
    expect(await snapshot(t)).toEqual(after);

    // and a dry run after says the same
    const dry = await walk(t);
    expect(dry.totals.rowsWritten).toBe(0);
  });

  test("pages end on the write bound and resume at the first undecided row", async () => {
    const whole = convexTest(schema, modules);
    await seedFixture(whole);
    const wholeReport = await walk(whole);

    const t = convexTest(schema, modules);
    await seedFixture(t);
    process.env[ENV_FLAG] = "1";
    const paged = await walk(t, {
      confirm: "BACKFILL",
      scanLimit: 6,
      writeLimit: 2,
    });
    expect(paged.pages).toBeGreaterThan(3);
    expect(paged.totals).toEqual(wholeReport.totals);

    const second = await walk(t, { confirm: "BACKFILL", scanLimit: 6 });
    expect(second.totals.rowsWritten).toBe(0);
  });

  test("an empty table is done at once", async () => {
    const t = convexTest(schema, modules);
    const { last, totals } = await walk(t);
    expect(last.scanned).toBe(0);
    expect(last.done).toBe(true);
    expect(totals.rowsWritten).toBe(0);
  });
});
