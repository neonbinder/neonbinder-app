import TagManagement from "@/components/admin/TagManagement";

/**
 * /catalog/tags — Tags (NEO-743).
 *
 * The card-tag vocabulary Tidy Up builds: give a tag a chip and a name (NEO-915),
 * leave it out of listings by clearing both, or forget it so Tidy Up asks again.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */
export default function AdminTagsPage() {
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-semibold">Tags</h2>
      <TagManagement />
    </div>
  );
}
