import React, { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { forSaleLine } from "@/lib/collection/for-sale-line";
import {
  CARD_PARAM,
  OF_PARAM,
  PAGE_PARAM,
  PROFILE_OPEN_PARAM,
  parseProfileOpen,
  profileOpenValue,
  type ProfileOpen,
} from "@/lib/collection/share-links";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Loading } from "@/components/modules/PublicShell";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";

// The binder, box and shelf views come from the public pages' chunk, only once something is opened, so the profile's
// first paint stays free of the binder desk and its styles.
const ProfileOpenView = lazy(() =>
  import("@/app/u/[username]/collection/PublicCollectionPage").then((m) => ({ default: m.ProfileOpenView })),
);

/** What an open binder or box keeps in the URL beside `open`; they go whenever `open` changes. */
const VIEW_PARAMS = [CARD_PARAM, OF_PARAM, PAGE_PARAM];

// — Inline SVG social icons —

function TwitterIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.746l7.73-8.835L1.254 2.25H8.08l4.259 5.63 5.905-5.63zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

function InstagramIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
      <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162S8.597 18.163 12 18.163s6.162-2.759 6.162-6.162S15.403 5.838 12 5.838zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z" />
    </svg>
  );
}

function TikTokIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1V9.01a6.33 6.33 0 0 0-.79-.05 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.33-6.34V8.69a8.18 8.18 0 0 0 4.78 1.52V6.73a4.85 4.85 0 0 1-1.01-.04z" />
    </svg>
  );
}

function YouTubeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
      <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </svg>
  );
}

function FacebookIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
      <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
    </svg>
  );
}

function ThreadsIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
      <path d="M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.028-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.476l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 1.677-.011 3.122-.334 4.296-.955.998-.527 1.806-1.29 2.392-2.278-.898.275-1.87.413-2.905.413-2.81 0-5.152-1.035-6.78-2.912-1.462-1.694-2.208-4.013-2.167-6.716.04-2.703.853-5.014 2.288-6.709 1.589-1.869 3.875-2.879 6.617-2.879 2.742 0 4.988.986 6.504 2.852 1.31 1.62 2.056 3.96 2.056 6.546 0 3.85-1.67 6.85-4.591 8.46-1.598.886-3.45 1.354-5.55 1.354zm0-18.45c-1.84 0-3.258.678-4.212 1.951-.94 1.258-1.426 3.082-1.454 5.42.028 2.338.514 4.162 1.454 5.42.954 1.273 2.373 1.951 4.212 1.951h.007c1.838 0 3.257-.678 4.21-1.951.94-1.258 1.426-3.082 1.454-5.42-.028-2.338-.514-4.162-1.454-5.42-.953-1.273-2.372-1.951-4.21-1.951h-.007z" />
    </svg>
  );
}

// — Company favicon helper —

function CompanyIcon({ domain }: { domain: string }) {
  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${domain}&sz=20`}
      alt={domain}
      className="w-5 h-5"
    />
  );
}

// — Link button component —

function ProfileLinkButton({
  href,
  label,
  color1,
  color2,
  domain,
}: {
  href: string;
  label: string;
  color1: string;
  color2: string;
  domain?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="relative flex items-center justify-center w-full py-3 px-5 rounded-full font-semibold text-ink transition-opacity hover:opacity-80"
      style={{
        background: `linear-gradient(135deg, ${color1}, ${color2})`,
        boxShadow: `0 0 12px #00D55899`,
      }}
    >
      {domain && (
        <div className="absolute left-8">
          <CompanyIcon domain={domain} />
        </div>
      )}
      <span>{label}</span>
      <span className="sr-only">{href}</span>
    </a>
  );
}

// — Page —

/**
 * NEO-356: a seller's storefront page, dark in both modes. Its buttons wear
 * the seller's own brand colours with white ink, chosen against this dark
 * ground, so the page keeps that ground whatever the visitor's mode.
 * `data-theme="dark"` on each root scopes the dark roles (app/theme.css) to
 * the page, so `text-ink`, `bg-surface` and the rest resolve dark here.
 */
