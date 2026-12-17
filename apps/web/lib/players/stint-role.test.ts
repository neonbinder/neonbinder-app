import { describe, expect, it } from "vitest";
import { COACH_STINT_LABEL, hasStintRole, roleField, stintRoleKey } from "./stint-role";

describe("stint role helpers (NEO-858)", () => {
  it("keys a playing stint as player and the others by their role", () => {
    expect(stintRoleKey(undefined)).toBe("player");
    expect(stintRoleKey("manager")).toBe("manager");
    expect(stintRoleKey("coach")).toBe("coach");
  });

  it("writes a role field only when there is a role", () => {
    expect(roleField(undefined)).toEqual({});
    expect(roleField("manager")).toEqual({ role: "manager" });
    expect(roleField("coach")).toEqual({ role: "coach" });
  });

  it("tells a stint with a role from a playing one", () => {
    expect(hasStintRole({})).toBe(false);
    expect(hasStintRole({ role: "coach" })).toBe(true);
    expect(hasStintRole({ role: "manager" })).toBe(true);
  });

  it("labels a coach stint Coach", () => {
    expect(COACH_STINT_LABEL).toBe("Coach");
  });
});
