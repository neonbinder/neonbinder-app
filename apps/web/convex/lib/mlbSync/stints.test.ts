import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import type { MlbTransaction } from "./apiTypes";
import transactionsFixture from "./__fixtures__/transactions.json";
import {
  applyBackOrBridge,
  classifyStint,
  isRehabAssignment,
  planRelease,
  rehabIndex,
  releaseToYear,
  releasesFrom,
  transactionAccumulator,
} from "./stints";

const T = "teamA" as Id<"teams">;
const OTHER = "teamB" as Id<"teams">;
const S = 2026;

describe("classifyStint (D1)", () => {
  test("present: an open stint already covers S; a closed one that includes S; an undated one", () => {
    expect(classifyStint([{ teamId: T, fromYear: 2020 }], { teamId: T, season: S }).kind).toBe("present");
    expect(classifyStint([{ teamId: T, fromYear: 2024, toYear: 2026 }], { teamId: T, season: S }).kind).toBe("present");
    expect(classifyStint([{ teamId: T }], { teamId: T, season: S }).kind).toBe("present");
  });

  test("a rerun adds nothing: the stint a night wrote is present the next night", () => {
    const first = classifyStint([], { teamId: T, season: S });
    expect(first).toEqual({ kind: "new", stint: { teamId: T, fromYear: S, toYear: S } });
    if (first.kind !== "new") return;
    expect(classifyStint([first.stint], { teamId: T, season: S }).kind).toBe("present");
  });

  test("extend: same team and role ending S-1 extends to S, in place", () => {
    const career = [{ teamId: OTHER, fromYear: 2020, toYear: 2025 }, { teamId: T, fromYear: 2025, toYear: 2025 }];
    expect(classifyStint(career, { teamId: T, season: S })).toEqual({ kind: "extend", index: 1, toYear: S });
  });

  describe("extend-back (NEO-679)", () => {
    const M = "manager" as const;

    test("a stint of the same team starting S+1 extends back to S, in place", () => {
      const career = [{ teamId: OTHER, fromYear: 2018, toYear: 2018 }, { teamId: T, fromYear: 2019, toYear: 2026 }];
      expect(classifyStint(career, { teamId: T, season: 2018 })).toEqual({ kind: "extend-back", index: 1, fromYear: 2018 });
    });

    test("an open stint starting S+1 extends back too", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2020 }], { teamId: T, season: 2019 })).toEqual({
        kind: "extend-back",
        index: 0,
        fromYear: 2019,
      });
    });

    test("history seasons ascending walk into one stint with the nightly's 2026: 2019..2025 then 2026 = 2019-2026", () => {
      let career: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }> = [
        { teamId: T, fromYear: 2026, toYear: 2026 },
      ];
      // Descending read (history after the nightly): each earlier season extends back.
      for (let season = 2025; season >= 2019; season--) {
        const cls = classifyStint(career, { teamId: T, season });
        if (cls.kind !== "extend-back") throw new Error(`season ${season}: ${cls.kind}`);
        career = career.map((s, i) => (i === cls.index ? { ...s, fromYear: cls.fromYear } : s));
      }
      expect(career).toEqual([{ teamId: T, fromYear: 2019, toYear: 2026 }]);
    });

    test("a gap (S+2), another team, or a different role adds a new stint", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2021, toYear: 2026 }], { teamId: T, season: 2019 }).kind).toBe("new");
      expect(classifyStint([{ teamId: OTHER, fromYear: 2020, toYear: 2026 }], { teamId: T, season: 2019 }).kind).toBe("new");
      expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2026, role: M }], { teamId: T, season: 2019 }).kind).toBe("new");
      expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2026 }], { teamId: T, season: 2019, role: M }).kind).toBe("new");
    });

    test("a manager candidate extends a manager stint back, never a playing one", () => {
      const career = [{ teamId: T, fromYear: 2020, toYear: 2026 }, { teamId: T, fromYear: 2020, toYear: 2026, role: M }];
      expect(classifyStint(career, { teamId: T, season: 2019, role: M })).toEqual({ kind: "extend-back", index: 1, fromYear: 2019 });
      expect(classifyStint(career, { teamId: T, season: 2019 })).toEqual({ kind: "extend-back", index: 0, fromYear: 2019 });
    });

    test("order: present, then rehab skip, then bridge, then forward extend, then extend-back", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2019, toYear: 2026 }], { teamId: T, season: 2019 }).kind).toBe("present");
      expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2026 }], { teamId: T, season: 2019, rehabOnly: true }).kind).toBe("skipped-rehab");
      const both = [{ teamId: T, fromYear: 2016, toYear: 2018 }, { teamId: T, fromYear: 2020, toYear: 2026 }];
      expect(classifyStint(both, { teamId: T, season: 2019 })).toEqual({ kind: "bridge", index: 0, laterIndex: 1, toYear: 2026 });
    });

    test("the nightly's forward extend is unchanged by it", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2025 }], { teamId: T, season: S })).toEqual({ kind: "extend", index: 0, toYear: S });
    });
  });

  describe("bridge (NEO-679)", () => {
    const M = "manager" as const;
    const where = { teamId: T, season: 2025 };

    test("a stint ending S-1 and one starting S+1 on the same team become one 2019-2026 stint", () => {
      const career = [{ teamId: T, fromYear: 2019, toYear: 2024 }, { teamId: T, fromYear: 2026, toYear: 2026 }];
      const cls = classifyStint(career, { teamId: T, season: 2025 });
      expect(cls).toEqual({ kind: "bridge", index: 0, laterIndex: 1, toYear: 2026 });
      expect(applyBackOrBridge(career, cls, where)).toEqual([{ teamId: T, fromYear: 2019, toYear: 2026 }]);
      expect(career).toEqual([{ teamId: T, fromYear: 2019, toYear: 2024 }, { teamId: T, fromYear: 2026, toYear: 2026 }]);
    });

    test("an open later stint leaves the merged one open", () => {
      const career = [{ teamId: T, fromYear: 2019, toYear: 2024 }, { teamId: T, fromYear: 2026 }];
      const cls = classifyStint(career, { teamId: T, season: 2025 });
      expect(cls).toEqual({ kind: "bridge", index: 0, laterIndex: 1 });
      expect(applyBackOrBridge(career, cls, where)).toEqual([{ teamId: T, fromYear: 2019 }]);
    });

    test("other stints stay, and the earlier stint's index is kept whichever order the career is in", () => {
      const career = [
        { teamId: T, fromYear: 2026, toYear: 2026 },
        { teamId: OTHER, fromYear: 2010, toYear: 2012 },
        { teamId: T, fromYear: 2019, toYear: 2024 },
      ];
      const cls = classifyStint(career, { teamId: T, season: 2025 });
      expect(cls).toEqual({ kind: "bridge", index: 2, laterIndex: 0, toYear: 2026 });
      expect(applyBackOrBridge(career, cls, where)).toEqual([
        { teamId: OTHER, fromYear: 2010, toYear: 2012 },
        { teamId: T, fromYear: 2019, toYear: 2026 },
      ]);
    });

    test("only the same team and role bridge: a manager stint is bridged only by a manager one", () => {
      const mixed = [{ teamId: T, fromYear: 2019, toYear: 2024, role: M }, { teamId: T, fromYear: 2026, toYear: 2026 }];
      expect(classifyStint(mixed, { teamId: T, season: 2025, role: M }).kind).toBe("extend");
      expect(classifyStint(mixed, { teamId: T, season: 2025 }).kind).toBe("extend-back");
      const managers = [{ teamId: T, fromYear: 2019, toYear: 2024, role: M }, { teamId: T, fromYear: 2026, toYear: 2026, role: M }];
      const cls = classifyStint(managers, { teamId: T, season: 2025, role: M });
      expect(cls.kind).toBe("bridge");
      expect(applyBackOrBridge(managers, cls, { ...where, role: M })).toEqual([{ teamId: T, fromYear: 2019, toYear: 2026, role: M }]);
    });

    test("a gap on either side is not a bridge", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2019, toYear: 2023 }, { teamId: T, fromYear: 2026 }], { teamId: T, season: 2025 }).kind).toBe("extend-back");
      expect(classifyStint([{ teamId: T, fromYear: 2019, toYear: 2024 }, { teamId: T, fromYear: 2027 }], { teamId: T, season: 2025 }).kind).toBe("extend");
    });

    test("a rehab-only visit and an already-present season never bridge", () => {
      const career = [{ teamId: T, fromYear: 2019, toYear: 2024 }, { teamId: T, fromYear: 2026, toYear: 2026 }];
      expect(classifyStint(career, { teamId: T, season: 2025, rehabOnly: true }).kind).toBe("skipped-rehab");
      expect(classifyStint([...career, { teamId: T, fromYear: 2025, toYear: 2025 }], { teamId: T, season: 2025 }).kind).toBe("present");
    });

    test("a rerun after the merge is present, so it writes nothing", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2019, toYear: 2026 }], { teamId: T, season: 2025 }).kind).toBe("present");
    });

    test("applyBackOrBridge refuses a stale class and other classes", () => {
      const career = [{ teamId: T, fromYear: 2019, toYear: 2024 }, { teamId: T, fromYear: 2026 }];
      expect(applyBackOrBridge(career, { kind: "bridge", index: 0, laterIndex: 1 }, { ...where, season: 2030 })).toBeNull();
      expect(applyBackOrBridge(career, { kind: "bridge", index: 0, laterIndex: 5 }, where)).toBeNull();
      expect(applyBackOrBridge(career, { kind: "extend", index: 0, toYear: 2025 }, where)).toBeNull();
      expect(applyBackOrBridge(career, { kind: "extend-back", index: 1, fromYear: 2025 }, where)).toEqual([
        { teamId: T, fromYear: 2019, toYear: 2024 },
        { teamId: T, fromYear: 2025 },
      ]);
    });
  });

  test("a gap (ended S-2) or another team's S-1 stint adds a new stint", () => {
    expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2024 }], { teamId: T, season: S }).kind).toBe("new");
    expect(classifyStint([{ teamId: OTHER, fromYear: 2025, toYear: 2025 }], { teamId: T, season: S }).kind).toBe("new");
  });

  test("a manager stint is a different fact: it neither makes a playing stint present nor extends", () => {
    const career = [{ teamId: T, fromYear: 2025, toYear: 2025, role: "manager" as const }, { teamId: T, fromYear: 2026, role: "manager" as const }];
    expect(classifyStint(career, { teamId: T, season: S }).kind).toBe("new");
  });

  describe("role: a manager stint (NEO-678)", () => {
    const M = "manager" as const;

    test("new: a manager stint carries its role; a playing one still carries none", () => {
      expect(classifyStint([], { teamId: T, season: S, role: M })).toEqual({
        kind: "new",
        stint: { teamId: T, fromYear: S, toYear: S, role: M },
      });
      expect(classifyStint([], { teamId: T, season: S })).toEqual({
        kind: "new",
        stint: { teamId: T, fromYear: S, toYear: S },
      });
    });

    test("a rerun adds nothing: the manager stint a night wrote is present the next night", () => {
      const first = classifyStint([], { teamId: T, season: S, role: M });
      if (first.kind !== "new") throw new Error("expected new");
      expect(classifyStint([first.stint], { teamId: T, season: S, role: M }).kind).toBe("present");
    });

    test("a playing and a manager stint on one team-year are distinct, either way round", () => {
      const playing = { teamId: T, fromYear: S, toYear: S };
      const manager = { teamId: T, fromYear: S, toYear: S, role: M };
      expect(classifyStint([playing], { teamId: T, season: S, role: M }).kind).toBe("new");
      expect(classifyStint([manager], { teamId: T, season: S }).kind).toBe("new");
      expect(classifyStint([playing, manager], { teamId: T, season: S, role: M }).kind).toBe("present");
      expect(classifyStint([playing, manager], { teamId: T, season: S }).kind).toBe("present");
    });

    test("extend: a manager stint ending S-1 extends only for a manager candidate, in place", () => {
      const career = [{ teamId: T, fromYear: 2025, toYear: 2025 }, { teamId: T, fromYear: 2024, toYear: 2025, role: M }];
      expect(classifyStint(career, { teamId: T, season: S, role: M })).toEqual({ kind: "extend", index: 1, toYear: S });
      expect(classifyStint(career, { teamId: T, season: S })).toEqual({ kind: "extend", index: 0, toYear: S });
    });

    test("a manager candidate never extends a playing stint, and a playing one never extends a manager stint", () => {
      expect(classifyStint([{ teamId: T, fromYear: 2025, toYear: 2025 }], { teamId: T, season: S, role: M }).kind).toBe("new");
      expect(classifyStint([{ teamId: T, fromYear: 2025, toYear: 2025, role: M }], { teamId: T, season: S }).kind).toBe("new");
    });

    test("another team's manager stint, or a gap, adds a new one", () => {
      expect(classifyStint([{ teamId: OTHER, fromYear: 2025, toYear: 2025, role: M }], { teamId: T, season: S, role: M }).kind).toBe("new");
      expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2024, role: M }], { teamId: T, season: S, role: M }).kind).toBe("new");
    });
  });

  test("skipped-rehab: a rehab-only visit adds nothing and extends nothing, but never undoes a present stint", () => {
    expect(classifyStint([], { teamId: T, season: S, rehabOnly: true })).toEqual({ kind: "skipped-rehab" });
    expect(classifyStint([{ teamId: T, fromYear: 2025, toYear: 2025 }], { teamId: T, season: S, rehabOnly: true }).kind).toBe("skipped-rehab");
    expect(classifyStint([{ teamId: T, fromYear: 2020 }], { teamId: T, season: S, rehabOnly: true }).kind).toBe("present");
  });
});

