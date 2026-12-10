import { describe, expect, test } from "vitest";
import {
  MAX_SOURCE_ID_LENGTH,
  PLAYER_SOURCE_SLOTS,
  isEspnAthleteId,
  isGsisId,
  isNflverseCoachKey,
  isNflverseTeamCode,
  isPlayerSourceValue,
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

describe("isPlayerSourceValue", () => {
  test("dispatches to each slot's guard", () => {
    expect(isPlayerSourceValue("gsisId", "00-0033873")).toBe(true);
    expect(isPlayerSourceValue("gsisId", "4431611")).toBe(false);
    expect(isPlayerSourceValue("espnAthleteId", "4431611")).toBe(true);
    expect(isPlayerSourceValue("espnAthleteId", "00-0033873")).toBe(false);
    expect(isPlayerSourceValue("nflverseCoach", "Bill Callahan")).toBe(true);
    expect(isPlayerSourceValue("nflverseCoach", " Bill Callahan")).toBe(false);
  });

  test("the slot list matches the guard's cases", () => {
    expect([...PLAYER_SOURCE_SLOTS].sort()).toEqual(["espnAthleteId", "gsisId", "nflverseCoach"]);
  });
});
