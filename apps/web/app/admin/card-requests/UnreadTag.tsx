/**
 * NEO-720 — "New reply" (a collector's row) or "New message" (the crew's): a
 * request whose newest message from the other side has not been opened. One
 * look wherever it shows: the dashboard's crew rows and the Collector Requests
 * list. The word is the tag, so it is read as it is seen. A solid amber fill
 * with the page ground as its text, like the Requests tab's count
 * (`.tab-count`): a tag and its tab read as one thing, and never as a
 * marketplace's soft amber pill (the eBay badge). 4.5:1 or better in both themes.
 */
export default function UnreadTag({ word }: { word: "New reply" | "New message" }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-pick-amber-ink px-2 py-0.5 text-xs font-semibold text-surface">
      {word}
    </span>
  );
}
