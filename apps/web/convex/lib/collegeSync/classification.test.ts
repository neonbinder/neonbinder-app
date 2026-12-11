/**
 * NEO-772 (C3): the classification rule (D8 step 4, P5) over the C0 fixture's
 * FBS, FCS, Division II and Division III teams.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createsPeople, routeCollegeTeam } from "./classification";

const teams = JSON.parse(
  fs.readFileSync(path.join(__dirname, "__fixtures__", "teams_2025.json"), "utf8"),
) as Array<{ school: string; classification: string }>;
const classOf = (school: string) => teams.find((t) => t.school === school)?.classification;

describe("createsPeople", () => {
  test("only fbs and fcs create, whatever the fixture's schools say", () => {
    expect(createsPeople(classOf("Northern Plinth"))).toBe(true);
    expect(createsPeople(classOf("Lower Brambleton"))).toBe(true);
    expect(createsPeople(classOf("Upper Gadsby"))).toBe(false);
    expect(createsPeople(classOf("Southern Plinth"))).toBe(false);
    expect(createsPeople("ii/iii")).toBe(false);
    expect(createsPeople(undefined)).toBe(false);
  });
});

describe("routeCollegeTeam", () => {
  test("linked FBS or FCS: the full pass", () => {
    expect(routeCollegeTeam("fbs", true)).toBe("full");
    expect(routeCollegeTeam("fcs", true)).toBe("full");
  });
  test("linked Division II or III: extends a player NB holds, creates no one", () => {
    expect(routeCollegeTeam("ii", true)).toBe("extendOnly");
    expect(routeCollegeTeam("iii", true)).toBe("extendOnly");
    expect(routeCollegeTeam("ii/iii", true)).toBe("extendOnly");
  });
  test("unlinked FBS or FCS waits; unlinked anything else is skipped", () => {
    expect(routeCollegeTeam("fbs", false)).toBe("waiting");
    expect(routeCollegeTeam("fcs", false)).toBe("waiting");
    expect(routeCollegeTeam("ii", false)).toBe("skipped");
    expect(routeCollegeTeam("iii", false)).toBe("skipped");
  });
});
