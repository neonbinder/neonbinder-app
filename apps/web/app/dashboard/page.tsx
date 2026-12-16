import { ConvexCollectionProvider } from "@/app/collection/final/data/convexStore";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import DashboardScreen from "./screen/DashboardScreen";
import { CrewProvider } from "./screen/crew";
import { MlbReviewProvider } from "./screen/mlbReview";
import { SetsToBuildProvider } from "./screen/setsToBuild";
import { UsageProvider } from "./screen/usage";
import { useRealCrew } from "./real/useCrewDesk";
import { useRealMlbReviewCounts } from "./real/useMlbReviewCounts";
import { useRealSetsToBuildCount } from "./real/useSetsToBuildCount";
import { useRealUsageSnapshot } from "./real/useUsageSnapshot";
import { useRealDashboard } from "./real/useRealDashboard";

/**
 * `/dashboard` (NEO-464): the signed-in collector's dashboard, on their real
 * collection through the Convex collection store. The screen is the same
 * one the logged-out demo (`/demo`) draws on fake data. It draws at once and
 * each section fills in on its own (NEO-845, `data.loading`).
 */
export default function DashboardPage() {
  useDocumentTitle("Dashboard | Neon Binder");
  return (
    <ConvexCollectionProvider>
      <RealDashboardPage />
    </ConvexCollectionProvider>
  );
}

function RealDashboardPage() {
  const data = useRealDashboard();
  // What is open with the crew, and the Report and Withdraw actions (NEO-536). The demo has none.
  const crew = useRealCrew();
  // An admin's MLB sync review counts (NEO-677). The demo has none.
  const mlbReview = useRealMlbReviewCounts();
  // An admin's count of sets still to build (NEO-780). The demo has none.
  const setsToBuild = useRealSetsToBuildCount();
  // An admin's nightly usage counts (NEO-787). The demo has none.
  const usage = useRealUsageSnapshot();
  return (
    <CrewProvider value={crew}>
      <MlbReviewProvider value={mlbReview}>
        <SetsToBuildProvider value={setsToBuild}>
          <UsageProvider value={usage}>
            <DashboardScreen data={data} />
          </UsageProvider>
        </SetsToBuildProvider>
      </MlbReviewProvider>
    </CrewProvider>
  );
}
