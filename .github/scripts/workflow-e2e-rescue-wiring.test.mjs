// NEO-935: structural pins for the fresh-seed rescue (e2e.yml, e2e-rescue.yml
// and CI Gate's inputs). The verdict logic is tested in the scripts' own tests;
// these hold the wiring that makes a red stay red. They read the workflow text
// (no YAML parser is a dependency of this runner), like
// workflow-e2e-inert-wiring.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (name) => readFileSync(join(REPO_ROOT, ".github/workflows", name), "utf8");
const e2e = read("e2e.yml");
const rescue = read("e2e-rescue.yml");
const pipeline = read("pr-pipeline.yml");

// The text of top-level job `name`, comment lines dropped.
function job(text, name) {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `job ${name} not found`);
  let end = start + 1;
  while (end < lines.length && !/^( {2})?[A-Za-z0-9_-]+:/.test(lines[end])) end++;
  return lines.slice(start, end).filter((l) => !l.trim().startsWith("#")).join("\n");
}

// A job's steps as text, in order.
const steps = (text, name) => job(text, name).split(/\n(?= {6}- )/).slice(1);
function step(text, jobName, title) {
  const found = steps(text, jobName).filter((s) => s.includes(`name: ${title}\n`) || s.endsWith(`name: ${title}`));
  assert.equal(found.length, 1, `${jobName}: step "${title}"`);
  return found[0];
}
const at = (text, needle) => {
  const i = text.indexOf(needle);
  assert.notEqual(i, -1, `not found: ${needle}`);
  return i;
};

const SECRETS = [
  "CONVEX_PREVIEW_DEPLOY_KEY",
  "GCP_SERVICE_ACCOUNT_DEPLOYER_DEV",
  "GCP_WIF_PROVIDER_DEV",
  "VERCEL_AUTOMATION_BYPASS_SECRET",
];

for (const [pass, project, needs, since, when] of [
  [
    "desktop", "e2e", "[setup, seed, shard-desktop]", "needs.seed.outputs.seed_since_ms",
    "${{ !cancelled() && needs.setup.result == 'success' && needs.seed.result == 'success' && needs.shard-desktop.result != 'success' }}",
  ],
  [
    "mobile", "e2e-mobile", "[setup, seed-mobile, shard-mobile]", "needs.seed-mobile.outputs.seed_since_ms",
    "${{ !cancelled() && needs.setup.result == 'success' && needs.seed-mobile.result == 'success' && needs.seed-mobile.outputs.desktop_green == 'true' && needs.shard-mobile.result != 'success' }}",
  ],
]) {
  test(`e2e.yml rescue-${pass} calls the rescue after its shards, only on a pass that is not green`, () => {
    const j = job(e2e, `rescue-${pass}`);
    assert.ok(j.includes(`    needs: ${needs}\n`), "needs");
    // The whole expression: one `||` in place of an `&&` runs it on a green pass.
    assert.equal(j.match(/^ {4}if: (.*)$/m)?.[1], when);
    assert.ok(j.includes("    uses: ./.github/workflows/e2e-rescue.yml\n"));
    // seed-mobile waits for `rescue-desktop / rescue`: no display name.
    assert.doesNotMatch(j, /^ {4}name:/m);
    for (const line of [`pass: ${pass}`, `project: ${project}`, `seed_since_ms: \${{ ${since} }}`]) {
      assert.ok(j.includes(`      ${line}\n`), line);
    }
    // Secrets by name, never inherited, and no team token.
    const passed = [...j.matchAll(/^ {6}([A-Z0-9_]+): \$\{\{ secrets\.\1 \}\}$/gm)].map((m) => m[1]);
    assert.deepEqual(passed.sort(), SECRETS);
    assert.doesNotMatch(j, /inherit|CONVEX_ACCESS_TOKEN/);
    assert.match(j, /permissions:\n {6}contents: read\n {6}actions: read\n {6}id-token: write\n/);
    assert.doesNotMatch(j, /continue-on-error/);
  });
}

