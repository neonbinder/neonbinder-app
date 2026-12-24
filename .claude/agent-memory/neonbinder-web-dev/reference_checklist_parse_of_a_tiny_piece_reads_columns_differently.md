---
name: reference-checklist-parse-of-a-tiny-piece-reads-columns-differently
description: The checklist text parse infers a tab layout from the whole text, so a very short piece (about four lines or fewer) leaves the team inside the player cell; a test fixture for a piece needs five-plus lines
metadata:
  type: reference
---

`readChecklistSections` over pasted text decides the column layout from the text it is given. A text of a heading, a group label and two card rows (four lines) comes back with `players: ["Juan Soto New York Mets"], teams: []`; the same rows inside a longer text parse into player and team. The parse is production and was left alone.

**Why it matters:** a checklist sent in pieces (NEO-941) parses each piece alone, so a small piece (a two-card variant) can be read differently from the whole paste. A convex-test or corpus fixture that models a piece needs about five lines or more, or its rows look wrong for a reason that is not the code under test. The preview's `sampleTeams` coming back empty is the tell.

**How to apply:** when a piece-parity assertion fails on players holding the team name, count the lines before suspecting the splitter. Splitting is only checked against the whole parse by `lib/checklists/server-import.pieces.corpus.test.ts`; most corpus CSVs are one-section leaf lists with nothing to cut.
