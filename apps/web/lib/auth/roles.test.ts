import { describe, expect, it } from "vitest";
import { isAdminRole, isSuperAdminRole } from "./roles";

describe("Clerk roles", () => {
  it("treats admin and superadmin as admins, so a superadmin keeps every admin power", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("superadmin")).toBe(true);
  });

  it("treats nothing else as an admin", () => {
    for (const role of [null, undefined, "", "user", "Admin", "administrator", 1, {}]) expect(isAdminRole(role)).toBe(false);
  });

  it("only superadmin is a superadmin", () => {
    expect(isSuperAdminRole("superadmin")).toBe(true);
    for (const role of ["admin", null, undefined, "", "Superadmin"]) expect(isSuperAdminRole(role)).toBe(false);
  });
});
