/**
 * NEO-743, NEO-793 — a read-only row of marketplace status chips: the admin
 * drawer's "Listable" list and the Inventory card panel's "Listed on" list.
 * Status only: nothing here is pressed and nothing is stored.
 *
 * The chip shows its name, led by a glyph for the two live states. The cues
 * are not colour alone (WCAG 1.4.1, and forced-colors mode drops the hues): a
 * filled solid chip with a check when `on`, a filled solid chip with a clock
 * when `queued`, an unfilled dashed grey chip with no glyph when `off`. The
 * glyph is `aria-hidden` and adds no text. The words come after the long form,
 * as screen-reader-only text (name, long form, state). The fills are the same
 * selected-chip tints as ChecklistSourceFilter.
 */
import { CheckIcon, ClockIcon } from "@heroicons/react/24/outline";

export type MarketplaceChipState = "on" | "queued" | "off";

export interface MarketplaceChipItem {
  key: string;
  /** What the chip shows and is named by. */
  label: string;
  /** The hover text. */
  fullName: string;
  /** Screen-reader-only long form after the visible text; none when the label already says it. */
  srLongForm?: string;
  state: MarketplaceChipState;
}

/**
 * The sites a card can be listed on, in the order they show. `label` is what
 * the chip shows and is named by; `fullName` is the hover text.
 */
export const MARKETPLACE_SITES: ReadonlyArray<{
  key: "bsc" | "ebay" | "myslabs";
  label: string;
  fullName: string;
  /** Screen-reader-only long form after the visible text; none when the label already says it. */
  srLongForm?: string;
}> = [
  {
    key: "bsc",
    label: "BSC",
    fullName: "BuySportsCards",
    srLongForm: " (BuySportsCards)",
  },
  { key: "ebay", label: "eBay", fullName: "eBay" },
  { key: "myslabs", label: "MySlabs", fullName: "MySlabs" },
];

const STATE_CLASS: Record<MarketplaceChipState, string> = {
  on: "border-neon-green-text bg-neon-green/15 text-neon-green-text",
  queued: "border-neon-blue-text bg-neon-blue/15 text-neon-blue-text",
  off: "border-dashed border-control text-ink-3",
};

const STATE_ICON: Record<MarketplaceChipState, typeof CheckIcon | null> = {
  on: CheckIcon,
  queued: ClockIcon,
  off: null,
};

const STATE_WORD: Record<MarketplaceChipState, string> = {
  on: ", on",
  queued: ", queued",
  off: ", off",
};

export default function MarketplaceChips({
  label,
  items,
}: {
  /** The list's accessible name. */
  label: string;
  items: ReadonlyArray<MarketplaceChipItem>;
}) {
  return (
    <ul
      role="list"
      aria-label={label}
      className="m-0 flex list-none flex-wrap gap-1.5 p-0"
    >
      {items.map(({ key, label: text, fullName, srLongForm, state }) => {
        const Icon = STATE_ICON[state];
        return (
          <li
            key={key}
            title={fullName}
            className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded border cursor-default ${STATE_CLASS[state]}`}
          >
            {Icon && <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />}
            {text}
            {srLongForm && <span className="sr-only">{srLongForm}</span>}
            <span className="sr-only">{STATE_WORD[state]}</span>
          </li>
        );
      })}
    </ul>
  );
}
