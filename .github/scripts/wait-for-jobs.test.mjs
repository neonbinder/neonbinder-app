// Coverage for wait-for-jobs.sh (NEO-628). Stubs `gh` on PATH; node built-ins
// only, same house style as wait-preprocess-revision.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO_ROOT, ".github", "scripts", "wait-for-jobs.sh");

const shard = (i, status, conclusion = null, prefix = "E2E / ") => ({
  name: `${prefix}shard-desktop (${i}, ${i - 1})`, status, conclusion,
});
const extra = (status, conclusion = null) => ({
  name: "E2E / Extra job (desktop)", status, conclusion,
});
const eight = (doneCount, conclusions = [], prefix) =>
  Array.from({ length: 8 }, (_, k) =>
    k < doneCount ? shard(k + 1, "completed", conclusions[k] ?? "success", prefix) : shard(k + 1, "in_progress", null, prefix));

// responses: { "<attempt>": [ jobs[] | "ERR", ... ] }; the last entry repeats.
function makeGh(responses) {
  const dir = mkdtempSync(join(tmpdir(), "nb-gh-stub-"));
  for (const [att, list] of Object.entries(responses)) {
    list.forEach((r, k) => {
      writeFileSync(join(dir, `resp-${att}-${k + 1}`), r === "ERR" ? "ERR" : JSON.stringify({ jobs: r }));
    });
  }
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env bash
DIR="${dir}"
echo "$*" >> "$DIR/calls.log"
url=""; for a in "$@"; do case "$a" in repos/*) url="$a";; esac; done
att=$(echo "$url" | sed -E 's#.*/attempts/([0-9]+)/jobs.*#\\1#')
n=$(cat "$DIR/count-$att" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$DIR/count-$att"
f="$DIR/resp-$att-$n"
if [ ! -f "$f" ]; then f=$(ls "$DIR"/resp-$att-* 2>/dev/null | sort -V | tail -1); fi
if [ -z "$f" ]; then echo "gh: HTTP 404" >&2; exit 1; fi
if grep -q '^ERR' "$f"; then echo "gh: HTTP 502 Bad Gateway" >&2; exit 1; fi
cat "$f"
`);
  chmodSync(join(dir, "gh"), 0o755);
  return dir;
}

const DEFAULT_PATTERNS = ["--pattern", "^shard-desktop \\(", "--count", "8",
  "--pattern", "^Extra job \\(desktop\\)$", "--count", "1"];

function run(responses, extra = [], { attempt = "2", patterns = DEFAULT_PATTERNS } = {}) {
  const dir = makeGh(responses);
  const out = join(dir, "github_output");
  const r = spawnSync(
    "bash",
    [SCRIPT, "--repo", "o/r", "--run-id", "99", "--attempt", attempt, "--interval", "0.05",
      ...patterns, ...extra],
    { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: out }, encoding: "utf8" },
  );
  const output = existsSync(out) ? readFileSync(out, "utf8").trim() : "";
  const calls = existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n") : [];
  return { ...r, calls, output };
}

test("7 of 8 shards done keeps waiting, then passes once the 8th completes", () => {
  const r = run({ 2: [[...eight(7), extra("completed", "success")], [...eight(8), extra("completed", "success")]] },
    ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2, "polled exactly twice");
  assert.match(r.stdout, /poll 1: .*7\/8 done/);
});

test("all done with mixed conclusions passes and prints each conclusion", () => {
  const r = run({ 2: [[...eight(8, ["success", "failure", "cancelled", "skipped", "success", "failure", "success", "success"]),
    extra("completed", "failure")]] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /shard-desktop \(2, 1\): failure/);
  assert.match(r.stdout, /shard-desktop \(3, 2\): cancelled/);
  assert.match(r.stdout, /Extra job \(desktop\): failure/);
});

test("the E2E / prefix is optional (standalone workflow_dispatch run)", () => {
  const jobs = [...eight(8, [], ""), { name: "Extra job (desktop)", status: "completed", conclusion: "success" }];
  const r = run({ 2: [jobs] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("an API error followed by success is retried", () => {
  const ok = [...eight(8), extra("completed", "success")];
  const r = run({ 2: ["ERR", "ERR", ok] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 3);
  assert.match(r.stdout, /API error/);
});

test("an API error alone is never treated as done", () => {
  const r = run({ 2: ["ERR"] }, ["--timeout-min", "0.02"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::Timed out/);
});

test("jobs from another attempt are ignored", () => {
  const allDone = [...eight(8), extra("completed", "success")];
  const r = run({ 1: [allDone], 2: [[...eight(7), extra("completed", "success")]] }, ["--timeout-min", "0.02"]);
  assert.equal(r.status, 1, "attempt 2 is incomplete, attempt 1's finished jobs must not count");
  assert.ok(r.calls.every((c) => c.includes("/attempts/2/jobs")), r.calls.join("\n"));
});

test("a second awaited job (not created yet) keeps waiting", () => {
  const r = run({ 2: [eight(8)] }, ["--timeout-min", "0.02"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Extra job.* 0\/1 done \(0 created\)/);
});

test("timeout exits non-zero and says Re-run failed jobs is not supported", () => {
  const r = run({ 2: [[...eight(7), extra("in_progress")]] }, ["--timeout-min", "0.02"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::Timed out after 0\.02 min/);
  assert.match(r.stdout, /Re-run failed jobs.* not supported for E2E/);
});

test("more matches than the count is an error", () => {
  const r = run({ 2: [[...eight(8), shard(9, "completed", "success"), extra("completed", "success")]] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /matched 9 jobs.*expected exactly 8/);
});

test("usage errors exit 2", () => {
  assert.equal(spawnSync("bash", [SCRIPT, "--repo", "o/r"], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync("bash", [SCRIPT, "--repo", "o/r", "--run-id", "1", "--attempt", "1", "--pattern", "x"], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync("bash", [SCRIPT, "--bogus"], { encoding: "utf8" }).status, 2);
});

test("all_success=true only when every awaited job concluded success (NEO-627)", () => {
  const r = run({ 2: [[...eight(8), extra("completed", "success")]] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.output, "all_success=true");
});

test("all_success=false on any non-success conclusion, fail closed (NEO-627)", () => {
  for (const bad of ["failure", "cancelled", "skipped", "timed_out", null]) {
    const concl = Array(8).fill("success"); concl[3] = bad;
    const jobs = eight(8, concl).map((j, k) => (k === 3 ? { ...j, conclusion: bad } : j));
    const r = run({ 2: [[...jobs, extra("completed", "success")]] }, ["--timeout-min", "1"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.output, "all_success=false", String(bad));
  }
  // a failing second pattern counts too
  const r = run({ 2: [[...eight(8), extra("completed", "failure")]] }, ["--timeout-min", "1"]);
  assert.equal(r.output, "all_success=false");
});

// NEO-783: GitHub listed `shard-desktop (6, 5)` twice, a completed/success entry
// and a phantom stuck at `queued` under another id (started 5 s earlier).
test("a phantom queued duplicate of a completed shard is collapsed, not refused (NEO-783)", () => {
  const phantom = { ...shard(6, "queued", null), id: 149288565336, started_at: "2026-12-10T15:00:00Z" };
  const real = { ...shard(6, "completed", "success"), id: 149288571190, started_at: "2026-12-10T15:00:05Z" };
  const jobs = [...eight(8).filter((j) => !j.name.includes("(6, 5)")), phantom, real, extra("completed", "success")]
    .map((j, i) => ({ id: 1000 + i, ...j }));
  assert.equal(jobs.filter((j) => j.name.includes("(6, 5)")).length, 2);
  assert.equal(jobs.filter((j) => j.name.includes("shard-desktop")).length, 9);
  const withDone = jobs.map((j) => (j.name.includes("shard-desktop") && j.status !== "queued" ? { ...j, status: "completed", conclusion: "success" } : j));
  const r = run({ 2: [withDone] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /collapsed duplicate job entries: E2E \/ shard-desktop \(6, 5\) x2/);
  assert.equal(r.output, "all_success=true");
});

test("duplicates with no completed entry are not collapsed: every entry counts, so the pattern refuses (NEO-783)", () => {
  const old = { ...shard(6, "queued", null), id: 5, started_at: "2026-12-10T15:00:00Z" };
  const fresh = { ...shard(6, "in_progress", null), id: 4, started_at: "2026-12-10T15:00:05Z" };
  const rest = eight(8).filter((j) => !j.name.includes("(6, 5)"));
  const r = run({ 2: [[...rest, old, fresh, extra("completed", "success")]] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /collapsed duplicate job entries/);
  assert.match(r.stdout + r.stderr, /matched 9 jobs.*expected exactly 8/);
});

test("too few distinct names still waits and too many distinct names still refuses after dedupe (NEO-783)", () => {
  const dupOnly = [...eight(8).slice(0, 7), { ...shard(1, "queued", null), id: 77 }, extra("completed", "success")];
  const few = run({ 2: [dupOnly] }, ["--timeout-min", "0.02"]);
  assert.equal(few.status, 1);
  assert.match(few.stdout, /7\/8 done \(7 created\)/);
  const many = run({ 2: [[...eight(8), shard(9, "completed", "success"), { ...shard(9, "queued"), id: 3 }, extra("completed", "success")]] }, ["--timeout-min", "1"]);
  assert.equal(many.status, 1);
  assert.match(many.stdout, /matched 9 jobs.*expected exactly 8/);
});

// Narrowed collapse: only exactly one completed entry plus queued, conclusion-less phantoms.
test("the phantom collapse keeps the completed entry even when the phantom's started_at is newer (NEO-783)", () => {
  const phantom = { ...shard(6, "queued", null), id: 9001, started_at: "2026-12-10T15:00:30Z" };
  const real = { ...shard(6, "completed", "success"), id: 9002, started_at: "2026-12-10T15:00:00Z" };
  const jobs = [...eight(8).filter((j) => !j.name.includes("(6, 5)")), phantom, real, extra("completed", "success")]
    .map((j, i) => ({ id: 1000 + i, ...j }));
  const r = run({ 2: [jobs] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /collapsed duplicate job entries: E2E \/ shard-desktop \(6, 5\) x2/);
  assert.match(r.stdout, /shard-desktop \(6, 5\): success/);
  assert.equal(r.output, "all_success=true");
});

test("two completed same-named entries (a failure and a success) are not collapsed and refuse (NEO-783)", () => {
  const failed = { ...shard(6, "completed", "failure"), id: 9001 };
  const passed = { ...shard(6, "completed", "success"), id: 9002 };
  const jobs = [...eight(8).filter((j) => !j.name.includes("(6, 5)")), failed, passed, extra("completed", "success")];
  const r = run({ 2: [jobs] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /collapsed duplicate job entries/);
  assert.match(r.stdout + r.stderr, /matched 9 jobs.*expected exactly 8/);
});

test("a completed entry plus an in_progress duplicate is not collapsed and refuses (NEO-783)", () => {
  const live = { ...shard(6, "in_progress", null), id: 9001 };
  const done = { ...shard(6, "completed", "success"), id: 9002 };
  const jobs = [...eight(8).filter((j) => !j.name.includes("(6, 5)")), live, done, extra("completed", "success")];
  const r = run({ 2: [jobs] }, ["--timeout-min", "1"]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /collapsed duplicate job entries/);
  assert.match(r.stdout + r.stderr, /matched 9 jobs.*expected exactly 8/);
});

test("--jobs-out writes only the matched, de-duplicated jobs, with their steps (NEO-935)", () => {
  const steps = [{ name: "Run desktop shard 6/8", status: "completed", conclusion: "success" }];
  const phantom = { ...shard(6, "queued", null), id: 9001 };
  const real = { ...shard(6, "completed", "success"), id: 9002, steps };
  const jobs = [...eight(8).filter((j) => !j.name.includes("(6, 5)")), phantom, real,
    extra("completed", "success"), { name: "E2E / setup", status: "completed", conclusion: "success" }];
  const dir = mkdtempSync(join(tmpdir(), "nb-jobs-out-"));
  const file = join(dir, "jobs.json");
  const r = run({ 2: [jobs] }, ["--timeout-min", "1", "--jobs-out", file]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(written.length, 9, "8 shards and the extra job, no unmatched job, no phantom");
  assert.ok(!written.some((j) => j.name === "E2E / setup"));
  assert.deepEqual(written.find((j) => j.name === "E2E / shard-desktop (6, 5)").steps, steps);
});

test("--jobs-out leaves no file when the wait fails, not even an older one (NEO-935)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nb-jobs-out-"));
  const file = join(dir, "jobs.json");
  writeFileSync(file, "[]");
  const r = run({ 2: [eight(7)] }, ["--timeout-min", "0.02", "--jobs-out", file]);
  assert.equal(r.status, 1);
  assert.equal(existsSync(file), false);
  assert.equal(spawnSync("bash", [SCRIPT, "--jobs-out", ""], { encoding: "utf8" }).status, 2);
});

// NEO-935: seed-mobile's own wait for the desktop rescue, with the pattern,
// count and ceiling read out of e2e.yml so the workflow's strings are what run.
const workflow = (name) => readFileSync(join(REPO_ROOT, ".github/workflows", name), "utf8");
function rescueWait() {
  const e2e = workflow("e2e.yml");
  const from = e2e.indexOf("      - name: Wait for the desktop rescue\n");
  assert.notEqual(from, -1, "step not found");
  const step = e2e.slice(from, e2e.indexOf("      - name: Desktop pass result\n", from));
  const m = step.match(/--timeout-min (\d+) \\\n\s+--pattern '([^']+)' --count (\d+)\n/);
  assert.ok(m, "wait-for-jobs arguments not found");
  return { timeoutMin: Number(m[1]), patterns: ["--pattern", m[2], "--count", m[3]] };
}

test("the desktop rescue wait is green only on a rescue job that concluded success (NEO-935)", () => {
  const { patterns } = rescueWait();
  const wait = (name, conclusion) =>
    run({ 2: [[{ name, status: "completed", conclusion }]] }, ["--timeout-min", "1"], { patterns });
  for (const [name, conclusion, green] of [
    ["E2E / rescue-desktop / rescue", "success", "true"],
    ["rescue-desktop / rescue", "success", "true"],
    ["E2E / rescue-desktop / rescue", "failure", "false"],
    ["E2E / rescue-desktop / rescue", "cancelled", "false"],
    ["E2E / rescue-desktop", "skipped", "false"],
  ]) {
    const r = wait(name, conclusion);
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    assert.equal(r.output, `all_success=${green}`, `${name} ${conclusion}`);
  }
});

test("the desktop rescue wait outlasts the rescue job's own ceiling (NEO-935)", () => {
  const ceiling = Number(workflow("e2e-rescue.yml").match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]);
  assert.ok(ceiling > 0);
  assert.ok(rescueWait().timeoutMin > ceiling);
});
