import { Link } from "react-router";
import { RailHeading } from "./bits";
import { Pending } from "./Skeleton";
import {
  MLB_REVIEW_PLAYERS_HREF,
  MLB_REVIEW_TEAMS_HREF,
  useMlbReviewCounts,
  type MlbReviewCount,
} from "./mlbReview";

const HEADING_ID = "cb-mlb-review-heading";

/**
 * NEO-677 — an admin's MLB sync review, as two tiles that are actions: what
 * the nightly sync left to review on Admin → Players and Admin → Teams, each
 * tile opening its screen with "Needs review" on. A screen with nothing to
 * review draws no tile; with neither (not an admin, or the demo, which has
 * no counts) nothing is drawn, heading included. While an admin's counts are
 * still being read (NEO-845) two blank tiles hold the place.
 */
export default function MlbReviewTiles() {
  const counts = useMlbReviewCounts();
  if (!counts) return null;
  if (counts.loading) {
    return (
      <div aria-hidden="true" className="grid min-w-0 max-w-2xl gap-3 sm:grid-cols-2">
        <Pending className="h-16" />
        <Pending className="h-16 max-sm:hidden" />
      </div>
    );
  }
  const tiles = [
    { label: "Players", href: MLB_REVIEW_PLAYERS_HREF, count: counts.players },
    { label: "Teams", href: MLB_REVIEW_TEAMS_HREF, count: counts.teams },
  ].filter((t): t is { label: string; href: string; count: MlbReviewCount } => !!t.count && t.count.count > 0);
  if (tiles.length === 0) return null;
  return (
    <section aria-labelledby={HEADING_ID} className="min-w-0 max-w-2xl">
      <RailHeading id={HEADING_ID}>MLB sync: to review</RailHeading>
      <ul className="grid gap-3 sm:grid-cols-2">
        {tiles.map(({ label, href, count }) => (
          <li key={label} className="min-w-0">
            <Link
              to={href}
              className="shadow-offset group flex h-full min-h-11 min-w-0 flex-col gap-1 rounded-2xl border border-rule bg-raised p-4 hover:border-neon-blue focus-outline"
            >
              <span className="text-lg font-bold text-ink [overflow-wrap:anywhere]">{label}</span>{" "}
              <span className="text-sm font-semibold text-neon-blue-text underline-offset-2 [overflow-wrap:anywhere] group-hover:underline">
                {`${count.count.toLocaleString("en-US")}${count.capped ? "+" : ""} to review`}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
