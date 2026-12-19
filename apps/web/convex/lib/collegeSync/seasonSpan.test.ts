/**
 * NEO-835 (D4): a college basketball season labelled L is the stint
 * `{L-1, L}`. Team ids are invented strings: the rule only compares them.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { applyBackOrBridge, classifyStint, type StintClass, type StoredStint } from "../mlbSync/stints";
import { applySeasonSpanBackOrBridge, classifySeasonSpan, type SpanSeason } from "./seasonSpan";

const T = "team" as Id<"teams">;
const OTHER = "other" as Id<"teams">;
const L = 2010;
const M = "manager" as const;
const season: SpanSeason = { teamId: T, label: L, span: 1 };
const classify = (career: StoredStint[], over: Partial<SpanSeason> = {}) =>
  classifySeasonSpan(career, { ...season, ...over });

/** What the callers do with a class: push a new stint, set `toYear`, or join. */
function apply(career: StoredStint[], cls: StintClass, at: SpanSeason): StoredStint[] {
  if (cls.kind === "new") return [...career, cls.stint];
  if (cls.kind === "extend")
    return career.map((s, i) => (i === cls.index ? { ...s, toYear: cls.toYear } : s));
  if (cls.kind === "extend-back" || cls.kind === "bridge") {
    const joined = applySeasonSpanBackOrBridge(career, cls, at);
    if (!joined) throw new Error("a fresh class must apply");
    return joined;
  }
  return career;
}

const t = (fromYear?: number, toYear?: number, role?: "manager" | "coach"): StoredStint => ({
  teamId: T,
  ...(fromYear !== undefined ? { fromYear } : {}),
  ...(toYear !== undefined ? { toYear } : {}),
  ...(role ? { role } : {}),
});
const NEW: StintClass = { kind: "new", stint: { teamId: T, fromYear: 2009, toYear: 2010 } };
const PRESENT: StintClass = { kind: "present" };

