import { useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import NoticeLine, { NoticeSpokenContext } from "@/app/collection/prototypes/p1/notice";
import { CARD_PARAM, QUERY_PARAM } from "@/app/collection/final/checklistParams";
import { ConvexCollectionProvider } from "@/app/collection/final/data/convexStore";
import { SideProvider } from "@/app/collection/final/data/store";
import { CollectionModeProvider } from "@/app/collection/final/mode";
import { PageApiContext, type ChecklistsTarget, type PageApi } from "@/app/collection/final/pageApi";
import { useFloatingClearance, useStatusLine } from "@/app/collection/final/statusLine";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import { REQUEST_KINDS } from "@/lib/requests/kinds";
import type { RequestChip, RequestShow } from "@/lib/requests/types";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import { parseKind, parseShow, RequestsList } from "./RequestsList";
import { RequestThread } from "./RequestThread";
import { PHOTO_THREAD_COPY } from "./threadCopy";
import { CardSetPanel } from "./panels/CardSetPanel";
import { PhotoPanel } from "./panels/PhotoPanel";
import { SyncPanel } from "./panels/SyncPanel";

/** `?request=` is the open thread, `?show=` the status chip, `?kind=` the kind chip. */
const REQUEST_PARAM = "request";
const SHOW_PARAM = "show";
const KIND_PARAM = "kind";

export const REQUESTS_COPY = {
  heading: "Requests",
  pick: "Pick a request to read it.",
  back: "Back to requests",
} as const;

/** History state on a thread opened from the bare list, so Back-to-requests can step back to it. */
type OpenState = { fromList?: boolean } | null;

/**
 * `/requests` (NEO-720): the collector's requests to the crew and the crew's
 * replies. Sync reports sent from Sync status and cards or sets asked for from
 * a checklist share one list and one thread.
 *
 * The page holds a collection store and a status line because the sync
 * report's own panel carries the set's Sync button, which speaks on that line
 * (as the dashboard's card panel does).
 *
 * The URL carries the view: `?show=` (New reply, Open, Closed) and `?kind=`
 * are in-view tweaks that replace; `?request=<id>` opens one thread and pushes,
 * so Back returns to where the collector came from and a refresh keeps it
 * open. Two panes from `lg`; on a phone the thread takes the list's place.
 */
export default function RequestsPage() {
  useDocumentTitle("Requests | Neon Binder");
  return (
    <ConvexCollectionProvider>
      <CollectionModeProvider mode="app" surface="inventory">
        <SideProvider value="inventory">
          <RequestsHost />
        </SideProvider>
      </CollectionModeProvider>
    </ConvexCollectionProvider>
  );
}

/** The status line the Sync button speaks on, and the page API it reads. */
function RequestsHost() {
  const navigate = useNavigate();
  const line = useStatusLine();
  // With no thread open the line floats over the page, as on the dashboard.
  useFloatingClearance(line.notice !== null);
  // "See what's syncing" under a thread's Sync button is a view link (`SyncStatusLink`: `?tab=sync` on the page it is
  // on). Sync status lives on Inventory, so this page sends it there, in place of the entry the link pushed, so Back
  // returns to the thread.
  const [params] = useSearchParams();
  const toSyncStatus = params.get("tab") === "sync";
  useEffect(() => {
    if (toSyncStatus) void navigate("/inventory?tab=sync", { replace: true });
  }, [toSyncStatus, navigate]);

  const goToChecklists = (target: ChecklistsTarget = {}) => {
    const next = new URLSearchParams({ tab: "checklists" });
    if ("q" in target && target.q) next.set(QUERY_PARAM, target.q);
    if ("cardId" in target) next.set(CARD_PARAM, target.cardId);
    if ("setId" in target) next.set("set", target.setId);
    void navigate(`/collection?${next}`);
  };
  const pageApi: PageApi = {
    openCard: (cardId) => goToChecklists({ cardId }),
    goToChecklists,
    openSuggestion: (s) => (s.kind === "set" ? goToChecklists({ setId: s.id }) : goToChecklists()),
    notify: line.notify,
    inform: line.inform,
    undoLast: line.undoLast,
    run: line.run,
    beginWrite: line.beginWrite,
  };

  if (toSyncStatus) return null;
  return (
    <PageApiContext.Provider value={pageApi}>
      <NoticeSpokenContext.Provider value={line.spoken}>
        <RequestsScreen />
        <NoticeLine notice={line.notice} onUndo={line.undo} onDismiss={line.dismiss} floating />
      </NoticeSpokenContext.Provider>
    </PageApiContext.Provider>
  );
}

function RequestsScreen() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const showParam = parseShow(params.get(SHOW_PARAM));
  const kind = parseKind(params.get(KIND_PARAM));
  const requestParam = params.get(REQUEST_PARAM)?.trim() || null;

  // On arrival: New reply when anything is unread, else Open. Written with a
  // replace, so Back never lands on the bare URL again.
  const counts = useQuery(api.requests.counts, showParam === null ? {} : "skip");
  useEffect(() => {
    if (showParam !== null || counts === undefined) return;
    const next = new URLSearchParams(params);
    next.set(SHOW_PARAM, counts.unread > 0 ? "newReply" : "open");
    setParams(next, { replace: true, state: location.state });
  }, [showParam, counts, params, setParams, location.state]);
  const show: RequestShow | null = showParam ?? (counts === undefined ? null : counts.unread > 0 ? "newReply" : "open");

  // A thread that was there and has gone (withdrawn) leaves the URL with a
  // replace, but stays on screen with its "isn't here anymore" line until the
  // collector picks another request or goes back.
  const [goneId, setGoneId] = useState<string | null>(null);
  // (Not while the URL still names the gone id: the router's update is a transition and lands after this state's.)
  if (requestParam !== null && goneId !== null && requestParam !== goneId) setGoneId(null);
  const openId = requestParam ?? goneId;
  // NEO-381 — the photo suggestion the collector is withdrawing: its thread's gone line says it was pulled back.
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const open = useQuery(api.requests.thread, openId ? { id: openId } : "skip");
  const loadedId = useRef<string | null>(null);
  useEffect(() => {
    if (!openId) return;
    if (open) loadedId.current = openId;
    else if (open === null && loadedId.current === openId && requestParam === openId) {
      setGoneId(openId);
      const next = new URLSearchParams(params);
      next.delete(REQUEST_PARAM);
      setParams(next, { replace: true, state: location.state });
    }
  }, [open, openId, requestParam, params, setParams, location.state]);

  // `?show=` and `?kind=` replace on purpose: an arrow key moves a radio's
  // selection (and fires this), so a push would leave one history entry per
  // keypress and Back would be a chore.
  const setView = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true, state: location.state });
  };

  // Picking a kind chip that the open thread's request is not under closes the
  // thread (a replace, like the chip itself), so the list and the thread never
  // disagree. The keyboard stays on the chips: the arrow key that moved it is
  // still being pressed (`skipListFocus`). A pick made before the open request
  // has loaded waits for it (`pickedWhileLoading`) and closes then.
  const skipListFocus = useRef(false);
  const pickedWhileLoading = useRef(false);
  const outsideChip = (chip: RequestChip | null) =>
    !!chip && !!open && REQUEST_KINDS[open.request.kind].chip !== chip;
  const pickKind = (next: RequestChip | null) => {
    const params2 = new URLSearchParams(params);
    if (next) params2.set(KIND_PARAM, next);
    else params2.delete(KIND_PARAM);
    if (next && requestParam !== null && open === undefined) pickedWhileLoading.current = true;
    if (requestParam !== null && outsideChip(next)) {
      params2.delete(REQUEST_PARAM);
      skipListFocus.current = true;
      setGoneId(null);
    }
    setParams(params2, { replace: true, state: location.state });
  };
  useEffect(() => {
    if (!pickedWhileLoading.current || open === undefined) return;
    pickedWhileLoading.current = false;
    if (requestParam === null || !outsideChip(kind)) return;
    skipListFocus.current = true;
    const next = new URLSearchParams(params);
    next.delete(REQUEST_PARAM);
    setParams(next, { replace: true, state: location.state });
  });

  // Set when the collector opens a thread from the list: the heading takes the
  // keyboard once, when that thread has loaded (WCAG 2.4.3). A fresh load or a
  // deep link leaves it null, so the page opens where the browser puts focus.
  const focusOnOpen = useRef<string | null>(null);
  const headingRef = useCallback((el: HTMLHeadingElement | null) => {
    if (!el || focusOnOpen.current === null) return;
    focusOnOpen.current = null;
    el.focus();
  }, []);

  const openThread = (id: string) => {
    if (id === requestParam) return;
    focusOnOpen.current = id;
    const next = new URLSearchParams(params);
    next.set(REQUEST_PARAM, id);
    setGoneId(null);
    setParams(next, { state: { fromList: requestParam === null } satisfies OpenState });
  };
  // Opened from the list: one step back is the list. Opened from a link (the
  // dashboard's, a pasted one): drop the thread in place.
  const backToList = () => {
    focusOnOpen.current = null;
    setGoneId(null);
    if ((location.state as OpenState)?.fromList && requestParam !== null) {
      void navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete(REQUEST_PARAM);
    setParams(next, { replace: true, state: null });
  };

  // Back to the list hands the keyboard to the list.
  const listRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(openId !== null);
  useEffect(() => {
    const closed = wasOpen.current && openId === null;
    wasOpen.current = openId !== null;
    if (openId === null) focusOnOpen.current = null;
    if (closed && !skipListFocus.current) listRef.current?.focus();
    if (closed) skipListFocus.current = false;
  }, [openId]);

  const panel =
    openId && open
      ? open.request.kind === "sync"
        ? <SyncPanel id={openId} />
        : open.request.kind === "photo"
          ? <PhotoPanel id={openId} onWithdrawing={(withdrawing) => setWithdrawingId(withdrawing ? openId : null)} />
          : <CardSetPanel id={openId} />
      : undefined;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-ink">{REQUESTS_COPY.heading}</h1>
      <div className="grid gap-6 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <section
          ref={listRef}
          tabIndex={-1}
          aria-label="Your requests"
          className={`min-w-0 rounded-md focus-outline ${openId ? "max-lg:hidden" : ""}`}
        >
          {show === null ? (
            <p role="status" aria-busy="true" className="text-sm text-ink-3">
              Loading…
            </p>
          ) : (
            <RequestsList
              show={show}
              kind={kind}
              openId={openId}
              onShow={(next) => setView(SHOW_PARAM, next)}
              onKind={pickKind}
              onOpen={openThread}
            />
          )}
        </section>

        <section aria-label="Thread" className={`min-w-0 ${openId ? "" : "max-lg:hidden"}`}>
          {openId ? (
            <div className="space-y-3">
              <div className="lg:hidden">
                <NeonButton type="button" variant="secondary" outline onClick={backToList}>
                  {REQUESTS_COPY.back}
                </NeonButton>
              </div>
              <RequestThread
                side="collector"
                id={openId}
                panel={panel}
                headingRef={headingRef}
                goneText={withdrawingId === openId ? PHOTO_THREAD_COPY.withdrawn : undefined}
              />
            </div>
          ) : (
            <p className="text-sm text-ink-3">{REQUESTS_COPY.pick}</p>
          )}
        </section>
      </div>
    </div>
  );
}
