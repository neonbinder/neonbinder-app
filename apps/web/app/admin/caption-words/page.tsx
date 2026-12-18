import CaptionWordManagement from "@/components/admin/CaptionWordManagement";

/**
 * /admin/caption-words — Caption Words (NEO-856).
 *
 * The words the sticker caption generator reads: abbreviations for inserts and
 * parallels, short names for players whose last name makes a caption too long,
 * and words it may drop.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */
export default function AdminCaptionWordsPage() {
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-semibold">Caption Words</h2>
      <CaptionWordManagement />
    </div>
  );
}
