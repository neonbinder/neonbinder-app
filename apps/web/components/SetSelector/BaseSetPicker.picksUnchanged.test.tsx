/**
 * NEO-708 — `picksUnchanged`: the one comparison behind the wizard footer's
 * "Next" and the no-write close. True only when something is picked and every
 * picked side is what the Base already holds.
 */

import { describe, expect, it } from "vitest";

import { picksUnchanged } from "./BaseSetPicker";

const sl = (platformValue: string) => ({ value: `SL ${platformValue}`, platformValue });
const bsc = (platformValue: string) => ({ value: `BSC ${platformValue}`, platformValue });

describe("picksUnchanged", () => {
  it("is false when nothing is picked, even against a fully mapped Base", () => {
    expect(picksUnchanged({}, { slId: "a", bscId: "b" }, ["k"])).toBe(false);
    expect(picksUnchanged({ checklistSectionKeys: [] }, { slId: "a" }, [])).toBe(false);
  });

  it("is true when the SportLots pick is the held id and the BSC side is not picked", () => {
    expect(picksUnchanged({ sl: sl("a") }, { slId: "a", bscId: "other" }, undefined)).toBe(true);
  });

  it("ignores the SportLots side when only BSC is picked", () => {
    expect(picksUnchanged({ bsc: bsc("b") }, { slId: "other", bscId: "b" }, undefined)).toBe(true);
  });

  it("is false when a picked side has no held id", () => {
    expect(picksUnchanged({ sl: sl("a") }, {}, undefined)).toBe(false);
    expect(picksUnchanged({ sl: sl("a") }, undefined, undefined)).toBe(false);
  });

  it("is false when the SportLots pick differs from the held id", () => {
    expect(picksUnchanged({ sl: sl("a2") }, { slId: "a" }, undefined)).toBe(false);
  });

  it("is true when the BSC pick equals the held BSC id", () => {
    expect(picksUnchanged({ bsc: bsc("b") }, { bscId: "b" }, undefined)).toBe(true);
  });

  it("is false when the BSC pick is made but no BSC id is held", () => {
    expect(picksUnchanged({ bsc: bsc("b") }, { slId: "a", bscId: undefined }, undefined)).toBe(false);
  });

  it("is false when the BSC pick differs while the SportLots pick matches", () => {
    expect(
      picksUnchanged({ sl: sl("a"), bsc: bsc("b2") }, { slId: "a", bscId: "b" }, undefined),
    ).toBe(false);
  });

  it("treats the same checklist keys in a different order as unchanged", () => {
    expect(
      picksUnchanged({ checklistSectionKeys: ["b", "a"] }, undefined, ["a", "b"]),
    ).toBe(true);
  });

  it("is false when the checklist key set differs (extra, missing or swapped)", () => {
    expect(picksUnchanged({ checklistSectionKeys: ["a", "b"] }, undefined, ["a"])).toBe(false);
    expect(picksUnchanged({ checklistSectionKeys: ["a"] }, undefined, ["a", "b"])).toBe(false);
    expect(picksUnchanged({ checklistSectionKeys: ["a", "c"] }, undefined, ["a", "b"])).toBe(false);
  });

  it("ignores checklist keys when the list was never shown (linkedKeys undefined)", () => {
    expect(
      picksUnchanged({ sl: sl("a"), checklistSectionKeys: ["x"] }, { slId: "a" }, undefined),
    ).toBe(true);
  });

  it("is false when a marketplace pick matches but the checklist keys changed", () => {
    expect(
      picksUnchanged({ sl: sl("a"), checklistSectionKeys: ["x"] }, { slId: "a" }, ["y"]),
    ).toBe(false);
  });

  it("clearing every linked section with no marketplace pick is false (nothing picked)", () => {
    expect(picksUnchanged({ checklistSectionKeys: [] }, undefined, [])).toBe(false);
  });
});
