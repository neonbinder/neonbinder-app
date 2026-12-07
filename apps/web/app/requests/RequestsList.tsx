import { useQuery } from "convex/react";
import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { SkeletonBars } from "@/app/collection/final/catalog/Skeleton";
import ChipGroup from "@/app/collection/final/ChipGroup";
import { ChoiceRadioGroup } from "@/components/SetUp/ui";
import { api } from "@/convex/_generated/api";
import { REQUEST_CHIPS } from "@/lib/requests/kinds";
import type { RequestChip, RequestShow } from "@/lib/requests/types";
import { MARKETPLACES } from "@/app/dashboard/dash-labels";
import UnreadTag from "@/app/admin/card-requests/UnreadTag";
import { statusPill } from "./statusPill";

type Row = FunctionReturnType<typeof api.requests.mine>["rows"][number];

/** The status chips, in the order they read. */
export const SHOW_CHIPS: { value: RequestShow; label: string }[] = [
  { value: "newReply", label: "New reply" },
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
];

/** `?show=` read back: anything else is not a status chip. */
export function parseShow(raw: string | null): RequestShow | null {
  return SHOW_CHIPS.find((c) => c.value === raw)?.value ?? null;
}

/** `?kind=` read back: anything else is not a kind chip. */
export function parseKind(raw: string | null): RequestChip | null {
  return REQUEST_CHIPS.find((c) => c.id === raw)?.id ?? null;
}

export const LIST_COPY = {
  loading: "Loading…",
  emptyNewReply: "No new replies.",
  emptyOpen:
    "Nothing waiting on our crew. Can't find a card? Ask from any checklist. Cards held back from a sync? Report them from Sync status.",
  emptyClosed: "No closed requests yet.",
  newReply: "New reply",
} as const;

const PILL = "shrink-0 rounded-full border px-2 py-0.5 text-xs";

export { statusPill };

/** A sync row's marketplace, as the dashboard names it; a card or set row has none. */
function marketplaceOf(row: Row): (typeof MARKETPLACES)[keyof typeof MARKETPLACES] | undefined {
  return row.kind === "sync" && "platform" in row.subject ? MARKETPLACES[row.subject.platform] : undefined;
}

/**
 * NEO-720 — the collector's requests: the status chips, the kind chips when
 * they hold more than one kind, and the rows. Which request is open is the
 * page's (`openId`, from the URL); a row press hands its id back.
 */
export function RequestsList({
  show,
  kind,
  openId,
  onShow,
  onKind,
  onOpen,
}: {
  show: RequestShow;
  kind: RequestChip | null;
  openId: string | null;
  onShow: (show: RequestShow) => void;
  onKind: (kind: RequestChip | null) => void;
  onOpen: (id: string) => void;
}) {
  const data = useQuery(api.requests.mine, { show, ...(kind ? { kind } : {}) });
  // Picking a kind changes the query's args, and the new read is undefined
  // while it loads. The chips must outlive that gap: unmounting the group
  // drops keyboard focus to <body>. Hold the last answered set (adjusted
  // during render, never in an effect) until the next answer replaces it.
  const [heldChips, setHeldChips] = useState<RequestChip[]>([]);
  if (data !== undefined && data.chips.join() !== heldChips.join()) setHeldChips(data.chips);
  // Kind chips only when the dealer has more than one kind of request.
  const chips = data?.chips ?? heldChips;
  const kindOptions = REQUEST_CHIPS.filter((c) => chips.includes(c.id));

  return (
    <div className="space-y-3">
      <ChipGroup
        label="Show"
        value={show}
        options={SHOW_CHIPS}
        onChange={onShow}
        className="flex flex-wrap gap-2"
        chipClass={(on) =>
          `min-h-11 rounded-full border px-3 text-sm font-medium focus-outline sm:min-h-9 ${
            on
              ? "border-selection bg-neon-blue text-on-neon-blue"
              : "border-field-rule text-ink-2 hover:border-neon-blue hover:text-neon-blue-text"
          }`
        }
      />
      {kindOptions.length > 1 && (
        <ChoiceRadioGroup
          label="Kind"
          value={kind ?? ""}
          options={kindOptions.map((c) => ({ value: c.id, label: c.word, children: c.word }))}
          onChange={(next) => onKind(parseKind(next))}
        />
      )}
      <div>
        {data === undefined ? (
          <div role="status" aria-busy="true">
            <span className="sr-only">{LIST_COPY.loading}</span>
            <SkeletonBars rows={3} />
          </div>
        ) : data.rows.length === 0 ? (
          <p role="status" className="text-sm text-ink-2">
            {show === "newReply" ? LIST_COPY.emptyNewReply : show === "open" ? LIST_COPY.emptyOpen : LIST_COPY.emptyClosed}
          </p>
        ) : (
          <ul aria-label="Requests" className="space-y-1.5">
            {data.rows.map((row) => (
              <RequestRow key={row._id} row={row} open={openId === row._id} onOpen={onOpen} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function RequestRow({ row, open, onOpen }: { row: Row; open: boolean; onOpen: (id: string) => void }) {
  const pill = statusPill(row);
  const marketplace = marketplaceOf(row);
  return (
    <li>
      <button
        type="button"
        aria-current={open ? "true" : undefined}
        onClick={() => onOpen(row._id)}
        className={`w-full min-w-0 rounded-md border px-3 py-2 text-left [overflow-wrap:anywhere] focus-outline ${
          open ? "border-neon-blue bg-raised" : "border-rule-strong hover:border-neon-blue"
        }`}
      >
        <span className="block text-sm text-ink">
          {/* NEO-381 — a photo suggestion is named as the crew's queue names it. */}
          {row.kind === "photo" && <span className="text-ink-3">Photo: </span>}
          {row.label}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5">
          {marketplace && (
            <span className={`${PILL} border-rule-strong text-ink-2`}>
              {/* The short name is seen, the full one read: the dashboard's pill. */}
              <span aria-hidden="true">{marketplace.short}</span>
              <span className="sr-only">{marketplace.name}</span>
            </span>
          )}
          <span className={`${PILL} ${pill.cls}`}>{pill.word}</span>
          {row.unread && <UnreadTag word={LIST_COPY.newReply} />}
        </span>
      </button>
    </li>
  );
}
