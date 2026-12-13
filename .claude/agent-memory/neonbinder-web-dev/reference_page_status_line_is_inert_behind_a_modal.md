---
name: page-status-line-is-inert-behind-a-modal
description: A control moved into a modal can no longer rely on the page's status line/toast (inert while the modal is open); give the dialog its own always-mounted status + sr-only alert and pass controls a local say
metadata:
  type: reference
---

`inertBackground` makes every body child except the dialog's inert, and the collection page's NoticeLine lives in the app root, so a toggle inside a Modal that reports through `notify()` is silent to a screen reader (WCAG 4.1.3).

How NEO-804 fixed it: `EditContainerDialog` takes `settings` as `(say) => ReactNode`; `say(text, refused?)` writes state read by an always-mounted `<p role="status" className="sr-only">` and a sr-only `role="alert"`, each holding `<span key={id}>` so the same words twice re-announce. The page `notify` stays; the caller mirrors into `say`. A `useRef` counter read in `say` trips react-hooks/refs in render: derive the id from the previous state.

Gotchas: the dialog then has TWO `role="alert"` nodes (its visible save/delete error line plus the sr-only one), so `getByRole("alert")` is ambiguous: filter on the `sr-only` class. A trailing `<span className="sr-only">, box</span>` computes as "Name , box" (a space before the comma): match `/^Name\s*, box/`.

See [[reference_inert_the_opener_behind_confirmdialog]].
