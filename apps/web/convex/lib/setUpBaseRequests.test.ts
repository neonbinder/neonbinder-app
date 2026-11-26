/**
 * NEO-681 — the requests a Base's chain makes (`baseRequestsOf`), the one
 * definition the Fetch step's Base lines and the Base check both read.
 */

import { describe, expect, test } from "vitest";
import { baseRequestsOf, MAX_BASE_SL_IDS } from "./setUpBaseRequests";
import { fetchCacheKey } from "./fetchCacheKey";
import { slChecklistCacheKey } from "./slChecklistRequests";
import { bscRequestOfKey } from "../setUpFetch";

type Row = {
  level: string;
  value: string;
  platformData: { bsc?: Record<string, string>; sportlots?: Record<string, string> };
  platformFacets?: { bsc?: Record<string, "variant" | "setName" | "sport" | "year" | "variantName"> };
};

const sport: Row = {
  level: "sport",
  value: "Baseball",
  platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
};
const year: Row = {
  level: "year",
  value: "2024",
  platformData: { bsc: { b0: "2024" }, sportlots: { s0: "2024" } },
};
const set: Row = { level: "setName", value: "Bowman", platformData: { bsc: { b0: "bowman" } } };
const base = (data: Row["platformData"] = { bsc: { b0: "base" } }): Row => ({
  level: "variantType",
  value: "Base",
  platformData: data,
  platformFacets: { bsc: { b0: "variant" } },
});

const NONE = new Set<"bsc" | "sportlots">();

describe("baseRequestsOf", () => {
  test("BSC: the chain's own request, scoped by sport, year, set and variant", () => {
    const out = baseRequestsOf([sport, year, set, base()], NONE);

    expect(out.bsc).toEqual([
      { sport: ["baseball"], year: ["2024"], setName: ["bowman"], variant: ["base"] },
    ]);
    expect(out.bscFilters).toEqual(out.bsc[0]);
    // No SportLots id on the Base or the set: no SportLots walk.
    expect(out.sportlots).toEqual([]);
  });

  test("SportLots: the Base's own set id, when it holds one", () => {
    const out = baseRequestsOf([sport, year, set, base({ bsc: { b0: "base" }, sportlots: { s0: "777" } })], NONE);

    expect(out.sportlots).toEqual(["777"]);
  });

  test("SportLots: several ids walk one each, capped", () => {
    const ids = Object.fromEntries(
      Array.from({ length: MAX_BASE_SL_IDS + 3 }, (_, i) => [`s${i}`, String(100 + i)]),
    );
    const out = baseRequestsOf([sport, year, set, base({ bsc: { b0: "base" }, sportlots: ids })], NONE);

    expect(out.sportlots).toHaveLength(MAX_BASE_SL_IDS);
    expect(out.sportlots[0]).toBe("100");
  });

  test("a paused side makes no request", () => {
    const withSl = base({ bsc: { b0: "base" }, sportlots: { s0: "777" } });

    expect(baseRequestsOf([sport, year, set, withSl], new Set(["sportlots"])).sportlots).toEqual([]);
    expect(baseRequestsOf([sport, year, set, withSl], new Set(["bsc"])).bsc).toEqual([]);
  });

  test("a chain BSC cannot scope has no BSC request", () => {
    const noSet: Row = { level: "setName", value: "Bowman", platformData: {} };

    expect(baseRequestsOf([sport, year, noSet, base()], NONE).bsc).toEqual([]);
  });

  test("a chain with no marketplace ids has nothing to fetch", () => {
    const bare = (level: string): Row => ({ level, value: level, platformData: {} });
    const out = baseRequestsOf([bare("sport"), bare("year"), bare("setName"), { ...bare("variantType"), value: "Base" }], NONE);

    expect(out.bsc).toEqual([]);
    expect(out.sportlots).toEqual([]);
  });
});

describe("the line key reads back as its request", () => {
  test("a BSC key names the filters it was made from", () => {
    const request = { sport: ["baseball"], variantName: ["anime"] };
    const key = fetchCacheKey("bsc", "checklist", "deployment", request)!;

    expect(bscRequestOfKey(key)).toEqual(request);
  });

  test("a key that is not a BSC request reads as none", () => {
    expect(bscRequestOfKey("not json")).toBeNull();
    expect(bscRequestOfKey(JSON.stringify({ request: { sport: "baseball" } }))).toBeNull();
    expect(bscRequestOfKey(JSON.stringify({ request: ["a"] }))).toBeNull();
    // A SportLots key names a set id, not BSC filters.
    expect(bscRequestOfKey(slChecklistCacheKey("11")!)).toBeNull();
  });
});
