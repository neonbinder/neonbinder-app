---
name: usage-events-are-server-side-and-prod-only
description: The browser never calls posthog.identify (anonymous ids per /privacy); per-user product events go through Convex captureEvent, scheduled, prod-gated, with $set is_admin
metadata:
  type: project
---

Client PostHog events carry an anonymous id; only server events use the account id (privacy page says so). Product/usage events that must count users or filter admins are therefore captured server-side: `scheduler.runAfter(0, internal.posthog.captureEvent)`, gated by `shouldCaptureAdapterEvents()` (no TESTING_RESET_SECRET = prod; one PostHog project serves every env), `deployment` property, `$set: {is_admin}` from the caller's role. Client-only presses (print buttons) reach it through a narrow public mutation.

**Why:** identifying in the browser would change /privacy and make every autocaptured event an identified one on a capped plan (NEO-787 planning).

**How to apply:** E2E can't see these events (non-prod gate), so prove them with convex-test scheduling assertions; don't add them to E2E_DIAGNOSTIC_EVENTS. Related: [[telemetry-awaited-in-a-workpool-worker-holds-the-slot]], [[admin-role-of-other-users-comes-from-clerk]].
