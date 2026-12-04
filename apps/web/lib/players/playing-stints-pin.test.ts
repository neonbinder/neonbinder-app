/**
 * NEO-678 — the pin that keeps a managing stint out of every playing rule.
 *
 * `players.teamYears` holds playing stints and managing stints
 * (`role: "manager"`, NEO-676). Roughly twenty readers treat every entry as a
 * playing stint (card team fill, career span, card-year name matching,
 * coverage, the smart binder's "played for", the spine label's default team,
 * candidate descriptions). Each of them reads `playingStints(...)` from
 * `lib/players/team-tenure.ts`, so a manager stint cannot change a rule result.
 *
 * ## What this test does
 *
 * It scans every non-test source file under `convex/`, `lib/`, `app/`,
 * `components/` and `src/` for a read of the field (`.teamYears` or
 * `["teamYears"]`; writes such as `patch.teamYears = ...` are skipped). A read
 * passes when its line calls `playingStints(`. Any other read must be listed in
 * `CLASSIFIED` below with its kind and the reason it is allowed to see manager
 * stints, and the count must match exactly, so a stale entry fails too.
 *
 * A NEW read of `teamYears` therefore fails here until its author decides:
 *
 *  - RULE: it decides something about a card, name or team from the career.
 *    Wrap it in `playingStints(...)`. (Not an allowlist entry.)
 *  - INTEGRITY: it must see every stint (an editor's round trip, a writer, the
 *    sport-removal guard, split, undo, the sync). Add a line to `CLASSIFIED`.
 *  - DISPLAY: it lists the career for a person and labels manager stints. Add
 *    a line to `CLASSIFIED`.
 *  - FILTERED INSIDE: the line hands the array whole to a function that calls
 *    `playingStints` itself. Add a line, and the function is checked below.
 *
 * Limits: this is a text scan. It does not see a read through a destructured
 * `teamYears` or a stint array passed around under another name; the unit
 * tests beside each rule (`playing-stints.rules.test.ts`,
 * `convex/playingStintsRules.test.ts`) cover the behaviour, this covers the
 * places a read can hide.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../..");
const SCAN_ROOTS = ["convex", "lib", "app", "components", "src"];
const SKIP_DIRS = new Set(["node_modules", "_generated", "playwright"]);

type Kind = "integrity" | "display" | "filtered-inside" | "filtered-upstream";

type Classified = {
  file: string;
  /** The code line, trimmed, comments stripped. */
  line: string;
  count: number;
  kind: Kind;
  why: string;
};

