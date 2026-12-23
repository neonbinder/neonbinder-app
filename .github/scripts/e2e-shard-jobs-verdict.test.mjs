// NEO-935: the `e2e` gate's "Shard jobs" decision (e2e-shard-jobs-verdict.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "e2e-shard-jobs-verdict.sh");
const GREEN = {
  UPSTREAM_VERDICT: "ok",
  R_SHARD_DESKTOP: "success",
  R_SHARD_MOBILE: "success",
  R_RESCUE_DESKTOP: "skipped",
  R_RESCUE_MOBILE: "skipped",
};
const list = join(mkdtempSync(join(tmpdir(), "nb-shard-jobs-")), "rescued.json");
writeFileSync(list, '{"tests":[{}]}\n');

function run(over, args = []) {
  return spawnSync("bash", [SCRIPT, ...args], {
    env: { PATH: process.env.PATH, ...GREEN, RESCUED_LIST: list, ...over },
    encoding: "utf8",
  });
}

// ROW: All shards green -> as today
test("green shards and an ok upstream verdict pass", () => {
  const r = run({});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("a failed pass with a successful rescue passes, on either or both passes", () => {
  for (const over of [
    { R_SHARD_DESKTOP: "failure", R_RESCUE_DESKTOP: "success" },
    { R_SHARD_MOBILE: "failure", R_RESCUE_MOBILE: "success" },
    { R_SHARD_DESKTOP: "failure", R_RESCUE_DESKTOP: "success", R_SHARD_MOBILE: "failure", R_RESCUE_MOBILE: "success" },
  ]) {
    assert.equal(run(over).status, 0, JSON.stringify(over));
  }
});

// ROW: Shard `cancelled`, rescue `success` -> red
// ROW: Reset or `setup` fails, or the job times out or is cancelled -> red
test("a cancelled shard, or a rescue that did not succeed, is red", () => {
  for (const shard of ["DESKTOP", "MOBILE"]) {
    for (const result of ["cancelled", "skipped", "", "timed_out"]) {
      const r = run({ [`R_SHARD_${shard}`]: result, [`R_RESCUE_${shard}`]: "success" });
      assert.equal(r.status, 1, `${shard} ${result}`);
      assert.match(r.stderr, /was not rescued/);
    }
    for (const rescue of ["failure", "cancelled", "skipped", ""]) {
      assert.equal(run({ [`R_SHARD_${shard}`]: "failure", [`R_RESCUE_${shard}`]: rescue }).status, 1, `${shard} ${rescue}`);
    }
  }
});

test("one pass's rescue never covers the other", () => {
  assert.equal(run({ R_SHARD_DESKTOP: "failure", R_RESCUE_MOBILE: "success" }).status, 1);
  assert.equal(run({ R_SHARD_MOBILE: "failure", R_RESCUE_DESKTOP: "success" }).status, 1);
});

test("the upstream verdict still decides first, rescue or not", () => {
  const rescuedAll = { R_SHARD_DESKTOP: "failure", R_RESCUE_DESKTOP: "success" };
  for (const [over, why] of [
    [{ UPSTREAM_FAILED: "1" }, /setup or a seed did not succeed/],
    [{ FAIL_FAST: "1" }, /Fail fast/],
    [{ UPSTREAM_VERDICT: "" }, /no upstream verdict/],
    [{ UPSTREAM_VERDICT: "fail_fast" }, /no upstream verdict/],
  ]) {
    for (const base of [{}, rescuedAll]) {
      const r = run({ ...base, ...over });
      assert.equal(r.status, 1, JSON.stringify(over));
      assert.match(r.stderr, why);
    }
  }
});

test("publish says rescued=true only for a failed, rescued pass with a written list", () => {
  assert.equal(run({}, ["publish"]).stdout, "rescued=false\n");
  const rescued = { R_SHARD_MOBILE: "failure", R_RESCUE_MOBILE: "success" };
  assert.equal(run(rescued, ["publish"]).stdout, "rescued=true\n");
  assert.equal(run({ R_SHARD_DESKTOP: "failure", R_RESCUE_DESKTOP: "success" }, ["publish"]).stdout, "rescued=true\n");
  for (const over of [{ ...rescued, RESCUED_LIST: "" }, { ...rescued, RESCUED_LIST: `${list}.gone` }]) {
    const r = run(over, ["publish"]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
  }
});

test("publish judges too, and an unknown mode fails", () => {
  const r = run({ R_SHARD_DESKTOP: "cancelled", R_RESCUE_DESKTOP: "success" }, ["publish"]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.equal(run({}, ["other"]).status, 1);
});
