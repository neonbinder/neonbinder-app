// NEO-935: the rescue's verdict (e2e-rescue.mjs). A real red must never count
// as green, so every test here that expects a refusal names the branch that
// must refuse. Each `ROW` comment is a row of the ticket's verdict table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPlan, judgeRescue, parseReport, readShardReports, scrub } from "./e2e-rescue.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "e2e-rescue.mjs");
const BOOT = "profile/worker-bootstrap.spec.ts";
const spec = (i) => `area/spec-${i}.spec.ts`;

// ─── builders ────────────────────────────────────────────────────────────────

const STATUS = { passed: "expected", "failed,failed": "unexpected", "failed,passed": "flaky" };

function one(project, title, results = ["passed"], status = STATUS[results.join()] ?? "unexpected") {
  return {
    title,
    project,
    status,
    results: results.map((s) => ({
      status: s,
      errors: s === "passed" || s === "skipped" ? [] : [{ message: `Error: ${title} was not visible` }],
    })),
  };
}

function suite(file, tests) {
  return {
    file,
    title: file,
    specs: tests.map((t) => ({
      title: t.title,
      file,
      tests: [{ projectName: t.project, status: t.status, expectedStatus: "passed", results: t.results }],
    })),
  };
}

function report(suites, extra = {}) {
  const all = [];
  const walk = (s) => {
    for (const sp of s.specs ?? []) all.push(...sp.tests);
    for (const child of s.suites ?? []) walk(child);
  };
  suites.forEach(walk);
  const count = (status) => all.filter((t) => t.status === status).length;
  return {
    errors: [],
    suites,
    stats: { expected: count("expected"), unexpected: count("unexpected"), flaky: count("flaky"), skipped: count("skipped") },
    ...extra,
  };
}

const job = (pass, i, conclusion) => ({
  name: `E2E / shard-${pass} (${i}, ${i - 1})`,
  status: "completed",
  conclusion,
  steps: [
    { name: "Set up job", status: "completed", conclusion: "success" },
    { name: "Download this run's shard timings (attempt 2 of 3)", status: "completed", conclusion: "skipped" },
    { name: `Run ${pass} shard ${i}/8`, status: "completed", conclusion },
    { name: "Upload shard report", status: "completed", conclusion: "success" },
  ],
});

const bootSuite = (results) => suite(BOOT, [one("bootstrap", "boot", results)]);

// A whole pass: 8 shards, one spec each, `red` the shard numbers that are red.
function world({ red = [3], pass = "desktop" } = {}) {
  const project = pass === "desktop" ? "e2e" : "e2e-mobile";
  const reports = new Map();
  const jobs = [];
  for (let i = 1; i <= 8; i++) {
    const results = red.includes(i) ? ["failed", "failed"] : ["passed"];
    reports.set(i, report([bootSuite(), suite(spec(i), [one(project, `feature ${i}`, results)])]));
    jobs.push(job(pass, i, red.includes(i) ? "failure" : "success"));
  }
  return { pass, project, shards: 8, attempt: 1, jobs, reports, planned: Array.from({ length: 8 }, (_, k) => spec(k + 1)) };
}

// Replace shard `i`'s report suites (boot kept unless given).
const reshard = (w, i, suites, extra) => w.reports.set(i, report(suites, extra));

const refuses = (fn, why, label) => assert.throws(fn, (e) => e.name === "Error" && why.test(e.message), label ?? String(why));

const setupReport = () => report([suite("setup.spec.ts", [one("setup", "seed")])]);
const rescueReport = (plan, over = {}) =>
  report([
    bootSuite(),
    ...plan.files.map((file) =>
      suite(
        file,
        plan.fileTests
          .map((key) => JSON.parse(key))
          .filter((k) => k[1] === file)
          .map((k) => one(plan.project, k.at(-1), over[k.at(-1)] ?? ["passed"])),
      ),
    ),
  ]);
const judgeArgs = (plan, over = {}) => ({ plan, setupReport: setupReport(), report: rescueReport(plan), exitCode: "0", ...over });

// ─── plan: eligible ──────────────────────────────────────────────────────────

// ROW: 1 or 2 red tests, all else complete -> eligible
test("one or two red tests on an otherwise complete pass are eligible", () => {
  const a = buildPlan(world({ red: [3] }));
  assert.equal(a.eligible, true);
  assert.deepEqual(a.files, [spec(3)]);
  assert.deepEqual(a.tests.map((t) => [t.project, t.file, t.title, t.firstError]), [
    ["e2e", spec(3), "feature 3", "Error: feature 3 was not visible"],
  ]);
  const b = buildPlan(world({ red: [3, 8], pass: "mobile" }));
  assert.deepEqual(b.files, [spec(3), spec(8)]);
  assert.deepEqual(b.tests.map((t) => t.project), ["e2e-mobile", "e2e-mobile"]);
});

