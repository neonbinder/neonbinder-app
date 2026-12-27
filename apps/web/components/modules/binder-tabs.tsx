import { useId, useMemo } from "react";
import { NavLink } from "react-router";
import {
  HomeIcon,
  RectangleStackIcon,
  ArchiveBoxIcon,
  BookOpenIcon,
  CameraIcon,
  ChatBubbleLeftRightIcon,
  PrinterIcon,
  UserIcon,
  WrenchScrewdriverIcon,
} from "@heroicons/react/24/outline";
import { UNREAD_BADGE_CAP } from "@/lib/requests/limits";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";

/** The counts a nav item can show. */
export type NavBadgeKey = "requests" | "crew";

/** NEO-976 — shared photos to review; `more` is set past the cap ("99+"). */
export interface ReviewCount {
  count: number;
  more: boolean;
}

/** One unread count; `more` is set past the engine's cap ("99+"). */
export interface NavCount {
  unread: number;
  more: boolean;
  /** NEO-976 — the shared photos to review, added to the number of the crew's counts. */
  review?: ReviewCount;
}

export type NavCounts = Partial<Record<NavBadgeKey, NavCount>>;

/**
 * NEO-976 — one of the crew's counts with the photos to review beside it.
 * Either may still be loading without hiding the other; undefined while both are.
 */
export function withReview(
  count: { unread: number; more: boolean } | undefined,
  review: ReviewCount | undefined,
): NavCount | undefined {
  if (!count && !review) return undefined;
  return { unread: count?.unread ?? 0, more: count?.more ?? false, ...(review ? { review } : {}) };
}

/** What a badge reads, its counts added up, or null when there is nothing to show. */
export function navCountText(count: NavCount | undefined): string | null {
  if (!count) return null;
  const total = count.unread + (count.review?.count ?? 0);
  if (count.more || count.review?.more || total > UNREAD_BADGE_CAP) return `${UNREAD_BADGE_CAP}+`;
  return total > 0 ? String(total) : null;
}

/**
 * What a badge's number counts, as the description of its link or chip:
 * "3 unread", "12 to review", or "3 unread, 12 to review". `word` names the
 * first count ("unread" by default; Collector Requests counts "open", NEO-916).
 */
export function navCountDescription(count: NavCount | undefined, word: "unread" | "open" = "unread"): string {
  if (!count) return "";
  const part = (n: number, more: boolean, what: string) => {
    if (more) return `${UNREAD_BADGE_CAP}+ ${what}`;
    return n > 0 ? `${n} ${what}` : null;
  };
  return [
    part(count.unread, count.more, word),
    part(count.review?.count ?? 0, count.review?.more ?? false, "to review"),
  ]
    .filter((p) => p !== null)
    .join(", ");
}

/** Whether any count is above zero (the menu toggle's dot). */
export function hasUnread(counts: NavCounts | undefined): boolean {
  return !!counts && Object.values(counts).some((c) => navCountText(c) !== null);
}

/** What the menu toggle's dot stands for: "Unread messages", "Photos to review", or both. */
export function dotDescription(counts: NavCounts | undefined): string {
  const all = Object.values(counts ?? {});
  const messages = all.some((c) => c.more || c.unread > 0);
  const photos = all.some((c) => c.review && (c.review.more || c.review.count > 0));
  if (messages && photos) return "Unread messages, photos to review";
  return photos ? "Photos to review" : "Unread messages";
}

/**
 * NEO-720 — the count beside a tab's (or menu row's, or chip's) label. The pill
 * is hidden from the name, so a link stays "Requests"; the caller points its
 * `aria-describedby` at `id`, which reads `description` ("3 unread"): what the
 * number counts, not the bare number (NEO-976: it may add two counts up).
 * `tone="pink"` fills it neon pink with its own ink (a count that asks an admin
 * to act), in place of the tab's hue.
 */
