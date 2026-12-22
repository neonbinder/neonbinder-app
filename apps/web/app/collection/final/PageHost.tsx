import type { ReactNode } from "react";
import NoticeLine, { NoticeSpokenContext } from "../prototypes/p1/notice";
import type { RowActions } from "./CardRows";
import type { Container, Scope } from "./data/types";
import { isOpen, OpenCardDrawer, type CardDrawerControl } from "./drawerControl";
import type { HeldBack } from "./CardDetail";
import { ViewScopeProvider } from "./mode";
import { PageApiContext, type PageApi } from "./pageApi";
import { ScopedRows } from "./ScopedRows";
import { useFloatingClearance, type StatusLine } from "./statusLine";

/**
 * What a signed-in page puts around its views: the page API, the one status
 * line with its Undo (floating at the foot of the page while nothing else
 * carries it), the scope and the row actions built inside it, and the one card
 * drawer. The collection page (`./FinalCollectionPage`) and Add Cards
 * (`app/add-cards/page`, NEO-931) each hold their own status line and drawer and
 * hand them here. Needs `CollectionModeProvider` and `SideProvider` above it.
 */
export default function PageHost({
  containers,
  scope,
  pageApi,
  line,
  drawerControl,
  held,
  desk = false,
  children,
}: {
  containers: Container[] | undefined;
  scope: Scope;
  pageApi: PageApi;
  line: StatusLine;
  drawerControl: CardDrawerControl;
  /** Why the open card was held back from a sync, if it was. */
  held?: HeldBack | null;
  /** The view on screen is a desk (My Binders, My Boxes), which draws the status line itself. */
  desk?: boolean;
  children: (actions: RowActions) => ReactNode;
}) {
  const { notice, undo, dismiss } = line;
  const floating = !drawerControl.drawer && !desk;
  // The floating status line sits over the bottom of the page: while it is
  // up, keep a field the keyboard lands on clear of it (WCAG 2.4.11).
  useFloatingClearance(notice !== null && floating);
  return (
    <PageApiContext.Provider value={pageApi}>
      {/* Every line that draws this status line (toast, desk, drawer, tray) shares what has been said. */}
      <NoticeSpokenContext.Provider value={line.spoken}>
        <ViewScopeProvider value={scope}>
          <ScopedRows containers={containers} openCard={pageApi.openCard} run={pageApi.run}>
            {(actions) => (
              <div className="text-ink">
                {children(actions)}
                {floating && (
                  <NoticeLine notice={notice} onUndo={undo} onDismiss={dismiss} floating />
                )}
                {isOpen(drawerControl) && (
                  <OpenCardDrawer control={drawerControl} line={line} held={held} />
                )}
              </div>
            )}
          </ScopedRows>
        </ViewScopeProvider>
      </NoticeSpokenContext.Provider>
    </PageApiContext.Provider>
  );
}
