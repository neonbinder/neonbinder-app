import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { ArchiveBoxIcon, BookOpenIcon, ExclamationTriangleIcon, PlusIcon, StarIcon as StarSolid } from "@heroicons/react/20/solid";
import { StarIcon as StarOutline } from "@heroicons/react/24/outline";
import MarketplaceChips, { MARKETPLACE_SITES, type MarketplaceChipState } from "@/components/modules/MarketplaceChips";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { cardTypeLongForm, CARD_TYPE_CHIP_TOKENS } from "@/convex/lib/cardAttributes";
import { COPY_PHOTO_ACCEPT } from "@/lib/collection/copy-photo-resize";
import { MAX_PRICE_CENTS } from "@/lib/collection/price-cap";
import { titleAddOnView } from "@/lib/collection/title-add-on";
import { MAX_LISTING_LABEL_CHARS } from "@/convex/lib/copyListingTitle";
import { isDistinctCopy, stackedDetailOf } from "@/convex/lib/distinctCopies";
import CardFace from "../prototypes/_shared/CardFace";
import CopyDetailsForm, { type FormHome } from "../prototypes/_shared/CopyDetailsForm";
import { FOCUS, LABEL, QUIET_BUTTON, SELECT, shortDate, useLiverySurface } from "../prototypes/p1/ui";
import { FeatureBadges, TradeBadge } from "./CardRows";
import { useScopedName } from "./catalog/home";
import { useCollectionMode } from "./mode";
import { LoadingNote, SkeletonBars } from "./catalog/Skeleton";
import { printRunLabel, setLabel, shortCardName, teamTextColor, variantLabel } from "./data/labels";
import {
  emptyCopyDetails,
  bindersOf,
  homesOf,
  homesOnSide,
  isWantedIn,
  systemContainer,
  useCapabilities,
  useCardListedOn,
  useCollectionActions,
  useCommonPrices,
  useContainers,
  useCardStuckListings,
  useCopiesOf,
  useCopyPhotos,
  useCopyTitleFacts,
  useHeldCopy,
  useDefaultCondition,
  useListing,
  usePhotosOf,
  useScope,
  useSide,
  useWants,
  wantOf,
  wantToggle,
  writeErrorMessage,
} from "./data/store";
import type {
  Card,
  CardListedOnView,
  Container,
  ContainerId,
  Copy,
  CopyDetails,
  CopyId,
  ListingPlatform,
  ListingProblemReason,
  MoveResult,
  PhotoSide,
} from "./data/types";
import CommonPriceHold from "./inventory/CommonPriceHold";
import SeenPriceButtons, { PriceCaveat, seenPrices, useSalesSeen, useSelectAfterFill } from "./inventory/SalesSeen";
import { heldBackNotice } from "./inventory/listing/copy";
// NEO-569: the dashboard's Report, under a notice whose fix is the crew's.
// Both are pure of the dashboard screen: a context and one form.
import { useCrew } from "@/app/dashboard/screen/crew";
import ReportToCrew from "@/app/dashboard/screen/ReportToCrew";
import { isReportableSyncReason } from "@/lib/collection/sync-report";
import { binderText, lineNames, lineSummary, lineWhat, type NamedBinder } from "./lineItems";
import { isOptimisticId, useLineKeys } from "./lineKeys";
import OwnCardNote from "./OwnCardNote";
import ReleaseMyslabsHold from "./ReleaseMyslabsHold";
import StuckListingNotices from "./StuckListingNotice";
import CopyPhotosField, { HeldPhotosField, LineThumb, PHOTO_SIDES, type HeldPhotos } from "./CopyPhotosField";
import { usePageApi } from "./pageApi";
import { parsePrice } from "./inventory/CommonPrice";
import PrintPriceStickers from "./stickers/PrintPriceStickers";
import StickerCaptionField from "./stickers/StickerCaptionField";
import { stickerCaption as stickerCaptionOf, type StickerCopy } from "./stickers/stickerPlan";

/** What the shared copy form edits (the prototypes' copy shape). */
type FormValue = ComponentProps<typeof CopyDetailsForm>["value"];

/** A copy's details as the form holds them. The prototypes' binder ticks and sale fields stay empty. */
function toForm(d: CopyDetails): FormValue {
  return {
    quantity: d.quantity,
    ...(d.condition ? { condition: d.condition } : {}),
    ...(d.graded ? { graded: d.graded } : {}),
    ...(d.serialNumber ? { serialNumber: d.serialNumber } : {}),
    ...(d.costBasis !== undefined ? { costBasis: d.costBasis } : {}),
    ...(d.minPrice !== undefined ? { minPrice: d.minPrice } : {}),
    acquiredAt: d.acquiredAt,
    ...(d.location ? { location: d.location } : {}),
    notes: d.notes,
    ...(d.listingLabel ? { listingLabel: d.listingLabel } : {}),
    binderIds: [],
    forSale: false,
  };
}

/**
 * A new copy's blank form. The condition is left out: the form shows and
 * saves the collector's default (`defaultCondition`), which may still be
 * loading when the drawer opens (NEO-380).
 */
function blankForm(): FormValue {
  return toForm({ ...emptyCopyDetails(), condition: undefined });
}

/**
 * The form's value as the store takes it: never a home (that is `moveCopy`),
 * never the prototypes' ask price. NEO-378: the minimum price only when the
 * copy is for sale (`forSale`), so a floor typed before switching the add
 * form to a binder never rides along.
 */
function fromForm(v: FormValue, forSale: boolean): CopyDetails {
  return {
    quantity: v.quantity,
    condition: v.condition,
    graded: v.graded,
    serialNumber: v.serialNumber,
    costBasis: v.costBasis,
    ...(forSale && v.minPrice !== undefined ? { minPrice: v.minPrice } : {}),
    acquiredAt: v.acquiredAt,
    location: v.location,
    notes: v.notes,
    listingLabel: v.listingLabel,
  };
}

/**
 * The drawer's headline count, split on the hard line: "2 in binders · 3 for
 * sale", or just the part that applies ("2 in binders", "3 for sale").
 */
