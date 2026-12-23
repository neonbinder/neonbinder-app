#!/usr/bin/env node
// NEO-935: a test still red after its normal retry gets one more try on a
// freshly reset and seeded deployment. This script holds every decision about
// that try. e2e-rescue.yml runs `plan` and `judge`; the `e2e` gate runs
// `confirm`, which repeats both on its own downloads.
//
// A real red must never count as green: E2E is the only gate before an
// automatic production deploy. So every missing, partial, unreadable or
// unexpected input REFUSES, and a refusal is always red.
//
//   plan    --pass desktop|mobile --project e2e|e2e-mobile --shards N
//           --attempt N --jobs jobs.json --reports DIR --planned FILE
//           --out plan.json
//           Prints `eligible=` and `reason=` on stdout (for $GITHUB_OUTPUT).
//   judge   --plan plan.json --setup-report results.json --report results.json
//           --exit-code FILE --out verdict.json
//           Exits 0 only when the pass is rescued.
//   confirm --pass ... --project ... --shards N --attempt N --jobs ...
//           --reports DIR --planned FILE --rescue DIR --out rescued.json
//           Exits 0 only when the gate agrees with the rescue.
//
// The reports are test output, so untrusted: nothing read from them is run, and
// what is printed goes through `clean` / `jsonLine` first.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The pass names and the Playwright project each one runs. */
export const PASSES = { desktop: "e2e", mobile: "e2e-mobile" };
/** The most red tests one pass may have and still be tried again. */
export const MAX_RED_TESTS = 2;

const SPEC_PATH = /^[A-Za-z0-9][A-Za-z0-9_./-]*\.spec\.ts$/;
const FAILED = new Set(["failed", "timedOut"]);
const ERROR_CHARS = 600;
const MAX_LINE = 8000;

export class Refusal extends Error {}
/** @param {string} why @returns {never} */
function refuse(why) {
  throw new Refusal(why);
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sorted = (list) => [...list].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One line, and no `##[` command, whatever a report said.
export const clean = (text) =>
  String(text)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/##\[/g, "# #[")
    .slice(0, 400);
export const jsonLine = (value) => JSON.stringify(value).replace(/##\[/g, "##\\u005b");

// ─── error text ──────────────────────────────────────────────────────────────

const suiteRedactor = await import(
  pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "web", "playwright", "support", "redact.mjs")).href
).catch(() => null);

// A red test's error, through the suite's one redactor. It is redacted in full
// and only then cut; if anything goes wrong the text is left out.
export function scrub(text, literals = [], redactor = suiteRedactor) {
  try {
    return redactor
      .stripAnsi(String(text ?? ""))
      .split("\n")
      .map((line) =>
        line.length > MAX_LINE ? "[line truncated]" : redactor.redact(redactor.redactLiterals(line, literals)),
      )
      .join("\n")
      .slice(0, ERROR_CHARS)
      .trim();
  } catch {
    return "";
  }
}

// ─── reports ─────────────────────────────────────────────────────────────────

