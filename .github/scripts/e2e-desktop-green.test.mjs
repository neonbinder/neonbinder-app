// NEO-935: seed-mobile's "is the desktop pass green?" (e2e-desktop-green.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "e2e-desktop-green.sh");

function green(env) {
  const r = spawnSync("bash", [SCRIPT], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

// ROW: All shards green -> as today
test("green shards are green, with no rescue wait", () => {
  assert.equal(green({ R_SHARDS_GREEN: "true", R_RESCUE_GREEN: "" }), "green=true\n");
});

// ROW: Shards red, rescue green -> desktop green, mobile runs
test("red shards with a green rescue are green", () => {
  assert.equal(green({ R_SHARDS_GREEN: "false", R_RESCUE_GREEN: "true" }), "green=true\n");
});

// ROW: Shards red, rescue anything else or empty -> fail fast, as today
test("anything else is red", () => {
  for (const [shards, rescue] of [
    ["false", "false"], ["false", ""], ["false", "True"], ["false", "success"], ["false", "1"],
    ["", "true"], ["", ""], ["TRUE", ""], ["success", "true"], ["true ", ""],
  ]) {
    assert.equal(green({ R_SHARDS_GREEN: shards, R_RESCUE_GREEN: rescue }), "green=false\n", `${shards}/${rescue}`);
  }
  assert.equal(green({}), "green=false\n");
});
