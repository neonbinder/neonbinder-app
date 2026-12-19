/**
 * NEO-915 — the staff-code table (convex/staffCodes.ts): the list, add and
 * remove with every refusal they say, an empty table meaning the starting codes,
 * the first edit writing them, and the reader every caller shares.
 *
 * The admin gate of the public functions is pinned in
 * `publicFunctionAuth.test.ts` and `publicFunctionAuthGuards.test.ts`; the
 * reset's drain in `resetSetBuilderData.test.ts`; each caller's use of the codes
 * beside the caller's own tests.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { STARTING_STAFF_CODES } from "../lib/cards/staff-code-tokens";
import { loadStaffCodeRows, loadStaffCodes, staffCodeListOf } from "./lib/staffCodeStore";
import {
  MAX_STAFF_CODES,
  STAFF_CODES_FULL_MESSAGE,
  STAFF_CODE_BLANK_MESSAGE,
  STAFF_CODE_LAST_MESSAGE,
  STAFF_CODE_LETTERS_MESSAGE,
  STAFF_CODE_N_MESSAGE,
  STAFF_CODE_TOO_LONG_MESSAGE,
  STAFF_CODE_TOO_SHORT_MESSAGE,
  normalizeNewStaffCode,
  sortedStaffCodes,
  staffCodeHeldMessage,
} from "./lib/staffCodes";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_staff_code_admin", role: "admin" };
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
const admin = (t: T) => t.withIdentity(ADMIN);
const rows = (t: T) => t.run((ctx) => ctx.db.query("staffCodes").collect());
const codesOf = async (t: T) => (await rows(t)).map((r) => r.code).sort();
const STARTING = sortedStaffCodes(STARTING_STAFF_CODES);
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as { data?: string }).data ?? String(e);
  }
  throw new Error("expected a refusal");
};

describe("the starting codes", () => {
  test("are today's codes plus MGR", () => {
    expect(STARTING).toEqual(
      ["AT", "SCO", "HC", "PC", "BC", "CM", "GM", "ACO", "MP", "TA", "MAS", "SC", "INH", "GA", "KYU", "CO", "SAGM", "MGR"].sort(),
    );
  });

  test("an empty table lists them, sorted, and writes nothing", async () => {
    const t = newT();
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual(STARTING);
    expect(await rows(t)).toEqual([]);
  });

  test("an empty table is what every reader reads them from", async () => {
    const t = newT();
    expect((await t.run(async (ctx) => [...(await loadStaffCodes(ctx))])).sort()).toEqual(STARTING);
    expect(await t.query(internal.staffCodes.codesInForce, {})).toEqual(STARTING);
  });
});

describe("the first edit writes the starting codes", () => {
  test("an add writes all of them and the new code in one go", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.add, { code: "trainr" });
    expect(await codesOf(t)).toEqual(sortedStaffCodes([...STARTING_STAFF_CODES, "TRAINR"]));
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual(sortedStaffCodes([...STARTING_STAFF_CODES, "TRAINR"]));
  });

  test("a remove writes the starting codes without the one removed", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.remove, { code: "HC" });
    expect(await codesOf(t)).toEqual(STARTING.filter((c) => c !== "HC"));
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual(STARTING.filter((c) => c !== "HC"));
  });

  test("a second edit adds to the table that is there, and does not write the starting codes again", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.add, { code: "ZZ" });
    await admin(t).mutation(api.staffCodes.add, { code: "YY" });
    await admin(t).mutation(api.staffCodes.remove, { code: "MGR" });
    expect(await codesOf(t)).toEqual(sortedStaffCodes([...STARTING_STAFF_CODES.filter((c) => c !== "MGR"), "ZZ", "YY"]));
    expect(new Set(await codesOf(t)).size).toBe((await codesOf(t)).length);
  });

  test("a refused edit leaves an empty table empty", async () => {
    const t = newT();
    await refusal(admin(t).mutation(api.staffCodes.add, { code: "HC" }));
    await refusal(admin(t).mutation(api.staffCodes.add, { code: "N" }));
    await admin(t).mutation(api.staffCodes.remove, { code: "ZZZ" });
    expect(await rows(t)).toEqual([]);
  });
});

describe("add", () => {
  test("trims and upper-cases what was typed", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.add, { code: "  trn  " });
    expect(await admin(t).query(api.staffCodes.list, {})).toContain("TRN");
  });

  test("takes exactly the shortest and the longest length: 2 letters and 6 letters", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.add, { code: "zq" });
    await admin(t).mutation(api.staffCodes.add, { code: " trainr " });
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual(sortedStaffCodes([...STARTING, "ZQ", "TRAINR"]));
  });

  test.each([
    ["a blank code", "   ", STAFF_CODE_BLANK_MESSAGE],
    ["N", "N", STAFF_CODE_N_MESSAGE],
    ["a lower-case n", " n ", STAFF_CODE_N_MESSAGE],
    ["one letter", "Q", STAFF_CODE_TOO_SHORT_MESSAGE],
    ["seven letters", "ABCDEFG", STAFF_CODE_TOO_LONG_MESSAGE],
    ["a digit", "H1", STAFF_CODE_LETTERS_MESSAGE],
    ["a space inside", "H C", STAFF_CODE_LETTERS_MESSAGE],
    ["a slash", "H/C", STAFF_CODE_LETTERS_MESSAGE],
    ["an accented letter", "Hé", STAFF_CODE_LETTERS_MESSAGE],
    ["a letter that upper-cases to two", "ßß", STAFF_CODE_LETTERS_MESSAGE],
  ])("refuses %s", async (_label, code, message) => {
    const t = newT();
    expect(await refusal(admin(t).mutation(api.staffCodes.add, { code }))).toBe(message);
    expect(await rows(t)).toEqual([]);
  });

  test("refuses a code that is already on the list, typed in any case", async () => {
    const t = newT();
    // On the starting list while the table is empty.
    expect(await refusal(admin(t).mutation(api.staffCodes.add, { code: "hc" }))).toBe(staffCodeHeldMessage("HC"));
    // And once the table holds rows.
    await admin(t).mutation(api.staffCodes.add, { code: "ZZ" });
    expect(await refusal(admin(t).mutation(api.staffCodes.add, { code: " zz " }))).toBe(staffCodeHeldMessage("ZZ"));
    expect(await refusal(admin(t).mutation(api.staffCodes.add, { code: "MGR" }))).toBe(staffCodeHeldMessage("MGR"));
  });

  test("refuses a code past the cap", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_STAFF_CODES; i++) {
        const code = `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}Q`;
        await ctx.db.insert("staffCodes", { code, lastUpdated: 1 });
      }
    });
    expect(await refusal(admin(t).mutation(api.staffCodes.add, { code: "OVER" }))).toBe(STAFF_CODES_FULL_MESSAGE);
    expect((await rows(t)).length).toBe(MAX_STAFF_CODES);
  });

  test("every refusal is a plain sentence", () => {
    for (const message of [
      STAFF_CODE_BLANK_MESSAGE,
      STAFF_CODE_N_MESSAGE,
      STAFF_CODE_LETTERS_MESSAGE,
      STAFF_CODE_TOO_SHORT_MESSAGE,
      STAFF_CODE_TOO_LONG_MESSAGE,
      STAFF_CODES_FULL_MESSAGE,
      STAFF_CODE_LAST_MESSAGE,
      staffCodeHeldMessage("HC"),
    ]) {
      expect(message).toMatch(/^[A-Z].*\.$/);
      expect(message).not.toMatch(/convex|table|row|index|id\b/i);
    }
  });

  test("the normaliser keeps what it accepts", () => {
    expect(normalizeNewStaffCode(" kyu ")).toEqual({ ok: true, code: "KYU" });
    expect(normalizeNewStaffCode("ab")).toEqual({ ok: true, code: "AB" });
    expect(normalizeNewStaffCode("abcdef")).toEqual({ ok: true, code: "ABCDEF" });
  });
});

describe("remove", () => {
  test("takes a code off the list", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.add, { code: "ZZ" });
    await admin(t).mutation(api.staffCodes.remove, { code: " zz " });
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual(STARTING);
    expect(await codesOf(t)).toEqual(STARTING);
  });

  test("takes a code typed with spaces and in lower case, from the starting codes too", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.remove, { code: " hc " });
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual(STARTING.filter((c) => c !== "HC"));
    expect(await codesOf(t)).toEqual(STARTING.filter((c) => c !== "HC"));
  });

  test("a code that is not there is a no-op, and the table stays as it was", async () => {
    const t = newT();
    await admin(t).mutation(api.staffCodes.remove, { code: "ZZZ" });
    expect(await rows(t)).toEqual([]);
    await admin(t).mutation(api.staffCodes.add, { code: "ZZ" });
    const before = await rows(t);
    await admin(t).mutation(api.staffCodes.remove, { code: "NOPE" });
    expect(await rows(t)).toEqual(before);
  });

  test("refuses the last code, and keeps it", async () => {
    const t = newT();
    for (const code of STARTING.slice(1)) await admin(t).mutation(api.staffCodes.remove, { code });
    expect(await admin(t).query(api.staffCodes.list, {})).toEqual([STARTING[0]]);
    expect(await refusal(admin(t).mutation(api.staffCodes.remove, { code: STARTING[0] }))).toBe(STAFF_CODE_LAST_MESSAGE);
    expect(await codesOf(t)).toEqual([STARTING[0]]);
    // Adding another makes the first removable again.
    await admin(t).mutation(api.staffCodes.add, { code: "ZZ" });
    await admin(t).mutation(api.staffCodes.remove, { code: STARTING[0] });
    expect(await codesOf(t)).toEqual(["ZZ"]);
  });

  test("a table that never holds more than one code cannot lose it either", async () => {
    const t = newT();
    await t.run((ctx) => ctx.db.insert("staffCodes", { code: "ONLY", lastUpdated: 1 }));
    expect(await refusal(admin(t).mutation(api.staffCodes.remove, { code: "only" }))).toBe(STAFF_CODE_LAST_MESSAGE);
    expect(await codesOf(t)).toEqual(["ONLY"]);
  });
});

describe("the reader", () => {
  test("lists a table's codes, sorted and each once, not the starting codes", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      await ctx.db.insert("staffCodes", { code: "ZZ", lastUpdated: 1 });
      await ctx.db.insert("staffCodes", { code: "AB", lastUpdated: 1 });
      await ctx.db.insert("staffCodes", { code: "AB", lastUpdated: 2 });
    });
    expect(await t.query(internal.staffCodes.codesInForce, {})).toEqual(["AB", "ZZ"]);
    const set = await t.run(async (ctx) => [...(await loadStaffCodes(ctx))]);
    expect(set.sort()).toEqual(["AB", "ZZ"]);
    expect((await t.run((ctx) => loadStaffCodeRows(ctx))).length).toBe(3);
  });

  test("reads the table once: one query, however many names parse after it", async () => {
    const t = newT();
    const reads = await t.run(async (ctx) => {
      let queries = 0;
      const counted = {
        db: {
          query: ((table: "staffCodes") => {
            queries++;
            return ctx.db.query(table);
          }) as typeof ctx.db.query,
        },
      };
      await loadStaffCodes(counted);
      return queries;
    });
    expect(reads).toBe(1);
  });

  test("staffCodeListOf falls back to the starting codes only for no rows", () => {
    expect(staffCodeListOf([])).toEqual(STARTING);
    expect(staffCodeListOf([{ code: "ZZ" }])).toEqual(["ZZ"]);
  });
});
