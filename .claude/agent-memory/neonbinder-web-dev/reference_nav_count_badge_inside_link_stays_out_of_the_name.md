---
name: nav-count-badge-inside-link-stays-out-of-the-name
description: A count pill inside a NavLink must be aria-hidden with the link aria-describedby it, or the link's name becomes "Requests 3"; amber pick-rule fails black ink
metadata:
  type: reference
---

A visible count beside a nav label (NEO-720 `NavCountBadge`) lives INSIDE the
link so it moves with the tab, but a descendant's text joins the link's
accessible name, which specs find by label ("Requests", "Admin", "Open menu").
Put `aria-hidden="true"` on the pill and point the link's `aria-describedby`
at its id; a directly-referenced aria-hidden node still describes ("3 unread",
with an sr-only " unread" child). Test it with the id lookup, since the repo
has no jest-dom (`toHaveAccessibleDescription` is not a chai property here).

Colour: `--pick-amber-rule` (the section hue for edge and glow) is ~3.9:1 under
black text, so an amber count fills with `--pick-amber-ink` and takes
`--surface` as its text; the neon hues keep the black ink every neon fill has.

Tab geometry: on a 170px tab, a 99+ pill beside "Requests" spills into the
right padding; the static-markup check (see [[static-markup-visual-check]])
showed it fits flush at 1024 and 1280. Seven tabs are 440px tall, top at 80
of 600, clear of the 74px header.
