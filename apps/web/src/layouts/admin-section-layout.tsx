import { useId } from "react";
import { useQuery } from "convex/react";
import { NavLink, Outlet } from "react-router";
import { api } from "@/convex/_generated/api";
import { NavCountBadge, navCountText } from "@/components/modules/binder-tabs";

/**
 * Shell for /admin — the admin tools section (NEO-155).
 *
 * WHY A SECTION AND NOT MORE PANELS: there was one admin nav tab, "Set
 * Builder", and its page had become the place anything admin-only landed.
 * NEO-147 added a Team Colors worklist to it, which is where that broke —
 * managing team entities has nothing to do with building sets. The choice was
 * to keep stacking unrelated panels on one page, add a second top-level tab
 * per tool, or give the admin tools a section of their own. This is the same
 * call NEO-145 made for the print tools, for the same reason.
 *
 * The sub-nav deliberately copies /print's and /profile's: a local SECTIONS
 * array driving NavLinks, not an ARIA tab widget. The panels are separate
 * documents reached by URL, so <nav> + NavLink's implicit aria-current="page"
 * is the honest markup, and Tab/Enter reach them without roving-focus
 * machinery.
 *
 * NOT to be confused with src/layouts/AdminLayout.tsx, which is the
 * AUTHORIZATION gate (redirects non-admins to /dashboard) and wraps this. The
 * filenames differ by more than case on purpose: macOS is case-insensitive, so
 * an `admin-layout.tsx` here would collide with `AdminLayout.tsx`.
 *
 * The "Admin" h1 lives here rather than in the panels, which is why the Set
 * Builder page heads its content with an h2.
 */

/** The tab that carries the open-request count. */
const REQUESTS_PATH = "/admin/card-requests";

export const SECTIONS = [
  // NEO-780. This year's sets that still need building; it leads to the Set
  // Builder and the Set Up wizard, so it comes first and the Set Builder next
  // (Jason, 2026-12-10).
  { label: "Sets to Build", path: "/admin/sets-to-build" },
  { label: "Set Builder", path: "/admin/set-builder" },
  // NEO-212. Sits before Teams rather than after, so the two entity tools read
  // in the order the data does: a card names a player, the player names teams.
  { label: "Players", path: "/admin/players" },
  { label: "Teams", path: "/admin/teams" },
  // NEO-254. Straight after Teams, by the same "read in the order the data
  // does" rule: a card names a player, the player names teams, and a franchise
  // is the thread through several of those team rows. It sits before Leagues
  // because it is a lens ON teams rather than the next thing up the pyramid.
  { label: "Franchises", path: "/admin/franchises" },
  // NEO-240. After Teams for the same reason Players sits before it: the entity
  // tools read in the order the data does — a card names a player, the player
  // names teams, a team belongs to a league.
  { label: "Leagues", path: "/admin/leagues" },
  // NEO-743. The card-tag vocabulary Tidy Up builds; vocabulary about cards,
  // like a league is about teams, so it sits beside Leagues.
  { label: "Tags", path: "/admin/tags" },
  // NEO-856. The words sticker captions are shortened with; vocabulary about
  // cards like Tags, so it sits right beside it.
  { label: "Caption Words", path: "/admin/caption-words" },
  // NEO-170's operator view. Landed as a top-level tab while this section
  // didn't exist yet; its page header planned the move here all along.
  { label: "Pipeline Runs", path: "/admin/pipeline-runs" },
  // NEO-361. What collectors asked us to add; approving one usually means a
  // trip to the Set Builder, which leads the list. NEO-916: every open request
  // from collectors lives here (cards, sets, photos and sync reports), and the
  // tab carries a pink count of them.
  { label: "Collector Requests", path: REQUESTS_PATH },
  // NEO-370. Every collector's marketplace sync, read-only: the same screen
  // as Inventory → Sync status, for troubleshooting.
  { label: "Sync Status", path: "/admin/sync-status" },
];

export default function AdminSectionLayout() {
  // Deliberately compact. The Set Builder cascade lives below this chrome, and
  // the headless E2E viewport is 1024x629 — the first version carried an h1, a
  // section subtitle, the nav, a page h2 AND a page subtitle, which pushed the
  // Sports column below the fold. "Baseball" rendered but was never VISIBLE, so
  // setup.yaml failed and took the whole E2E suite with it. Every header line
  // here costs the tool underneath it.
  // NEO-916: the open requests, every kind, as a pink count on the Collector Requests tab.
  const open = useQuery(api.requests.crewOpenCounts, {});
  const openText = navCountText(open ? { unread: open.open, more: open.more } : undefined);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Admin</h1>

      <nav aria-label="Admin sections" className="border-b border-rule">
        {/* Wraps rather than scrolls horizontally: a scrolling strip would hide
            tools off-screen, and you cannot use what you cannot see. */}
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          {SECTIONS.map((section) => (
            <li key={section.path}>
              <SectionLink section={section} count={section.path === REQUESTS_PATH ? openText : null} />
            </li>
          ))}
        </ul>
      </nav>

      <Outlet />
    </div>
  );
}

/** One sub-nav link; a count reads as its description ("3 open"), so the link's name stays its label. */
function SectionLink({ section, count }: { section: (typeof SECTIONS)[number]; count: string | null }) {
  const badgeId = useId();
  return (
    <NavLink
      to={section.path}
      aria-describedby={count ? badgeId : undefined}
      className={({ isActive }) =>
        "flex items-center gap-2 px-1 py-3 -mb-px border-b-2 text-sm font-medium transition-colors focus-outline rounded-sm " +
        (isActive
          ? "border-neon-orange-text text-neon-orange-text"
          : "border-transparent text-ink-3 hover:text-foreground hover:border-control")
      }
    >
      {section.label}
      {count && <NavCountBadge id={badgeId} text={count} word="open" tone="pink" />}
    </NavLink>
  );
}
