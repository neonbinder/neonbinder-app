/**
 * NEO-871 - `takeTrailingStaffCodes`: the staff role codes a minor-league staff
 * card prints after the name come off before the name is split into people.
 */
import { describe, expect, it } from "vitest";
import { takeTrailingStaffCodes } from "./staff-code-tokens";

const taken = (name: string) => takeTrailingStaffCodes(name);

describe("takeTrailingStaffCodes", () => {
  it.each([
    ["Brett Kennedy PC", "Brett Kennedy", ["PC"]],
    ["Jacoby Dale HC / TA", "Jacoby Dale", ["HC", "TA"]],
    ["Caitlin Haworth MP / N", "Caitlin Haworth", ["MP", "N"]],
    ["Mar-Kun / Rine-Chan / Zu-Chan MAS", "Mar-Kun / Rine-Chan / Zu-Chan", ["MAS"]],
    ["Jose Caceres / Brett Kennedy PC", "Jose Caceres / Brett Kennedy", ["PC"]],
    ["Brian Pozos CO", "Brian Pozos", ["CO"]],
    ["Brian Pozos HC / CO", "Brian Pozos", ["HC", "CO"]],
    ["Smith HC, TA", "Smith", ["HC", "TA"]],
    ["Smith HC,TA", "Smith", ["HC", "TA"]],
    ["Smith  HC  /  TA  ", "Smith", ["HC", "TA"]],
    ["Smith/HC", "Smith", ["HC"]],
    ["Smith / HC", "Smith", ["HC"]],
    ["Smith SAGM / SCO / ACO / INH / GA / KYU / GM / CM / BC / AT / SC", "Smith", [
      "SAGM", "SCO", "ACO", "INH", "GA", "KYU", "GM", "CM", "BC", "AT", "SC",
    ]],
    // Only the codes at the end come off; MGR is not a code.
    ["Lena Valenzuela MGR / SAGM", "Lena Valenzuela MGR", ["SAGM"]],
  ])("%j -> %j, taking %j", (input, name, codes) => {
    expect(taken(input)).toEqual({ name, codes });
  });

  it("takes each code once, in the order printed", () => {
    expect(taken("Smith HC / HC / TA")).toEqual({ name: "Smith", codes: ["HC", "TA"] });
  });

  it.each([
    ["Mike Trout"],
    // "N" alone is never a code.
    ["Pat N"],
    ["Pat Smith N"],
    ["Smith HC N N"],
    // Codes in the middle or at the start stay.
    ["HC Smith"],
    ["Pat HC Smith"],
    ["MAS Smith Jones"],
    // Capitals only, whole tokens.
    ["Pat Mas"],
    ["Pat Ga"],
    ["Pat hc"],
    ["Pat Smith Hc"],
    ["Pat SmithHC"],
    ["Pat HCS"],
    ["Pat HC-TA"],
    // Not codes.
    ["Pat Smith MGR"],
    ["Pat Smith TC"],
    ["Pat Smith LL"],
    // A value that is only codes has no name for them to follow.
    ["HC"],
    ["HC / TA"],
    ["MP / N"],
    ["N"],
    [" HC "],
    [""],
  ])("leaves %j untouched", (input) => {
    expect(taken(input)).toEqual({ name: input, codes: [] });
  });

  it("does not take an N that follows a non-code, even beside a real run", () => {
    expect(taken("Smith N HC / TA")).toEqual({ name: "Smith N", codes: ["HC", "TA"] });
  });

  it("takes an N after each code it follows", () => {
    expect(taken("Smith HC / N / MP / N")).toEqual({ name: "Smith", codes: ["HC", "N", "MP"] });
  });

  it("leaves a team's name alone", () => {
    for (const team of ["Kansas City Royals", "Dallas Stars", "Sacramento Kings", "Mets"]) {
      expect(taken(team)).toEqual({ name: team, codes: [] });
    }
  });

  it("stays fast on a huge input", () => {
    const run = `Smith${" HC /".repeat(200_000)}`;
    const noRun = `${"a ".repeat(500_000)}HC`;
    const longToken = `${"HC".repeat(500_000)}`;
    const commas = `Smith${" , ".repeat(300_000)}HC`;
    const start = Date.now();
    expect(taken(run).name).toBe("Smith");
    expect(taken(noRun).codes).toEqual(["HC"]);
    expect(taken(longToken)).toEqual({ name: longToken, codes: [] });
    expect(taken(commas)).toEqual({ name: `Smith`, codes: ["HC"] });
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
