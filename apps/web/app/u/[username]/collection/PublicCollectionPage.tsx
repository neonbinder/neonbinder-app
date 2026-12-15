import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import CardFace from "@/app/collection/prototypes/_shared/CardFace";
import { useMediaQuery, useReducedMotion } from "@/app/collection/prototypes/p2/hooks";
import "@/app/collection/prototypes/p2/p2.css";
import { hydrateCatalogCard, hydratePublicOwnCard } from "@/app/collection/final/data/convexStore";
import { cardLabel } from "@/app/collection/final/data/labels";
import { BIG_BOX_LINES, BOX_LINES_PAGE } from "@/app/collection/final/data/store";
import { POCKETS_PER_PAGE, type Card, type Copy, type CopyPhotos } from "@/app/collection/final/data/types";
import BinderDesk, { stepCount, stepOfPage, usePageTurnKeys, whereLabel } from "@/app/collection/final/binders/BinderDesk";
import { ReadOnlyBigBoxDesk } from "@/app/collection/final/binders/BigBoxDesk";
import { ReadOnlyBoxDesk } from "@/app/collection/final/binders/BoxDesk";
import { useCrossingFocus } from "@/app/collection/final/binders/useCrossingFocus";
import { pileKeyOf } from "@/app/collection/final/binders/useBigBoxWindow";
import "@/app/collection/final/binders/binders.css";
import { PLAIN_LABEL } from "@/app/collection/final/binders/label";
import { sortedPages, stackPages, type CardsById, type PageModel, type PocketModel } from "@/app/collection/final/binders/model";
import NeonButton from "@/components/modules/NeonButton";
import { forSaleLine } from "@/lib/collection/for-sale-line";
import { CARD_PARAM, OF_PARAM, PAGE_PARAM, USERNAME_RE, type ProfileOpen } from "@/lib/collection/share-links";
import { useOverflows } from "@/src/hooks/useOverflows";
import { Loading, PublicNotFound, Shell } from "@/components/modules/PublicShell";
import PublicCardOverlay, { grade, StockPhotoChip, type PublicCopy } from "./PublicCardOverlay";
import { asCopy, boxLineOf, publicCard, publicCopyOf, usePublicBigBox } from "./usePublicBigBox";

/**
 * NEO-360 — the public share pages: a binder, the Want List, Up for Trade and
 * the for-sale stock, read-only, for a visitor who never signs in. A binder is
 * the real one the owner sees (NEO-444, `BinderDesk` in read-only mode); the
 * shelves are grids of cards.
 *
 * Everything comes from `convex/publicCollection.ts`, which answers only what
 * is public (cards, condition, grade) and the same not-found for a private
 * page, a mistyped link and a missing one; this page shows one not-found
 * screen for all of them. Dark in both modes, like the profile page it hangs
 * off (`../page.tsx`). Every page carries `noindex` for now: a link is
 * shared by hand, not found by a search engine.
 */

const PAGE_SIZE = 60;
// The search params an open binder or box keeps (names in `share-links`, which the profile also clears them by):
// `card` is the card popped out of the binder into its top loader, by its opaque key; `of` is a big box's card link also
// naming the card's catalog id, since the key alone cannot find a line that has not loaded; `page` is the binder page the
// visitor is on, from 1.

/**
 * A visitor's spread: the owner's breakpoint, except a touch tablet held
 * upright, where a spread's pockets come out small and one page reads better.
 */
const VISITOR_SPREAD = "(min-width: 1024px), (min-width: 768px) and (orientation: landscape), (min-width: 768px) and (hover: hover)";
/** A touch screen, where a swipe turns the page and there are no PageUp keys to name. */
const SWIPES = "(hover: none)";

/**
 * What a history entry here may carry. `card` is on the entry a press pushed, so closing steps Back off it instead of
 * leaving a second entry. `profileOpen` (NEO-829) is on the profile's entry that opened a binder, box or shelf inline,
 * so the tile that closes it steps Back off it; every replace write passes it through (`useReplaceParams`).
 */
interface PublicHistoryState {
  card?: true;
  profileOpen?: true;
}

type PublicBinder = NonNullable<FunctionReturnType<typeof api.publicCollection.binder>>;
type PublicWant = FunctionReturnType<typeof api.publicCollection.wantList>["page"][number];
type Listed = PublicCopy | PublicWant;

/**
 * Replaces the URL's search params, keeping the history entry's state: a page turn or a dropped card must not wipe the
 * `profileOpen` marker the profile's tile steps Back off (NEO-829).
 */
function useReplaceParams() {
  const location = useLocation();
  const [, setParams] = useSearchParams();
  return useCallback(
    (edit: (next: URLSearchParams) => void) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          edit(next);
          return next;
        },
        { replace: true, state: location.state },
      );
    },
    [setParams, location.state],
  );
}

function useUsername(): string {
  const { username = "" } = useParams<{ username: string }>();
  return USERNAME_RE.test(username) ? username : "";
}

/** How far the read has got. `lines` is what the reader counts: a line can hold several copies. */
function sleevingLine(done: number, count: { lines: number } | null): string {
  if (done === 0) return "Sleeving the cards…";
  const total = count ? ` of ${Math.max(count.lines, done).toLocaleString("en-US")}` : "";
  return `Sleeving ${done.toLocaleString("en-US")}${total} cards…`;
}

