# Live audit: phone width and theme without touching the profile

- The Claude in Chrome window can refuse `resize_window` (innerWidth stays at the
  desktop size). For a phone-width pass, inject a same-origin iframe
  (`width:390px;height:844px`, optionally `transform:scale(1.5)`) over the page; the
  Clerk session carries into it, and `contentDocument` is scriptable for target
  sizes, landmarks and heading levels.
- For light/dark without changing the shared test user's saved theme, set
  `document.documentElement.dataset.theme` in the tab. Logged-out demo routes
  (e.g. `/demo/set-up`) have their own theme radio.
- A wizard's demo route renders the same shell with fixture data: use it for
  states a hand-made set cannot reach (suggestions, a running build ledger), and
  for a walk that writes nothing.
- Shared deployments: another session may delete the set under you; the wizard
  then shows its not-found notice. Fall back to the demo rather than rebuilding.
- Embedded legacy dialogs inside a wizard step keep their own `px-6` and header
  layouts; check them at 390px, where a side-by-side header (title + action
  button) collapses the description to one or two words per line.
