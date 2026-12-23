import ToolHub from "@/components/admin/ToolHub";
import { ADMIN_SECTIONS } from "@/src/layouts/admin-section-layout";

/** /admin — the operations tools hub (NEO-155; NEO-944 moved the catalogue tools to /catalog). */
export default function AdminHubPage() {
  return <ToolHub tools={ADMIN_SECTIONS} />;
}
