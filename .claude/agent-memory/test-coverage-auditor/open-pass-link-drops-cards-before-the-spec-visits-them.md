---
name: open-pass-link-drops-cards-before-the-spec-visits-them
description: Walk-open auto-linking removes fully linked cards before a spec reaches them; specs that prove "links when the card opens" or Edit-on-a-linked-card go unreachable
metadata:
  type: feedback
---

When a change moves a per-card auto-action (link on open) to a pass that runs for every card as the walk opens, any live spec whose proof is "I reach card N, it is linked, I press Edit" breaks: a card whose only flag was the waiting name now leaves the walk, so it is never shown. Progress denominators in the same specs also drop.

**Why:** a card shows only while it needs a person; linked-by-the-pass means no pink or blue left.

**How to apply:** for each spec with a lone-alias or card-team link seeded before the walk opens, trace whether the card has a second flag. If not, the spec needs the data arranged after the walk opens (second tab) and the card kept in the walk by another flag, or a rewrite of what it proves. Check the progress-bar numerators and denominators at the open too. Also check a "wait on the next card" hold: specs that press Apply to all then wait on the count before Save and next never exercise the race; the race proof needs the key pressed with no wait between.
