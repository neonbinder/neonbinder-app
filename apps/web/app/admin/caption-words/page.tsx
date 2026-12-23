import CaptionWordManagement from "@/components/admin/CaptionWordManagement";

/**
 * /catalog/caption-words — Caption Words (NEO-856).
 *
 * The words the sticker caption generator reads: abbreviations for inserts and
 * parallels, and words it may drop. A player's short name is on the player.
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