type Shelves = NonNullable<FunctionReturnType<typeof api.publicCollection.shelves>>;

function cardCount(count: { copies: number } | null): string | null {
  if (!count) return null;
  return count.copies === 1 ? "1 card" : `${count.copies} cards`;
}

/**
 * NEO-829 — the profile's sections, in order: Collection (public binders), For Sale (public boxes), Up for Trade and the
 * Want List, each only when it has something. A tile opens its binder, box or shelf inline, below its section. One is open
 * at a time (`?open=`, so a link to it can be shared and a refresh keeps it): pressing another tile switches, pressing the
 * open one closes it. Opening pushes a history entry marked `profileOpen`, so Back closes it; switching replaces that
 * entry. An `open` the shelves don't list (a private, missing or mistyped one) reads as closed and is removed from the URL.
 * Nothing at all when there is nothing to show.
 */
interface SectionItem {
  open: ProfileOpen;
  value: string;
  title: string;
  note: string | null;
  tone: string;
  /** The open tile's ring, in its swatch colour (a whole class name, so Tailwind sees it). */
  ring: string;
}

const TONES = {
  blue: { tone: "bg-neon-blue", ring: "ring-neon-blue" },
  purple: { tone: "bg-neon-purple", ring: "ring-neon-purple" },
  green: { tone: "bg-neon-green", ring: "ring-neon-green" },
  pink: { tone: "bg-neon-pink", ring: "ring-neon-pink" },
};
type Tone = keyof typeof TONES;

function sectionsOf(shelves: Shelves): { title: string; items: SectionItem[] }[] {
  const item = (open: ProfileOpen, title: string, note: string | null, tone: Tone): SectionItem => ({
    open,
    value: profileOpenValue(open),
    title,
    note,
    ...TONES[tone],
  });
  return [
    {
      title: "Collection",
      items: shelves.binders.map((b) => item({ kind: "binder", slug: b.slug }, b.name, cardCount(b.count), "blue")),
    },
    {
      // Jason, 2026-12-14: For Sale is the public boxes only.
      title: "For Sale",
      items: shelves.boxes.map((b) => item({ kind: "box", slug: b.slug }, b.name, forSaleLine(b.count) || null, "purple")),
    },
    { title: "Up for Trade", items: shelves.trade ? [item({ kind: "up-for-trade" }, "Up for Trade", null, "green")] : [] },
    { title: "Want List", items: shelves.wantList ? [item({ kind: "want-list" }, "Want List", null, "pink")] : [] },
  ].filter((section) => section.items.length > 0);
}

