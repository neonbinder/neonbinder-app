---
name: patterns_set_up_wizard_specs_and_full_page_axe
description: NEO-681 Set Up wizard spec handles (door, footer, steps, ledger, drill-path return) on a hand-made set
metadata:
  type: pattern
---

**Fixture that runs anywhere:** hand-made set `<pfx><token>` under REAL Baseball › 2024 › Topps,
`selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" })` (eligibility
needs exactly one Base and zero cards), then `page.goBack()` to the set row: the door renders only
when the SET is the deepest selection. Set checklist pasted in the wizard: "Paste one instead" ->
dialog "Checklist preview" -> textbox "Paste the set's checklist" with
`BASE CARDS\n1 Gunnar Henderson - No Team\n2 Colt Keith - No Team\n` (catalogue names, No Team =
claim, so the Base builds with no Tidy Up). Map Base preselects option
"Checklist base section: BASE CARDS"; the footer button there is "Confirm Base Set", not Next.

**Handles:** door = link "Set up this set" / "Continue set up" (a run whose every job is built shows
no door). Footer = `contentinfo "Wizard actions"`; held Next is `aria-disabled="true"`. Step
headings are h2; the shell focuses each on open, so `heading.toBeFocused()` then
`keyboard.press("Enter")` is the Enter path. Fetch headline: `getByRole("paragraph")` filtered
`/^Nothing to fetch$/` (an sr-only status repeats it). Build ledger: list "Build results",
row text "Base: Built 2 cards"; then footer "Done". Rail = navigation "Set up steps", link names
carry ", not done"/", done"/", skipped" with a space before the comma; on a phone it is behind the
button "<Step> · N of 8" (8 steps since the Inserts and parallels review went; Confirm Base Set on a
Base-only set lands on Attributes). Production Set Builder auto-opens dialog "Select Base Set" when you click
an unmapped Base that has a checklist section: Cancel it before deleting cards.

**Attributes handles:** textboxes "Total Cards for Base" / "Total Cards for the whole set" carry the
checklist count as placeholder; "Set name in titles for the whole set" has placeholder
"<year> <brand> <set>" and focus fills it in as the value (leaving untouched saves nothing, value
back to ""). Lint refuses `getAttribute` (prefer-web-first): compute the expected string instead.

**Reconcile, shared:** the save reads "Save 1 set" at one (branch plural): regexes need `sets?`.
While SportLots is paused its Pending column is not drawn (no label, search, "wasn't asked").

**Never `--project both` while Jason has hand-built data on the deployment:** it re-seeds before
mobile. Run `--project desktop`, then `--project mobile` (re-runnable specs only).

**Return path:** Done and "Back to the Set Builder" open the set's own drill path
(`/admin/set-builder?sport=…&set=…`): assert `toHaveURL(/\/admin\/set-builder\?.*set=/)` and the
Base option directly; no second `drillToCustom`.

**Axe:** the wizard renders inside the Admin section, so `paintsLook` reads the app banner like any page (the full-page route and its harness fallback were rolled back).

**Sibling edits during a plant:** a builder editing a planted file mid-run makes the restore fail
(exit 4). Diff the manifest's pre-plant bytes against the file, revert only your planted lines,
then remove `.e2e-local/plant/manifest.json`. Related: [[patterns_plant_the_missing_fix_to_validate_past_a_product_red]],
[[patterns_sibling_edits_reload_a_local_vite_run]].

**A failed Build row with no product hook (NEO-681 Skip):** under `Insert` make a host insert with
NO checklist section plus two inserts moved under it with Group Parallels. The host's checklist job
commits empty ("<host>: Built 0 cards") and each sub-variant's parallel build refuses
("<sub>: Didn't finish. Blocked — <host> has no cards yet — save its checklist first", then
"Try again", "Skip" as one listitem text). A CHECKLIST job cannot fail on a set with no marketplace
id (only a marketplace side failing gets there), so "Skip carries a queued parallel with it" is not
reachable this way. The rows build in turn: await Base, host, then the failed rows as separate 7 s
asserts, never the end state in one. Reconcile inserts on a hand-made Insert type shows the hosted
form's h2 "Syncing Inserts" (not "Reconcile inserts"). Ledger = region named by its headline
paragraph (`/^Buil(t|ding) \d+ of \d+/`); the headline is `region.getByRole("paragraph")` (its live
copy is a status). Pink outline NeonButton ink at rest in dark mode is `rgb(255, 64, 163)`.

**Fetch starts when the wizard opens (NEO-691):** opening the wizard calls `fetchOptions`, whose
first write is the set's run, so leaving it at once flips the door to "Continue set up" (Jason
accepted). A begun run keeps its door whatever the set holds (no cards needed), so a spec proving
"a card closes the door live" must do that BEFORE the first wizard open. Deterministic proof that
the background fetch ran while still on Checklist: the rail link "Fetch from marketplaces , done"
(page.tsx marks fetch done once every checklist line is ok/failed, lines > 0). It needs a set with
marketplace-linked Insert/Parallel types: a hand-made set has zero lines, so its rail never marks
fetch done and only timing separates old vs new. The fetch lines (`statusForSet`) are per set, not
per test user, so a rerun on the same seed finds them already fetched.

**Footer button order (NEO-714 Skip):** `setUpFooter(page).getByRole("button")` with
`toHaveText(["Skip", "Next"])` proves order AND that nothing sits between (first step has no Back);
after a saved checklist `toHaveText(["Next"])` is the Skip-gone proof that a plant
"Skip always rendered" turns red. The old held line "Add your checklist to go on." is gone; held Next
has no description now. Held Next refusal: `next.focus()` + Enter (a button owns Enter, so the
wizard-wide Enter does not fire), then assert the Checklist heading and Skip still there.

**Footer gap (NEO-724):** the card is `region` named by the title (`Set up <year> <set>`, exact; never a
bare region: Fetch/Build ledgers are regions too). Gap above = card top − "Back to the Set Builder" link
bottom (measured, 12). Assert footer bottom → viewport bottom equals it ±2 (13 at rest: 1px border).
The footer's sticky slot pins its own gap, so a dropped shell `pb-3` only shows on the CARD's bottom:
press End and assert card bottom → viewport bottom equals the gap, then Home. No desktop step fits a
1024x629 screen (the 8-step rail outgrows it), so a "step that fits" check only exists on mobile; the
End-of-page check covers both. Plants: shell `pb-3` dropped reds at the End check; slot flush reds the
footer check.