const tx = (over: Partial<MlbTransaction> & { id: number }): MlbTransaction => over;
const rehab = (id: number, person: number, to: number): MlbTransaction =>
  tx({ id, personId: person, fromTeamId: 1, toTeamId: to, typeCode: "ASG", description: "Club sent SS Name on a rehab assignment to Team." });

describe("rehabIndex (D3, P3)", () => {
  test("rehab is ASG plus 'rehab assignment', never a bare 'rehab'", () => {
    expect(isRehabAssignment(rehab(1, 2, 3))).toBe(true);
    expect(isRehabAssignment(tx({ id: 1, typeCode: "SC", description: "placed on the injured list. Left elbow surgery rehab." }))).toBe(false);
    expect(isRehabAssignment(tx({ id: 1, typeCode: "OPT", description: "optioned on a rehab assignment" }))).toBe(false);
  });

  test("only rehab ASGs into that team: rehab-only; an option or any other row makes it real", () => {
    const idx = rehabIndex([rehab(1, 10, 100), rehab(2, 10, 100), rehab(3, 11, 100), tx({ id: 4, personId: 11, toTeamId: 100, typeCode: "OPT", description: "optioned" })]);
    expect(idx.isRehabOnly(10, 100)).toBe(true);
    expect(idx.isRehabOnly(11, 100)).toBe(false);
  });

  test("hasNonRehabInto: an option or any other row into the team, never a rehab row or another team's", () => {
    const idx = rehabIndex([
      rehab(1, 10, 100),
      rehab(2, 11, 100),
      tx({ id: 3, personId: 11, toTeamId: 100, typeCode: "OPT", description: "optioned" }),
      tx({ id: 4, personId: 10, toTeamId: 200, typeCode: "OPT", description: "optioned" }),
    ]);
    expect(idx.hasNonRehabInto(11, 100)).toBe(true);
    expect(idx.hasNonRehabInto(10, 100)).toBe(false);
    expect(idx.hasNonRehabInto(10, 200)).toBe(true);
    expect(idx.hasNonRehabInto(99, 100)).toBe(false);
  });

  test("no transaction into the team in the window is not rehab-only; other teams do not count", () => {
    const idx = rehabIndex([rehab(1, 10, 100), tx({ id: 2, personId: 10, toTeamId: 200, typeCode: "SC" })]);
    expect(idx.isRehabOnly(10, 300)).toBe(false);
    expect(idx.isRehabOnly(10, 100)).toBe(true);
    expect(idx.isRehabOnly(99, 100)).toBe(false);
  });

  test("the fixture: the rehabber to the FCL club is rehab-only, the option is not", () => {
    const rows: MlbTransaction[] = transactionsFixture.transactions.map((t) => ({
      id: t.id,
      ...(t.person ? { personId: t.person.id } : {}),
      ...(t.toTeam ? { toTeamId: t.toTeam.id } : {}),
      typeCode: t.typeCode,
      description: t.description,
    }));
    const idx = rehabIndex(rows);
    expect(idx.isRehabOnly(900103, 900021)).toBe(true);
    expect(idx.isRehabOnly(900107, 900011)).toBe(false);
  });
});