const CLASSIFIED: ReadonlyArray<Classified> = [
  // ── convex/players.ts: filtered inside the callee ───────────────────────
  {
    file: "convex/players.ts",
    line: "await careerLineFor(ctx, player.teamYears, currentYear, teamNameById),",
    count: 1,
    kind: "filtered-inside",
    why: "careerLineFor -> rankCareerTeams (lib/players/player-description.ts) filters",
  },
  {
    file: "convex/players.ts",
    line: "row.teamYears,",
    count: 1,
    kind: "filtered-inside",
    why: "same careerLineFor call, from the near-match candidate map",
  },
  {
    file: "convex/players.ts",
    line: "teamYears: row.teamYears,",
    count: 1,
    kind: "filtered-inside",
    why: "carried into the near-match candidate map, read at the careerLineFor call",
  },
  {
    file: "convex/players.ts",
    line: "teamYears: hit.teamYears,",
    count: 1,
    kind: "filtered-inside",
    why: "carried into the near-match candidate map, read at the careerLineFor call",
  },
  // ── convex/players.ts: integrity ────────────────────────────────────────
  {
    file: "convex/players.ts",
    line: "if (args.teamYears !== undefined) {",
    count: 2,
    kind: "integrity",
    why: "incoming args of the two career writers, not a stored read",
  },
  {
    file: "convex/players.ts",
    line: "const incomingTeams = new Set<string>(args.teamYears.map((s) => s.teamId));",
    count: 1,
    kind: "integrity",
    why: "incoming args of the re-enrich writer",
  },
  {
    file: "convex/players.ts",
    line: "const keptUndated = (existing.teamYears ?? []).filter(",
    count: 1,
    kind: "integrity",
    why: "the re-enrich writer must keep every manager stint (NEO-676)",
  },
  {
    file: "convex/players.ts",
    line: "if (args.teamYears.length > MAX_PLAYER_TEAM_YEARS) {",
    count: 1,
    kind: "integrity",
    why: "operator editor: the career cap counts every stint",
  },
  {
    file: "convex/players.ts",
    line: "`A player has ${args.teamYears.length} career stints; the limit is ${MAX_PLAYER_TEAM_YEARS}.`,",
    count: 1,
    kind: "integrity",
    why: "operator editor: the career cap message",
  },
  {
    file: "convex/players.ts",
    line: "for (const stint of args.teamYears) {",
    count: 1,
    kind: "integrity",
    why: "operator editor: validates every incoming stint",
  },
  {
    file: "convex/players.ts",
    line: "for (const stint of player.teamYears ?? []) {",
    count: 1,
    kind: "integrity",
    why: "sport-removal guard: a managing stint on the sport's team blocks removal too",
  },
  {
    file: "convex/players.ts",
    line: "const current = player.teamYears ?? [];",
    count: 1,
    kind: "integrity",
    why: "college-load writer appends to the whole career",
  },
  {
    file: "convex/players.ts",
    line: "const held = adopted?.teamYears ?? [];",
    count: 1,
    kind: "integrity",
    why: "creation-ref writer appends to the whole career",
  },
  // ── convex/cardChecklist.ts ─────────────────────────────────────────────
  {
    file: "convex/cardChecklist.ts",
    line: "for (const entry of usablePlayer?.teamYears ?? []) {",
    count: 1,
    kind: "filtered-upstream",
    why: "usablePlayer.teamYears is built from playingStints(player.teamYears) above",
  },
  // ── coverage: filtered inside stintsWithKeys ────────────────────────────
  {
    file: "convex/careerCoverage.ts",
    line: "const stints = await stintsWithKeys(ctx, player.teamYears, memo, args.role);",
    count: 1,
    kind: "filtered-inside",
    why: "stintsWithKeys (convex/lib/careerCoverageFacts.ts) filters; NEO-715: role manager (a MANAGER checklist card) asks the whole-career question on purpose",
  },
  {
    file: "convex/lib/careerCoverageFacts.ts",
    line: "stints = player ? await stintsWithKeys(ctx, player.teamYears, teamMemo, pair.role) : null;",
    count: 1,
    kind: "filtered-inside",
    why: "stintsWithKeys filters; NEO-715: a manager card's pair (role manager) asks the whole-career question on purpose",
  },
  // ── spine label: filtered inside pickDefaultTeamYear ────────────────────
  {
    file: "app/print/spine-label/page.tsx",
    line: "player?.teamYears,",
    count: 1,
    kind: "filtered-inside",
    why: "pickDefaultTeamYear (lib/players/team-tenure.ts) filters",
  },
  // ── Player Management (editor + livery) ─────────────────────────────────
  {
    file: "components/admin/PlayerManagement.tsx",
    line: "stints: row.teamYears ?? [],",
    count: 1,
    kind: "integrity",
    why: "editor's round trip",
  },
  {
    file: "components/admin/PlayerManagement.tsx",
    line: "sortStints(player.teamYears ?? []),",
    count: 1,
    kind: "integrity",
    why: "editor's round trip",
  },
  {
    file: "components/admin/PlayerManagement.tsx",
    line: "setStints(sortStints(row.teamYears ?? []));",
    count: 1,
    kind: "integrity",
    why: "editor's round trip",
  },
  {
    file: "components/admin/PlayerManagement.tsx",
    line: "const stintsChanged = !stintsEqual(stints, player.teamYears ?? []);",
    count: 1,
    kind: "integrity",
    why: "editor's dirty check",
  },
  {
    file: "components/admin/PlayerManagement.tsx",
    line: "const teamId = rankCareerTeams(player.teamYears, currentYear)[0]?.teamId;",
    count: 1,
    kind: "filtered-inside",
    why: "row livery; rankCareerTeams filters",
  },
  // ── Tidy Up's card context ──────────────────────────────────────────────
  {
    file: "convex/tidyCards.ts",
    line: 'const managing = (player.teamYears ?? []).filter((s) => s.role === "manager");',
    count: 1,
    kind: "display",
    why: "managerStints: the career row's chips, labelled Manager; rules read `stints` (playingStints)",
  },
  // ── Wikidata enrichment ─────────────────────────────────────────────────
  {
    file: "convex/adapters/wikidata.ts",
    line: 'if ((player.teamYears?.length ?? 0) > 0) markers.push("teamYears");',
    count: 1,
    kind: "integrity",
    why: "enrichment marker: 'this row already holds career data, never overwrite it'",
  },
  // ── the loader (convex/bulkLoad.ts) ─────────────────────────────────────
  {
    file: "convex/bulkLoad.ts",
    line: "for (const stint of player.teamYears ?? []) {",
    count: 1,
    kind: "integrity",
    why: "NEO-701 link gate's team facts; the loader owns it (see NEO-678 report)",
  },
  {
    file: "convex/bulkLoad.ts",
    line: "const career: StoredStint[] = [...(player.teamYears ?? [])];",
    count: 1,
    kind: "integrity",
    why: "gap-fill appends to the whole career",
  },
  {
    file: "convex/bulkLoad.ts",
    line: "const career: StoredStint[] = [...(player?.teamYears ?? [])];",
    count: 1,
    kind: "integrity",
    why: "roster gap-fill appends to the whole career",
  },
  // ── the types of a function that takes the whole array ──────────────────
  {
    file: "convex/players.ts",
    line: 'teamYears: Doc<"players">["teamYears"],',
    count: 1,
    kind: "filtered-inside",
    why: "careerLineFor's parameter; rankCareerTeams filters",
  },
  {
    file: "convex/players.ts",
    line: 'teamYears?: Doc<"players">["teamYears"];',
    count: 1,
    kind: "filtered-inside",
    why: "near-match candidate field, read at the careerLineFor call",
  },
  {
    file: "convex/lib/careerCoverageFacts.ts",
    line: 'teamYears: Doc<"players">["teamYears"],',
    count: 1,
    kind: "filtered-inside",
    why: "stintsWithKeys's parameter; it filters",
  },
  // ── NEO-678: the manager-beside-playing-stint question ───────────────────
  {
    file: "convex/lib/mlbSyncSuggestion.ts",
    line: "const career = (liveTarget as LivePlayerForSuggestion).teamYears ?? [];",
    count: 1,
    kind: "integrity",
    why: "managerPlayingOverlap liveness reads both kinds: a manager stint beside a playing one",
  },
  {
    file: "convex/testing.ts",
    line: "const career = player.teamYears ?? [];",
    count: 1,
    kind: "integrity",
    why: "the E2E seed for managerPlayingOverlap: reads both kinds, appends the manager stint",
  },
];

