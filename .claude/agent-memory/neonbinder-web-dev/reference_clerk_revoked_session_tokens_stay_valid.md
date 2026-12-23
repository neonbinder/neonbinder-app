---
name: clerk-revoked-session-tokens-stay-valid
description: Clerk convex-template JWTs here live 3600 s and Convex checks only signature+exp, so revoking a session stops new mints but not tokens already minted
metadata:
  type: reference
---

- `POST /v1/sessions/{id}/tokens/convex` returns a fresh 1 h JWT every time (new jti, never cached); `role` is a claim in it, and `requireAdmin` reads that claim, never Clerk. After `POST /sessions/{id}/revoke` a new mint is 404, but a token minted before still passed `requireAdmin` 130+ s later (Convex never calls Clerk). Revoke bounds new tokens only; an actor's demotion reaches a loopback caller only at its next mint.
- Backend-created sessions (`POST /sessions` on a dev instance, or sign-in token + Frontend API on any instance) live 7 days from creation (`expire_at`) and appear in `GET /sessions?user_id=`. An E2E test user can hold 500+ active sessions; Clerk does not cap or end the others.
- Backend API: 40 parallel mints in 0.2 s, no 429.