test("a timed-out red, a green test that passed on its retry and a sibling in the red file are all understood", () => {
  const w = world({ red: [3] });
  reshard(w, 3, [bootSuite(["failed", "passed"]), suite(spec(3), [one("e2e", "slow", ["timedOut", "failed"]), one("e2e", "sibling", ["failed", "passed"])])]);
  const plan = buildPlan(w);
  assert.deepEqual(plan.tests.map((t) => t.title), ["slow"]);
  assert.equal(plan.fileTests.length, 2, "the green sibling must run again too");
});

test("describe blocks are part of a test's title and identity", () => {
  const w = world({ red: [2] });
  const nested = { file: spec(2), title: "group", specs: suite(spec(2), [one("e2e", "feature 2", ["failed", "failed"])]).specs };
  reshard(w, 2, [bootSuite(), { file: spec(2), title: spec(2), specs: [], suites: [nested] }]);
  const plan = buildPlan(w);
  assert.equal(plan.tests[0].title, "group › feature 2");
  assert.equal(plan.tests[0].specTitle, "feature 2");
  assert.deepEqual(JSON.parse(plan.tests[0].key), ["e2e", spec(2), "group", "feature 2"]);
});

// ─── plan: refusals ──────────────────────────────────────────────────────────

// ROW: All shards green -> as today, rescue skipped
test("an all-green pass is not eligible", () => {
  refuses(() => buildPlan(world({ red: [] })), /no shard failed/);
});

// ROW: 0 red but a shard failed -> red
test("a failed shard with no red test is refused", () => {
  const w = world({ red: [] });
  w.jobs[2] = job("desktop", 3, "failure");
  refuses(() => buildPlan(w), /shard 3 failed with no red test/);
});

// ROW: 3 or more red -> red
test("three or more red tests are refused, even in one file", () => {
  refuses(() => buildPlan(world({ red: [1, 2, 3] })), /3 red tests, more than 2/);
  const w = world({ red: [1] });
  reshard(w, 1, [bootSuite(), suite(spec(1), ["a", "b", "c"].map((t) => one("e2e", t, ["failed", "failed"])))]);
  refuses(() => buildPlan(w), /3 red tests, more than 2/);
});

// ROW: Job count or names wrong, or any conclusion other than success/failure -> red
test("a wrong job count, name, number or state is refused", () => {
  const cases = [
    [(w) => w.jobs.pop(), /expected 8 shard-desktop jobs/],
    [(w) => w.jobs.push(job("desktop", 9, "success")), /expected 8 shard-desktop jobs/],
    [(w) => (w.jobs = "not a list"), /expected 8 shard-desktop jobs/],
    [(w) => (w.jobs[0].name = "E2E / shard-mobile (1, 0)"), /unexpected job name/],
    [(w) => (w.jobs[0].name = "E2E / shard-desktop"), /unexpected job name/],
    [(w) => (w.jobs[0] = undefined), /unexpected job name/],
    [(w) => (w.jobs[1] = job("desktop", 1, "success")), /unexpected or repeated shard number 1/],
    [(w) => (w.jobs[1].name = "E2E / shard-desktop (9, 8)"), /unexpected or repeated shard number 9/],
    [(w) => (w.jobs[1].name = "E2E / shard-desktop (0, 1)"), /unexpected or repeated shard number 0/],
    [(w) => (w.jobs[4].status = "in_progress"), /shard 5 is not completed/],
    [(w) => (w.jobs[4].conclusion = "cancelled"), /shard 5 concluded cancelled/],
    [(w) => (w.jobs[2].conclusion = "cancelled"), /shard 3 concluded cancelled/],
    [(w) => (w.jobs[4].conclusion = "skipped"), /shard 5 concluded skipped/],
    [(w) => (w.jobs[4].conclusion = null), /shard 5 concluded null/],
    [(w) => (w.jobs[4].conclusion = "timed_out"), /shard 5 concluded timed_out/],
    [(w) => delete w.jobs[4].steps, /shard 5 lists no steps/],
  ];
  for (const [break_, why] of cases) {
    const w = world();
    break_(w);
    refuses(() => buildPlan(w), why);
  }
  // A standalone run lists the jobs without the caller's prefix.
  const bare = world();
  for (const j of bare.jobs) j.name = j.name.replace("E2E / ", "");
  assert.equal(buildPlan(bare).eligible, true);
});

