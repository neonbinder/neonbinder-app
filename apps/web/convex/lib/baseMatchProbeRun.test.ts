/**
 * NEO-941 — `runBaseMatchCheck`: the Base check's batching, judging and sign-in stop, with the three marketplace
 * calls handed in. The dialog's hook and the MCP's Reconcile Parallels run this same code.
 */
import { describe, expect, test } from "vitest";
import { judgeAgainstBase, type BaseSignature } from "../../lib/cards/base-match";
import {
  BSC_BATCH,
  SIGN_IN_JUDGEMENT,
  SL_COUNT_BATCH,
  SL_FIRST_PAGE_BATCH,
  checkKey,
  runBaseMatchCheck,
  type BaseMatchProbeCalls,
} from "./baseMatchProbeRun";

const FIRST = { cardNumber: "1", cardName: "Mike Trout", players: ["Mike Trout"] };
const OTHER = { cardNumber: "7", cardName: "Other Player", players: ["Other Player"] };
const SIG: BaseSignature = {
  status: "ok",
  baseId: "b1",
  baseName: "Base",
  first: { cardNumber: "1", cardName: "Mike Trout", namesOnCard: ["Mike Trout"], isTeamCard: false },
  perSide: { bsc: 100, sportlots: 100 },
  cards: [],
};

function calls(overrides: Partial<BaseMatchProbeCalls> = {}) {
  const seen = { bsc: [] as string[][], first: [] as string[][], count: [] as string[][] };
  const c: BaseMatchProbeCalls = {
    probeBsc: async (ids) => {
      seen.bsc.push(ids);
      return ids.map((id) => ({ id, status: "ok" as const, count: 100, first: FIRST }));
    },
    probeSlFirstPage: async (ids) => {
      seen.first.push(ids);
      return ids.map((id) => ({
        id,
        status: "ok" as const,
        first: id.startsWith("9") ? OTHER : FIRST,
        nonVariationRowsOnPage: 10,
        pageHadRows: true,
      }));
    },
    probeSlCount: async (ids) => {
      seen.count.push(ids);
      return ids.map((id) => ({ id, status: "ok" as const, count: 100, pages: 1 }));
    },
    ...overrides,
  };
  return { c, seen };
}

