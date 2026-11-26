---
name: set-up-wizard-shell-neo681
description: NEO-681 Set Up wizard shell patterns (portal footer, heading focus per step, ChoiceChip grid) and the recurring gaps found
metadata:
  type: project
---

- Shell focuses the first h1-h3 in main once per step change; a step whose heading (or embedded dialog heading) mounts after async data gets no focus, and the portalled footer Next is recreated per step, so focus drops to body. Steps should render their heading synchronously or the shell should retry.
- StepFooter instances in different branches (BuildStep empty vs ledger) remount the Next button: press Build it, jobs arrive, focus lost. Park on the heading.
- ChoiceChip (components/SetUp/ui.tsx) is px-2 py-0.5 text-xs, ~20px high on desktop: 2.5.8 fail; checkbox chips show Yes/No but aria-label omits it: 2.5.3.
- Tidy Up row action name "Tidy Up X: N cards left" does not contain the visible "Tidy Up (N)".
- Wide table with sticky first column needs scroll-padding-left on the scroller (2.4.11), same for a fixed phone footer (scroll-padding-bottom).
- Cell saves are `void mutation()`: no failure feedback.
