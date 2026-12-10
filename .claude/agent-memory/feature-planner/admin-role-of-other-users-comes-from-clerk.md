---
name: admin-role-of-other-users-comes-from-clerk
description: NB stores no admin role; only the caller's JWT claim says admin. Any plan needing another user's role (exclude admins, list users) reads Clerk BAPI from an action, not a userProfiles flag
metadata:
  type: project
---

Admin is `publicMetadata.role` surfaced only as the caller's JWT `role` claim (`convex/auth.ts` `requireAdmin`). No table records it, so no query can ask "is ownerId X an admin". userProfiles rows are lazy (dashboard visit, settings, connects), so they also undercount users.

**Why:** NEO-787 needed "everyone except admins" counts; a profile flag would be a stale copy of Clerk data and miss users without a profile row.

**How to apply:** read users/roles/created_at through the Clerk Backend API in an admin-gated action (pattern: `convex/adminUsers.ts`, `CLERK_SECRET_KEY`), page `GET /v1/users`, and pass admin ids into internal queries. Flag the preview-env key as a pre-build check. Related: [[e2e-accounts-are-all-admins]].
