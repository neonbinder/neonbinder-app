import { describe, expect, it } from "vitest";
import { teamTextColor } from "./team-text-color";

const DARK = "#0f172a";

describe("teamTextColor", () => {
  it("prefers the primary colour when it is readable", () => {
    expect(teamTextColor({ primary: "#ffd100", secondary: "#ffffff" }, DARK)).toBe("#ffd100");
  });

  it("falls back to the secondary when the primary is too dark", () => {
    expect(teamTextColor({ primary: "#132448", secondary: "#c4ced4" }, DARK)).toBe("#c4ced4");
  });

  it("returns null when neither colour clears the floor, or none is given", () => {
    expect(teamTextColor({ primary: "#132448", secondary: "#0a0a0a" }, DARK)).toBeNull();
    expect(teamTextColor(undefined, DARK)).toBeNull();
    expect(teamTextColor({ primary: "not a colour" }, DARK)).toBeNull();
  });

  it("measures a short or unhashed value in the form it emits", () => {
    expect(teamTextColor({ primary: "FFF" }, DARK)).toBe("#ffffff");
  });
});
