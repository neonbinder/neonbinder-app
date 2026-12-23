// Coverage for vercel-preview-deploy.sh (NEO-728). Stubs `vercel`, `sleep` and
// `timeout` on PATH; node built-ins only, same house style as wait-for-jobs.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO_ROOT, ".github", "scripts", "vercel-preview-deploy.sh");

const line = (text) => `2026-01-01T00:00:00.000Z  ${text}\n`;
const answer = "500 Internal Server Error: InternalServerError: Your request couldn't be completed. Try again later.";
const BUILD_EXIT = line(`Error: Command "npx convex deploy --cmd 'npm run build'" exited with 1`);
const CLAIM_500 =
  line(`✖ Error fetching POST  https://api.convex.dev/api/claim_preview_deployment ${answer}`) + BUILD_EXIT;
const PUSH_500 =
  line("✖ Error: Unable to start push to https://some-preview-1.convex.cloud") +
  line(`✖ Error fetching POST  https://some-preview-1.convex.cloud/api/deploy2/start_push ${answer}`) +
  BUILD_EXIT;

// deploys: one entry per `vercel deploy`: "ok" or a build log for a failure
// ("" = the log cannot be read, "nourl" = failed before a deployment existed).
// codes: the exit code of each failing `vercel deploy` (default 7).
// env: overrides for the script; an undefined value unsets the variable.
function run(deploys, args = ["--meta", "githubCommitRef=neo-1"], { codes = [], env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nb-vercel-stub-"));
  deploys.forEach((d, k) => writeFileSync(join(dir, `deploy-${k + 1}`), d));
  codes.forEach((c, k) => writeFileSync(join(dir, `code-${k + 1}`), String(c)));
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}`);
    chmodSync(join(dir, name), 0o755);
  };
  stub("sleep", `echo "$*" >> "${dir}/sleeps.log"\n`);
  // Logs its arguments, then runs the command. Also gives macOS a `timeout`.
  stub("timeout", `echo "$*" >> "${dir}/timeouts.log"\nif [ "$1" = -k ]; then shift 2; fi\nshift\nexec "$@"\n`);
  writeFileSync(join(dir, "vercel"), `#!/usr/bin/env bash
DIR="${dir}"
cmd="$1"; shift
if [ "$cmd" = inspect ]; then
  echo "$*" >> "$DIR/inspects.log"
  n="\${1##*/nb-}"; n="\${n%%-*}"
  if [ -s "$DIR/deploy-$n" ]; then cat "$DIR/deploy-$n" >&2; else echo "Error: Can't find the deployment" >&2; fi
  exit 1
fi
n=$(( $(cat "$DIR/count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$DIR/count"
printf '%s\\0' "$@" > "$DIR/args-$n"
body=$(cat "$DIR/deploy-$n")
if [ "$body" = nourl ]; then echo "Error: Not authorized" >&2; exit 1; fi
echo "Preview: https://nb-$n-team.vercel.app [3s]" >&2
echo "Building" >&2
if [ "$body" = ok ]; then printf 'https://nb-%s-team.vercel.app' "$n"; exit 0; fi
printf 'https://nb-%s-team.vercel.app' "$n"
echo 'Error: Command "npx convex deploy" exited with 1' >&2
echo "deploy-$n-stderr-marker" >&2
exit "$(cat "$DIR/code-$n" 2>/dev/null || echo 7)"
`);
  chmodSync(join(dir, "vercel"), 0o755);
  const r = spawnSync("bash", [SCRIPT, ...args], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      PREVIEW_RETRY_DELAY: "0",
      VERCEL_TOKEN: "test-token",
      VERCEL_ORG_ID: "team_test",
      ...env,
    },
    cwd: dir,
    encoding: "utf8",
  });
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
  const lines = (f) => read(f).trim().split("\n").filter(Boolean);
  return {
    ...r,
    dir,
    deploys: Number(read("count") || 0),
    inspects: lines("inspects.log"),
    sleeps: lines("sleeps.log"),
    timeouts: lines("timeouts.log"),
    args: (n) => read(`args-${n}`).split("\0").slice(0, -1),
  };
}

test("first-try success: one deploy, no log read, stdout is the URL", () => {
  const r = run(["ok"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deploys, 1);
  assert.equal(r.inspects.length, 0);
  assert.equal(r.stdout, "https://nb-1-team.vercel.app");
  assert.doesNotMatch(r.stderr, /::warning::/);
});

for (const [name, log, endpoint] of [
  ["claim_preview_deployment 500", CLAIM_500, "claim_preview_deployment"],
  ["start_push 500", PUSH_500, "deploy2/start_push"],
]) {
  test(`${name} then success: retries once, stdout is the second URL`, () => {
    const r = run([log, "ok"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.deploys, 2);
    assert.equal(r.stdout, "https://nb-2-team.vercel.app");
    assert.match(r.stderr, new RegExp(`::warning::Convex answered 500 on ${endpoint};`));
    assert.deepEqual(r.args(2), r.args(1));
    assert.equal(r.inspects[0], "https://nb-1-team.vercel.app --logs --token=test-token --scope=team_test");
    // The hosted build log names the Convex deployment; it must not be echoed.
    assert.doesNotMatch(r.stdout + r.stderr, /some-preview-1|api\.convex\.dev/);
  });

  test(`${name} twice: fails with the deploy's exit code after two deploys`, () => {
    const r = run([log, log, "ok"]);
    assert.equal(r.status, 7);
    assert.equal(r.deploys, 2);
    assert.equal(r.stdout, "");
  });
}

for (const [name, log] of [
  ["a schema failure", line("✖ Schema validation failed. Document does not match the schema.") + BUILD_EXIT],
  ["a type error", line("src/App.tsx(1,1): error TS2322: Type 'string' is not assignable.") + BUILD_EXIT],
  ["a 503 on claim", CLAIM_500.replace("500 Internal Server Error", "503 Service Unavailable")],
  ["a 500 on another Convex endpoint", PUSH_500.replace("deploy2/start_push", "deploy2/finish_push")],
  ["a 500 from another host", CLAIM_500.replace("api.convex.dev", "api.example.com")],
  ["a start_push 500 from a host outside convex.cloud", PUSH_500.replaceAll(".convex.cloud", ".example.com")],
  ["a 500 with another error code", CLAIM_500.replace("InternalServerError:", "SomeOtherCode:")],
  ["the text quoted by build output", line(`expected "Error fetching POST https://api.convex.dev/api/claim_preview_deployment ${answer}"`)],
  ["an unreadable log", ""],
]) {
  test(`${name}: one deploy, fails`, () => {
    const r = run([log, "ok"]);
    assert.equal(r.status, 7, r.stderr);
    assert.equal(r.deploys, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /Not retrying/);
  });
}

test("a 500 line without the cross mark still retries", () => {
  const r = run([CLAIM_500.replace("✖ ", ""), "ok"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.deploys, 2);
});

test("two failures with different exit codes: exits with the last deploy's", () => {
  const r = run([CLAIM_500, CLAIM_500], undefined, { codes: [7, 9] });
  assert.equal(r.status, 9, r.stderr);
  assert.equal(r.deploys, 2);
});

test("a Convex 500 then a schema failure: the second deploy's status, empty stdout", () => {
  const schema = line("✖ Schema validation failed. Document does not match the schema.") + BUILD_EXIT;
  const r = run([CLAIM_500, schema], undefined, { codes: [7, 9] });
  assert.equal(r.status, 9, r.stderr);
  assert.equal(r.deploys, 2);
  assert.equal(r.stdout, "");
});

for (const [name, delay, waited] of [
  ["unset", undefined, "30"],
  ["set", "5", "5"],
]) {
  test(`PREVIEW_RETRY_DELAY ${name}: waits ${waited}s before the retry`, () => {
    const r = run([CLAIM_500, "ok"], undefined, { env: { PREVIEW_RETRY_DELAY: delay } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.sleeps, [waited]);
  });
}

test("no retry: no wait", () => {
  const r = run([""]);
  assert.equal(r.status, 7, r.stderr);
  assert.deepEqual(r.sleeps, []);
});

test("a failed deploy's stderr reaches the script's stderr", () => {
  const r = run([""]);
  assert.match(r.stderr, /^deploy-1-stderr-marker$/m);
});

test("the log read is bounded to 120s, then killed 10s later", () => {
  const r = run([CLAIM_500, "ok"]);
  assert.equal(r.timeouts.length, 1);
  assert.match(r.timeouts[0], /^-k 10 120 vercel inspect https:\/\/nb-1-team\.vercel\.app --logs /);
});

test("a failure with no deployment URL: one deploy, no log read", () => {
  const r = run(["nourl", "ok"]);
  assert.equal(r.status, 1);
  assert.equal(r.deploys, 1);
  assert.equal(r.inspects.length, 0);
});

test("a hostile branch name reaches vercel verbatim and is never evaluated", () => {
  const ref = 'x"; touch pwned; $(touch pwned2) `touch pwned3` *';
  const r = run([CLAIM_500, "ok"], ["--meta", `githubCommitRef=${ref}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.args(1), ["--meta", `githubCommitRef=${ref}`]);
  assert.deepEqual(r.args(2), ["--meta", `githubCommitRef=${ref}`]);
  for (const f of ["pwned", "pwned2", "pwned3"]) assert.equal(existsSync(join(r.dir, f)), false, f);
});