/** One card and what the visitor may know about this copy. */
function CardTile({ item, tags = true }: { item: Listed; tags?: boolean }) {
  const copy = "quantity" in item ? item : null;
  // NEO-361: a collector's own card (one NB doesn't have) shows too, marked unlisted.
  const card = item.card
    ? hydrateCatalogCard(item.card)
    : copy?.unlisted
      ? hydratePublicOwnCard(copy.key, copy.unlisted)
      : null;
  const lines = copy ? [grade(copy) ?? copy.condition, copy.quantity > 1 ? `×${copy.quantity}` : null].filter(Boolean) : [];
  // NEO-377: the collector's own photo of this copy, when they took one, in
  // place of the drawn card. Full size opens in a new tab.
  const photo = copy?.photos?.front ?? copy?.photos?.back;
  // NEO-381: with none of their own, the catalog card's stock photo, marked so it never passes for this copy.
  const stock = copy?.photos?.source === "catalog";
  const label = card ? cardLabel(card) : "this card";
  return (
    <li className="flex flex-col gap-1.5">
      {photo ? (
        <a
          href={photo.imageUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="relative block rounded-md focus-outline"
          aria-label={`${stock ? "Stock photo" : "Photo"} of ${label}, full size (opens a new tab)`}
        >
          <img
            src={photo.thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="aspect-[5/7] w-full rounded-md border border-rule bg-sheet object-contain"
          />
          {stock && <StockPhotoChip />}
        </a>
      ) : card ? (
        <CardFace model={card} size="fill" />
      ) : (
        <div className="aspect-[5/7] rounded-md border border-dashed border-rule" aria-hidden="true" />
      )}
      <p className="text-xs leading-snug text-ink-2">
        <span className="block font-medium text-ink">{card ? cardLabel(card) : "No longer in the catalog"}</span>
        {card?.own && <span className="block text-ink-3">Not in the NeonBinder catalog</span>}
        {photo && stock && <span className="block text-ink-3">Stock photo</span>}
        {lines.length > 0 && <span className="block">{lines.join(" · ")}</span>}
        {copy?.photos?.front && copy.photos.back && (
          <a
            href={copy.photos.back.imageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-fit rounded-sm text-neon-blue-text underline focus-outline"
          >
            See the back<span className="sr-only"> of {label} (opens a new tab)</span>
          </a>
        )}
        {/* NEO-367: the catalog card's Notes are NB's facts about the card, public
            by Jason's call. Never the copy's own notes, which this page never gets. */}
        {card?.notes && (
          <span className="mt-0.5 block line-clamp-3 whitespace-pre-line text-ink-3 [overflow-wrap:anywhere]">
            {card.notes}
          </span>
        )}
      </p>
      {copy && tags && (copy.upForTrade || copy.forSale) && (
        <p className="flex flex-wrap gap-1 text-xs font-semibold">
          {copy.upForTrade && <span className="rounded bg-raised px-1.5 py-0.5 text-neon-blue-text">Trade</span>}
          {copy.forSale && <span className="rounded bg-raised px-1.5 py-0.5 text-neon-green-text">Also for sale</span>}
        </p>
      )}
    </li>
  );
}

/** Stays focusable while the next page loads (aria-disabled), so focus is not dropped. */
function MoreButton({ status, loadMore }: { status: string; loadMore: (n: number) => void }) {
  if (status !== "CanLoadMore" && status !== "LoadingMore") return null;
  const loading = status === "LoadingMore";
  return (
    <div className="mt-6 flex flex-col items-center gap-2">
      <NeonButton
        type="button"
        variant="secondary"
        outline
        aria-disabled={loading}
        onClick={() => !loading && loadMore(PAGE_SIZE)}
        className="min-h-10"
      >
        Show more
      </NeonButton>
      <p role="status" className="text-sm text-ink-3">
        {loading ? "Loading more cards…" : ""}
      </p>
    </div>
  );
}

function countLine(count: { copies: number; lines: number } | null, noun: string): string | null {
  if (!count) return null;
  return `${count.copies.toLocaleString("en-US")} ${noun}${count.copies === 1 ? "" : "s"}`;
}

// ───────────────────────────────────────────────────────────────────────────
// A binder
// ───────────────────────────────────────────────────────────────────────────

/** A copy's pocket; null when there is no card to draw, and the binder skips it. */
function pocketOf(item: PublicCopy): PocketModel | null {
  const card = publicCard(item);
  if (!card) return null;
  return {
    content: { kind: "have", card, copies: [asCopy(item, card)] },
    ...(item.photos ? { photos: item.photos } : {}),
  };
}

const EMPTY_POCKET: PocketModel = { content: { kind: "empty" } };

/**
 * Pockets as the owner placed them, every page numbered as it is in the
 * binder. Every card in a binder sits in a pocket; one stored before that rule
 * (waiting on the backfill) shows after the last filled pocket, where the
 * backfill will put it. Nothing is ever dropped: a copy whose pocket is already
 * taken goes there too.
 */
function storedPages(results: readonly PublicCopy[]): PageModel[] {
  const bySlot = new Map<number, PocketModel>();
  const unplaced: PocketModel[] = [];
  let next = 0;
  for (const copy of results) {
    const pocket = pocketOf(copy);
    if (!pocket) continue;
    if (copy.slot === undefined || copy.slot < 0 || bySlot.has(copy.slot)) {
      unplaced.push(pocket);
      continue;
    }
    bySlot.set(copy.slot, pocket);
    if (copy.slot + 1 > next) next = copy.slot + 1;
  }
  for (const pocket of unplaced) bySlot.set(next++, pocket);
  const pages: PageModel[] = [];
  for (let p = 0; p * POCKETS_PER_PAGE < next; p++) {
    const pockets: PocketModel[] = [];
    for (let s = 0; s < POCKETS_PER_PAGE; s++) {
      pockets.push(bySlot.get(p * POCKETS_PER_PAGE + s) ?? EMPTY_POCKET);
    }
    pages.push({ section: null, pockets });
  }
  return pages;
}

/**
 * NEO-362 — a binder its owner keeps sorted: drawn in the same order the owner
 * sees (`sortedPages`). With empty slots shared, the cards it still needs sit
 * in their sleeves.
 */
function sortedPublicPages(
  results: readonly PublicCopy[],
  sort: "checklist" | "player" | "team",
  emptySlots: boolean,
  needs: readonly Card[],
): PageModel[] {
  const cards = new Map<string, Card>();
  const copies: Copy[] = [];
  const photos = new Map<string, CopyPhotos>();
  for (const item of results) {
    const card = publicCard(item);
    if (!card) continue;
    cards.set(card.id, card);
    copies.push(asCopy(item, card));
    if (item.photos) photos.set(item.key, item.photos);
  }
  return withPhotos(sortedPages({ copies, cards, sort, emptySlots, needs }), photos);
}

/** Each pocket's own copy's photos, by the copy's key. */
function withPhotos(pages: PageModel[], photos: ReadonlyMap<string, CopyPhotos>): PageModel[] {
  return pages.map((page) => ({
    ...page,
    pockets: page.pockets.map((pocket) => {
      const shot = pocket.content.kind === "have" ? photos.get(pocket.content.copies[0].id) : undefined;
      return shot ? { ...pocket, photos: shot } : pocket;
    }),
  }));
}

/**
 * NEO-829 — Up for Trade drawn as a binder: the owner's trade binder (`stackPages`), one copy per pocket in checklist
 * order. A copy that also sits in a box is a "box" copy, so its pocket says "for sale" and wears the sticker.
 */
function tradePages(results: readonly PublicCopy[]): PageModel[] {
  const cards = new Map<string, Card>();
  const copies: Copy[] = [];
  const photos = new Map<string, CopyPhotos>();
  for (const item of results) {
    const card = publicCard(item);
    if (!card) continue;
    cards.set(card.id, card);
    copies.push(asCopy(item, card, item.forSale ? "box" : "binder"));
    if (item.photos) photos.set(item.key, item.photos);
  }
  return withPhotos(stackPages(copies, cards), photos);
}

/** The first page a step shows. */
function firstPageOfStep(step: number, wide: boolean): number {
  return wide && step > 0 ? step * 2 - 1 : step;
}

/** The photos a step of the binder shows, front first, as the pocket picks them. */
function thumbsOfStep(pages: readonly PageModel[], step: number, wide: boolean): string[] {
  if (step < 0) return [];
  const first = firstPageOfStep(step, wide);
  const onStep = wide && step > 0 ? pages.slice(first, first + 2) : pages.slice(first, first + 1);
  return onStep.flatMap((page) =>
    page.pockets.flatMap(({ photos }) => {
      const url = (photos?.front ?? photos?.back)?.thumbUrl;
      return url ? [url] : [];
    }),
  );
}

/** Focus without a jump, then just enough scroll to see it. A scroll-behavior from CSS can't make it glide. */
function focusInView(target: HTMLElement) {
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", behavior: "instant" });
}

/**
 * `/u/:username/binders/:path`: the binder itself, read-only. Its place is in
 * the URL: `page` is the page you're on (replaced as you turn, so Back leaves
 * the binder rather than walking its pages; a refresh or a pasted link opens
 * there). `card` is the card popped out into its top loader (pushed, so Back
 * puts it down rather than leaving the page).
 */
export function PublicBinderPage() {
  const username = useUsername();
  const { path = "" } = useParams<{ path: string }>();
  const header = useQuery(api.publicCollection.binder, username ? { username, path } : "skip");
  if (!username) {
    return (
      <Shell username="" title={null}>
        <PublicNotFound />
      </Shell>
    );
  }
  if (header === undefined) {
    return (
      <Shell username={username}>
        <Loading progress={sleevingLine(0, null)} />
      </Shell>
    );
  }
  if (header === null) {
    return (
      <Shell username={username} title={null}>
        <PublicNotFound />
      </Shell>
    );
  }
  return (
    // Dark everywhere, portals included (`ForceDark` on the route, src/main.tsx):
    // the binder's light-mode rules read `<html data-theme>`.
    <Shell username={username} title={header.name} wide>
      <OpenBinder username={username} path={path} header={header} />
    </Shell>
  );
}

function OpenBinder({
  username,
  path,
  header,
  embedded = false,
}: {
  username: string;
  path: string;
  header: PublicBinder;
  embedded?: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.publicCollection.binderCopies,
    { username, path },
    { initialNumItems: PAGE_SIZE },
  );
  // Real page numbers need every card: keep reading until they are all in.
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [status, loadMore]);
  const layout = header.layout;
  const sort = layout?.sort;
  const sharesSlots = !!sort && !!layout?.emptySlots;
  const needs = useQuery(api.publicCollection.binderNeeds, sharesSlots ? { username, path } : "skip");
  const ready = status === "Exhausted" && (!sharesSlots || needs !== undefined);
  // A live update can move the reader off Exhausted (the owner adds a card, a
  // page splits). The last full read stays on screen until the next one is in,
  // so a page the visitor is on, and a card they have open, never drop to Loading.
  const latest = useMemo(() => (ready ? { copies: results, needs: needs?.needs ?? [] } : null), [ready, results, needs]);
  const [lastRead, setLastRead] = useState(latest);
  if (latest && latest !== lastRead) setLastRead(latest);
  const read = latest ?? lastRead;

  const pages = useMemo(() => {
    if (!read) return [];
    if (!sort) return storedPages(read.copies);
    const needCards = read.needs.map((n) => hydrateCatalogCard(n.card)).filter((c): c is Card => c !== null);
    return sortedPublicPages(read.copies, sort, sharesSlots, needCards);
  }, [read, sort, sharesSlots]);

  return (
    <VisitorBinder
      name={header.name}
      description={header.description}
      count={countLine(header.count, "card")}
      vinyl={header.label?.background ?? PLAIN_LABEL.background}
      copies={read?.copies ?? null}
      pages={pages}
      current={!!latest}
      progress={sleevingLine(results.length, header.count)}
      empty="This binder is empty for now."
      embedded={embedded}
      footer={!sort && layout?.emptySlots ? <StillNeeds username={username} path={path} embedded={embedded} /> : null}
    />
  );
}

/**
 * NEO-829 — Up for Trade drawn as a binder, since this is a visitor's view of the owner's trade pile: one copy per
 * pocket in checklist order (`tradePages`). It reads every page before it draws, like a binder, and keeps its last full
 * read on screen while the next one lands.
 */
function OpenTradeBinder({
  username,
  header,
  embedded = false,
}: {
  username: string;
  header: { count: { copies: number; lines: number } | null };
  embedded?: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(api.publicCollection.trade, { username }, { initialNumItems: PAGE_SIZE });
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [status, loadMore]);
  const latest = useMemo(() => (status === "Exhausted" ? results : null), [status, results]);
  const [lastRead, setLastRead] = useState(latest);
  if (latest && latest !== lastRead) setLastRead(latest);
  const read = latest ?? lastRead;
  const pages = useMemo(() => (read ? tradePages(read) : []), [read]);
  return (
    <VisitorBinder
      name="Up for Trade"
      description={null}
      count={countLine(header.count, "card")}
      vinyl={PLAIN_LABEL.background}
      copies={read}
      pages={pages}
      current={!!latest}
      progress={sleevingLine(results.length, header.count)}
      empty="Nothing up for trade right now."
      embedded={embedded}
      // Inline, the profile's own "Up for Trade" heading already names it.
      unnamed={embedded}
      saleTags
    />
  );
}

/**
 * The binder a visitor sees, whatever it was read from: its place is in the URL (`page`, `card`), focus goes back to the
 * pocket a card came out of, the inside cover says what it is. `embedded` is the profile's inline mount (NEO-829): the
 * name is an h3 under the profile's own h1, and PageUp / PageDown turn the pages only from inside the binder, since out
 * on the profile they scroll the page.
 */
function VisitorBinder({
  name,
  description,
  count,
  vinyl,
  copies,
  pages,
  current,
  progress,
  empty,
  embedded,
  unnamed = false,
  saleTags,
  footer,
}: {
  name: string;
  description?: string | null;
  count: string | null;
  vinyl: string;
  /** Every copy of the last full read; null until the first is in. */
  copies: readonly PublicCopy[] | null;
  pages: PageModel[];
  /** The read on screen is the newest one, so a card it lacks is gone, not still on its way. */
  current: boolean;
  progress: string;
  empty: string;
  embedded: boolean;
  /** No heading of its own: the section's heading above already says what this is (NEO-829). */
  unnamed?: boolean;
  saleTags?: boolean;
  footer?: ReactNode;
}) {
  // Each copy and the page it sits on, for the card in the URL.
  const copyPlaces = useMemo(() => {
    const places = new Map<string, number>();
    pages.forEach((page, p) => {
      for (const { content } of page.pockets) {
        if (content.kind === "have") places.set(content.copies[0].id, p);
      }
    });
    return places;
  }, [pages]);

  const wide = useMediaQuery(VISITOR_SPREAD);
  const swipes = useMediaQuery(SWIPES);
  const reducedMotion = useReducedMotion();
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const replaceParams = useReplaceParams();
  const openKey = params.get(CARD_PARAM);
  const opened = useMemo(() => {
    if (!openKey || !copyPlaces.has(openKey)) return null;
    const copy = copies?.find((c) => c.key === openKey);
    const card = copy ? publicCard(copy) : null;
    return copy && card ? { copy, card } : null;
  }, [openKey, copyPlaces, copies]);

  // The open card's own page, whatever else the link asks for: its pocket has
  // to be there to take focus back. Else the page in the URL, else the first.
  const asked = Number(params.get(PAGE_PARAM));
  const onPage = (openKey ? copyPlaces.get(openKey) : undefined) ?? (Number.isInteger(asked) && asked >= 1 ? asked - 1 : 0);
  const steps = stepCount(pages.length, wide);
  const at = Math.min(stepOfPage(onPage, wide), steps - 1);
  const turnTo = (step: number) => {
    const first = firstPageOfStep(Math.max(0, Math.min(step, steps - 1)), wide);
    replaceParams((next) => {
      if (first === 0) next.delete(PAGE_PARAM);
      else next.set(PAGE_PARAM, String(first + 1));
    });
  };
  // The steps either side, so a page turn lands on cards already in hand.
  useEffect(() => {
    for (const url of [...thumbsOfStep(pages, at - 1, wide), ...thumbsOfStep(pages, at + 1, wide)]) new Image().src = url;
  }, [pages, at, wide]);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // PageUp / PageDown from a pocket: the new page may have no pocket there, and
  // the button holding focus goes with the old one.
  const turnedFromInside = useRef(false);
  usePageTurnKeys(
    !!copies && !opened,
    rootRef,
    (delta) => {
      const to = at + delta;
      turnedFromInside.current = to >= 0 && to < steps && !!rootRef.current?.contains(document.activeElement);
      turnTo(to);
    },
    !embedded,
  );
  useEffect(() => {
    if (!turnedFromInside.current) return;
    turnedFromInside.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    const root = rootRef.current;
    const target =
      root?.querySelector<HTMLElement>("button.p2-sleeve") ??
      root?.querySelector<HTMLElement>('button[aria-keyshortcuts]:not([aria-disabled="true"])');
    if (target) focusInView(target);
  }, [at]);

  const openCard = (picked: Copy[]) => {
    const next = new URLSearchParams(params);
    next.set(CARD_PARAM, picked[0].id);
    void navigate({ search: next.toString() }, { state: { card: true } satisfies PublicHistoryState });
  };
  const pushed = (location.state as PublicHistoryState | null)?.card === true;
  const closeCard = () => {
    if (pushed) {
      void navigate(-1);
      return;
    }
    // A shared link or a refresh: nothing to step back to. Stay on the card's page.
    replaceParams((next) => {
      next.delete(CARD_PARAM);
      const first = firstPageOfStep(at, wide);
      if (first === 0) next.delete(PAGE_PARAM);
      else next.set(PAGE_PARAM, String(first + 1));
    });
  };
  // A card that isn't here (a stale link, or the owner just took it out): the
  // URL stops asking for it.
  useEffect(() => {
    if (!current || !openKey || opened) return;
    replaceParams((next) => next.delete(CARD_PARAM));
  }, [current, openKey, opened, replaceParams]);
  // However the card was put down (Escape, Back), focus returns to its pocket.
  // `Overlay` does this when it was opened by a press; a shared link has no
  // opener. With the pocket gone, the first card on the page, else the heading.
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    const key = opened?.copy.key ?? null;
    const closed = lastOpen.current;
    lastOpen.current = key;
    if (key || !closed) return;
    const root = rootRef.current;
    const target =
      root?.querySelector<HTMLElement>(`[data-copy-key="${CSS.escape(closed)}"]`) ??
      root?.querySelector<HTMLElement>("button.p2-sleeve") ??
      headingRef.current;
    if (target) focusInView(target);
  }, [opened]);

  const hasBinder = !!copies && pages.length > 0;
  const Heading = embedded ? "h3" : "h1";
  return (
    <>
      <div className={`mb-4 flex flex-wrap items-baseline gap-x-4 gap-y-1 ${embedded ? "justify-center text-center" : ""}`}>
        {!unnamed && (
          <Heading ref={headingRef} tabIndex={-1} className="text-2xl font-bold focus:outline-none">
            {name}
          </Heading>
        )}
        {hasBinder && (
          <p aria-live="polite" className="text-sm tabular-nums text-ink-2">
            {whereLabel(pages.length, wide, at)}
          </p>
        )}
      </div>
      {/* On a wide screen the inside cover says these, once it's there; a phone has no cover. */}
      {(!wide || !hasBinder) && (
        <div className={`mb-4 space-y-1 ${embedded ? "text-center" : ""}`}>
          {description && <p className="text-ink-2">{description}</p>}
          {/* One line on a short screen: every line here pushes the binder down. */}
          <p className="text-sm text-ink-3">
            {count && <span className="block [@media(max-height:480px)]:mr-3 [@media(max-height:480px)]:inline">{count}</span>}
            {hasBinder && (
              <span className="mt-1 block [@media(max-height:480px)]:mt-0 [@media(max-height:480px)]:inline">
                Tap a card to pop it out.{swipes && " Swipe to turn."}
              </span>
            )}
          </p>
        </div>
      )}
      {!copies ? (
        <Loading progress={progress} />
      ) : !hasBinder ? (
        <p className={`mt-6 text-ink-2 ${embedded ? "text-center" : ""}`}>{empty}</p>
      ) : (
        <div ref={rootRef} className="nb-visitor-desk">
          <BinderDesk
            readOnly
            pages={pages}
            wide={wide}
            at={at}
            onTurn={turnTo}
            vinyl={vinyl}
            cover={<PublicCover name={name} description={description} count={count} swipes={swipes} embedded={embedded} />}
            reducedMotion={reducedMotion}
            name={name}
            onOpenCopies={openCard}
            saleTags={saleTags}
          />
        </div>
      )}
      {footer}
      {opened && <PublicCardOverlay key={opened.copy.key} copy={opened.copy} card={opened.card} onClose={closeCard} />}
    </>
  );
}

