/**
 * NEO-787 — the Clerk roles (`publicMetadata.role`, carried on the Convex JWT
 * as the `role` claim). Pure, so the server (`convex/auth.ts`) and the client
 * (`src/hooks/useIsAdmin.ts`) read one definition.
 *
 * `admin` runs the operator tooling. `superadmin` (Jason, 2026-12-10: "add a
 * super admin role in clerk and then we can check for that instead") has every
 * admin power plus the owner-only views, such as leaving the admins out of the
 * usage counts.
 */

/** An admin of either kind: every admin check goes through this, so a superadmin keeps every admin power. */
export function isAdminRole(role: unknown): boolean {
  return role === "admin" || role === "superadmin";
}

/** The owner-only role. */
export function isSuperAdminRole(role: unknown): boolean {
  return role === "superadmin";
}