/** Every test of one Playwright JSON report, or a refusal. */
export function parseReport(report, what) {
  if (!isObject(report)) refuse(`${what}: not a report`);
  if (!Array.isArray(report.errors)) refuse(`${what}: no errors list`);
  if (report.errors.length > 0) refuse(`${what}: ${report.errors.length} top-level error(s)`);
  if (!Array.isArray(report.suites)) refuse(`${what}: no suites list`);

  const tests = [];
  const list = (value) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) refuse(`${what}: unexpected shape`);
    return value;
  };
  const walk = (suite, file, titles) => {
    if (!isObject(suite)) refuse(`${what}: unexpected suite`);
    if (suite.file !== undefined && suite.file !== file) refuse(`${what}: a suite from another file`);
    for (const spec of list(suite.specs)) {
      if (!isObject(spec) || typeof spec.title !== "string") refuse(`${what}: unexpected spec`);
      if (spec.file !== undefined && spec.file !== file) refuse(`${what}: a spec from another file`);
      if (!Array.isArray(spec.tests) || spec.tests.length === 0) refuse(`${what}: a spec with no test`);
      for (const t of spec.tests) {
        if (!isObject(t) || typeof t.projectName !== "string" || typeof t.status !== "string" || !Array.isArray(t.results)) {
          refuse(`${what}: unexpected test`);
        }
        if (t.results.some((r) => !isObject(r) || typeof r.status !== "string")) refuse(`${what}: unexpected result`);
        const failed = t.results.find((r) => FAILED.has(r.status));
        const errors = Array.isArray(failed?.errors) && failed.errors.length ? failed.errors : [failed?.error];
        tests.push({
          project: t.projectName,
          file,
          title: [...titles, spec.title].join(" › "),
          specTitle: spec.title,
          key: JSON.stringify([t.projectName, file, ...titles, spec.title]),
          status: t.status,
          expectedStatus: t.expectedStatus,
          results: t.results.map((r) => r.status),
          error: errors.map((e) => e?.message ?? "").join("\n"),
        });
      }
    }
    for (const child of list(suite.suites)) walk(child, file, [...titles, String(child?.title)]);
  };
  for (const suite of report.suites) {
    if (!isObject(suite) || typeof suite.file !== "string" || suite.file === "") refuse(`${what}: a suite with no file`);
    walk(suite, suite.file, []);
  }

  // The report's own totals must account for every test read.
  const stats = report.stats;
  if (!isObject(stats)) refuse(`${what}: no stats`);
  for (const status of ["expected", "unexpected", "flaky", "skipped"]) {
    if (stats[status] !== tests.filter((t) => t.status === status).length) refuse(`${what}: the ${status} count does not match`);
  }
  if (tests.some((t) => !["expected", "unexpected", "flaky", "skipped"].includes(t.status))) refuse(`${what}: unknown test status`);
  if (new Set(tests.map((t) => t.key)).size !== tests.length) refuse(`${what}: a test listed twice`);
  return tests;
}

const passedOnce = (t) =>
  t.expectedStatus === "passed" && t.status === "expected" && same(t.results, ["passed"]);
// Passed: first time, or on the normal retry.
const isGreen = (t) =>
  passedOnce(t) ||
  (t.expectedStatus === "passed" &&
    t.status === "flaky" &&
    t.results.length === 2 &&
    FAILED.has(t.results[0]) &&
    t.results[1] === "passed");
// Red: failed both the first try and the normal retry.
const isRed = (t) =>
  t.expectedStatus === "passed" &&
  t.status === "unexpected" &&
  t.results.length === 2 &&
  t.results.every((r) => FAILED.has(r));

// ─── plan ────────────────────────────────────────────────────────────────────

/** Shard number -> job conclusion, or a refusal. */
export function checkJobs(jobs, pass, shards) {
  if (!Array.isArray(jobs) || jobs.length !== shards) refuse(`expected ${shards} shard-${pass} jobs`);
  const name = new RegExp(`^(?:E2E / )?shard-${pass} \\(([0-9]+), [0-9]+\\)$`);
  const conclusions = new Map();
  for (const job of jobs) {
    const match = name.exec(job?.name ?? "");
    if (!match) refuse(`unexpected job name: ${job?.name}`);
    const i = Number(match[1]);
    if (i < 1 || i > shards || conclusions.has(i)) refuse(`unexpected or repeated shard number ${i}`);
    if (job.status !== "completed") refuse(`shard ${i} is not completed`);
    if (job.conclusion !== "success" && job.conclusion !== "failure") refuse(`shard ${i} concluded ${job.conclusion}`);
    if (!Array.isArray(job.steps)) refuse(`shard ${i} lists no steps`);
    const stepName = `Run ${pass} shard ${i}/${shards}`;
    const run = job.steps.filter((s) => s?.name === stepName);
    if (run.length !== 1) refuse(`shard ${i} has no single "${stepName}" step`);
    const notOk = job.steps.filter((s) => s?.conclusion !== "success" && s?.conclusion !== "skipped");
    if (job.conclusion === "success") {
      if (run[0].conclusion !== "success" || notOk.length > 0) refuse(`shard ${i} is green but a step is not`);
    } else if (notOk.length !== 1 || run[0].conclusion !== "failure") {
      // A failed run step is itself in notOk, so length 1 means it is the only one.
      refuse(`shard ${i} failed outside "${stepName}"`);
    }
    conclusions.set(i, job.conclusion);
  }
  return conclusions;
}

