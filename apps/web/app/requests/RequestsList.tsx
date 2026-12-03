import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { SkeletonBars } from "@/app/collection/final/catalog/Skeleton";
import ChipGroup from "@/app/collection/final/ChipGroup";
import { ChoiceRadioGroup } from "@/components/SetUp/ui";
import { api } from "@/convex/_generated/api";
import { PLATFORM_NAME } from "@/lib/marketplace/listing-copy";
import { CLOSED_WORD, REQUEST_CHIPS, RESOLUTION_WORDS } from "@/lib/requests/kinds";
import type { RequestChip, RequestShow } from "@/lib/requests/types";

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

/** The status pill's words and look: where the request stands, from the collector's side. */
export function statusPill(row: Row): { word: string; cls: string } {
  if (row.state === "closed") {
    const word = row.resolution ? RESOLUTION_WORDS[row.resolution] : CLOSED_WORD;
    const cls =
      row.resolution === "fixed" || row.resolution === "added"
        ? "border-neon-green/60 text-neon-green-text"
        : "border-rule-strong text-ink-2";
    return { word, cls };
  }
  return row.lastMessageFrom === "crew"
    ? { word: "Your move", cls: "border-neon-blue/60 text-neon-blue-text" }
    : { word: "Waiting on our crew", cls: "border-rule-strong text-ink-2" };
}

/** A sync row's marketplace, in its name; a card or set row has none. */
function marketplaceOf(row: Row): string | undefined {
  return row.kind === "sync" && "platform" in row.subject ? PLATFORM_NAME[row.subject.platform] : undefined;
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
  // Kind chips only when the dealer has more than one kind of request.
  const chips = data?.chips ?? [];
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
      <div aria-live="polite">
        {data === undefined ? (
          <div role="status" aria-busy="true">
            <span className="sr-only">{LIST_COPY.loading}</span>
            <SkeletonBars rows={3} />
          </div>
        ) : data.rows.length === 0 ? (
          <p className="text-sm text-ink-2">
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
        <span className="block text-sm text-ink">{row.label}</span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5">
          {marketplace && <span className={`${PILL} border-rule-strong text-ink-2`}>{marketplace}</span>}
          <span className={`${PILL} ${pill.cls}`}>{pill.word}</span>
          {row.unread && (
            <span className={`${PILL} border-pick-amber-rule bg-pick-amber font-semibold text-pick-amber-ink`}>
              {LIST_COPY.newReply}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}
