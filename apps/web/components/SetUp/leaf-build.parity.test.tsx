/**
 * NEO-681 (risk R2) — a Set Up job is CardChecklist's own checklist path, so it
 * must stay that. Four pins:
 *
 *   1. the functions are the same objects (the stream gates moved to
 *      `lib/cards/streamed-batch.ts` and CardChecklist re-exports them);
 *   2. `leaf-build` calls the same production functions, in the same order, as
 *      `CardChecklist` (read off both sources);
 *   3. what production keeps inline in the component (a sentence, the poll
 *      numbers, the shape of two payloads) is the same text in both places;
 *   4. the server constants the client shares are one module's.
 *
 * A change to the screen's path fails here until `leaf-build` follows it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import * as streamed from "@/lib/cards/streamed-batch";
import * as checklist from "../SetSelector/CardChecklist";
import {
  BLOCKED_SOURCE_LOOKING_UP_TEAMS,
  BLOCKED_SOURCE_NOT_TIDY,
} from "@/convex/lib/parallelBuildRefusals";
import {
  HELD_REFUSALS,
  NO_SPORT_ON_SAVE,
  NO_SPORT_ON_SYNC,
  STREAM_POLL_MS,
  STREAM_TIMEOUT_MS,
} from "./leaf-build";
import { resolveChecklistPairs, streamedPairing } from "./pairing-inputs";
import type { CandidateBatch } from "./leaf-build";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const CARD_CHECKLIST = read("../SetSelector/CardChecklist.tsx");
// NEO-940: the job lives in convex/lib/setUp/leafBuild.ts; leaf-build.ts keeps
// the Convex-client binding (`convexLeafBuildDeps`), so the pinned source is both.
const LEAF_BUILD = read("../../convex/lib/setUp/leafBuild.ts") + read("./leaf-build.ts");
// NEO-942: the bodies live in convex/lib/matchCards/ (the server seeds Match Cards with them), so the
// pinned source is the web's binding and both moved modules.
const PAIRING_INPUTS =
  read("./pairing-inputs.ts") +
  read("../../convex/lib/matchCards/streamedPairing.ts") +
  read("../../convex/lib/matchCards/checklistPairs.ts");

/** The source between two markers (the first occurrence of each). */
function between(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  expect(start, `"${from}" is missing`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf(to, start + from.length);
  expect(end, `"${to}" is missing after "${from}"`).toBeGreaterThan(start);
  return source.slice(start, end);
}

/** Asserts the needles occur in `source` in this order. */
function inOrder(source: string, needles: string[]) {
  let at = -1;
  for (const needle of needles) {
    const next = source.indexOf(needle, at + 1);
    expect(next, `"${needle}" missing or out of order`).toBeGreaterThan(at);
    at = next;
  }
}

describe("the stream gates are production's own", () => {
  test("CardChecklist re-exports the moved functions, not copies", () => {
    expect(checklist.streamRowsArrived).toBe(streamed.streamRowsArrived);
    expect(checklist.streamTeamsLanded).toBe(streamed.streamTeamsLanded);
    expect(checklist.streamHasCaughtUp).toBe(streamed.streamHasCaughtUp);
  });

  test("CardChecklist no longer defines them", () => {
    expect(CARD_CHECKLIST).not.toMatch(/export function streamRowsArrived/);
    expect(CARD_CHECKLIST).not.toMatch(/export function streamTeamsLanded/);
    expect(CARD_CHECKLIST).not.toMatch(/export function streamHasCaughtUp/);
  });
});

describe("the same calls in the same order", () => {
  test("the fetch, the wait, the Match Cards question and the cards, in handleSync and buildChecklistLeaf", () => {
    const screen = between(CARD_CHECKLIST, "const handleSync = async", "const handlePairingConfirm = async");
    const job = between(LEAF_BUILD, "export async function buildChecklistLeaf", "// The parallel job");
    inOrder(screen, [
      "attachedSidesOf(ancestorChain",
      "fetchChecklist({",
      "awaitStreamedBatch(",
      "matchCardsNeeded(live.cards, serverSources)",
      "candidatesToPairingCards(live.cards)",
      "handlePairingConfirm(",
    ]);
    inOrder(job, [
      "attachedSidesOf(ancestorChain",
      "deps.fetchChecklist({",
      "awaitStreamedBatch(",
      "matchCardsNeeded(live.cards, serverSources)",
      "candidatesToPairingCards(live.cards)",
      "resolveAndCommit(",
    ]);
  });

  test("the gate, the commit and the discard, in resolveAndCommit/runCommit and the job's tail", () => {
    const screen =
      between(CARD_CHECKLIST, "const resolveAndCommit = async", "const handleSyncReviewDone") +
      between(CARD_CHECKLIST, "const runCommit = async", "NEO-92: no more");
    const job = between(LEAF_BUILD, "async function resolveAndCommit", "export async function commitConfirmedCards");
    inOrder(screen, ["resolveEntities({", "commitChecklist({", "discardCandidates({"]);
    inOrder(job, ["deps.resolveEntities({", "deps.commit({", "deps.discard("]);
  });

  test("the payloads: the commit carries the gate's batch, links and unknown teams on the same terms", () => {
    const screen = between(CARD_CHECKLIST, "const runCommit = async", "NEO-195: the candidates have been promoted");
    const job = between(LEAF_BUILD, "await deps.commit({", "} catch (error) {\n    return { kind: \"failed\", failure: commitFailedLine");
    for (const part of [
      "batchId",
      "gateLinks && gateLinks.length > 0 ? { gateLinks } : {}",
      "unknownTeams.length > 0 ? { gateTeamNames: unknownTeams } : {}",
    ]) {
      expect(job).toContain(part);
    }
    expect(screen).toContain("preview.gateLinks ? { gateLinks: preview.gateLinks } : {}");
    expect(screen).toContain("preview.gateTeamNames ? { gateTeamNames: preview.gateTeamNames } : {}");
    expect(screen).toContain("batchId: preview.batchId");
    // And the screen's resolveAndCommit builds those from the gate's answer the way the job does.
    const resolve = between(CARD_CHECKLIST, "const resolveAndCommit = async", "const handleSyncReviewDone");
    expect(resolve).toContain("gateLinks && gateLinks.length > 0 ? { gateLinks } : {}");
    expect(resolve).toContain("unknownTeams.length > 0 ? { gateTeamNames: unknownTeams } : {}");
  });

  test("the wait loop reads the same two gates", () => {
    const screen = between(CARD_CHECKLIST, "const awaitStreamedBatch = useCallback", "Three-phase pipeline");
    const job = between(LEAF_BUILD, "export async function awaitStreamedBatch", "// The commit tail");
    for (const call of ["streamRowsArrived(live, fence, previousBatchId)", "streamTeamsLanded(live, fence)"]) {
      expect(screen).toContain(call);
      expect(job).toContain(call);
    }
    expect(screen).toContain("return whole ? { live, teamsLate: true } : undefined;");
    expect(job).toContain("return whole ? { live, teamsLate: true } : undefined;");
  });

  test("agreement between the sides the client expects and the server reports is the same expression", () => {
    const agreed = [
      "expectedSides.length === serverSides.length &&",
      "expectedSides.every((side, i) => side === serverSides[i])",
    ];
    const sameSources = [
      "expectedSources.length === serverSources.length &&",
      "expectedSources.every((s) => serverSources.includes(s))",
    ];
    for (const line of [...agreed, ...sameSources]) {
      expect(CARD_CHECKLIST).toContain(line);
      expect(LEAF_BUILD).toContain(line);
    }
    expect(CARD_CHECKLIST).toContain("agreed && serverSources.length >= 1 && (expectSolo || sameSources)");
    expect(LEAF_BUILD).toContain("agreed && serverSources.length >= 1 && (expectSolo || sameSources)");
  });
});

describe("the sentences and numbers production keeps inline", () => {
  test("the poll interval and the wait budget", () => {
    expect(CARD_CHECKLIST).toContain(`const SOLO_STREAM_POLL_MS = ${STREAM_POLL_MS};`);
    expect(CARD_CHECKLIST).toContain(`const SOLO_STREAM_TIMEOUT_MS = ${STREAM_TIMEOUT_MS.toLocaleString("en-US").replace(",", "_")};`);
  });

  test("the two no-sport sentences", () => {
    expect(CARD_CHECKLIST).toContain(NO_SPORT_ON_SYNC);
    expect(CARD_CHECKLIST).toContain(NO_SPORT_ON_SAVE);
  });

  test("the Error: and Commit failed: lines", () => {
    expect(CARD_CHECKLIST).toContain('`Error: ${error instanceof Error ? error.message : "Unknown error"}`');
    expect(CARD_CHECKLIST).toContain("`Commit failed: ${message}`");
    expect(LEAF_BUILD).toContain('`Error: ${error instanceof Error ? error.message : "Unknown error"}`');
    expect(LEAF_BUILD).toContain("`Commit failed: ${userFacingMessage(error,");
  });

  test("a parallel is built with the call ParallelBuildPanel makes", () => {
    const panel = read("../SetSelector/ParallelBuildPanel.tsx");
    expect(panel).toContain("convex.action(api.parallelChecklistBuild.buildParallelChecklist, {");
    expect(panel).toContain("buildParallel({ parallelId, waitKey })");
    expect(LEAF_BUILD).toContain("deps.buildParallel({ parallelId: leafId, waitKey: mintWaitKey() })");
    expect(LEAF_BUILD).toContain("api.parallelChecklistBuild.buildParallelChecklist");
  });
});

describe("the server constants the client shares", () => {
  test("the two 'not yet' refusals are the build's own sentences, one module both import", () => {
    expect([...HELD_REFUSALS]).toEqual([BLOCKED_SOURCE_NOT_TIDY, BLOCKED_SOURCE_LOOKING_UP_TEAMS]);
    expect(LEAF_BUILD).toContain('from "../parallelBuildRefusals"');
    expect(read("../../convex/parallelChecklistBuild.ts")).toContain('from "./lib/parallelBuildRefusals"');
  });
});

describe("Match Cards' two inputs are CardChecklist's", () => {
  test("streamedPairing reads the same buckets, with the same default confidence", () => {
    const memo = between(CARD_CHECKLIST, "const streamedPairing = useMemo", "const pairingDialogOpen");
    for (const part of [
      'c.bucket === "matched"',
      "confidence: c.confidence ?? 1",
      "...(c.pairedBy ? { pairedBy: c.pairedBy } : {})",
      'c.bucket === "bscOnly"',
      'c.bucket === "slOnly"',
      'c.bucket === "checklistOnly"',
      "candidateToPairingCard",
    ]) {
      expect(memo).toContain(part);
      expect(PAIRING_INPUTS).toContain(part);
    }
  });

  test("streamedPairing sorts a batch into the dialog's columns", () => {
    const row = (n: string, bucket: string, extra: Record<string, unknown> = {}) => ({
      cardNumber: n,
      cardName: `P${n}`,
      players: [`P${n}`],
      bucket,
      platformData: {},
      ...extra,
    });
    const batch = {
      batchId: "b",
      total: 5,
      ready: 5,
      cards: [
        row("1", "matched", { confidence: 0.9 }),
        row("2", "matched"),
        row("3", "bscOnly"),
        row("4", "slOnly"),
        row("5", "checklistOnly"),
      ],
    } as unknown as CandidateBatch;
    const out = streamedPairing(batch);
    expect(out?.autoMatched.map((m) => [m.card.cardNumber, m.confidence])).toEqual([
      ["1", 0.9],
      ["2", 1],
    ]);
    expect(out?.unmatchedBsc.map((c) => c.cardNumber)).toEqual(["3"]);
    expect(out?.unmatchedSl.map((c) => c.cardNumber)).toEqual(["4"]);
    expect(out?.checklistOnly?.map((c) => c.cardNumber)).toEqual(["5"]);
    expect(streamedPairing(undefined)).toBeNull();
    expect(streamedPairing({ ...batch, total: 0, cards: [] } as unknown as CandidateBatch)).toBeNull();
  });

  test("resolveChecklistPairs sends the fields production sends, and maps the answers the same way", async () => {
    const fn = between(CARD_CHECKLIST, "const resolveChecklistPairs = async", "NEO-312 (J1)");
    for (const part of [
      "api.publishedChecklistPairs.applyPublishedChecklistPairs",
      "card: { players: p.card.players, teams: p.card.teams }",
      "...(p.row.noNumber ? { noNumber: true } : {})",
      "...(p.row.noTeam ? { noTeam: true } : {})",
      "...(p.row.prospect ? { prospect: true } : {})",
      "...(a.teams ? { teams: a.teams } : {})",
      "...(a.teamLookup ? { teamLookup: a.teamLookup } : {})",
      "...(a.checklistConflict ? { checklistConflict: a.checklistConflict } : {})",
      "...(a.players ? { fillPlayers: a.players } : {})",
      "...(a.isProspect ? { isProspect: true as const } : {})",
    ]) {
      expect(fn).toContain(part);
      expect(PAIRING_INPUTS).toContain(part);
    }

    const action = vi.fn(async () => [{ teams: ["Reds"], teamLookup: "checklist", players: ["A"], isProspect: true }]);
    const out = await resolveChecklistPairs({ action } as never, "leaf" as never)([
      {
        cardKey: "k1",
        card: { cardNumber: "1", players: ["A"], teams: [] },
        row: { number: "1", players: ["A"], teams: ["Reds"], prospect: true },
      },
    ]);
    expect(out).toEqual([
      { cardKey: "k1", teams: ["Reds"], teamLookup: "checklist", fillPlayers: ["A"], isProspect: true },
    ]);
    expect(action).toHaveBeenCalledWith(expect.anything(), {
      selectorOptionId: "leaf",
      pairs: [
        {
          card: { players: ["A"], teams: [] },
          row: { number: "1", players: ["A"], teams: ["Reds"], prospect: true },
        },
      ],
    });
  });
});