test("e2e.yml exports the gate job's own result and whether it rescued", () => {
  const head = e2e.slice(0, at(e2e, "\n  workflow_dispatch:"));
  assert.match(head, /\n {4}outputs:\n {6}gate_result:\n[^\n]*\n {8}value: \$\{\{ jobs\.e2e\.result \}\}\n {6}rescued:\n[^\n]*\n {8}value: \$\{\{ jobs\.e2e\.outputs\.rescued \}\}(\n|$)/);
  assert.match(job(e2e, "e2e"), /\n {4}outputs:\n {6}rescued: \$\{\{ steps\.publish\.outputs\.rescued \}\}\n/);
});

test("CI Gate reads both outputs of the e2e workflow", () => {
  assert.ok(pipeline.includes("          R_E2E_GATE: ${{ needs.e2e.outputs.gate_result }}\n"));
  assert.ok(pipeline.includes("          R_E2E_RESCUED: ${{ needs.e2e.outputs.rescued }}\n"));
});

test("no shard or gate job is tolerated as a whole", () => {
  for (const name of ["shard-desktop", "shard-mobile", "seed-mobile", "e2e"]) {
    assert.doesNotMatch(job(e2e, name), /^ {4}continue-on-error:/m, name);
  }
});

test("the gate confirms a rescue itself, before judging, and publishes only after every check passed", () => {
  const confirm = step(e2e, "e2e", "Confirm the rescue");
  assert.match(confirm, /if: needs\.rescue-desktop\.result == 'success' \|\| needs\.rescue-mobile\.result == 'success'\n/);
  assert.match(confirm, /set -euo pipefail/);
  assert.match(confirm, /e2e-rescue\.mjs" confirm /);
  assert.match(confirm, /--reports pw-all /);
  assert.match(confirm, /--rescue pw-rescue --out pw-merged\/rescued\.json/);

  const publish = step(e2e, "e2e", "Publish the verdict");
  assert.match(publish, /id: publish\n/);
  assert.doesNotMatch(publish, /\n {8}if:/);
  assert.match(publish, /bash \.github\/scripts\/e2e-shard-jobs-verdict\.sh publish >> "\$GITHUB_OUTPUT"/);
  assert.match(publish, /RESCUED_LIST: apps\/web\/pw-merged\/rescued\.json/);

  for (const title of ["Confirm the rescue", "Verify results", "Shard jobs", "Publish the verdict"]) {
    assert.doesNotMatch(step(e2e, "e2e", title), /continue-on-error/, title);
  }
  // Each value from its own job: a crossed one passes a pass on the other's result.
  const SHARDS = ["shard-desktop", "shard-mobile"];
  const RESCUES = ["rescue-desktop", "rescue-mobile"];
  for (const [title, jobs] of [
    ["Upstream jobs", [...SHARDS, ...RESCUES]],
    ["Confirm the rescue", RESCUES],
    ["Shard jobs", [...SHARDS, ...RESCUES]],
    ["Publish the verdict", [...SHARDS, ...RESCUES]],
  ]) {
    const s = step(e2e, "e2e", title);
    for (const name of jobs) {
      const [kind, pass] = name.split("-");
      const line = `\n          R_${kind.toUpperCase()}_${pass.toUpperCase()}: \${{ needs.${name}.result }}\n`;
      assert.ok(`${s}\n`.includes(line), `${title}: ${name}`);
    }
  }
  const gate = job(e2e, "e2e");
  assert.ok(at(gate, "name: Confirm the rescue") < at(gate, "name: Verify results"));
  assert.ok(at(gate, "name: Verify results") < at(gate, "name: Shard jobs"));
  assert.ok(at(gate, "name: Shard jobs") < at(gate, "name: Publish the verdict"));
});

test("the rescue's reports never reach the merged report, and a stale list cannot survive", () => {
  const merge = step(e2e, "e2e", "Merge reports");
  assert.match(merge, /rm -rf pw-rescue pw-merged\/rescued\.json/);
  assert.match(merge, /for d in pw-all\/pw-rescue-\*; do \[ ! -e "\$d" \] \|\| mv "\$d" pw-rescue\/; done/);
  assert.ok(at(merge, "pw-all/pw-rescue-*") < at(merge, "find pw-all"), "moved before the blobs are collected");
});

test("e2e-rescue.yml is one unnamed job whose only job-level outcome is the judge's", () => {
  const jobs = rescue.slice(at(rescue, "\njobs:\n")).match(/^ {2}[A-Za-z0-9_-]+:$/gm);
  assert.deepEqual(jobs, ["  rescue:"]);
  const j = job(rescue, "rescue");
  assert.doesNotMatch(j, /^ {4}(name|continue-on-error|if):/m);
  assert.match(j, /\n {4}timeout-minutes: 40\n/);
  assert.doesNotMatch(rescue, /CONVEX_ACCESS_TOKEN|secrets: inherit/);

  const all = steps(rescue, "rescue");
  const tolerated = all.filter((s) => s.includes("continue-on-error")).map((s) => s.match(/name: (.*)/)[1]);
  assert.deepEqual(tolerated, [
    "Download this pass's shard reports",
    "Download this pass's shard reports (attempt 2 of 3)",
    "Enrichment fixture coverage (before the rescue reset)",
  ]);
  const last = all.at(-1);
  assert.match(last, /name: Fail unless the pass was rescued\n {8}if: always\(\)\n/);
  assert.match(last, /JUDGE: \$\{\{ steps\.judge\.outcome \}\}/);
  assert.match(last, /if \[ "\$JUDGE" != "success" \]; then[\s\S]*exit 1\n {10}fi/);
});

test("e2e-rescue.yml touches the preview only for an eligible plan, and runs the files once", () => {
  const all = steps(rescue, "rescue");
  const plan = all.findIndex((s) => s.includes("id: plan\n"));
  const end = all.findIndex((s) => s.includes("name: Gather failure screenshots"));
  assert.ok(plan > 0 && end > plan);
  for (const s of all.slice(plan + 1, end)) {
    assert.match(s, /if: steps\.plan\.outputs\.eligible == 'true'\n/, s.split("\n")[0]);
  }
  assert.match(all[plan], /e2e-rescue\.mjs" plan /);
  assert.match(all[plan], />> "\$GITHUB_OUTPUT"/);

  const run = step(rescue, "rescue", "Run the red spec files again (no retry)");
  assert.match(run, /npx playwright test "--project=\$PROJECT" --retries=0 "\$\{targets\[@\]\}" \|\| code=\$\?/);
  assert.match(run, /echo "\$code" > pw-rescue-out\/exit-code/);
  assert.ok(at(run, '"${#files[@]}" -eq 0') < at(run, "npx playwright test"), "an empty list is refused first");
  // Names reach the shell only through plan.json and env, never an expression.
  assert.doesNotMatch(run.slice(at(run, "run: |")), /\$\{\{/);

  const judge = step(rescue, "rescue", "Judge the rescue");
  for (const arg of ["--plan", "--setup-report", "--report", "--exit-code", "--out"]) {
    assert.ok(judge.includes(`${arg} pw-rescue-out/`), arg);
  }
  const j = job(rescue, "rescue");
  assert.ok(at(j, "id: plan\n") < at(j, "e2e-seed-reset.sh"));
  assert.ok(at(j, "enrichment-fixture-coverage.sh") < at(j, "e2e-seed-reset.sh"), "coverage is read before the reset");
  assert.ok(at(j, "e2e-seed-reset.sh") < at(j, "--project=setup"));
  assert.ok(at(j, "--project=setup") < at(j, "--retries=0"));
  assert.ok(j.includes("name: pw-rescue-${{ inputs.pass }}-a${{ github.run_attempt }}\n"));
});

// A swallowed exit code turns a red into a green with no verdict ever seeing it.
test("no step that can find a red swallows its exit code", () => {
  const reset = step(rescue, "rescue", "Scripted reset + reference catalogue for the rescue (e2e-seed-reset.sh)");
  assert.match(reset, /\n {10}set -euo pipefail\n/);
  assert.match(reset, /\n {10}\.\/e2e-seed-reset\.sh\s*$/);
  const judge = step(rescue, "rescue", "Judge the rescue");
  assert.doesNotMatch(judge, /\|\||set \+e/);
  assert.match(judge, /--out pw-rescue-out\/verdict\.json\s*$/);
  const run = step(rescue, "rescue", "Run the red spec files again (no retry)");
  assert.match(run, /The plan lists no spec file\."\n {12}exit 1\n {10}fi\n/);
  const confirm = step(e2e, "e2e", "Confirm the rescue");
  assert.match(confirm, /--out pw-merged\/rescued\.json\n {10}done\s*$/);
  assert.doesNotMatch(confirm, /set \+e|\|\| true/);
  const verify = step(e2e, "e2e", "Verify results");
  assert.match(verify, /\n {10}set -euo pipefail\n/);
  assert.match(verify, /pw-merged\/results\.json projects\.txt pw-merged\/rescued\.json\s*$/);
  assert.doesNotMatch(verify, /set \+e|\|\| true/);
});

// The job names, step names, artifact names and paths that e2e.yml writes and
// the rescue reads. A drift fails closed, so the rescue would be dead and green
// runs would never say so.
test("the rescue reads what e2e.yml writes", () => {
  const plan = step(rescue, "rescue", "Decide whether the pass can be rescued");
  const confirm = step(e2e, "e2e", "Confirm the rescue");
  const list = step(rescue, "rescue", "List this pass's shard jobs");

  for (const pass of ["desktop", "mobile"]) {
    const shard = job(e2e, `shard-${pass}`);
    const n = shard.match(/^ {10}- \{ shard: /gm)?.length ?? 0;
    assert.ok(n > 1, `shard-${pass} matrix`);
    // The job is listed as `shard-<pass> (i, worker)`: no display name.
    assert.doesNotMatch(shard, /^ {4}name:/m);
    assert.ok(shard.includes(`- name: Run ${pass} shard \${{ matrix.shard }}/${n}\n`), `shard-${pass} run step`);
    assert.ok(shard.includes(`name: pw-report-${pass}-\${{ matrix.shard }}-a\${{ github.run_attempt }}\n`), "report artifact");
    for (const s of [plan, confirm]) {
      assert.ok(s.includes(`--shards ${n} `), `--shards ${n}`);
    }
    for (const s of [list, confirm]) {
      assert.ok(s.includes(`--count ${n} `), `--count ${n}`);
    }
  }
  assert.ok(list.includes('--pattern "^shard-${PASS} \\\\("'));
  assert.ok(confirm.includes('--pattern "^shard-${pass} \\\\("'));

  // The rescue downloads this pass's reports; the gate downloads those and the
  // rescue's own (`pw-re*` covers pw-report-* and pw-rescue-*).
  const downloads = (text, name) => steps(text, name).filter((s) => s.includes("actions/download-artifact@"));
  const mine = downloads(rescue, "rescue");
  assert.equal(mine.length, 3);
  for (const s of mine) {
    assert.match(s, /\n {10}pattern: pw-report-\$\{\{ inputs\.pass \}\}-\*\n {10}path: apps\/web\/pw-shards(\n|$)/);
  }
  const gate = downloads(e2e, "e2e");
  assert.equal(gate.length, 3);
  for (const s of gate) assert.match(s, /\n {10}pattern: pw-re\*\n {10}path: apps\/web\/pw-all(\n|$)/);

  // What the rescue writes is what it uploads and what the gate reads.
  const dirs = [...job(rescue, "rescue").matchAll(/PW_REPORT_DIR: (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(dirs, ["pw-rescue-out/setup", "pw-rescue-out/report"]);
  assert.match(step(rescue, "rescue", "Upload the rescue report"), /\n {10}path: apps\/web\/pw-rescue-out\/\n/);

  // Newest report per shard, and the planned list of THIS pass's project.
  assert.ok(plan.includes('node scripts/pick-report-attempts.mjs pw-shards "$RUN_ATTEMPT"'));
  assert.ok(plan.includes('node playwright/shard-plan.mjs 1 1 --project "$PROJECT" '));
  assert.ok(confirm.includes('node playwright/shard-plan.mjs 1 1 --project "$project" '));
});
