---
name: patterns_review_mode_search_specs
description: NEO-700 Needs-review search specs — shared-token fixtures, the role=status "N to review" counter, filtered-empty copy, and why a whole player name is no proof in normal search
metadata:
  type: reference
---

- **Fixture shape:** three players sharing one surname token (`Srch${T}`), two with a planted
  playerName suggestion, one without; three teams sharing one location token, same split. Typing
  the shared token in review mode gives an assertable "2 to review" (own names only), and the
  third, unsuggested row is the absence proof (it is not in the review list) and the positive
  proof once review is off ("3 matches").
- **Counter:** `page.getByRole("status").filter({ hasText: /^[\d,]+\+? to review$/ })` +
  `toHaveText("1 to review")`. On Teams the status is the sr-only twin of the visible line
  (Playwright counts it as visible); `getByText` on the sentence hits two elements there.
- **Filtered empty (non-empty queue):** "Nothing here matches that filter." (not "Nothing to
  review.", which is the empty queue). Sport "Baseball" / League "MLB" empty a custom-sport
  fixture; "No league" is a career-editor team's own league.
- **Normal player search is ranked OR over words** (players.search): a whole name "Roy X" lists
  other Roys and X's namesakes ("10+ matches"). Only a unique token gives an exact count. Team
  search is every-word-prefix, so a whole team name does give "1 match".
- **Settling at the end:** after the last "Keep ours" the count may reach 0 and review turns
  itself off, so do not assert the empty line after cleanup.
- **Plants:** `filterReviewRows` returning rows unchanged (whole function, or only the teams
  branch) goes red on step 1's "1 to review" on each screen; the file is client-only (no convex/
  touch needed). Quote-free `--expect` regexes: `'to review'` (a `"` in it failed to match).
