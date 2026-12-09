import { describe, expect, it } from "vitest";
import { deliveryProgress } from "./delivery-progress";

const states = (status: string | undefined, scans: number) => deliveryProgress(status, scans).map((s) => s.state);

describe("deliveryProgress", () => {
  it("always has the four stops, in order", () => {
    expect(deliveryProgress(undefined, 0).map((s) => s.label)).toEqual([
      "Label bought",
      "Postmarked",
      "Moving through USPS",
      "Out for delivery",
    ]);
  });

  it("a bought label with nothing scanned is at the first stop", () => {
    expect(states("pre_transit", 0)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(states(undefined, 0)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(states("something-new", 0)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
  });

  it("one scan is the postmark", () => {
    expect(states("pre_transit", 1)).toEqual(["done", "current", "upcoming", "upcoming"]);
  });

  it("two scans, or an in-transit status, is moving through USPS", () => {
    expect(states("pre_transit", 2)).toEqual(["done", "done", "current", "upcoming"]);
    expect(states("in_transit", 1)).toEqual(["done", "done", "current", "upcoming"]);
    expect(states(" IN_TRANSIT ", 0)).toEqual(["done", "done", "current", "upcoming"]);
    expect(states("available_for_pickup", 3)).toEqual(["done", "done", "current", "upcoming"]);
  });

  it("out for delivery and delivered reach the last stop", () => {
    expect(states("out_for_delivery", 4)).toEqual(["done", "done", "done", "current"]);
    expect(states("delivered", 4)).toEqual(["done", "done", "done", "current"]);
  });

  it("never leaves a gap before a later stop", () => {
    expect(states("out_for_delivery", 0)).toEqual(["done", "done", "done", "current"]);
  });

  it("a problem status keeps the stop its scans reached", () => {
    expect(states("failure", 0)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(states("return_to_sender", 4)).toEqual(["done", "done", "current", "upcoming"]);
  });
});
