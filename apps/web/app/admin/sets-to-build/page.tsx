import SetsToBuild from "@/components/admin/SetsToBuild";

/**
 * /catalog/sets-to-build — Sets to Build (NEO-780).
 *
 * The sets the marketplaces list, from the admin's oldest year through the
 * current one (NEO-1159), that still need building, each with the one link its
 * Base calls for. The list is read on mount and again after a filter or the
 * oldest year changes.
 *
 * The h1 lives in the section layout; the component heads its content with
 * the page's h2.
 */
export default function AdminSetsToBuildPage() {
  return <SetsToBuild />;
}
