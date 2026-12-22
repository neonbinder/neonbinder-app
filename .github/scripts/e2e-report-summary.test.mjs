// NEO-935: the `report` job's "Build combined summary" (inline Python in
// e2e.yml), run as written: a rescued test is counted on its own and never gets
// a green tick.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const e2e = readFileSync(join(REPO_ROOT, ".github/workflows/e2e.yml"), "utf8");

// The heredoc of the named step, without the block's indentation.
function summaryPython() {
  const from = e2e.indexOf("      - name: Build combined summary\n");
  assert.notEqual(from, -1, "step not found");
  const match = e2e.slice(from).match(/python3 - <<'PY'\n([\s\S]*?)\n {10}PY\n/);
  assert.ok(match, "heredoc not found");
  return match[1].split("\n").map((l) => l.replace(/^ {10}/, "")).join("\n");
}

const spec = (title, status) => ({ title, tests: [{ projectName: "e2e", results: [{ status, duration: 1000 }] }] });

function summarise(specs, rescued) {
  const dir = mkdtempSync(join(tmpdir(), "nb-summary-"));
  mkdirSync(join(dir, "merged"));
  writeFileSync(join(dir, "merged/results.json"), JSON.stringify({ suites: [{ file: "a.spec.ts", specs }] }));
  if (rescued) writeFileSync(join(dir, "merged/rescued.json"), JSON.stringify({ tests: rescued }));
  const r = spawnSync("python3", ["-I", "-"], { cwd: dir, input: summaryPython(), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(join(dir, "combined-summary.md"), "utf8");
  return { text, headline: text.split("\n")[2] };
}

const listed = [{ project: "e2e", file: "a.spec.ts", specTitle: "rescued one" }];

test("a rescued test is counted on its own, with a warning and no green tick", () => {
  const { text, headline } = summarise([spec("fine", "passed"), spec("rescued one", "failed")], listed);
  assert.match(headline, /^:warning: \*\*1 passed · 1 rescued on a fresh seed\*\* /);
  assert.doesNotMatch(text, /✅|❌|failed/);
  assert.match(text, /\| a\.spec\.ts :: rescued one \| e2e \| rescued on a fresh seed \|/);
});

test("a red test that was not rescued still fails the headline beside a rescued one", () => {
  const { headline } = summarise([spec("rescued one", "failed"), spec("real red", "failed")], listed);
  assert.match(headline, /^❌ \*\*0 passed · 1 rescued on a fresh seed · 1 failed\*\* /);
});

test("with no rescued list a red test is a failure and an all-green run is ticked", () => {
  assert.match(summarise([spec("rescued one", "failed")]).headline, /^❌ \*\*0 passed · 1 failed\*\* /);
  assert.match(summarise([spec("fine", "passed")]).headline, /^✅ \*\*1 passed\*\* /);
});
