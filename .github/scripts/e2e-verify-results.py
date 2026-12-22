# NEO-935: the `e2e` gate's "Verify results", moved verbatim from e2e.yml so it
# can be tested, plus one rule: a red test on the rescued list is not an error.
#
#   python3 e2e-verify-results.py <merged results.json> <projects.txt> [rescued.json]
#
# Run from the directory that holds planned-<project>.txt. rescued.json is
# written only by the gate's own "Confirm the rescue" step (e2e-rescue.mjs
# confirm). A red test not on it is an error, and so is a listed test that is
# not red.
import collections, json, os, sys

data = json.load(open(sys.argv[1]))
projects = [l.strip() for l in open(sys.argv[2]) if l.strip()]
planned_by = {p: {l.strip() for l in open(f"planned-{p}.txt") if l.strip()} for p in projects}
if "e2e" not in projects or "e2e-mobile" not in projects:
    print(f"::error::shard-plan.mjs --projects must name e2e and e2e-mobile, got {projects}")
    sys.exit(1)
# NEO-627 fail fast: the "Upstream jobs" step sets FAIL_FAST when the
# mobile pass was skipped because desktop was red. The run is red
# either way; judge only the desktop pass, so the log lists the real
# desktop failures instead of every mobile spec as "produced no result".
fail_fast = os.environ.get("FAIL_FAST") == "1"
if fail_fast:
    print("Mobile pass skipped (fail fast): checking the desktop pass only.")
checked = [p for p in projects if not (fail_fast and p == "e2e-mobile")]

rows = []  # (project, file, title, verdict)
def walk(suite, file=""):
    file = suite.get("file", file)
    for spec in suite.get("specs", []):
        for t in spec.get("tests", []):
            res = t.get("results", [])
            last = res[-1].get("status") if res else None
            bad = (
                t.get("status") in ("unexpected", "skipped")
                or last in (None, "failed", "timedOut", "interrupted", "skipped")
            )
            rows.append((t.get("projectName"), file, spec.get("title"), "bad" if bad else "ok", last or "not run"))
    for s in suite.get("suites", []):
        walk(s, file)
for s in data.get("suites", []):
    walk(s)

errors = []
for e in data.get("errors", []) or []:
    errors.append("report error: " + str(e.get("message", e))[:300])

# NEO-935: tests the gate confirmed as rescued on a fresh seed, counted by
# (project, file, spec title). An unreadable list, or one beside a fail-fast
# run, excuses nothing.
rescued = collections.Counter()
rescued_path = sys.argv[3] if len(sys.argv) > 3 else ""
if rescued_path and os.path.exists(rescued_path):
    if fail_fast:
        errors.append("a rescued list is present but the mobile pass was skipped (fail fast): the list is ignored")
    else:
        try:
            keys = [(e["project"], e["file"], e["specTitle"]) for e in json.load(open(rescued_path))["tests"]]
            if not all(isinstance(part, str) for key in keys for part in key):
                raise ValueError("not text")
            rescued.update(keys)
        except Exception:
            errors.append("the rescued list could not be read")

for proj, file, title, verdict, last in rows:
    if verdict == "bad":
        if rescued[(proj, file, title)] > 0:
            rescued[(proj, file, title)] -= 1
            print(f"rescued on a fresh seed: [{proj}] {file} :: {title}".replace("\n", " "))
            continue
        errors.append(f"[{proj}] {file} :: {title} -> {last}")

for (proj, file, title), count in rescued.items():
    if count > 0:
        errors.append(f"listed as rescued but not red in the merged report: [{proj}] {file} :: {title}")

# One seed per pass: the desktop pass and the mobile pass each ran
# the `setup` project once, so two passing results are required.
seed_ok = [r for r in rows if r[0] == "setup" and r[3] == "ok"]
seeds_needed = 1 if fail_fast else 2
if len(seed_ok) < seeds_needed:
    errors.append(f"expected a passing `setup` (seed) result for EACH pass that ran ({seeds_needed}), found {len(seed_ok)}")

# Bad results are errors above, so "a result on every project" plus
# "no bad result" is "a passing result on every project".
missing = []
for proj in checked:
    seen = {r[1] for r in rows if r[0] == proj}
    for m in sorted(planned_by[proj] - seen):
        missing.append((proj, m))
        errors.append(f"planned spec produced no result on [{proj}]: {m}")

counts = " · ".join(f"{p} tests reported={sum(1 for r in rows if r[0] == p)}" for p in checked)
planned_n = " · ".join(f"{p} planned={len(planned_by[p])}" for p in checked)
print(f"{planned_n} · {counts} · missing={len(missing)}")
if errors:
    for line in errors[:200]:
        print("::error::" + line.replace("\n", " "))
    if len(errors) > 200:
        print(f"::error::... and {len(errors) - 200} more")
    sys.exit(1)
print(f"All planned specs ran and passed on {', '.join(checked)}.")