/** The inside front cover, for a visitor: what the binder is, and how to use it. No owner's controls. */
function PublicCover({
  name,
  description,
  count,
  swipes,
  embedded,
}: {
  name: string;
  description?: string | null;
  count: string | null;
  swipes: boolean;
  embedded: boolean;
}) {
  // No height of its own (`h-0 min-h-full`), so a long description scrolls here
  // instead of stretching the binder past its pages. A tab stop only when it does.
  const [coverRef, scrolls] = useOverflows<HTMLDivElement>();
  return (
    <div
      ref={coverRef}
      role="group"
      aria-label={scrolls ? "About this binder" : undefined}
      tabIndex={scrolls ? 0 : undefined}
      className="flex h-0 min-h-full flex-col gap-3 overflow-y-auto text-sm text-ink-2 focus-outline"
    >
      {/* The page's h1 already says it, for a screen reader. */}
      <p aria-hidden="true" className="neon-header nb-glow-blue !text-[26px] leading-tight text-ink [overflow-wrap:anywhere]">
        {name}
      </p>
      {count && <p className="text-ink-3">{count}</p>}
      {description && <p className="whitespace-pre-line [overflow-wrap:anywhere]">{description}</p>}
      <p className="mt-auto text-xs text-ink-3">
        {swipes
          ? "Swipe to turn the pages. Tap a card to pop it out."
          : embedded
            ? "With focus in the binder, PageUp and PageDown turn the pages. Pick a card to pop it out."
            : "PageUp and PageDown turn the pages. Pick a card to pop it out."}
      </p>
    </div>
  );
}