/**
 * The red list of one pass, or a refusal. `reports` maps shard number -> the
 * parsed results.json of that shard.
 */
export function buildPlan({ pass, project, shards, attempt, jobs, reports, planned, literals = [] }) {
  if (PASSES[pass] === undefined || PASSES[pass] !== project) refuse(`pass ${pass} does not run project ${project}`);
  const conclusions = checkJobs(jobs, pass, shards);
  if (!Array.isArray(planned) || planned.length === 0) refuse("no planned specs");
  const plannedSet = new Set(planned);
  const shardOf = new Map();
  const red = [];
  const ran = [];
  for (let i = 1; i <= shards; i++) {
    const tests = parseReport(reports.get(i), `shard ${i} report`);
    let bootstraps = 0;
    let redHere = 0;
    for (const t of tests) {
      if (t.project === "bootstrap") {
        if (!isGreen(t)) refuse(`shard ${i}: bootstrap did not pass`);
        bootstraps++;
        continue;
      }
      if (t.project !== project) refuse(`shard ${i}: a test of project ${t.project}`);
      if (!isGreen(t)) {
        if (!isRed(t)) refuse(`shard ${i}: ${t.file} is ${t.status} with results [${t.results}]`);
        red.push(t);
        redHere++;
      }
      if (!plannedSet.has(t.file)) refuse(`shard ${i}: unplanned spec ${t.file}`);
      if ((shardOf.get(t.file) ?? i) !== i) refuse(`${t.file} is in two shards`);
      shardOf.set(t.file, i);
      ran.push(t);
    }
    if (bootstraps === 0) refuse(`shard ${i}: no bootstrap result`);
    if (conclusions.get(i) === "success" && redHere > 0) refuse(`shard ${i} is green but has a red test`);
    if (conclusions.get(i) === "failure" && redHere === 0) refuse(`shard ${i} failed with no red test`);
  }
  const missing = planned.filter((file) => !shardOf.has(file));
  if (missing.length > 0) refuse(`${missing.length} planned spec(s) produced no result, first: ${missing[0]}`);
  if (red.length === 0) refuse("no shard failed");
  if (red.length > MAX_RED_TESTS) refuse(`${red.length} red tests, more than ${MAX_RED_TESTS}`);
  for (const t of red) {
    if (!SPEC_PATH.test(t.file) || t.file.includes("..")) refuse("a red test's spec path is not safe to run");
  }
  const files = sorted(new Set(red.map((t) => t.file)));
  return {
    eligible: true,
    reason: `${red.length} red test(s) on an otherwise complete ${pass} pass`,
    pass,
    project,
    attempt,
    files,
    tests: red.map((t) => ({
      project: t.project,
      file: t.file,
      title: t.title,
      specTitle: t.specTitle,
      key: t.key,
      firstError: scrub(t.error, literals),
    })),
    // Every test those files held in the shards: the rescue must run them all.
    fileTests: sorted(ran.filter((t) => files.includes(t.file)).map((t) => t.key)),
  };
}

// ─── judge ───────────────────────────────────────────────────────────────────

