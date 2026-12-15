/**
 * NEO-360 — the rules of a public share link, shared by Convex
 * (`convex/collectionContainers.ts`, `convex/publicCollection.ts`) and the
 * client (the Share panel, the public pages), so the two can never disagree
 * about what a link looks like.
 *
 * A binder's link is `/u/<username>/binders/<slug>`, plain and readable
 * ("ohtani-rainbow"); a box's (NEO-804) is `/u/<username>/boxes/<slug>`. The
 * collector controls `slug`; it is unique among their binders and boxes
 * together and a rename never moves it. A private binder's or box's link reads
 * as not found, so the switch, not the link, is what keeps it private.
 * The shelves have fixed paths: `want-list`, `up-for-trade`, `for-sale`.
 * Main, Unsorted and a set have no link at all.
 */

export const SLUG_MIN_CHARS = 3;
export const SLUG_MAX_CHARS = 50;

/** Lowercase letters and digits in runs joined by single hyphens. */
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Usernames as `publicProfile.upsertPublicProfile` stores them, bounded for a URL. */
export const USERNAME_RE = /^[a-z0-9-]{1,64}$/;

export type ShelfPath = "want-list" | "up-for-trade" | "for-sale";

/** "'96 Contenders" -> "96-contenders"; folds accents, drops what a URL can't say. */
function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Cut to `SLUG_MAX_CHARS`, at a hyphen when one is close, never ending on one. */
function cut(slug: string): string {
  if (slug.length <= SLUG_MAX_CHARS) return slug;
  const head = slug.slice(0, SLUG_MAX_CHARS);
  const lastHyphen = head.lastIndexOf("-");
  const trimmed = lastHyphen >= SLUG_MIN_CHARS ? head.slice(0, lastHyphen) : head;
  return trimmed.replace(/-+$/g, "");
}

/** The readable part suggested for a binder's or box's name. Always valid. */
export function suggestSlug(name: string): string {
  const slug = cut(fold(name));
  if (slug.length >= SLUG_MIN_CHARS) return slug;
  return slug ? `${slug}-binder` : "binder";
}

/**
 * What the collector typed, as a stored slug: trimmed, lower-cased, spaces
 * and underscores as hyphens. Null when it still isn't one (wrong characters,
 * doubled or edge hyphens, too short or too long). Never rewrites beyond that:
 * the collector sees exactly what they will get.
 */
export function cleanSlug(raw: string): string | null {
  const slug = raw.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (slug.length < SLUG_MIN_CHARS || slug.length > SLUG_MAX_CHARS) return null;
  return SLUG_RE.test(slug) ? slug : null;
}

/** Why `cleanSlug` said no, in words for the Share panel and the refusal. */
export const SLUG_RULE =
  `Use ${SLUG_MIN_CHARS} to ${SLUG_MAX_CHARS} lowercase letters, numbers and single hyphens, like ohtani-rainbow.`;

/** Is `path` a well-formed binder or box link name? */
export function isSlug(path: string): boolean {
  return path.length >= SLUG_MIN_CHARS && path.length <= SLUG_MAX_CHARS && SLUG_RE.test(path);
}

/**
 * `base`, or `base-2`, `base-3`, ... : the first one `taken` says is free,
 * cut so the suffix still fits. Callers pass a bounded set (one collector's
 * binders and boxes), so this always ends.
 */
export function freeSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const head = base.slice(0, SLUG_MAX_CHARS - suffix.length).replace(/-+$/g, "");
    const slug = `${head}${suffix}`;
    if (!taken.has(slug)) return slug;
  }
}

/** A binder's public path under the site root. */
export function binderHref(username: string, slug: string): string {
  return `/u/${username}/binders/${slug}`;
}

/** A box's public path under the site root. */
export function boxHref(username: string, slug: string): string {
  return `/u/${username}/boxes/${slug}`;
}

/** A shelf's public path under the site root. */
export function shelfHref(username: string, shelf: ShelfPath): string {
  return `/u/${username}/${shelf}`;
}

/**
 * NEO-829 — what is open inline on a collector's profile (`/u/<name>?open=<value>`):
 * a public binder or box by its link name, Up for Trade, or the Want List. One
 * value, so one item is open at a time by construction. `.` joins the kind to
 * the link name; a link name never holds one, so the value stays readable.
 */
export type ProfileOpen =
  | { kind: "binder"; slug: string }
  | { kind: "box"; slug: string }
  | { kind: "up-for-trade" }
  | { kind: "want-list" };

/** The `open` search param's name on the profile. */
export const PROFILE_OPEN_PARAM = "open";

/**
 * The search params an open public binder or box keeps next to `open`: the card popped out into its top loader, a big
 * box's card catalog id, and the binder page. The profile removes them when it closes or switches what is open.
 */
export const CARD_PARAM = "card";
export const OF_PARAM = "of";
export const PAGE_PARAM = "page";

/** The `open` value for `open`. */
export function profileOpenValue(open: ProfileOpen): string {
  return open.kind === "binder" || open.kind === "box" ? `${open.kind}.${open.slug}` : open.kind;
}

/** What an `open` value names, or null when it names nothing well-formed. */
export function parseProfileOpen(value: string | null | undefined): ProfileOpen | null {
  if (!value) return null;
  if (value === "up-for-trade" || value === "want-list") return { kind: value };
  const dot = value.indexOf(".");
  if (dot < 0) return null;
  const kind = value.slice(0, dot);
  const slug = value.slice(dot + 1);
  if ((kind !== "binder" && kind !== "box") || !isSlug(slug)) return null;
  return { kind, slug };
}
