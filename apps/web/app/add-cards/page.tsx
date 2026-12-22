import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { checklistsQuery, suggestionTarget } from "@/app/dashboard/screen/CardPanelHost";
import { ConvexCollectionProvider } from "@/app/collection/final/data/convexStore";
import { SideProvider, useContainers } from "@/app/collection/final/data/store";
import type { Side } from "@/app/collection/final/data/types";
import { useCardDrawer } from "@/app/collection/final/drawerControl";
import RealAddCardsTab from "@/app/collection/final/intake/RealAddCardsTab";
import { CollectionModeProvider, SIDE_PATHS, useGoToSide } from "@/app/collection/final/mode";
import PageHost from "@/app/collection/final/PageHost";
import type { ChecklistsTarget, PageApi } from "@/app/collection/final/pageApi";
import { useStatusLine } from "@/app/collection/final/statusLine";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";

/**
 * `/add-cards` (NEO-931): Add cards from photos as a page of its own, the same
 * screen as the Add cards tab on Collection and Inventory, filing into any
 * binder or box. Nothing is picked for the collector. The page's side (the card
 * drawer, and where a link out goes) follows the screen's: the open run's home,
 * else the picked one, else the collection.
 */
export default function AddCardsPage() {
  return (
    <ConvexCollectionProvider>
      <AddCards />
    </ConvexCollectionProvider>
  );
}

function AddCards() {
  const [side, setSide] = useState<Side>("collection");
  return (
    <CollectionModeProvider mode="app" surface={side}>
      <SideProvider value={side}>
        <AddCardsHost side={side} onSide={setSide} />
      </SideProvider>
    </CollectionModeProvider>
  );
}

function AddCardsHost({ side, onSide }: { side: Side; onSide: (side: Side) => void }) {
  useDocumentTitle("Add Cards");
  const containers = useContainers();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const goToSide = useGoToSide();
  const line = useStatusLine();
  const drawerControl = useCardDrawer(params);

  // "See what's syncing" is a view link (`?tab=sync` on the page it is on). Sync status lives on Inventory, so it is
  // sent there, in place of the entry the link pushed, so Back returns here (as on Requests).
  const toSyncStatus = params.get("tab") === "sync";
  useEffect(() => {
    if (toSyncStatus) void navigate(`${SIDE_PATHS.inventory}?tab=sync`, { replace: true });
  }, [toSyncStatus, navigate]);

  // Checklists is a tab of the side's own page: Back comes back here.
  const goToChecklists = (target: ChecklistsTarget = {}) => goToSide(side, checklistsQuery(target));
  const pageApi: PageApi = {
    openCard: drawerControl.openCard,
    goToChecklists,
    openSuggestion: (s) => goToChecklists(suggestionTarget(s)),
    notify: line.notify,
    inform: line.inform,
    undoLast: line.undoLast,
    run: line.run,
    beginWrite: line.beginWrite,
  };

  return (
    // No binder picker here, so the page's scope is All; the run's own binder scopes the checklist.
    <PageHost containers={containers} scope="all" pageApi={pageApi} line={line} drawerControl={drawerControl}>
      {() => (
        <div className="space-y-4">
          <h1 className="text-2xl font-bold">Add Cards</h1>
          <RealAddCardsTab anyHome onSide={onSide} selectedCardId={drawerControl.drawer?.cardId ?? null} />
        </div>
      )}
    </PageHost>
  );
}
