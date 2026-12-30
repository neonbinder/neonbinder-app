import { Children, createContext, useContext, type ReactNode } from "react";
import { Link } from "react-router";
import { TagIcon } from "@heroicons/react/24/outline";
import {
  intakeRunReadiness,
  listingReadiness,
  type IntakeRunReadiness,
  type ListingReadiness,
} from "@/convex/lib/listingReadiness";
import { useListingGate } from "../../data/store";
import type { ContainerId, VariantId } from "../../data/types";
import { ParamLink } from "../../mode";

/**
 * NEO-370 — the listing gate on the screens that add cards to a box (the
 * inventory checklist, photo intake). A collector set up for syncing puts
 * cards in a box that lists on marketplaces only once they carry a price
 * and a condition; the server refuses anything else (`convex/listingGate.ts`)
 * and these screens hold the add back first, with the reason beside it.
 * Everyone else sees no change.
 *
 * Also here: "See what's syncing", the link to Inventory → Sync status shown
 * after a Sync press or "Done adding photos", to a collector who syncs.
 */

export interface ListingLock extends ListingReadiness {
  /** The add is held: the gate applies and something is missing. */
  locked: boolean;
  /** The collector is set up for syncing at all; false while loading. */
  syncing: boolean;
}

const OPEN: ListingLock = { locked: false, syncing: false, ready: true, needsPrice: false, needsCondition: false };

/**
 * Whether adds of a copy like this into `homeId` are held, by the server's
 * rule (`lib/listingReadiness`): the collector's common price for `variantId`
 * when the home is one of their boxes (NEO-844: a price of the copy's own does
 * not clear it, so `ownPriceCents` is ignored there), and a condition when
 * they sync and the box lists. Nothing is held while the gate loads (the
 * server still refuses an add that would not list).
 */
export function useListingLock(input: {
  homeId: ContainerId | null;
  variantId: VariantId | null;
  condition: string | undefined;
  ownPriceCents?: number;
  graded?: boolean;
}): ListingLock {
  const gate = useListingGate(input.homeId, input.variantId);
  if (!gate) return OPEN;
  const readiness = listingReadiness({
    applies: gate.applies,
    commonPriceRequired: gate.commonPriceRequired,
    graded: input.graded,
    condition: input.condition,
    ownPriceCents: input.ownPriceCents,
    commonPriceCents: gate.commonPriceCents,
  });
  return { ...readiness, locked: !readiness.ready, syncing: gate.syncing };
}

export interface IntakeRunLock extends IntakeRunReadiness {
  /**
   * The listing hold: a condition is missing. A missing set is `needsSet`.
   * NEO-975: a missing common price (`needsPrice`) holds nothing; the screen
   * only offers it.
   */
  locked: boolean;
  /** The collector is set up for syncing at all; false while loading. */
  syncing: boolean;
  /** The gate has answered for this home and set. */
  loaded: boolean;
  /** The picked set holds no card to match against. The server refuses a run on it. */
  setHasNoCards: boolean;
}

/**
 * NEO-452 — the same answer for an Add cards run, by `intakeRunReadiness`. Unlike
 * `useListingLock`, which reads as open while the gate loads, this says `loaded`
 * and is never `ready` until then: Add cards sends photos by itself the moment it
 * is ready, so "not known yet" must not look like "nothing is missing".
 *
 * A set with no cards is never ready, and asks for nothing else: a price wouldn't
 * get those photos anywhere, so the next move is another set.
 *
 * NEO-975: no run waits on a common price. A single checklist with none says so
 * (`needsPrice`) for the note that sets it. NEO-939: a wide pick (`wide`, above
 * one checklist) has no one common price to offer, so it never says one is
 * missing. A condition is still asked for. As `createIntakeRun` does, a price
 * of 0 stands in for a wide pick's price.
 */
