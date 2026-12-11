---
name: bracket-readers-collide-with-note-droppers
description: reading a token inside brackets must run before the checklist cleaners drop every bracket, and SportLots square brackets are already the variation marker
metadata:
  type: reference
---

A new "token in its own brackets" reader has two collisions in this repo.

- The published-checklist cleaners (`cleanNamePart`, `splitPlayerAndTeam`) drop every bracket as a note, so the reader has to run on the RAW cell or line first (`readBracketedUnnumberedPrintRun`), then the usual path on what is left.
- SportLots reads `[...]` as its variation label (`parseSlVariationMarker`); a bracket holding only an attribute token is exempt through `SL_BRACKET_ATTRIBUTE_TOKENS`. A new bracket token needs the same exemption or it becomes a variation named "Pr 5493" and leaves a glued name ("MensahRC").

Team text: `cleanNamePart` already drops RC/SP/AU/`/N`/1/1 markers from checklist teams, and rookie/variation are read from team cells too; only chips are deliberately not read from a team ("AS Roma" is a club, pinned by an E2E spec). BSC's name path takes only TRAILING chips, so mirror that on `teamName`, not `dropChipTokens`.
