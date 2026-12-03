---
name: set-up-wizard-next-skips-checked-steps
description: Set Up wizard (NEO-724) Next skips rail-checked steps and Map Base auto-saves a lone pre-pick on a Next arrival; how to prove each in a spec, and which proofs are masked
metadata:
  type: project
---

Set Up wizard Next goes to the first following step the rail does not show checked (Build when all are), and Map Base reached by Next (a PUSH carrying `advance`), unmapped, with one pre-pick saves it and moves on. Back, Forward, a rail link or a refresh never save.

- **"Checked" includes where the admin has been**: any step left by Next is marked passed (sessionStorage, per tab), not only the live-data marks. A Back-then-Next walk therefore jumps over every step already left by Next.
- **A hand-made set's Base is never `baseMapped`** (no marketplace ids), so Map Base is always in first-map mode and EVERY Next arrival auto-saves again. A skip regression on a hand-made set is therefore masked when the step skipped is Map Base: it would open, save and move on the same way. Prove the skip over a step that never moves on by itself (Fetch): Back to Checklist, then Next must land past Fetch and Map Base.
- Insert type with rows under it = "Reconcile inserts, done", so a hand-made fixture with a hand-made insert lands on Group Parallels, not Reconcile inserts. A real BSC-synced set with an empty Parallel type lands on Reconcile parallels, which starts a BSC parallels read.
- The Checklist step's URL carries no `step=`; assert its heading, not the URL.
- In the wizard Map Base's footer reads "Next" for first map and re-map; the popup keeps "Confirm Base Set" / "Re-map Base Set". The embedded "Syncing Inserts" card is gone too (a skeleton loads instead): assert the group "Reconcile Inserts" and its h2.
- Proof of the auto-save with no perceivable "linked" marker in first-map mode: the URL past step=base with no press. Proof Back never saves: assert the pick, run `expectAccessible`, then assert the URL is still step=base.
- **Skip announcement (sr-only polite status in the shell):** `getByRole("status").filter({ hasText: /^Skipped|^Base set linked/ })`. Text comes from `nextAnnouncement` (components/SetUp/steps.ts): "Base set linked. Moved on to X." when the auto-save passed only SKIPPED (not-in-set) steps, "...Skipped to X." when it passed CHECKED ones, "Skipped A and B, already done." for a plain Next over checked steps. Back (POP) and an ordinary one-step Next clear it: assert `toHaveCount(0)` there, paired with the step heading. Plant in steps.ts (`if (from) return null;`, or drop "base" from `passed`), never SetUpShell.
- Plants that red these specs: nextStepKey ignoring `done`; BaseStep `autoConfirm={false}` (reds at step=inserts); autoConfirm on any arrival (reds on the Back revisit).

Related: [[e2e-run-tool-in-practice]] (plant `--edit` takes an absolute path when the JSON lives outside apps/web; a relative one resolved to the wrong folder).

**Footer place (NEO-724, `useFillViewport`):** prove with `boundingBox()` of the "Wizard actions" group and its primary button against `page.viewportSize().height`, after `keyboard.press("Home")` (heading focused) so the page is at scroll 0; poll the gap `<= 2` (the card's 1px border), then compare steps within 1px. At the desktop CI viewport (1024x629) every step (Fetch included: steps carry a 30rem floor) is taller than the screen, so the fill hook is moot there and only a `sticky bottom-0` plant reds desktop; the hook early-return and `flex-1` plants red only on mobile (Pixel 7, Fetch is short: 80px gap). Plant the hook in `src/hooks/useFillViewport.ts`.
**No-pre-pick negative:** a pasted checklist with two non-base section names (ROOKIES, LEGENDS) pre-ticks neither, so Map Base reached by Next stays; options on screen = loaded = past the auto-save point; axe, then URL still step=base. Plant: `preselectedChecklistKeys` returning the first section when no base reds (it auto-saves to the next step). The checklist-guard line in the auto-confirm effect is unreachable on a hand-made set (no marketplace side, and `hasPick` already needs a ticked key).
**Plant restore vs a builder editing the same file:** e2e-run refuses to restore a file changed since the plant (exit 4). Put back only your planted hunk by hand, keep theirs, then `rm .e2e-local/plant/manifest.json` or the next run fails the same way.