// ROW: Failed shard whose only failed step isn't `Run <pass> shard i/8` -> red
test("a shard that failed anywhere but in its test run is refused", () => {
  const install = world();
  install.jobs[2].steps.splice(1, 0, { name: "Run ./.github/actions/web-deps", conclusion: "failure" });
  refuses(() => buildPlan(install), /shard 3 failed outside "Run desktop shard 3\/8"/);

  const elsewhere = world();
  elsewhere.jobs[2].steps[2].conclusion = "success";
  elsewhere.jobs[2].steps[3].conclusion = "failure";
  refuses(() => buildPlan(elsewhere), /failed outside/);

  const runAndAnother = world();
  runAndAnother.jobs[2].steps[3].conclusion = "failure";
  refuses(() => buildPlan(runAndAnother), /shard 3 failed outside/);

  const noFailedStep = world();
  noFailedStep.jobs[2].steps[2].conclusion = "success";
  refuses(() => buildPlan(noFailedStep), /failed outside/);

  const cancelledStep = world();
  cancelledStep.jobs[2].steps[2].conclusion = "cancelled";
  refuses(() => buildPlan(cancelledStep), /failed outside/);

  const noStep = world();
  noStep.jobs[2].steps.splice(2, 1);
  refuses(() => buildPlan(noStep), /shard 3 has no single "Run desktop shard 3\/8" step/);

  const twice = world();
  twice.jobs[2].steps.push({ ...twice.jobs[2].steps[2] });
  refuses(() => buildPlan(twice), /has no single/);

  const greenButNotRun = world();
  greenButNotRun.jobs[0].steps[2].conclusion = "skipped";
  refuses(() => buildPlan(greenButNotRun), /shard 1 is green but a step is not/);

  const greenButStepRed = world();
  greenButStepRed.jobs[0].steps[3].conclusion = "failure";
  refuses(() => buildPlan(greenButStepRed), /shard 1 is green but a step is not/);
});

test("a shard with any other step cancelled, unfinished or timed out is refused", () => {
  for (const conclusion of ["cancelled", null, "timed_out"]) {
    for (const [i, why] of [
      [0, /shard 1 is green but a step is not/],
      [2, /shard 3 failed outside "Run desktop shard 3\/8"/],
    ]) {
      const w = world();
      w.jobs[i].steps.push({ name: "Post Run x", status: "completed", conclusion });
      refuses(() => buildPlan(w), why, `shard ${i + 1} ${conclusion}`);
    }
  }
});

// ROW: Shard report missing, duplicated, unparseable, from another attempt, or
// with top-level errors -> red
test("a shard report that is missing, or has top-level errors or an unexpected shape, is refused", () => {
  const good = () => [bootSuite(), suite(spec(5), [one("e2e", "feature 5")])];
  const cases = [
    [(w) => w.reports.delete(5), /shard 5 report: not a report/],
    [(w) => w.reports.set(5, []), /shard 5 report: not a report/],
    [(w) => reshard(w, 5, good(), { errors: [{ message: "Worker teardown timeout" }] }), /1 top-level error/],
    [(w) => reshard(w, 5, good(), { errors: undefined }), /no errors list/],
    [(w) => (w.reports.get(5).suites = undefined), /no suites list/],
    [(w) => (w.reports.get(5).stats = undefined), /no stats/],
    [(w) => w.reports.get(5).stats.unexpected++, /the unexpected count does not match/],
    [(w) => delete w.reports.get(5).stats.skipped, /the skipped count does not match/],
    // A truncated list of suites, with the totals still those of the whole run.
    [(w) => w.reports.get(5).suites.pop(), /the expected count does not match/],
    [(w) => delete w.reports.get(5).suites[1].file, /a suite with no file/],
    [(w) => (w.reports.get(5).suites[1].suites = [{ file: "other.spec.ts", specs: [] }]), /a suite from another file/],
    [(w) => (w.reports.get(5).suites[1].suites = [null]), /unexpected suite/],
    [(w) => (w.reports.get(5).suites[1].suites = {}), /unexpected shape/],
    [(w) => (w.reports.get(5).suites[1].specs = {}), /unexpected shape/],
    [(w) => (w.reports.get(5).suites[1].specs[0].title = 7), /unexpected spec/],
    [(w) => (w.reports.get(5).suites[1].specs[0].file = "other.spec.ts"), /a spec from another file/],
    [(w) => (w.reports.get(5).suites[1].specs[0].tests = []), /a spec with no test/],
    [(w) => delete w.reports.get(5).suites[1].specs[0].tests[0].projectName, /unexpected test/],
    [(w) => delete w.reports.get(5).suites[1].specs[0].tests[0].results, /unexpected test/],
    [(w) => (w.reports.get(5).suites[1].specs[0].tests[0].results = [{}]), /unexpected result/],
    [(w) => (w.reports.get(5).suites[1].specs[0].tests[0].status = "new-kind"), /the expected count does not match/],
  ];
  for (const [break_, why] of cases) {
    const w = world();
    break_(w);
    refuses(() => buildPlan(w), why);
  }
  refuses(() => parseReport(report([suite(spec(1), [one("e2e", "x", ["passed"], "new-kind")])]), "r"), /unknown test status/);
  refuses(() => parseReport(report([suite(spec(1), [one("e2e", "x"), one("e2e", "x")])]), "r"), /a test listed twice/);
});

function downloads(reports, pass = "desktop", attempt = 1) {
  const dir = mkdtempSync(join(tmpdir(), "nb-rescue-dl-"));
  for (const [i, r] of reports) {
    const at = join(dir, `pw-report-${pass}-${i}-a${attempt}`, "report");
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "results.json"), JSON.stringify(r));
  }
  return dir;
}

