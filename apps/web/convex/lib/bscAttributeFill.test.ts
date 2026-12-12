/**
 * NEO-790 - `mergeBscAttributeFill` keeps BSC's unnumbered print run as a raw
 * token when it disagrees with the row's own, the way a disagreeing serial run
 * is kept as `SN<n>`. Fill-empty, never overwrite.
 */

import { describe, expect, test } from "vitest";
import { mergeBscAttributeFill } from "./bscAttributeFill";

describe("mergeBscAttributeFill - an unnumbered print run that disagrees (NEO-790)", () => {
  test("the row's run stands and BSC's different run is kept as a raw PR token", () => {
    const out = mergeBscAttributeFill(
      { attributes: ["RC"], unnumberedPrintRun: 100 },
      { tokens: ["PR5493", "RC"] },
    );
    expect(out.unnumberedPrintRun).toBe(100);
    expect(out.merged).toEqual(["RC", "PR5493"]);
  });

  test("a run that agrees is not kept as a token", () => {
    const out = mergeBscAttributeFill(
      { attributes: ["RC"], unnumberedPrintRun: 5493 },
      { tokens: ["PR5493", "RC"] },
    );
    expect(out.unnumberedPrintRun).toBe(5493);
    expect(out.merged).toEqual(["RC"]);
  });

  test("a row with no run takes BSC's (fill-empty) and keeps no token", () => {
    const out = mergeBscAttributeFill({ attributes: [] }, { tokens: ["PR5493"] });
    expect(out.unnumberedPrintRun).toBe(5493);
    expect(out.merged).toEqual([]);
  });

  test("BSC with no run adds nothing to a row that has one", () => {
    const out = mergeBscAttributeFill(
      { attributes: [], unnumberedPrintRun: 100 },
      { tokens: ["RC"] },
    );
    expect(out.unnumberedPrintRun).toBe(100);
    expect(out.merged).toEqual(["RC"]);
  });

  test("the kept token is not doubled when it is already on the row", () => {
    const out = mergeBscAttributeFill(
      { attributes: ["PR5493"], unnumberedPrintRun: 100 },
      { tokens: ["PR5493"] },
    );
    expect(out.merged).toEqual(["PR5493"]);
  });

  test("of two PR tokens from BSC the last is the run; with a row run that differs from it, that run is kept raw", () => {
    const out = mergeBscAttributeFill(
      { attributes: [], unnumberedPrintRun: 100 },
      { tokens: ["PR200", "PR300"] },
    );
    expect(out.unnumberedPrintRun).toBe(100);
    expect(out.merged).toEqual(["PR200", "PR300"]);
  });
});
