---
name: patterns_set_up_wizard_specs_and_full_page_axe
description: NEO-681 Set Up wizard spec handles (door, footer, steps, ledger, drill-path return) on a hand-made set; how paintsLook reads a full-page route whose only banner is transparent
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
button "<Step> · N of 9". Production Set Builder auto-opens dialog "Select Base Set" when you click
an unmapped Base that has a checklist section: Cancel it before deleting cards.

**Return path:** Done and "Back to the Set Builder" open the set's own drill path
(`/admin/set-builder?sport=…&set=…`): assert `toHaveURL(/\/admin\/set-builder\?.*set=/)` and the
Base option directly; no second `drillToCustom`.

**Transparent banner (axe):** `paintsLook` reads the banner background; when that banner computes
`rgba(0, 0, 0, 0)` (WizardChrome on the full-page wizard) it falls back to the banner's OWN heading
ink, never the page's first heading. A painted banner is judged by its colour alone. Planting the
title ink to a tone matching neither mode goes red ("painted neither"); pinning it to dark ink
stays green with an `axe-single-mode` "pinned dark" note (pinned = coverage note by contract).
Read annotations from the run's `e2e.json` (`results[].annotations`).

**Sibling edits during a plant:** a builder editing a planted file mid-run makes the restore fail
(exit 4). Diff the manifest's pre-plant bytes against the file, revert only your planted lines,
then remove `.e2e-local/plant/manifest.json`. Related: [[patterns_plant_the_missing_fix_to_validate_past_a_product_red]],
[[patterns_sibling_edits_reload_a_local_vite_run]].