describe("releasesFrom (D2, P4)", () => {
  test("REL with a person: the releasing team is toTeam; DFA, DES and personless rows are not releases", () => {
    const rows: MlbTransaction[] = [
      tx({ id: 1, personId: 10, toTeamId: 100, typeCode: "REL", date: "2026-06-04" }),
      tx({ id: 2, personId: 11, toTeamId: 100, typeCode: "DFA" }),
      tx({ id: 3, personId: 12, toTeamId: 100, typeCode: "DES" }),
      tx({ id: 4, toTeamId: 100, typeCode: "REL" }),
      tx({ id: 5, personId: 13, typeCode: "REL" }),
      tx({ id: 6, personId: 10, toTeamId: 100, typeCode: "REL", date: "2026-06-09" }),
    ];
    expect(releasesFrom(rows)).toEqual([{ personId: 10, teamMlbId: 100, date: "2026-06-09" }]);
  });

  test("the fixture has one release", () => {
    const rows = transactionsFixture.transactions.map((t) => ({
      id: t.id,
      ...(t.person ? { personId: t.person.id } : {}),
      ...(t.toTeam ? { toTeamId: t.toTeam.id } : {}),
      typeCode: t.typeCode,
    }));
    expect(releasesFrom(rows)).toEqual([{ personId: 900110, teamMlbId: 900011 }]);
  });
});