/** NEO-362 — an empty slot the owner shares: a card this binder still needs. */
function NeedTile({ card }: { card: Card }) {
  return (
    <li className="flex flex-col gap-1.5">
      <div className="opacity-40">
        <CardFace model={card} size="fill" state="need" />
      </div>
      <p className="text-xs leading-snug text-ink-2">
        <span className="block font-medium text-ink-3">{cardLabel(card)}</span>
        <span className="block font-semibold text-neon-pink-text">Still needs</span>
      </p>
    </li>
  );
}

/** NEO-362 — an unsorted binder's shared empty slots: listed after its pages. */
function StillNeeds({ username, path, embedded = false }: { username: string; path: string; embedded?: boolean }) {
  const needs = useQuery(api.publicCollection.binderNeeds, { username, path });
  if (!needs || needs.needs.length === 0) return null;
  const cards = needs.needs.map((n) => hydrateCatalogCard(n.card)).filter((c): c is Card => c !== null);
  return (
    <section className="mt-8">
      {embedded ? (
        <h4 className="mb-2 text-lg font-bold">Still needs</h4>
      ) : (
        <h2 className="mb-2 text-lg font-bold">Still needs</h2>
      )}
      <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {cards.map((card) => (
          <NeedTile key={card.id} card={card} />
        ))}
      </ul>
    </section>
  );
}

