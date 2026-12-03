/**
 * NEO-720 — "New reply" (a collector's row) or "New message" (the crew's): a
 * request whose newest message from the other side has not been opened. One
 * look wherever it shows: the dashboard's crew rows and the Card Requests
 * list. The word is the tag, so it is read as it is seen; the amber is the
 * Requests tab's own hue, so a tag and its tab read as one thing.
 */
export default function UnreadTag({ word }: { word: "New reply" | "New message" }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-pick-amber-rule bg-pick-amber px-2 py-0.5 text-xs font-semibold text-pick-amber-ink">
      {word}
    </span>
  );
}
