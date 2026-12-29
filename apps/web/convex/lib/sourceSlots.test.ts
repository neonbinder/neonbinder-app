import { describe, expect, test } from "vitest";
import {
  MAX_SOURCE_ID_LENGTH,
  PLAYER_SOURCE_SLOTS,
  SOURCE_SLOT_WORDS,
  SYNC_SOURCES,
  SYNC_SOURCE_SEASON_SPAN,
  isCfbdAthleteId,
  isCfbdCoachId,
  isCfbdTeamId,
  isCflPlayerId,
  isCflTeamId,
  isEspnAthleteId,
  isEspnLeagueId,
  isEspnTeamId,
  isGsisId,
  isNflverseCoachKey,
  isNflverseTeamCode,
  isNhlCoachId,
  isNhlFranchiseId,
  isNhlPlayerId,
  isNhlTeamId,
  isNpbPlayerId,
  isNpbTeamCode,
  isPlayerSourceValue,
  playerSlotHoldsMany,
  seasonSpanOfSource,
} from "./sourceSlots";

describe("isGsisId", () => {
  test.each(["00-0033873", "00-0091234", "12-3456789"])("accepts %s", (x) => {
    expect(isGsisId(x)).toBe(true);
  });
  test.each(["", "0-0033873", "00-003387", "00-00338730", "000033873", " 00-0033873", "AB-0033873", 33873, null])(
    "refuses %s",
    (x) => {
      expect(isGsisId(x)).toBe(false);
    },
  );
});

describe("isEspnAthleteId", () => {
  test.each(["4431611", "1", "123456789012"])("accepts %s", (x) => {
    expect(isEspnAthleteId(x)).toBe(true);
  });
  test.each(["4431611.0", "", "0", "04431611", "-4", "1234567890123", 4431611, " 4431611"])(
    "refuses %s",
    (x) => {
      expect(isEspnAthleteId(x)).toBe(false);
    },
  );
});

describe("isNflverseCoachKey", () => {
  test.each(["Bill Callahan", "Mike McCarthy", "A", "x".repeat(MAX_SOURCE_ID_LENGTH)])(
    "accepts %s",
    (x) => {
      expect(isNflverseCoachKey(x)).toBe(true);
    },
  );
  test.each([
    " Bill Callahan",
    "Bill Callahan ",
    "",
    "x".repeat(MAX_SOURCE_ID_LENGTH + 1),
    "Bill\tCallahan",
    "Bill\u0085Callahan",
    42,
  ])("refuses %j", (x) => {
    expect(isNflverseCoachKey(x)).toBe(false);
  });
});

describe("isNflverseTeamCode", () => {
  test.each(["LA", "LAC", "JAX", "WAS", "CHI"])("accepts %s", (x) => {
    expect(isNflverseTeamCode(x)).toBe(true);
  });
  test.each(["chi", "C", "CHIEF", "", "CH1", " CHI"])("refuses %j", (x) => {
    expect(isNflverseTeamCode(x)).toBe(false);
  });
});

describe("isCfbdAthleteId (NEO-772: ESPN's shape)", () => {
  test.each(["4431611", "1", "123456789012"])("accepts %s", (x) => {
    expect(isCfbdAthleteId(x)).toBe(true);
  });
  test.each(["4431611.0", "", "0", "04431611", "-4", "1234567890123", 4431611, " 4431611"])(
    "refuses %j",
    (x) => {
      expect(isCfbdAthleteId(x)).toBe(false);
    },
  );
});

describe("isCfbdCoachId (NEO-772: positive safe-integer text)", () => {
  test.each(["1", "4528", String(Number.MAX_SAFE_INTEGER)])("accepts %s", (x) => {
    expect(isCfbdCoachId(x)).toBe(true);
  });
  test.each([
    "",
    "0",
    "04528",
    "-1",
    "4528.0",
    "1e3",
    " 4528",
    "4528 ",
    String(Number.MAX_SAFE_INTEGER + 1),
    "99999999999999999999",
    4528,
    null,
  ])("refuses %j", (x) => {
    expect(isCfbdCoachId(x)).toBe(false);
  });
});

