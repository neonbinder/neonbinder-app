import ToolHub from "@/components/admin/ToolHub";
import { CATALOG_SECTIONS } from "@/src/layouts/admin-section-layout";

/** /catalog — the catalogue tools hub (NEO-944). */
export default function CatalogHubPage() {
  return <ToolHub tools={CATALOG_SECTIONS} />;
}
