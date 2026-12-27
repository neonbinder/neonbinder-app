import { useId } from "react";
import { useQuery } from "convex/react";
import { NavLink, Outlet } from "react-router";
import { api } from "@/convex/_generated/api";
import { NavCountBadge, navCountDescription, navCountText, withReview } from "@/components/modules/binder-tabs";

/**
 * The shells for the two admin tool sections: /catalog, the tools that build
 * the card catalogue (NEO-944), and /admin, the operations tools (NEO-155).
 * One shell, two tool lists.
 *
 * WHY A SECTION AND NOT MORE PANELS: there was one admin nav tab, "Set
 * Builder", and its page had become the place anything admin-only landed.
 * NEO-147 added a Team Colors worklist to it, which is where that broke —
 * managing team entities has nothing to do with building sets. The choice was
 * to keep stacking unrelated panels on one page, add a second top-level tab
 * per tool, or give the admin tools a section of their own. This is the same
 * call NEO-145 made for the print tools, for the same reason.
 *
 * WHY TWO SECTIONS (NEO-944): eleven tools no longer fit one line of sub-tabs.
 *
 * The sub-nav deliberately copies /print's and /profile's: a local array
 * driving NavLinks, not an ARIA tab widget. The panels are separate
 * documents reached by URL, so <nav> + NavLink's implicit aria-current="page"
 * is the honest markup, and Tab/Enter reach them without roving-focus
 * machinery.
 *
 * NOT to be confused with src/layouts/AdminLayout.tsx, which is the
 * AUTHORIZATION gate (redirects non-admins to /dashboard) and wraps both
 * sections. The filenames differ by more than case on purpose: macOS is
 * case-insensitive, so an `admin-layout.tsx` here would collide with
 * `AdminLayout.tsx`.
 *
 * Each section's h1 ("Catalog", "Admin") lives here rather than in the panels,
 * which is why the Set Builder page heads its content with an h2.
 */

export const CATALOG_SECTIONS = [
  // NEO-780. This year's sets that still need building; it leads to the Set
  // Builder and the Set Up wizard, so it comes first and the Set Builder next
  // (Jason, 2026-12-10).
  { label: "Sets to Build", path: "/catalog/sets-to-build" },
  { label: "Set Builder", path: "/catalog/set-builder" },
  // NEO-212. Sits before Teams rather than after, so the two entity tools read
  // in the order the data does: a card names a player, the player names teams.
  { label: "Players", path: "/catalog/players" },
  { label: "Teams", path: "/catalog/teams" },
  // NEO-254. Straight after Teams, by the same "read in the order the data
  // does" rule: a card names a player, the player names teams, and a franchise
  // is the thread through several of those team rows. It sits before Leagues
  // because it is a lens ON teams rather than the next thing up the pyramid.
  { label: "Franchises", path: "/catalog/franchises" },
  // NEO-240. After Teams for the same reason Players sits before it: the entity
  // tools read in the order the data does — a card names a player, the player
  // names teams, a team belongs to a league.
  { label: "Leagues", path: "/catalog/leagues" },
  // NEO-743. The card-tag vocabulary Tidy Up builds; vocabulary about cards,
  // like a league is about teams, so it sits beside Leagues.
  { label: "Tags", path: "/catalog/tags" },
  // NEO-856. The words sticker captions are shortened with; vocabulary about
  // cards like Tags, so it sits right beside it.
  { label: "Caption Words", path: "/catalog/caption-words" },
  // NEO-939. The stock photos (NEO-976) NB matches a checklist against; a view
  // over one checklist rather than a vocabulary, so it comes last. One short
  // word: nine tabs have to fit one line.
  { label: "Photos", path: "/catalog/reference-scans" },
];

/** The tab that carries the count of open requests and photos to review. */
const REQUESTS_PATH = "/admin/card-requests";