describe("isCfbdTeamId (NEO-772: a number, like mlbamId)", () => {
  test.each([1, 333, 2654, Number.MAX_SAFE_INTEGER])("accepts %s", (x) => {
    expect(isCfbdTeamId(x)).toBe(true);
  });
  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "333", null])(
    "refuses %j",
    (x) => {
      expect(isCfbdTeamId(x)).toBe(false);
    },
  );
});

describe("isNpbPlayerId (NEO-827: eight digits of text, a leading zero stays)", () => {
  test.each(["12345678", "01234567", "00000001", "99999999"])("accepts %s", (x) => {
    expect(isNpbPlayerId(x)).toBe(true);
  });
  test.each(["", "1234567", "123456789", " 12345678", "12345678 ", "1234567a", "１２３４５６７８", "12345678\n", 12345678, null])(
    "refuses %j",
    (x) => {
      expect(isNpbPlayerId(x)).toBe(false);
    },
  );
});

describe("isNpbTeamCode (NEO-827: seven digits of text, never a number)", () => {
  test.each(["1947001", "1954001", "0000001", "9999999"])("accepts %s", (x) => {
    expect(isNpbTeamCode(x)).toBe(true);
  });
  test.each(["", "194700", "19470011", " 1947001", "1947001 ", "194700a", "1947001\n", 1947001, null])(
    "refuses %j",
    (x) => {
      expect(isNpbTeamCode(x)).toBe(false);
    },
  );
});

describe("isEspnLeagueId / isEspnTeamId (NEO-834: ESPN basketball ids, canonical text)", () => {
  test.each(["1", "91", "9100001", "132052"])("accepts %s", (x) => {
    expect(isEspnLeagueId(x)).toBe(true);
    expect(isEspnTeamId(x)).toBe(true);
  });
  test.each(["", "0", "03", "3.0", "-3", "1234567890123", 3, null, " 3"])("refuses %s", (x) => {
    expect(isEspnLeagueId(x)).toBe(false);
    expect(isEspnTeamId(x)).toBe(false);
  });
});

describe("the NHL id guards (NEO-907: text, never a number)", () => {
  test("a player id is 8 and six digits", () => {
    expect(isNhlPlayerId("8999001")).toBe(true);
    for (const bad of ["899900", "89990011", "7999001", "08999001", "8999001 ", "../x", 8999001, null]) {
      expect(isNhlPlayerId(bad)).toBe(false);
    }
  });

  test("coach, team and franchise ids are plain digits with no leading zero", () => {
    expect(isNhlCoachId("901")).toBe(true);
    for (const bad of ["", "0", "0901", "9?x=1", "1234567", 901, null]) expect(isNhlCoachId(bad)).toBe(false);
    expect(isNhlTeamId("68")).toBe(true);
    expect(isNhlFranchiseId("33")).toBe(true);
    for (const bad of ["", "0", "068", "1000", " 68", 68, null]) {
      expect(isNhlTeamId(bad)).toBe(false);
      expect(isNhlFranchiseId(bad)).toBe(false);
    }
  });
});