// ROW: the same, on the downloaded folders
test("a downloaded report that is missing, duplicated, unreadable or from another attempt is refused", () => {
  const w = world();
  const read = (dir, attempt = 1) => readShardReports(dir, "desktop", 8, attempt);
  assert.equal(read(downloads(w.reports)).size, 8);

  // Other passes' and the seeds' reports beside them are not this pass's.
  const mixed = downloads(w.reports);
  for (const name of ["pw-report-mobile-1-a1", "pw-report-seed-a1", "pw-report-seed-mobile-a1"]) mkdirSync(join(mixed, name));
  assert.equal(read(mixed).size, 8);

  refuses(() => read(join(mixed, "nope")), /no downloaded reports/);

  const missing = downloads(w.reports);
  rmSync(join(missing, "pw-report-desktop-4-a1"), { recursive: true });
  refuses(() => read(missing), /shard 4 report is missing/);

  const noFile = downloads(w.reports);
  rmSync(join(noFile, "pw-report-desktop-4-a1", "report", "results.json"));
  refuses(() => read(noFile), /shard 4 report is missing/);

  const garbage = downloads(w.reports);
  writeFileSync(join(garbage, "pw-report-desktop-4-a1", "report", "results.json"), '{"suites": [');
  refuses(() => read(garbage), /shard 4 report is not JSON/);

  refuses(() => read(downloads(w.reports, "desktop", 1), 2), /is from another attempt/);
  const stale = downloads(w.reports, "desktop", 2);
  mkdirSync(join(stale, "pw-report-desktop-4-a1"));
  refuses(() => read(stale, 2), /pw-report-desktop-4-a1 is from another attempt/);

  for (const [extra, why] of [
    ["pw-report-desktop-04-a1", /duplicated or unknown shard report/],
    ["pw-report-desktop-9-a1", /duplicated or unknown shard report/],
    ["pw-report-desktop-0-a1", /duplicated or unknown shard report/],
    ["pw-report-desktop-4", /unexpected report folder/],
    ["pw-report-desktop-4-a1-copy", /unexpected report folder/],
  ]) {
    const dir = downloads(w.reports);
    mkdirSync(join(dir, extra));
    refuses(() => read(dir), why);
  }
});

// ROW: Green shard with a red test, or red shard with none -> red
test("a shard whose job and report disagree is refused", () => {
  const greenWithRed = world({ red: [3] });
  greenWithRed.jobs[5] = job("desktop", 6, "success");
  reshard(greenWithRed, 6, [bootSuite(), suite(spec(6), [one("e2e", "feature 6", ["failed", "failed"])])]);
  refuses(() => buildPlan(greenWithRed), /shard 6 is green but has a red test/);

  const redWithNone = world({ red: [3] });
  redWithNone.jobs[5] = job("desktop", 6, "failure");
  refuses(() => buildPlan(redWithNone), /shard 6 failed with no red test/);
});

// ROW: bootstrap missing or not passed in any shard -> red
test("a missing or failed bootstrap in any shard is refused", () => {
  for (const results of [["failed", "failed"], ["skipped"], [], ["passed", "passed"]]) {
    const w = world();
    reshard(w, 7, [bootSuite(results), suite(spec(7), [one("e2e", "feature 7")])]);
    refuses(() => buildPlan(w), /shard 7: bootstrap did not pass/, String(results));
  }
  const none = world();
  reshard(none, 7, [suite(spec(7), [one("e2e", "feature 7")])]);
  refuses(() => buildPlan(none), /shard 7: no bootstrap result/);
});

// ROW: Planned spec missing, extra, or in two shards -> red
test("a planned spec that is missing, an unplanned one, or one in two shards is refused", () => {
  const missing = world();
  missing.planned.push("area/never-ran.spec.ts");
  refuses(() => buildPlan(missing), /1 planned spec\(s\) produced no result, first: area\/never-ran\.spec\.ts/);

  const extra = world();
  extra.planned.splice(4, 1);
  refuses(() => buildPlan(extra), /shard 5: unplanned spec area\/spec-5\.spec\.ts/);

  const twice = world();
  reshard(twice, 6, [bootSuite(), suite(spec(6), [one("e2e", "feature 6")]), suite(spec(5), [one("e2e", "feature 5")])]);
  refuses(() => buildPlan(twice), /spec-5\.spec\.ts is in two shards/);

  const empty = world();
  empty.planned = [];
  refuses(() => buildPlan(empty), /no planned specs/);
});

test("a test of another project, or a pass that does not run its project, is refused", () => {
  const w = world();
  reshard(w, 5, [bootSuite(), suite(spec(5), [one("e2e-mobile", "feature 5")])]);
  refuses(() => buildPlan(w), /a test of project e2e-mobile/);
  refuses(() => buildPlan({ ...world(), project: "e2e-mobile" }), /pass desktop does not run project e2e-mobile/);
  refuses(() => buildPlan({ ...world(), pass: "setup", project: undefined }), /pass setup does not run project/);
});