export const ADMIN_SECTIONS = [
  // NEO-361. What collectors asked us to add; approving one usually means a
  // trip to the Set Builder, over in Catalog. NEO-916: every open request from
  // collectors lives here (cards, sets, photos and sync reports), and the tab
  // carries a pink count of them.
  { label: "Collector Requests", path: REQUESTS_PATH },
  // NEO-370. Every collector's marketplace sync, read-only: the same screen
  // as Inventory → Sync status, for troubleshooting.
  { label: "Sync Status", path: "/admin/sync-status" },
  // NEO-170's operator view.
  { label: "Pipeline Runs", path: "/admin/pipeline-runs" },
  // NEO-972. How an admin connects Claude or ChatGPT to build sets. It is here
  // and not in Catalog because Catalog's nine tabs already fill their line.
  { label: "Build sets with AI", path: "/admin/build-with-ai" },
];

export type ToolLink = (typeof ADMIN_SECTIONS)[number];

/** The lit sub-tab wears its section's hue (DESIGN.md: One Hue Per Section). */
const ADMIN_LIT = "border-neon-orange-text text-neon-orange-text";
const CATALOG_LIT = "border-neon-lime-text text-neon-lime-text";

/** A count on one tool's sub-tab. */
interface ToolCount {
  path: string;
  text: string | null;
  /** What the number counts: "3 open, 12 to review". */
  description: string;
}

export default function AdminSectionLayout() {
  // NEO-916: the open requests, every kind, as a pink count on the Collector Requests tab,
  // with the shared photos to review added to it (NEO-976).
  const open = useQuery(api.requests.crewOpenCounts, {});
  const review = useQuery(api.catalogPhotos.reviewCount, {});
  const count = withReview(open ? { unread: open.open, more: open.more } : undefined, review);
  return (
    <SectionShell
      title="Admin"
      tools={ADMIN_SECTIONS}
      lit={ADMIN_LIT}
      count={{ path: REQUESTS_PATH, text: navCountText(count), description: navCountDescription(count, "open") }}
      gap="gap-x-4 sm:gap-x-6"
    />
  );
}

export function CatalogSectionLayout() {
  // NEO-939: a 16px gap, so Catalog's nine still fit one line at 1024px.
  return <SectionShell title="Catalog" tools={CATALOG_SECTIONS} lit={CATALOG_LIT} gap="gap-x-4" />;
}

function SectionShell({
  title,
  tools,
  lit,
  count,
  gap,
}: {
  title: "Admin" | "Catalog";
  tools: ToolLink[];
  lit: string;
  count?: ToolCount;
  /** The space between tabs. */
  gap: "gap-x-4" | "gap-x-4 sm:gap-x-6";
}) {
  // Deliberately compact. The Set Builder cascade lives below this chrome, and
  // the headless E2E viewport is 1024x629 — the first version carried an h1, a
  // section subtitle, the nav, a page h2 AND a page subtitle, which pushed the
  // Sports column below the fold. "Baseball" rendered but was never VISIBLE, so
  // setup.yaml failed and took the whole E2E suite with it. Every header line
  // here costs the tool underneath it.
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">{title}</h1>

      <nav aria-label={`${title} sections`} className="border-b border-rule">
        {/* Wraps rather than scrolls horizontally: a scrolling strip would hide
            tools off-screen, and you cannot use what you cannot see. One line
            on desktop (NEO-944); a phone may wrap it. */}
        <ul className={`flex flex-wrap ${gap} gap-y-2`}>
          {tools.map((tool) => (
            <li key={tool.path}>
              <SectionLink tool={tool} lit={lit} count={tool.path === count?.path ? count : undefined} />
            </li>
          ))}
        </ul>
      </nav>

      <Outlet />
    </div>
  );
}

/** One sub-nav link; a count reads as its description ("3 open"), so the link's name stays its label. */
function SectionLink({ tool, lit, count }: { tool: ToolLink; lit: string; count: ToolCount | undefined }) {
  const badgeId = useId();
  const text = count?.text ?? null;
  return (
    <NavLink
      to={tool.path}
      aria-describedby={text ? badgeId : undefined}
      className={({ isActive }) =>
        "flex items-center gap-3 px-1 py-3 -mb-px border-b-2 text-sm font-medium transition-colors focus-outline rounded-sm " +
        (isActive ? lit : "border-transparent text-ink-3 hover:text-foreground hover:border-control")
      }
    >
      {tool.label}
      {count && text && <NavCountBadge id={badgeId} text={text} description={count.description} tone="pink" />}
    </NavLink>
  );
}
