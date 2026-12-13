---
name: browser-is-shared-between-concurrent-agents
description: The Chrome extension tab group and its sign-in cookies are shared by every agent driving the browser at once; check for another driver before an exploratory pass
metadata:
  type: feedback
---

The claude-in-chrome tab group is one browser profile shared by every concurrent agent. Another agent (e.g. a design or a11y auditor on the same ticket) can open dialogs, type and navigate in the very tab `tabs_context_mcp` hands you, and a sign-out or `/testing/sign-in?worker=N` in your tab changes the session for theirs too (cookies are per profile, not per tab).

**Why:** on a box-settings pass, a box named by another agent was created and opened in my tab, and its settings dialog opened while I was only waiting. My Sign out had already switched the shared session's account.

**How to apply:** before the first write, take a screenshot, wait ~8 s, screenshot again; if the page changed without you, or the tab arrives already signed in on an app page, stop and report that the browser is in use. Ask the coordinator to serialise browser passes. Never sign out or switch worker in a browser you didn't open fresh.
