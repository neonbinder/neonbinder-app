import { Pill } from "./ui";
import type { VariantRow } from "./fixture";

/** What the sources disagree on for one variant type, as the first words of a note. */
export function countMismatch(row: VariantRow): string | null {
  const off: string[] = [];
  if (row.bsc && row.bsc.count !== row.checklistCount) off.push("BuySportsCards");
  if (row.sl && row.sl.count !== row.checklistCount) off.push("SportLots");
  if (off.length === 0) return null;
  return `${off.join(" and ")} ${off.length === 1 ? "has" : "have"} a different count`;
}

/** Card counts per source, the mismatch flagged beside them. */
export default function CountsCell({ row }: { row: VariantRow }) {
  const mismatch = countMismatch(row);
  return (
    <div className="space-y-1">
      <dl className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums text-ink-2">
        <div className="flex gap-1">
          <dt className="text-ink-3">Checklist</dt>
          <dd>{row.checklistCount}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-ink-3" title="BuySportsCards">BSC</dt>
          <dd>{row.bsc ? row.bsc.count : "none"}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-ink-3" title="SportLots">SL</dt>
          <dd>{row.sl ? row.sl.count : "none"}</dd>
        </div>
      </dl>
      {mismatch && <Pill tone="warn">{mismatch}</Pill>}
    </div>
  );
}
