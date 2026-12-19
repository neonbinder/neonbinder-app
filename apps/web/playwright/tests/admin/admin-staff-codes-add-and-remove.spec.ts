// R1, NEO-915: Admin -> Staff Codes is where the codes that come off the end of a name are kept:
// the starting codes are listed, one is added and removed there, and a code the rules refuse says
// why and changes nothing.
//   1. The admin hub's tile opens the screen; Back returns to the hub. The tab opens it again, and
//      the 18 starting codes are listed, MGR among them.
//   2. A code typed in lower case is added in upper case, and is still there after a fresh load.
//   3. Refused, each in its own words under the field, which keeps what was typed: a starting code
//      ("hc"), the code just added, and N.
//   4. The added code is removed; the starting codes stand.
//
// R2: a refusal is read from the alert AND from the field it describes.
//
// PARALLEL SAFETY (SET-REGISTRY.md "Staff codes"): the list is global, so the spec adds and removes
// one code of its own (`ownStaffCode`), never removes a starting code, never counts the list, and
// its code goes in a finally.
//
// NOT PROVED HERE (unit tests are the proof): the first edit writing the starting codes, the last
// code staying, the 100-code cap, the other refusals (blank, digits, too short, too long) and where
// focus goes after a Remove, which depends on the neighbours other workers add
// (convex/staffCodes.test.ts, components/admin/StaffCodeManagement.test.tsx). That the list reaches
// real names: tests/set-selector/staff-code-added-on-admin-comes-off-a-typed-name.spec.ts.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addStaffCode,
  openStaffCodesTab,
  ownStaffCode,
  removeStaffCodeButton,
  staffCodeField,
  staffCodeList,
  staffCodeNotice,
  withStaffCodeCleanup,
} from "../../support/staff-codes";

/** Spelled out, not imported from the product: a code dropped from the starting list is a red here. */
const STARTING = [
  "ACO", "AT", "BC", "CM", "CO", "GA", "GM", "HC", "INH", "KYU", "MAS", "MGR", "MP", "PC", "SAGM", "SC", "SCO", "TA",
];
const N_REFUSED = 'N is already read after another code ("MP / N"), so it doesn\'t need a code of its own.';

test(
  "Staff Codes — the starting codes are listed, a code is added and removed, and a refused one says why (NEO-915)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const CODE = ownStaffCode(env);
    const tile = page.getByRole("link", { name: /Choose the staff codes/ });
    const field = staffCodeField(page);
    const add = page.getByRole("button", { name: "Add staff code", exact: true });

    /** `typed` is refused with `message`, and stays in the field. */
    const expectRefused = async (typed: string, message: string) => {
      await field.fill(typed);
      await expect(page.getByRole("alert").filter({ hasText: /\S/ }), "typing clears the last refusal").toHaveCount(0);
      await add.click();
      await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
      await expect(field).toHaveAccessibleDescription(message);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field, "what was typed is kept").toHaveValue(typed);
      await expect(field, "a refused add goes back to its field").toBeFocused();
    };

    await withStaffCodeCleanup(page, CODE, async () => {
      // ── 1. THE HUB'S TILE, BACK, THE TAB, AND THE STARTING CODES ──
      await signIn("/admin");
      await expect(tile).toBeVisible({ timeout: LAUNCH_GATE });
      await tile.click();
      await expect(staffCodeList(page)).toBeVisible();
      await page.goBack();
      await expect(tile).toBeVisible();
      await expect(staffCodeList(page)).toHaveCount(0);
      await openStaffCodesTab(page);
      await expect(page.getByRole("heading", { name: "Staff Codes", exact: true, level: 2 })).toBeVisible();
      for (const code of STARTING) {
        await expect(removeStaffCodeButton(page, code), `${code} is a starting code`).toBeVisible();
      }
      await expect(removeStaffCodeButton(page, CODE)).toHaveCount(0);
      await expectAccessible(page, { label: "Staff Codes list" });

      // ── 2. ADD, TYPED IN LOWER CASE ──
      await addStaffCode(page, CODE.toLowerCase());
      await expect(staffCodeList(page).getByText(CODE, { exact: true }), "shown in upper case").toBeVisible();
      await expect(staffCodeNotice(page, `Added ${CODE}.`)).toBeAttached();
      await expect(field, "ready for the next one").toHaveValue("");
      await expect(field).toBeFocused();
      await page.goto("/admin/staff-codes");
      await expect(removeStaffCodeButton(page, CODE), "stored").toBeVisible({ timeout: LAUNCH_GATE });

      // ── 3. REFUSED ──
      await expectRefused("hc", "HC is already a staff code.");
      await expectAccessible(page, { label: "Staff Codes, a refused add" });
      await expectRefused(CODE.toLowerCase(), `${CODE} is already a staff code.`);
      await expectRefused("N", N_REFUSED);
      await expect(removeStaffCodeButton(page, "HC"), "HC is listed once").toHaveCount(1);
      await expect(removeStaffCodeButton(page, CODE)).toHaveCount(1);
      await expect(removeStaffCodeButton(page, "N"), "N was not added").toHaveCount(0);

      // ── 4. REMOVE ──
      await removeStaffCodeButton(page, CODE).click();
      await expect(removeStaffCodeButton(page, CODE)).toHaveCount(0);
      await expect(staffCodeNotice(page, `Removed ${CODE}.`)).toBeAttached();
      for (const code of ["HC", "MGR"]) await expect(removeStaffCodeButton(page, code), `${code} stands`).toBeVisible();
    });
  },
);