// ───────────────────────────────────────────────────────────────────────────
// A box (NEO-804)
// ───────────────────────────────────────────────────────────────────────────

type PublicBox = NonNullable<FunctionReturnType<typeof api.publicCollection.box>>;

/**
 * `/u/:username/boxes/:path`: a box its owner switched public, read-only, for
 * a visitor who never signs in. No prices and no marketplace links (the server
 * never sends either). The card popped out into its top loader is in the URL
 * (`card`, pushed, so Back puts it down), like the binder's.
 */
export function PublicBoxPage() {
  const username = useUsername();
  const { path = "" } = useParams<{ path: string }>();
  const header = useQuery(api.publicCollection.box, username ? { username, path } : "skip");
  if (!username) {
    return (
      <Shell username="" title={null}>
        <PublicNotFound />
      </Shell>
    );
  }
  if (header === undefined) {
    return (
      <Shell username={username}>
        <Loading progress="Digging through the box…" />
      </Shell>
    );
  }
  if (header === null) {
    return (
      <Shell username={username} title={null}>
        <PublicNotFound />
      </Shell>
    );
  }
  return (
    <Shell username={username} title={header.name} wide>
      <OpenBox username={username} path={path} header={header} />
    </Shell>
  );
}

function OpenBox({
  username,
  path,
  header,
  embedded = false,
}: {
  username: string;
  path: string;
  header: PublicBox;
  /** The profile's inline mount (NEO-829): the name is an h3 under the profile's own h1. */
  embedded?: boolean;
}) {
  const sorted = header.sortBySet === true;
  // Big when the stored count says more than BIG_BOX_LINES lines; a box that crosses the line while it
  // is open is big at once and stays so until the page is opened again (NEO-815, D2).
  const [latched, setLatched] = useState(false);
  const countBig = !!header.count && header.count.lines > BIG_BOX_LINES;
  if (countBig && !latched) setLatched(true);
  const big = countBig || latched;

  // The owner's model (NEO-815): a box reads itself whole in pages of 200 lines, up to BIG_BOX_LINES. One line more
  // and it is a big box (`usePublicBigBox`), drawn as piles.
  const { results, status, loadMore } = usePaginatedQuery(
    api.publicCollection.boxCopies,
    big ? "skip" : { username, path },
    { initialNumItems: BOX_LINES_PAGE },
  );
  const lines = results.length;
  useEffect(() => {
    if (status === "CanLoadMore" && lines <= BIG_BOX_LINES) loadMore(Math.min(BOX_LINES_PAGE, BIG_BOX_LINES + 1 - lines));
  }, [status, lines, loadMore]);
  if (!big && lines > BIG_BOX_LINES) setLatched(true);
  const bigBox = usePublicBigBox({ username, path, enabled: big, sorted });
  const loading = big ? bigBox === undefined : status === "LoadingFirstPage";
  const [cards, copies] = useMemo(() => {
    const byId = new Map<string, Card>();
    const list: Copy[] = [];
    for (const item of results) {
      const line = boxLineOf(item);
      if (!line) continue;
      byId.set(line.card.id, line.card);
      list.push(line.copy);
    }
    return [byId as CardsById, list] as const;
  }, [results]);

  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const replaceParams = useReplaceParams();
  const openKey = params.get(CARD_PARAM);
  const ofId = params.get(OF_PARAM);
  // A big box's line may not be loaded: it is asked for by its card's catalog id and its key.
  const asked = useQuery(
    api.publicCollection.boxCopy,
    big && openKey && ofId ? { username, path, cardId: ofId, key: openKey } : "skip",
  );
  // The line a press opened, from the page that held it: no second trip to the server.
  const [held, setHeld] = useState<PublicCopy | null>(null);
  // A link to a line with no card id, which only its spread pile holds: the link is dropped, and this says why. It holds
  // the link's key, and goes when another card is opened (a different key) and when the next pile is spread.
  const [notInViewFor, setNotInViewFor] = useState<string | null>(null);
  const notInView = notInViewFor !== null;
  const spreadKey = bigBox?.window ? pileKeyOf(bigBox.window.pile) : null;
  const [spreadSeen, setSpreadSeen] = useState(spreadKey);
  if (spreadSeen !== spreadKey) {
    setSpreadSeen(spreadKey);
    if (spreadKey !== null && notInViewFor !== null) setNotInViewFor(null);
  }
  const opened = useMemo(() => {
    if (!openKey) return null;
    const copy = big ? (held?.key === openKey ? held : (asked ?? null)) : results.find((c) => c.key === openKey);
    const card = copy ? publicCard(copy) : null;
    return copy && card ? { copy, card } : null;
  }, [openKey, results, big, held, asked]);
  // Said once the first read is in and no line is held for the link (the effect below drops it).
  if (big && !loading && openKey && !opened && !ofId && notInViewFor !== openKey) setNotInViewFor(openKey);
  else if (notInViewFor !== null && openKey !== null && openKey !== notInViewFor) setNotInViewFor(null);

  // Stable between renders, so the tiles drawn (`VisitorCard` is memoised) are not drawn again by a page that lands.
  const openCard = useCallback(
    (card: Card, copy: Copy) => {
      const next = new URLSearchParams(params);
      next.set(CARD_PARAM, copy.id);
      if (big && !card.own) next.set(OF_PARAM, card.id);
      else next.delete(OF_PARAM);
      const raw = publicCopyOf(copy);
      if (big && raw) setHeld(raw);
      setNotInViewFor(null);
      void navigate({ search: next.toString() }, { state: { card: true } satisfies PublicHistoryState });
    },
    [params, navigate, big],
  );
  const pushed = (location.state as PublicHistoryState | null)?.card === true;
  const dropCard = useCallback(() => {
    replaceParams((next) => {
      next.delete(CARD_PARAM);
      next.delete(OF_PARAM);
    });
  }, [replaceParams]);
  const closeCard = () => {
    if (pushed) {
      void navigate(-1);
      return;
    }
    // A shared link or a refresh: nothing to step back to. Stay on the box.
    dropCard();
  };
  // A card that isn't here (a stale link, or the owner just took it out): the
  // URL stops asking for it, once the first page is in.
  useEffect(() => {
    if (loading || !openKey || opened) return;
    if (big) {
      // A line asked for by its catalog id is gone once the server says so; one with no id (a private card) is only
      // here while its pile is spread, so a link to it drops.
      if (ofId && asked === undefined) return;
      dropCard();
      return;
    }
    // A card past the first page may still be on its way: only a finished read can say it is gone.
    if (status !== "Exhausted") return;
    dropCard();
  }, [loading, status, openKey, ofId, opened, big, asked, dropCard]);

  // However the card was put down (Escape, Back), focus returns to its card.
  // `Overlay` does this when it was opened by a press; a shared link has no
  // opener. With the card gone, the heading.
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const crossing = useCrossingFocus({ big, built: bigBox?.sections.state === "built", rootRef, headingRef });
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    const key = opened?.copy.key ?? null;
    const closed = lastOpen.current;
    lastOpen.current = key;
    if (key || !closed) return;
    const target =
      rootRef.current?.querySelector<HTMLElement>(`[data-box-copy="${CSS.escape(closed)}"]`) ?? headingRef.current;
    if (target) focusInView(target);
  }, [opened]);

  const line = forSaleLine(header.count);
  const Heading = embedded ? "h3" : "h1";
  // One steady line from the first auto-loaded page to the last, not a flip on every page.
  const loadingMore = !big && (status === "LoadingMore" || status === "CanLoadMore");
  return (
    <>
      <div className={`mb-4 space-y-1 ${embedded ? "text-center" : ""}`}>
        <Heading ref={headingRef} tabIndex={-1} className="scroll-mb-[calc(var(--nb-tray-h,0px)+16px)] text-2xl font-bold focus:outline-none">
          {header.name}
        </Heading>
        {header.description && <p className="whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{header.description}</p>}
        {/* Inline, the tile above already says it: the count is a quiet line, not a second headline. */}
        {line && <p className={embedded ? "text-sm text-ink-3 tabular-nums" : "text-lg font-bold text-ink tabular-nums"}>{line}</p>}
      </div>
      {big && (
        <p role="status" className={notInView ? "mb-3 text-sm text-ink-3" : "sr-only"}>
          {notInView ? "That card isn't in view. Open its pile to find it." : ""}
        </p>
      )}
      {loading ? (
        <Loading progress="Digging through the box…" />
      ) : big && bigBox ? (
        <div ref={rootRef} className="contents" onFocus={crossing.onFocus} onBlur={crossing.onBlur}>
          <ReadOnlyBigBoxDesk
            box={{ id: path, name: header.name, count: header.count }}
            sorted={sorted}
            model={bigBox}
            found={null}
            onOpen={openCard}
          />
        </div>
      ) : copies.length === 0 ? (
        <p className={`mt-6 text-ink-2 ${embedded ? "text-center" : ""}`}>This box is empty for now.</p>
      ) : (
        <div ref={rootRef} className="contents" onFocus={crossing.onFocus} onBlur={crossing.onBlur}>
          <ReadOnlyBoxDesk
            box={header}
            copies={copies}
            cards={cards}
            truncated={false}
            loadingMore={loadingMore}
            onOpen={openCard}
            sorted={sorted}
          />
          <p role="status" className="mt-2 text-sm text-ink-3">
            {loadingMore ? "Loading more cards…" : ""}
          </p>
        </div>
      )}
      {opened && <PublicCardOverlay key={opened.copy.key} copy={opened.copy} card={opened.card} onClose={closeCard} />}
    </>
  );
}

