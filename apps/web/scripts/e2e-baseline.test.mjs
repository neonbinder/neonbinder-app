// NEO-789 (NEO-727): e2e-baseline.sh retries a transient Convex platform
// failure on the reset call, 3 attempts, and nothing else. `npx` and `sleep`
// are stubs first on PATH, so no test ever reaches a real Convex deployment:
// the npx stub refuses (exit 99) any call it was not given a response for.
// The script is copied into a temp dir so it reads no .env.local / .env.convex.
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "e2e-baseline.sh");
const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const TRANSIENT = "Your request couldn't be completed. Try again later.";
const COMPLETE = '{"complete": true}';

/** replies: one { rc, out, err } per reset call, in order; the last repeats. */
function run(replies) {
  const dir = mkdtempSync(path.join(tmpdir(), "nb-e2e-baseline-"));
  dirs.push(dir);
  copyFileSync(SCRIPT, path.join(dir, "e2e-baseline.sh"));
  chmodSync(path.join(dir, "e2e-baseline.sh"), 0o755);
  const bin = path.join(dir, "bin");
  const state = path.join(dir, "state");
  for (const d of [bin, state]) spawnSync("mkdir", ["-p", d]);
  replies.forEach((r, k) => {
    writeFileSync(path.join(state, `${k + 1}.rc`), String(r.rc ?? 0));
    writeFileSync(path.join(state, `${k + 1}.out`), r.out ?? "");
    writeFileSync(path.join(state, `${k + 1}.err`), r.err ?? "");
  });
  writeFileSync(
    path.join(bin, "npx"),
    `#!/usr/bin/env bash
S="${state}"
echo "$*" >> "$S/calls.log"
case "$*" in
  *selectorOptions:resetSetBuilderDataFromCli*)
    n=$(cat "$S/reset-count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$S/reset-count"
    [ -f "$S/$n.rc" ] || n=$(ls "$S"/*.rc | sed -E 's#.*/([0-9]+)\\.rc#\\1#' | sort -n | tail -1)
    cat "$S/$n.err" >&2
    cat "$S/$n.out"
    exit "$(cat "$S/$n.rc")" ;;
  *testing:resetFakeBscForDeploymentFromCli*)
    echo '{"fake": false}'; exit 0 ;;
  *) echo "UNSTUBBED npx call: $*" >&2; exit 99 ;;
esac
`,
  );
  writeFileSync(path.join(bin, "sleep"), "#!/usr/bin/env bash\necho \"$*\" >> \"" + state + "/sleeps.log\"\nexit 0\n");
  chmodSync(path.join(bin, "npx"), 0o755);
  chmodSync(path.join(bin, "sleep"), 0o755);
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: process.env.HOME ?? dir,
    CONVEX_NAME: "stub-deployment-1",
    GITHUB_ACTIONS: "true",
  };
  const r = spawnSync("bash", [path.join(dir, "e2e-baseline.sh"), "reset"], { env, encoding: "utf8", cwd: dir });
  const calls = existsSync(path.join(state, "calls.log")) ? readFileSync(path.join(state, "calls.log"), "utf8").trim().split("\n") : [];
  const resetCalls = calls.filter((c) => c.includes("resetSetBuilderDataFromCli")).length;
  return { ...r, calls, resetCalls };
}

describe("e2e-baseline.sh reset retry", () => {
  test("Try again later on stderr, then complete: exit 0 after 2 calls", () => {
    const r = run([{ rc: 1, err: TRANSIENT }, { rc: 0, out: COMPLETE }]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.resetCalls).toBe(2);
    expect(r.stderr).toMatch(/transient Convex failure \(attempt 1 of 3\)/);
    expect(r.calls.some((c) => c.includes("UNSTUBBED"))).toBe(false);
  });

  test("an api.convex.dev 502 line is retried", () => {
    const r = run([
      { rc: 1, err: "Error fetching GET https://api.convex.dev/api/deployment/x/team_and_project 502 Bad Gateway" },
      { rc: 0, out: COMPLETE },
    ]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.resetCalls).toBe(2);
  });

  test("a non-transient failure fails after 1 call", () => {
    const r = run([{ rc: 1, err: "Could not find function selectorOptions:resetSetBuilderDataFromCli" }]);
    expect(r.status).not.toBe(0);
    expect(r.resetCalls).toBe(1);
  });

  test("transient on every call: exactly 3 calls, then fail", () => {
    const r = run([{ rc: 1, err: TRANSIENT }]);
    expect(r.status).not.toBe(0);
    expect(r.resetCalls).toBe(3);
    expect(r.stderr).toMatch(/reset failed/);
  });

  test("transient text with exit 0 is not retried", () => {
    const r = run([{ rc: 0, out: COMPLETE, err: TRANSIENT }]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.resetCalls).toBe(1);
  });
});
