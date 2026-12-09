import { useEffect } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import NoticeLine, { NoticeSpokenContext } from "@/app/collection/prototypes/p1/notice";
import { SideProvider } from "@/app/collection/final/data/store";
import { CollectionModeProvider } from "@/app/collection/final/mode";
import { PageApiContext, type PageApi } from "@/app/collection/final/pageApi";
import SyncButton from "@/app/collection/final/inventory/listing/SyncButton";
import { useFloatingClearance, useStatusLine } from "@/app/collection/final/statusLine";
import { sideHref } from "./bits";
import { checklistsQuery, suggestionTarget } from "./CardPanelHost";

/**
 * NEO-720 — the checklist's own Sync button (`SyncButton`: one press syncs the
 * set on every marketplace), drawn on the dashboard's Sync status beside a
 * set whose report the crew fixed. The dashboard holds the collection store
 * but no page API or status line of its own (the card panel brings them, when
 * one is open), so this brings what the button speaks through: a status line
 * for the toast, the way to Checklists.
 *
 * Two parts, one chunk. `SyncActionHost` is mounted ONCE above the Sync status
 * list, however many sets are fixed: it holds the one status line (so one
 * toast, never one per set) and the one `?tab=sync` redirect. Each fixed set's
 * `SyncAction` is only the button, speaking through the host's page API.
 *
 * "See what's syncing" under the button is a view link (`?tab=sync` on the
 * page it is on). Sync status lives on Inventory, so the host sends it there,
 * in place of the entry the link pushed, so Back returns to the dashboard.
 *
 * Loaded only when such a set is on screen (`SyncStatus` lazies both), never
 * in the logged-out demo.
 */

/** The mounted host's page API; the buttons read it when they speak, never at render. */
let hostApi: PageApi | null = null;

function host(): PageApi {
  if (!hostApi) throw new Error("SyncAction: no SyncActionHost is mounted above it.");
  return hostApi;
}

/** What a button hands the store: every call goes to the one host's status line. */
const delegate: PageApi = {
  openCard: (cardId, opts) => host().openCard(cardId, opts),
  goToChecklists: (target) => host().goToChecklists(target),
  openSuggestion: (s) => host().openSuggestion(s),
  notify: (message, undo) => host().notify(message, undo),
  inform: (message) => host().inform(message),
  undoLast: () => host().undoLast(),
  run: (write, message) => host().run(write, message),
  beginWrite: () => {
    const begin = host().beginWrite;
    if (!begin) throw new Error("SyncAction: the host gives no beginWrite.");
    return begin();
  },
};

export function SyncActionHost() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const line = useStatusLine();
  useFloatingClearance(line.notice !== null);
  const toSyncStatus = params.get("tab") === "sync";
  useEffect(() => {
    if (!toSyncStatus) return;
    const target = sideHref(pathname, "inventory", { tab: "sync" });
    // Already on Inventory's Sync status: stay put, so `detail=` and the open card panel survive.
    if (pathname === target.split("?")[0]) return;
    void navigate(target, { replace: true });
  }, [toSyncStatus, navigate, pathname]);

  const goToChecklists: PageApi["goToChecklists"] = (target = {}) => {
    void navigate(sideHref(pathname, "collection", checklistsQuery(target)));
  };
  const pageApi: PageApi = {
    openCard: (cardId) => goToChecklists({ cardId }),
    goToChecklists,
    openSuggestion: (s) => goToChecklists(suggestionTarget(s)),
    notify: line.notify,
    inform: line.inform,
    undoLast: line.undoLast,
    run: line.run,
    beginWrite: line.beginWrite,
  };
  // Every commit hands the buttons the page API this render built.
  useEffect(() => {
    hostApi = pageApi;
  });
  useEffect(
    () => () => {
      hostApi = null;
    },
    [],
  );
  return (
    <NoticeSpokenContext.Provider value={line.spoken}>
      <NoticeLine notice={line.notice} onUndo={line.undo} onDismiss={line.dismiss} floating />
    </NoticeSpokenContext.Provider>
  );
}

/** One fixed set's Sync button. */
export default function SyncAction({ variantId, title }: { variantId: string; title: string }) {
  return (
    <PageApiContext.Provider value={delegate}>
      <CollectionModeProvider mode="app" surface="inventory">
        <SideProvider value="inventory">
          <SyncButton variantId={variantId} title={title} />
        </SideProvider>
      </CollectionModeProvider>
    </PageApiContext.Provider>
  );
}
