/**
 * NEO-771 — the owner of `playerSourceIds`: a link is attached once, never
 * overwritten, never stolen, and moves only with a merge.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import {
  linkPlayerSourceId,
  movePlayerSourceIds,
  planMoveSourceIds,
  playerIdsBySourceId,
  sourceIdsOfPlayer,
  unlinkPlayerSourceId,
  unlinkPlayerSourceValue,
} from "./playerSourceIds";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

type T = ReturnType<typeof convexTest>;

// Invented names and ids only.
const GSIS_A = "00-0091234";
const GSIS_B = "00-0095678";
const CFBD_A = "4431611";
const CFBD_B = "4431612";

async function world(): Promise<{ t: T; a: Id<"players">; b: Id<"players">; c: Id<"players"> }> {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        lastUpdated: 1,
      });
    return { a: await player("Zed Quillfeather"), b: await player("Orin Vasquell"), c: await player("Tam Brightwater") };
  });
  return { t, ...ids };
}

const allRows = (t: T) => t.run((ctx) => ctx.db.query("playerSourceIds").collect());

describe("linkPlayerSourceId", () => {
  test("links, then reads back both ways", async () => {
    const { t, a } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A))).toBe("linked");
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "gsisId", GSIS_A))).toEqual([a]);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ gsisId: GSIS_A });
  });

  test("the same value again is alreadyLinked and writes nothing", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A));
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A))).toBe("alreadyLinked");
    expect(await allRows(t)).toHaveLength(1);
  });

  test("a different value in a held slot is playerHoldsOther, never an overwrite", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A));
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_B))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ gsisId: GSIS_A });
  });

  test("NEO-822: a many-value slot takes a second, different value; the one-value slots still refuse", async () => {
    const { t, a } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_B))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_B))).toBe("alreadyLinked");
    expect(await allRows(t)).toHaveLength(2);
    // The coach slot and gsis keep one id per player.
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdCoachId", "12"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdCoachId", "13"))).toBe("playerHoldsOther");
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A));
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_B))).toBe("playerHoldsOther");
  });

  test("NEO-822: a CFBD id another player holds is heldByOther, even for a player that holds others", async () => {
    const { t, a, b } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A));
    await t.run((ctx) => linkPlayerSourceId(ctx, b, "cfbdAthleteId", CFBD_B));
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "cfbdAthleteId", CFBD_A))).toBe("heldByOther");
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "cfbdAthleteId", CFBD_A))).toEqual([a]);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, b))).toEqual({ cfbdAthleteId: [CFBD_B] });
  });

  test("NEO-822: a player's CFBD ids are read whole, past any small cap", async () => {
    const { t, a } = await world();
    const many = Array.from({ length: 20 }, (_, i) => String(5000000 + i));
    await t.run(async (ctx) => {
      for (const value of many) await ctx.db.insert("playerSourceIds", { playerId: a, slot: "cfbdAthleteId", value });
    });
    expect((await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).cfbdAthleteId).toEqual(many);
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", many[19]))).toBe("alreadyLinked");
    expect(await t.run((ctx) => unlinkPlayerSourceId(ctx, a, "cfbdAthleteId"))).toBe(20);
  });

  test("a value another live player holds is heldByOther, never stolen", async () => {
    const { t, a, b } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A));
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "gsisId", GSIS_A))).toBe("heldByOther");
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "gsisId", GSIS_A))).toEqual([a]);
  });

  test("a value that fails the slot's guard is invalid and writes nothing", async () => {
    const { t, a } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", "0033873"))).toBe("invalid");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnAthleteId", "4431611.0"))).toBe("invalid");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "nflverseCoach", " Bill Callahan"))).toBe("invalid");
    expect(await allRows(t)).toEqual([]);
  });

  test("slots are independent: one player holds a gsis id, an ESPN id and a coach key", async () => {
    const { t, a } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnAthleteId", "4431611"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "nflverseCoach", "Bill Callahan"))).toBe("linked");
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({
      gsisId: GSIS_A,
      espnAthleteId: "4431611",
      nflverseCoach: "Bill Callahan",
    });
  });

  test("NEO-834: one ESPN number in the NBA slot and the WNBA slot is two links to two players; each slot keeps one id", async () => {
    const { t, a, b } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnNbaAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnWnbaAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnNbaAthleteId", "91"))).toEqual([a]);
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnWnbaAthleteId", "91"))).toEqual([b]);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ espnNbaAthleteId: "91" });
    // The same league's slot is still held: another player cannot take it, nor can he hold a second.
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnNbaAthleteId", "91"))).toBe("heldByOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnNbaAthleteId", "92"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnWnbaAthleteId", "92"))).toBe("playerHoldsOther");
    // The coach slots are single-value too, and per league.
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnNbaCoachId", "9100"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnNbaCoachId", "9101"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnWnbaCoachId", "9101"))).toBe("linked");
    expect(await allRows(t)).toHaveLength(4);
  });

  test.each(["espnMcbbAthleteId", "espnWcbbAthleteId"] as const)(
    "NEO-835: %s takes a second id and reads both back as a list",
    async (slot) => {
      const { t, a, b } = await world();
      expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, slot, "9300001"))).toBe("linked");
      expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ [slot]: ["9300001"] });
      expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, slot, "9300002"))).toBe("linked");
      expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, slot, "9300002"))).toBe("alreadyLinked");
      expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ [slot]: ["9300001", "9300002"] });
      // One id still belongs to one player.
      expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, slot, "9300001"))).toBe("heldByOther");
    },
  );

  test.each(["espnMcbbCoachId", "espnWcbbCoachId"] as const)(
    "NEO-835: %s keeps one id per person",
    async (slot) => {
      const { t, a } = await world();
      expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, slot, "9300"))).toBe("linked");
      expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, slot, "9301"))).toBe("playerHoldsOther");
      expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ [slot]: "9300" });
    },
  );

  test("NEO-835: one number in the men's college, women's college and NBA slots is three players", async () => {
    const { t, a, b, c } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnMcbbAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnWcbbAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, c, "espnNbaAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnMcbbAthleteId", "91"))).toEqual([a]);
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnWcbbAthleteId", "91"))).toEqual([b]);
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnNbaAthleteId", "91"))).toEqual([c]);
  });

  test("NEO-907: a player holds one NHL player id and one NHL coach id, side by side; a bad id is refused", async () => {
    const { t, a, b } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "nhlPlayerId", "8999001"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "nhlCoachId", "901"))).toBe("linked");
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ nhlPlayerId: "8999001", nhlCoachId: "901" });
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "nhlPlayerId", "8999002"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "nhlCoachId", "902"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "nhlPlayerId", "8999001"))).toBe("heldByOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "nhlPlayerId", "901"))).toBe("invalid");
  });

  test("NEO-1033: a player holds one cfl.ca id; another is not taken, and a bad one is refused", async () => {
    const { t, a, b } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cflPlayerId", "99000001"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "cflPlayerId", "99000002"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "cflPlayerId", "99000001"))).toBe("heldByOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "cflPlayerId", "-1000"))).toBe("invalid");
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ cflPlayerId: "99000001" });
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "cflPlayerId", "99000001"))).toEqual([a]);
  });

  test("NEO-956: the men's and women's soccer slots are apart, and each keeps one id per person", async () => {
    const { t, a, b } = await world();
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnSoccerAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnWomensSoccerAthleteId", "91"))).toBe("linked");
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnSoccerAthleteId", "91"))).toEqual([a]);
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "espnWomensSoccerAthleteId", "91"))).toEqual([b]);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ espnSoccerAthleteId: "91" });
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnSoccerAthleteId", "91"))).toBe("heldByOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnSoccerAthleteId", "92"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnWomensSoccerAthleteId", "92"))).toBe("playerHoldsOther");
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "espnSoccerAthleteId", "092"))).toBe("invalid");
    expect(await allRows(t)).toHaveLength(2);
  });

  test("a row whose player is gone is skipped by reads and deleted in passing by a link", async () => {
    const { t, a, b } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A));
    await t.run((ctx) => ctx.db.delete(a));
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "gsisId", GSIS_A))).toEqual([]);
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, b, "gsisId", GSIS_A))).toBe("linked");
    const rows = await allRows(t);
    expect(rows.map((r) => r.playerId)).toEqual([b]);
  });
});

describe("playerIdsBySourceId", () => {
  test("take(2): a planted second holder is seen, so the caller asks", async () => {
    const { t, a, b, c } = await world();
    await t.run(async (ctx) => {
      // Planted past the owner's guard: the index is not unique.
      for (const playerId of [a, b, c]) {
        await ctx.db.insert("playerSourceIds", { playerId, slot: "gsisId", value: GSIS_A });
      }
    });
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "gsisId", GSIS_A))).toEqual([a, b]);
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "gsisId", GSIS_A, 3))).toEqual([a, b, c]);
    expect(await t.run((ctx) => linkPlayerSourceId(ctx, c, "gsisId", GSIS_A))).toBe("alreadyLinked");
  });

  test("a value in another slot is not a holder", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "nflverseCoach", "Bill Callahan"));
    expect(await t.run((ctx) => playerIdsBySourceId(ctx, "gsisId", "Bill Callahan"))).toEqual([]);
  });
});

describe("unlinkPlayerSourceId", () => {
  test("deletes the player's row in one slot, leaving the others", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "gsisId", GSIS_A));
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnAthleteId", "4431611"));
    expect(await t.run((ctx) => unlinkPlayerSourceId(ctx, a, "gsisId"))).toBe(1);
    expect(await t.run((ctx) => unlinkPlayerSourceId(ctx, a, "gsisId"))).toBe(0);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ espnAthleteId: "4431611" });
  });
});

describe("unlinkPlayerSourceValue", () => {
  const rowsOf = async (t: T) =>
    (await allRows(t)).map((r) => `${r.playerId}|${r.slot}|${r.value}`).sort();

  test("removes only the matching row of a many-value slot and returns 1", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A));
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_B));
    expect(await t.run((ctx) => unlinkPlayerSourceValue(ctx, a, "cfbdAthleteId", CFBD_A))).toBe(1);
    expect(await rowsOf(t)).toEqual([`${a}|cfbdAthleteId|${CFBD_B}`]);
  });

  test("a value the player does not hold returns 0 and writes nothing", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A));
    const before = await allRows(t);
    expect(await t.run((ctx) => unlinkPlayerSourceValue(ctx, a, "cfbdAthleteId", CFBD_B))).toBe(0);
    expect(await allRows(t)).toEqual(before);
  });

  test("another player's row with the same value is left alone", async () => {
    const { t, a, b } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A));
    // The writer refuses a second holder, so seed the twin row directly.
    await t.run((ctx) => ctx.db.insert("playerSourceIds", { playerId: b, slot: "cfbdAthleteId", value: CFBD_A }));
    expect(await t.run((ctx) => unlinkPlayerSourceValue(ctx, a, "cfbdAthleteId", CFBD_A))).toBe(1);
    expect(await rowsOf(t)).toEqual([`${b}|cfbdAthleteId|${CFBD_A}`]);
  });

  test("the same value in another slot of the same player is left alone", async () => {
    const { t, a } = await world();
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A));
    await t.run((ctx) => linkPlayerSourceId(ctx, a, "espnAthleteId", CFBD_A));
    expect(await t.run((ctx) => unlinkPlayerSourceValue(ctx, a, "cfbdAthleteId", CFBD_A))).toBe(1);
    expect(await rowsOf(t)).toEqual([`${a}|espnAthleteId|${CFBD_A}`]);
    // And the other slot cannot be emptied through the wrong one.
    expect(await t.run((ctx) => unlinkPlayerSourceValue(ctx, a, "cfbdAthleteId", CFBD_A))).toBe(0);
    expect(await rowsOf(t)).toEqual([`${a}|espnAthleteId|${CFBD_A}`]);
  });
});

describe("NEO-822: sourceIdsOfPlayer and unlink with many CFBD ids", () => {
  test("sourceIdsOfPlayer returns both ids as a list; other slots stay one string", async () => {
    const { t, a } = await world();
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A);
      await linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_B);
      await linkPlayerSourceId(ctx, a, "gsisId", GSIS_A);
    });
    const ids = await t.run((ctx) => sourceIdsOfPlayer(ctx, a));
    expect([...(ids.cfbdAthleteId ?? [])].sort()).toEqual([CFBD_A, CFBD_B]);
    expect(ids.gsisId).toBe(GSIS_A);
  });

  test("unlink clears every value of the slot and leaves the others", async () => {
    const { t, a } = await world();
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A);
      await linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_B);
      await linkPlayerSourceId(ctx, a, "gsisId", GSIS_A);
    });
    expect(await t.run((ctx) => unlinkPlayerSourceId(ctx, a, "cfbdAthleteId"))).toBe(2);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({ gsisId: GSIS_A });
  });
});

describe("merge: planMoveSourceIds and movePlayerSourceIds", () => {
  test("NEO-822: different CFBD ids do not conflict, both move, an equal one is dropped; gsis still conflicts", async () => {
    const { t, a, b } = await world();
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, a, "cfbdAthleteId", CFBD_A);
      await linkPlayerSourceId(ctx, b, "cfbdAthleteId", CFBD_B);
      await linkPlayerSourceId(ctx, b, "cfbdAthleteId", "4431613");
      // An equal value planted on both (the index is not unique).
      await ctx.db.insert("playerSourceIds", { playerId: a, slot: "cfbdAthleteId", value: CFBD_B });
    });
    expect(await t.run((ctx) => planMoveSourceIds(ctx, b, a))).toEqual({ conflicts: [] });
    expect(await t.run((ctx) => movePlayerSourceIds(ctx, b, a))).toBe(1);
    const ids = await t.run((ctx) => sourceIdsOfPlayer(ctx, a));
    expect([...(ids.cfbdAthleteId ?? [])].sort()).toEqual([CFBD_A, CFBD_B, "4431613"]);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, b))).toEqual({});
    expect(await allRows(t)).toHaveLength(3);

    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, a, "gsisId", GSIS_A);
      await linkPlayerSourceId(ctx, b, "gsisId", GSIS_B);
    });
    expect(await t.run((ctx) => planMoveSourceIds(ctx, b, a))).toEqual({ conflicts: ["gsisId"] });
    await expect(t.run((ctx) => movePlayerSourceIds(ctx, b, a))).rejects.toThrow();
  });

  test("rows move onto the kept player; a shared equal value is one row", async () => {
    const { t, a, b } = await world();
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, b, "gsisId", GSIS_A);
      await linkPlayerSourceId(ctx, b, "nflverseCoach", "Bill Callahan");
      expect(await linkPlayerSourceId(ctx, a, "nflverseCoach", "Bill Callahan")).toBe("heldByOther");
    });
    // Two rows naming one person: plant the equal value on `a` as a duplicate.
    await t.run((ctx) =>
      ctx.db.insert("playerSourceIds", { playerId: a, slot: "nflverseCoach", value: "Bill Callahan" }),
    );
    expect(await t.run((ctx) => planMoveSourceIds(ctx, b, a))).toEqual({ conflicts: [] });
    expect(await t.run((ctx) => movePlayerSourceIds(ctx, b, a))).toBe(1);
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, a))).toEqual({
      gsisId: GSIS_A,
      nflverseCoach: "Bill Callahan",
    });
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, b))).toEqual({});
    expect(await allRows(t)).toHaveLength(2);
  });

  test("different values in one slot are reported, and a move over one throws", async () => {
    const { t, a, b } = await world();
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, a, "gsisId", GSIS_A);
      await linkPlayerSourceId(ctx, b, "gsisId", GSIS_B);
      await linkPlayerSourceId(ctx, b, "espnAthleteId", "4431611");
    });
    expect(await t.run((ctx) => planMoveSourceIds(ctx, b, a))).toEqual({ conflicts: ["gsisId"] });
    await expect(t.run((ctx) => movePlayerSourceIds(ctx, b, a))).rejects.toThrow();
    // Rolled back: nothing moved.
    expect(await t.run((ctx) => sourceIdsOfPlayer(ctx, b))).toEqual({
      gsisId: GSIS_B,
      espnAthleteId: "4431611",
    });
  });
});
