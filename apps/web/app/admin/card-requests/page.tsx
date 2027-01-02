import { useQuery } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import ChipGroup from "@/app/collection/final/ChipGroup";
import { NavCountBadge, navCountDescription, navCountText, withReview } from "@/components/modules/binder-tabs";
import NeonButton from "@/components/modules/NeonButton";
import { Switch } from "@/components/primitives/Switch";
import { RESOLUTION_WORDS } from "@/lib/requests/kinds";
import { CLOSED_QUEUE_MAX, CLOSED_QUEUE_PAGE } from "@/lib/requests/limits";
import { PLATFORM_NAME } from "@/lib/marketplace/listing-copy";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import RequestReview from "./RequestReview";
import PhotoReview from "./PhotoReview";
import ScanPhotoQueue from "./ScanPhotoQueue";
import SyncReportReview from "./SyncReportReview";
import AlsoReportedTag from "./AlsoReportedTag";
import UnreadTag from "./UnreadTag";
import { reportSummary, waitedFor } from "./syncReportCopy";

/** `?kind=sync`: the Sync reports list. */
export const SYNC_KIND = "sync";
/** `?kind=catalog`: the Card requests list (card, set and photo requests). */
export const CATALOG_KIND = "catalog";
/** `?kind=photos`: the shared photos to review (NEO-976); `&open=<id>` is then a checklist. */
export const PHOTOS_KIND = "photos";
/** `&resolved=1`: the Card requests or Sync reports list with its resolved requests beneath the open ones. */
export const RESOLVED_PARAM = "resolved";

/** What the list shows: every open request (the bare page), the card, set and photo ones, the sync reports, or the shared photos. */
type View = "waiting" | "cards" | "sync" | "photos";

const CHIPS: { value: View; label: string }[] = [
  { value: "waiting", label: "Waiting" },
  { value: "cards", label: "Card requests" },
  { value: "sync", label: "Sync reports" },
  { value: "photos", label: "Shared photos" },
];

/** An old `?status=...` URL names no view of today's: it reads as Waiting. */
function viewOf(params: URLSearchParams): View {
  const kind = params.get("kind");
  if (kind === SYNC_KIND) return "sync";
  if (kind === CATALOG_KIND) return "cards";
  if (kind === PHOTOS_KIND) return "photos";
  return "waiting";
}

/** Whether the view lists its resolved requests too: a Card requests or Sync reports tab, switched on. Waiting is open requests only. */
function resolvedOf(params: URLSearchParams, view: View): boolean {
  return (view === "cards" || view === "sync") && params.get(RESOLVED_PARAM) === "1";
}

/** The URL for a view, with nothing open and Resolved off. Waiting is the bare page. */
function paramsOf(view: View): URLSearchParams {
  const next = new URLSearchParams();
  if (view === "sync") next.set("kind", SYNC_KIND);
  else if (view === "cards") next.set("kind", CATALOG_KIND);
  else if (view === "photos") next.set("kind", PHOTOS_KIND);
  return next;
}

/** One request in the list, whatever its kind. */
type Row = FunctionReturnType<typeof api.requests.queue>["rows"][number];
type Kind = Row["kind"];

/** What a row's title starts with when it isn't a sync report (that names its marketplace). */
const KIND_WORD = { card: "Card: ", set: "Set: ", photo: "Photo: " } as const;

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/**
 * The "what, waited N" line (a resolved row says how it ended and when: "Fixed
 * on Nov 13, 2026"). A sync report names what it holds back; a card,
 * set or photo request says "photos" when it carries some and "reopened, was
 * added/declined" when the collector wrote again after a decision.
 */
function rowSummary(r: Row, now: number): string {
  const photos = r.kind !== "sync" && r.kind !== "photo" && r.hasPhotos === true ? "photos" : null;
  if (r.state === "closed" && r.resolution !== undefined) {
    const ended = `${RESOLUTION_WORDS[r.resolution]}${r.closedAt !== undefined ? ` on ${DATE.format(r.closedAt)}` : ""}`;
    return [photos, ended].filter((w): w is string => w !== null).join(" · ");
  }
  const waited = waitedFor(r.openedAt, now);
  if (r.kind === "sync") return `${reportSummary(r.heldBack ?? 0, r.failed === true)}, ${waited}`;
  const what = [
    photos,
    r.state === "open" && r.resolution !== undefined ? `reopened, was ${r.resolution === "added" ? "added" : "declined"}` : null,
  ].filter((w): w is string => w !== null);
  return [...what, waited].join(" · ");
}

/**
 * One request in the list, the same look for every kind: the kind (a card,
 * set or photo) or the marketplace (a sync report) first, the label, what it
 * is and how long it has waited, the "New message" and "+N reported" tags, and
 * the collector's latest note quoted beneath.
 */
