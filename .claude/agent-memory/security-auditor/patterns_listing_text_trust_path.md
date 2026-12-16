---
name: listing-text-trust-path
description: Listing title/description generator (generateListing.ts) — what text sources feed eBay's title/description, that ebayListingText passes it unescaped, and how to audit a change that adds a new source (e.g. NEO-609 variant-type names)
metadata:
  type: project
---
`features/generateListing.ts` builds the card title (80 cap) and a plain-text
description from `ListingCardInputs`; `convex/lib/ebayListing.ts`
`ebayListingText` sends both to eBay **unescaped** (slice to 4000 only). eBay's
item description accepts HTML, so every string reaching the generator is
effectively markup. Today every source is NB catalog text written behind
`requireAdmin` (set/insert/parallel/variant-type `selectorOptions.value`,
player and team names, operator box text), so it is one trust class.
In-app rendering is React text (auto-escaped); no `dangerouslySetInnerHTML`
in components/SetSelector.

**Why:** NEO-609 added variant-type names and every chain level to titles and
description lines; audited as no new trust class.

**How to apply:** when a diff adds a generator input, ask whether it can come
from a signed-in non-admin (collector) write or straight from a marketplace
payload without an admin step. If yes, that is new HTML reaching eBay: require
escaping or stripping at `ebayListingText`. Also confirm the preview
`returns` validators (`previewListingTitle`, `parallelCopyTitles`
`listingInputsValidator`) carry only names, never platform slots/ids, and stay
`requireAdmin`. `pickTitleChainFacts` copies only `titleChainFactsFields` keys,
so spreading it into an insert cannot smuggle extra fields.
See [[patterns_neo364_client_carried_undo]] for other text-to-write doors.

**NEO-645 addendum:** `subjectName` (the card's own `cardName`, via
`lib/cards/unnamed-card.ts` `cardSubjectName`) is in every title that has one
and is NEVER cut, so a long name yields an over-cap title (probe: 300-char
subject gives a 320-char title, `fits:false`). The checklist door caps it at
120 after `cleanseExternalName`; `updateCard` and `addCustomCard` take
`cardName: v.string()` with no cap or cleanse. Same admin trust class, but
check the operator doors' bounds whenever a never-cut title input widens. A
quick offline check: a tsx script importing `assessListingTitle` from the
worktree.

**NEO-693 addendum:** chips became generator inputs. `cardTraits(...).other`
(every chip not named, incl. BSC tokens "kept as BSC wrote it") now reaches
the title, description and eBay `Features` aspect; `cardError` (BSC's
UER/ERR note, `cleanseExternalName`d, capped at `CARD_NOTES_MAX`) reaches the
description. Same class as `cardVariation` (marketplace text taken at an
admin-run commit). Aspect values are length-capped and 30-max in `put`; the
description is not escaped. When a diff widens which chips are shown, re-ask
where raw tokens come from.

**NEO-743 addendum:** an admin-defined tag vocabulary (`attributeTags`) adds
names to the description ("Name (TOKEN).") and eBay Features; same admin
trust class (names 1-40, no control chars, no brackets; `<>&` still allowed).
The recogniser `readsAsGeneratedDescription` (Regenerate's loose test) gets a
regex per new line shape. Probe each new shape with an operator-prose line
("Great condition (see photos).") before approving: a shape that matches prose
lets Regenerate overwrite a hand-written description. Tighten on what the
generator guarantees (here: the bracketed token is upper-cased, so
`[^a-z()\n]`). The leaf fan-out uses the strict `generatedTextForms` test and
is unaffected.

**NEO-773 addendum:** card Notes (`cardChecklist.notes`, admin-only via
`addCustomCard`/`updateCard`, `normalizeCardNotes` cap 1000) and non-default
card feature values (free text, `setCardFeature` behind `requireAdmin`, NO
length cap) now reach the description. Same admin class. BSC receives no
description (only eBay and MySlabs read `listingDescription`, both slice to
their cap). The recogniser now skips everything after an exact `Notes:` line,
so any prose under a typed "Notes:" reads as generated: probe
"<opening line>\nNotes:\n<prose>" → true, and Regenerate overwrites it. Regex
cost is a non-issue: the 4000-char check runs before any split or match.
Check whether a new free-text input can contain "\n" (feature values can),
since a line break inside a value splits a generated line.

**NEO-852 addendum:** the eBay description is HTML-escaped now
(`descriptionAsHtml`, NEO-773), so "unescaped" above is history; re-check it
before relying on either. Title-purpose operator text has a house rule: refuse
`[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]` (`normalizeListingShortName`, `checkOwnTitle`,
`variantDisplayName`). Team and alias names do not follow it, so a new field
modelled on the alias normaliser misses it. Probe a list input with a lone
zero-width space: JS `trim()` keeps it, it counts as the SHORTEST candidate,
and the title loses the real token while `dropped` stays empty.