// ───────────────────────────────────────────────────────────────────────────
// The shelves
// ───────────────────────────────────────────────────────────────────────────

type Shelf = "want" | "trade" | "forSale";

const SHELVES: Record<Shelf, { title: string; empty: string; noun: string }> = {
  want: { title: "Want List", empty: "Nothing on the Want List right now.", noun: "card" },
  trade: { title: "Up for Trade", empty: "Nothing up for trade right now.", noun: "card" },
  forSale: { title: "For sale", empty: "Nothing for sale right now.", noun: "card" },
};

function ShelfList({ shelf, username, embedded = false }: { shelf: Shelf; username: string; embedded?: boolean }) {
  const query =
    shelf === "want"
      ? api.publicCollection.wantList
      : shelf === "trade"
        ? api.publicCollection.trade
        : api.publicCollection.forSale;
  const { results, status, loadMore } = usePaginatedQuery(query, { username }, { initialNumItems: PAGE_SIZE });
  if (status === "LoadingFirstPage") return <Loading />;
  if (results.length === 0) return <p className={`mt-6 text-ink-2 ${embedded ? "text-center" : ""}`}>{SHELVES[shelf].empty}</p>;
  return (
    <>
      <ul
        className={
          embedded
            ? // Inline, a few cards sit centred under the count and a long list wraps: two to a row on a phone so each
              // caption has room, then a steady width.
              "mt-6 flex flex-wrap justify-center gap-3 [&>li]:w-[calc(50%-0.375rem)] sm:[&>li]:w-44"
            : "mt-6 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6"
        }
      >
        {(results as Listed[]).map((item) => (
          <CardTile key={item.key} item={item} tags={shelf === "trade"} />
        ))}
      </ul>
      <MoreButton status={status} loadMore={loadMore} />
    </>
  );
}