function RequestRow({
  r,
  now,
  open,
  onOpen,
  itemClass,
}: {
  r: Row;
  now: number;
  open: boolean;
  onOpen: () => void;
  itemClass: string;
}) {
  return (
    <button type="button" aria-current={open ? "true" : undefined} onClick={onOpen} className={itemClass}>
      <span className="block text-sm text-ink">
        <span className="text-ink-3">
          {"platform" in r.subject ? `${PLATFORM_NAME[r.subject.platform]}: ` : r.kind === "sync" ? "" : KIND_WORD[r.kind]}
        </span>
        {r.label}
      </span>
      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
        <span>{rowSummary(r, now)}</span>
        <AlsoReportedTag n={r.alsoReportedBy ?? 0} />
        {r.crewUnread && r.state === "open" && <UnreadTag word="New message" />}
      </span>
      {r.note && <span className="mt-1 block line-clamp-2 text-xs text-ink-2">“{r.note}”</span>}
    </button>
  );
}

/**
 * The review for one request, chosen by its kind. The list names the kind when
 * the request is in it; a link to one the list doesn't show (another view's,
 * or while the list loads) asks the server (`requests.crewThread`). A bad or
 * gone id answers null and falls to the view's own review (the sync review on
 * Sync reports, the card and set review elsewhere), which reads it as "not
 * there". Keyed by the request, so the kind it settles on is that request's.
 */
function RequestReviewPane({
  requestId,
  listedKind,
  fallbackKind,
  onDone,
}: {
  requestId: string;
  listedKind: Kind | undefined;
  fallbackKind: Kind;
  onDone: () => void;
}) {
  // Kept once known: a decided request leaves the list, and its review must stay put with its outcome.
  const [known, setKnown] = useState(listedKind);
  const thread = useQuery(api.requests.crewThread, (known ?? listedKind) ? "skip" : { id: requestId });
  const kind = known ?? listedKind ?? (thread === undefined ? undefined : thread ? thread.request.kind : fallbackKind);
  if (kind !== undefined && known === undefined) setKnown(kind);
  if (kind === undefined) return <p className="text-sm text-ink-3">Loading…</p>;
  if (kind === "sync") return <SyncReportReview reportId={requestId} onDone={onDone} />;
  return kind === "photo" ? (
    <PhotoReview requestId={requestId} onDone={onDone} />
  ) : (
    <RequestReview requestId={requestId} onDone={onDone} />
  );
}

/** One line under the title, true of the view. */
const INTRO: Record<View, string> = {
  waiting: "Every open request from collectors. New messages first, then the oldest.",
  cards: "Cards, sets and photos collectors asked us to add.",
  sync: "Sets collectors reported as held back or failing to sync. Closing one closes every report on that set.",
  photos: "Card photos collectors shared. Live ones are already up; waiting ones need your OK.",
};

/** What an empty request list says (the shared photos say their own). */
const EMPTY: Record<Exclude<View, "photos">, string> = {
  waiting: "No open requests. Nice.",
  cards: "No card requests waiting. Nice.",
  sync: "No sync reports open. Smooth sailing.",
};

/** History state on an entry opened from the bare list, so "Back to the list" can step back to it. */
type OpenState = { fromList?: boolean } | null;

/**
 * /admin/card-requests — Collector Requests. NEO-361, NEO-916. Everything
 * collectors have open with us, in one list: Waiting (the bare page) is every
 * open request of every kind, Card requests the cards, sets and photos
 * collectors asked us to add (`?kind=catalog`), Sync reports the held-back or
 * failing sets they reported (`?kind=sync`, NEO-536). The server's order
 * holds: a collector's message the crew has not opened first, then the oldest.
 * Card requests and Sync reports have a Resolved switch, off by default
 * (`&resolved=1`): on, that tab's resolved requests follow the open ones,
 * newest decided first, each saying how it ended and when. A collector's own
 * withdrawal has no resolution and is never listed. Switching chips starts
 * the other tab with it off. Pick one to review it: approve a card or set (a set once it is built in the
 * set builder), decline with a note the collector reads, or answer a sync
 * report and close it as Fixed or Not a bug (which closes every open report on
 * that set). Approving moves the collector's copies onto the catalog card;
 * declining leaves the card theirs, privately.
 *
 * NEO-720: every ask is a request with a thread, and a review is that thread
 * with the kind's own actions in it. One row look for every kind; a sync row
 * says "+N reported" for the others who have the same set open and a row whose
 * collector wrote last says "New message". The review is chosen by the
 * request's kind, from the listed row or, for a link to one the list doesn't
 * show, by asking the server.
 *
 * NEO-976: Shared photos (`?kind=photos`, `./ScanPhotoQueue`) is not a request
 * list: it is the photos collectors shared as stock photos, by checklist.
 *
 * The view lives in the URL so Back works: each "Show" chip (the bare page,
 * `?kind=catalog`, `?kind=sync`, `?kind=photos`) is a view of its own and
 * pushes an entry, as a tab does, and opening one item (`?open=<id>`, a
 * request's id, or a checklist's on Shared photos) pushes one, so
 * Back steps back one view at a time. An old `?status=` URL reads as Waiting.
 * The dashboard links straight to one item. A malformed `?open=` id is
 * harmless: the reviews take a plain string and the server normalizes it, so
 * it reads as "not there". Whenever an item closes (Back to the list, browser
 * Back or Forward), the keyboard goes back to the list. The chips are the
 * house roving radio group (`ChipGroup`): one Tab stop, the arrow keys move
 * and pick.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */
