/**
 * NEO-940 — the pure side of a Set Up run's executor state (`lib/setUpRunState.ts`) and the three
 * source pins the security sign-off names: the actor is unset in exactly one place (B1), no
 * function takes an actor, a session or a token as an argument except the allow-listed internal
 * session mutations, and the scheduler is only ever handed `{jobId, attempt}` or `{runId}`.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  EXECUTOR_SESSION_MAX_AGE_MS,
  HELD_RETRY_MS,
  HELD_WINDOW_MS,
  effectiveActorOf,
  executorPaused,
  fetchDriverStateOf,
} from "./setUpRunState";

const CONVEX_DIR = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "_generated" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}
const SOURCES = sourceFiles(CONVEX_DIR).map((file) => ({
  file: relative(CONVEX_DIR, file),
  text: readFileSync(file, "utf8"),
}));

afterEach(() => {
  delete process.env.SET_UP_EXECUTOR_PAUSED;
});

describe("effectiveActorOf: the three states of a run", () => {
  const base = { startedByUserId: "user_starter" };
  test("an actor set is the actor", () => {
    expect(effectiveActorOf({ ...base, actorUserId: "user_a" })).toBe("user_a");
    // The tombstone never outranks a stamped actor.
    expect(effectiveActorOf({ ...base, actorUserId: "user_a", actorCleared: true })).toBe("user_a");
  });
  test("the tombstone is nobody, never the legacy starter", () => {
    expect(effectiveActorOf({ ...base, actorCleared: true })).toBeNull();
  });
  test("neither field is a legacy run: the starter, read only", () => {
    expect(effectiveActorOf(base)).toBe("user_starter");
  });
});

describe("small pure pieces", () => {
  test("the fetch driver's absent fields mean the defaults", () => {
    expect(fetchDriverStateOf({})).toEqual({
      listsState: "running",
      asks: 0,
      settledAsk: -1,
      askAgain: false,
      retrying: false,
    });
  });

  test("the kill switch reads 1 and true, any case, and nothing else", () => {
    expect(executorPaused()).toBe(false);
    for (const [value, paused] of [["1", true], ["true", true], [" TRUE ", true], ["0", false], ["", false], ["yes", false]] as const) {
      process.env.SET_UP_EXECUTOR_PAUSED = value;
      expect(executorPaused()).toBe(paused);
    }
  });

  test("production's numbers: the held re-check is 10 s, the window 10 minutes; an actor's session is rotated after 24 hours", () => {
    expect(HELD_RETRY_MS).toBe(10_000);
    expect(HELD_WINDOW_MS).toBe(600_000);
    expect(EXECUTOR_SESSION_MAX_AGE_MS).toBe(24 * 3600 * 1000);
  });

  test("the run row no longer holds a session: no executorSession field or index anywhere in the source", () => {
    const hits = SOURCES.filter(({ text }) => /\bexecutorSession\b|by_executor_session/.test(text)).map((s) => s.file);
    expect(hits).toEqual([]);
  });
});

describe("B1: the actor is written in exactly the places the plan names", () => {
  test("clearActor is the only code that unsets actorUserId", () => {
    const hits = SOURCES.filter(({ text }) => /actorUserId\s*:\s*undefined/.test(text)).map((s) => s.file);
    expect(hits).toEqual(["lib/setUpRunState.ts"]);
    const clears = SOURCES.filter(({ text }) => /\bclearActor\(/.test(text)).map((s) => s.file).sort();
    // The definition and its two callers: settle's actorRefused branch, and the fetch driver's end
    // when its actor was refused (the same account check, the same tombstone).
    expect(clears).toEqual(["lib/setUpRunState.ts", "setUpExecutor.ts", "setUpFetchDriver.ts"]);
  });

  test("stampActor is called only from go, retry and the fetch's start (by a requireAdmin userId)", () => {
    const callers = SOURCES.filter(({ text }) => /\bstampActor\(/.test(text)).map((s) => s.file).sort();
    // setUpFetch.ts joins when P1-C's `start` stamps the actor; no other file may.
    expect(["lib/setUpRunState.ts", "setUp.ts", "setUpFetch.ts"]).toEqual(expect.arrayContaining(callers));
    expect(callers).toContain("setUp.ts");
  });

  test("no non-test source writes actorUserId by any other route", () => {
    const writes = SOURCES.flatMap(({ file, text }) =>
      [...text.matchAll(/actorUserId\s*:\s*(?!undefined)([^,}\n]+)/g)].map((m) => `${file}: ${m[0]}`),
    ).filter((line) => !/^schema\.ts/.test(line) && !/^lib\/setUpRunState\.ts/.test(line));
    expect(writes).toEqual([]);
  });
});

describe("B1: no argument names an actor, a session or a token", () => {
  /** Every `args: { ... }` object literal's source, balanced on braces. */
  function argsBlocks(text: string): string[] {
    const blocks: string[] = [];
    for (const m of text.matchAll(/\bargs:\s*\{/g)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      const start = i;
      while (i < text.length && depth > 0) {
        if (text[i] === "{") depth++;
        else if (text[i] === "}") depth--;
        i++;
      }
      blocks.push(text.slice(start, i - 1));
    }
    return blocks;
  }
  const FORBIDDEN = /\b(actorUserId|actorId|sessionId|userId|jwt|token|executorSession)\b\s*:/;
  /** file:export -> why it may carry one. Anything else carrying one fails. */
  const ALLOWED: Record<string, string> = {
    // The actor's session table's own internal mutations (never public, never scheduled): claim, store,
    // release, detach, restore, retire, retired, dropIfEmpty and markSwept, each against the run's effective actor or the stored id.
    "executorSessions.ts": "claim, store, release, detach, restore, retire, retired, dropIfEmpty, markSwept and the sweep's read",
    // NEO-1185: the MCP's session table's own internal mutations (never public, never scheduled).
    "mcpSessions.ts": "store and forget, internal only",
    // The settle outcome shape (`observedActor`).
    "setUpExecutor.ts": "the settle outcome shape",
  };

  test("only the allow-listed internal session mutations carry a session or user in args", () => {
    const offenders: string[] = [];
    for (const { file, text } of SOURCES) {
      if (/^(schema\.ts|_generated)/.test(file)) continue;
      for (const block of argsBlocks(text)) {
        if (!FORBIDDEN.test(block)) continue;
        const named = /\b(?:sessionId|actorUserId|actorId|jwt|executorSession)\b\s*:/.test(block);
        // A plain `userId` arg is the product's (e.g. a profile read keyed by a user), not a session
        // primitive; only a session, actor or token name is held to the allowlist.
        if (named && !ALLOWED[file]) offenders.push(file);
      }
    }
    expect([...new Set(offenders)]).toEqual([]);
  });

  /** `name:kind` of each function in `file` whose args carry a session, actor or token name. */
  const named = (file: string) => {
    const src = SOURCES.find((s) => s.file === file)!.text;
    return [...src.matchAll(/export const (\w+) = (\w+)\(\{\s*args:\s*\{([^}]*)\}/g)]
      .filter((m) => /\b(?:sessionId|actorUserId|actorId|jwt|executorSession)\b/.test(m[3]))
      .map((m) => `${m[1]}:${m[2]}`)
      .sort();
  };

  test("inside executorSessions.ts exactly store, detach, restore, retire and retired carry a session name in args, all internal; no setUpExecutor function does", () => {
    expect(named("executorSessions.ts")).toEqual([
      "detach:internalMutation",
      "restore:internalMutation",
      "retire:internalMutation",
      "retired:internalMutation",
      "store:internalMutation",
    ]);
    expect(named("setUpExecutor.ts")).toEqual([]);
  });

  test("no actor session function is ever a scheduler or workpool target, and none is public", () => {
    for (const { file, text } of SOURCES) {
      expect(text, file).not.toMatch(/(runAfter|runAt|enqueue\w*)\([^)]*executorSessions\./s);
      expect(text, file).not.toMatch(/api\.executorSessions\./);
      expect(text, file).not.toMatch(/api\.setUpExecutor\./);
    }
    const src = SOURCES.find((s) => s.file === "executorSessions.ts")!.text;
    // Every exported function is internal: nothing public in the module at all.
    expect(src).not.toMatch(/=\s*(query|mutation|action)\(/);
  });

  test("inside mcpSessions.ts exactly store and forget carry a session name in args, both internal", () => {
    expect(named("mcpSessions.ts")).toEqual(["forget:internalMutation", "store:internalMutation"]);
  });

  test("no MCP session function is public or a scheduler or workpool target, and only session.ts, its module and the sweep cron reach one", () => {
    for (const { file, text } of SOURCES) {
      expect(text, file).not.toMatch(/(runAfter|runAt|enqueue\w*)\([^)]*mcpSessions\./s);
      expect(text, file).not.toMatch(/api\.mcpSessions\./);
    }
    const src = SOURCES.find((s) => s.file === "mcpSessions.ts")!.text;
    expect(src).not.toMatch(/=\s*(query|mutation|action)\(/);
    const callers = SOURCES.filter(({ text }) => /internal\.mcpSessions\./.test(text))
      .map(({ file }) => file)
      .sort();
    expect(callers).toEqual(["crons.ts", "mcp/session.ts", "mcpSessions.ts"]);
    // The cron's one reference is the sweep, handed nothing.
    const cron = SOURCES.find((s) => s.file === "crons.ts")!.text;
    expect([...cron.matchAll(/internal\.mcpSessions\.\w+,\s*\{[^}]*\}/g)].map((m) => m[0].replace(/\s+/g, " "))).toEqual([
      "internal.mcpSessions.sweep, {}",
    ]);
    expect(cron.match(/internal\.mcpSessions\./g)).toHaveLength(1);
  });

  test("`retiring` (sessions awaiting a revoke) lives in the session table and its module only: never an arg, a return, a scheduler or workpool target, or a public function", () => {
    // As a field or property (`retiring:`, `.retiring`) only the table and its owning module use it; the
    // executor's module comment names it in prose.
    const homes = SOURCES.filter(({ text }) => /\bretiring\s*:|\.retiring\b|\bretiring\?/.test(text))
      .map(({ file }) => file)
      .sort();
    expect(homes).toEqual(["executorSessions.ts", "schema.ts"]);
    for (const { file, text } of SOURCES) {
      for (const block of argsBlocks(text)) expect(block, file).not.toMatch(/\bretiring\b/);
      expect(text, file).not.toMatch(/(runAfter|runAt|enqueue\w*)\([^)]*executorSessions\.(retire|retired|restore)/s);
    }
    // The only readers hand session ids to the sweep (an internal query) and nothing public returns them.
    const owner = SOURCES.find((s) => s.file === "executorSessions.ts")!.text;
    expect(owner).not.toMatch(/=\s*(query|mutation|action)\(/);
    expect(owner).toMatch(/export const retire = internalMutation\(/);
    expect(owner).toMatch(/export const retired = internalMutation\(/);
  });

  test("a wait's state travels in numbers only: a fetch driver's drive/strand args carry no actor, session or token", () => {
    const src = SOURCES.find((s) => s.file === "setUpFetchDriver.ts")!.text;
    for (const block of argsBlocks(src)) expect(block).not.toMatch(FORBIDDEN);
    expect(src).toMatch(/waitSince: v\.optional\(v\.number\(\)\)/);
  });

  test("an observed actor travels by runMutation only: settle and the driver's end are never a scheduler or workpool target", () => {
    // `settle` takes `observedActor` and `end` takes `refusedActor` (compare-and-clear against the run's
    // effective actor). Neither name is in the FORBIDDEN list above, so this pin is what keeps them out
    // of every scheduled arg.
    for (const { file, text } of SOURCES) {
      expect(text, file).not.toMatch(/(runAfter|runAt|enqueue\w*)\([^)]*setUpExecutor\.settle/s);
      expect(text, file).not.toMatch(/(runAfter|runAt|enqueue\w*)\([^)]*setUpFetchDriver\.end/s);
      expect(text, file).not.toMatch(/(runAfter|runAt|enqueue\w*)\([^)]*setUpExecutor\.runActor/s);
    }
    const carrying = SOURCES.flatMap(({ file, text }) =>
      [...text.matchAll(/\b(observedActor|refusedActor)\b\s*:/g)].map(() => file),
    );
    expect([...new Set(carrying)].sort()).toEqual(["setUpExecutor.ts", "setUpFetchDriver.ts"]);
  });

  test("the scheduler is handed only {jobId, attempt}, {runId} or {runId, lap} for the executor", () => {
    const seen: string[] = [];
    for (const { text } of SOURCES) {
      for (const m of text.matchAll(/(?:runAfter|runAt)\([^,]+,\s*internal\.setUpExecutor\.(\w+),\s*\{([^}]*)\}/g)) {
        seen.push(`${m[1]}(${m[2].replace(/\s+/g, " ").trim().replace(/,$/, "")})`);
      }
    }
    expect(seen.sort()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^pump\(runId/),
        expect.stringMatching(/^work\(jobId/),
      ]),
    );
    for (const call of seen) {
      expect(call).toMatch(
        /^(pump\(runId(: \w+(\._id)?)?\)|work\(jobId[^,]*, attempt[^,]*\)|confirmTail\(jobId: args\.jobId, attempt: args\.attempt, batchId: args\.batchId, lease(: taken\.lease)?, actions: args\.actions\)|\w+\(runId[^,]*(, lap[^,]*)?\))$/,
      );
      expect(call).not.toMatch(/actor|session|jwt|token|userId/i);
    }
  });

  test("NEO-942: the Match Cards commit tail is handed {jobId, attempt, batchId, actions} and nothing else, from one place", () => {
    // Where it is scheduled: exactly `matchCards.ts` (`confirm`), after the caller's own gate.
    const schedulers = SOURCES.filter(({ text }) => /runAfter\([^,]+,\s*internal\.setUpExecutor\.confirmTail/.test(text)).map(
      ({ file }) => file,
    );
    expect(schedulers).toEqual(["matchCards.ts"]);
    const tail = SOURCES.find((s) => s.file === "setUpExecutor.ts")!.text;
    const at = tail.indexOf("export const confirmTail = internalAction(");
    expect(at).toBeGreaterThan(-1);
    const argsBlock = tail.slice(at, tail.indexOf("returns:", at));
    // The lease is a number and nothing else: no identity rides with it.
    expect(argsBlock).toMatch(/lease: v\.number\(\)/);
    // No actor, user, session or token in its args; the actor is read from the run row and acts through
    // `withActorSession`, never from what the scheduler (or a caller) handed in.
    expect(argsBlock).not.toMatch(FORBIDDEN);
    expect(argsBlock).toMatch(/jobId: v\.id\("setUpJobs"\)/);
    expect(tail.slice(at)).toMatch(/withActorSession\(ctx, job\.runId,/);
    // The two public Match Cards functions never take a user or a session either.
    const public_ = SOURCES.find((s) => s.file === "matchCards.ts")!.text;
    for (const block of argsBlocks(public_)) expect(block).not.toMatch(FORBIDDEN);
    expect(public_).not.toMatch(/api\.setUpExecutor\./);
    // The lease's two mutations are internal and take a job and a number: no actor, session or token.
    for (const name of ["claimConfirm", "releaseConfirm"]) {
      expect(public_, name).toMatch(new RegExp(`export const ${name} = internalMutation\\(`));
    }
    // The one compare-and-set that stamps the lease is shared with the browser's own claim.
    expect(public_).toMatch(/lease = now \+ CONFIRM_LEASE_MS/);
    const claim = public_.slice(public_.indexOf("export const claimConfirm"), public_.indexOf("export const releaseConfirm"));
    expect(claim).toMatch(/takeConfirmLease\(ctx, args, "tail"\)/);
    const releaseAt = public_.indexOf("export const releaseConfirm");
    const release = public_.slice(releaseAt, public_.indexOf("export const", releaseAt + 10));
    expect(release.slice(0, release.indexOf("returns:"))).toMatch(/lease: v\.number\(\)/);
    for (const block of [claim, release]) {
      for (const argsBlock_ of argsBlocks(block)) expect(argsBlock_).not.toMatch(FORBIDDEN);
    }
    // And the scheduled tail's lease is the one the claim stamped, handed over by the claim only.
    expect(claim).toMatch(/confirmTail, \{[^}]*lease: taken\.lease,/s);
    expect(public_).not.toMatch(/runAfter\([^)]*setUpExecutor\.(settle|runActor|sessionBegin)/s);
  });
});
