/**
 * NEO-676, invariant 4: an MLB id is linkage, never something user-facing reads.
 *
 * No component, route, hook or browser-side helper may mention `mlbamId`. The
 * id lives in Convex rows and in the loader that writes it; the one place a
 * client could see it is a whole-document reader, and nothing in the client
 * ever names it.
 *
 * NEO-771: the same holds for every outside-source id slot (gsis, ESPN athlete,
 * nflverse coach and team) and the `playerSourceIds` table that holds them.
 * NEO-772: and the CFBD athlete, coach and team ids.
 * NEO-835: and ESPN's college basketball athlete, coach and team ids.
 * NEO-907: and the NHL's player, coach and team ids.
 * NEO-956: and ESPN's soccer player and team ids.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { scanForMlbam, type PinFs } from "./lib/mlbamClientPin";

const APP_ROOT = resolve(__dirname, "..");
const CLIENT_DIRS = ["components", "app", "src", "lib"];

const realFs: PinFs = {
  readdir: (dir) => readdirSync(dir),
  isDirectory: (path) => statSync(path).isDirectory(),
  readFile: (path) => readFileSync(path, "utf8"),
  join,
};

/** An in-memory tree: a path maps to its content; directories are the prefixes. */
function fakeFs(files: Record<string, string>): PinFs {
  const paths = Object.keys(files);
  return {
    readdir: (dir) => {
      const prefix = dir === "" ? "" : `${dir}/`;
      return [
        ...new Set(
          paths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]),
        ),
      ];
    },
    isDirectory: (path) => paths.some((p) => p.startsWith(`${path}/`)),
    readFile: (path) => files[path],
    join: (dir, name) => (dir === "" ? name : `${dir}/${name}`),
  };
}

describe("NEO-676 invariant 4: no client code reads mlbamId", () => {
  test("components/, app/, src/ and the non-convex lib/ never name it", () => {
    const { scanned, hits } = scanForMlbam(
      realFs,
      CLIENT_DIRS.map((d) => join(APP_ROOT, d)),
    );
    // The pin means something only if it scanned the client.
    expect(scanned).toBeGreaterThan(100);
    expect(hits.map((f) => f.slice(APP_ROOT.length + 1))).toEqual([]);
  });

  test("the walk flags a planted file that names it, in any case", () => {
    const fs = fakeFs({
      "components/Card.tsx": "export const a = 1;",
      "components/deep/Row.tsx": "const id = row.externalIds?.mlbamId;",
      "src/hooks/use-thing.ts": "const x = player.MLBAMid;",
      "src/notes.md": "mlbamId in a markdown file is not source",
      "components/node_modules/pkg/index.js": "mlbamId",
    });
    const { scanned, hits } = scanForMlbam(fs, ["components", "src"]);
    expect(scanned).toBe(3);
    expect(hits.sort()).toEqual(["components/deep/Row.tsx", "src/hooks/use-thing.ts"]);
  });

  test.each([
    ["gsisId", "const g = ids.gsisId;"],
    ["espnAthleteId", "const e = ids.ESPNATHLETEID;"],
    ["nflverseCoach", "slot === 'nflverseCoach'"],
    ["nflverseTeam", "team.externalIds?.nflverseTeam"],
    ["playerSourceIds", "api.lib.playerSourceIds"],
    ["cfbdAthleteId", "const c = ids.cfbdAthleteId;"],
    ["cfbdCoachId", "slot === 'CFBDCOACHID'"],
    ["cfbdTeamId", "team.externalIds?.cfbdTeamId"],
    ["npbPlayerId", "slot === 'NPBPLAYERID'"],
    ["npbTeamCode", "team.externalIds?.npbTeamCode"],
    ["espnNbaAthleteId", "const n = ids.espnNbaAthleteId;"],
    ["espnWnbaAthleteId", "slot === 'ESPNWNBAATHLETEID'"],
    ["espnNbaCoachId", "const c = ids.espnNbaCoachId;"],
    ["espnWnbaCoachId", "slot === 'espnWnbaCoachId'"],
    ["espnNbaTeamId", "team.externalIds?.espnNbaTeamId"],
    ["espnWnbaTeamId", "team.externalIds?.espnWnbaTeamId"],
    ["espnMcbbAthleteId", "const m = ids.espnMcbbAthleteId;"],
    ["espnWcbbAthleteId", "slot === 'ESPNWCBBATHLETEID'"],
    ["espnMcbbCoachId", "const c = ids.espnMcbbCoachId;"],
    ["espnWcbbCoachId", "slot === 'espnWcbbCoachId'"],
    ["espnCollegeBasketballTeamId", "team.externalIds?.espnCollegeBasketballTeamId"],
    ["nhlPlayerId", "const n = ids.nhlPlayerId;"],
    ["nhlCoachId", "slot === 'NHLCOACHID'"],
    ["nhlTeamId", "team.externalIds?.nhlTeamId"],
    ["espnSoccerAthleteId", "const s = ids.espnSoccerAthleteId;"],
    ["espnWomensSoccerAthleteId", "slot === 'ESPNWOMENSSOCCERATHLETEID'"],
    ["espnSoccerTeamId", "team.externalIds?.espnSoccerTeamId"],
    ["cflPlayerId", "const f = ids.cflPlayerId;"],
    ["cflTeamId", "team.externalIds?.cflTeamId"],
  ])("NEO-771/772/827/834/835/907/956/1033: the walk flags a planted file naming %s", (_name, content) => {
    const fs = fakeFs({
      "components/Clean.tsx": "export const credit = 'Data: nflverse, CollegeFootballData.com'; const label = 'CFBD:'; const labels = ['hoopR:', 'wehoop:', 'ESPN:']; const keys = ['hooprCollege', 'wehoopCollege', 'espnCollegeBasketball', 'nhl']; const hockey = 'NHL:'; const north = ['cfl', 'CFL:', 'cflRosters'];",
      "app/route/page.tsx": content,
    });
    const { scanned, hits } = scanForMlbam(fs, ["components", "app"]);
    expect(scanned).toBe(2);
    expect(hits).toEqual(["app/route/page.tsx"]);
  });

  test("the walk reports nothing on a clean tree", () => {
    const fs = fakeFs({ "components/Card.tsx": "export const a = 1;" });
    expect(scanForMlbam(fs, ["components"])).toEqual({ scanned: 1, hits: [] });
  });
});
