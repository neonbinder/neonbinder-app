---
name: patterns-neo804-public-box-share
description: NEO-804 box share links reuse the binder model; what to check when a new container kind joins the public share surface
metadata:
  type: project
---

When a container kind joins the public share surface (NEO-804 added boxes to
NEO-360's binder links), the checks that held:

- One resolver parameterised by kind (`publicContainer(ctx, user, path, kind)`)
  requiring `system === undefined && kind === K && visibility === "public"`, so
  a binder slug asked as a box (and the reverse), Unsorted (system box) and Main
  all collapse to the same null. Grep every public read for which resolver it
  calls; `binderNeeds` rides on the binder one.
- Slugs share one namespace per owner (one `by_owner_and_slug` index,
  `.first()`): uniqueness must be enforced across kinds in create, ensureLink
  and setSlug, or `.first()` returns the wrong kind and reads as not found.
- `opaqueKey(copy._id)` is the same across boxCopies, trade and forSale, so a
  visitor can correlate lists. Harmless while every list is already public,
  but re-check if a list ever becomes "public only via X".
- Owner-authored free text (name, description) written while the kind could
  never be public becomes public on the switch: a privacy-page line is the
  disclosure; flag if missing.

**How to apply:** for the next kind/shelf that gains a link, read the
resolver's predicate, the shelves listing filter (non-system index + kind +
visibility + slug), and the header query's field-by-field build.
