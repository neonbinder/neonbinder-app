/**
 * NEO-771 — `useManagingStintLabel`: what a managing stint is called on a
 * sport, read off the sport row ("Head coach" on football). "Manager" with no
 * sport, while the read is in flight, and for a sport with no label.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useManagingStintLabel } from "./use-sport-value";

const hoisted = vi.hoisted(() => ({
  sports: undefined as unknown[] | undefined,
  args: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    hoisted.args.push(args);
    return args === "skip" ? undefined : hoisted.sports;
  },
}));

const FOOTBALL = "sport-football" as Id<"selectorOptions">;
const BASEBALL = "sport-baseball" as Id<"selectorOptions">;
const SPORTS = [
  { _id: BASEBALL, value: "Baseball" },
  { _id: FOOTBALL, value: "Football", sportConfig: { managingStintLabel: "Head coach" } },
];

beforeEach(() => {
  hoisted.sports = SPORTS;
  hoisted.args = [];
});

describe("useManagingStintLabel", () => {
  it("reads Manager with no sport, and skips the read", () => {
    const { result } = renderHook(() => useManagingStintLabel(undefined));
    expect(result.current).toBe("Manager");
    expect(hoisted.args).toEqual(["skip"]);
  });

  it("reads Manager while the sports read is in flight", () => {
    hoisted.sports = undefined;
    const { result } = renderHook(() => useManagingStintLabel(FOOTBALL));
    expect(result.current).toBe("Manager");
  });

  it("reads Manager for a sport whose row carries no label", () => {
    const { result } = renderHook(() => useManagingStintLabel(BASEBALL));
    expect(result.current).toBe("Manager");
  });

  it("reads the sport row's own label", () => {
    const { result } = renderHook(() => useManagingStintLabel(FOOTBALL));
    expect(result.current).toBe("Head coach");
    expect(hoisted.args).toContainEqual({ level: "sport" });
  });
});
