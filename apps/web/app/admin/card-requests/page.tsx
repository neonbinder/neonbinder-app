import { useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { Infer } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { requestStatusValidator } from "@/convex/collectionRequests";
import ChipGroup from "@/app/collection/final/ChipGroup";
import { PLATFORM_NAME } from "@/lib/marketplace/listing-copy";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import RequestReview from "./RequestReview";
import PhotoReview from "./PhotoReview";
import SyncReportReview from "./SyncReportReview";
import AlsoReportedTag from "./AlsoReportedTag";
import UnreadTag from "./UnreadTag";
import { reportSummary, waitedFor } from "./syncReportCopy";

/** A request's status as the card and set queue reads it (a request the collector closed is nobody's to review). */
type RequestStatus = Infer<typeof requestStatusValidator>;
type Status = Exclude<RequestStatus, "closed">;

const FILTERS: { id: Status; label: string }[] = [
  { id: "waiting", label: "Waiting" },
  { id: "declined", label: "Not added" },
  { id: "added", label: "Added" },
];

/** `?kind=sync`: the Sync reports list in place of card and set requests. */
export const SYNC_KIND = "sync";

/** What the list shows: card and set requests by status, or open sync reports. */
type View = { kind: "requests"; status: Status } | { kind: "sync" };

/** The "Show" chips: one per request status, then Sync reports. */
type Chip = Status | typeof SYNC_KIND;
const CHIPS: { value: Chip; label: string }[] = [
  ...FILTERS.map((f) => ({ value: f.id, label: f.label })),
  { value: SYNC_KIND, label: "Sync reports" },
];
const chipOf = (view: View): Chip => (view.kind === "sync" ? SYNC_KIND : view.status);
const viewOfChip = (chip: Chip): View => (chip === SYNC_KIND ? { kind: "sync" } : { kind: "requests", status: chip });

function viewOf(params: URLSearchParams): View {
  if (params.get("kind") === SYNC_KIND) return { kind: "sync" };
  const status = params.get("status");
  const known = FILTERS.find((f) => f.id === status);
  return { kind: "requests", status: known ? known.id : "waiting" };
}

/** The URL for a view, with nothing open. Waiting requests is the bare page. */
function paramsOf(view: View): URLSearchParams {
  const next = new URLSearchParams();
  if (view.kind === "sync") next.set("kind", SYNC_KIND);
  else if (view.status !== "waiting") next.set("status", view.status);
  return next;
}

/** What a queue row's title starts with, by its kind. NEO-381 adds a collector's stock photo suggestion. */
const KIND_WORD = { card: "Card: ", set: "Set: ", photo: "Photo: " } as const;

/**
 * NEO-381 — the review for one card, set or photo request. The list names
 * the kind when the item is in it; a link to one it doesn't show (another
 * chip's, or while the list loads) asks the photo review, which answers null
 * for a card or set request, and only then draws the card and set review.
 * Keyed by the request, so the kind it settles on is that request's.
 */
function CatalogReview({
  requestId,
  listedKind,
  onDone,
}: {
  requestId: string;
  listedKind: keyof typeof KIND_WORD | undefined;
  onDone: () => void;
}) {
  // Kept once known: a decided request leaves the Waiting list, and its review must stay put with its outcome.
  const [known, setKnown] = useState(listedKind);
  const photo = useQuery(api.catalogPhotos.review, (known ?? listedKind) ? "skip" : { requestId });
  const kind = known ?? listedKind ?? (photo === undefined ? undefined : photo ? "photo" : "card");
  if (kind !== undefined && known === undefined) setKnown(kind);
  if (kind === undefined) return <p className="text-sm text-ink-3">Loading…</p>;
  return kind === "photo" ? (
    <PhotoReview requestId={requestId} onDone={onDone} />
  ) : (
    <RequestReview requestId={requestId} onDone={onDone} />
  );
}

/** History state on an entry opened from the bare list, so "Back to the list" can step back to it. */
type OpenState = { fromList?: boolean } | null;

/**
 * /admin/card-requests — NEO-361. What collectors asked us to add: a card in
 * a set we have, or a set we don't. Pick one to review it: approve it as a
 * catalog card (one already there, or one added here), approve a set once
 * it is built in the set builder, or decline with a note the collector
 * reads. Approving moves the collector's copies onto the catalog card;
 * declining leaves the card theirs, privately.
 *
 * NEO-536 — and the held-back sets collectors reported (`?kind=sync`).
 *
 * NEO-720: every ask is a request with a thread, and a review is that thread
 * with the kind's own actions in it. The sync list is one row per collector's
 * request ("+N reported" says how many others have the same set open); a row
 * whose collector wrote last says "New message" and comes first. Closing one
 * as Fixed or Not a bug closes every open report on that set. Opened bare, the
 * page lands on the chip that holds a message the crew has not opened (Sync
 * reports when only they have one; Waiting otherwise), replacing the bare entry
 * and holding the list ("Loading…") until it is decided; a URL that names a
 * view or an item always wins and shows at once.
 *
 * The view lives in the URL so Back works: each "Show" chip (`?status=`,
 * `?kind=sync`) is a view of its own and pushes an entry, as a tab does, and
 * opening one item (`?open=<id>`, a request's id) pushes one, so Back steps back one view at a time. The
 * dashboard links straight to one item. A malformed `?open=` id is harmless:
 * both reviews take a plain string and the server normalizes it, so it reads
 * as "not there". Whenever an item closes (Back to the list, browser Back or
 * Forward), the keyboard goes back to the list. The chips are the house
 * roving radio group (`ChipGroup`): one Tab stop, the arrow keys move and
 * pick.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */
export default function AdminCardRequestsPage() {
  useDocumentTitle("Card Requests · Admin");
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const view = viewOf(params);
  const openId = params.get("open")?.trim() || null;
  const sync = view.kind === "sync";

  // A bare URL lands on the chip that holds a message the crew has not opened: Waiting unless only the
  // sync reports have one. Read once, until it answers or the admin picks a chip; then the URL says it.
  const bare = params.toString() === "";
  // A page that opened with params never runs the landing pick: a later bare URL is the admin's own pick.
  const [landed, setLanded] = useState<"sync" | "stay" | null>(() => (params.toString() === "" ? null : "stay"));
  // The list waits for that decision, so it never shows Waiting and then jumps; a URL with params shows at once.
  const deciding = bare && landed !== "stay";
  const unread = useQuery(api.requests.queue, bare && landed === null ? { view: "open" } : "skip");
  if (landed === null && unread) {
    const fresh = unread.rows.filter((r) => r.crewUnread);
    setLanded(fresh.length > 0 && fresh.every((r) => r.kind === "sync") ? "sync" : "stay");
  }
  // Once: the router hands back a new `setParams` on every URL change, and a later bare URL is the admin's own pick.
  const replaced = useRef(false);
  useEffect(() => {
    if (landed !== "sync" || replaced.current) return;
    replaced.current = true;
    setParams(paramsOf({ kind: SYNC_KIND }), { replace: true });
  }, [landed, setParams]);

  const requests = useQuery(api.collectionRequests.queue, view.kind === "requests" ? { status: view.status } : "skip");
  // The open requests whose collector wrote last: the "New message" rows, card and set requests apart from listing reports.
  const unreadCatalog = useQuery(
    api.requests.queue,
    view.kind === "requests" && view.status === "waiting" ? { view: "open", kind: "catalog" } : "skip",
  );
  const reports = useQuery(api.requests.queue, sync ? { view: "open", kind: "listings" } : "skip");
  const unreadIds = new Set((unreadCatalog?.rows ?? []).filter((r) => r.crewUnread).map((r) => r._id as string));
  const queueRef = useRef<HTMLElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);

  // An item closed, however it went (Back to the list, browser Back or
  // Forward): the review is gone, so the keyboard goes back to the list. Not
  // when a chip closed it: the keyboard is on the chips and stays there.
  const wasOpen = useRef(openId);
  useEffect(() => {
    const closed = wasOpen.current !== null && openId === null;
    wasOpen.current = openId;
    if (closed && !chipsRef.current?.contains(document.activeElement)) queueRef.current?.focus();
  }, [openId]);

  // A chip is a view of its own: it pushes, so Back steps back to the last one.
  const showView = (next: View) => {
    setLanded("stay");
    if (chipOf(next) === chipOf(view) && openId === null) return;
    setParams(paramsOf(next));
  };
  const openItem = (id: string) => {
    if (id === openId) return;
    const next = new URLSearchParams(params);
    next.set("open", id);
    setParams(next, { state: { fromList: openId === null } satisfies OpenState });
  };
  // Opened from the list: one step back is the list (the chip's own entry
  // sits before it). Opened from a link: drop the item in place.
  const backToList = () => {
    if ((location.state as OpenState)?.fromList) {
      void navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete("open");
    setParams(next, { replace: true });
  };

  // Ages count from when the page opened; a refresh brings them up to date.
  const [now] = useState(() => Date.now());
  const itemClass = (open: boolean) =>
    `w-full min-w-0 rounded-md border px-3 py-2 text-left [overflow-wrap:anywhere] focus-outline ${
      open ? "border-neon-blue bg-raised" : "border-rule-strong hover:border-neon-blue"
    }`;
  const chipClass = (on: boolean) =>
    `min-h-11 rounded-full sm:min-h-9 border px-3 text-sm focus-outline ${
      on
        ? "border-selection bg-neon-blue text-on-neon-blue"
        : "border-field-rule text-ink-2 hover:border-neon-blue hover:text-neon-blue-text"
    }`;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="mb-1 text-2xl font-semibold">Card Requests</h2>
        <p className="text-sm text-ink-3">
          {sync
            ? "Sets collectors reported as held back or failing to sync. Closing one closes every report on that set."
            : "Cards, sets and photos collectors asked us to add."}
        </p>
      </div>

      <div ref={chipsRef}>
        <ChipGroup
          label="Show"
          value={chipOf(view)}
          options={CHIPS}
          onChange={(chip) => showView(viewOfChip(chip))}
          className="flex flex-wrap gap-2"
          chipClass={chipClass}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <section
          ref={queueRef}
          tabIndex={-1}
          aria-label={sync ? "Reports" : "Requests"}
          className="min-w-0 space-y-2 rounded-md focus-outline"
        >
          {deciding ? (
            <p className="text-sm text-ink-3">Loading…</p>
          ) : view.kind === "requests" ? (
            requests === undefined ? (
              <p className="text-sm text-ink-3">Loading…</p>
            ) : requests.length === 0 ? (
              <p className="text-sm text-ink-3">{view.status === "waiting" ? "Nothing waiting. Nice." : "Nothing here."}</p>
            ) : (
              <ul className="space-y-1.5">
                {requests.map((r) => (
                  <li key={r._id}>
                    <button
                      type="button"
                      aria-current={openId === r._id ? "true" : undefined}
                      onClick={() => openItem(r._id)}
                      className={itemClass(openId === r._id)}
                    >
                      <span className="block text-sm text-ink">
                        <span className="text-ink-3">{KIND_WORD[r.kind]}</span>
                        {r.label}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                        <span>
                          {new Date(r.requestedAt).toLocaleDateString()}
                          {r.hasPhotos && r.kind !== "photo" ? " · photos" : ""}
                          {r.previousResolution ? ` · reopened, was ${r.previousResolution === "added" ? "added" : "declined"}` : ""}
                        </span>
                        {unreadIds.has(r._id) && <UnreadTag word="New message" />}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : reports === undefined ? (
            <p className="text-sm text-ink-3">Loading…</p>
          ) : reports.rows.length === 0 ? (
            <p className="text-sm text-ink-3">No sync reports open. Smooth sailing.</p>
          ) : (
            <>
              <ul className="space-y-1.5">
                {reports.rows.map((r) => (
                  <li key={r._id}>
                    <button
                      type="button"
                      aria-current={openId === r._id ? "true" : undefined}
                      onClick={() => openItem(r._id)}
                      className={itemClass(openId === r._id)}
                    >
                      <span className="block text-sm text-ink">
                        {"platform" in r.subject && <span className="text-ink-3">{PLATFORM_NAME[r.subject.platform]}: </span>}
                        {r.label}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                        <span>
                          {reportSummary(r.heldBack ?? 0, r.failed === true)}, {waitedFor(r.openedAt, now)}
                        </span>
                        <AlsoReportedTag n={r.alsoReportedBy ?? 0} />
                        {r.crewUnread && <UnreadTag word="New message" />}
                      </span>
                      {r.note && <span className="mt-1 block line-clamp-2 text-xs text-ink-2">“{r.note}”</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {reports.more && (
                <p className="text-xs text-ink-3">More waiting past these. Close a few and they move up.</p>
              )}
            </>
          )}
        </section>

        <section aria-label="Review" className="min-w-0">
          {openId ? (
            sync ? (
              <SyncReportReview key={openId} reportId={openId} onDone={backToList} />
            ) : (
              <CatalogReview
                key={openId}
                requestId={openId}
                listedKind={requests?.find((r) => r._id === openId)?.kind}
                onDone={backToList}
              />
            )
          ) : (
            <p className="text-sm text-ink-3">{sync ? "Pick a report to review it." : "Pick a request to review it."}</p>
          )}
        </section>
      </div>
    </div>
  );
}