/** Returns when the rescue run proves the pass; refuses otherwise. */
export function judgeRescue({ plan, setupReport, report, exitCode }) {
  if (
    !isObject(plan) ||
    plan.eligible !== true ||
    PASSES[plan.pass] === undefined ||
    PASSES[plan.pass] !== plan.project ||
    !Array.isArray(plan.tests) ||
    plan.tests.length < 1 ||
    plan.tests.length > MAX_RED_TESTS ||
    !Array.isArray(plan.files) ||
    plan.files.length < 1 ||
    !Array.isArray(plan.fileTests)
  ) {
    refuse("no eligible plan");
  }
  if (String(exitCode ?? "").trim() !== "0") refuse(`the rescue run did not exit 0 (${String(exitCode ?? "").trim()})`);

  const setup = parseReport(setupReport, "setup report");
  if (setup.length === 0) refuse("setup ran no test");
  if (!setup.every((t) => t.project === "setup" && passedOnce(t))) refuse("setup did not pass");

  const tests = parseReport(report, "rescue report");
  for (const t of tests) {
    if (t.project !== "bootstrap" && t.project !== plan.project) refuse(`the rescue ran project ${t.project}`);
    if (!passedOnce(t)) refuse(`rescue: ${t.file} is ${t.status} with results [${t.results}]`);
  }
  if (!tests.some((t) => t.project === "bootstrap")) refuse("the rescue has no bootstrap result");
  const ran = tests.filter((t) => t.project === plan.project);
  if (ran.length === 0) refuse("the rescue ran zero tests");
  if (!same(sorted(new Set(ran.map((t) => t.file))), sorted(plan.files))) refuse("the rescue ran a different set of files");
  const keys = new Set(ran.map((t) => t.key));
  if (!plan.tests.every((t) => keys.has(t.key))) refuse("a red test is absent from the rescue");
  if (!same(sorted(keys), sorted(plan.fileTests))) refuse("the rescue ran a different set of tests");
}

// ─── files ───────────────────────────────────────────────────────────────────

function readText(path, what) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return refuse(`${what} is missing`);
  }
}
function readJson(path, what) {
  const text = readText(path, what);
  try {
    return JSON.parse(text);
  } catch {
    return refuse(`${what} is not JSON`);
  }
}
function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Shard number -> parsed report, from downloaded `pw-report-<pass>-<i>-a<n>` folders. */
export function readShardReports(dir, pass, shards, attempt) {
  let names;
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(`pw-report-${pass}-`));
  } catch {
    return refuse("no downloaded reports");
  }
  const found = new Map();
  for (const name of names) {
    const match = /^pw-report-(?:desktop|mobile)-([0-9]+)-a([0-9]+)$/.exec(name);
    if (!match) refuse(`unexpected report folder ${name}`);
    const i = Number(match[1]);
    if (Number(match[2]) !== attempt) refuse(`${name} is from another attempt`);
    if (i < 1 || i > shards || found.has(i)) refuse(`duplicated or unknown shard report ${name}`);
    found.set(i, name);
  }
  const reports = new Map();
  for (let i = 1; i <= shards; i++) {
    if (!found.has(i)) refuse(`shard ${i} report is missing`);
    reports.set(i, readJson(join(dir, found.get(i), "report", "results.json"), `shard ${i} report`));
  }
  return reports;
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

const ARGS = {
  plan: ["pass", "project", "shards", "attempt", "jobs", "reports", "planned", "out"],
  judge: ["plan", "setup-report", "report", "exit-code", "out"],
  confirm: ["pass", "project", "shards", "attempt", "jobs", "reports", "planned", "rescue", "out"],
};

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const names = ARGS[command];
  const args = {};
  for (let i = 0; names && i < rest.length; i += 2) {
    const name = rest[i].replace(/^--/, "");
    if (!rest[i].startsWith("--") || !names.includes(name) || rest[i + 1] === undefined) return null;
    args[name] = rest[i + 1];
  }
  return names && names.every((n) => args[n] !== undefined) ? { command, args } : null;
}

const positive = (text, what) => (/^[1-9][0-9]*$/.test(text) ? Number(text) : refuse(`${what} is not a positive number`));

function planFromFiles(args, env) {
  const attempt = positive(args.attempt, "attempt");
  const shards = positive(args.shards, "shards");
  return buildPlan({
    pass: args.pass,
    project: args.project,
    shards,
    attempt,
    jobs: readJson(args.jobs, "the job list"),
    reports: readShardReports(args.reports, args.pass, shards, attempt),
    planned: readText(args.planned, "the planned list").split("\n").map((l) => l.trim()).filter(Boolean),
    literals: (env.REDACT_LITERALS ?? "").split("\n"),
  });
}