describe("classifySeasonSpan, span 1: the season 2010 is {2009, 2010}", () => {
  const table: Array<[string, StoredStint[], StintClass, StoredStint[]]> = [
    ["new: no stint", [], NEW, [t(2009, 2010)]],
    ["extend: ends in L-1", [t(2006, 2009)], { kind: "extend", index: 0, toYear: 2010 }, [t(2006, 2010)]],
    ["extend: the one-year {L-1, L-1}", [t(2009, 2009)], { kind: "extend", index: 0, toYear: 2010 }, [t(2009, 2010)]],
    ["extend back: starts in L", [t(2010, 2012)], { kind: "extend-back", index: 0, fromYear: 2009 }, [t(2009, 2012)]],
    ["extend back: the one-year {L, L}", [t(2010, 2010)], { kind: "extend-back", index: 0, fromYear: 2009 }, [t(2009, 2010)]],
    ["extend back: open from L stays open", [t(2010)], { kind: "extend-back", index: 0, fromYear: 2009 }, [t(2009)]],
    [
      "bridge: one ends in L-1, one starts in L",
      [t(2007, 2009), t(2010, 2012)],
      { kind: "bridge", index: 0, laterIndex: 1, toYear: 2012 },
      [t(2007, 2012)],
    ],
    [
      "bridge: the two one-year halves",
      [t(2010, 2010), t(2009, 2009)],
      { kind: "bridge", index: 1, laterIndex: 0, toYear: 2010 },
      [t(2009, 2010)],
    ],
    ["bridge: an open later stint", [t(2007, 2009), t(2010)], { kind: "bridge", index: 0, laterIndex: 1 }, [t(2007)]],
    ["present: exactly the season", [t(2009, 2010)], PRESENT, [t(2009, 2010)]],
    ["present: starts in L-1, runs past L", [t(2009, 2012)], PRESENT, [t(2009, 2012)]],
    ["present: starts earlier, ends in L", [t(2006, 2010)], PRESENT, [t(2006, 2010)]],
    ["present: covers both with years to spare", [t(2006, 2013)], PRESENT, [t(2006, 2013)]],
    ["present: open from L-1", [t(2009)], PRESENT, [t(2009)]],
    ["present: open from earlier", [t(2001)], PRESENT, [t(2001)]],
    ["present: undated", [t()], PRESENT, [t()]],
    ["present: undated beside one that would extend", [t(2006, 2009), t()], PRESENT, [t(2006, 2009), t()]],
    ["present: covered beside one that would extend", [t(2008, 2009), t(2009, 2010)], PRESENT, [t(2008, 2009), t(2009, 2010)]],
    ["gap year before: ends in L-2", [t(2006, 2008)], NEW, [t(2006, 2008), t(2009, 2010)]],
    ["gap year after: starts in L+1", [t(2011, 2012)], NEW, [t(2011, 2012), t(2009, 2010)]],
    ["gap year after: open from L+1", [t(2011)], NEW, [t(2011), t(2009, 2010)]],
    [
      "transfer: another team to L-1 is left, the two overlap by a year",
      [{ teamId: OTHER, fromYear: 2008, toYear: 2009 }],
      NEW,
      [{ teamId: OTHER, fromYear: 2008, toYear: 2009 }, t(2009, 2010)],
    ],
    ["another team's undated stint says nothing", [{ teamId: OTHER }], NEW, [{ teamId: OTHER }, t(2009, 2010)]],
  ];

  test.each(table)("%s", (_name, career, expected, after) => {
    const before = structuredClone(career);
    const cls = classify(career);
    expect(cls).toEqual(expected);
    const next = apply(career, cls, season);
    expect(next).toEqual(after);
    expect(career).toEqual(before);
    expect(classify(next)).toEqual(PRESENT);
  });

  test("roles are separate: a playing, a manager and a coach stint never join", () => {
    for (const other of [t(2006, 2009), t(2010, 2012), t(2009, 2010), t()]) {
      expect(classify([other], { role: M })).toEqual({ kind: "new", stint: t(2009, 2010, "manager") });
      expect(classify([{ ...other, role: M }])).toEqual(NEW);
      expect(classify([{ ...other, role: "coach" }], { role: M }).kind).toBe("new");
    }
    const mixed = [t(2007, 2009), t(2007, 2009, "manager"), t(2010, 2011, "manager")];
    const at = { ...season, role: M };
    const cls = classifySeasonSpan(mixed, at);
    expect(cls).toEqual({ kind: "bridge", index: 1, laterIndex: 2, toYear: 2011 });
    expect(apply(mixed, cls, at)).toEqual([t(2007, 2009), t(2007, 2011, "manager")]);
  });

  test("a four-year career is {first start, last end} in any season order, and a rerun adds nothing", () => {
    const labels = [2007, 2008, 2009, 2010];
    const orders = labels.flatMap((a) =>
      labels.flatMap((b) =>
        labels.flatMap((c) => labels.map((d) => [a, b, c, d]).filter((o) => new Set(o).size === 4)),
      ),
    );
    expect(orders).toHaveLength(24);
    for (const order of orders) {
      let career: StoredStint[] = [];
      for (const label of [...order, ...order]) {
        const at = { ...season, label };
        career = apply(career, classifySeasonSpan(career, at), at);
      }
      expect(career).toEqual([t(2006, 2010)]);
    }
  });

  test("a transfer's two schools each keep their own years: A 2018-2019, B 2019-2020", () => {
    let career: StoredStint[] = [];
    for (const at of [
      { ...season, teamId: OTHER, label: 2019 },
      { ...season, teamId: T, label: 2020 },
    ]) {
      career = apply(career, classifySeasonSpan(career, at), at);
    }
    expect(career).toEqual([{ teamId: OTHER, fromYear: 2018, toYear: 2019 }, t(2019, 2020)]);
  });

  test("every pair of stints around the season: adds only its two years, loses none, then is present", () => {
    const stints: StoredStint[] = [];
    for (let from = L - 4; from <= L + 3; from++) {
      stints.push(t(from));
      for (let to = from; to <= L + 3; to++) stints.push(t(from, to));
    }
    const END = L + 4;
    const years = (career: StoredStint[]) => {
      const out = new Set<number>();
      for (const s of career) for (let y = s.fromYear!; y <= (s.toYear ?? END); y++) out.add(y);
      return [...out].sort();
    };
    const wrong: unknown[] = [];
    for (const a of stints) {
      for (const b of stints) {
        const career = [a, b];
        const next = apply(career, classify(career), season);
        const want = [...new Set([...years(career), L - 1, L])].sort();
        if (
          JSON.stringify(years(next)) !== JSON.stringify(want) ||
          classify(next).kind !== "present"
        )
          wrong.push({ career, next });
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("span 0 is production's rule, unchanged", () => {
  test("every class matches classifyStint and applyBackOrBridge", () => {
    const careers: StoredStint[][] = [
      [],
      [t()],
      [t(2006, 2009)],
      [t(2011, 2012)],
      [t(2006, 2009), t(2011)],
      [t(2010, 2010)],
      [t(2006, 2008)],
      [t(2006, 2009, "manager")],
    ];
    const kinds = new Set<string>();
    for (const career of careers) {
      for (const role of [undefined, M]) {
        const at: SpanSeason = { teamId: T, label: L, span: 0, ...(role ? { role } : {}) };
        const where = { teamId: T, season: L, ...(role ? { role } : {}) };
        const cls = classifyStint(career, where);
        kinds.add(cls.kind);
        expect(classifySeasonSpan(career, at)).toEqual(cls);
        expect(applySeasonSpanBackOrBridge(career, cls, at)).toEqual(applyBackOrBridge(career, cls, where));
      }
    }
    expect([...kinds].sort()).toEqual(["bridge", "extend", "extend-back", "new", "present"]);
  });
});

describe("applySeasonSpanBackOrBridge refuses what no longer holds", () => {
  const bridge: StintClass = { kind: "bridge", index: 0, laterIndex: 1, toYear: 2012 };
  const back: StintClass = { kind: "extend-back", index: 0, fromYear: 2009 };
  test.each<[string, StoredStint[], StintClass]>([
    ["a class that joins nothing", [], NEW],
    ["an extend", [t(2006, 2009)], { kind: "extend", index: 0, toYear: 2010 }],
    ["a missing later stint", [t(2007, 2009)], bridge],
    ["an earlier stint whose end moved", [t(2007, 2008), t(2010, 2012)], bridge],
    ["a later stint whose start moved", [t(2007, 2009), t(2011, 2012)], bridge],
    ["a later stint of another team", [t(2007, 2009), { ...t(2010, 2012), teamId: OTHER }], bridge],
    ["a later stint of another role", [t(2007, 2009), t(2010, 2012, "manager")], bridge],
    ["an extend-back whose start moved", [t(2011, 2012)], back],
    ["an extend-back of another team", [{ ...t(2010, 2012), teamId: OTHER }], back],
  ])("%s", (_name, career, cls) => {
    expect(applySeasonSpanBackOrBridge(career, cls, season)).toBeNull();
  });

  test("a bridge reads the later stint's live end, not the class's", () => {
    expect(applySeasonSpanBackOrBridge([t(2007, 2009), t(2010, 2014)], bridge, season)).toEqual([t(2007, 2014)]);
  });
});