export default function AdminCollectorRequestsPage() {
  useDocumentTitle("Collector Requests · Admin");
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const view = viewOf(params);
  const openId = params.get("open")?.trim() || null;
  const sync = view === "sync";
  const resolved = resolvedOf(params, view);

  // NEO-976: the shared photos to review, in a pink count on their chip (none at zero or while it loads).
  const review = useQuery(api.catalogPhotos.reviewCount, {});
  const reviewCount = withReview(undefined, review);
  const reviewText = navCountText(reviewCount);
  const reviewId = useId();
  const chips = CHIPS.map((chip) =>
    chip.value === "photos" && reviewText
      ? {
          ...chip,
          describedBy: reviewId,
          // A flex row keeps the chip its own height; the pill tucks nearer the rounded end.
          label: (
            <span className="-mr-1 inline-flex items-center gap-2.5">
              {chip.label}
              <NavCountBadge id={reviewId} text={reviewText} description={navCountDescription(reviewCount)} tone="pink" />
            </span>
          ),
        }
      : chip,
  );

  const list = useQuery(
    api.requests.queue,
    view === "photos"
      ? "skip"
      : view === "sync"
        ? { view: "open", kind: "listings" }
        : view === "cards"
          ? { view: "open", kind: "catalog" }
          : { view: "open" },
  );
  // Only while Resolved is on: the tab's decided requests, newest first, beneath the open ones, a page at a time.
  // The page size lives with its tab: another chip or the switch turning on or off starts at one page again.
  const tab = `${view}|${resolved}`;
  const [asked, setAsked] = useState({ tab, limit: CLOSED_QUEUE_PAGE });
  const limit = asked.tab === tab ? asked.limit : CLOSED_QUEUE_PAGE;
  // Leaving the tab (or the switch) forgets the pages asked for, so coming back starts at one page.
  if (asked.tab !== tab) setAsked({ tab, limit: CLOSED_QUEUE_PAGE });
  const done = useQuery(
    api.requests.queue,
    resolved ? { view: "closed", kind: sync ? "listings" : "catalog", limit } : "skip",
  );
  // The rows already shown stay on screen while the next page loads (a read with new args answers undefined first).
  // Kept by what it holds (the rows' ids), so an answer that is the same again sets nothing.
  const [kept, setKept] = useState<{ tab: string; sig: string; data: NonNullable<typeof done> } | null>(null);
  const sig = done === undefined ? "" : `${done.more}|${done.rows.map((r) => r._id).join(",")}`;
  if (done !== undefined && (kept?.tab !== tab || kept.sig !== sig)) setKept({ tab, sig, data: done });
  const shownDone = done ?? (kept?.tab === tab ? kept.data : undefined);
  const listedRow = (id: string) => list?.rows.find((r) => r._id === id) ?? shownDone?.rows.find((r) => r._id === id);
  const resolvedRef = useRef<HTMLUListElement>(null);
  // "Show more": where the new page starts; when it lands, the keyboard goes to its first row.
  const newPageFrom = useRef<number | null>(null);
  const loadingMore = shownDone !== undefined && done === undefined;
  // Another chip or the switch drops a page still on its way: its landing must not move the keyboard.
  useEffect(() => {
    newPageFrom.current = null;
  }, [tab]);
  useEffect(() => {
    const from = newPageFrom.current;
    if (from === null || done === undefined) return;
    newPageFrom.current = null;
    const rows = resolvedRef.current?.querySelectorAll<HTMLElement>("li > button");
    // Fewer rows than before (some reopened meanwhile): the last one, so the keyboard is never dropped.
    if (rows?.length) rows[Math.min(from, rows.length - 1)].focus();
  }, [done]);
  const showMore = () => {
    if (loadingMore) return;
    newPageFrom.current = shownDone?.rows.length ?? null;
    setAsked({ tab, limit: Math.min(limit + CLOSED_QUEUE_PAGE, CLOSED_QUEUE_MAX) });
  };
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
    if (next === view && openId === null) return;
    setParams(paramsOf(next));
  };
  // An in-view tweak, like a filter: it replaces, so Back is never a chore; a refresh or a pasted link keeps it.
  const setResolved = (on: boolean) => {
    const next = new URLSearchParams(params);
    if (on) next.set(RESOLVED_PARAM, "1");
    else next.delete(RESOLVED_PARAM);
    setParams(next, { replace: true, state: location.state });
  };
  const openItem = (id: string) => {
    if (id === openId) return;
    const next = new URLSearchParams(params);
    next.set("open", id);
    setParams(next, { state: { fromList: openId === null } satisfies OpenState });
  };
  // A finished checklist gives its place to the next one: its entry is replaced,
  // not added to, and how it was opened stays true. An earlier entry for it stays
  // (a row clicked while another checklist was open pushed one), so Back can
  // still land on it, on its finished box.
  const moveOnTo = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("open", id);
    setParams(next, { replace: true, state: location.state });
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
      open ? "border-selection bg-raised" : "border-rule-strong hover:border-neon-blue"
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
        <h2 className="mb-1 text-2xl font-semibold">Collector Requests</h2>
        <p className="text-sm text-ink-3">{INTRO[view]}</p>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div ref={chipsRef}>
          <ChipGroup
            label="Show"
            value={view}
            options={chips}
            onChange={showView}
            className="flex flex-wrap gap-2"
            chipClass={chipClass}
          />
        </div>
        {(view === "cards" || view === "sync") && (
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            <Switch checked={resolved} onCheckedChange={setResolved} />
            <span className="text-sm font-medium text-ink-2">Resolved</span>
          </label>
        )}
      </div>

      {view === "photos" ? (
        <ScanPhotoQueue
          openId={openId}
          onOpen={openItem}
          onMoveOn={moveOnTo}
          onBack={backToList}
          listRef={queueRef}
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
          <section
            ref={queueRef}
            tabIndex={-1}
            aria-label={sync ? "Reports" : "Requests"}
            className="min-w-0 space-y-2 rounded-md focus-outline"
          >
            {list === undefined ? (
              <p className="text-sm text-ink-3">Loading…</p>
            ) : list.rows.length === 0 && (!resolved || (shownDone !== undefined && shownDone.rows.length === 0)) ? (
              <p className="text-sm text-ink-3">{EMPTY[view]}</p>
            ) : (
              <>
                {list.rows.length > 0 && (
                  <ul aria-label={sync ? "Open reports" : "Open requests"} className="space-y-1.5">
                    {list.rows.map((r) => (
                      <li key={r._id}>
                        <RequestRow
                          r={r}
                          now={now}
                          open={openId === r._id}
                          onOpen={() => openItem(r._id)}
                          itemClass={itemClass(openId === r._id)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
                {list.more && <p className="text-xs text-ink-3">More waiting past these. Close a few and they move up.</p>}
                {resolved && (
                  // Said aloud too. The next page's is for screen readers only: the dimmed button shows it, and nothing shifts.
                  <p role="status" className={shownDone === undefined ? "text-sm text-ink-3" : "sr-only"}>
                    {shownDone === undefined ? "Loading…" : loadingMore ? "Loading more…" : ""}
                  </p>
                )}
                {shownDone && shownDone.rows.length > 0 && (
                  <>
                    <ul
                      ref={resolvedRef}
                      aria-label={sync ? "Resolved reports" : "Resolved requests"}
                      className="space-y-1.5 border-t border-rule pt-3"
                    >
                      {shownDone.rows.map((r) => (
                        <li key={r._id}>
                          <RequestRow
                            r={r}
                            now={now}
                            open={openId === r._id}
                            onOpen={() => openItem(r._id)}
                            itemClass={itemClass(openId === r._id)}
                          />
                        </li>
                      ))}
                    </ul>
                    {shownDone.more &&
                      (limit >= CLOSED_QUEUE_MAX && !loadingMore ? (
                        <p className="text-xs text-ink-3">More resolved than these. This shows the newest.</p>
                      ) : (
                        <NeonButton
                          type="button"
                          variant="secondary"
                          outline
                          aria-disabled={loadingMore || undefined}
                          onClick={showMore}
                          className="max-sm:min-h-11"
                        >
                          Show more
                        </NeonButton>
                      ))}
                  </>
                )}
              </>
            )}
          </section>

          <section aria-label="Review" className="min-w-0">
            {openId ? (
              <RequestReviewPane
                key={openId}
                requestId={openId}
                listedKind={listedRow(openId)?.kind}
                fallbackKind={sync ? "sync" : "card"}
                onDone={backToList}
              />
            ) : (
              <p className="text-sm text-ink-3">{sync ? "Pick a report to review it." : "Pick a request to review it."}</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