describe("runBaseMatchCheck", () => {
  test("every id gets the verdict the dialog's judge gives; SportLots counts only a first card that agreed", async () => {
    const { c, seen } = calls();
    const out = await runBaseMatchCheck(SIG, { bsc: ["b1", "b2"], sportlots: ["1001", "9002"] }, c);
    expect(out.get(checkKey("bsc", "b1"))).toEqual(judgeAgainstBase(SIG, "bsc", { status: "ok", first: FIRST, count: 100 }));
    expect(out.get(checkKey("sportlots", "1001"))?.verdict).toBe("match");
    expect(out.get(checkKey("sportlots", "9002"))).toEqual(judgeAgainstBase(SIG, "sportlots", { status: "ok", first: OTHER }));
    expect(out.get(checkKey("sportlots", "9002"))?.verdict).toBe("mismatch");
    expect(seen.count).toEqual([["1001"]]);
  });

  test("batches at the server's bounds", async () => {
    const { c, seen } = calls();
    const bsc = Array.from({ length: BSC_BATCH * 2 + 1 }, (_, i) => `b${i}`);
    const sl = Array.from({ length: SL_FIRST_PAGE_BATCH + 1 }, (_, i) => String(1000 + i));
    await runBaseMatchCheck(SIG, { bsc, sportlots: sl }, c);
    expect(seen.bsc.map((b) => b.length).sort()).toEqual([1, BSC_BATCH, BSC_BATCH]);
    expect(seen.first.map((b) => b.length).sort((a, b) => a - b)).toEqual([1, SL_FIRST_PAGE_BATCH]);
    expect(seen.count.every((b) => b.length <= SL_COUNT_BATCH)).toBe(true);
    expect(seen.count.flat().length).toBe(sl.length);
  });

  test("a call that throws, and a failed id, are unverifiable and never a mismatch", async () => {
    const { c } = calls({
      probeBsc: async () => {
        throw new Error("boom");
      },
      probeSlFirstPage: async (ids) => ids.map((id) => ({ id, status: "failed" as const, kind: "timeout" as const })),
    });
    const out = await runBaseMatchCheck(SIG, { bsc: ["b1"], sportlots: ["1001"] }, c);
    expect(out.get(checkKey("bsc", "b1"))?.verdict).toBe("unverifiable");
    expect(out.get(checkKey("sportlots", "1001"))?.verdict).toBe("unverifiable");
  });

  test("a whole batch signed out stops that side: the rest is settled as 'sign in', never asked", async () => {
    const asked: string[][] = [];
    const { c } = calls({
      probeBsc: async (ids) => {
        asked.push(ids);
        return ids.map((id) => ({ id, status: "failed" as const, kind: "signed_out" as const }));
      },
    });
    const ids = Array.from({ length: BSC_BATCH * 6 }, (_, i) => `b${i}`);
    const out = await runBaseMatchCheck(SIG, { bsc: ids, sportlots: [] }, c);
    // Two calls were in flight when the first came back; no more were started after it.
    expect(asked.length).toBeLessThanOrEqual(2);
    const askedIds = new Set(asked.flat());
    for (const id of ids.filter((i) => !askedIds.has(i))) expect(out.get(checkKey("bsc", id))).toEqual(SIGN_IN_JUDGEMENT);
    // The batch that came back signed out settles with the sign-in reason too, as the dialog's `stopSide` does.
    for (const id of askedIds) expect(out.get(checkKey("bsc", id))).toEqual(SIGN_IN_JUDGEMENT);
  });

  test("SportLots signed out, at the first page or the count, settles that batch with the sign-in reason", async () => {
    const { c: first } = calls({
      probeSlFirstPage: async (ids) => ids.map((id) => ({ id, status: "failed" as const, kind: "signed_out" as const })),
    });
    const sl = Array.from({ length: SL_FIRST_PAGE_BATCH * 3 }, (_, i) => String(1000 + i));
    const out1 = await runBaseMatchCheck(SIG, { bsc: [], sportlots: sl }, first);
    for (const id of sl) expect(out1.get(checkKey("sportlots", id))).toEqual(SIGN_IN_JUDGEMENT);

    const { c: counted } = calls({
      probeSlCount: async (ids) => ids.map((id) => ({ id, status: "failed" as const, kind: "no_sign_in" as const })),
    });
    const out2 = await runBaseMatchCheck(SIG, { bsc: [], sportlots: ["1001", "1002"] }, counted);
    for (const id of ["1001", "1002"]) expect(out2.get(checkKey("sportlots", id))).toEqual(SIGN_IN_JUDGEMENT);
  });

  test("past the budget no more calls are made; the ids not reached get no verdict (the dialog's 'still checking')", async () => {
    let t = 0;
    const asked: string[][] = [];
    const { c } = calls({
      probeBsc: async (ids) => {
        asked.push(ids);
        t += 10_000;
        return ids.map((id) => ({ id, status: "ok" as const, count: 100, first: FIRST }));
      },
    });
    const ids = Array.from({ length: BSC_BATCH * 8 }, (_, i) => `b${i}`);
    const out = await runBaseMatchCheck(SIG, { bsc: ids, sportlots: [] }, c, { budgetMs: 15_000, now: () => t });
    expect(asked.length).toBeLessThan(8);
    const askedIds = new Set(asked.flat());
    expect(out.size).toBe(askedIds.size);
    expect(out.get(checkKey("bsc", ids[ids.length - 1]))).toBeUndefined();
    for (const id of askedIds) expect(out.get(checkKey("bsc", id))?.verdict).toBe("match");
  });
});