/** `/u/:username/want-list`, `/up-for-trade` and `/for-sale`. */
export function PublicShelfPage({ shelf }: { shelf: Shelf }) {
  const username = useUsername();
  const header = useQuery(api.publicCollection.shelf, username ? { username, shelf } : "skip");
  if (!username || header === null) {
    return (
      <Shell username={username} title={null}>
        <PublicNotFound />
      </Shell>
    );
  }
  if (header === undefined) {
    return (
      <Shell username={username}>
        <Loading />
      </Shell>
    );
  }
  // NEO-829: Up for Trade is a visitor's view of the owner's trade binder, so it draws as one.
  if (shelf === "trade") {
    return (
      <Shell username={username} title={SHELVES.trade.title} wide>
        <OpenTradeBinder username={username} header={header} />
      </Shell>
    );
  }
  const { title } = SHELVES[shelf];
  return (
    <Shell username={username} title={title}>
      <ShelfBody shelf={shelf} username={username} header={header} embedded={false} />
    </Shell>
  );
}

/** A grid shelf's heading, count and cards. `embedded` (NEO-829) drops the heading: the profile's section h2 names it. */
function ShelfBody({
  shelf,
  username,
  header,
  embedded,
}: {
  shelf: Shelf;
  username: string;
  header: { count: { copies: number; lines: number } | null };
  embedded: boolean;
}) {
  const { title, noun } = SHELVES[shelf];
  const line = countLine(header.count, noun);
  return (
    <>
      {/* Inline, the profile's own section heading already names the shelf. */}
      {!embedded && <h1 className="text-2xl font-bold">{title}</h1>}
      {line && <p className={`mt-1 text-sm text-ink-3 ${embedded ? "text-center" : ""}`}>{line}</p>}
      <ShelfList shelf={shelf} username={username} embedded={embedded} />
    </>
  );
}