function summary(env, text) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function cliPlan(args, env) {
  let plan;
  try {
    plan = planFromFiles(args, env);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    plan = { eligible: false, reason: error.message, pass: args.pass, project: args.project };
  }
  plan.reason = clean(plan.reason);
  writeJson(args.out, plan);
  process.stdout.write(`eligible=${plan.eligible}\nreason=${plan.reason}\n`);
  const line = `Rescue (${clean(args.pass)}): ${plan.eligible ? "eligible" : "not eligible"}: ${plan.reason}`;
  process.stderr.write(`${line}\n`);
  // Fenced: the reason carries report text, and the summary is Markdown.
  summary(env, `\n\`\`\`\n${line}\n\`\`\``);
  return 0;
}

function cliJudge(args, env) {
  let plan = null;
  let rescued = false;
  let reason = "every red test passed once on a fresh seed";
  try {
    plan = readJson(args.plan, "the plan");
    judgeRescue({
      plan,
      setupReport: readJson(args["setup-report"], "the setup report"),
      report: readJson(args.report, "the rescue report"),
      exitCode: readText(args["exit-code"], "the rescue exit code"),
    });
    rescued = true;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    reason = error.message;
  }
  const verdict = {
    run_id: env.GITHUB_RUN_ID ?? "",
    attempt: Number(env.GITHUB_RUN_ATTEMPT ?? 0),
    sha: env.GITHUB_SHA ?? "",
    pass: plan?.pass ?? "",
    rescued,
    reason: clean(reason),
    tests: (Array.isArray(plan?.tests) ? plan.tests : []).map(({ project, file, title, firstError }) => ({
      project,
      file,
      title,
      firstError,
    })),
  };
  writeJson(args.out, verdict);
  const line = `E2E-RESCUE ${jsonLine(verdict)}`;
  console.log(line);
  summary(env, `\n\`\`\`\n${line}\n\`\`\``);
  return rescued ? 0 : 1;
}

function cliConfirm(args, env) {
  const fresh = planFromFiles(args, env);
  const folder = join(args.rescue, `pw-rescue-${fresh.pass}-a${fresh.attempt}`);
  const theirPlan = readJson(join(folder, "plan.json"), "the rescue's plan");
  const theirVerdict = readJson(join(folder, "verdict.json"), "the rescue's verdict");
  if (
    theirVerdict?.rescued !== true ||
    theirVerdict.pass !== fresh.pass ||
    theirVerdict.attempt !== fresh.attempt ||
    theirVerdict.run_id !== (env.GITHUB_RUN_ID ?? "") ||
    theirVerdict.sha !== (env.GITHUB_SHA ?? "")
  ) {
    refuse("the rescue's verdict is not a rescue of this run's pass");
  }
  const keys = (plan) => sorted((Array.isArray(plan?.tests) ? plan.tests : []).map((t) => t.key));
  if (!same(keys(theirPlan), keys(fresh))) refuse("the gate's red list differs from the rescue's");
  judgeRescue({
    plan: fresh,
    setupReport: readJson(join(folder, "setup", "results.json"), "the setup report"),
    report: readJson(join(folder, "report", "results.json"), "the rescue report"),
    exitCode: readText(join(folder, "exit-code"), "the rescue exit code"),
  });
  const before = existsSync(args.out) ? readJson(args.out, "the rescued list").tests : [];
  if (!Array.isArray(before)) refuse("the rescued list is malformed");
  writeJson(args.out, {
    tests: [
      ...before,
      ...fresh.tests.map(({ project, file, title, specTitle, firstError }) => ({
        pass: fresh.pass,
        project,
        file,
        title,
        specTitle,
        firstError,
      })),
    ],
  });
  const line = `Rescue confirmed (${fresh.pass}): ${fresh.tests.length} test(s) passed on a fresh seed.`;
  console.log(line);
  summary(env, line);
  return 0;
}

export function main(argv, env) {
  const parsed = parseArgs(argv);
  if (!parsed) {
    process.stderr.write("usage: e2e-rescue.mjs plan|judge|confirm --name value ...\n");
    return 2;
  }
  try {
    return { plan: cliPlan, judge: cliJudge, confirm: cliConfirm }[parsed.command](parsed.args, env);
  } catch (error) {
    // stderr: `plan`'s stdout is appended to $GITHUB_OUTPUT.
    process.stderr.write(`::error::Rescue ${parsed.command} refused: ${clean(error?.message ?? error)}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2), process.env);
}