describe("isPlayerSourceValue", () => {
  test("dispatches to each slot's guard", () => {
    expect(isPlayerSourceValue("gsisId", "00-0033873")).toBe(true);
    expect(isPlayerSourceValue("gsisId", "4431611")).toBe(false);
    expect(isPlayerSourceValue("espnAthleteId", "4431611")).toBe(true);
    expect(isPlayerSourceValue("espnAthleteId", "00-0033873")).toBe(false);
    expect(isPlayerSourceValue("nflverseCoach", "Bill Callahan")).toBe(true);
    expect(isPlayerSourceValue("nflverseCoach", " Bill Callahan")).toBe(false);
    expect(isPlayerSourceValue("cfbdAthleteId", "4431611")).toBe(true);
    expect(isPlayerSourceValue("cfbdAthleteId", "4431611.0")).toBe(false);
    expect(isPlayerSourceValue("cfbdCoachId", "4528")).toBe(true);
    expect(isPlayerSourceValue("cfbdCoachId", "Bill Callahan")).toBe(false);
    expect(isPlayerSourceValue("npbPlayerId", "12345678")).toBe(true);
    expect(isPlayerSourceValue("npbPlayerId", "1234567")).toBe(false);
    expect(isPlayerSourceValue("npbPlayerId", "Quill Ferrent")).toBe(false);
    for (const slot of [
      "espnNbaAthleteId",
      "espnWnbaAthleteId",
      "espnNbaCoachId",
      "espnWnbaCoachId",
      "espnMcbbAthleteId",
      "espnWcbbAthleteId",
      "espnMcbbCoachId",
      "espnWcbbCoachId",
    ] as const) {
      expect(isPlayerSourceValue(slot, "9100001")).toBe(true);
      expect(isPlayerSourceValue(slot, "91")).toBe(true);
      expect(isPlayerSourceValue(slot, "9100001.0")).toBe(false);
      expect(isPlayerSourceValue(slot, "09100001")).toBe(false);
      expect(isPlayerSourceValue(slot, "00-0033873")).toBe(false);
      expect(isPlayerSourceValue(slot, 9100001)).toBe(false);
    }
    expect(isPlayerSourceValue("nhlPlayerId", "8999001")).toBe(true);
    expect(isPlayerSourceValue("nhlPlayerId", "901")).toBe(false);
    expect(isPlayerSourceValue("nhlCoachId", "901")).toBe(true);
    expect(isPlayerSourceValue("nhlCoachId", "8999001")).toBe(false);
    for (const slot of ["espnSoccerAthleteId", "espnWomensSoccerAthleteId"] as const) {
      expect(isPlayerSourceValue(slot, "9100001")).toBe(true);
      expect(isPlayerSourceValue(slot, "91")).toBe(true);
      for (const bad of ["0", "09100001", "9100001.0", " 91", "", 9100001]) {
        expect(isPlayerSourceValue(slot, bad)).toBe(false);
      }
    }
  });

  test("the slot list matches the guard's cases", () => {
    expect([...PLAYER_SOURCE_SLOTS].sort()).toEqual([
      "cfbdAthleteId",
      "cfbdCoachId",
      "cflPlayerId",
      "espnAthleteId",
      "espnMcbbAthleteId",
      "espnMcbbCoachId",
      "espnNbaAthleteId",
      "espnNbaCoachId",
      "espnSoccerAthleteId",
      "espnWcbbAthleteId",
      "espnWcbbCoachId",
      "espnWnbaAthleteId",
      "espnWnbaCoachId",
      "espnWomensSoccerAthleteId",
      "gsisId",
      "nflverseCoach",
      "nhlCoachId",
      "nhlPlayerId",
      "npbPlayerId",
    ]);
  });

  test("NEO-772: every slot has operator words", () => {
    expect(SOURCE_SLOT_WORDS.cfbdAthleteId).toBe("college player id");
    expect(SOURCE_SLOT_WORDS.cfbdCoachId).toBe("college coach link");
    expect(SOURCE_SLOT_WORDS.npbPlayerId).toBe("NPB player id");
    expect(SOURCE_SLOT_WORDS.espnNbaAthleteId).toBe("NBA player id");
    expect(SOURCE_SLOT_WORDS.espnWnbaAthleteId).toBe("WNBA player id");
    expect(SOURCE_SLOT_WORDS.espnNbaCoachId).toBe("NBA coach link");
    expect(SOURCE_SLOT_WORDS.espnWnbaCoachId).toBe("WNBA coach link");
    expect(SOURCE_SLOT_WORDS.espnMcbbAthleteId).toBe("men's college basketball player id");
    expect(SOURCE_SLOT_WORDS.espnWcbbAthleteId).toBe("women's college basketball player id");
    expect(SOURCE_SLOT_WORDS.espnMcbbCoachId).toBe("men's college basketball coach link");
    expect(SOURCE_SLOT_WORDS.espnWcbbCoachId).toBe("women's college basketball coach link");
    expect(SOURCE_SLOT_WORDS.nhlPlayerId).toBe("NHL player id");
    expect(SOURCE_SLOT_WORDS.nhlCoachId).toBe("NHL coach link");
    expect(SOURCE_SLOT_WORDS.espnSoccerAthleteId).toBe("men's soccer player id");
    expect(SOURCE_SLOT_WORDS.espnWomensSoccerAthleteId).toBe("women's soccer player id");
    expect(SOURCE_SLOT_WORDS.cflPlayerId).toBe("CFL player id");
    expect(Object.keys(SOURCE_SLOT_WORDS).sort()).toEqual([...PLAYER_SOURCE_SLOTS].sort());
  });
});

