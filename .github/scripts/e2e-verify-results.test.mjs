// NEO-935: the `e2e` gate's "Verify results" (e2e-verify-results.py), with the
// rescued list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "e2e-verify-results.py");

const result = (projectName, status) => ({
  projectName,
  status: status === "passed" ? "expected" : status === "skipped" ? "skipped" : "unexpected",
  results: [{ status }],
});
const suite = (file, title, project, status) => ({ file, specs: [{ title, tests: [result(project, status)] }] });

// `red` lists "project file" pairs that are failed in the merged report.
function verify({ red = [], rescued, raw, env = {}, extra = [], planned = "a.spec.ts\nb.spec.ts\n" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nb-verify-"));
  const w = (name, content) => writeFileSync(join(dir, name), content);
  const suites = [suite("setup.spec.ts", "seed", "setup", "passed"), suite("setup.spec.ts", "seed again", "setup", "passed")];
  for (const project of ["e2e", "e2e-mobile"]) {
    for (const file of ["a.spec.ts", "b.spec.ts"]) {
      suites.push(suite(file, "t", project, red.includes(`${project} ${file}`) ? "failed" : "passed"));
    }
  }
  w("results.json", JSON.stringify({ suites: [...suites, ...extra] }));
  w("projects.txt", "e2e\ne2e-mobile\n");
  w("planned-e2e.txt", planned);
  w("planned-e2e-mobile.txt", "a.spec.ts\nb.spec.ts\n");
  if (rescued) w("rescued.json", JSON.stringify({ tests: rescued }));
  if (raw !== undefined) w("rescued.json", raw);
  return spawnSync("python3", ["-I", SCRIPT, "results.json", "projects.txt", "rescued.json"], {
    cwd: dir,
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  });
}

const entry = (project, file, specTitle = "t") => ({ project, file, specTitle, title: specTitle });

// ROW: All shards green -> as today
test("an all-green report passes with no rescued list", () => {
  const r = verify();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /All planned specs ran and passed on e2e, e2e-mobile\./);
  assert.match(r.stdout, /e2e planned=2 · e2e-mobile planned=2 · e2e tests reported=2 · e2e-mobile tests reported=2 · missing=0/);
});

test("a red test with no rescued list is red, as before", () => {
  const r = verify({ red: ["e2e a.spec.ts"] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::\[e2e\] a\.spec\.ts :: t -> failed/);
});

test("red tests that are all on the rescued list pass", () => {
  const r = verify({
    red: ["e2e a.spec.ts", "e2e-mobile b.spec.ts"],
    rescued: [entry("e2e", "a.spec.ts"), entry("e2e-mobile", "b.spec.ts")],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rescued on a fresh seed: \[e2e\] a\.spec\.ts :: t/);
});

// ROW: Bad test not in the confirmed list, or listed test not bad -> red
test("a red test that is not on the list is red", () => {
  for (const other of [entry("e2e-mobile", "a.spec.ts"), entry("e2e", "b.spec.ts"), entry("e2e", "a.spec.ts", "other")]) {
    const r = verify({ red: ["e2e a.spec.ts"], rescued: [other] });
    assert.equal(r.status, 1, JSON.stringify(other));
    assert.match(r.stdout, /::error::\[e2e\] a\.spec\.ts :: t -> failed/);
  }
  // One listing excuses one result, not every test of the same name.
  const twice = verify({
    red: ["e2e a.spec.ts"],
    rescued: [entry("e2e", "a.spec.ts")],
    extra: [suite("a.spec.ts", "t", "e2e", "failed")],
  });
  assert.equal(twice.status, 1);
  assert.match(twice.stdout, /::error::\[e2e\] a\.spec\.ts :: t -> failed/);
});

test("a listed test that is not red is red", () => {
  const r = verify({ rescued: [entry("e2e", "a.spec.ts")] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::listed as rescued but not red in the merged report: \[e2e\] a\.spec\.ts/);
});

test("a skipped test is not excused unless listed, and a listed list cannot hide a missing spec", () => {
  const skipped = verify({ extra: [suite("a.spec.ts", "skip me", "e2e", "skipped")] });
  assert.equal(skipped.status, 1);
  const missing = verify({ rescued: [entry("e2e", "c.spec.ts")] });
  assert.equal(missing.status, 1);
});

test("a rescued entry does not stand in for a planned spec that produced no result", () => {
  const r = verify({ planned: "a.spec.ts\nb.spec.ts\nc.spec.ts\n", rescued: [entry("e2e", "c.spec.ts")] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::planned spec produced no result on \[e2e\]: c\.spec\.ts/);
});

test("an unreadable or malformed rescued list is red", () => {
  for (const raw of ["{", "[]", '{"tests":[{}]}', '{"tests":[{"project":1,"file":"a","specTitle":"t"}]}', '{"tests":"x"}']) {
    const r = verify({ raw });
    assert.equal(r.status, 1, raw);
    assert.match(r.stdout, /the rescued list could not be read/);
  }
});

// ROW: `FAIL_FAST=1` with a rescued list -> list ignored, red
test("with FAIL_FAST the list is ignored and the run is red", () => {
  const r = verify({ red: ["e2e a.spec.ts"], rescued: [entry("e2e", "a.spec.ts")], env: { FAIL_FAST: "1" } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /the list is ignored/);
  assert.match(r.stdout, /::error::\[e2e\] a\.spec\.ts :: t -> failed/);
  // Red even when nothing is left to report but the list itself.
  const clean = verify({ rescued: [entry("e2e", "a.spec.ts")], env: { FAIL_FAST: "1" } });
  assert.equal(clean.status, 1);
  assert.match(clean.stdout, /the list is ignored/);
});