export function NavCountBadge({
  id,
  text,
  description,
  tone,
}: {
  id: string;
  text: string;
  description: string;
  tone?: "pink";
}) {
  return (
    <span aria-hidden="true" className={tone === "pink" ? "tab-count tab-count-pink" : "tab-count"}>
      {text}
      <span id={id} className="sr-only">
        {description}
      </span>
    </span>
  );
}

/** A nav item's badge text, its description and the id the link describes itself by; `text` is null with no count. */
export function useNavBadge(item: NavItem, counts: NavCounts | undefined) {
  const id = useId();
  const count = item.badge ? counts?.[item.badge] : undefined;
  const text = navCountText(count);
  return { id, text, description: navCountDescription(count) };
}

export interface NavItem {
  label: string;
  path: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  /**
   * The section's hue (DESIGN.md: One Hue Per Section). `tab-hue-*` in
   * app/theme.css sets the tab's lit ink, its dark-mode glow and its
   * light-mode edge; `.binder-tab` / `.binder-row` read them.
   */
  hueClass: string;
  requiresAdmin?: boolean;
  /**
   * Which unread count this tab carries, read from the `counts` the shell
   * passes (NEO-720): `requests` is the collector's own, `crew` the crew's
   * (with the shared photos to review, NEO-976).
   * Left out, the tab has no badge.
   */
  badge?: NavBadgeKey;
  /**
   * Match the path exactly, not as a prefix: a tab on `/demo` must
   * not stay lit on `/demo/inventory`. Default: prefix match.
   */
  end?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  {
    label: "Dashboard",
    path: "/dashboard",
    icon: HomeIcon,
    hueClass: "tab-hue-green",
  },
  {
    label: "Collection",
    path: "/collection",
    icon: RectangleStackIcon,
    hueClass: "tab-hue-blue",
  },
  {
    label: "Inventory",
    path: "/inventory",
    icon: ArchiveBoxIcon,
    hueClass: "tab-hue-yellow",
  },
  {
    // NEO-931 — Add cards from photos, into any binder or box.
    label: "Add Cards",
    path: "/add-cards",
    icon: CameraIcon,
    hueClass: "tab-hue-purple",
  },
  {
    // NEO-720 — collectors' requests to the crew, with the crew's replies.
    label: "Requests",
    path: "/requests",
    icon: ChatBubbleLeftRightIcon,
    hueClass: "tab-hue-magenta",
    badge: "requests",
  },
  {
    // NEO-944 — the tools that build the card catalogue: sets, players, teams
    // and the words that describe them. Split out of Admin, whose eleven
    // sub-tabs no longer fit one line.
    label: "Catalog",
    path: "/catalog",
    icon: BookOpenIcon,
    hueClass: "tab-hue-lime",
    requiresAdmin: true,
  },
  {
    // NEO-155 — one tab for every admin tool. This was "Set Builder" →
    // /set-selector, and that page had become where anything admin-only
    // landed (NEO-147's team colors worklist was the tipping point). Same move
    // as NEO-145 made for /print. NEO-944 left it the operations tools.
    label: "Admin",
    path: "/admin",
    icon: WrenchScrewdriverIcon,
    hueClass: "tab-hue-orange",
    requiresAdmin: true,
    badge: "crew",
  },
  {
    // NEO-145 — one tab for every print tool. This replaced separate "QR Code"
    // and "Labels" tabs: two more print tools are coming, and "Labels" meaning
    // SHIPPING labels next to a binder-label tool was ambiguous.
    label: "Print Shop",
    path: "/print",
    icon: PrinterIcon,
    hueClass: "tab-hue-teal",
  },
  {
    label: "Profile",
    path: "/profile",
    icon: UserIcon,
    hueClass: "tab-hue-electric",
  },
];

/**
 * Returns the nav items visible to the current user. Admin-only items are
 * filtered out until Clerk has loaded and confirmed the admin role. This is
 * a UI gate — the actual authorization boundary is enforced server-side in
 * convex/auth.ts#requireAdmin.
 */
export function useVisibleNavItems(): NavItem[] {
  const { isAdmin, isLoaded } = useIsAdmin();
  return useMemo(() => {
    return NAV_ITEMS.filter((item) => {
      if (!item.requiresAdmin) return true;
      return isLoaded && isAdmin;
    });
  }, [isAdmin, isLoaded]);
}

