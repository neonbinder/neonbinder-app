import SetsToBuild from "@/components/admin/SetsToBuild";

/**
 * /catalog/sets-to-build — Sets to Build (NEO-780).
 *
 * This year's sets the marketplaces list that still need building, each with
 * the one link its Base calls for. The list is read once on mount.
 *
 * The h1 lives in the section layout; the component heads its content with
 * the page's h2.
 */
export default function AdminSetsToBuildPage() {
  return <SetsToBuild />;
}