export function PublicWantListPage() {
  return <PublicShelfPage shelf="want" />;
}
export function PublicTradePage() {
  return <PublicShelfPage shelf="trade" />;
}
export function PublicForSalePage() {
  return <PublicShelfPage shelf="forSale" />;
}

// ───────────────────────────────────────────────────────────────────────────
// Inline on the profile (NEO-829)
// ───────────────────────────────────────────────────────────────────────────

function EmbeddedBinder({ username, path }: { username: string; path: string }) {
  const header = useQuery(api.publicCollection.binder, { username, path });
  if (header === undefined) return <Loading progress={sleevingLine(0, null)} />;
  // Nothing for a binder that went private or away between the shelf and this read: the profile drops it next.
  if (header === null) return null;
  return <OpenBinder username={username} path={path} header={header} embedded />;
}

function EmbeddedBox({ username, path }: { username: string; path: string }) {
  const header = useQuery(api.publicCollection.box, { username, path });
  if (header === undefined) return <Loading progress="Digging through the box…" />;
  if (header === null) return null;
  return <OpenBox username={username} path={path} header={header} embedded />;
}

function EmbeddedShelf({ username, shelf }: { username: string; shelf: "trade" | "want" }) {
  const header = useQuery(api.publicCollection.shelf, { username, shelf });
  if (header === undefined) return <Loading />;
  if (header === null) return null;
  return shelf === "trade" ? (
    <OpenTradeBinder username={username} header={header} embedded />
  ) : (
    <ShelfBody shelf="want" username={username} header={header} embedded />
  );
}

/**
 * What the profile opens below a section's tile: a public binder or box, Up for Trade (a binder) or the Want List (a
 * grid), read-only, with no page frame (the profile is the page). The profile checks the item is on its shelves before
 * it mounts this; an item the server then answers `null` for draws nothing.
 */
export function ProfileOpenView({ username, open }: { username: string; open: ProfileOpen }) {
  switch (open.kind) {
    case "binder":
      return <EmbeddedBinder username={username} path={open.slug} />;
    case "box":
      return <EmbeddedBox username={username} path={open.slug} />;
    case "up-for-trade":
      return <EmbeddedShelf username={username} shelf="trade" />;
    case "want-list":
      return <EmbeddedShelf username={username} shelf="want" />;
  }
}