export function useIntakeRunLock(input: {
  homeId: ContainerId | null;
  variantId: VariantId | null;
  condition: string | undefined;
  ownPriceCents?: number;
  graded?: boolean;
  wide?: boolean;
}): IntakeRunLock {
  const wide = input.wide === true;
  const gate = useListingGate(input.homeId, input.variantId);
  const hasVariant = wide || input.variantId !== null;
  if (!gate) {
    return {
      ready: false,
      needsSet: !hasVariant,
      needsPrice: false,
      needsCondition: false,
      locked: false,
      syncing: false,
      loaded: false,
      setHasNoCards: false,
    };
  }
  if (gate.variantHasCards === false) {
    return {
      ready: false,
      needsSet: false,
      needsPrice: false,
      needsCondition: false,
      locked: false,
      syncing: gate.syncing,
      loaded: true,
      setHasNoCards: true,
    };
  }
  const readiness = intakeRunReadiness({
    applies: gate.applies,
    commonPriceRequired: wide ? false : gate.commonPriceRequired,
    graded: input.graded,
    condition: input.condition,
    ownPriceCents: wide ? 0 : input.ownPriceCents,
    commonPriceCents: gate.commonPriceCents,
    hasVariant,
  });
  return {
    ...readiness,
    locked: readiness.needsCondition,
    syncing: gate.syncing,
    loaded: true,
    setHasNoCards: false,
  };
}

/** The note's lead: what is missing, as a shout. */
function lead(missing: Pick<ListingReadiness, "needsPrice" | "needsCondition">): string {
  return `${gateNoteLabel(missing)}!`;
}

/** The note's name as a group, the lead without its shout ("Price tag first"). */
export function gateNoteLabel(missing: Pick<ListingReadiness, "needsPrice" | "needsCondition">): string {
  if (missing.needsPrice && missing.needsCondition) return "Price and condition first";
  return missing.needsPrice ? "Price tag first" : "Condition first";
}

/** Where a collector sets their default condition. */
export const SETTINGS_PATH = "/profile/settings";
const SETTINGS_WORDS = "Profile → Settings";

/**
 * NEO-844 — why the inventory checklist's counts are held when only the common
 * price is missing. A box takes a card only with its checklist's common price,
 * whether or not the collector syncs, so this line names no marketplace.
 */
export const NO_COMMON_PRICE_LINE = "Price tag first! Set a common price above before you stock this checklist.";

/**
 * Why the inventory checklist's counts are held, and where to fix it. A
 * marketplace is named only when the condition is what's missing: that rule is
 * about listing, and only a collector who syncs is held to it.
 */
export function checklistGateLine(homeName: string, missing: Pick<ListingReadiness, "needsPrice" | "needsCondition">): string {
  if (missing.needsPrice && !missing.needsCondition) return NO_COMMON_PRICE_LINE;
  if (missing.needsPrice) {
    return `${lead(missing)} Set a common price above, and since ${homeName} sells on your marketplaces, pick a default condition in ${SETTINGS_WORDS} before you stock it.`;
  }
  return `${lead(missing)} ${homeName} sells on your marketplaces, so pick a default condition in ${SETTINGS_WORDS} before you stock it.`;
}

/**
 * `checklistGateLine` with "Profile → Settings" as a real link there (the
 * same words, so the note reads exactly as the line).
 */
export function ChecklistGateText({
  homeName,
  missing,
}: {
  homeName: string;
  missing: Pick<ListingReadiness, "needsPrice" | "needsCondition">;
}) {
  const line = checklistGateLine(homeName, missing);
  const at = missing.needsCondition ? line.indexOf(SETTINGS_WORDS) : -1;
  if (at < 0) return <>{line}</>;
  return (
    <>
      {line.slice(0, at)}
      <Link
        to={SETTINGS_PATH}
        className="rounded-sm font-semibold underline underline-offset-2 focus-outline max-sm:inline-block max-sm:py-2"
      >
        {SETTINGS_WORDS}
      </Link>
      {line.slice(at + SETTINGS_WORDS.length)}
    </>
  );
}

