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
 * "See what's syncing" under the button is a view link (`?tab=sync` on the
 * page it is on). Sync status lives on Inventory, so this sends it there, in
 * place of the entry the link pushed, so Back returns to the dashboard.
 *
 * Loaded only when such a set is on screen (`SyncStatus` lazies it), never in
 * the logged-out demo.
 */
export default function SyncAction({ variantId, title }: { variantId: string; title: string }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const line = useStatusLine();
  useFloatingClearance(line.notice !== null);
  const toSyncStatus = params.get("tab") === "sync";
  useEffect(() => {
    if (toSyncStatus) void navigate(sideHref(pathname, "inventory", { tab: "sync" }), { replace: true });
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
  return (
    <PageApiContext.Provider value={pageApi}>
      <NoticeSpokenContext.Provider value={line.spoken}>
        <CollectionModeProvider mode="app" surface="inventory">
          <SideProvider value="inventory">
            <SyncButton variantId={variantId} title={title} />
          </SideProvider>
        </CollectionModeProvider>
        <NoticeLine notice={line.notice} onUndo={line.undo} onDismiss={line.dismiss} floating />
      </NoticeSpokenContext.Provider>
    </PageApiContext.Provider>
  );
}