// ROW: Test skipped, interrupted, without results, or red without exactly 2 results -> red
test("any test that did not plainly pass or fail twice is refused", () => {
  const shapes = [
    [["skipped"], "skipped"],
    [[], "skipped"],
    [[], "unexpected"],
    [[], "expected"],
    [["interrupted"], "unexpected"],
    [["failed", "interrupted"], "unexpected"],
    [["interrupted", "passed"], "flaky"],
    [["failed"], "unexpected"],
    [["failed", "failed", "failed"], "unexpected"],
    [["failed", "skipped"], "unexpected"],
    [["failed", "passed"], "unexpected"],
    [["passed", "passed"], "expected"],
    [["failed"], "expected"],
    [["failed", "failed"], "flaky"],
    [["passed"], "flaky"],
  ];
  for (const [results, status] of shapes) {
    const w = world({ red: [3] });
    w.jobs[4] = job("desktop", 5, "failure");
    reshard(w, 5, [bootSuite(), suite(spec(5), [one("e2e", "feature 5", results, status)])]);
    refuses(() => buildPlan(w), /shard 5: area\/spec-5\.spec\.ts is/, `${status} [${results}]`);
  }
  // test.fail(): an expected status other than "passed" is not a shape we know.
  for (const i of [3, 5]) {
    const w = world({ red: [3] });
    w.reports.get(i).suites[1].specs[0].tests[0].expectedStatus = "failed";
    refuses(() => buildPlan(w), new RegExp(`shard ${i}: area/spec-${i}\\.spec\\.ts is`));
  }
});

test("a retried pass of a test expected to fail is refused, not counted green", () => {
  const w = world({ red: [3] });
  reshard(w, 5, [bootSuite(), suite(spec(5), [one("e2e", "feature 5", ["failed", "passed"])])]);
  w.reports.get(5).suites[1].specs[0].tests[0].expectedStatus = "failed";
  refuses(() => buildPlan(w), /shard 5: area\/spec-5\.spec\.ts is flaky/);
});

// ROW: Unsafe or unplanned spec path -> red
test("a red spec whose path is not safe to hand to the test runner is refused", () => {
  for (const file of [
    "area/two words.spec.ts",
    "area/$(id).spec.ts",
    "area/a|b.spec.ts",
    "../outside.spec.ts",
    "area/a..b.spec.ts",
    "-x.spec.ts",
    "/abs.spec.ts",
    "area/.*\\.spec.ts",
    "area/spec-3.spec.tsx",
    "area/spec-3.ts",
    "area/x.spec.ts\nrm",
  ]) {
    const w = world({ red: [3] });
    w.planned[2] = file;
    reshard(w, 3, [bootSuite(), suite(file, [one("e2e", "feature 3", ["failed", "failed"])])]);
    refuses(() => buildPlan(w), /spec path is not safe/, file);
  }
});

// ─── judge ───────────────────────────────────────────────────────────────────

// ROW: Everything in the rescue passed once -> rescued
test("a rescue in which everything passed once is a rescue", () => {
  for (const red of [[3], [3, 8]]) assert.doesNotThrow(() => judgeRescue(judgeArgs(buildPlan(world({ red })))));
  assert.doesNotThrow(() => judgeRescue(judgeArgs(buildPlan(world()), { exitCode: "0\n" })));
});

// ROW: Rescue exits non-zero, has no report, or ran zero tests -> red
test("a rescue that exited non-zero, has no report or ran nothing is refused", () => {
  const plan = buildPlan(world());
  for (const exitCode of ["1", "130", "", undefined, "00", "0 1"]) {
    refuses(() => judgeRescue(judgeArgs(plan, { exitCode })), /did not exit 0/, String(exitCode));
  }
  refuses(() => judgeRescue(judgeArgs(plan, { report: undefined })), /rescue report: not a report/);
  refuses(() => judgeRescue(judgeArgs(plan, { report: report([]) })), /the rescue has no bootstrap result/);
  refuses(() => judgeRescue(judgeArgs(plan, { report: report([bootSuite()]) })), /ran zero tests/);
  const loadError = { ...rescueReport(plan), errors: [{ message: "SyntaxError" }] };
  refuses(() => judgeRescue(judgeArgs(plan, { report: loadError })), /top-level error/);
});