function ownedText(kept: number, forSale: number): string {
  const parts = [
    kept > 0 ? `${kept.toLocaleString("en-US")} in binders` : null,
    forSale > 0 ? `${forSale.toLocaleString("en-US")} for sale` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

/**
 * NEO-378 — a for-sale line's price: its own ("$0.50"), else the variant's
 * common price ("$0.25, common"). Nothing for a binder line. The stored field
 * is a floor (`minPriceCents`), but the collector only ever sees "price".
 */
export function priceText(copy: Copy, commonPrice: number | null | undefined): string | null {
  if (copy.homeKind !== "box") return null;
  if (copy.minPrice !== undefined) return `$${copy.minPrice.toFixed(2)}`;
  return typeof commonPrice === "number" ? `$${commonPrice.toFixed(2)}, common` : null;
}

/** The sides that failed, in words: "front", or "front and back". */
const sidesSaid = (sides: readonly PhotoSide[]) => sides.join(" and ");
const photosWord = (sides: readonly PhotoSide[]) => `photo${sides.length > 1 ? "s" : ""}`;

/** What a new line's photo field says when a photo that came with the add didn't save. */
function failedPhotoMessage(failed: readonly { side: PhotoSide; message: string }[]): string {
  const sides = failed.map((f) => f.side);
  const reasons = [...new Set(failed.map((f) => f.message))].join(" ");
  const again = sides.length > 1 ? "Add them again here." : "Add it again here.";
  return `Your copy is in, but the ${sidesSaid(sides)} ${photosWord(sides)} didn't save. ${reasons} ${again}`;
}

/** The homes as "Where it lives" and "Move to" offer them. */
function formHomes(homes: readonly Container[]): FormHome[] {
  return homes.map((h) => ({ id: h.id, name: h.name, kind: h.kind }));
}


/**
 * Everything about one card: the card, its facts, every line item you own
 * (each editable in place, movable to another binder or box, and removable,
 * each with Undo), and an "Add a copy" form so grade, cost and where it lives
 * go in at the moment of adding. The acquired date starts at today.
 *
 * NEO-359: a copy lives in ONE home. "Where it lives" picks it on an add;
 * an existing line changes home only through its Move control (`moveCopy`,
 * which can move part of a stack), never through Edit (`updateCopy` keeps
 * the home). A copy in a box is for sale; Up for trade is a flag and the
 * card stays where it lives.
 *
 * NEO-364: the drawer is the one place the two sides meet. "Your copies"
 * lists every line, binder and box, with Sell / Take off sale to cross. The
 * add form offers the page side's homes only (`useSide`): binders on the
 * collection (the opener's binder, else the page's scope, else Main), boxes
 * on the inventory (the opener's box, the target box, else Unsorted).
 *
 * The add form waits behind an Add button under the list once the card has
 * a copy: it opens on that button (or on an "add" open), and Cancel or a
 * successful add folds it away again, the keyboard back on Add. With no copy yet there is nothing to
 * list, so the form shows, and Cancel there closes the drawer as before.
 *
 * NEO-431: the add form holds photos too (capability `copyPhotos`), with nothing
 * uploaded until Add. An add with photos starts its own line and never stacks.
 * If the copy saves and a photo doesn't, the copy stays: its Edit form opens with
 * the failure in its photo field, for another try there.
 *
 * The keyboard is never dropped: Edit puts it in the copy's form, and Save
 * copy or Cancel brings it back to that copy's Edit button (Remove's and
 * Move's parking are `CopyList`'s).
 */
/**
 * NEO-464 — why a card was held back from a sync, when the dashboard's Sync
 * status opened its panel: the panel says it above "Your copies" and, for a
 * missing price or photo, opens the for-sale copy's Edit form on that field.
 */
export interface HeldBack {
  platform: ListingPlatform;
  reason: ListingProblemReason;
}

/** The field in a copy's Edit form that fixes a held-back reason, when one does. */
function heldFix(held: HeldBack | undefined, photos: boolean): "price" | "front" | "title" | null {
  if (held?.reason === "noPrice") return "price";
  if (held?.reason === "noPhoto" && photos) return "front";
  if (held?.reason === "sharedTitle") return "title";
  return null;
}

/**
 * NEO-979 — the for-sale copy a shared title is fixed on: the one the server
 * held (`heldId`), while it is still in a box. With none named: the older copy keeps the title, so the
 * newest one that lists by itself and has no words of its own, else the newest
 * that lists by itself. `copies` are oldest first.
 */
function titleHeldCopy(
  copies: readonly Copy[],
  distinct: (copy: Copy) => boolean,
  heldId: CopyId | null,
): Copy | undefined {
  const named = heldId === null ? undefined : copies.find((c) => c.id === heldId && c.homeKind === "box");
  if (named) return named;
  const mine = copies.filter((c) => c.homeKind === "box" && distinct(c)).reverse();
  return mine.find((c) => !c.listingLabel) ?? mine[0];
}

/**
 * NEO-973 — the for-sale copy a missing photo or price is fixed on: the one the server held
 * (`heldId`), while it is in a box and still lacks it; else a copy in a box that does, one
 * listing with others first (a copy that lists by itself is named when it is held). With
 * none lacking, the named one, else the first in a box. `copies` are oldest first.
 */
function lackingCopy(
  copies: readonly Copy[],
  lacks: (copy: Copy) => boolean,
  distinct: (copy: Copy) => boolean,
  heldId: CopyId | null,
): Copy | undefined {
  const boxed = copies.filter((c) => c.homeKind === "box");
  const named = boxed.find((c) => c.id === heldId);
  if (named && lacks(named)) return named;
  const without = boxed.filter(lacks);
  return without.find((c) => !distinct(c)) ?? without[0] ?? named ?? boxed[0];
}

export default function CardDetail({
  card,
  onCancelAdd,
  mode = "view",
  focusCopyId,
  editCopyId,
  editExact,
  addBinderId,
  held,
  onChangeVersion,
  arriveCopyId,
  onArrived,
}: {
  card: Card;
  /** Escape / Cancel in the add form. */
  onCancelAdd: () => void;
  /** "add" scrolls to the Add a copy form and puts the caret in it. */
  mode?: "view" | "add";
  /** Ring this line item in "Your copies". */
  focusCopyId?: CopyId;
  /**
   * NEO-377: open this line's Edit form (photos and all) once the copies
   * load, when it is the card's one line. With more, the list opens closed
   * and the collector picks.
   */
  editCopyId?: CopyId;
  /**
   * NEO-844: open `editCopyId`'s form whatever else the card holds (a graded
   * chip on an inventory row names its own copy), not only when it is the one line.
   */
  editExact?: boolean;
  /** The home the add form picks instead of the page's scope (the hunt tray's open binder). */
  addBinderId?: string;
  /** NEO-464: why this card was held back from a sync (the dashboard's Sync status opened it). */
  held?: HeldBack;
  /** NEO-946 — see `CopyList`. */
  onChangeVersion?: (copy: Copy, line: string) => void;
  arriveCopyId?: CopyId;
  onArrived?: () => void;
}) {
  const api = usePageApi();
  // NEO-569 — the crew is there only on the signed-in dashboard (the panel
  // over Sync status); everywhere else this is null and no Report shows.
  const crew = useCrew();
  const writes = useCollectionActions();
  const capabilities = useCapabilities();
  const containers = useContainers();
  const scope = useScope();
  const scopedName = useScopedName();
  const allWants = useWants();
  const copies = useCopiesOf(card.id);
  const lines = copies ?? [];
  const owned = lines.reduce((n, c) => n + c.quantity, 0);
  // The hard line (NEO-364): what you keep (binders) and what's for sale
  // (boxes) are counted apart, never as one pile.
  const forSale = lines.reduce((n, c) => n + (c.homeKind === "box" ? c.quantity : 0), 0);
  const kept = owned - forSale;
  const team = card.teams[0];
  const panel = useLiverySurface("raised");
  const run = printRunLabel(card);
  const name = shortCardName(card);
  const side = useSide();
  const homes = capabilities.binders ? homesOf(containers) : [];
  const names = lineNames(lines, containers);
  const wants = capabilities.wants ? allWants : undefined;
  const wanted = capabilities.wants && isWantedIn(wants, card.id, scope);
  const want = wantOf(wants, card.id);
  // NEO-378 — the variant's common price: what a for-sale copy with no floor of its own sells at.
  const commonPrices = useCommonPrices(card.own ? null : [card.variant.id]);
  const commonPrice = card.own ? null : commonPrices === undefined ? undefined : (commonPrices[card.variant.id] ?? null);

  // "Where it lives" on an add offers the page side's homes, never a mix:
  // binders on the collection, boxes (Unsorted first) on the inventory.
  const addKinds = !capabilities.binders
    ? []
    : capabilities.inventory
      ? homesOnSide(containers, side)
      : bindersOf(containers);
  const onInventory = capabilities.inventory && side === "inventory";
  // NEO-793 (Jason, 2026-12-10: "Only on the Inventory screen we should show on
  // this slide out panel exactly what sites a card is listed on"): the Inventory
  // page's own surface (the dashboard's panel opens on the inventory side with
  // no surface) and a store that lists. Nothing renders while the read loads.
  const onInventorySurface = useCollectionMode().surface === "inventory";
  const listsHere = useListing() !== undefined;
  const listedOn = useCardListedOn(onInventorySurface && listsHere ? card.id : null);
  // NEO-982 — a marketplace refused to take this card down (or lower it): said on every surface.
  const stuck = useCardStuckListings(card.own ? null : card.id);
  // Where an add lands unless the collector picks otherwise: the opener's
  // home (on this side), else the collection's scope, else the side's
  // catch-all (Main, or Unsorted).
  const isAddId = (id: string | undefined) => !!id && addKinds.some((h) => h.id === id);
  const defaultHome = isAddId(addBinderId)
    ? addBinderId
    : !onInventory && scope !== "all" && isAddId(scope)
      ? scope
      : systemContainer(containers, onInventory ? "unsorted" : "main")?.id;
  const defaultCondition = useDefaultCondition();
  const [draft, setDraft] = useState<FormValue>(blankForm);
  const [draftHome, setDraftHome] = useState<ContainerId | undefined>(undefined);
  const [draftTrade, setDraftTrade] = useState(false);
  const addHome = draftHome ?? defaultHome;
  /** NEO-431 — the add form's photos, waiting for Add. */
  const photosExt = useCopyPhotos();
  const [heldPhotos, setHeldPhotos] = useState<HeldPhotos>({});
  /**
   * NEO-774: "Not on MySlabs? List it" went through. The release takes `held`
   * off the URL (so Back and a reload don't bring the line back), which would
   * unmount the line that says "Queued"; this keeps it up. The panel is keyed
   * by card, so it never carries to another.
   */
  const [queuedMyslabs, setQueuedMyslabs] = useState(false);
  /**
   * NEO-466: a photo starts resizing the moment it is held, so the Add press
   * finds it ready. A photo replaced or dropped first is never used: `addPhoto`
   * reads the resize by the file it is given (`preparePhoto`).
   */
  const holdPhotos = (files: HeldPhotos) => {
    for (const side of PHOTO_SIDES) {
      const file = files[side];
      if (file) photosExt?.preparePhoto?.(file);
    }
    setHeldPhotos(files);
  };
  /** Bumped when the draft resets, to clear the photo box's status line with its photos. */
  const [draftRound, setDraftRound] = useState(0);
  /** NEO-979 — an add is on its way: its optimistic line must not read as another copy with the draft's title. */
  const [addInFlight, setAddInFlight] = useState(false);
  /** An add's photos are uploading: Add says so and takes no second press. */
  const [addingPhotos, setAddingPhotos] = useState(false);
  /**
   * The new line a photo failed on. `autoOpen`: `CopyList` opens its Edit form as
   * soon as the line is in the list; false when another line's form was in use as
   * the add finished, since opening this one would throw that draft away. `opened`
   * once its form has been opened, by either route: the failure shows in it once.
   */
  const [failedAdd, setFailedAdd] = useState<{
    copyId: CopyId;
    side: PhotoSide;
    message: string;
    autoOpen: boolean;
    opened: boolean;
  } | null>(null);
  /** The line whose form is open, by its line key (`CopyList`), so it lives through the store's id swap. */
  const [editing, setEditing] = useState<{
    key: string;
    value: FormValue;
    trade: boolean;
    /** NEO-979 — "Title add-on" has been in this form, so it stays. */
    titleShown?: boolean;
  } | null>(null);
  /** `editing` as of now, for an upload that finishes long after the Add press that started it. */
  const editingNow = useRef(editing);
  useEffect(() => {
    editingNow.current = editing;
  }, [editing]);

  /** The add form, open by the Add button or an "add" open; always shown while there is no copy to list. */
  const [adding, setAdding] = useState(mode === "add");
  const showAdd = adding || (copies !== undefined && lines.length === 0);
  const addRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  /** Where the keyboard goes when the add form opens or folds: into its first field, or back to Add. */
  const [addFocus, setAddFocus] = useState<"form" | "button" | null>(null);
  useEffect(() => {
    if (!addFocus) return;
    const frame = requestAnimationFrame(() => {
      const target =
        addFocus === "form" ? addRef.current?.querySelector<HTMLInputElement>("input") : addButtonRef.current;
      // Not drawn yet (a first copy still on its way in): try again when it is.
      if (!target) return;
      target.focus();
      // Only this move: a newer one asked for meanwhile still runs.
      setAddFocus((current) => (current === addFocus ? null : current));
    });
    return () => cancelAnimationFrame(frame);
  }, [addFocus, showAdd]);
  const rootRef = useRef<HTMLDivElement>(null);
  /**
   * Where the keyboard goes once the copy's form closes or opens: back to its
   * Edit button, or into the form's first field. By line key, like `editing`:
   * a save that waited for the line's real id still finds it.
   */
  const [refocus, setRefocus] = useState<{ key: string; into: "edit" | "form" | "price" | "title" | PhotoSide } | null>(
    null,
  );
  useEffect(() => {
    if (!refocus) return;
    const frame = requestAnimationFrame(() => {
      const root = rootRef.current;
      const line = `[data-copy-line="${CSS.escape(refocus.key)}"]`;
      const target =
        refocus.into === "edit"
          ? root?.querySelector<HTMLElement>(`${line} [data-copy-edit]`)
          : refocus.into === "form"
            ? root?.querySelector<HTMLElement>(`${line} input, ${line} select`)
            : refocus.into === "price"
              ? root?.querySelector<HTMLElement>(`${line} [data-copy-price]`)
              : refocus.into === "title"
                ? root?.querySelector<HTMLElement>(`${line} [data-copy-title-add-on]`)
                : root?.querySelector<HTMLElement>(`${line} [data-copy-photo-add="${refocus.into}"]`);
      target?.focus();
      // Only this move: a newer one asked for meanwhile still runs.
      setRefocus((current) => (current === refocus ? null : current));
    });
    return () => cancelAnimationFrame(frame);
  }, [refocus]);
  const copyRefs = useRef(new Map<CopyId, HTMLLIElement>());
  const autoEdit = useRef(mode === "view" ? editCopyId : undefined);
  const autoEditExact = useRef(editExact);
  useEffect(() => {
    if (!autoEdit.current || copies === undefined) return;
    // The named line when it is asked for exactly; else any single line, not
    // only the clicked id: a line just marked Have can trade its optimistic
    // id for the server's between the click and here.
    const named = autoEditExact.current ? copies.find((c) => c.id === autoEdit.current) : undefined;
    const only = named ?? (copies.length === 1 && autoEdit.current ? copies[0] : null);
    autoEdit.current = undefined;
    if (!only) return;
    setEditing({ key: only.id, value: toForm(only), trade: only.upForTrade });
    setRefocus({ key: only.id, into: "form" });
  }, [copies]);
  /**
   * NEO-979 — a raw copy that lists by itself: a 1/1, or one with a serial
   * number. The collector's own card is in no catalog, so it never lists.
   */
  const listsByItself = (v: { graded?: unknown; serialNumber?: string }) =>
    !card.own && isDistinctCopy({ graded: !!v.graded, serialNumber: v.serialNumber, printRun: card.printRun });
  /**
   * NEO-464 — a held-back card whose fix is a field on its for-sale copy (a
   * price, a photo, a title add-on): that copy's Edit form opens, the keyboard on the field,
   * once, as soon as the copies are in (set while rendering, so the form
   * draws with them).
   */
  const [heldEdit, setHeldEdit] = useState(() => (mode === "view" && !editCopyId ? heldFix(held, !!photosExt) : null));
  // The copy the server held (a title, a photo, a price); the form waits for the answer.
  const heldOn = heldEdit && !card.own && held && held.platform !== "bsc" ? held.platform : null;
  const heldCopyId = useHeldCopy(
    heldOn ? card.id : null,
    heldOn ?? "ebay",
    heldEdit === "price" ? "noPrice" : heldEdit === "front" ? "noPhoto" : "sharedTitle",
  );
  /** NEO-979 — the hold is a line with two copies on it: what the panel's line says instead. */
  const [heldStacked, setHeldStacked] = useState<string | undefined>(undefined);
  if (heldEdit && copies !== undefined && !(heldOn && heldCopyId === undefined)) {
    setHeldEdit(null);
    // The server names a copy that needs words; with none, a stacked line needs splitting (its Quantity).
    const stacked =
      heldEdit === "title" && heldOn && heldCopyId === null
        ? copies.find((c) => c.homeKind === "box" && listsByItself(c) && c.quantity > 1)
        : undefined;
    if (stacked) setHeldStacked(stackedDetailOf({ oneOfOne: card.printRun === 1, serialNumber: stacked.serialNumber }));
    const forSale =
      stacked ??
      (heldEdit === "title"
        ? titleHeldCopy(copies, listsByItself, heldCopyId ?? null)
        : heldOn
          ? lackingCopy(
              copies,
              // eBay never lists a slab, so a slab is never the copy it waits on.
              (c) => (heldOn !== "ebay" || !c.graded) && (heldEdit === "front" ? !c.hasPhotos : c.minPrice === undefined),
              listsByItself,
              heldCopyId ?? null,
            )
          : copies.find((c) => c.homeKind === "box"));
    if (forSale) {
      setEditing({ key: forSale.id, value: toForm(forSale), trade: forSale.upForTrade });
      setRefocus({ key: forSale.id, into: stacked ? "form" : heldEdit });
    }
  }
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (mode === "add") {
        addRef.current?.scrollIntoView({ block: "start" });
        addRef.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
      } else if (focusCopyId) {
        copyRefs.current.get(focusCopyId)?.scrollIntoView({ block: "nearest" });
      }
    });
    return () => cancelAnimationFrame(frame);
    // Once per open: the drawer remounts this per card and per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const homeById = (id: string | undefined) => (id ? containers?.find((c) => c.id === id) : undefined);

  // NEO-979 — the facts a copy's own title is composed from, read only while a
  // form is open on a copy that lists by itself.
  const titleFacts = useCopyTitleFacts(
    (editing && listsByItself(editing.value)) || (showAdd && listsByItself(draft)) ? card.id : null,
  );
  /**
   * NEO-979 — a form shows "Title add-on" on a raw copy for sale that lists by
   * itself, and wherever words are already set (typed, or on the saved copy).
   */
  const wantsTitleAddOn = (value: FormValue, forSale: boolean, copy?: Copy) =>
    !!(value.listingLabel || copy?.listingLabel || (forSale && listsByItself(value)));
  /** `shown`: the field has been in this draft's form, so it stays and keeps the keyboard. */
  const titleAddOnFor = (value: FormValue, forSale: boolean, shown: boolean, copy?: Copy) => {
    const distinct = listsByItself(value);
    if (!(shown || wantsTitleAddOn(value, forSale, copy))) return undefined;
    return {
      maxLength: MAX_LISTING_LABEL_CHARS,
      ...titleAddOnView({
        facts: distinct ? titleFacts : undefined,
        copy: value,
        others: lines
          .filter((c) => c.id !== copy?.id)
          .map((c) => ({
            serialNumber: c.serialNumber,
            listingLabel: c.listingLabel,
            notes: c.notes,
            distinct: listsByItself(c),
            listed:
              c.homeKind === "box" &&
              homeById(c.homeId)?.listedOnMarketplaces !== false &&
              !c.graded &&
              c.condition !== undefined,
          })),
      }),
    };
  };

  /**
   * NEO-844 — a catalog card goes into a box only with the common price for its
   * variant (`COMMON_PRICE_NEEDED`): adding a copy to a box, raising a box copy's
   * count, and Move or Sell out of a binder. NEO-975: so does removing a boxed
   * copy's own price, which would leave it with none. While there is none the
   * action is held and the choices sit right by it. Still loading holds nothing
   * here (the server refuses); binders, lowering, plain edits and box to box are
   * never held.
   */
  const unpriced = !card.own && commonPrice === null;
  const holdTitle = `${setLabel(card.set)} ${variantLabel(card.variant)}`;
  const addHeld = unpriced && homeById(addHome)?.kind === "box";
  const addHoldRef = useRef<HTMLDivElement>(null);
  const editHoldRef = useRef<HTMLDivElement>(null);
  /** A held press says why, and the keyboard goes to the choices that fix it. */
  const heldPress = (hold: RefObject<HTMLDivElement | null>) => {
    api.notify(`Set a common price for ${holdTitle} first.`);
    hold.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  };

  /** The draft (by `draftRound`) whose add form has shown "Title add-on". */
  const [addTitleShown, setAddTitleShown] = useState<number | null>(null);
  const addTitleAddOn = showAdd
    ? titleAddOnFor(draft, homeById(addHome)?.kind === "box", addTitleShown === draftRound)
    : undefined;
  if (addTitleAddOn && addTitleShown !== draftRound) setAddTitleShown(draftRound);

  // NEO-1098: the card whose recent sales show under a price field. The
  // collector's own card is in no checklist.
  const salesCardId = card.own ? undefined : card.id;

  const resetDraft = () => {
    setDraft(blankForm());
    setDraftHome(undefined);
    setDraftTrade(false);
    setHeldPhotos({});
    setDraftRound((n) => n + 1);
  };

  const add = (value: FormValue) => {
    if (addingPhotos) return;
    if (addHeld) return heldPress(addHoldRef);
    const pressedAt = performance.now();
    const home = homeById(addHome);
    const details: CopyDetails = {
      ...fromForm(value, home?.kind === "box"),
      ...(addHome ? { homeId: addHome } : {}),
      ...(capabilities.trade && draftTrade ? { upForTrade: true } : {}),
    };
    const shown = { ...details, ...(home ? { homeName: home.name } : {}) };
    const held = PHOTO_SIDES.flatMap((side) => {
      const file = heldPhotos[side];
      return file ? [{ side, file }] : [];
    });
    setAddInFlight(true);
    if (photosExt && held.length > 0) {
      setAddingPhotos(true);
      void api
        .run(
          async () => {
            // NEO-466: started when each photo was held; this only catches one
            // that wasn't (already started, it is the same resize).
            for (const { file } of held) photosExt.preparePhoto?.(file);
            // Refused here (a full card, a box that needs a price), the photos stay in the form.
            const added = await writes.addLineItem(card, details, { keepsOwnLine: true });
            const addLineItemMs = Math.round(performance.now() - pressedAt);
            // The write has answered, so this is the server's id, which `addPhoto` needs.
            const copy: Copy = {
              ...details,
              id: added.copyId,
              cardId: card.id,
              homeId: addHome ?? "",
              homeKind: home?.kind ?? "binder",
              upForTrade: details.upForTrade ?? false,
            };
            // Front and back save side by side (NEO-466). `held` is in
            // PHOTO_SIDES order, so `failed` is too: front first.
            const saved = await Promise.allSettled(
              held.map(({ side, file }) => photosExt.addPhoto(copy, side, file, { addLineItemMs })),
            );
            // The copy stays, and so does a photo that made it.
            const failed: { side: PhotoSide; message: string }[] = held.flatMap(({ side }, i) => {
              const result = saved[i];
              return result.status === "rejected" ? [{ side, message: writeErrorMessage(result.reason) }] : [];
            });
            return { ...added, failed };
          },
          (r) => {
            const lost = r.failed.map((f) => f.side);
            const kept = held.map((h) => h.side).filter((side) => !lost.includes(side));
            const said = `Added ${name}, ${lineSummary(shown, containers)}`;
            const forSale = home?.kind === "box" ? " It's for sale." : "";
            return lost.length > 0
              ? `${said}. Its ${sidesSaid(lost)} ${photosWord(lost)} didn't save. Try again under Edit.${forSale}`
              : `${said}, with its ${sidesSaid(kept)} ${photosWord(kept)}.${forSale}`;
          },
        )
        .then((r) => {
          setAddInFlight(false);
          setAddingPhotos(false);
          if (!r) return;
          // Read before the form folds. A keyboard already at work elsewhere stays there.
          const active = document.activeElement;
          const inAddForm = !active || active === document.body || !!addRef.current?.contains(active);
          const otherFormOpen = editingNow.current !== null;
          const failed = r.failed.length > 0;
          resetDraft();
          setAdding(false);
          if (failed) {
            setFailedAdd({
              copyId: r.copyId,
              side: r.failed[0].side,
              message: failedPhotoMessage(r.failed),
              autoOpen: !otherFormOpen,
              opened: false,
            });
          }
          // An Edit form opening on the failure takes the keyboard itself.
          if (otherFormOpen ? inAddForm : !failed) setAddFocus("button");
        });
      return;
    }
    void api
      .run(
        () => writes.addLineItem(card, details),
        (r) =>
          `${r.merged ? `Stacked it: another ${name} on the pile` : `Added ${name}, ${lineSummary(shown, containers)}`}${
            home?.kind === "box" ? ". It's for sale." : ""
          }`,
      )
      .then((r) => {
        setAddInFlight(false);
        if (!r) return;
        resetDraft();
        // Back to the list, the new line in it, and the keyboard on Add.
        setAdding(false);
        setAddFocus("button");
      });
  };

  /** This line's form is closing, and its failure with it. Another line's waits for its own form. */
  const clearFailedAddOn = (copy: Copy) => setFailedAdd((now) => (now?.copyId === copy.id ? null : now));

  /** Why an edit of `copy` to `value` waits on the common price, if it does. */
  const editHeld = (copy: Copy, value: FormValue): "raise" | "removal" | null => {
    if (!unpriced || copy.homeKind !== "box") return null;
    if (value.quantity > copy.quantity) return "raise";
    return copy.minPrice !== undefined && value.minPrice === undefined ? "removal" : null;
  };

  const save = (copy: Copy, value: FormValue, trade: boolean, key: string) => {
    if (editHeld(copy, value)) return heldPress(editHoldRef);
    const patch: Partial<CopyDetails> = {
      ...fromForm(value, copy.homeKind === "box" || copy.minPrice !== undefined),
      // NEO-975 (Jason: "yes"): blanking a boxed card's Price clears its own. The
      // key goes even when blank, or the store keeps the price it already has.
      ...(copy.homeKind === "box" ? { minPrice: value.minPrice } : {}),
      ...(capabilities.trade ? { upForTrade: trade } : {}),
    };
    void api
      .run(
        () => writes.updateCopy(copy, patch),
        () => `Saved ${name}, ${lineSummary({ ...copy, ...patch }, containers)}`,
      )
      .then((r) => {
        if (r) {
          setEditing(null);
          clearFailedAddOn(copy);
          setRefocus({ key, into: "edit" });
        }
      });
  };

  const remove = (copy: Copy) => {
    void api.run(
      () => writes.removeCopy(copy),
      (r) => `Removed ${name}, ${lineSummary(r.removed, containers)}`,
    );
  };

  /**
   * NEO-479: `minPrice` (dollars) is the moving cards' own price, typed on
   * Sell; left out, they keep theirs, or sell at the common price. This
   * never writes the common price: a one-card panel prices only that card.
   */
  const move = (copy: Copy, toHomeId: ContainerId, quantity: number, minPrice?: number) => {
    const to = homeById(toHomeId);
    const whole = quantity >= copy.quantity;
    const many = quantity > 1;
    const options = {
      ...(whole ? {} : { quantity }),
      ...(minPrice !== undefined ? { minPrice } : {}),
    };
    return api.run(
      () => writes.moveCopy(copy, toHomeId, Object.keys(options).length > 0 ? options : undefined),
      (r) => {
        const what = whole ? name : `${quantity} of ${name}`;
        const stacked = r.folded ? ", stacked with the ones already there" : "";
        const where = to?.name ?? "its new home";
        if (to?.kind === "box" && copy.homeKind !== "box") {
          const own = minPrice ?? copy.minPrice;
          const at =
            own !== undefined
              ? ` at $${own.toFixed(2)}`
              : typeof commonPrice === "number"
                ? ` at your common price, $${commonPrice.toFixed(2)}`
                : "";
          return `${what} ${many ? "are" : "is"} up for sale in ${where}${at}${stacked}.`;
        }
        if (to?.kind !== "box" && copy.homeKind === "box") {
          return `Took ${what} off sale. ${many ? "They're" : "It's"} back in ${where}${stacked}.`;
        }
        return `Moved ${what} to ${where}${stacked}.`;
      },
    );
  };

  const toggleWant = () => {
    if (!wants) return;
    const t = wantToggle(wants, card.id, scope);
    const forScope = t.on && t.binderId && scopedName ? ` for ${scopedName}` : "";
    void api.run(
      () => writes.setWant(t.cardId, t.binderId, t.on),
      () => (t.on ? `${name} is on your Want List${forScope}` : `${name} is off your Want List`),
    );
  };

  const wantWhere = want
    ? want.binderId
      ? `for ${homeById(want.binderId)?.name ?? "a binder"}`
      : "for the collection"
    : "";

  return (
    <div ref={rootRef} className="space-y-5">
      <div className="grid grid-cols-[6.5rem_1fr] gap-4 sm:grid-cols-[9rem_1fr]">
        <CardFace model={card} size="fill" state={owned > 0 ? "owned" : "need"} />
        <div className="min-w-0 space-y-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-base font-semibold text-ink">
              {copies === undefined
                ? "Counting your copies…"
                : owned === 0
                  ? "Need it"
                  : capabilities.binders
                    ? ownedText(kept, forSale)
                    : `You have ${owned}`}
              <span className="sr-only">.</span>
            </p>
            {capabilities.wants && !card.own && (
              <button
                type="button"
                aria-pressed={wanted}
                aria-busy={wants === undefined || undefined}
                aria-disabled={wants === undefined || undefined}
                onClick={toggleWant}
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-semibold aria-disabled:cursor-wait aria-disabled:opacity-60 ${FOCUS} ${
                  wanted
                    ? "border-neon-yellow-text bg-neon-yellow/10 text-neon-yellow-text"
                    : "border-control text-ink-2 hover:border-ink-3 hover:text-ink"
                }`}
              >
                {wanted ? <StarSolid aria-hidden="true" className="h-4 w-4" /> : <StarOutline aria-hidden="true" className="h-4 w-4" />}
                Want
              </button>
            )}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-ink-3">Set</dt>
            <dd className="text-ink-2">{setLabel(card.set)}</dd>
            <dt className="text-ink-3">{card.variant.kind === "parallel" ? "Parallel" : card.variant.kind === "base" ? "Type" : "Insert"}</dt>
            <dd className="text-ink-2">{variantLabel(card.variant)}</dd>
            {card.teams.length > 0 && (
              <>
                <dt className="text-ink-3">{card.teams.length > 1 ? "Teams" : "Team"}</dt>
                <dd style={{ color: teamTextColor(team, panel) }}>
                  {card.teams.map((t) => (t.location ? `${t.location} ${t.name}` : t.name)).join(" / ")}
                </dd>
              </>
            )}
            {card.players.length > 0 && (
              <>
                <dt className="text-ink-3">{card.players.length > 1 ? "Players" : "Player"}</dt>
                <dd className="text-ink-2">{card.players.map((p) => p.name).join(", ")}</dd>
              </>
            )}
            <AlsoPicturedRow players={card.secondaryPlayers} />
            {run && (
              <>
                <dt className="text-ink-3">Print run</dt>
                <dd className="text-ink-2">{run === "1/1" ? "1 of 1" : `Numbered ${run}`}</dd>
              </>
            )}
            {/* NEO-714 — a known print run that is not serial numbered: its own row, never "Numbered". */}
            {typeof card.unnumberedPrintRun === "number" && (
              <>
                <dt className="text-ink-3">Print run (not numbered)</dt>
                <dd className="text-ink-2">{card.unnumberedPrintRun}</dd>
              </>
            )}
            {card.cardVariation && (
              <>
                <dt className="text-ink-3">Variation</dt>
                <dd className="text-ink-2">{card.cardVariation}</dd>
              </>
            )}
            <CardTypesRow features={card.features} />
            <CardNotesRow notes={card.notes} />
            {listedOn && <ListedOnRow listedOn={listedOn} />}
            {want && (
              <>
                <dt className="text-ink-3">Wanted</dt>
                <dd className="text-ink-2">{wantWhere}</dd>
              </>
            )}
          </dl>
          <FeatureBadges card={card} />
          {card.own && <OwnCardNote own={card.own} />}
        </div>
      </div>

      {(held || queuedMyslabs) && (
        <div>
          {queuedMyslabs || (held?.platform === "myslabs" && held.reason === "mayBeListed") ? (
            // NEO-774: the one held line with its own button; it swaps itself for "Queued" once released.
            <ReleaseMyslabsHold
              key={card.id}
              cardId={card.id}
              notice={held ? heldBackNotice(held.reason, held.platform) : ""}
              onReleased={() => setQueuedMyslabs(true)}
            />
          ) : (
            held && (
              <p className="flex items-start gap-2 rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 text-sm text-notice-warn-ink">
                <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {/* "Report it" only beside a Report button; with no crew, where it is. */}
                <span>{heldBackNotice(held.reason, held.platform, crew !== null, heldStacked)}</span>
              </p>
            )
          )}
          {/* NEO-569: a reason only the crew can fix (a missing league, a
              link, a sheet row) is reported from here too, with the same
              form and the same "Reported" line as Sync status, about this
              card's set. Never an inline fix: a card's league is set by an
              admin in the set builder's card panel. */}
          {crew && held && isReportableSyncReason(held.reason) && (
            <ReportToCrew
              crew={crew}
              set={{ setLabel: setLabel(card.set), marketplace: held.platform }}
              variantId={card.variant.id}
            />
          )}
        </div>
      )}

      {/* NEO-982: above the copies, and mounted while there is nothing to say so a fixed line stays put. */}
      {stuck.markFixed && (
        <StuckListingNotices key={`stuck-${card.id}`} listings={stuck.listings} markFixed={stuck.markFixed} cardName={name} />
      )}

      {/* NEO-831: the line the dealer's price stickers print for this card, wherever a box line offers "Print price sticker". */}
      {!card.own && lines.some((c) => c.homeKind === "box") && <StickerCaptionField cardId={card.id} />}

      <CopyList
        name={name}
        copies={copies}
        names={names}
        binders={containers}
        focusCopyId={focusCopyId}
        copyRefs={copyRefs}
        sticker={{ cardNumber: card.cardNumber, caption: stickerCaptionOf(card.cardNumber, card.players[0]?.name) }}
        onChangeVersion={onChangeVersion}
        arriveCopyId={arriveCopyId}
        onArrived={onArrived}
        editing={editing}
        renderEditor={(copy, i, photos) => {
          const waits = editing && editHeld(copy, editing.value);
          return editing && (
            <CopyDetailsForm
              card={card}
              value={editing.value}
              onChange={(value) =>
                setEditing({
                  ...editing,
                  value,
                  titleShown: editing.titleShown || wantsTitleAddOn(editing.value, copy.homeKind === "box", copy),
                })
              }
              onSave={(value) => save(copy, value, editing.trade, editing.key)}
              onCancel={() => {
                setEditing(null);
                clearFailedAddOn(copy);
                setRefocus({ key: editing.key, into: "edit" });
              }}
              hideSaleFields
              hideBinders
              minPrice={copy.homeKind === "box" ? { commonPrice, salesCardId } : undefined}
              defaultCondition={defaultCondition}
              upForTrade={capabilities.trade ? editing.trade : undefined}
              onUpForTradeChange={capabilities.trade ? (trade) => setEditing({ ...editing, trade }) : undefined}
              heading={`Edit ${names[i]}`}
              saveLabel="Save copy"
              titleAddOn={titleAddOnFor(editing.value, copy.homeKind === "box", !!editing.titleShown, copy)}
              extra={
                <>
                  {waits && !card.own && (
                    <CommonPriceHold
                      variantId={card.variant.id}
                      title={holdTitle}
                      holdRef={editHoldRef}
                      ask={waits === "removal" ? "Set one before you clear this card's price." : undefined}
                    />
                  )}
                  {photos}
                </>
              }
            />
          );
        }}
        onEdit={(copy, key) => {
          // The collector chose a line: a held copy still being asked for no longer opens over it.
          setHeldEdit(null);
          const waiting = failedAdd && !failedAdd.opened ? failedAdd : null;
          const here = waiting?.copyId === copy.id;
          setEditing({ key, value: toForm(copy), trade: copy.upForTrade });
          // A photo to try again: the keyboard goes to that side's Add.
          setRefocus({ key, into: here ? waiting.side : "form" });
          // Another line's form: the failure still waits for its own, but won't take this one's place.
          setFailedAdd(waiting && (here ? { ...waiting, opened: true } : { ...waiting, autoOpen: false }));
        }}
        openEditId={failedAdd && failedAdd.autoOpen && !failedAdd.opened ? failedAdd.copyId : null}
        photoError={failedAdd}
        onRemove={remove}
        showTrade={capabilities.trade}
        showSale={capabilities.binders && capabilities.inventory}
        commonPrice={commonPrice}
        commonPriceHold={card.own ? undefined : { variantId: card.variant.id, title: holdTitle }}
        homes={capabilities.binders ? homes : undefined}
        onMove={capabilities.binders ? move : undefined}
      />

      {showAdd ? (
        <div ref={addRef} className="scroll-mt-4">
          <CopyDetailsForm
            card={card}
            value={draft}
            onChange={setDraft}
            onSave={add}
            onCancel={() => {
              resetDraft();
              if (lines.length === 0) {
                onCancelAdd();
              } else {
                setAdding(false);
                setAddFocus("button");
              }
            }}
            hideSaleFields
            hideBinders
            defaultCondition={defaultCondition}
            homes={addKinds.length > 0 ? formHomes(addKinds) : undefined}
            homeId={addHome}
            onHomeChange={addKinds.length > 0 ? (id) => setDraftHome(id) : undefined}
            minPrice={homeById(addHome)?.kind === "box" ? { commonPrice, salesCardId } : undefined}
            upForTrade={capabilities.trade ? draftTrade : undefined}
            onUpForTradeChange={capabilities.trade ? setDraftTrade : undefined}
            heading={lines.length > 0 ? "Add another copy" : "Add a copy"}
            saveLabel={onInventory ? "Add to inventory" : "Add to collection"}
            saving={addingPhotos}
            savingLabel="Adding…"
            titleAddOn={addTitleAddOn && { ...addTitleAddOn, ...(addInFlight ? { error: undefined } : {}) }}
            extra={
              <>
                {addHeld && <CommonPriceHold variantId={card.variant.id} title={holdTitle} holdRef={addHoldRef} />}
                {photosExt ? (
                  <HeldPhotosField
                    key={draftRound}
                    files={heldPhotos}
                    onChange={holdPhotos}
                    line="your new copy"
                    accept={COPY_PHOTO_ACCEPT}
                    help="Stashed here until you add the copy."
                    saving={addingPhotos ? "Saving your photos…" : undefined}
                  />
                ) : null}
              </>
            }
          />
        </div>
      ) : copies !== undefined ? (
        <NeonButton
          ref={addButtonRef}
          type="button"
          variant="secondary"
          outline
          aria-label={`Add another copy of ${name}`}
          onClick={() => {
            setHeldEdit(null);
            setAdding(true);
            setAddFocus("form");
          }}
          className="max-sm:min-h-11"
        >
          <PlusIcon aria-hidden="true" className="h-4 w-4" />
          Add
        </NeonButton>
      ) : null}
    </div>
  );
}

/**
 * Where a line lives, as a small tag: a binder glyph and its name, or, for a
 * line in a box, the orange "For sale · Show box" (a box is the sale table).
 */
function HomeTag({ copy, homes, sale }: { copy: Copy; homes?: readonly NamedBinder[]; sale: boolean }) {
  const where = binderText(copy, homes);
  if (sale && copy.homeKind === "box") {
    return (
      <span className="ml-2 inline-flex items-center gap-1 rounded border border-neon-orange-text px-1 text-xs font-semibold text-neon-orange-text">
        <ArchiveBoxIcon aria-hidden="true" className="h-3.5 w-3.5" />
        For sale{where ? ` · ${where}` : ""}
      </span>
    );
  }
  if (!where) return null;
  return (
    <span className="ml-2 inline-flex items-center gap-1 text-xs text-ink-3">
      <BookOpenIcon aria-hidden="true" className="h-3.5 w-3.5" />
      <span className="sr-only">in </span>
      {where}
    </span>
  );
}

/**
 * What a line's panel does. "move": to another home of the same kind
 * (binder to binder, box to box), so the sale never changes in passing.
 * "sell": out of a binder into a box, up for sale. "unsell": out of a box
 * back into a binder, off sale.
 */
type Shift = "move" | "sell" | "unsell";

/** The homes a line can go to for a shift: never the one it is in. */
function shiftHomes(copy: Copy, homes: readonly Container[], shift: Shift): Container[] {
  const inBox = copy.homeKind === "box";
  return homes.filter((h) => {
    if (h.id === copy.homeId) return false;
    const box = h.kind === "box";
    return shift === "move" ? box === inBox : shift === "sell" ? box : !box;
  });
}

/**
 * Where Take off sale starts: the binder already holding the most copies of
 * this card (copies never record the binder they left), else Main, else the
 * first binder offered. `lines` is every line of the card; `to` the binders
 * the panel offers.
 */
function unsellDefault(lines: readonly Copy[], to: readonly Container[]): ContainerId | undefined {
  const held = new Map<string, number>();
  for (const c of lines) {
    if (c.homeKind === "box" || !c.homeId) continue;
    held.set(c.homeId, (held.get(c.homeId) ?? 0) + c.quantity);
  }
  let best: Container | undefined;
  for (const h of to) {
    const n = held.get(h.id) ?? 0;
    if (n > 0 && (!best || n > (held.get(best.id) ?? 0))) best = h;
  }
  return (best ?? to.find((h) => h.system === "main") ?? to[0])?.id;
}

/**
 * Whether a line's free-text location only names one of the collector's
 * binders or boxes ("Slab case"). Where it lives is the home tag's to say:
 * after a Sell or Take off sale moved it, that text names the place it left,
 * so the line stops showing it (the copy's own field keeps it, to edit).
 */
function locationNamesAHome(location: string | undefined, homes: readonly NamedBinder[] | undefined): boolean {
  const said = location?.trim().toLocaleLowerCase();
  return !!said && !!homes?.some((h) => h.name.trim().toLocaleLowerCase() === said);
}

/**
 * "Your copies": each line item with Edit, Move, Sell (or Take off sale)
 * and Remove. Shared by a card's detail and by a card the catalog no longer
 * holds, whose copies the collector can still see and take out.
 *
 * NEO-359: the collection and Inventory never mix in one list. Move goes to
 * another binder (or, for a line in a box, another box). Going up for sale
 * is its own path: Sell picks a box; a line in a box has Take off sale,
 * which picks the binder it goes back into. Both come with the inventory
 * (the `inventory` capability: the demo and, since NEO-364, the real
 * collection); without it a line has Edit, Move and Remove. Unsorted is
 * always a box to sell into, so Sell always has somewhere to go.
 *
 * Remove takes the row, and the button with it, away once the write lands:
 * the keyboard moves to the next copy's Edit (or Remove), else the one
 * before, else the "Your copies" heading. A move that folds the whole line
 * into a twin lands the keyboard on the twin's Move (or Sell) button.
 */
/**
 * NEO-528 — who else is pictured on the card besides its own players (a
 * teammate on a team leaders card): read-only, "Also on this card: Dan
 * Marino".
 * Nothing at all when the card pictures no one else. An admin sets it in the
 * set builder; a smart binder with "Include cameos" takes the card in for
 * them.
 */
export function AlsoPicturedRow({ players }: { players?: readonly { name: string }[] }) {
  if (!players?.length) return null;
  return (
    <>
      <dt className="text-ink-3">Also on this card</dt>
      <dd className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{players.map((p) => p.name).join(", ")}</dd>
    </>
  );
}

/**
 * NEO-743 — what kind of card it is (TC, CL, LL, ...), in words: "Team Card ·
 * League Leaders". The row's badges stay the short marks; the long forms live
 * only here. NB's own order (`CARD_TYPE_CHIP_TOKENS`), not the order the card
 * lists them. Nothing at all when the card has none.
 */
export function CardTypesRow({ features }: { features: readonly string[] }) {
  const words = CARD_TYPE_CHIP_TOKENS.filter((t) => features.includes(t)).map((t) => cardTypeLongForm(t) ?? t);
  if (words.length === 0) return null;
  return (
    <>
      <dt className="text-ink-3">Card type</dt>
      <dd className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{words.join(" · ")}</dd>
    </>
  );
}

/**
 * NEO-367 — NB's own note about the card, as one term of the detail list.
 * Nothing at all when the card has none. The admin's line breaks are part of
 * the note; `min-w-0` + `overflow-wrap:anywhere` keep a pasted URL from
 * widening the grid past a phone.
 */
export function CardNotesRow({ notes }: { notes?: string }) {
  if (!notes) return null;
  return (
    <>
      <dt className="text-ink-3">Notes</dt>
      <dd className="min-w-0 text-ink-2 whitespace-pre-line [overflow-wrap:anywhere]">{notes}</dd>
    </>
  );
}

const LISTED_STATE: Record<CardListedOnView["bsc"], MarketplaceChipState> = {
  listed: "on",
  queued: "queued",
  off: "off",
};

/**
 * NEO-793 (Jason, 2026-12-10: "Lets add a blue queued styling, however held by
 * NB is exactly what I want to show as grey to indicate to the user that for
 * some reason that card is not or cannot be listed on a platform") — the
 * Inventory panel's "Listed on": always all three sites, green when listed,
 * blue when queued, grey when not listed (held, ended, never listed). Status
 * only: nothing here is pressed and nothing is stored.
 */
export function ListedOnRow({ listedOn }: { listedOn: CardListedOnView }) {
  return (
    <>
      <dt className="text-ink-3">Listed on</dt>
      <dd className="min-w-0">
        <MarketplaceChips
          label="Listed on"
          items={MARKETPLACE_SITES.map(({ key, label, fullName, srLongForm }) => ({
            key,
            label,
            fullName,
            ...(srLongForm ? { srLongForm } : {}),
            state: LISTED_STATE[listedOn[key]],
          }))}
        />
      </dd>
    </>
  );
}

export function CopyList({
  name,
  copies,
  names,
  binders,
  focusCopyId,
  copyRefs,
  editing,
  renderEditor,
  onEdit,
  onRemove,
  showTrade = false,
  showSale = false,
  commonPrice,
  commonPriceHold,
  homes,
  onMove,
  openEditId,
  photoError,
  sticker,
  onChangeVersion,
  arriveCopyId,
  onArrived,
}: {
  name: string;
  copies: Copy[] | undefined;
  names: string[];
  /** The shelf, to name a line's home when the store did not. */
  binders?: readonly NamedBinder[];
  focusCopyId?: CopyId;
  copyRefs?: RefObject<Map<CopyId, HTMLLIElement>>;
  /** The line whose form is open, by the line key `onEdit` handed over. */
  editing?: { key: string } | null;
  /** `photos`: the line's photo field (NEO-377), for the form to hold; null without photos. */
  renderEditor?: (copy: Copy, index: number, photos: ReactNode) => ReactNode;
  /** Copies flagged Up for trade wear a tag (capability `trade`). */
  showTrade?: boolean;
  /** Sell / Take off sale, and a box line's "For sale · <box>" tag (capabilities `binders` and `inventory`). */
  showSale?: boolean;
  /**
   * NEO-378 — the variant's common price (dollars): a box line with no floor
   * of its own sells at it. `null`: none set; `undefined`: still loading
   * (Sell's Price field waits for it, NEO-479).
   */
  commonPrice?: number | null;
  /**
   * NEO-844 — which checklist's common price a binder card needs to go into a
   * box (a catalog card's variant, and what to call it); absent for the
   * collector's own card, which is never held.
   */
  commonPriceHold?: { variantId: string; title: string };
  /** Every home a line can go to (capability `binders`): Move, Sell and Take off sale pick from it. */
  homes?: readonly Container[];
  /**
   * Moves `quantity` of the line, at `minPrice` (dollars) when Sell set the
   * cards' own price (NEO-479); resolves `null` when the server refused.
   */
  onMove?: (copy: Copy, toHomeId: ContainerId, quantity: number, minPrice?: number) => Promise<MoveResult | null>;
  /** Opens a line's form; `key` is the line's key, which `editing` names it by. */
  onEdit?: (copy: Copy, key: string) => void;
  onRemove: (copy: Copy) => void;
  /** NEO-431 — open this line's form as soon as the line is in the list (`onEdit`, which should clear this). */
  openEditId?: CopyId | null;
  /** NEO-431 — what this line's photo field says when it opens. */
  photoError?: { copyId: CopyId; message: string } | null;
  /** NEO-831 — the card as a price sticker names it (`#38 Griffey`) and orders it; with it, a box line offers "Print price sticker". */
  sticker?: Pick<StickerCopy, "cardNumber" | "caption">;
  /** NEO-946 — offers "Change version" on each saved line; `line` is what the line is and where it lives. */
  onChangeVersion?: (copy: Copy, line: string) => void;
  /** NEO-946 — the line a version change brought here: the keyboard goes to it once it is drawn. */
  arriveCopyId?: CopyId;
  onArrived?: () => void;
}) {
  const lines = useMemo(() => copies ?? [], [copies]);
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** A removal in flight from this list: the copy going, and whose button takes the keyboard. */
  const [park, setPark] = useState<{ gone: CopyId; next: CopyId | null } | null>(null);
  const goneYet = park !== null && !lines.some((c) => c.id === park.gone);
  useEffect(() => {
    if (!park || !goneYet) return;
    const frame = requestAnimationFrame(() => {
      setPark((current) => (current === park ? null : current));
      // Only when the keyboard fell with the row: never pull it from where the collector moved it.
      const active = document.activeElement;
      if (active && active !== document.body && document.contains(active)) return;
      const id = park.next ? CSS.escape(park.next) : null;
      const root = sectionRef.current;
      const target =
        (id &&
          (root?.querySelector<HTMLElement>(`[data-copy-edit="${id}"]`) ??
            root?.querySelector<HTMLElement>(`[data-copy-remove="${id}"]`))) ||
        headingRef.current;
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [park, goneYet]);
  const removeAt = (copy: Copy, i: number) => {
    setPark({ gone: copy.id, next: (lines[i + 1] ?? lines[i - 1])?.id ?? null });
    onRemove(copy);
  };

  /**
   * Each line's React key: its id, carried across the swap from the id a store
   * drew it with ahead of the server to the server's own (an undo's re-split,
   * say), so neither the row nor a panel open on it closes under the pointer.
   */
  const keyOf = useLineKeys(lines);
  // Here, not in the caller: a new line's key can be the id it was drawn with, which only this list knows.
  useEffect(() => {
    if (!openEditId) return;
    const copy = lines.find((c) => c.id === openEditId);
    if (copy) onEdit?.(copy, keyOf(copy));
    // `onEdit` opens it and clears `openEditId`, so this fires once however often a parent redraws.
  }, [openEditId, lines, onEdit, keyOf]);
  /** NEO-377 — copy photos (capability `copyPhotos`): edited in the line's form. */
  const photosExt = useCopyPhotos();
  const photoMap = usePhotosOf(lines);
  /** The line (by `keyOf`) whose Move, Sell or Take off sale panel is open. */
  const [moving, setMoving] = useState<{ key: string; shift: Shift } | null>(null);
  const movingOn = (copy: Copy) => (moving && moving.key === keyOf(copy) ? moving.shift : null);
  /** After a move lands: the line the cards are now (a fold's twin), for the keyboard. */
  const [landed, setLanded] = useState<CopyId | null>(null);
  const landedHere = landed !== null && lines.some((c) => c.id === landed);
  useEffect(() => {
    if (!landed) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      // NEO-973: the take-down warning parks a lost keyboard on this list's
      // heading before the move has answered. That counts as fallen too.
      const fell =
        !active || active === document.body || !document.contains(active) || active === headingRef.current;
      if (!fell) {
        setLanded(null);
        return;
      }
      setLanded(null);
      // The keyboard fell with the line: onto the line the cards are now, or,
      // when that line is not in this list (it moved out of what the list
      // shows), onto the list's heading, never left on the page body.
      const root = sectionRef.current;
      const id = CSS.escape(landed);
      const target = landedHere
        ? (root?.querySelector<HTMLElement>(`[data-copy-move="${id}"]`) ??
          root?.querySelector<HTMLElement>(`[data-copy-sell="${id}"]`))
        : null;
      (target ?? headingRef.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [landed, landedHere]);
  // NEO-946: a version change swapped the drawer to this card, and the opener went with the old one.
  const arriveHere = !!arriveCopyId && lines.some((c) => c.id === arriveCopyId);
  useEffect(() => {
    if (!arriveCopyId || !arriveHere) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      // Never pulled off a control the collector moved to. The drawer's heading is not one: the closing
      // dialog puts focus there when the press that opened it focused nothing (Safari).
      if (!active || !document.contains(active) || !active.matches("button, a[href], input, select, textarea")) {
        sectionRef.current?.querySelector<HTMLElement>(`[data-copy-version="${CSS.escape(arriveCopyId)}"]`)?.focus();
      }
      onArrived?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [arriveCopyId, arriveHere, onArrived]);
  const canShift = !!onMove && !!homes;
  const shelf = homes ?? [];
  const opener = (id: CopyId, shift: Shift) =>
    sectionRef.current?.querySelector<HTMLElement>(
      `[data-copy-${shift === "move" ? "move" : "sell"}="${CSS.escape(id)}"]`,
    ) ?? null;
  const closeMove = (id: CopyId, shift: Shift) => {
    opener(id, shift)?.focus();
    setMoving(null);
  };
  const toggle = (copy: Copy, shift: Shift) =>
    setMoving(movingOn(copy) === shift ? null : { key: keyOf(copy), shift });
  const submitMove = (copy: Copy, shift: Shift, toHomeId: ContainerId, quantity: number, minPrice?: number) => {
    if (!onMove) return;
    closeMove(copy.id, shift);
    void onMove(copy, toHomeId, quantity, minPrice).then((r) => {
      if (r) setLanded(r.copyId);
    });
  };

  return (
    <section ref={sectionRef} aria-label={`Your copies of ${name}`} className="space-y-2">
      <h3 ref={headingRef} tabIndex={-1} className="rounded-sm text-base font-semibold text-ink focus-outline">
        Your copies{lines.length > 0 ? ` (${lines.length} ${lines.length === 1 ? "line" : "lines"})` : ""}
      </h3>
      {copies === undefined ? (
        <div aria-busy="true">
          <SkeletonBars rows={2} />
          <LoadingNote>Counting your copies…</LoadingNote>
        </div>
      ) : lines.length === 0 ? (
        <p className="rounded-md border border-dashed border-rule-strong px-3 py-2 text-sm text-ink-3">
          None yet. Fill in what you know below and add it.
        </p>
      ) : (
        <ul className="divide-y divide-rule rounded-md border border-rule">
          {lines.map((copy, i) =>
            editing?.key === keyOf(copy) && renderEditor ? (
              <li key={keyOf(copy)} className="p-2" data-copy-editor={copy.id} data-copy-line={keyOf(copy)}>
                {renderEditor(
                  copy,
                  i,
                  photosExt ? (
                    <CopyPhotosField
                      copy={copy}
                      line={names[i]}
                      card={name}
                      photos={photoMap?.get(copy.id)}
                      ext={photosExt}
                      initialError={photoError?.copyId === copy.id ? photoError.message : undefined}
                    />
                  ) : null,
                )}
              </li>
            ) : (
              <li
                key={keyOf(copy)}
                data-copy-line={keyOf(copy)}
                ref={(el) => {
                  if (!copyRefs) return;
                  if (el) copyRefs.current.set(copy.id, el);
                  else copyRefs.current.delete(copy.id);
                }}
                className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm ${
                  copy.id === focusCopyId ? "bg-pick-blue/20 ring-2 ring-inset ring-selection" : ""
                }`}
              >
                <LineThumb photos={photoMap?.get(copy.id)} line={names[i]} copy={copy} card={name} />
                <span
                  className={`min-w-40 flex-1 ${
                    // At least 10rem wide; beside a thumbnail on a phone, the buttons wrap below rather than crush the words.
                    (photoMap?.get(copy.id)?.front ?? photoMap?.get(copy.id)?.back) ? "max-sm:basis-[calc(100%-3.5rem)]" : ""
                  }`}
                >
                  <span className="block text-ink">
                    <span className="wrap-anywhere">{lineWhat(copy)}</span>
                    <HomeTag copy={copy} homes={binders} sale={showSale} />
                    {showTrade && copy.upForTrade && <TradeBadge />}
                  </span>
                  <span className="block text-xs text-ink-3">
                    {[
                      copy.acquiredAt ? `Added ${shortDate(copy.acquiredAt)}` : null,
                      copy.costBasis !== undefined ? `paid $${copy.costBasis.toFixed(2)}` : null,
                      priceText(copy, commonPrice),
                      copy.location && !locationNamesAHome(copy.location, binders) ? copy.location : null,
                      copy.notes ? `“${copy.notes}”` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                {/* NEO-946: the actions wrap as one group, held to the right, on a narrow row. */}
                <div className="ml-auto flex flex-wrap justify-end gap-x-3 gap-y-1">
                  {onEdit && (
                    <button
                      type="button"
                      className={QUIET_BUTTON}
                      data-copy-edit={copy.id}
                      aria-label={`Edit ${name}, ${names[i]}`}
                      onClick={() => onEdit(copy, keyOf(copy))}
                    >
                      Edit
                    </button>
                  )}
                  {sticker !== undefined && copy.homeKind === "box" && (
                    <PrintPriceStickers
                      copies={[{ copyId: copy.id, quantity: copy.quantity, ...sticker }]}
                      label={copy.quantity === 1 ? "Print price sticker" : "Print price stickers"}
                      nameFor={`${name}, ${names[i]}`}
                      className={`${QUIET_BUTTON} inline-flex items-center gap-1`}
                    />
                  )}
                  {canShift && shiftHomes(copy, shelf, "move").length > 0 && (
                    <button
                      type="button"
                      className={QUIET_BUTTON}
                      data-copy-move={copy.id}
                      aria-label={`Move ${name}, ${names[i]}`}
                      aria-expanded={movingOn(copy) === "move"}
                      onClick={() => toggle(copy, "move")}
                    >
                      Move
                    </button>
                  )}
                  {canShift &&
                    showSale &&
                    shiftHomes(copy, shelf, copy.homeKind === "box" ? "unsell" : "sell").length > 0 && (
                    <button
                      type="button"
                      className={QUIET_BUTTON}
                      data-copy-sell={copy.id}
                      aria-label={
                        copy.homeKind === "box" ? `Take off sale, ${name}, ${names[i]}` : `Sell ${name}, ${names[i]}`
                      }
                      aria-expanded={movingOn(copy) !== null && movingOn(copy) !== "move"}
                      onClick={() => toggle(copy, copy.homeKind === "box" ? "unsell" : "sell")}
                    >
                      {copy.homeKind === "box" ? "Take off sale" : "Sell"}
                    </button>
                  )}
                  {/* A line still on its way to the server has no id to ask about yet. */}
                  {onChangeVersion && !isOptimisticId(copy.id) && (
                    <button
                      type="button"
                      className={QUIET_BUTTON}
                      data-copy-version={copy.id}
                      aria-label={`Change version of ${name}, ${names[i]}`}
                      aria-haspopup="dialog"
                      onClick={() => onChangeVersion(copy, lineSummary(copy, binders))}
                    >
                      Change version
                    </button>
                  )}
                  <button
                    type="button"
                    className={`${QUIET_BUTTON} hover:text-neon-pink-text`}
                    data-copy-remove={copy.id}
                    aria-label={`Remove ${name}, ${names[i]}`}
                    onClick={() => removeAt(copy, i)}
                  >
                    Remove
                  </button>
                </div>
                {canShift && moving && moving.key === keyOf(copy) && (
                  <MovePanel
                    copy={copy}
                    line={names[i]}
                    card={name}
                    shift={moving.shift}
                    homes={shiftHomes(copy, shelf, moving.shift)}
                    defaultTo={
                      moving.shift === "unsell" ? unsellDefault(lines, shiftHomes(copy, shelf, "unsell")) : undefined
                    }
                    price={{ common: commonPrice, hold: commonPriceHold }}
                    onMove={(to, quantity, minPrice) => submitMove(copy, moving.shift, to, quantity, minPrice)}
                    onCancel={() => closeMove(copy.id, moving.shift)}
                  />
                )}
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}

/** What Sell's Price field hands the store, or why it can't yet. */
export type SellPrice =
  | {
      ok: true;
      /** The cards' own price (dollars); `undefined`: the prefill untouched, so nothing is sent. */
      minPrice: number | undefined;
    }
  | { ok: false; reason: "blank" | "invalid" | "tooHigh" };

/**
 * NEO-479 — Sell's Price field as the store takes it. A price is required.
 * One the same number of cents as the prefill (0.5 and 0.50 alike) sends
 * nothing: a copy at the common price keeps reading it live, and a copy with
 * its own keeps that. Anything else becomes the cards' own price. Nothing
 * here, or anywhere on the panel, writes the common price.
 *
 * `prefill`: the copy's own price, else the variant's common price, in
 * dollars (`null`: neither; `undefined`: still loading, treated as none).
 */
export function sellPriceToStore(text: string, prefill: number | null | undefined): SellPrice {
  const parsed = parsePrice(text);
  if (parsed === null) return { ok: false, reason: "blank" };
  if (parsed === "invalid") return { ok: false, reason: "invalid" };
  const cents = Math.round(parsed * 100);
  if (cents > MAX_PRICE_CENTS) return { ok: false, reason: "tooHigh" };
  if (typeof prefill === "number" && cents === Math.round(prefill * 100)) return { ok: true, minPrice: undefined };
  return { ok: true, minPrice: cents / 100 };
}

/** What each panel says. */
const SHIFT_WORDS: Record<
  Shift,
  { form: (line: string) => string; pick: string; quantity: string; keep: string; go: (n: number | null) => string }
> = {
  move: {
    form: (line) => `Move ${line}`,
    pick: "Move to",
    quantity: "Quantity to move",
    keep: "Keep it here",
    go: (n) => (n === null ? "Move it" : `Move ${n}`),
  },
  sell: {
    form: (line) => `Sell ${line}`,
    pick: "Into which box",
    quantity: "Quantity to sell",
    keep: "Keep it",
    go: (n) => (n === null ? "Put it up for sale" : `Put ${n} up for sale`),
  },
  unsell: {
    form: (line) => `Take ${line} off sale`,
    pick: "Back into",
    quantity: "Quantity to take back",
    keep: "Leave it for sale",
    go: (n) => (n === null ? "Take it off sale" : `Take ${n} off sale`),
  },
};

/**
 * A line's Move, Sell or Take off sale control, open under it: where to
 * (`homes`, already narrowed to the shift), and, on a stack, how many go (all
 * of them to start). Enter goes, Escape keeps it where it is; either way the
 * keyboard goes back to the button that opened it.
 */
export function MovePanel({
  copy,
  line,
  card,
  shift,
  homes,
  defaultTo,
  price,
  onMove,
  onCancel,
}: {
  copy: Copy;
  /** The line's name ("Raw, Mint ×3"), for the panel's own name. */
  line: string;
  /** NEO-1098: the card's name, for the seen-price buttons. */
  card: string;
  shift: Shift;
  homes: readonly Container[];
  /** The home picked to start (Take off sale's `unsellDefault`); else the first offered. */
  defaultTo?: ContainerId;
  /**
   * NEO-479 — asks a price when cards go from a binder into a box. `common`
   * is the variant's common price in dollars (`null`: none; `undefined`:
   * still loading, and the submit waits). Without it the panel asks none.
   */
  price?: {
    common: number | null | undefined;
    /**
     * NEO-844 — a catalog card with no common price (`common` null) is held
     * from a box: the choices that set it show in the panel, and a price typed
     * here (the card's own) goes on the card but unlocks nothing. Absent for
     * the collector's own card, which is never held.
     */
    hold?: { variantId: string; title: string };
  };
  /** `minPrice` (dollars): the cards' own price, only when the collector typed a new one. */
  onMove: (toHomeId: ContainerId, quantity: number, minPrice?: number) => void;
  onCancel: () => void;
}) {
  const selectId = useId();
  const helpId = useId();
  const priceHelpId = useId();
  const priceErrorId = useId();
  const words = SHIFT_WORDS[shift];
  // State holds only an explicit pick. Until there is one the select shows
  // the default (or the first home), derived on every render, so homes that
  // arrive after the panel opens are picked up instead of leaving the select
  // on its first option while the submit waits on an empty "to".
  const [chosen, setChosen] = useState<ContainerId | null>(null);
  const to: ContainerId =
    (chosen && homes.some((h) => h.id === chosen) ? chosen : undefined) ??
    (defaultTo && homes.some((h) => h.id === defaultTo) ? defaultTo : undefined) ??
    homes[0]?.id ??
    "";
  const [quantity, setQuantity] = useState<number>(copy.quantity);
  const stack = copy.quantity > 1;
  const valid = Number.isInteger(quantity) && quantity >= 1 && quantity <= copy.quantity;

  // NEO-479 — Price, when cards go up for sale (out of a binder, into a box).
  // Like `to`, state holds only what the collector typed; the shown value
  // falls back to the prefill on every render, so a common price that loads
  // after the panel opens still fills the field.
  const picked = homes.find((h) => h.id === to);
  const pricing = !!price && copy.homeKind !== "box" && picked?.kind === "box";
  const prefill: number | null | undefined = copy.minPrice ?? price?.common;
  const [typed, setTyped] = useState<string | null>(null);
  const priceShown = typed ?? (typeof prefill === "number" ? prefill.toFixed(2) : "");
  const priceLoading = pricing && prefill === undefined;
  const sale = pricing ? sellPriceToStore(priceShown, prefill) : null;
  const sales = useSalesSeen(pricing ? copy.cardId : undefined, copy.condition, !!copy.graded);
  const common = typeof price?.common === "number" ? `$${price.common.toFixed(2)}` : null;
  // How many go, for the help's "this card" / "these 3".
  const going = valid ? quantity : copy.quantity;
  // A submit the price refused: from then on a blank field says so too.
  const [refused, setRefused] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  const priceFilled = useSelectAfterFill(priceRef);
  const priceError =
    !sale || sale.ok
      ? null
      : sale.reason === "invalid"
        ? "Dollars and cents, like 1.50."
        : sale.reason === "tooHigh"
          ? "Whoa, that's past the $100,000,000.00 cap."
          : // Blank: untouched with nothing to fall back on, the help already asks for a price.
            typed === null && !refused
            ? null
            : common
              ? `Blank won't sell. Put back ${common} or name your own price.`
              : "Give it a price, like 1.50.";
  const priceHelp =
    copy.minPrice !== undefined
      ? `${going > 1 ? "These cards' own price." : "This card's own price."}${common ? ` Your common price is ${common}.` : ""}`
      : common
        ? `Your common price, ${common}. Change it to price just ${going > 1 ? `these ${going}` : "this card"}; your common price stays put.`
        : price?.common === null
          ? price.hold
            ? "Set the common price first. A price you name here goes on just this card."
            : "No common price on this one yet. Name your price to put it up for sale."
          : "Looking up your common price…";
  // NEO-844: no common price, no box. The panel stays as typed; the choices set it right here.
  const heldForPrice = pricing && !!price?.hold && price.common === null;
  const holdRef = useRef<HTMLDivElement>(null);
  const holdId = useId();
  const ready = valid && !!to && !priceLoading && (!sale || sale.ok) && !heldForPrice;

  const note =
    shift === "sell"
      ? "Everything in a box is for sale. Boxes live on Inventory."
      : shift === "unsell"
        ? "Into a binder: it's yours to keep again."
        : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (heldForPrice) {
      holdRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
      return;
    }
    if (sale && !sale.ok && !priceLoading) {
      // Refused for the price: say why and put the keyboard where the fix is.
      // (While the common price loads the submit just waits; it may fill the field.)
      setRefused(true);
      priceRef.current?.focus();
      return;
    }
    if (!ready) return;
    const minPrice = sale?.ok ? sale.minPrice : undefined;
    if (minPrice === undefined) onMove(to, quantity);
    else onMove(to, quantity, minPrice);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  // The panel opens with the keyboard on its first pick. (It only opens
  // with somewhere to go: Unsorted is always a box to sell into, Main always
  // a binder to come back to.)
  const ref = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);

  return (
    <form
      onSubmit={submit}
      onKeyDown={onKeyDown}
      aria-label={words.form(line)}
      className="basis-full rounded-md border border-dashed border-control bg-sheet p-3"
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <div>
          <label htmlFor={selectId} className={LABEL}>
            {words.pick}
          </label>
          <select
            id={selectId}
            ref={ref}
            className={SELECT}
            value={to}
            aria-describedby={note ? helpId : undefined}
            onChange={(e) => setChosen(e.target.value)}
          >
            {homes.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </div>
        {stack && (
          <Input
            label={words.quantity}
            type="number"
            inputMode="numeric"
            min={1}
            max={copy.quantity}
            step={1}
            value={Number.isFinite(quantity) ? quantity : ""}
            onChange={(e) => setQuantity(e.target.value === "" ? Number.NaN : Math.floor(Number(e.target.value)))}
            error={valid ? undefined : `Pick 1 to ${copy.quantity}.`}
            helperText={valid ? `of ${copy.quantity}` : undefined}
          />
        )}
      </div>
      {pricing && (
        // Its own row: the field beside its help on a wide drawer, the help
        // under it on a phone. The help says where the shown price came from.
        <div className="mt-3 grid gap-x-3 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <label className="block">
            <span className={LABEL}>Price</span>
            <span className="relative block">
              <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-ink-3">
                $
              </span>
              <Input
                ref={priceRef}
                bare
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={priceShown}
                onChange={(e) => setTyped(e.target.value)}
                aria-invalid={priceError ? true : undefined}
                aria-describedby={[priceError ? priceErrorId : null, priceHelpId].filter(Boolean).join(" ")}
                // `aria-invalid:` (class + attribute) outranks the primitive's own edge colour.
                className="w-full py-2 pr-3 pl-7 text-base tabular-nums aria-invalid:border-neon-yellow-text"
              />
            </span>
          </label>
          <div className="text-xs sm:pt-7">
            {/* Always rendered (an alert added already full may go unheard); empty, it takes no room. */}
            <p id={priceErrorId} role="alert" className={`text-neon-yellow-text ${priceError ? "mb-1" : ""}`}>
              {priceError}
            </p>
            <p id={priceHelpId} className="text-ink-3">
              {priceHelp}
            </p>
          </div>
          {/* NEO-1098: a press fills the field; the move still waits on its own button. */}
          {seenPrices(sales).length > 0 && (
            <div className="mt-1 space-y-1 sm:col-span-2">
              <SeenPriceButtons
                prices={sales}
                card={card}
                onFill={(cents) => {
                  setTyped((cents / 100).toFixed(2));
                  priceFilled();
                }}
              />
              <PriceCaveat place="form" />
            </div>
          )}
        </div>
      )}
      {heldForPrice && price?.hold && (
        <CommonPriceHold variantId={price.hold.variantId} title={price.hold.title} holdRef={holdRef} noteId={holdId} className="mt-3" />
      )}
      {note && (
        <p id={helpId} className="mt-2 text-xs text-ink-3">
          {note}
        </p>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className={`${QUIET_BUTTON} max-sm:min-h-11`}>
          {words.keep}
        </button>
        {/* aria-disabled, not disabled: the button stays focusable and says why it waits (submit refuses it). */}
        <NeonButton
          type="submit"
          variant="secondary"
          size="1"
          aria-disabled={!ready || undefined}
          aria-busy={priceLoading || undefined}
          // Why it waits on the price: the error, else what the help says (loading, or none set).
          aria-describedby={pricing ? (heldForPrice ? holdId : priceError ? priceErrorId : priceHelpId) : undefined}
          className="max-sm:min-h-11"
        >
          {words.go(stack && valid ? quantity : null)}
        </NeonButton>
      </div>
    </form>
  );
}