export function ProfileSections({ username, shelves }: { username: string; shelves: Shelves }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const sections = useMemo(() => sectionsOf(shelves), [shelves]);
  const askedValue = params.get(PROFILE_OPEN_PARAM);
  const asked = parseProfileOpen(askedValue);
  const askedKey = asked ? profileOpenValue(asked) : null;
  const current = useMemo(
    () => sections.flatMap((section) => section.items).find((entry) => entry.value === askedKey) ?? null,
    [sections, askedKey],
  );
  const openValue = current?.value ?? null;
  const viewId = useId();

  // Nothing open, or what is asked for is not on the shelves: the URL stops asking, and the open view's own
  // params (`page`, `card`, `of`) go with it. The marker is not kept: this entry no longer holds an open view.
  const stray = !current && [PROFILE_OPEN_PARAM, ...VIEW_PARAMS].some((name) => params.has(name));
  useEffect(() => {
    if (!stray) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const name of [PROFILE_OPEN_PARAM, ...VIEW_PARAMS]) next.delete(name);
        return next;
      },
      { replace: true },
    );
  }, [stray, setParams]);

  // A pasted link or a refresh lands with something open: bring it into view once. A press keeps the page where it is.
  const pressed = useRef(false);
  const scrolled = useRef(false);
  const viewEl = useRef<HTMLDivElement | null>(null);
  // Focus inside the view when it goes (Back, a closed tile) returns to the tile that opened it: noted before the
  // view leaves the page, since the focused control going away drops focus to the body.
  const lostFocus = useRef(false);
  const viewRef = useCallback((el: HTMLDivElement | null) => {
    viewEl.current = el;
    if (!el) return;
    return () => {
      if (el.contains(document.activeElement)) lostFocus.current = true;
    };
  }, []);
  useEffect(() => {
    if (!openValue || pressed.current || scrolled.current) return;
    scrolled.current = true;
    viewEl.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [openValue]);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const lastOpen = useRef<string | null>(null);
  useLayoutEffect(() => {
    const before = lastOpen.current;
    lastOpen.current = openValue;
    if (!lostFocus.current) return;
    lostFocus.current = false;
    if (before && before !== openValue && (!document.activeElement || document.activeElement === document.body)) {
      tiles.current.get(before)?.focus();
    }
  }, [openValue]);

  const press = (entry: SectionItem) => {
    pressed.current = true;
    const next = new URLSearchParams(params);
    for (const name of VIEW_PARAMS) next.delete(name);
    if (!current) {
      // From closed: a new entry, marked, so Back closes it.
      next.set(PROFILE_OPEN_PARAM, entry.value);
      void navigate({ search: next.toString() }, { state: { profileOpen: true } });
    } else if (current.value === entry.value) {
      // The open tile again: step off the entry that opened it, else (a shared link) just drop `open`.
      if ((location.state as { profileOpen?: true } | null)?.profileOpen === true) {
        void navigate(-1);
        return;
      }
      next.delete(PROFILE_OPEN_PARAM);
      setParams(next, { replace: true });
    } else {
      // Another tile: the same entry, still marked, now on the other item.
      next.set(PROFILE_OPEN_PARAM, entry.value);
      setParams(next, { replace: true, state: location.state });
    }
  };

  if (sections.length === 0) return null;
  return (
    <div className="mt-6 w-full">
      {sections.map((section, index) => {
        // An index, not the title: a title with spaces is not a usable id reference.
        const headingId = `${viewId}-section-${index}`;
        const open = section.items.find((entry) => entry.value === openValue) ?? null;
        return (
          <section key={section.title} aria-labelledby={headingId} className="mt-6 first:mt-0">
            <div className="mx-auto max-w-md border-t border-ink/10 px-6 pt-6">
              <h2 id={headingId} className="text-xs uppercase tracking-widest text-ink-3 font-semibold mb-4">
                {section.title}
              </h2>
              {/* Wrapped and centred, so a lone tile sits under its heading and an odd last one is not left in a corner. */}
              <ul className="flex flex-wrap justify-center gap-3 text-left">
                {section.items.map((entry) => {
                  const expanded = entry.value === openValue;
                  return (
                    <li key={entry.value} className="flex w-[calc(50%-0.375rem)]">
                      <button
                        type="button"
                        ref={(el) => {
                          if (el) tiles.current.set(entry.value, el);
                          else tiles.current.delete(entry.value);
                        }}
                        aria-expanded={expanded}
                        aria-controls={expanded ? viewId : undefined}
                        onClick={() => press(entry)}
                        // Every tile stacks from the top (swatch, title, then a note when there is one), so a tile with
                        // no note reads like the rest. Open is a ring in the tile's own swatch colour: hover only
                        // lifts the fill, so the two never look alike.
                        className={`flex min-h-20 w-full flex-col gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-hover-raised focus-outline ${
                          expanded ? `bg-hover-raised ring-2 ${entry.ring}` : "bg-raised"
                        }`}
                      >
                        {/* A swatch says which kind of shelf the tile is. */}
                        <span aria-hidden="true" className={`block h-1 w-8 rounded-full ${entry.tone}`} />
                        <span className="font-semibold text-ink break-words">{entry.title}</span>
                        {entry.note && <span className="text-xs text-ink-2">{entry.note}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            {open && (
              <div key={open.value} ref={viewRef} id={viewId} className="mt-6 text-left">
                <Suspense fallback={<Loading />}>
                  <ProfileOpenView username={username} open={open.open} />
                </Suspense>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export default function PublicProfilePage() {
  const { username } = useParams<{ username: string }>();
  const profile = useQuery(api.publicProfile.getPublicProfileByUsername, {
    username: username!,
  });

  // NEO-360 — the sections: the collector's public binders and boxes, Up for Trade and
  // the Want List. Never a private binder.
  const shelves = useQuery(api.publicCollection.shelves, { username: username! });
  useDocumentTitle(
    profile === null
      ? "Profile not found · NeonBinder"
      : profile
        ? `${profile.displayName ?? profile.username} · NeonBinder`
        : "NeonBinder",
  );

  const color1 = profile?.brandColor1 ?? "#0a0a0a";
  const color2 = profile?.brandColor2 ?? "#1a1a2e";

  if (profile === undefined) {
    return (
      <div
        data-theme="dark"
        className="min-h-screen flex items-center justify-center bg-surface"
      >
        <div className="w-8 h-8 rounded-full border-2 border-ink border-t-transparent animate-spin" />
      </div>
    );
  }

  if (profile === null) {
    return (
      <div
        data-theme="dark"
        className="min-h-screen flex flex-col items-center justify-center gap-4 text-ink px-6 text-center bg-surface"
      >
        <h1 className="text-2xl font-bold">Profile not found</h1>
        <p className="text-ink-3">
          Create yours at{" "}
          <Link to="/" className="underline text-ink hover:opacity-80">
            NeonBinder
          </Link>
          .
        </p>
      </div>
    );
  }

  const marketplaceLinks = [
    { href: profile.ebayUrl, label: "eBay", domain: "ebay.com" },
    {
      href: profile.buySportsCardsUrl,
      label: "BuySportsCards",
      domain: "buysportscards.com",
    },
    { href: profile.sportlotsUrl, label: "Sportlots", domain: "sportlots.com" },
    { href: profile.mySlabsUrl, label: "MySlabs", domain: "myslabs.com" },
    {
      href: profile.myCardPostUrl,
      label: "MyCardPost",
      domain: "mycardpost.com",
    },
  ].filter(
    (l): l is { href: string; label: string; domain: string } => !!l.href,
  );

  const paymentLinks = [
    {
      href: profile.paypalUsername
        ? `https://paypal.me/${profile.paypalUsername}`
        : undefined,
      label: "PayPal (F&F)",
      domain: "paypal.com",
    },
    {
      href: profile.paypalEmail
        ? `https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=${encodeURIComponent(profile.paypalEmail)}`
        : undefined,
      label: "PayPal (G&S)",
      domain: "paypal.com",
    },
    {
      href: profile.venmoUsername
        ? `https://venmo.com/${profile.venmoUsername}`
        : undefined,
      label: "Venmo",
      domain: "venmo.com",
    },
    {
      href: profile.cashAppUsername
        ? `https://cash.app/$${profile.cashAppUsername}`
        : undefined,
      label: "Cash App",
      domain: "cash.app",
    },
  ].filter(
    (l): l is { href: string; label: string; domain: string } => !!l.href,
  );

  const socialLinks = [
    { href: profile.twitterUrl, Icon: TwitterIcon, label: "Twitter/X" },
    { href: profile.instagramUrl, Icon: InstagramIcon, label: "Instagram" },
    { href: profile.tiktokUrl, Icon: TikTokIcon, label: "TikTok" },
    { href: profile.youtubeUrl, Icon: YouTubeIcon, label: "YouTube" },
    { href: profile.facebookUrl, Icon: FacebookIcon, label: "Facebook" },
    { href: profile.threadsUrl, Icon: ThreadsIcon, label: "Threads" },
  ].filter(
    (l): l is { href: string; Icon: () => React.ReactElement; label: string } =>
      !!l.href,
  );

  return (
    <div data-theme="dark" className="min-h-screen py-12 px-4 bg-surface">
      <div className="mx-auto max-w-6xl text-center">
        {/* Card */}
        <div className="mx-auto max-w-md bg-surface/50 backdrop-blur-sm rounded-2xl pt-12 px-6 flex flex-col items-center gap-4 text-center">
          {/* Profile photo */}
          {profile.photoUrl ? (
            <img
              src={profile.photoUrl}
              alt={profile.displayName ?? profile.username}
              className="w-24 h-24 rounded-full object-cover border-2 border-ink/20"
            />
          ) : (
            <div
              className="w-24 h-24 rounded-full flex items-center justify-center text-3xl font-bold text-ink"
              style={{
                background: `linear-gradient(135deg, ${color1}, ${color2})`,
                border: "2px solid rgba(255,255,255,0.2)",
              }}
            >
              {(profile.displayName ?? profile.username)
                .charAt(0)
                .toUpperCase()}
            </div>
          )}

          {/* Name + tagline */}
          <div>
            <h1
              className="text-2xl font-bold text-ink"
              style={{ fontFamily: "'Neon', sans-serif" }}
            >
              {profile.displayName ?? profile.username}
            </h1>
            {profile.tagline && (
              <p className="text-ink-2 mt-1 text-sm font-['Lexend']">
                {profile.tagline}
              </p>
            )}
          </div>

          {/* Marketplace buttons */}
          {marketplaceLinks.length > 0 && (
            <div className="w-full mt-6">
              <div className="border-t border-ink/10 pt-6">
                <h2 className="text-xs uppercase tracking-widest text-ink-3 font-semibold mb-4">
                  Marketplace Stores
                </h2>
                <div className="space-y-3">
                  {marketplaceLinks.map(({ href, label, domain }) => (
                    <ProfileLinkButton
                      key={label}
                      href={href}
                      label={label}
                      color1={color1}
                      color2={color2}
                      domain={domain}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Payment buttons */}
          {paymentLinks.length > 0 && (
            <div className="w-full mt-6">
              <div className="border-t border-ink/10 pt-6">
                <h2 className="text-xs uppercase tracking-widest text-ink-3 font-semibold mb-4">
                  Payment Methods
                </h2>
                <div className="space-y-3">
                  {paymentLinks.map(({ href, label, domain }) => (
                    <ProfileLinkButton
                      key={label}
                      href={href}
                      label={label}
                      color1={color1}
                      color2={color2}
                      domain={domain}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Social icons */}
          {socialLinks.length > 0 && (
            <div className="w-full mt-6">
              <div className="border-t border-ink/10 pt-6">
                <div className="flex gap-3 flex-wrap justify-center">
                  {socialLinks.map(({ href, Icon, label }) => (
                    <a
                      key={label}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={label}
                      className="w-10 h-10 rounded-full bg-ink/10 hover:bg-ink/20 flex items-center justify-center text-ink transition-colors"
                    >
                      <Icon />
                      <span className="sr-only">{href}</span>
                    </a>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* NEO-829 — Collection, For Sale, Up for Trade and the Want List, each opening inline. Wider than the card, so an open binder gets room. */}
        {shelves && <ProfileSections username={profile.username} shelves={shelves} />}

        {/* Footer */}
        <div className="mx-auto mt-8 max-w-md px-6 pb-12">
          <div className="flex w-full flex-col items-center gap-3 border-t border-ink/10 pt-6">
            <img
              src="/logo-120.png"
              alt="NeonBinder"
              width={40}
              height={40}
              className="opacity-70 hover:opacity-100 transition-opacity"
            />
            <p className="text-xs text-ink-3">
              Powered by{" "}
              <Link
                to="/"
                className="underline hover:text-ink-2 transition-colors"
              >
                NeonBinder
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