// ROW: Reset or `setup` fails -> red (the judge's half; the job's steps are wiring)
test("a rescue without a passing setup is refused", () => {
  const plan = buildPlan(world());
  const setup = (results) => report([suite("setup.spec.ts", [one("setup", "seed", results)])]);
  refuses(() => judgeRescue(judgeArgs(plan, { setupReport: undefined })), /setup report: not a report/);
  refuses(() => judgeRescue(judgeArgs(plan, { setupReport: report([]) })), /setup ran no test/);
  for (const results of [["failed"], ["skipped"], ["failed", "passed"]]) {
    refuses(() => judgeRescue(judgeArgs(plan, { setupReport: setup(results) })), /setup did not pass/, String(results));
  }
  const wrongProject = report([suite("setup.spec.ts", [one("e2e", "seed")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { setupReport: wrongProject })), /setup did not pass/);
});

// ROW: Rescue file set differs from the plan -> red
test("a rescue that ran a different set of files is refused", () => {
  const plan = buildPlan(world({ red: [3, 8] }));
  const only = report([bootSuite(), suite(spec(3), [one("e2e", "feature 3")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: only })), /a different set of files/);
  const more = rescueReport(plan);
  const extra = report([...more.suites, suite(spec(1), [one("e2e", "feature 1")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: extra })), /a different set of files/);
});

// ROW: A rescue test is skipped, retried or not passed, or a planned red test is absent -> red
test("a rescue test that did not pass first time, or an absent red test, is refused", () => {
  const plan = buildPlan(world());
  for (const results of [["failed"], ["skipped"], [], ["interrupted"], ["failed", "passed"], ["failed", "failed"], ["passed", "passed"]]) {
    const r = rescueReport(plan, { "feature 3": results });
    refuses(() => judgeRescue(judgeArgs(plan, { report: r })), /^rescue: area\/spec-3/, String(results));
  }
  const flakyBoot = report([bootSuite(["failed", "passed"]), suite(spec(3), [one("e2e", "feature 3")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: flakyBoot })), /^rescue: profile\/worker-bootstrap/);
  const noBoot = report([suite(spec(3), [one("e2e", "feature 3")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: noBoot })), /no bootstrap result/);
  const other = report([bootSuite(), suite(spec(3), [one("e2e-mobile", "feature 3")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: other })), /the rescue ran project e2e-mobile/);
  const renamed = report([bootSuite(), suite(spec(3), [one("e2e", "something else")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: renamed })), /a red test is absent/);
});

test("a rescue that left out, or added, another test of the red file is refused", () => {
  const w = world();
  reshard(w, 3, [bootSuite(), suite(spec(3), [one("e2e", "feature 3", ["failed", "failed"]), one("e2e", "sibling")])]);
  const plan = buildPlan(w);
  assert.doesNotThrow(() => judgeRescue(judgeArgs(plan)));
  const short = report([bootSuite(), suite(spec(3), [one("e2e", "feature 3")])]);
  refuses(() => judgeRescue(judgeArgs(plan, { report: short })), /a different set of tests/);
});

test("a plan that is not an eligible one is refused", () => {
  const plan = buildPlan(world());
  for (const bad of [
    null,
    { ...plan, eligible: false },
    { ...plan, eligible: "true" },
    { ...plan, pass: "seed" },
    { ...plan, project: "e2e-mobile" },
    { ...plan, tests: [] },
    { ...plan, tests: [...plan.tests, ...plan.tests, ...plan.tests] },
    { ...plan, files: [] },
    { ...plan, fileTests: undefined },
  ]) {
    refuses(() => judgeRescue({ ...judgeArgs(plan), plan: bad }), /no eligible plan/);
  }
});

// ─── error text ──────────────────────────────────────────────────────────────

test("error text is redacted in full before it is cut, and left out if redaction fails", () => {
  const out = scrub("\u001b[31mError\u001b[39m: POST https://abc-def-12.convex.cloud/x?token=abc for a@example.com on secret-name", ["secret-name"]);
  assert.doesNotMatch(out, /abc-def-12|token=abc|a@example\.com|secret-name|\u001b/);
  // An email straddling the cut must not be left half-masked.
  assert.doesNotMatch(scrub(`${"x ".repeat(296)}someone@example.com`), /someone/);
  assert.ok(scrub("y ".repeat(2000)).length <= 600);
  assert.equal(scrub("z".repeat(9000)), "[line truncated]");
  const broken = { stripAnsi: (s) => s, redactLiterals: (s) => s, redact: () => { throw new Error("no"); } };
  assert.equal(scrub("Error: private", [], broken), "");
  assert.equal(scrub("Error: private", [], null), "");
});

// ─── CLI ─────────────────────────────────────────────────────────────────────

const ENV = { GITHUB_RUN_ID: "99", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: "abc123" };

function cli(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    env: { PATH: process.env.PATH, ...ENV, ...env },
    encoding: "utf8",
  });
}

// A pass on disk as the jobs see it, with a rescue of it.
function disk(w = world()) {
  const dir = mkdtempSync(join(tmpdir(), "nb-rescue-cli-"));
  const put = (name, value) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  };
  for (const [i, r] of w.reports) put(`shards/pw-report-${w.pass}-${i}-a1/report/results.json`, r);
  put("jobs.json", w.jobs);
  put("planned.txt", `${w.planned.join("\n")}\n`);
  const at = (name) => join(dir, name);
  const planArgs = (command, extra) => [
    command, "--pass", w.pass, "--project", w.project, "--shards", "8", "--attempt", "1",
    "--jobs", at("jobs.json"), "--reports", at("shards"), "--planned", at("planned.txt"), ...extra,
  ];
  const json = (name) => JSON.parse(readFileSync(at(name), "utf8"));
  return { dir, at, put, json, w, planArgs };
}

const folder = "rescue/pw-rescue-desktop-a1";

