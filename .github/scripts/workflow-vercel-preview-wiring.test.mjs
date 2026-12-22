// NEO-728: structural pins for how pr-pipeline.yml's `web-preview` job runs the
// preview deploy. The retry logic is tested in vercel-preview-deploy.test.mjs;
// these hold the wiring that makes the pipeline use it. They read the workflow
// text (no YAML parser is a dependency of this runner), like
// workflow-e2e-rescue-wiring.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pipeline = readFileSync(join(REPO_ROOT, ".github/workflows/pr-pipeline.yml"), "utf8");

// The text of top-level job `name`, comment lines dropped.
function job(text, name) {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `job ${name} not found`);
  let end = start + 1;
  while (end < lines.length && !/^( {2})?[A-Za-z0-9_-]+:/.test(lines[end])) end++;
  return lines.slice(start, end).filter((l) => !l.trim().startsWith("#")).join("\n");
}

const webPreview = job(pipeline, "web-preview");
const deploySteps = webPreview
  .split(/\n(?= {6}- )/)
  .slice(1)
  .filter((s) => /name: Deploy preview\b/.test(s));

test("web-preview deploys through the retry script, with the token and all four --meta flags", () => {
  assert.equal(deploySteps.length, 1);
  const script = deploySteps[0].replace(/ \\\n\s*/g, " ");
  const command =
    'URL="$(bash .github/scripts/vercel-preview-deploy.sh --token="$VERCEL_TOKEN"' +
    ' --meta githubCommitRef="$HEAD_REF"' +
    ' --meta githubCommitSha="$HEAD_SHA"' +
    ' --meta githubOrg="${GITHUB_REPOSITORY%%/*}"' +
    ' --meta githubRepo="${GITHUB_REPOSITORY##*/}")"';
  assert.ok(script.split("\n").some((l) => l.trim() === command), script);
  for (const [name, output] of [["HEAD_REF", "head_ref"], ["HEAD_SHA", "head_sha"]]) {
    assert.ok(script.includes(`          ${name}: \${{ needs.changes.outputs.${output} }}\n`), name);
  }
});

test("web-preview never runs `vercel deploy` itself", () => {
  // Echoed messages may name the command; only commands count.
  const commands = webPreview
    .replace(/ \\\n\s*/g, " ")
    .split("\n")
    .filter((l) => !l.trim().startsWith("echo "))
    .join("\n");
  assert.doesNotMatch(commands, /\bvercel\s+deploy\b/);
});

test("web-preview's job env gives the script the token and org it reads the build log with", () => {
  const env = webPreview.match(/^ {4}env:\n((?: {6}.*\n)+)/m)?.[1] ?? "";
  for (const name of ["VERCEL_TOKEN", "VERCEL_ORG_ID"]) {
    assert.ok(env.includes(`      ${name}: \${{ secrets.${name} }}\n`), name);
  }
});
