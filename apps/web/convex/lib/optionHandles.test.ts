import { describe, expect, test } from "vitest";
import { HANDLE_SHAPE, optionHandle } from "./optionHandles";
import { featureValueProblem, fieldApplies, fieldsOff, shortNameProblem } from "./attributeFields";

describe("optionHandle", () => {
  test("h_ plus 12 hex, stable, and different per set, side and id", async () => {
    const a = await optionHandle("set1", "sportlots", "123");
    expect(a).toMatch(HANDLE_SHAPE);
    expect(await optionHandle("set1", "sportlots", "123")).toBe(a);
    expect(await optionHandle("set2", "sportlots", "123")).not.toBe(a);
    expect(await optionHandle("set1", "bsc", "123")).not.toBe(a);
    expect(await optionHandle("set1", "sportlots", "124")).not.toBe(a);
    expect(a).not.toContain("123");
  });
  test("the shape refuses anything else", () => {
    for (const bad of ["", "h_", "h_ABCDEF012345", "h_0123456789abc", "h_0123456789a", "x_0123456789ab", "123"]) {
      expect(HANDLE_SHAPE.test(bad), bad).toBe(false);
    }
  });
});

describe("attribute fields", () => {
  const set = { isSet: true, insertRole: false, parallelCount: 0, parallelsNameThemselves: false };
  const insert = { isSet: false, insertRole: true, parallelCount: 2, parallelsNameThemselves: false };
  const bareInsert = { ...insert, parallelCount: 0 };
  test("which cell applies to which row", () => {
    expect(fieldsOff(set)).toEqual(["parallelTitles", "autographFormat", "feature:defaultPrintRun"]);
    expect(fieldsOff(insert)).toEqual([]);
    expect(fieldApplies(bareInsert, "parallelTitles")).toBe(false);
    expect(fieldApplies({ ...bareInsert, parallelsNameThemselves: true }, "parallelTitles")).toBe(true);
  });
  test("value caps", () => {
    expect(shortNameProblem("x".repeat(80))).toBeNull();
    expect(shortNameProblem("x".repeat(81))).not.toBeNull();
    expect(featureValueProblem("totalCardCount", "0")).toBeNull();
    expect(featureValueProblem("totalCardCount", "99999")).toBeNull();
    expect(featureValueProblem("totalCardCount", "100000")).not.toBeNull();
    expect(featureValueProblem("totalCardCount", "1e3")).not.toBeNull();
    expect(featureValueProblem("vintage", "true")).toBeNull();
    expect(featureValueProblem("vintage", "false")).not.toBeNull();
    expect(featureValueProblem("shortPrint", "")).toBeNull();
    expect(featureValueProblem("nope", "x")).not.toBeNull();
  });
});