function rescued(d = disk()) {
  const plan = cli(d.planArgs("plan", ["--out", d.at(`${folder}/plan.json`)]));
  assert.equal(plan.status, 0, plan.stderr);
  const p = d.json(`${folder}/plan.json`);
  d.put(`${folder}/setup/results.json`, setupReport());
  d.put(`${folder}/report/results.json`, rescueReport(p));
  d.put(`${folder}/exit-code`, "0\n");
  return d;
}
const judge = (d) =>
  cli([
    "judge", "--plan", d.at(`${folder}/plan.json`), "--setup-report", d.at(`${folder}/setup/results.json`),
    "--report", d.at(`${folder}/report/results.json`), "--exit-code", d.at(`${folder}/exit-code`),
    "--out", d.at(`${folder}/verdict.json`),
  ], { GITHUB_STEP_SUMMARY: d.at("summary.md") });
const confirm = (d, env) => cli(d.planArgs("confirm", ["--rescue", d.at("rescue"), "--out", d.at("rescued.json")]), env);

test("plan prints only eligible= and reason= for the step output", () => {
  const d = disk();
  const r = cli(d.planArgs("plan", ["--out", d.at("plan.json")]), { GITHUB_STEP_SUMMARY: d.at("summary.md") });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "eligible=true\nreason=1 red test(s) on an otherwise complete desktop pass\n");
  assert.match(readFileSync(d.at("summary.md"), "utf8"), /Rescue \(desktop\): eligible/);

  const three = disk(world({ red: [1, 2, 3] }));
  const no = cli(three.planArgs("plan", ["--out", three.at("plan.json")]));
  assert.equal(no.status, 0);
  assert.equal(no.stdout, "eligible=false\nreason=3 red tests, more than 2\n");
  assert.equal(three.json("plan.json").files, undefined, "an ineligible plan lists nothing to run");
});

