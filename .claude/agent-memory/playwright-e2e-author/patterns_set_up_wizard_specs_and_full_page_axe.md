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
