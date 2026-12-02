---
name: patterns-compute-titles-with-tsx-before-a-title-spec-runs
description: Derive an expected listing title offline with npx tsx over convex/features/generateListing.ts before spending a run; since NEO-693 the variation name can be cut, level names never
metadata:
  type: feedback
---

Before running (or rewriting) a title spec, compute the exact title the generator
gives for the fixture with a scratch script: `npx tsx <scratch>.ts` importing
`assessListingTitle` from `apps/web/convex/features/generateListing.ts` by absolute
path, inputs `{ cardNumber, year, manufacturer, setName, titleLevels: [{ name, typeName }],
cardVariation, teamNames, sport }`. Try the shortest and the longest ATTEMPT_TOKEN (6 and
12 chars: `pw<w><d|m>a<n>` + an UNPADDED rand(100000), so one attempt in ten is 10 chars or less): the quiet cuts (type name, sport) differ by token length, so assert with
optional groups, e.g. `Base (Insert )?#101`.

**Why:** fresh-only specs get one run per seed; a wrong title expectation spends it.
The generator never cuts a card's variation, so a walk write that rebuilds the title
(NEO-645: every walk write regenerates title + description, typed titles included)
can store a title still over 80 even after the variation is trimmed to its 65 cap.

**How to apply:** any spec asserting a rebuilt title after a walk write (variation
trim, Apply to all, set-name shortening): check the length offline first, pick fixture
values that make the intended state (fits / over cap / cut flag) true on every worker.

**Offline red for a fresh-only title assertion (NEO-645 card-name-in-title):** when a
plant would cost a re-seed you may not take, `git archive <pre-change sha> apps/web/convex
apps/web/lib apps/web/package.json | tar -x -C <scratch>`, symlink the worktree's
`node_modules` into `<scratch>/apps/web`, and import that copy's `generateListing.ts` in
the same tsx script: the old title must fail the new regex (e.g. old "2014 Topps Base #6a
Football" vs new `/New England Patriots #6a?/`). Quote both titles in the report as the
proof the assertion discriminates. Stored titles take `subjectName` only via
`cardSubjectName` (placeholder "Card #N" and names made of the linked players' words
are dropped), so pass what the card really stores.

**Since NEO-693 the variation NAME is cut** ("Variation: X" -> "VAR: X" quiet, then
"Variation"/"VAR" from the Tidy Up line), so a long variation no longer makes an over-80
rebuild. For a Regenerate that must stay over 80, use words no cut takes: a level's own
name (an insert named with ~55 characters under a per-attempt set) plus the card's name;
`assessListingTitle` then reports `fits: false` with team and number dropped. A tile that
arrives over the cap opens in its editor already: type a fitting title, Regenerate twice
(the dirty-draft confirm), and assert the rebuilt value with aria-invalid, "N over" and
Save title disabled. Plant: `setDraft(title.slice(0, 80))` in TitleTile's applyGenerated.

**A title that must be over (or under) 80 on a knife edge: pad the token.** Every minted
name repeats the token, so a title with it four times moves 4 characters per token
character. NEO-693 CI red (Team tile spec): a 4-digit random made the token 10 chars and #2's
two-team title landed on exactly 80, so it never turned blue; both attempts drew one (1%).
Fix: `const token = env.ATTEMPT_TOKEN.padEnd(12, "x")` at the top, then check every card's
state offline at that one length. Reproduce the red with a plant `token = env.ATTEMPT_TOKEN.slice(0, 10)`.

**NEO-711 cut order: trims first, and the drawer's list counts codes.** Six small trims ("#",
periods, " & " to ", ", that comma, "Jr", plurals) are tried cumulatively before every
applicable step; the first that fits stays, none fitting puts them ALL back (so a card can
lose "Insert" yet keep "#", or keep "Insert" and lose "#" and "Jr": compute, never guess).
The drawer's "Left out to fit" list calls `leftOutOfTitle` WITHOUT `{ codes: false }`, so a
cut other chip (UER, ERR) is a pill there while `assessListingTitle().dropped` is empty;
compute the pill with `leftOutOfTitle(inputs, title)`. Plants that red the order: the Jr
trim (`trims >= TRIM_JR` -> `trims > TITLE_TRIMS`) and the cameo step (`ROW.cameo,` ->
`ROW.typeName,`), run `plant --fresh --expect '<new title>'` on an adopting sole writer,
then `e2e-run seed` (the plant stored poisoned titles).

**NEO-713 trims are per instance now:** the combination saving the FEWEST characters that
fits, then fewer changes, then "#", periods, ", ", " ", plurals. A discriminating fixture vs
the old cumulative rule: need 2 with a "#", two periods (they may sit in the card NUMBER,
"P.P.9-…", so the catalogue player stays) and a level named "Patches" (drops 2): new = the
plural alone, old = "#" + every period. Red against production without hand edits:
`git diff HEAD origin/main -- <generator> > scratchpad/x.diff`, then
`e2e-run plant --patch ../../scratchpad/x.diff --expect '<old title fragment>'` (pushes,
runs, restores, re-pushes); follow with a plain `run --push` to show green on the branch.

**NEO-713 refill re-picks trims too:** a cut piece put back that makes the title over 80
stays if the fewest trims for that longer title reach 80. So a team-location card at 74
after the cuts gets its type name back (81, "#" trimmed, 80): "<row> Insert … D1 <nick>".
Any card that lands 1-2 characters under a quiet cut's length after cutting can flip:
re-run the tsx script over every card (save it as `.mts`; top-level await needs ESM).

**Optional groups stop working after NEO-713:** `(Insert )?… #${n}( Baseball)?` over token
lengths 7-12 broke because which trims a boundary title takes ("Insert "+"#" = 8 vs the sport
= 9) flips per length and per card, with no label-xor-"#" pairing. Fix: pad every minted name in
the title to the longest token (`TLF${token}`.padEnd(15, "x")), compute once, assert exact
strings (`getByText(s, { exact: true })`, `toHaveValue(s)`). A hand card far under 80 (64-69)
needs no change: trims only run when over.

**Real-set title fixtures after NEO-713: pick a card whose cut piece cannot come back.** A real
card can't be padded, so assert one where every cut piece needs more than ALL the trims save
("#" 1, each period 1, " & " to " " 2, a listed plural 1): e.g. "Insert"+sport cut from a 94-char
title (put back = 85-87, trims save <= 4) keeps "#", periods and " & " on every rule. Swap the
card rather than assert a trimmed join (NEO-713: Profiles TP-1 -> TP-4). Sweep tool shape: one
tsx script importing branch + `git show origin/main` copies, cases module per spec, print
title/tidyUp/tidyUpSteps side by side; run it over every fixtures/checklists CSV to find which
real sets' titles moved (tidyUp flags did not move anywhere in NEO-713's sweep).