test("plan is not eligible on a missing or unreadable input, and a report cannot add an output line", () => {
  for (const [name, content] of [["jobs.json", "nope"], ["planned.txt", "\n"]]) {
    const d = disk();
    d.put(name, content);
    const r = cli(d.planArgs("plan", ["--out", d.at("plan.json")]));
    assert.match(r.stdout, /^eligible=false\nreason=[^\n]+\n$/, name);
  }
  const w = world();
  w.jobs[0].name = "x\neligible=true\n##[add-mask]y";
  const d = disk(w);
  const r = cli(d.planArgs("plan", ["--out", d.at("plan.json")]));
  assert.match(r.stdout, /^eligible=false\nreason=[^\n]+\n$/);
  assert.doesNotMatch(r.stdout, /##\[/);
});

test("plan's reason is fenced in the step summary, so its text cannot become Markdown", () => {
  const w = world();
  w.jobs[0].name = "x [click](https://example.invalid) ```\r\n```\u2028![i](https://example.invalid/i.png)";
  const d = disk(w);
  const r = cli(d.planArgs("plan", ["--out", d.at("plan.json")]), { GITHUB_STEP_SUMMARY: d.at("summary.md") });
  assert.equal(r.status, 0, r.stderr);
  const lines = readFileSync(d.at("summary.md"), "utf8").split(/\r\n|\r|\n|\u2028|\u2029/);
  // Blank, fence, one line holding the whole reason, fence: nothing in it can close the fence.
  assert.equal(lines.length, 5, JSON.stringify(lines));
  assert.deepEqual([lines[0], lines[1], lines[3], lines[4]], ["", "```", "```", ""]);
  assert.match(lines[2], /^Rescue \(desktop\): not eligible: unexpected job name: x \[click\]/);
});

test("judge writes the verdict, prints one E2E-RESCUE line and exits 0 only when rescued", () => {
  const d = rescued();
  const r = judge(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const verdict = d.json(`${folder}/verdict.json`);
  assert.deepEqual(verdict, {
    run_id: "99",
    attempt: 1,
    sha: "abc123",
    pass: "desktop",
    rescued: true,
    reason: "every red test passed once on a fresh seed",
    tests: [{ project: "e2e", file: spec(3), title: "feature 3", firstError: "Error: feature 3 was not visible" }],
  });
  assert.equal(r.stdout, `E2E-RESCUE ${JSON.stringify(verdict)}\n`);
  assert.match(readFileSync(d.at("summary.md"), "utf8"), /E2E-RESCUE \{"run_id":"99"/);

  for (const [name, content] of [
    [`${folder}/exit-code`, "1\n"],
    [`${folder}/report/results.json`, "{"],
    [`${folder}/setup/results.json`, "{"],
    [`${folder}/plan.json`, "{"],
  ]) {
    const bad = rescued();
    bad.put(name, content);
    assert.equal(judge(bad).status, 1, name);
    assert.equal(bad.json(`${folder}/verdict.json`).rescued, false, name);
  }
});

// ─── confirm (the gate's own re-check) ───────────────────────────────────────

test("confirm agrees with a good rescue and writes the rescued list", () => {
  const d = rescued();
  assert.equal(judge(d).status, 0);
  const r = confirm(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(d.json("rescued.json"), {
    tests: [
      { pass: "desktop", project: "e2e", file: spec(3), title: "feature 3", specTitle: "feature 3", firstError: "Error: feature 3 was not visible" },
    ],
  });
  // The second pass is added to the same list.
  assert.equal(confirm(d).status, 0);
  assert.equal(d.json("rescued.json").tests.length, 2);
});

// ROW: Gate's own re-check disagrees with the rescue -> red
test("confirm fails, and writes no list, when the gate disagrees with the rescue", () => {
  const breaks = [
    ["no rescue artifact", (d) => rmSync(d.at("rescue"), { recursive: true }), /the rescue's plan is missing/],
    ["no verdict", (d) => rmSync(d.at(`${folder}/verdict.json`)), /the rescue's verdict is missing/],
    ["verdict not rescued", (d) => d.put(`${folder}/verdict.json`, { ...d.json(`${folder}/verdict.json`), rescued: false }), /not a rescue of this run/],
    ["verdict of the other pass", (d) => d.put(`${folder}/verdict.json`, { ...d.json(`${folder}/verdict.json`), pass: "mobile" }), /not a rescue of this run/],
    ["verdict of another attempt", (d) => d.put(`${folder}/verdict.json`, { ...d.json(`${folder}/verdict.json`), attempt: 2 }), /not a rescue of this run/],
    ["verdict of another run", (d) => d.put(`${folder}/verdict.json`, { ...d.json(`${folder}/verdict.json`), run_id: "1" }), /not a rescue of this run/],
    ["verdict of another commit", (d) => d.put(`${folder}/verdict.json`, { ...d.json(`${folder}/verdict.json`), sha: "def" }), /not a rescue of this run/],
    ["a different red list", (d) => {
      const plan = d.json(`${folder}/plan.json`);
      d.put(`${folder}/plan.json`, { ...plan, tests: [{ ...plan.tests[0], key: '["e2e","other"]' }] });
    }, /red list differs/],
    ["the gate sees another red test", (d) => {
      d.put("shards/pw-report-desktop-5-a1/report/results.json",
        report([bootSuite(), suite(spec(5), [one("e2e", "feature 5", ["failed", "failed"])])]));
      const jobs = d.w.jobs.slice();
      jobs[4] = job("desktop", 5, "failure");
      d.put("jobs.json", jobs);
    }, /red list differs/],
    ["the gate is not eligible", (d) => rmSync(d.at("shards/pw-report-desktop-2-a1"), { recursive: true }), /shard 2 report is missing/],
    ["the rescue report is red", (d) => d.put(`${folder}/report/results.json`, rescueReport(d.json(`${folder}/plan.json`), { "feature 3": ["failed"] })), /rescue: area/],
    ["the rescue exited 1", (d) => d.put(`${folder}/exit-code`, "1"), /did not exit 0/],
    ["setup red", (d) => d.put(`${folder}/setup/results.json`, report([suite("setup.spec.ts", [one("setup", "seed", ["failed"])])])), /setup did not pass/],
    ["a malformed earlier list", (d) => d.put("rescued.json", { tests: "x" }), /the rescued list is malformed/],
  ];
  for (const [label, break_, why] of breaks) {
    const d = rescued();
    assert.equal(judge(d).status, 0, label);
    break_(d);
    const r = confirm(d);
    assert.equal(r.status, 1, label);
    assert.match(r.stderr, why, label);
    if (label !== "a malformed earlier list") assert.equal(existsSync(d.at("rescued.json")), false, label);
  }
  // Same run, gate on a later attempt: the rescue artifact does not count.
  const d = rescued();
  judge(d);
  assert.equal(confirm(d, { GITHUB_SHA: "other" }).status, 1);
});

test("confirm judges the rescue against its own plan, not the rescue's", () => {
  const w = world();
  reshard(w, 3, [bootSuite(), suite(spec(3), [one("e2e", "feature 3", ["failed", "failed"]), one("e2e", "sibling")])]);
  const d = rescued(disk(w));
  // The rescue's plan and report agree with each other, and leave a test out.
  const theirs = d.json(`${folder}/plan.json`);
  const cut = { ...theirs, fileTests: theirs.fileTests.filter((k) => !k.includes("sibling")) };
  d.put(`${folder}/plan.json`, cut);
  d.put(`${folder}/report/results.json`, rescueReport(cut));
  assert.equal(judge(d).status, 0);
  const r = confirm(d);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a different set of tests/);
  assert.equal(existsSync(d.at("rescued.json")), false);
});

test("a bad command line exits 2", () => {
  for (const args of [[], ["plan"], ["nope", "--pass", "desktop"], ["judge", "--plan"], ["judge", "plan", "x"]]) {
    assert.equal(cli(args).status, 2, args.join(" "));
  }
  const d = disk();
  assert.equal(cli(d.planArgs("plan", ["--out", d.at("p.json"), "--extra", "1"])).status, 2);
  const zero = d.planArgs("plan", ["--out", d.at("p.json")]);
  zero[zero.indexOf("--shards") + 1] = "0";
  assert.match(cli(zero).stdout, /eligible=false\nreason=shards is not a positive number/);
});
