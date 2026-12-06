---
name: patterns-settle-an-on-screen-walk-card-from-a-second-tab
description: NEO-737 walk step-past proof — settle the OPEN card by a stint saved in a second tab (career gaps are live); in-walk writes cannot prove it; "touched" = click the card header; two plants
metadata:
  type: project
---

NEO-737: a card the walk moved to (Save & next, Skip, first card) that settles to nothing, untouched,
is replaced by the next card (history replace) or the end screen; a touched card stays.

- **In-walk writes cannot prove it.** Save & next with a career gap waits for the live gaps
  (`afterSave`) before advancing, and the NEO-694 holds cover names, so a card settled by a write on
  the previous card is skipped before it shows, pre-NEO-737 too (plant would stay green).
- **Deterministic proof: settle the card while it is ON SCREEN** from a second tab. Career gaps are
  a live subscription (`careerCoverage.careerGaps`), so a stint saved in Player Management
  (`page.context().newPage()`, `/admin/players`, `expectPlayersLoaded(admin, LAUNCH_GATE)`, Sport
  combobox, filter, row `^<name>\s*<sport>`, `addCareerStint`, Save, `Saved <name>.`) clears the gap
  on the walk's open card with no input in the walk's tab.
- **Fixture, rerunnable:** per-attempt hand-made sport; P made by hand BEFORE the sync with three
  teams from `createTeamInCareerEditor` and one covering-nothing stint; checklist rows P·B, P·C, P·C,
  Zed·No Team. Career gaps then read "No <team> in the career by <year>." per card.
- **"Touched"** is any pointer/key input inside the walk panel: click `tidyCardHeader(page, "#1 · P")`.
  To prove it stays, run `expectAccessible` after the Career tile goes (gives a wrong step time to
  land), then the header visible + `/^#[234] · /` count 0.
- Back from the landing card goes to the card before the stepped one (replace).
- Plants (both red as planted): `--patch` reverting TidyUpWalk.tsx to the pre-NEO-737 parent
  (`git diff HEAD <commit>~1 -- <file>`; mind a newer HEAD) -> red at the landing card; drop
  `touched.current.has(currentId) ||` from the step guard -> red at the touched-stays line.

Spec: `tidy-up-walk-steps-past-a-card-that-settles-with-nothing-left-to-do`. Related:
[[tidy-walk-next-card-hold-proofs]], [[tidy-walk-open-pass-and-second-tab-data]],
[[patterns-walk-keeps-a-card-that-clears-on-screen]] (that note predates NEO-737: an untouched
forward card no longer stays; the 1996 Score case stays only because it is touched or reached otherwise).