describe("transactionAccumulator (S2)", () => {
  const whole = (rows: MlbTransaction[]) => ({
    releases: releasesFrom(rows),
    rehabPairs: [
      ...new Set(
        rows.flatMap((t) =>
          t.personId !== undefined && t.toTeamId !== undefined && rehabIndex(rows).isRehabOnly(t.personId, t.toTeamId)
            ? [`${t.personId}:${t.toTeamId}`]
            : [],
        ),
      ),
    ],
  });
  const fixture: MlbTransaction[] = transactionsFixture.transactions.map((t) => ({
    id: t.id,
    ...(t.person ? { personId: t.person.id } : {}),
    ...(t.toTeam ? { toTeamId: t.toTeam.id } : {}),
    typeCode: t.typeCode,
    description: t.description,
  }));

  test("windows folded one at a time answer what the concatenated rows would", () => {
    const rows = [
      rehab(1, 10, 100),
      rehab(2, 11, 100),
      tx({ id: 3, personId: 12, toTeamId: 100, typeCode: "REL", date: "2026-06-04" }),
      tx({ id: 4, personId: 12, toTeamId: 100, typeCode: "REL", date: "2026-06-09" }),
      tx({ id: 5, personId: 10, toTeamId: 200, typeCode: "SC" }),
    ];
    const acc = transactionAccumulator();
    acc.add(rows.slice(0, 2));
    acc.add(rows.slice(2, 4));
    acc.add(rows.slice(4));
    const got = acc.result();
    const want = whole(rows);
    expect(got.releases).toEqual(want.releases);
    expect([...got.rehabPairs].sort()).toEqual([...want.rehabPairs].sort());
    expect(got.releases).toEqual([{ personId: 12, teamMlbId: 100, date: "2026-06-09" }]);
  });

  test("a rehab assignment in one window and a real move into the team in another is not rehab-only", () => {
    const acc = transactionAccumulator();
    acc.add([rehab(1, 10, 100)]);
    expect(acc.result().rehabPairs).toEqual(["10:100"]);
    acc.add([tx({ id: 2, personId: 10, toTeamId: 100, typeCode: "OPT", description: "optioned" })]);
    expect(acc.result().rehabPairs).toEqual([]);
  });

  test("the release date is the latest across windows, whichever arrives first", () => {
    const later = tx({ id: 1, personId: 10, toTeamId: 100, typeCode: "REL", date: "2026-07-01" });
    const earlier = tx({ id: 2, personId: 10, toTeamId: 100, typeCode: "REL", date: "2026-06-01" });
    for (const order of [[later, earlier], [earlier, later]]) {
      const acc = transactionAccumulator();
      for (const row of order) acc.add([row]);
      expect(acc.result().releases).toEqual([{ personId: 10, teamMlbId: 100, date: "2026-07-01" }]);
    }
  });

  test("the fixture reduces the same split in two", () => {
    const acc = transactionAccumulator();
    acc.add(fixture.slice(0, 4));
    acc.add(fixture.slice(4));
    const want = whole(fixture);
    expect(acc.result().releases).toEqual(want.releases);
    expect([...acc.result().rehabPairs].sort()).toEqual([...want.rehabPairs].sort());
    expect(acc.result().rehabPairs).toContain("900103:900021");
  });
});

