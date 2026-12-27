import { ArrowPathIcon, ChevronDownIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { LiveLine } from "@/components/modules/RunLedger";
import { EBAY_SETTINGS_LINK } from "@/app/collection/final/inventory/listing/copy";
import { EBAY_PATH } from "@/lib/marketplace/listing-copy";
import { isCrewFixSyncReason, isReportableSyncReason } from "@/lib/collection/sync-report";
import type { CardId } from "@/app/collection/final/data/types";
import type { HeldBackCard, MoreHeldCard, SyncProblemSet, SyncStatusData } from "../fake-data";
import { MARKETPLACES } from "../dash-labels";
import { CardTitle, count, MarketBadge, sideHref, Thumb } from "./bits";
import { useCrew } from "./crew";
import { FixedByCrew, fixedOf, SyncActionHost, type FixedLatch } from "./CrewFixed";
import DemoReport from "./DemoReport";
import { heldOf, PanelLink, type HeldReason } from "./panelLink";
import ReportToCrew from "./ReportToCrew";
import { useOpen } from "./useOpen";

/**
 * NEO-464 review round 4 — the sync status, at the top of the dashboard
 * (Jason, 2026-11-10: "any sync errors that have not self corrected, ie only
 * show errors that have not had a successful sync of that card/set later.
 * Also show pending syncs there if there are any pending").
 *
 * Read from NB's own records of its syncs (`dashboard.syncAlerts`): each set
 * whose LATEST sync failed or held cards back, then the cards waiting for the
 * next sync, per marketplace. A set a later clean sync put right is not here.
 *
 * Held-back cards lead (Jason, 2026-11-11: "very important, probably more
 * important than other things within sync... each one should open the card
 * panel where they could fix it"): the sets holding cards back come first,
 * and within a set its cards come before the failure sentence. Each card,
 * with its reason, opens its card panel over the dashboard (`./panelLink`),
 * as stock for sale, where its price, photo or copy is fixed. The first `HELD_PREVIEW` show; "Show all N" opens
 * every card the read named (an in-view tweak, `useOpen`); cards past what
 * the read names open on Sync status. The link at the top opens Inventory's
 * Sync status tab. Nothing waiting and nothing wrong: no section (the caller
 * passes null).
 *
 * NEO-759 (Jason: errors "should be shown in pink and end up on the seller's
 * dashboard so they can escalate to an admin"; "Those [the ones a seller can
 * fix] should stay in the sync dashboard. The ones that are purely
 * informational should go away."): errors come first, in pink, with the
 * Report: a failed sync, and the cards only the crew can fix. The cards the
 * seller fixes stay under them, in yellow. Purely informational holds are not
 * here (`./syncHolds`). The sets with an error lead the list, in whatever order
 * the read named them. A pink tile the crew has to fix wears the "On our crew"
 * pill, so it is marked in words as well as in colour; a refused card (NEO-762,
 * Jason, 2026-12-09) is pink and reportable but is not the crew's to fix, so it
 * has no pill and no "Our crew has to fix these" lead, and keeps its Report
 * ("Refused cards drop the 'Our crew has to fix these' header and 'On our crew'
 * pill; the Report button stays so they can still ask the crew"). "Show all" says what it is doing in
 * a polite line (reading, shown, couldn't), and a read that fails offers a
 * retry in place: the Sync status tab no longer lists those cards, so there is
 * no link to send the seller to for them.
 */

/** Held-back cards a set shows before "Show all". */
export const HELD_PREVIEW = 6;

/**
 * An error: the last sync failed, or a card is held back that only the crew
 * can fix (`crewFix` names it even where the card itself was not hydrated).
 */
export function isErrorSet(set: Pick<SyncProblemSet, "failure" | "crewFix" | "reportable" | "cards">): boolean {
  return set.failure !== null || set.crewFix !== undefined || set.reportable !== undefined || set.cards.some(isErrorCard);
}

/**
 * The frame says how bad it is: a set with an error (a failed sync, or a card
 * only the crew can fix) is the danger rule; only cards held back (each one a
 * fix the collector can make) is the warning rule; only cards waiting for the
 * next sync is the plain rule.
 */
export function syncFrame(status: SyncStatusData): "danger" | "warn" | "plain" {
  if (status.problems.some(isErrorSet)) return "danger";
  if (status.problems.length > 0) return "warn";
  return "plain";
}

/** The sets with an error first, each group in the order the read named it. */
export function errorsFirst<S extends Pick<SyncProblemSet, "failure" | "crewFix" | "reportable" | "cards">>(sets: readonly S[]): S[] {
  return [...sets.filter(isErrorSet), ...sets.filter((set) => !isErrorSet(set))];
}

const FRAME_RULE = {
  danger: "border-notice-danger-rule",
  warn: "border-notice-warn-rule",
  plain: "border-rule",
} as const;

/** A link on its own line: a 44px target on a phone, its text height beside the heading on wider screens. */
const SYNC_LINK =
  "inline-flex min-h-11 items-center rounded-sm text-sm font-semibold text-neon-blue-text underline-offset-2 hover:underline focus-outline sm:min-h-0";

export default function SyncStatus({ status }: { status: SyncStatusData }) {
  const { pathname } = useLocation();
  const trouble = status.problems.length > 0;
  const crew = useCrew();
  const [latch] = useState<FixedLatch>(() => new Map());
  // One status line and one ?tab=sync redirect for every fixed set's Sync, however many there are.
  const anyFixed = status.problems.some((set) => fixedOf(crew, set, latch)?.awaiting === "syncToSee");
  return (
    <section
      aria-labelledby="cb-sync-heading"
      className={`shadow-offset min-w-0 rounded-2xl border bg-raised p-4 sm:p-5 ${FRAME_RULE[syncFrame(status)]}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="cb-sync-heading" tabIndex={-1} className="rounded-sm text-lg font-bold text-ink focus-outline">
          Sync status
        </h2>
        <Link to={sideHref(pathname, "inventory", { tab: "sync" })} className={SYNC_LINK}>
          Open Sync status
        </Link>
      </div>

      {anyFixed && (
        <Suspense fallback={null}>
          <SyncActionHost />
        </Suspense>
      )}
      {trouble && (
        <ul className="mt-4 flex flex-col gap-5">
          {errorsFirst(status.problems).map((set) => (
            <li key={set.id}>
              <ProblemSet set={set} pathname={pathname} latch={latch} />
            </li>
          ))}
        </ul>
      )}
      {status.more && <p className="mt-3 text-sm text-ink-3">More sets need a look on Sync status.</p>}

      {status.pending.length > 0 && (
        <ul className={`flex flex-col gap-2 ${trouble ? "mt-4 border-t border-rule pt-3" : "mt-3"}`}>
          {status.pending.map((p) => (
            <li key={p.marketplace} className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
              <ArrowPathIcon aria-hidden="true" className="size-4 shrink-0 text-neon-blue-text" />
              <MarketBadge marketplace={p.marketplace} />
              <span>{p.more ? `${p.cards}+ cards` : count(p.cards, "card")} waiting for the next sync.</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The line over a set's held-back cards. Who fixes them decides it: the
 * collector (each card's own fix), the crew (NEO-536: report it), or both.
 */
export function heldLead(
  set: Pick<SyncProblemSet, "heldBack" | "marketplace" | "crewFix">,
  /** The crew marked its report fixed: the line under the tiles says where it stands, so "On our crew" would be stale. */
  fixed = false,
): string {
  const lead = `${count(set.heldBack, "card")} held back from ${MARKETPLACES[set.marketplace].name}.`;
  const one = set.heldBack === 1;
  // The crew's cases end on a full stop: the action is the Report button under the tiles.
  if (set.crewFix === "all") return fixed ? lead : `${lead} Our crew has to fix ${one ? "this one" : "these"}, so give us a shout.`;
  if (set.crewFix === "some") return `${lead} Fix yours on the card. The rest are on us.`;
  // NEO-762 (Jason, 2026-12-09): the fix is not always on the card (eBay's settings), so the line says "what it says".
  return `${lead} ${one ? "Fix what it says and it goes up next sync:" : "Fix what each one says and it goes up next sync:"}`;
}

/** A held-back card that is an error, pink and reportable (NEO-536): its reason's code says so. A refused card is one (NEO-762). */
export function isErrorCard(card: Pick<HeldBackCard, "code">): boolean {
  return card.code !== undefined && isReportableSyncReason(card.code);
}

/** An error card only the crew can fix, so it wears "On our crew" (NEO-762: a refused card is not one). */
export function isCrewCard(card: Pick<HeldBackCard, "code">): boolean {
  return card.code !== undefined && isCrewFixSyncReason(card.code);
}

/**
 * A set's held-back cards in the order they show: the crew's errors first, the
 * collector's own fixes after them, each kind in the read's order.
 */
export function heldOrder<C extends Pick<HeldBackCard, "code">>(cards: readonly C[]): C[] {
  return [...cards.filter(isErrorCard), ...cards.filter((c) => !isErrorCard(c))];
}

/** A held-back card as a tile draws it: one the page hydrated has a picture, one read on "Show all" only its label. */
export interface HeldTile {
  id: CardId;
  card?: HeldBackCard["card"];
  title: string;
  reason: string;
  code?: HeldBackCard["code"];
  inEbaySettings?: true;
}

const tileOfCard = ({ card, reason, code, inEbaySettings }: HeldBackCard): HeldTile => ({
  id: card.id,
  card,
  title: card.title,
  reason,
  code,
  inEbaySettings,
});
/** NEO-973: one card can be held twice for different reasons, so a tile is told apart by what it says, not by its card. */
const tileKey = (t: HeldTile) => `${t.id} ${t.code} ${t.reason}`;

const tileOfMore = (m: MoreHeldCard): HeldTile => ({
  id: m.cardId as CardId,
  title: m.title,
  reason: m.reason,
  code: m.code,
  inEbaySettings: m.inEbaySettings,
});

/**
 * One held-back card as a tile: a link that opens its card panel with why it was held back
 * (`held=<platform>.<reason>`). The dashboard's Sync status and Inventory's Sync status tab both
 * draw it, so the reason line, the colour and the link are the same on both.
 */
export function HeldTileLink({
  t,
  marketplace,
  heldIds,
  heldList,
}: {
  t: HeldTile;
  marketplace: SyncProblemSet["marketplace"];
  /** The cards ↑ ↓ in the panel walk, in the order they show. */
  heldIds: readonly CardId[];
  /** Each of those cards' own reason. */
  heldList: ReadonlyMap<CardId, HeldReason>;
}) {
  const error = isErrorCard(t);
  const onCrew = isCrewCard(t);
  return (
    <li className="min-w-0">
      <PanelLink
        cardId={t.id}
        side="inventory"
        list={heldIds}
        held={heldOf(marketplace, t.code)}
        heldList={heldList}
        // An error is pink, a fix the collector makes is yellow; the tint stays under the pointer: the rule darkens and the title underlines.
        className={`group flex h-full min-w-0 items-start gap-2.5 rounded-md border p-2 focus-outline ${
          error
            ? "border-notice-danger-rule bg-notice-danger-bg hover:border-notice-danger-ink"
            : "border-notice-warn-rule bg-notice-warn-bg hover:border-notice-warn-ink"
        }`}
      >
        {t.card && <Thumb card={t.card} className="w-10" />}
        <span className="min-w-0 flex-1 text-xs leading-snug">
          {t.card ? (
            <CardTitle card={t.card} className="font-semibold text-ink underline-offset-2 group-hover:underline" />
          ) : (
            <span title={t.title} className="block min-w-0 break-words font-semibold text-ink underline-offset-2 group-hover:underline">
              {t.title}
            </span>
          )}
          <span className={`mt-1 block ${error ? "text-notice-danger-ink" : "text-notice-warn-ink"}`}>{t.reason}</span>
          {onCrew && (
            // Words, not only a colour (a pink tile the crew fixes always has them): the crew's blue, on the card's own ground, off the tint.
            <span className="mt-1.5 block">
              <span className="inline-flex items-center rounded-full border border-neon-blue/60 bg-raised px-2 py-0.5 font-semibold text-neon-blue-text">
                On our crew
              </span>
            </span>
          )}
        </span>
      </PanelLink>
    </li>
  );
}

/** What the polite line says about "Show all": the read going, the cards shown, the read failing. */
export function pullingLine(setLabel: string, market: string): string {
  return `Pulling every held-back card in ${setLabel} on ${market}…`;
}
export function showingLine(total: number, setLabel: string, market: string): string {
  return `Showing all ${total} held back in ${setLabel} on ${market}.`;
}
export function pullFailedLine(setLabel: string, market: string): string {
  return `Couldn't pull the full list for ${setLabel} on ${market}.`;
}

/** Where a set's "Show all" read stands: only a set that names fewer cards than it holds reads. */
type MoreRead = { status: "idle" | "loading" | "failed" } | { status: "done"; cards: MoreHeldCard[] };

function ProblemSet({ set, pathname, latch }: { set: SyncProblemSet; pathname: string; latch: FixedLatch }) {
  const crew = useCrew();
  const market = MARKETPLACES[set.marketplace].name;
  // A set whose report the crew marked fixed and that waits on a sync: no new Report, a Sync instead.
  const fixed = fixedOf(crew, set, latch);
  const headingId = `${set.id}-heading`;
  const [all, toggle] = useOpen(set.id);
  const [read, setRead] = useState<MoreRead>({ status: "idle" });
  const named = set.cards.map(tileOfCard);
  const namedKeys = new Set(named.map(tileKey));
  // "Show all" reads the set's own list once, for the cards the page did not name.
  const tiles =
    read.status === "done" ? [...named, ...read.cards.map(tileOfMore).filter((t) => !namedKeys.has(tileKey(t)))] : named;
  const cards = heldOrder(tiles);
  const unnamed = Math.max(0, set.heldBack - cards.length);
  const total = Math.max(cards.length, set.heldBack);
  const reads = set.loadAll !== undefined && unnamed > 0;
  const started = useRef(false);
  const { loadAll } = set;
  const load = useCallback(() => {
    if (!loadAll) return;
    setRead({ status: "loading" });
    loadAll().then(
      (more) => setRead({ status: "done", cards: more }),
      () => setRead({ status: "failed" }),
    );
  }, [loadAll]);
  useEffect(() => {
    // Open (a click, or a refreshed link that kept `?open=`) on a set that names fewer than it holds: read it, once. A failed read is retried by hand.
    if (!all || !reads || started.current) return;
    started.current = true;
    load();
  }, [all, reads, load]);
  // "Try again" goes as the read starts (the failed line unmounts), so focus moves to the set's "Show all", which stays.
  const showAll = useRef<HTMLButtonElement>(null);
  const retry = () => {
    load();
    showAll.current?.focus();
  };
  const shown = all ? cards : cards.slice(0, HELD_PREVIEW);
  const errorTiles = shown.filter(isErrorCard);
  const fixTiles = shown.filter((c) => !isErrorCard(c));
  const folded = total - Math.min(cards.length, HELD_PREVIEW);
  const canShowAll = cards.length > HELD_PREVIEW || reads || read.status !== "idle";
  const loading = all && read.status === "loading";
  const failed = all && read.status === "failed";
  // What "Show all" is doing, said once for a listener: the list opening in place makes no sound of its own.
  const live = !all
    ? ""
    : read.status === "loading"
      ? pullingLine(set.setLabel, market)
      : read.status === "failed"
        ? pullFailedLine(set.setLabel, market)
        : read.status === "done" || !reads
          ? showingLine(total, set.setLabel, market)
          : "";
  // ↑ ↓ in a held-back card's panel walk the set's held-back cards in the order they show, the folded ones too, each with its reason.
  const heldIds = [...new Set(cards.map((c) => c.id))];
  const heldList = new Map(
    cards.flatMap((c) => {
      const held = heldOf(set.marketplace, c.code);
      return held ? [[c.id, held] as const] : [];
    }),
  );
  const tile = (t: HeldTile) => (
    <HeldTileLink key={tileKey(t)} t={t} marketplace={set.marketplace} heldIds={heldIds} heldList={heldList} />
  );
  // Where the page has a crew, the real Report; the logged-out demo has none and draws one that sends nothing (`DemoReport`).
  const inEbaySettings = cards.some((c) => c.inEbaySettings);
  const needsReport = Boolean(set.crewFix || set.reportable || set.failure);
  const report = !needsReport ? null : !crew ? (
    <DemoReport setLabel={set.setLabel} marketplace={market} />
  ) : set.variantId ? (
    fixed ? (
      <FixedByCrew awaiting={fixed} set={set} variantId={set.variantId} />
    ) : (
      <ReportToCrew crew={crew} set={set} variantId={set.variantId} />
    )
  ) : null;
  return (
    <article aria-labelledby={headingId} className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <MarketBadge marketplace={set.marketplace} />
        <h3 id={headingId} tabIndex={-1} className="rounded-sm text-sm font-bold text-ink focus-outline">
          {set.setLabel}
          <span className="sr-only"> on {market}</span>
        </h3>
      </div>
      {/* Errors first: the failure, then the crew's cards, then the Report they share, then the fixes that are yours. */}
      {set.failure && (
        <p className="mt-2 flex items-start gap-2 rounded-md border border-notice-danger-rule bg-notice-danger-bg px-2 py-1.5 text-sm text-notice-danger-ink">
          <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{set.failure}</span>
        </p>
      )}
      {set.heldBack > 0 && <p className="mt-2 text-sm font-semibold text-ink">{heldLead(set, fixed !== null)}</p>}
      {errorTiles.length > 0 && (
        <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{errorTiles.map(tile)}</ul>
      )}
      {report}
      {inEbaySettings && (
        // NEO-762 (Jason: "include direct links to where the user can fix it"): the fix is in eBay's settings, not on the card, so one link per set, beside the Report and never inside a tile (a tile is already a link).
        <p className="mt-2">
          <Link to={EBAY_PATH} className={SYNC_LINK}>
            {EBAY_SETTINGS_LINK}
            <span className="sr-only"> for {set.setLabel}</span>
          </Link>
        </p>
      )}
      {fixTiles.length > 0 && <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{fixTiles.map(tile)}</ul>}
      {set.heldBack > 0 && canShowAll && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          {canShowAll && (
            <button
              ref={showAll}
              type="button"
              aria-expanded={all}
              aria-busy={loading}
              onClick={toggle}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-control px-3 text-sm text-ink-2 hover:border-neon-blue hover:text-ink focus-outline sm:min-h-9"
            >
              {loading ? (
                <ArrowPathIcon aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <ChevronDownIcon
                  aria-hidden="true"
                  className={`size-4 transition-transform motion-reduce:transition-none ${all ? "rotate-180" : ""}`}
                />
              )}
              {/* The words on it lead its name (WCAG 2.5.3): the count it adds is seen, the set it is in is read, last. */}
              {all ? "Show fewer" : `Show all ${total}`}
              {!all && (
                <span aria-hidden="true" className="text-ink-3">
                  {" "}
                  (+{folded})
                </span>
              )}
              <span className="sr-only">
                {" "}
                held back in {set.setLabel} on {market}
              </span>
            </button>
          )}
          {failed && (
            <>
              <span className="text-sm text-neon-pink-text">Couldn&apos;t pull the full list.</span>
              <button
                type="button"
                onClick={retry}
                className="inline-flex min-h-11 items-center rounded-md border border-control px-3 text-sm text-ink-2 hover:border-neon-blue hover:text-ink focus-outline sm:min-h-9"
              >
                Try again
                <span className="sr-only">
                  {" "}
                  to pull the held-back cards in {set.setLabel} on {market}
                </span>
              </button>
            </>
          )}
        </div>
      )}
      {set.heldBack > 0 && canShowAll && <LiveLine text={live} />}
    </article>
  );
}
