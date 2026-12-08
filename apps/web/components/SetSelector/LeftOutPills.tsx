import { useId, type ReactNode } from "react";

/**
 * NEO-665 (Jason: "one purple pill for each thing we've dropped") — what a
 * listing title left out to fit, as one purple pill per item. The one
 * rendering every title surface uses: the Tidy Up "Listing title" tile, the
 * card drawer, and both lines of the Card titles step.
 *
 * Structure: a wrapper `<div>` (carries `id`, so a field's `aria-describedby`
 * reads the label, the pills and any `trailing` text), the visible label "Left
 * out to fit", and a `<ul role="list">` (the role keeps list semantics in
 * Safari/VoiceOver, which drops them under `list-style: none`) with one `<li>`
 * per item. Each item but the last ends in a screen-reader-only ", " so a
 * flattened read does not run the items together; the visible pill text is
 * still just the item.
 *
 * The list is named by the label (`aria-labelledby`, so it is read once)
 * unless `listNamed` is false. A wrapper that an `aria-describedby` points at
 * must pass `listNamed={false}`: a named list inside a description is replaced
 * by its name, which drops the pills from what is read. Pills wrap onto
 * further lines and never clip.
 *
 * Renders nothing for an empty list: a title with nothing to name shows no
 * line at all. Display only; nothing is stored from this.
 *
 * NEO-712: pass `onRestore` and each pill becomes a button named "Put back
 * <item>" (still inside its `<li>`, so the list, the count and the pill text
 * read as before). Every other caller leaves it off and gets the plain pills.
 */
/** NEO-743 — the line's words when nothing was cut for room. */
export const NOT_IN_STORED_TITLE = "Not in the stored title.";

export default function LeftOutPills({
  items,
  id,
  className = "",
  trailing,
  listNamed = true,
  onRestore,
  room,
}: {
  items: readonly string[];
  /** On the wrapper, for an `aria-describedby` that points at the whole line. */
  id?: string;
  /** Spacing from the caller ("mt-1"). */
  className?: string;
  /** Plain text after the pills ("(3 cards)"). */
  trailing?: ReactNode;
  /**
   * Name the `<ul>` by the visible label (default). Pass false when `id` is
   * referenced by an `aria-describedby`, so the description keeps the pills.
   */
  listNamed?: boolean;
  /** Opt in to buttons: called with the item that was pressed. */
  onRestore?: (item: string) => void;
  /**
   * The characters the title has left under its cap. When every item would
   * fit in them the title was not cut for room, it is just missing the
   * piece (a tag defined after the title was written): the line then says
   * "Not in the stored title." and, with `onRestore`, each pill reads "Put
   * back X". Wording only; the items are the same.
   */
  room?: number;
}) {
  const labelId = useId();
  if (items.length === 0) return null;
  // One space and the item: how the generator joins a piece onto a title.
  const fits = room !== undefined && items.every((item) => item.length + 1 <= room);
  const label = fits ? NOT_IN_STORED_TITLE : "Left out to fit";
  return (
    <div id={id} className={`flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs ${className}`.trim()}>
      <span id={labelId} className="text-ink-2">
        {label}
      </span>
      <ul role="list" aria-labelledby={listNamed ? labelId : undefined} className="flex min-w-0 flex-wrap gap-1">
        {items.map((item, index) => (
          <li
            key={`${item}-${index}`}
            className={`max-w-full rounded-full border border-neon-purple-text/60 bg-neon-purple/10 text-neon-purple-text wrap-anywhere ${
              onRestore ? "" : "px-2 py-0.5"
            }`}
          >
            {onRestore ? (
              <button
                type="button"
                title={`Put back ${item}`}
                aria-label={`Put back ${item}`}
                onClick={() => onRestore(item)}
                className="focus-outline max-w-full cursor-pointer rounded-full px-2 py-1 text-left wrap-anywhere hover:bg-neon-purple/20"
              >
                {fits ? `Put back ${item}` : item}
              </button>
            ) : (
              item
            )}
            {index < items.length - 1 && <span className="sr-only">, </span>}
          </li>
        ))}
      </ul>
      {trailing}
    </div>
  );
}