// Each tab sits 6px further right than the one above it, which is what makes
// the staircase. This used to be a hardcoded [0, 6, 12, …] array with one entry
// per nav item: a tab past its end fell back to 0 and silently flattened the
// staircase, so every ticket that added or removed a tab had to remember to
// edit it in lockstep. Derived from the index, the list can change freely.
const STAGGER_STEP_PX = 6;

// The short-window classes, spelled out so Tailwind sees them.
const TIGHT = { gap: "[@media(max-height:680px)]:gap-1", padding: "[@media(max-height:680px)]:py-2.5" };
// Nine tabs take a second step at 590px: still 40px tall, 2px apart. Those two
// are `!` because Tailwind emits the 590px rules BEFORE the 740px ones, which
// would otherwise win on every window short enough for both.
const TIGHT_LONG = {
  gap: "[@media(max-height:740px)]:gap-1 [@media(max-height:590px)]:gap-0.5!",
  padding: "[@media(max-height:740px)]:py-2.5 [@media(max-height:590px)]:py-2!",
};

// Every tab is 170px wide; a resting tab is pushed 10px past the right edge
// and the active one slides fully out, so it reads as 160 -> 170 without
// animating `width` (a layout property, re-laid out every frame). Hover pulls
// a resting tab 6px out. Under reduced motion only the colours ease.
//
// NEO-931: on a short window (680px and under) the tabs tighten, so the whole
// staircase stays on screen and off the header; each is still 44px tall.
// NEO-944: a list of more than eight (an admin's nine) is taller, so it
// tightens from 740px, and again from 590px (each tab 40px tall there) to stay
// off the header; a collector's seven keep the 680px line.
//
// Colours come from `.binder-tab` in app/theme.css, keyed on the hue class and
// on the `aria-current` NavLink sets: dark lights the current tab with its
// glow; light gives every tab a 4px edge in its hue (6px when current).

/**
 * `items` replaces the signed-in list (the dashboard demo passes its own
 * tabs, NEO-464); left out, the tabs are the signed-in shell's. `counts` are
 * the unread counts the shell subscribed to (NEO-720); the demo passes none.
 */
export default function BinderTabs({ items: given, counts }: { items?: NavItem[]; counts?: NavCounts }) {
  const visible = useVisibleNavItems();
  const items = given ?? visible;
  const tight = items.length > 8 ? TIGHT_LONG : TIGHT;
  return (
    <nav
      aria-label="Main"
      className={`fixed right-0 top-1/2 -translate-y-1/2 z-30 hidden lg:flex flex-col gap-2 ${tight.gap}`}
    >
      {items.map((item, index) => (
        <Tab key={item.path} item={item} index={index} counts={counts} tight={tight.padding} />
      ))}
    </nav>
  );
}

function Tab({
  item,
  index,
  counts,
  tight,
}: {
  item: NavItem;
  index: number;
  counts: NavCounts | undefined;
  tight: string;
}) {
  const badge = useNavBadge(item, counts);
  return (
    <NavLink
      to={item.path}
      end={item.end}
      aria-describedby={badge.text ? badge.id : undefined}
      className={({ isActive }) =>
        `binder-tab ${item.hueClass} flex items-center gap-3 rounded-l-xl cursor-pointer
        transition-[transform,background-color,color,box-shadow] duration-200 ease-out
        motion-reduce:transition-colors focus-outline focus-visible:z-10
        py-4 pl-4 pr-5 w-[170px] ${tight}
        ${isActive ? "translate-x-0" : "translate-x-[10px] hover:translate-x-[4px]"}`
      }
      style={{ marginRight: `-${index * STAGGER_STEP_PX}px` }}
    >
      <item.icon className="w-6 h-6 shrink-0" />
      <span className="text-base font-medium">
        {item.label}
      </span>
      {badge.text && <NavCountBadge id={badge.id} text={badge.text} description={badge.description} />}
    </NavLink>
  );
}
