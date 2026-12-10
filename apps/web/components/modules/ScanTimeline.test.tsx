/** NEO-764 — the shared scan timeline: shows what it is given, never reorders the caller's array. */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, within } from "@testing-library/react";
import { formatScanTime } from "@/lib/shipping/tracking-status";
import ScanTimeline, { sortScansOldestFirst } from "./ScanTimeline";

afterEach(cleanup);

const SCANS = [
  { at: Date.UTC(2026, 8, 1, 15, 0), message: "Origin Processing Cancellation of Postage", city: "MADISON", state: "WI" },
  { at: Date.UTC(2026, 8, 2, 15, 0), message: "Departed USPS Regional Facility", city: "MINNEAPOLIS", state: "MN" },
  { at: Date.UTC(2026, 8, 4, 15, 0), message: "Delivery", city: "OLYMPIA", state: "WA" },
];

describe("ScanTimeline", () => {
  it("renders frozen scans in the order given, leaving the input as it was", () => {
    const frozen = Object.freeze(SCANS.map((scan) => Object.freeze({ ...scan })));
    const before = frozen.map((scan) => scan.at);
    const { getByRole } = render(<ScanTimeline scans={frozen} label="USPS scans" />);
    const items = within(getByRole("list", { name: "USPS scans" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining("MADISON, WI"),
      expect.stringContaining("MINNEAPOLIS, MN"),
      expect.stringContaining("OLYMPIA, WA"),
    ]);
    expect(frozen.map((scan) => scan.at)).toEqual(before);
  });

  it("sorts a copy: a frozen array reversed comes back oldest first, and is not touched", () => {
    const frozen = Object.freeze([...SCANS].reverse());
    const sorted = sortScansOldestFirst(frozen);
    expect(sorted.map((scan) => scan.at)).toEqual(SCANS.map((scan) => scan.at));
    expect(frozen[0].city).toBe("OLYMPIA");
  });

  it("shows each time as a medium date and short time", () => {
    const { container } = render(<ScanTimeline scans={SCANS} label="USPS scans" />);
    const first = container.querySelector("time");
    expect(first?.textContent).toBe(formatScanTime(SCANS[0].at));
    expect(first?.getAttribute("dateTime")).toBe(new Date(SCANS[0].at).toISOString());
  });

  it("sets the time on its own line above the message and town, with room between rows", () => {
    const { container, getByRole } = render(<ScanTimeline scans={SCANS} label="USPS scans" />);
    expect(getByRole("list", { name: "USPS scans" }).className).toContain("space-y-3");
    const time = container.querySelector("time");
    expect(time?.className).toContain("block");
    expect(time?.className).toContain("text-xs");
    expect(time?.className).toContain("text-ink-3");
    const items = within(getByRole("list", { name: "USPS scans" })).getAllByRole("listitem");
    expect(items[2].textContent).toBe(`${formatScanTime(SCANS[2].at)}, Delivery · , OLYMPIA, WA`);
  });
});
