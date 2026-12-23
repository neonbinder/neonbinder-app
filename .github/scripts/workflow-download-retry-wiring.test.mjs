// NEO-934 (and NEO-910): structural pins for the three-attempt downloads and
// the three-attempt checkouts of the two verdict jobs (e2e gate, CI Gate). A dropped connection to GitHub must not
// red a green run, and the retries must not be able to turn a red run green:
// every attempt but the last is continue-on-error, so a wrong `if:` on the next
// one would leave the job passing with nothing downloaded. These read the
// workflow text (no YAML parser is a dependency of this runner), like
// workflow-e2e-inert-wiring.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readLines = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8").split("\n");
const pipeline = readLines(".github/workflows/pr-pipeline.yml");
const e2e = readLines(".github/workflows/e2e.yml");
const rescue = readLines(".github/workflows/e2e-rescue.yml");

const indentOf = (l) => l.length - l.trimStart().length;
const blank = (l) => l.trim() === "" || l.trim().startsWith("#");

// The lines of top-level job `name` (comments inside included).
function jobLines(lines, name) {
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} not found`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (!blank(lines[i]) && indentOf(lines[i]) <= 2) { end = i; break; }
  }
  return lines.slice(start, end);
}

// The job's steps in order: each one's single-line keys and its `with:` block.
function jobSteps(lines, name) {
  const job = jobLines(lines, name).filter((l) => !blank(l));
  const from = job.findIndex((l) => l === "    steps:");
  assert.notEqual(from, -1, `job ${name} has no steps:`);
  const chunks = [];
  for (const l of job.slice(from + 1)) {
    if (/^ {6}- /.test(l)) chunks.push([`        ${l.slice(8)}`]);
    else chunks.at(-1).push(l);
  }
  return chunks.map((chunk) => {
    const step = {};
    const withLines = [];
    let key;
    for (const l of chunk) {
      const m = l.match(/^ {8}([A-Za-z-]+):\s*(.*)$/);
      if (m) { key = m[1]; step[key] = m[2]; }
      else if (key === "with") withLines.push(l.trim());
    }
    step.with = withLines.join("\n");
    return step;
  });
}

const DOWNLOAD = /^actions\/download-artifact@[0-9a-f]{40} /;
const CHECKOUT = /^actions\/checkout@[0-9a-f]{40} /;
const TIMINGS_FRESH = "needs.timings.outputs.fresh == 'true'";

const CHAINS = [
  { label: "shard-desktop timings download", lines: e2e, job: "shard-desktop", action: DOWNLOAD, id: "timings_dl", firstIf: TIMINGS_FRESH },
  { label: "shard-mobile timings download", lines: e2e, job: "shard-mobile", action: DOWNLOAD, id: "timings_dl", firstIf: TIMINGS_FRESH },
  { label: "e2e gate checkout", lines: e2e, job: "e2e", action: CHECKOUT, id: "verdict_checkout" },
  { label: "e2e gate report download", lines: e2e, job: "e2e", action: DOWNLOAD, id: "reports_dl" },
  { label: "web-unit blob download", lines: pipeline, job: "web-unit", action: DOWNLOAD, id: "blobs_dl" },
  { label: "rescue shard report download", lines: rescue, job: "rescue", action: DOWNLOAD, id: "shards_dl" },
  { label: "CI Gate checkout", lines: pipeline, job: "ci-gate", action: CHECKOUT, id: "gate_checkout" },
];

for (const { label, lines, job, action, id, firstIf } of CHAINS) {
  test(`${label}: three attempts, each retry only after the one before failed, and the last can fail the job`, () => {
    const steps = jobSteps(lines, job);
    const at = steps.findIndex((s) => s.id === `${id}_1`);
    assert.notEqual(at, -1, `${job}: no step with id ${id}_1`);
    // Adjacent: nothing may read the download between two attempts.
    const [first, pause2, second, pause3, third] = steps.slice(at, at + 5);
    assert.ok(third, `${job}: fewer than five steps from ${id}_1`);

    const failed1 = `steps.${id}_1.outcome == 'failure'`;
    const failed2 = `steps.${id}_2.outcome == 'failure'`;
    // `outcome`, never `conclusion`: under continue-on-error the conclusion is
    // 'success', and the retry would never run.
    assert.equal(first.if, firstIf, "attempt 1 keeps its own condition");
    assert.equal(pause2.if, failed1, "pause before attempt 2");
    assert.equal(second.id, `${id}_2`, "attempt 2 id");
    assert.equal(second.if, failed1, "attempt 2 condition");
    assert.equal(pause3.if, failed2, "pause before attempt 3");
    assert.equal(third.if, failed2, "attempt 3 condition");
    for (const pause of [pause2, pause3]) assert.match(pause.run ?? "", /^sleep [1-9]\d*$/);

    assert.equal(first["continue-on-error"], "true", "attempt 1 is tolerated");
    assert.equal(second["continue-on-error"], "true", "attempt 2 is tolerated");
    assert.equal(third["continue-on-error"], undefined, "attempt 3 must fail the job");

    for (const attempt of [first, second, third]) {
      assert.match(attempt.uses ?? "", action);
      assert.equal(attempt.uses, first.uses, "same pin on every attempt");
      assert.equal(attempt.with, first.with, "same inputs on every attempt");
    }
    assert.ok(first.with.length > 0, "inputs were read");
    assert.equal(steps.filter((s) => action.test(s.uses ?? "")).length, 3, `${job}: exactly the three attempts`);
  });
}

// A tolerated job would stay green however its attempts ended, and "Shard jobs"
// runs `always()`, so a tolerated one would drop the gate's shard verdict.
test("no job with a retry chain is tolerated, and neither is the e2e gate's Shard jobs step", () => {
  for (const { lines, job } of CHAINS) {
    const tolerated = jobLines(lines, job).filter((l) => /^ {4}continue-on-error:/.test(l));
    assert.deepEqual(tolerated, [], `${job}: job-level continue-on-error`);
  }
  const shard = jobSteps(e2e, "e2e").find((s) => s.name === "Shard jobs");
  assert.ok(shard, "e2e: step \"Shard jobs\" not found");
  assert.equal(shard["continue-on-error"], undefined, "Shard jobs continue-on-error");
});

// What makes "all three failed" red: the steps that use the result carry no
// status function, so they are skipped, and none of them is tolerated.
test("the steps that consume each download or checkout run only while the job is green", () => {
  const consumers = [
    [e2e, "shard-desktop", "Use this run's shard timings", TIMINGS_FRESH],
    [e2e, "shard-mobile", "Use this run's shard timings", TIMINGS_FRESH],
    [e2e, "e2e", "Upstream jobs", undefined],
    [e2e, "e2e", "Merge reports", undefined],
    [rescue, "rescue", "Decide whether the pass can be rescued", undefined],
    [e2e, "e2e", "Verify results", undefined],
    [pipeline, "web-unit", "Count the blob reports", undefined],
    [pipeline, "web-unit", "Merge the shard reports", undefined],
    [pipeline, "web-unit", "Verify test completeness (NEO-164)", undefined],
    [pipeline, "ci-gate", "Aggregate required-check verdict", undefined],
  ];
  for (const [lines, job, name, cond] of consumers) {
    const step = jobSteps(lines, job).find((s) => s.name === name);
    assert.ok(step, `${job}: step "${name}" not found`);
    assert.equal(step.if, cond, `${job}: "${name}" if`);
    assert.equal(step["continue-on-error"], undefined, `${job}: "${name}" continue-on-error`);
  }
});

// The e2e gate runs its `run:` steps in apps/web, which is missing until a
// checkout succeeds. A pause that failed there would skip every later attempt.
test("the pauses between e2e gate checkouts run from the workspace root", () => {
  assert.ok(jobLines(e2e, "e2e").includes("        working-directory: apps/web"), "the job still defaults to apps/web");
  const steps = jobSteps(e2e, "e2e");
  for (const n of [2, 3]) {
    const pause = steps.find((s) => s.name === `Pause before verdict checkout attempt ${n}`);
    assert.ok(pause, `pause before attempt ${n} not found`);
    assert.equal(pause["working-directory"], "${{ github.workspace }}", `pause before attempt ${n}`);
  }
});

test("CI Gate has time for three checkout attempts", () => {
  const timeout = jobLines(pipeline, "ci-gate").find((l) => /^ {4}timeout-minutes:/.test(l));
  assert.ok(Number(timeout?.split(":")[1]) >= 5, `ci-gate ${timeout}`);
});

// A hung fetch must end that attempt, not run out the job's clock. The last
// attempt takes whatever time the job has left.
test("the first two CI Gate checkouts stop at a minute", () => {
  const steps = jobSteps(pipeline, "ci-gate");
  const limits = ["gate_checkout_1", "gate_checkout_2"].map((id) => steps.find((s) => s.id === id)?.["timeout-minutes"]);
  assert.deepEqual(limits, ["1", "1"]);
  const third = steps.find((s) => s.name === "Checkout the gate scripts (attempt 3 of 3)");
  assert.ok(third, "attempt 3 not found");
  assert.equal(third["timeout-minutes"], undefined, "attempt 3");
});
