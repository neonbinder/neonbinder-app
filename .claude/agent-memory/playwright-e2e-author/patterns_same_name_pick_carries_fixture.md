---
name: same-name-pick-carries-fixture
description: NEO-862 fixture rules - three namesakes so every card waits, a card must be fully clean to leave the walk, link both namesakes to stop a pick carrying
metadata:
  type: reference
---

- **A shared name only waits if no rule settles it.** For a card on a team only one namesake ever
  played for, add a third namesake with NO career: rule 6b needs a career on every rival, so the
  build names nobody. Two namesakes who both cover the set's year on one team are a tie.
- **A linked card leaves the walk only when nothing on it is pink OR blue.** A minted last name of
  `Xx<token>` gives an insert caption over 15 characters: a blue Caption keeps a card the pick did
  link on screen. Put the token in the FIRST name (`Sy<token> Cam`); run `stickerCaptionResult`
  through tsx first. See [[sticker-caption-pink-from-minted-names]].
- **A set that has linked a name to exactly one player carries him to every other card of the
  name.** A spec about another same-name rule needs both namesakes linked in the set (one card on a
  team only B played for), else its remaining cards link as the walk opens.
- Do not use `saveAndNext` when WHICH card comes next is the claim: it accepts any other card.
- **Captions change when the name links.** Before the link an insert caption prints the whole printed
  name (can be pink over 20); after it, "#<number> <last name>". The pink caption's box opens itself
  and the walk focuses it, and that focus counted as the operator's, so the linked card was never
  stepped past. Signature: the card on screen is linked, nothing pink, Save & next green, wrong card
  for 7 s. The trace's `screencast/*.jpeg` frames showed it; the end screenshot cannot. Prove it by a
  temporary copy of the spec with a name whose unlinked caption fits 20.
- **Two cards of one name on two players, when one pick carries:** pick on #1, finish the walk (the
  later card takes the pick), `page.goBack()` to #1, Edit, pick the other player. A linked card is
  never moved by another card's answer. The drawer's picker cannot do it: two same-sport namesakes
  read the same there. Prove it on each player's `Cards for <name>` list.
- **A carried LAST card breaks `saveAndNext`:** the address passes through the carried card before
  `tidy=done`, so the helper waits for a card that never shows. Press the footer button directly,
  then `expectTidyEndScreen`.
- Leaving the Set Builder for Players drops a pasted checklist's chip: no "Remove" on return.
