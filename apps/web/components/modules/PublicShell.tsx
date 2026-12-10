import { useEffect, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router";
import { api } from "@/convex/_generated/api";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";

/**
 * The frame the logged-out public pages share (NEO-360 collection pages,
 * NEO-764 the buyer scan page): a dark shell with the collector's name (or the
 * NeonBinder brand when `username` is empty), a sign-up link and `noindex`.
 * Extracted unchanged from `PublicCollectionPage.tsx`; public pages have no
 * shared layout route, so each mounts this itself.
 */

/** `<meta name="robots" content="noindex">` while the page is open. */
export function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}


/**
 * The page frame. `title` names the tab: the page's own title and the
 * collector, `null` for the not-found screen, left out while loading.
 */
export function Shell({
  username,
  title,
  wide = false,
  narrow = false,
  children,
}: {
  username: string;
  title?: string | null;
  /** A little more room, so an open binder reaches its full size. */
  wide?: boolean;
  /** A single reading column, so the header lines up with the page under it. */
  narrow?: boolean;
  children: ReactNode;
}) {
  useNoIndex();
  const profile = useQuery(
    api.publicProfile.getPublicProfileByUsername,
    username ? { username } : "skip",
  );
  const name = profile?.displayName ?? profile?.username ?? username;
  const column = narrow ? "max-w-xl" : wide ? "max-w-6xl" : "max-w-5xl";
  useDocumentTitle(
    title === null ? "Nothing to see here · NeonBinder" : title ? `${title} · ${name || "NeonBinder"}` : "NeonBinder",
  );
  return (
    <div data-theme="dark" className="min-h-screen bg-surface text-ink">
      <header className="border-b border-rule bg-surface px-4 py-3">
        <div className={`mx-auto flex ${column} flex-wrap items-center justify-between gap-3 gap-y-1`}>
          {username && profile === undefined ? (
            // Holds the slot, so the collector's name doesn't arrive by replacing ours.
            <span aria-hidden="true" data-name-slot className="flex min-h-10 items-center gap-2">
              <span className="h-8 w-8 rounded-full bg-raised" />
              <span className="h-4 w-24 rounded bg-raised" />
            </span>
          ) : profile ? (
            <Link to={`/u/${profile.username}`} className="flex min-h-10 items-center gap-2 font-semibold focus-outline">
              {profile.photoUrl ? (
                <img src={profile.photoUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-raised text-sm font-bold"
                >
                  {name.charAt(0).toUpperCase()}
                </span>
              )}
              {name}
            </Link>
          ) : (
            <Link to="/" className="inline-flex min-h-10 items-center font-semibold focus-outline">
              NeonBinder
            </Link>
          )}
          <Link
            to="/sign-up"
            className="inline-flex min-h-10 items-center rounded-md px-3 text-sm font-semibold text-neon-green-text underline underline-offset-4 focus-outline"
          >
            Sign up for NeonBinder
          </Link>
        </div>
      </header>
      <main className={`mx-auto ${column} px-4 py-6`}>{children}</main>
    </div>
  );
}

/** `progress` is for the eye: announcing every page of a long read would drown a screen reader. */
export function Loading({ progress }: { progress?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16">
      <div role="status">
        <span className="sr-only">Loading…</span>
        <div aria-hidden="true" className="h-8 w-8 animate-spin rounded-full border-2 border-ink border-t-transparent" />
      </div>
      {progress && <p className="text-sm tabular-nums text-ink-2">{progress}</p>}
    </div>
  );
}

/**
 * The one not-found screen: worded the same whether the page is private, mistyped or missing.
 * `message` swaps the second line, and `title` the heading, for a page whose
 * fix is different (NEO-764).
 */
export function PublicNotFound({ message, title }: { message?: string; title?: string } = {}) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <h1 className="text-2xl font-bold">{title ?? "Nothing to see here"}</h1>
      <p className="max-w-sm text-ink-2">
        {message ?? "This page is private, or the link isn't quite right. Ask whoever shared it for a fresh link."}
      </p>
      <Link
        to="/"
        className="inline-flex min-h-10 items-center text-neon-blue-text underline underline-offset-4 focus-outline"
      >
        Go to NeonBinder
      </Link>
    </div>
  );
}