/**
 * Photo intake's note. A missing condition holds it: while the run still takes
 * photos they go up once it's fixed. NEO-975: a missing common price holds
 * nothing, so its line gives both ways out, the common price (in the run bar's
 * Common Prices) or a price on each card. The condition is picked in
 * Defaults. A marketplace is named only for the condition, as in
 * `checklistGateLine`.
 */
export function intakeGateLine(
  homeName: string,
  setName: string | null,
  missing: Pick<ListingReadiness, "needsPrice" | "needsCondition">,
  { collecting = true }: { collecting?: boolean } = {},
): string {
  const then = collecting ? "and your photos go up." : "before you save these cards.";
  const set = setName ?? "This set";
  if (missing.needsPrice && !missing.needsCondition) {
    return `${lead(missing)} ${set} has no common price yet. Set one, or price each card as you go.`;
  }
  if (missing.needsPrice) {
    return `${lead(missing)} ${set} has no common price yet, and ${homeName} sells on your marketplaces. Pick a condition in Defaults ${then} Set a common price in Common Prices, or price each card as you go.`;
  }
  return `${lead(missing)} ${homeName} sells on your marketplaces. Pick one in Defaults ${then}`;
}

/** NEO-975 — the one line for a bulk save's cards with no price and no common price to fall back on. */
export function unpricedCardsLine(count: number): string {
  return count === 1
    ? "1 card needs a price first. Set a common price, or price that card."
    : `${count} cards need a price first. Set a common price, or price each one.`;
}

/** The id of the enclosing `ListingGateNote`'s words, or null outside one. */
const InGateNote = createContext<string | null>(null);
/**
 * The enclosing `ListingGateNote`'s id, or null outside one. Inside, the note's
 * own words already say what is missing, so its fix need not; and the fix points
 * at them with `aria-describedby`, so the reason is read with the control.
 */
export const useGateNoteId = () => useContext(InGateNote);

/**
 * The held add's reason, near the control it concerns (that control points
 * here with `aria-describedby`). Text, with a tag icon for the eye only. The
 * sentence has the whole width; `children` is the fix when it sits right here
 * (the common price choices, a button that opens the field), on a row of its
 * own beneath.
 */
export function ListingGateNote({
  id,
  line,
  children,
  label = "Price tag first",
}: {
  id: string;
  line: ReactNode;
  children?: ReactNode;
  /** The note as a named group: two notes (or a note and a checklist) never carry identically named buttons unnamed. */
  label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 text-sm text-notice-warn-ink">
      <p id={id} className="m-0 flex min-w-0 items-start gap-2">
        <TagIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="min-w-0">{line}</span>
      </p>
      {Children.toArray(children).length > 0 && (
        <InGateNote.Provider value={id}>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">{children}</div>
        </InGateNote.Provider>
      )}
    </div>
  );
}

/** The words of the link to Inventory → Sync status. */
export const SYNC_STATUS_LINK = "See what's syncing";

/** Set by a plain click on "See what's syncing"; Sync status takes it once to move focus to its heading. */
let arrivingAtSyncStatus = false;

/** True once after a click on "See what's syncing" (the link's own view moves focus then). */
export function takeSyncStatusArrival(): boolean {
  const was = arrivingAtSyncStatus;
  arrivingAtSyncStatus = false;
  return was;
}

/**
 * "See what's syncing": Inventory → Sync status (`?tab=sync`), a pushed
 * view, so Back comes straight back here. The link it was unmounts on the
 * way, so Sync status puts the keyboard on its first heading
 * (`takeSyncStatusArrival`).
 */
export function SyncStatusLink({ className = "" }: { className?: string }) {
  return (
    <ParamLink
      search={{ tab: "sync" }}
      onClick={(e) => {
        if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) arrivingAtSyncStatus = true;
      }}
      className={`rounded-sm text-sm font-medium text-neon-yellow-text underline underline-offset-2 focus-outline sm:py-0.5 ${className}`}
    >
      {SYNC_STATUS_LINK}
    </ParamLink>
  );
}