describe("planRelease (BC2)", () => {
  test("ends the stint at S when he is on the team's fullSeason S, else S-1", () => {
    const career = [{ teamId: T, fromYear: 2022 }];
    expect(planRelease(career, { teamId: T, season: S, onRosterThisSeason: true })).toEqual([{ index: 0, toYear: 2026 }]);
    expect(planRelease(career, { teamId: T, season: S, onRosterThisSeason: false })).toEqual([{ index: 0, toYear: 2025 }]);
  });

  test("never below fromYear", () => {
    expect(releaseToYear({ fromYear: 2026, season: S, onRosterThisSeason: false })).toBe(2026);
    expect(planRelease([{ teamId: T, fromYear: 2026 }], { teamId: T, season: S, onRosterThisSeason: false })).toEqual([{ index: 0, toYear: 2026 }]);
  });

  test("only an open stint of that team: closed stints, other teams, manager and undated stints are untouched", () => {
    const career = [
      { teamId: T, fromYear: 2020, toYear: 2024 },
      { teamId: OTHER, fromYear: 2022 },
      { teamId: T, fromYear: 2022, role: "manager" as const },
      { teamId: T },
    ];
    expect(planRelease(career, { teamId: T, season: S, onRosterThisSeason: true })).toEqual([]);
  });
});