/**
 * Whole files that are integrity code by construction: the MLB sync, the
 * player split and the undo link read, copy and rewrite every stint, which is
 * the job (sync is additive, id-keyed and never drops a stint it did not
 * write). They are owned by NEO-677/678's sync unit and change often, so they
 * are exempt by path rather than by line.
 */
const INTEGRITY_FILES: ReadonlyArray<RegExp> = [
  /^convex\/mlbSync[A-Za-z]*\.ts$/,
  /^convex\/mlbPlayerSplit\.ts$/,
  // NEO-726: a merge carries every stint of both players (managing included).
  /^convex\/playerMerge\.ts$/,
  /^convex\/lib\/playerMergePlan\.ts$/,
  /^convex\/lib\/mlbSync\//,
];

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    out.push(join(dir, entry.name));
  }
}

/** Code lines of a file with comments blanked, keeping line numbers. */
function codeLines(source: string): string[] {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, (m) => "\n".repeat(m.split("\n").length - 1));
  return noBlock.split("\n").map((line) => line.replace(/\/\/.*$/, "").replace(/\s+/g, " ").trim());
}

const READ = /\.teamYears\b|\["teamYears"\]/;
const WRITE = /\.teamYears\s*=[^=]/;

type Read = { file: string; line: number; text: string };

function scan(): Read[] {
  const files: string[] = [];
  for (const root of SCAN_ROOTS) walk(join(ROOT, root), files);
  const reads: Read[] = [];
  for (const abs of files) {
    const file = relative(ROOT, abs).split("\\").join("/");
    if (INTEGRITY_FILES.some((pattern) => pattern.test(file))) continue;
    codeLines(readFileSync(abs, "utf8")).forEach((text, index) => {
      if (READ.test(text) && !WRITE.test(text)) reads.push({ file, line: index + 1, text });
    });
  }
  return reads;
}

describe("NEO-678 — every read of players.teamYears is classified", () => {
  const unfiltered = scan().filter((read) => !read.text.includes("playingStints("));

  it("finds the reads it is meant to find", () => {
    // A scan that matched nothing would pass vacuously.
    expect(scan().length).toBeGreaterThan(30);
    expect(scan().filter((read) => read.text.includes("playingStints(")).length).toBeGreaterThan(8);
  });

  it("has no read that is neither filtered nor classified", () => {
    const known = new Map(CLASSIFIED.map((entry) => [`${entry.file}\u0000${entry.line}`, entry]));
    const stray = unfiltered.filter((read) => !known.has(`${read.file}\u0000${read.text}`));
    expect(
      stray.map((read) => `${read.file}:${read.line}  ${read.text}`),
      "a new read of players.teamYears: wrap it in playingStints() if it is a rule, or classify it in CLASSIFIED",
    ).toEqual([]);
  });

  it("has no stale or miscounted classification", () => {
    const seen = new Map<string, number>();
    for (const read of unfiltered) {
      const key = `${read.file}\u0000${read.text}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const wrong = CLASSIFIED.filter(
      (entry) => (seen.get(`${entry.file}\u0000${entry.line}`) ?? 0) !== entry.count,
    ).map((entry) => `${entry.file}: ${entry.line} (expected ${entry.count})`);
    expect(wrong).toEqual([]);
  });

  it("keeps the filter inside every callee a classified line relies on", () => {
    const source = (file: string) => readFileSync(join(ROOT, file), "utf8");
    // rankCareerTeams, pickDefaultTeamYear and stintsWithKeys each hold the
    // call; the line-level entries above are only sound while they do.
    expect(source("lib/players/player-description.ts")).toMatch(
      /for \(const stint of playingStints\(teamYears\)\)/,
    );
    expect(source("lib/players/team-tenure.ts")).toMatch(
      /playingStints\(teamYears\)\.filter\(isDatedTeamYear\)/,
    );
    expect(source("convex/lib/careerCoverageFacts.ts")).toMatch(
      /role === "manager" \? \(teamYears \?\? \[\]\) : playingStints\(teamYears\)/,
    );
  });
});
