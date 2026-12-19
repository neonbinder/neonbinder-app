import StaffCodeManagement from "@/components/admin/StaffCodeManagement";

/**
 * /admin/staff-codes — Staff Codes (NEO-915).
 *
 * The role codes a staff card prints after a name (HC, PC, MGR), which come off
 * the name before it is matched.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */
export default function AdminStaffCodesPage() {
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-semibold">Staff Codes</h2>
      <StaffCodeManagement />
    </div>
  );
}