describe("NEO-1033: cfl.ca ids", () => {
  test("a player id is one to eight plain digits with no leading zero, as text", () => {
    for (const ok of ["1", "4021", "990042", "99000001"]) {
      expect(isCflPlayerId(ok)).toBe(true);
      expect(isPlayerSourceValue("cflPlayerId", ok)).toBe(true);
    }
    for (const bad of ["", "0", "0990042", "-1000", "990000011", "990042.0", " 990042", "18a", 990042]) {
      expect(isCflPlayerId(bad)).toBe(false);
      expect(isPlayerSourceValue("cflPlayerId", bad)).toBe(false);
    }
  });

  test("a team id is one to six plain digits with no leading zero, as text", () => {
    for (const ok of ["1", "7", "20", "990001"]) expect(isCflTeamId(ok)).toBe(true);
    for (const bad of ["", "0", "07", "-1", "9900011", "7.0", " 7", 7]) expect(isCflTeamId(bad)).toBe(false);
  });

  test("the source's season is the one its label says", () => {
    expect(seasonSpanOfSource("cfl")).toBe(0);
  });
});

describe("playerSlotHoldsMany", () => {
  test("NEO-822/835: exactly the college athlete slots hold many; every coach slot holds one", () => {
    expect(PLAYER_SOURCE_SLOTS.filter(playerSlotHoldsMany)).toEqual([
      "cfbdAthleteId",
      "espnMcbbAthleteId",
      "espnWcbbAthleteId",
    ]);
  });
});

describe("SYNC_SOURCES", () => {
  test("NEO-772: cfbd joins nflverse; NEO-827: npb joins them; NEO-834: the three basketball keys; NEO-835: the three college ones; NEO-907: nhl; NEO-956: espnSoccer; NEO-1033: cfl", () => {
    expect([...SYNC_SOURCES]).toEqual([
      "nflverse",
      "cfbd",
      "npb",
      "hoopr",
      "wehoop",
      "espnBasketball",
      "hooprCollege",
      "wehoopCollege",
      "espnCollegeBasketball",
      "nhl",
      "espnSoccer",
      "cfl",
    ]);
  });

  test("NEO-835: the season span is 1 for exactly the three college basketball keys, and 0 for MLB (no source)", () => {
    expect(Object.keys(SYNC_SOURCE_SEASON_SPAN).sort()).toEqual([...SYNC_SOURCES].sort());
    expect(SYNC_SOURCES.filter((s) => seasonSpanOfSource(s) === 1)).toEqual([
      "hooprCollege",
      "wehoopCollege",
      "espnCollegeBasketball",
    ]);
    expect(SYNC_SOURCES.filter((s) => seasonSpanOfSource(s) === 0)).toHaveLength(SYNC_SOURCES.length - 3);
    expect(seasonSpanOfSource(undefined)).toBe(0);
  });
});
