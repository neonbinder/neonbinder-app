import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import NeonButton from "@/components/modules/NeonButton";
import { keyboardAwareCollision } from "@/lib/dnd/keyboard-aware-collision";
import CardFace from "../prototypes/_shared/CardFace";
import NoticeLine, { type Notice } from "../prototypes/p1/notice";
import { useReducedMotion, useWideDesk } from "../prototypes/p2/hooks";
import "../prototypes/p2/p2.css";
import { SPREAD_DROP_ID, stepCount, stepOfPage, usePageTurnKeys } from "./binders/BinderDesk";
import BinderSettingsDialog from "./binders/BinderSettingsDialog";
import BinderView from "./binders/BinderView";
import "./binders/binders.css";
import { BigBoxDesk } from "./binders/BigBoxDesk";
import BoxDesk, { TradeBox } from "./binders/BoxDesk";
import BoxListedToggle from "./binders/BoxListedToggle";
import BoxSortToggle from "./binders/BoxSortToggle";
import { useCrossingFocus } from "./binders/useCrossingFocus";
import { findOf } from "./binders/useBigBoxWindow";
import { DRAWER_PARAM } from "./drawerParams";
import {
  cardDragId,
  copyDragId,
  parseRowId,
  parseSlotId,
  pocketHop,
} from "./binders/dnd";
import EditContainerDialog, { type SettingsSay } from "./binders/EditContainerDialog";
import { EditLabelButton, PrintLabelLink } from "./binders/parts";
import FindCardsDialog from "./binders/FindCardsDialog";
import { useCardMap, useLabelHints } from "./binders/hooks";
import { labelOf, PLAIN_LABEL } from "./binders/label";
import LabelEditorDialog from "./binders/LabelEditorDialog";
import {
  binderLayout,
  binderPages,
  type CameoOf,
  cardPages,
  cardsOnPages,
  firstPocketVariant,
  followedChecklist,
  followedTally,
  guardPocket,
  movableCopies,
  NO_FILTERS,
  markOutside,
  pilePages,
  placementsOf,
  placesOf,
  placeWords,
  pocketFor,
  pocketsOf,
  rowName,
  setPages,
  slotOf,
  slotRefOf,
  soleCopyId,
  sortedPages,
  stackPages,
  orderWants,
  wantPages,
  type BinderLayout,
  type CardsById,
  type LayoutMode,
  type PageModel,
  type PileFilters,
  type Place,
  type SlotRef,
  type SortKey,
  type ViewKey,
} from "./binders/model";
import NewBinderDialog from "./binders/NewBinderDialog";
import {
  defaultLayout,
  openView,
  viewKey,
  type Tally,
} from "./binders/openView";
import { PRICE_LOADING_MESSAGE } from "./inventory/QuantityRow";
import PackTray, {
  AIMED_TARGET,
  TRAY_LIMIT,
  type Choosing,
  type MoveTarget,
  type SlotTarget,
} from "./binders/PackTray";
import Shelf, { InventoryShelf } from "./binders/Shelf";
import SmartFitsStatus from "./binders/SmartFitsStatus";
import { keepClearOfTray, trackInputModality } from "./binders/trayClear";
import { cameoNames, cameosOn } from "./cameo";
import { useSearchText } from "./catalog/search";
import { setLabel, shortCardName, variantLabel } from "./data/labels";
import {
  bindersOf,
  boxesOf,
  collectionCopiesOfCards,
  BIG_BOX_LINES,
  CONTAINER_COPIES_DEFAULT_LIMIT,
  emptyCopyDetails,
  inventoryCopiesOfCards,
  isWantedIn,
  OWNED_CARDS_DEFAULT_LIMIT,
  searchable,
  SET_CARDS_DEFAULT_LIMIT,
  systemContainer,
  useBigBox,
  useBinderNeeds,
  useCapabilities,
  useCards,
  useCollectionActions,
  useCommonPrices,
  useContainerCopies,
  useContainers,
  useCopiesOfCards,
  useDemoExtension,
  useListing,
  useOwnedCards,
  useOwnedSearch,
  useRuleMatches,
  useScope,
  useSearch,
  useSetCards,
  useSetSummary,
  useVariantCards,
  useWants,
  writeErrorMessage,
} from "./data/store";
import { MAX_SORTED_LINES } from "@/lib/collection/binder-rule";
import {
  isHome,
  type BinderSettingsPatch,
  type BinderSort,
  type Card,
  type CardId,
  type BigBoxFind,
  type CollectionTab,
  type Container,
  type ContainerLabel,
  type ContainerPatch,
  type Copy,
  type CopyId,
  type NewContainer,
  type Scope,
  type SmartRule,
} from "./data/types";
import { useCollectionParams, useGoToSide, useReplaceParams, useSetScope } from "./mode";
import { startWrite, usePageApi, type OpenCardOptions } from "./pageApi";
import type { GoToTabParams } from "./store";

/**
 * My Binders (NEO-350, on the shared store since NEO-359): a shelf of
 * spines (your binders, plus the special shelf: All my cards, Want List, Up
 * for Trade and the Inventory long box), an open binder of nine-pocket
 * pages, and the hunt tray, where
 * you look for a card: it shows where each copy lives and takes you there,
 * moves a copy into what is open, puts one up for trade, or adds a new one.
 * A card pressed in its sleeve slides out into the page's shared card drawer.
 *
 * Everything reads and writes through the store hooks (`./data/store`), so
 * the demo and the real collection run the same code. What is open lives on
 * the URL (`b=`, `set=`, `all=1`), pushed so Back steps out of it; opening
 * a binder scopes the whole page to it on the same push.
 *
 * The same desk is My Boxes on the inventory side (`surface="inventory"`,
 * `/inventory?tab=boxes`, NEO-364): the box shelf (Unsorted first), an open
 * box of five rows (`b=`), and the Up for Trade pile drawn as a box, with
 * the hunt tray only while one of those is open. See `DeskSurface`.
 *
 * Every drag has a button or a key that does the same thing: Slot in / Move
 * here / Put here in the tray, Up for trade, a box card's row picker and
 * Alt+arrows, and the keyboard sensor's pocket hop.
 */

/**
 * Which screen the desk is on (NEO-359, Jason: "Inventory is things for
 * sale and My Collection is things that are for your collection. They
 * should not mix on the screens"):
 *
 * - `"collection"`: My Binders (`/collection?tab=binders`). Binders only:
 *   Main, your binders, the special shelf. A box id on the URL (`b=`,
 *   Unsorted included) goes to My Boxes instead, in place of the entry.
 * - `"inventory"`: My Boxes (`/inventory?tab=boxes`). Boxes only: Unsorted,
 *   your boxes, an open box (`b=<boxId>`). A binder id goes to My Binders.
 *   The hunt tray lists box places only (`inventoryCopiesOfCards`), and Move
 *   here moves between boxes: a binder copy goes up for sale only through
 *   the card drawer's Sell.
 *
 * The Up for Trade pile is both screens' (the one pile that spans the
 * sides): a binder from My Binders, a box from My Boxes (`TradeBox`).
 */
export type DeskSurface = "collection" | "inventory";

export interface MyBindersTabProps {
  /** The collection's My Binders (default), or the Inventory tab. */
  surface?: DeskSurface;
  openCard: (cardId: CardId, opts?: OpenCardOptions) => void;
  goToTab: (tab: CollectionTab, p?: GoToTabParams) => void;
  notify: (message: string, undo?: () => void) => void;
  /** The page's status line: the tray shows it, so it never floats over the search box. */
  notice: Notice | null;
  onUndo: () => void;
  onDismissNotice: () => void;
}

/** The tray asks for the copies of this many catalog hits (and of this many owned cards) at once (one store chunk). */
const TRAY_COPIES = 50;

const NO_CARDS: Card[] = [];

/** An owned card waiting on "which copy?", and where it was dropped (a pocket or row). */
type Pending = Choosing & { slot: number | null };

interface OwnedPile {
  cards: CardsById;
  copies: Copy[];
  total: number;
  truncated: boolean;
}

/** A home that is a box: the sale table. */
function isBoxHome(c: Container | undefined): boolean {
  return !!c && c.kind === "box" && isHome(c);
}

export default function MyBindersTab({
  surface = "collection",
  openCard,
  goToTab,
  notify,
  notice,
  onUndo,
  onDismissNotice,
}: MyBindersTabProps) {
  const inventory = surface === "inventory";
  const containers = useContainers();
  const capabilities = useCapabilities();
  const demo = useDemoExtension();
  const actions = useCollectionActions();
  const pageApi = usePageApi();
  const { run } = pageApi;
  const scope = useScope();
  const wants = useWants();
  const wide = useWideDesk();
  const reducedMotion = useReducedMotion();

  // -- what is open ---------------------------------------------------------
  const [params, setParams] = useCollectionParams();
  const replaceParams = useReplaceParams();
  const setScope = useSetScope();
  const b = params.get("b");
  const s = params.get("set");
  let view: ViewKey | null = null;
  // While the shelf loads, an open binder on the URL stays open (it says so);
  // once it is in, an unknown or deleted one falls back to the shelf. Each
  // screen opens only its own: a box on My Boxes, anything else here; the
  // Up for Trade pile on both.
  const named = b ? containers?.find((c) => c.id === b) : undefined;
  const ownsIt = (c: Container) =>
    c.system === "trade" || (inventory ? isBoxHome(c) : !isBoxHome(c));
  if (b && (!containers || (named && ownsIt(named))))
    view = { kind: "binder", binderId: b };
  else if (!inventory && s) view = { kind: "set", setId: s };
  else if (!inventory && params.get("all")) view = { kind: "all" };
  const viewId = view ? viewKey(view) : "shelf";

  // A link to the other side's container (a box here, a binder on My Boxes)
  // goes there, in place of this entry, so Back skips it. A store with no
  // inventory just shows the shelf for a box id.
  const goToSide = useGoToSide();
  const elsewhere: { side: DeskSurface; tab: CollectionTab; b: string } | null =
    named && !ownsIt(named) && (inventory || capabilities.inventory)
      ? inventory
        ? { side: "collection", tab: "binders", b: named.id }
        : { side: "inventory", tab: "boxes", b: named.id }
      : null;
  const elsewhereSide = elsewhere?.side ?? null;
  const elsewhereTab = elsewhere?.tab ?? null;
  const elsewhereId = elsewhere?.b ?? null;
  useEffect(() => {
    if (elsewhereSide && elsewhereTab && elsewhereId)
      goToSide(elsewhereSide, { tab: elsewhereTab, b: elsewhereId }, { replace: true });
  }, [elsewhereSide, elsewhereTab, elsewhereId, goToSide]);
  // Only where `:focus-visible` is missing: what tells keepClearOfTray a press from a key.
  useEffect(() => trackInputModality(), []);
  const container =
    view?.kind === "binder"
      ? containers?.find((c) => c.id === view.binderId)
      : undefined;
  const isWant = container?.system === "want";
  const isTrade = container?.system === "trade";
  /** The Up for Trade pile opened from My Boxes: drawn as a box, with no rows. */
  const isTradeBox = inventory && isTrade;
  const isSmart = !!container?.rule;
  const isBox = !!container && container.kind === "box" && isHome(container);
  // NEO-370: a box's "Listed on marketplaces"; absent in a store that lists nowhere (the demo).
  const listing = useListing();
  const homeOpen = isHome(container) ? container : undefined;

  const [stepState, setStepState] = useState<{ view: string; at: number }>({
    view: "shelf",
    at: 0,
  });
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [sort, setSort] = useState<SortKey>("checklist");
  const [filters, setFilters] = useState<PileFilters>(NO_FILTERS);
  const [query, setQuery] = useState("");
  const [aimed, setAimed] = useState<SlotRef | null>(null);
  const [dialog, setDialog] = useState<
    "new" | "label" | "edit" | "settings" | "boxSettings" | "find" | null
  >(null);
  // Which dialog is open as a write lands (a toggle's answer comes after the press).
  const dialogRef = useRef(dialog);
  useEffect(() => {
    dialogRef.current = dialog;
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  /** The pocket a hunt led to: ringed (and focused) until the binder closes. */
  const [found, setFound] = useState<SlotRef | null>(null);
  /** The box line item a hunt led to. */
  const [foundCopy, setFoundCopy] = useState<CopyId | null>(null);
  /**
   * NEO-815: the same hunt, as a big box needs it (the copy's row, set and variant, and the card for the drawer
   * to open on if the copy is not reached).
   */
  const [bigFind, setBigFind] = useState<{ find: BigBoxFind; card: Card } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [allPile, setAllPile] = useState<OwnedPile | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const deskRef = useRef<HTMLDivElement>(null);

  // NEO-362: no layout toggle. A binder that keeps itself sorted is drawn
  // in order (no pockets to aim at or drag between); every other view has
  // its one layout.
  const binderSettings =
    capabilities.binderSettings &&
    !!homeOpen &&
    homeOpen.kind === "binder" &&
    !isSmart;
  const keptSorted = binderSettings ? (homeOpen?.settings?.sort ?? null) : null;
  const mode: LayoutMode = keptSorted
    ? "stack"
    : view
      ? defaultLayout(view, container)
      : "stack";
  // NEO-815: a box (not the Up for Trade pile, which is no home) reads itself whole up to BIG_BOX_LINES lines; one more
  // line and it is a big box, drawn as piles (`useBigBox`), and the whole read is dropped.
  const openBox = isBox;
  const defaultLimit =
    view?.kind === "set"
      ? SET_CARDS_DEFAULT_LIMIT
      : view?.kind === "all"
        ? OWNED_CARDS_DEFAULT_LIMIT
        : openBox
          ? BIG_BOX_LINES + 1
          : CONTAINER_COPIES_DEFAULT_LIMIT;
  const boxSorted = isBox && container?.sortBySet === true;
  // A sorted binder is drawn whole, so all of it is read (up to the most
  // lines one may hold sorted); so is one whose settings are open, for Sort now.
  const limit =
    keptSorted || (binderSettings && dialog === "settings")
      ? Math.max(limits[viewId] ?? defaultLimit, MAX_SORTED_LINES)
      : (limits[viewId] ?? defaultLimit);
  const more = () => setLimits((l) => ({ ...l, [viewId]: limit + defaultLimit }));

  // -- big or small (NEO-815, D2) ------------------------------------------------
  // Big when the stored count says more than BIG_BOX_LINES lines. A box that crosses
  // the line while it is open becomes big at once, and a small read that comes back with more than BIG_BOX_LINES
  // lines is big too. Dropping back under the line stays big until the box is closed and opened again.
  const boxId = isBox && container ? container.id : null;
  const countBig = !!container && isBox && !!container.count && container.count.lines > BIG_BOX_LINES;
  const [bigFor, setBigFor] = useState<string | null>(null);
  if (bigFor !== null && bigFor !== (view?.kind === "binder" ? view.binderId : null)) setBigFor(null);
  const bigWanted = boxId !== null && (countBig || bigFor === boxId);
  // The card drawer: each time it closes, the spread pile is read again (an edit there may have moved a line).
  const drawerOpen = params.get(DRAWER_PARAM) !== null;
  const [drawer, setDrawer] = useState({ open: drawerOpen, closes: 0 });
  if (drawer.open !== drawerOpen) setDrawer({ open: drawerOpen, closes: drawer.closes + (drawerOpen ? 0 : 1) });
  const bigBox = useBigBox(bigWanted ? boxId : null, { sorted: boxSorted, find: bigFind?.find ?? null, refresh: drawer.closes });
  // A store with no big boxes (the demo) answers null, and the box is read whole whatever its count says.
  const big = bigWanted && bigBox !== null;
  if (bigWanted && boxId !== null && bigFor !== boxId) setBigFor(boxId);

  // -- what the open view reads ----------------------------------------------
  const listId = container && !isWant && !big ? container.id : null;
  const listPage = useContainerCopies(listId, { limit });
  const listCopies = listPage?.copies;
  // A small box that reads past BIG_BOX_LINES lines is a big one after all.
  if (isBox && !big && boxId !== null && bigFor !== boxId && listCopies && listCopies.length > BIG_BOX_LINES) setBigFor(boxId);
  // A box reads itself in 200-line pages: until the last lands it is still loading.
  const boxLoading = isBox && !big && !!listCopies && !!listPage?.truncated;
  const deskCopies = big ? bigBox?.window?.copies : listCopies;
  const wantIds = useMemo(
    () => (isWant && wants ? wants.map((w) => w.cardId) : null),
    [isWant, wants],
  );
  const listCardIds = useMemo(
    () => (listCopies ? listCopies.map((c) => c.cardId) : null),
    [listCopies],
  );
  const cards = useCardMap(isWant ? wantIds : listId ? listCardIds : null, isBox ? viewId : undefined);
  // The Want List pages like a set: every want's card is read (for the
  // order), but copies only for the wants on screen, `limit` at a time.
  const orderedWants = useMemo(
    () =>
      isWant && wants && containers && cards
        ? orderWants(wants, containers, cards)
        : null,
    [isWant, wants, containers, cards],
  );
  const shownWants = useMemo(
    () => orderedWants?.slice(0, limit) ?? null,
    [orderedWants, limit],
  );
  const shownWantIds = useMemo(
    () => shownWants?.map((w) => w.cardId) ?? null,
    [shownWants],
  );
  // Every collection read below drops copies in a box (`collectionCopiesOfCards`):
  // a card held only in a box reads as not had here (NEO-359).
  const wantHeld = useCopiesOfCards(
    shownWantIds && shownWantIds.length ? shownWantIds : null,
  );
  const wantCopies = useMemo(() => collectionCopiesOfCards(wantHeld), [wantHeld]);
  const wantsTruncated =
    !!orderedWants && !!shownWants && orderedWants.length > shownWants.length;

  // A binder whose numbered pockets follow a checklist: Need sleeves for the gaps.
  const pocketVariant =
    homeOpen && homeOpen.kind === "binder" && listCopies
      ? firstPocketVariant(listCopies)
      : null;
  const checklist = useVariantCards(pocketVariant);
  const followed = useMemo(
    () =>
      listCopies && pocketVariant
        ? followedChecklist(listCopies, checklist)
        : null,
    [listCopies, pocketVariant, checklist],
  );
  const followedIds = useMemo(
    () => followed?.map((c) => c.id) ?? null,
    [followed],
  );
  const followedHeld = useCopiesOfCards(followedIds);
  const followedCopies = useMemo(
    () => collectionCopiesOfCards(followedHeld),
    [followedHeld],
  );
  const ownedAnywhere = (id: CardId) =>
    (followedCopies?.[id] ?? []).some((c) => c.quantity > 0);

  // NEO-362: the binder's settings, its defaults resolved; the cards its
  // empty slots stand for; and, for a smart binder, which of its cards its
  // rule still takes in.
  const layout: BinderLayout | null = binderSettings
    ? binderLayout(homeOpen, !!followed)
    : null;
  const needs = useBinderNeeds(
    layout?.emptySlots && (layout.sort || dialog === "settings")
      ? homeOpen!.id
      : null,
  );
  const matches = useRuleMatches(
    binderSettings && homeOpen?.smartRule ? homeOpen.id : null,
    homeOpen?.smartRule ? listCardIds : null,
  );
  const fits = matches ? (id: CardId) => matches.fits.has(id) : undefined;
  // NEO-528 — a card the rule takes in only as a cameo: one it holds
  // (`matches`), or an empty slot's (`needs`). Who is pictured, else undefined.
  const smartRule = homeOpen?.smartRule;
  const cameoOf: CameoOf | undefined =
    smartRule && cameosOn(smartRule)
      ? (card) =>
          matches?.secondary.has(card.id) || needs?.secondary.has(card.id)
            ? cameoNames(card, smartRule)
            : undefined
      : undefined;

  // NEO-410 — a smart binder's empty-slot status line (`SmartFitsStatus`).
  const fitsWatched = !!(homeOpen?.smartRule && layout?.sort && layout.emptySlots);

  const setId = view?.kind === "set" ? view.setId : null;
  const setSummary = useSetSummary(setId);
  const setCards = useSetCards(setId, { limit });
  const setCardIds = useMemo(
    () => setCards?.cards.map((c) => c.id) ?? null,
    [setCards],
  );
  const setHeld = useCopiesOfCards(setCardIds);
  const setCopies = useMemo(() => collectionCopiesOfCards(setHeld), [setHeld]);

  // -- the pages --------------------------------------------------------------
  let pages: PageModel[] = [];
  let loading = false;
  let truncated = false;
  if (view?.kind === "set") {
    if (setCards) pages = setPages(setCards.cards, setCopies, mode);
    loading = !setCards;
    truncated = !!setCards?.truncated;
  } else if (view?.kind === "all") {
    if (allPile)
      pages = pilePages(allPile.copies, allPile.cards, sort, filters);
    loading = !allPile;
    truncated = !!allPile?.truncated;
  } else if (isWant) {
    if (shownWants && cards && containers)
      pages = wantPages({
        wants: shownWants,
        containers,
        cards,
        copiesByCard: wantCopies,
      });
    loading = !wants || !cards;
    truncated = wantsTruncated;
  } else if (isTradeBox) {
    loading = !listCopies || !cards;
  } else if (container && !isBox) {
    if (listCopies && cards) {
      if (isSmart) pages = cardPages(listCopies, cards);
      else if (isTrade) pages = stackPages(listCopies, cards);
      else if (layout?.sort)
        pages = sortedPages({
          copies: listCopies,
          cards,
          sort: layout.sort,
          emptySlots: layout.emptySlots,
          needs: needs?.cards,
          heldElsewhere: needs?.held,
          fits,
          cameo: cameoOf,
        });
      else
        pages = markOutside(
          binderPages({
            binderId: container.id,
            copies: listCopies,
            cards,
            followed,
            // Empty slots off: no Need sleeves, even on a followed checklist.
            ownedAnywhere:
              layout && !layout.emptySlots ? () => true : ownedAnywhere,
          }),
          fits,
          cameoOf,
        );
    }
    loading =
      !listCopies ||
      !cards ||
      (!!layout?.sort && layout.emptySlots && !needs);
    truncated = !!listPage?.truncated;
  } else if (isBox) {
    loading = big ? !bigBox : !listCopies || !cards;
  } else if (view?.kind === "binder") {
    loading = true; // the shelf is still coming in
  }
  const listIds = cardsOnPages(pages);
  const steps = stepCount(pages.length, wide);
  const at = stepState.view === viewId ? Math.min(stepState.at, steps - 1) : 0;
  const turn = (to: number) => {
    const next = Math.max(0, Math.min(to, steps - 1));
    setStepState({ view: viewId, at: next });
    // A browsed set pages in from the store as the collector nears the end.
    // So does the Want List.
    if ((view?.kind === "set" || isWant) && truncated && next >= steps - 2)
      more();
  };

  // -- the cover --------------------------------------------------------------
  const hints = useLabelHints(container ?? null);
  const label: ContainerLabel =
    view?.kind === "all"
      ? labelOf("all")
      : container
        ? labelOf(container, hints)
        : PLAIN_LABEL;
  const tally: Tally = { have: null, need: null, cards: null };
  if (view?.kind === "set") {
    if (setCards && !setCards.truncated) {
      const have = setCards.cards.filter((c) =>
        (setCopies?.[c.id] ?? []).some((x) => x.quantity > 0),
      ).length;
      tally.have = setCopies ? have : null;
      tally.need = setCopies ? setCards.cards.length - have : null;
    }
    tally.cards = setSummary ? setSummary.totalCards : null;
  } else if (view?.kind === "all") {
    tally.cards = allPile ? allPile.total : null;
  } else if (isWant && wants) {
    // Landed / still needed only once every want's copies are in (a long
    // list pages in; until then, unknown, never a guess from one page).
    const all = shownWants && !wantsTruncated ? shownWants : null;
    const landed =
      all && (wantCopies || all.length === 0)
        ? all.filter((w) =>
            (wantCopies?.[w.cardId] ?? []).some((c) => c.quantity > 0),
          ).length
        : null;
    tally.have = landed;
    tally.need = landed === null || !all ? null : all.length - landed;
    tally.cards = wants.length;
  } else if (container) {
    tally.cards = container.count?.copies ?? null;
    if (layout?.sort && layout.emptySlots && needs && listCopies) {
      // Sorted with empty slots: the sleeves still to fill.
      if (!needs.truncated && !listPage?.truncated) {
        const held = new Set(listCopies.map((c) => c.cardId));
        if (!cameoOf) {
          tally.have = held.size;
          tally.need = needs.cards.length;
        } else if (matches) {
          // NEO-528 — two counts: the cards it takes in on their own players,
          // and the cameos, each "have, need" on its own.
          const cameoHave = [...held].filter((id) => matches.secondary.has(id)).length;
          const cameoNeed = needs.cards.filter((c) => needs.secondary.has(c.id)).length;
          tally.have = held.size - cameoHave;
          tally.need = needs.cards.length - cameoNeed;
          tally.cameos = { have: cameoHave, need: cameoNeed };
        }
      }
    } else if (followed && listCopies && followedCopies) {
      const t = followedTally(listCopies, followed, ownedAnywhere);
      tally.have = t.have;
      tally.need = t.need;
    }
  }
  const open = view
    ? openView({
        view,
        container,
        set: setSummary?.set,
        mode,
        layout,
        tally,
        label,
        describeRule: demo?.describeRule,
        share: capabilities.shareLinks ? "live" : capabilities.share ? "example" : null,
        side: surface,
      })
    : null;
  const status = loading
    ? view?.kind === "set" && setSummary === null
      ? "That set isn't in the catalog anymore."
      : "Pulling it off the shelf…"
    : isBox || isTradeBox
      ? ""
      : undefined;

  // -- opening ----------------------------------------------------------------
  const goTo = (next: ViewKey | null, scopeTo?: Scope) => {
    setAimed(null);
    setFound(null);
    setFoundCopy(null);
    setBigFind(null);
    setPending(null);
    if (inventory) {
      // The inventory never narrows, so a box opened here sets no scope.
      const p = new URLSearchParams({ tab: "boxes" });
      if (next?.kind === "binder") p.set("b", next.binderId);
      setParams(p);
      return;
    }
    const p = new URLSearchParams({ tab: "binders" });
    if (next?.kind === "binder") p.set("b", next.binderId);
    if (next?.kind === "set") p.set("set", next.setId);
    if (next?.kind === "all") p.set("all", "1");
    // Opening scopes the page to it on the same push: a home to itself,
    // anything else that is a container (and All my cards) to everything.
    // A set to browse, or the shelf, keeps the scope.
    let to: Scope | null = scopeTo ?? null;
    if (!to && next?.kind === "binder")
      to = isHome(containers?.find((c) => c.id === next.binderId))
        ? next.binderId
        : "all";
    if (!to && next?.kind === "all") to = "all";
    if (to) p.set("scope", to);
    setParams(p);
  };

  // Focus follows the view: into one, its heading (and on a wide screen the
  // desk above the tray); back on the shelf, the spine just closed.
  const shownView = useRef(viewId);
  useEffect(() => {
    const prev = shownView.current;
    if (prev === viewId) return;
    shownView.current = viewId;
    if (viewId === "shelf") {
      const root = rootRef.current;
      const spine = root?.querySelector<HTMLElement>(
        `[data-spine="${CSS.escape(prev)}"]`,
      );
      (
        spine ?? root?.querySelector<HTMLElement>("[data-shelf-heading]")
      )?.focus();
      return;
    }
    headingRef.current?.focus({ preventScroll: true });
    if (wide)
      deskRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
    else rootRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
  }, [viewId, wide]);

  // A hunt that found a pocket hands focus to it once its page is drawn.
  const drawn = pages.length;
  useEffect(() => {
    if (!found) return;
    const el = rootRef.current?.querySelector<HTMLElement>(
      '[data-found="true"]',
    );
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest", behavior: "auto" });
  }, [found, viewId, drawn]);

  // PageUp / PageDown turn pages while something is open, unless focus is in
  // a field or somewhere else entirely (the card drawer, a dialog).
  usePageTurnKeys(view !== null && dialog === null, rootRef, (delta) =>
    setStepState({
      view: viewId,
      at: Math.max(0, Math.min(at + delta, steps - 1)),
    }),
  );

  // -- the hunt -----------------------------------------------------------------
  const settled = useSearchText(query);
  const search = useSearch(searchable(settled) ? settled : "");
  // NEO-794: what you hold comes from your own copies, never from the capped
  // catalog page. Binders look at binders, boxes at boxes; Up for Trade at both.
  const ownedSearch = useOwnedSearch(settled, {
    side: isTrade ? "any" : inventory ? "inventory" : "collection",
  });
  const trimmed = query.trim();
  const allHits = searchable(settled) ? search?.cards : NO_CARDS;
  const trayHits = useMemo(() => allHits?.slice(0, TRAY_COPIES), [allHits]);
  // Owned cards on the catalog page first, in catalog rank; the rest newest touched.
  const ownedIds = useMemo(() => {
    if (!ownedSearch || !trayHits) return undefined;
    const heldIds = new Set(ownedSearch.cardIds);
    const onPage = trayHits.filter((c) => heldIds.has(c.id)).map((c) => c.id);
    const placed = new Set(onPage);
    return [...onPage, ...ownedSearch.cardIds.filter((id) => !placed.has(id))];
  }, [ownedSearch, trayHits]);
  // The tray lists the first few; the rest are counted.
  const ownedShown = useMemo(() => ownedIds?.slice(0, TRAY_COPIES), [ownedIds]);
  const offPageIds = useMemo(() => {
    if (!ownedShown || !trayHits) return null;
    const onPage = new Set(trayHits.map((c) => c.id));
    return ownedShown.filter((id) => !onPage.has(id));
  }, [ownedShown, trayHits]);
  const offPageCards = useCards(offPageIds);
  const ownedCards = useMemo(() => {
    if (!ownedShown || !trayHits || !offPageIds || !offPageCards) return undefined;
    const byId = new Map<string, Card>(trayHits.map((c) => [c.id, c]));
    offPageIds.forEach((id, i) => {
      const card = offPageCards[i];
      if (card) byId.set(id, card);
    });
    return ownedShown.map((id) => byId.get(id)).filter((c): c is Card => c !== undefined);
  }, [ownedShown, trayHits, offPageIds, offPageCards]);
  // NEO-844: a catalog card goes into a box only with the common price for its
  // variant. My Boxes reads the prices of the cards the tray shows (and of the
  // one a held add names), never the whole catalog; binders read none.
  const [priceHold, setPriceHold] = useState<{ card: Card; title: string } | null>(null);
  const priceVariantIds = useMemo(() => {
    if (!inventory) return null;
    const ids = new Set<string>();
    for (const c of trayHits?.slice(0, TRAY_LIMIT) ?? []) if (!c.own) ids.add(c.variant.id);
    for (const c of ownedCards?.slice(0, TRAY_LIMIT) ?? []) if (!c.own) ids.add(c.variant.id);
    if (priceHold && !priceHold.card.own) ids.add(priceHold.card.variant.id);
    return ids.size > 0 ? [...ids] : null;
  }, [inventory, trayHits, ownedCards, priceHold]);
  const commonPrices = useCommonPrices(priceVariantIds);
  const trayIds = useMemo(() => {
    if (!trayHits || !ownedShown) return null;
    return [...new Set([...trayHits.map((c) => c.id), ...ownedShown])];
  }, [trayHits, ownedShown]);
  // Each side's hunt lists only its own places (hard line, NEO-364): My
  // Binders never a box (a card for sale is the inventory's), My Boxes never
  // a binder. The Up for Trade pile is the exception on both: trade spans
  // the sides, so its tray flags a copy wherever it lives.
  const huntCopies = useCopiesOfCards(
    trayIds && trayIds.length ? trayIds : null,
  );
  const trayCopies = useMemo(
    () =>
      isTrade
        ? huntCopies
        : inventory
          ? inventoryCopiesOfCards(huntCopies)
          : collectionCopiesOfCards(huntCopies),
    [inventory, isTrade, huntCopies],
  );
  const trayTruncated =
    !!search?.truncated ||
    (allHits?.length ?? 0) > TRAY_COPIES ||
    ownedSearch?.complete === false;
  const mine = (cardId: CardId) =>
    (trayCopies?.[cardId] ?? []).filter((c) => c.quantity > 0);
  /**
   * The copies this screen moves: each side its own. My Boxes moves a box's
   * between boxes, My Binders a binder's between binders. Crossing (up for
   * sale, or off it) is the card drawer's Sell / Take off sale, never a drag
   * in passing.
   */
  const canMoveCopy = (copy: Copy) =>
    inventory ? copy.homeKind === "box" : copy.homeKind !== "box";
  const movable = (copies: readonly Copy[], to: string) =>
    movableCopies(copies, to).filter(canMoveCopy);

  // -- writes -------------------------------------------------------------------
  const main = systemContainer(containers, "main");
  /**
   * Where a plain add goes: on My Boxes, Unsorted (the inventory's Main); in
   * My Binders, the page's scope when that is a home, else Main.
   */
  const scopeHome = inventory
    ? systemContainer(containers, "unsorted")
    : ((scope !== "all"
        ? containers?.find((c) => c.id === scope && isHome(c))
        : undefined) ?? main);
  const containerOf = (id: string) => containers?.find((c) => c.id === id);

  const whereIn = (home: Container, slot: number | undefined | null) => {
    if (slot === undefined || slot === null) return "";
    if (home.kind === "box") return `, ${rowName(slot)}`;
    const ref = slotRefOf(home.id, slot);
    return `, page ${ref.page + 1}, pocket ${ref.slot + 1}`;
  };

  const jumpTo = (slot: number) => {
    if (homeOpen && homeOpen.kind === "binder" && mode === "pockets")
      turn(stepOfPage(slotRefOf(homeOpen.id, slot).page, wide));
  };

  /**
   * NEO-844: a catalog card goes into a box only with the common price for its
   * variant (`COMMON_PRICE_NEEDED`). Every way this screen files a new copy
   * (Slot in, Put here, Add another, a drop on a row or the box, the keyboard
   * drag) comes through `addCopy`, so it is held there: the status line says
   * why, the note and the choices open by the tray, and the collector presses
   * again once the price is set (nothing retries by itself). Binders, the
   * collector's own cards and moves never come here. While the price is still
   * loading nothing is added either; the same words as the box rows use.
   */
  const heldForPrice = (card: Card, home: Container): boolean => {
    if (home.kind !== "box" || card.own) return false;
    const price = commonPrices === undefined ? undefined : (commonPrices[card.variant.id] ?? null);
    if (price === undefined) {
      notify(PRICE_LOADING_MESSAGE);
      return true;
    }
    if (price !== null) return false;
    const title = `${setLabel(card.set)} ${variantLabel(card.variant)}`;
    notify(`Set a common price for ${title} first.`);
    setPriceHold({ card, title });
    return true;
  };
  // Set (or put aside): the note goes, and the keyboard goes back to the press.
  const holdOpen =
    priceHold && typeof commonPrices?.[priceHold.card.variant.id] !== "number" ? priceHold : null;

  /** One new copy into a home (at a pocket or row), said the way the page says Have. */
  const addCopy = (
    card: Card,
    home: Container,
    slot?: number,
    savedFor?: Card | null,
  ) => {
    if (heldForPrice(card, home)) return Promise.resolve(null);
    if (priceHold) setPriceHold(null);
    const details = {
      ...emptyCopyDetails(),
      homeId: home.id,
      ...(slot === undefined ? {} : { slot }),
    };
    const why = savedFor
      ? ` (that pocket's saved for ${shortCardName(savedFor)})`
      : "";
    return run(
      () => actions.addLineItem(card, details),
      () =>
        `Added ${shortCardName(card)} to ${home.name}${whereIn(home, slot)}${why}`,
    );
  };

  const justAdd = (card: Card) => {
    if (scopeHome) void addCopy(card, scopeHome);
  };

  /** A new copy into an aimed or dropped pocket of the open binder. */
  const placeIn = (card: Card, ref: SlotRef) => {
    if (!homeOpen || ref.binderId !== homeOpen.id) return justAdd(card);
    const copies = listCopies ?? [];
    const guarded = guardPocket(copies, slotOf(ref), card, followed);
    if (pocketsOf(copies).has(guarded.slot)) {
      notify(
        `That pocket's full. Pick an empty one for ${shortCardName(card)}.`,
      );
      return;
    }
    setAimed(null);
    jumpTo(guarded.slot);
    void addCopy(card, homeOpen, guarded.slot, guarded.savedFor);
  };

  /** A new copy filed in a home: the open binder's next pocket when it is laid out, else the server's pick (a binder's first open pocket). */
  const fileIn = (card: Card, target: Container) => {
    if (
      homeOpen?.id === target.id &&
      target.kind === "binder" &&
      mode === "pockets" &&
      listCopies
    ) {
      const slot = pocketFor(listCopies, card, followed);
      jumpTo(slot);
      void addCopy(card, target, slot);
      return;
    }
    void addCopy(card, target);
  };

  const addWant = (card: Card) => {
    if (isWantedIn(wants, card.id, "all")) {
      notify(`${shortCardName(card)} is already on your Want List.`);
      return;
    }
    void run(
      () => actions.setWant(card.id, null, true),
      () => `${shortCardName(card)} is on your Want List. Happy hunting!`,
    );
  };

  // -- moving a copy you own ----------------------------------------------------------
  const moveTarget = homeOpen ?? null;
  const moves = (card: Card) =>
    !!moveTarget && movable(mine(card.id), moveTarget.id).length > 0;

  /** Moves this copy into the open home: the pocket or row given, the aimed pocket, or its own. */
  const moveInto = (card: Card, copy: Copy, dropped: number | null) => {
    if (!moveTarget) return;
    let slot: number | null = dropped;
    let savedFor: Card | null = null;
    if (moveTarget.kind === "binder") {
      if (slot === null && aimed && aimed.binderId === moveTarget.id)
        slot = slotOf(aimed);
      const copies = listCopies ?? [];
      if (slot !== null) {
        const guarded = guardPocket(copies, slot, card, followed);
        slot = guarded.slot;
        savedFor = guarded.savedFor;
        if (pocketsOf(copies).has(slot)) {
          notify(
            `That pocket's full. Pick an empty one for ${shortCardName(card)}.`,
          );
          return;
        }
      } else if (mode === "pockets") {
        slot = pocketFor(copies, card, followed);
      }
    }
    setAimed(null);
    setPending(null);
    if (slot !== null) jumpTo(slot);
    const from = copy.homeName ? ` from ${copy.homeName}` : "";
    const why = savedFor
      ? ` (that pocket's saved for ${shortCardName(savedFor)})`
      : "";
    void run(
      () =>
        actions.moveCopy(copy, moveTarget.id, slot === null ? {} : { slot }),
      () =>
        `Moved ${shortCardName(card)}${from} to ${moveTarget.name}${whereIn(moveTarget, slot)}${why}.`,
    );
  };

  /** "Move here", or a drop: straight away with one copy to move, else ask which. */
  const askMove = (card: Card, dropped: number | null) => {
    if (!moveTarget) return;
    const list = movable(mine(card.id), moveTarget.id);
    if (list.length === 0) return;
    if (list.length === 1) return moveInto(card, list[0], dropped);
    setPending({ card, verb: "move", slot: dropped });
  };

  const putUpForTrade = (card: Card, copy: Copy) => {
    setPending(null);
    void run(
      () => actions.setTrade(copy, true),
      () =>
        `${shortCardName(card)} is up for trade. It stays in ${copy.homeName ?? "its binder"}.`,
    );
  };

  /** A binder open in pockets (Main included): its cards can be moved between pockets. */
  const rearrange =
    !!homeOpen && homeOpen.kind === "binder" && mode === "pockets";

  /** A card already in the open binder, into another (empty) pocket of it. */
  const shiftTo = async (copy: Copy, to: number) => {
    if (!homeOpen) return;
    const card = cards?.get(copy.cardId);
    const name = card ? shortCardName(card) : "That card";
    jumpTo(to);
    const result = await run(
      () => actions.placeCopy(copy, to),
      () => `Moved ${name} to ${whereIn(homeOpen, to).slice(2)}.`,
    );
    if (result) setFound(slotRefOf(homeOpen.id, to));
  };

  /** Alt+Left / Alt+Right on a card: the open pocket before or after it. */
  const shift = (copy: Copy, from: SlotRef, dir: -1 | 1) => {
    const taken = new Set(
      pages
        .flatMap((p) => p.pockets)
        .filter((pk) => pk.content.kind === "have" && pk.slot)
        .map((pk) => slotOf(pk.slot!)),
    );
    let to = slotOf(from) + dir;
    while (to >= 0 && taken.has(to)) to += dir;
    if (to < 0) {
      const card = cards?.get(copy.cardId);
      notify(
        `There's no open pocket before ${card ? shortCardName(card) : "that card"}.`,
      );
      return;
    }
    void shiftTo(copy, to);
  };

  /** Into a row of the open box (or out of every row). Resolves with the line it is now. */
  const placeInBox = async (
    copy: Copy,
    row: number | null,
  ): Promise<CopyId | null> => {
    const card = (big ? bigBox?.window?.cards : cards)?.get(copy.cardId);
    const name = card ? shortCardName(card) : "That card";
    const result = await run(
      () => actions.placeCopy(copy, row),
      () =>
        row === null
          ? `${name} is out of its row.`
          : `${name} is in ${rowName(row)}.`,
    );
    // A big box's spread pile drops the line at once and reads itself again.
    if (result) bigBox?.moved(copy.id);
    return result?.copyId ?? null;
  };

  /** Go where a copy lives: the pocket or box row, ringed, or the drawer on that copy. */
  const findAt = (card: Card, place: Place) => {
    const home = containerOf(place.homeId);
    // The other screen's: a box from My Binders, a binder from Inventory.
    // The card drawer opens on it here, and says where it lives.
    const target =
      home && (inventory ? isBoxHome(home) : !isBoxHome(home))
        ? home
        : undefined;
    if (target && place.pocket && target.kind === "binder") {
      const ref: SlotRef = {
        binderId: target.id,
        page: place.pocket.page,
        slot: place.pocket.slot,
      };
      if (container?.id !== target.id)
        goTo({ kind: "binder", binderId: target.id });
      // A binder that keeps itself sorted draws its cards in order, not by
      // the pocket stored: say where to look instead of ringing a pocket.
      if (capabilities.binderSettings && target.settings?.sort) {
        setQuery("");
        notify(
          `Found ${shortCardName(card)} in ${target.name}. It keeps itself sorted by ${target.settings.sort}.`,
        );
        return;
      }
      setStepState({ view: target.id, at: stepOfPage(ref.page, wide) });
      setFound(ref);
      // Found it: fold the results away so the ringed pocket is in view.
      setQuery("");
      notify(`Found ${shortCardName(card)}: ${placeWords(place)}.`);
      return;
    }
    if (target && place.box) {
      if (container?.id !== target.id)
        goTo({ kind: "binder", binderId: target.id });
      setFoundCopy(place.copyIds[0] ?? null);
      // A big box spreads the row at the card's set and pages until the copy is in.
      if (place.copyIds[0]) setBigFind({ find: findOf(place.copyIds[0], place.row, card), card });
      setQuery("");
      notify(`Found ${shortCardName(card)}: ${placeWords(place)}.`);
      return;
    }
    openCard(card.id, {
      copyId: place.copyIds.length === 1 ? place.copyIds[0] : undefined,
      seed: card,
    });
  };

  const onSlot = (card: Card, targetId: string) => {
    if (targetId === AIMED_TARGET && aimed) return placeIn(card, aimed);
    const target = containerOf(targetId);
    if (target && isHome(target)) fileIn(card, target);
    else justAdd(card);
  };

  // Slot in files a new copy on this screen only: a binder here, a box
  // (Unsorted first) on My Boxes.
  const homes = inventory ? boxesOf(containers) : bindersOf(containers);
  const targets: SlotTarget[] = [
    ...(homeOpen
      ? [
          {
            id: homeOpen.id,
            label: homeOpen.kind === "box" ? "This box" : "This binder",
          },
        ]
      : []),
    ...homes
      .filter((h) => h.id !== homeOpen?.id)
      .map((h) => ({ id: h.id, label: h.name })),
  ];
  const moveTo: MoveTarget | null = moveTarget
    ? { id: moveTarget.id, name: moveTarget.name }
    : null;

  // -- pockets ----------------------------------------------------------------
  const openPocket = (card: Card, pocketCopies: Copy[]) => {
    // A pocket is aimed in this binder: tapping one of its cards moves it
    // there (the one-tap way to rearrange, with no drag and no keyboard).
    if (
      rearrange &&
      aimed &&
      homeOpen &&
      aimed.binderId === homeOpen.id &&
      pocketCopies.length === 1 &&
      pocketCopies[0].homeId === homeOpen.id
    ) {
      setAimed(null);
      void shiftTo(pocketCopies[0], slotOf(aimed));
      return;
    }
    openCard(card.id, {
      copyId: soleCopyId(pocketCopies),
      list: listIds,
      seed: card,
    });
  };

  const addFromPocket = (
    card: Card,
    slot?: SlotRef,
    wantFor?: string | null,
  ) => {
    if (isWant) {
      // Landed a want for a binder: the add form files into that binder.
      openCard(card.id, {
        mode: "add",
        list: listIds,
        seed: card,
        binderId: wantFor ?? undefined,
      });
      return;
    }
    if (slot) placeIn(card, slot);
    // An empty slot for a card the collector has in another binder: the
    // drawer says where it lives and moves it here.
    else if (needs?.held.has(card.id))
      openCard(card.id, { seed: card, list: listIds });
    else justAdd(card);
  };

  const aim = (slot: SlotRef) => {
    setAimed(slot);
    searchRef.current?.focus();
  };
  const aimedAt =
    aimed && homeOpen && aimed.binderId === homeOpen.id
      ? `${homeOpen.name}, page ${aimed.page + 1}, pocket ${aimed.slot + 1}`
      : null;

  // -- drag and drop ----------------------------------------------------------
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 180, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: pocketHop }),
  );

  const cardOf = (id: UniqueIdentifier): Card | null => {
    const raw = String(id);
    if (!raw.startsWith("card:")) return null;
    const cardId = raw.slice(5);
    return trayHits?.find((c) => c.id === cardId) ?? ownedCards?.find((c) => c.id === cardId) ?? null;
  };
  const copyOf = (id: UniqueIdentifier): Copy | null => {
    const raw = String(id);
    if (!raw.startsWith("copy:")) return null;
    return deskCopies?.find((c) => c.id === raw.slice(5)) ?? null;
  };
  /** The cards of the copies on the desk: the whole read's, or a big box's spread pile's. */
  const deskCards = big ? bigBox?.window?.cards : cards;
  const nameOf = (id: UniqueIdentifier): string | null => {
    const card = cardOf(id);
    if (card) return shortCardName(card);
    const copy = copyOf(id);
    const c = copy ? deskCards?.get(copy.cardId) : undefined;
    return c ? shortCardName(c) : null;
  };
  const describeOver = (id: UniqueIdentifier): string => {
    if (id === SPREAD_DROP_ID)
      return isWant ? "your Want List" : `${container?.name ?? "the binder"}`;
    const row = parseRowId(id);
    if (row && boxSorted) return container?.name ?? "the box";
    if (row)
      return row.row === null
        ? "the table, out of every row"
        : rowName(row.row);
    const slot = parseSlotId(id);
    if (!slot) return "nowhere";
    const full =
      homeOpen && pocketsOf(listCopies ?? []).has(slotOf(slot))
        ? ", which is full"
        : "";
    return `page ${slot.page + 1}, pocket ${slot.slot + 1}${full}`;
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const name = nameOf(active.id);
      if (!name) return undefined;
      // A card already here is picked up by pointer only: no arrow keys.
      if (copyOf(active.id))
        return `Picked up ${name}. Drop it on an empty ${isBox ? "row" : "pocket"}.`;
      const card = cardOf(active.id);
      if (card && moves(card)) {
        const from = placesOf(mine(card.id), containers ?? [])
          .map(placeWords)
          .join(", ");
        return `Picked up ${name}, now in ${from}. Dropping it moves it to ${moveTarget?.name}. Arrow keys hop, Space drops it, Escape puts it back.`;
      }
      return `Picked up ${name}. Arrow keys hop, Space drops it, Escape puts it back.`;
    },
    onDragOver: ({ active, over }) => {
      const name = nameOf(active.id);
      if (!name) return undefined;
      return over
        ? `${name} is over ${describeOver(over.id)}.`
        : `${name} is not over anything it can drop on.`;
    },
    onDragEnd: ({ active, over }) => {
      const name = nameOf(active.id);
      // The status line says where a card already here went.
      if (!name || (over && copyOf(active.id))) return undefined;
      return over
        ? `Dropped ${name} on ${describeOver(over.id)}.`
        : `${name} went back.`;
    },
    onDragCancel: ({ active }) => {
      const name = nameOf(active.id);
      return name ? `${name} went back.` : undefined;
    },
  };

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const over = e.over?.id;
    // A card already in the open binder or box, onto another pocket or row.
    const copy = copyOf(e.active.id);
    if (copy) {
      // A card in the open binder, onto an empty pocket of it.
      const pocket = over !== undefined ? parseSlotId(over) : null;
      if (pocket) {
        if (pocket.binderId === copy.homeId) void shiftTo(copy, slotOf(pocket));
        return;
      }
      const row = over !== undefined ? parseRowId(over) : null;
      if (!row || row.boxId !== copy.homeId) return;
      const at = copy.slot !== undefined && copy.slot >= 0 ? copy.slot : null;
      if (at !== row.row) void placeInBox(copy, row.row);
      return;
    }
    const card = cardOf(e.active.id);
    if (!card) return;
    if (over === undefined) {
      notify(
        `Missed! Drop ${shortCardName(card)} on ${isBox ? (boxSorted ? "the box" : "a row") : "an empty pocket"}, or press ${
          isWant ? "Want it" : moves(card) ? "Move here" : "Slot in"
        }.`,
      );
      return;
    }
    const row = parseRowId(over);
    if (row && isBox && container && row.boxId === container.id) {
      if (moves(card)) return askMove(card, row.row);
      const here = mine(card.id).filter((c) => c.homeId === container.id);
      // A sorted box files nothing by hand: the one line it holds is just shown.
      if (here.length === 1 && boxSorted) {
        setFoundCopy(here[0].id);
        const at = here[0].slot;
        setBigFind({ find: findOf(here[0].id, at !== undefined && at >= 0 ? at : null, card), card });
        return;
      }
      if (here.length === 1) return void placeInBox(here[0], row.row);
      return void addCopy(card, container, row.row ?? undefined);
    }
    const slot = parseSlotId(over);
    if (moves(card) && (slot || over === SPREAD_DROP_ID))
      return askMove(card, slot ? slotOf(slot) : null);
    if (slot) return placeIn(card, slot);
    if (over === SPREAD_DROP_ID) {
      if (isWant) return addWant(card);
      if (homeOpen) return fileIn(card, homeOpen);
      return justAdd(card);
    }
  };

  // -- containers -----------------------------------------------------------------
  // The New and Edit dialogs wait on their write: each resolves with null
  // once it landed (and the dialog is closed), or with why it was refused,
  // which the dialog says itself.
  const createContainer = async (
    input: NewContainer,
  ): Promise<string | null> => {
    // NEO-460: the line's last Undo goes now, never pressed while this saves.
    const ticket = startWrite(pageApi);
    try {
      const result = await actions.createContainer(input);
      ticket.done(
        input.rule
          ? `${input.name} is on the shelf. It fills itself.`
          : input.smartRule
            ? `${input.name} is on the shelf. Here are the cards you have that fit.`
          : `${input.name} is on the shelf. Hunt for a card below and ${input.kind === "box" ? "drop it in a row" : "start slotting"}.`,
        result.undo,
      );
      setDialog(null);
      goTo(
        { kind: "binder", binderId: result.containerId },
        input.rule ? "all" : result.containerId,
      );
      // A smart binder starts empty: go straight to the cards it could take.
      if (input.smartRule) setDialog("find");
      return null;
    } catch (error) {
      ticket.refusedElsewhere();
      return writeErrorMessage(error);
    }
  };

  const saveLabel = (next: ContainerLabel | null) => {
    if (!container) return;
    const c = container;
    setDialog(null);
    void run(
      () => actions.updateContainer(c, { label: next }),
      () =>
        next
          ? `New label on ${c.name}. Looking sharp.`
          : `${c.name} is back to its default label.`,
    );
  };

  /**
   * NEO-765: Sort by set on the open box. Resolves once it landed or was refused.
   * NEO-804: while the box's settings dialog is open its scrim hides the page's
   * Undo, and the dialog says the change itself, so the toast carries none.
   */
  const sortBox = async (box: Container, on: boolean, say?: SettingsSay) => {
    const ticket = startWrite(pageApi);
    try {
      const result = await actions.setBoxSort(box, on);
      const words = on ? `${box.name} is sorted by set.` : `${box.name} is back to your rows.`;
      say?.(words);
      ticket.done(words, dialogRef.current === "boxSettings" ? undefined : result.undo);
      return result;
    } catch (error) {
      // The page's status line is inert behind the settings dialog: say it there too.
      const why = writeErrorMessage(error);
      say?.(why, true);
      ticket.refused(why);
      return null;
    }
  };

  const saveContainer = async (
    patch: ContainerPatch,
  ): Promise<string | null> => {
    if (!container) return null;
    const c = container;
    const ticket = startWrite(pageApi);
    try {
      const result = await actions.updateContainer(c, patch);
      setDialog(null);
      ticket.done(
        patch.name ? `${c.name} is now ${patch.name}.` : `Saved ${c.name}.`,
        result.undo,
      );
      return null;
    } catch (error) {
      ticket.refusedElsewhere();
      return writeErrorMessage(error);
    }
  };

  const deleteContainer = async (): Promise<string | null> => {
    if (!container) return null;
    const c = container;
    const ticket = startWrite(pageApi);
    try {
      const { moved } = await actions.deleteContainer(c);
      setDialog(null);
      setAimed(null);
      setFound(null);
      setFoundCopy(null);
      setBigFind(null);
      setPending(null);
      // Back to the shelf IN PLACE of the deleted one's entry: a pushed
      // shelf would leave Back on a URL naming a container that is gone
      // (it draws the shelf again, so Back would seem to do nothing).
      replaceParams((p) => p.delete("b"));
      setScope("all");
      ticket.done(
        moved === 0
          ? `${c.name} is off the shelf.`
          : c.kind === "box"
            ? `${c.name} is off the shelf. ${moved === 1 ? "Its card went" : `Its ${moved} cards went`} into Unsorted, still for sale.`
            : `${c.name} is off the shelf. ${moved === 1 ? "Its card went" : `Its ${moved} cards went`} back to Main.`,
      );
      return null;
    } catch (error) {
      ticket.refusedElsewhere();
      return writeErrorMessage(error);
    }
  };

  // -- a binder's settings and smart rule (NEO-362) ----------------------------
  const SORT_WORDS: Record<BinderSort, string> = {
    checklist: "checklist",
    player: "player",
    team: "team",
  };

  /**
   * Why this binder can't be sorted (kept sorted, or sorted once) right
   * now, else null: too big, or its cards still coming in.
   */
  const unsortable = (): string | null => {
    if (!homeOpen) return null;
    if ((homeOpen.count?.lines ?? 0) > MAX_SORTED_LINES || listPage?.truncated)
      return `${homeOpen.name} holds more than ${MAX_SORTED_LINES.toLocaleString("en-US")} cards, too many to sort. Move some into another binder first.`;
    return null;
  };

  /** The binder's cards as drawn in `sort`, every one of them loaded, else null. */
  const sortedLayout = (sort: BinderSort, emptySlots: boolean) => {
    if (!listCopies || !cards || listPage?.truncated) return null;
    if (listCopies.some((c) => !cards.has(c.cardId))) return null;
    if (emptySlots && !needs) return null;
    return placementsOf(
      sortedPages({
        copies: listCopies,
        cards,
        sort,
        emptySlots,
        needs: needs?.cards,
      }),
    );
  };

  const changeSettings = async (patch: BinderSettingsPatch) => {
    if (!homeOpen || !layout) return;
    const c = homeOpen;
    // Turning a sort off writes down the order on screen first, so every
    // card stays where the collector last saw it.
    if (patch.sort === null && layout.sort) {
      const placements = sortedLayout(layout.sort, layout.emptySlots);
      if (!placements) {
        notify(`Still loading ${c.name}. Try again in a moment.`);
        return;
      }
      const ticket = startWrite(pageApi);
      try {
        const relaid = await actions.relayPockets(c, placements);
        const off = await actions.setBinderSettings(c, { sort: null });
        ticket.done(`${c.name} stays as it is now. Drag cards anywhere.`, () => {
          void off.undo().then(() => relaid.undo());
        });
      } catch (error) {
        ticket.refused(writeErrorMessage(error));
      }
      return;
    }
    void run(
      () => actions.setBinderSettings(c, patch),
      () =>
        patch.sort
          ? `${c.name} keeps itself sorted by ${SORT_WORDS[patch.sort]}.`
          : patch.emptySlots !== undefined
            ? patch.emptySlots
              ? `${c.name} shows its empty slots.`
              : `${c.name} hides its empty slots.`
            : patch.allParallels !== undefined
              ? patch.allParallels
                ? `${c.name} shows every parallel.`
                : `${c.name} shows only the parallels you've started.`
              : patch.extraCopies !== undefined
                ? patch.extraCopies
                  ? `${c.name} takes more than one copy.`
                  : `${c.name} takes one copy of each card.`
                : patch.publicEmptySlots
                  ? `Your public page shows ${c.name}'s empty slots.`
                  : `Saved ${c.name}.`,
    );
    if (patch.sort) setStepState({ view: viewId, at: 0 });
  };

  const sortNow = (sort: BinderSort) => {
    if (!homeOpen || !layout) return;
    const c = homeOpen;
    const placements = sortedLayout(sort, layout.emptySlots);
    if (!placements) {
      notify(`Still loading ${c.name}. Try again in a moment.`);
      return;
    }
    setDialog(null);
    setStepState({ view: viewId, at: 0 });
    void run(
      () => actions.relayPockets(c, placements),
      () => `Sorted ${c.name} by ${SORT_WORDS[sort]}. Drag cards anywhere from here.`,
    );
  };

  const saveRule = async (rule: SmartRule | null): Promise<string | null> => {
    if (!homeOpen) return null;
    const c = homeOpen;
    const ticket = startWrite(pageApi);
    try {
      const result = await actions.setSmartRule(c, rule);
      ticket.done(
        rule
          ? `${c.name} has its rule. Find cards pulls in the ones you have.`
          : `${c.name} has no rule now. Its cards stay put.`,
        result.undo,
      );
      return null;
    } catch (error) {
      ticket.refusedElsewhere();
      return writeErrorMessage(error);
    }
  };

  /** Find cards' Add: some of a line item into the open binder, its first open pocket. */
  const addFound = async (card: Card | undefined, copy: Copy, quantity: number) => {
    if (!homeOpen) return;
    const c = homeOpen;
    const name = card ? shortCardName(card) : "That card";
    const from = copy.homeName ? ` from ${copy.homeName}` : "";
    await run(
      () =>
        actions.moveCopy(copy, c.id, quantity < copy.quantity ? { quantity } : {}),
      () =>
        `Moved ${quantity > 1 ? `${quantity} of ` : ""}${name}${from} to ${c.name}.`,
    );
  };

  const declineFound = async (cardId: CardId, card: Card | undefined) => {
    if (!homeOpen) return;
    const c = homeOpen;
    await run(
      () => actions.declineCard(c, cardId),
      () =>
        `${card ? shortCardName(card) : "That card"} won't come up for ${c.name} again. It's under Turned down.`,
    );
  };

  /** NEO-410 — "Try again" after a smart binder's slots failed to compute. */
  const retryFits = async () => {
    if (!homeOpen) return;
    const c = homeOpen;
    try {
      await actions.retryBinderFits(c);
    } catch {
      notify(`Couldn't restart the search for ${c.name}. Try again in a moment.`);
    }
  };

  const undeclineFound = async (cardId: CardId, card: Card | undefined) => {
    if (!homeOpen) return;
    const c = homeOpen;
    await run(
      () => actions.undeclineCard(c, cardId),
      () => `${card ? shortCardName(card) : "That card"} is back on the list for ${c.name}.`,
    );
  };

  const wholeBinderDrop = !(
    homeOpen &&
    homeOpen.kind === "binder" &&
    mode === "pockets"
  );
  const dragCopy = activeId ? copyOf(activeId) : null;
  const dragCard = activeId
    ? (cardOf(activeId) ?? (dragCopy ? deskCards?.get(dragCopy.cardId) : null))
    : null;
  const trayMode = isWant ? "want" : isTrade ? "trade" : "file";

  // NEO-815 (D2): a box that crosses BIG_BOX_LINES while it is open keeps the keyboard.
  const bigRootRef = useRef<HTMLDivElement>(null);
  const crossing = useCrossingFocus({
    big,
    built: bigBox?.sections.state === "built",
    rootRef: bigRootRef,
    headingRef,
  });
  // NEO-815 (D8): a hunt that did not reach its copy (10 pages in, or the box still being sorted) opens the drawer on it.
  const missed = bigBox?.hunt?.state === "missed" ? bigBox.hunt.copyId : null;
  const missedFor = useRef<string | null>(null);
  useEffect(() => {
    if (missed === null) {
      missedFor.current = null;
      return;
    }
    if (missedFor.current === missed || bigFind?.find.copyId !== missed) return;
    missedFor.current = missed;
    openCard(bigFind.card.id, { copyId: missed, seed: bigFind.card });
  }, [missed, bigFind, openCard]);

  return (
    <div
      ref={rootRef}
      className="nb-tray-clear scroll-mt-4"
      onFocus={(e) => keepClearOfTray(e.target)}
    >
      {view?.kind === "all" && (
        <OwnedPileLoader limit={limit} onData={setAllPile} />
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={keyboardAwareCollision}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setActiveId(null)}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "Press Space or Enter to pick up this card. Arrow keys hop between pockets, Space drops it in, Escape puts it back. Or use its button underneath.",
          },
        }}
      >
        {!view || !open ? (
          inventory ? (
            <InventoryShelf
              onOpen={(next) => goTo(next)}
              onNewBox={() => setDialog("new")}
            />
          ) : (
            <Shelf
              onOpen={(next) => goTo(next)}
              onNewBinder={() => setDialog("new")}
            />
          )
        ) : (
          <BinderView
            open={open}
            pages={pages}
            wide={wide}
            at={at}
            onTurn={turn}
            onBack={() => goTo(null)}
            onSettings={() => setDialog("settings")}
            onBoxSettings={() => setDialog("boxSettings")}
            onFindCards={() => setDialog("find")}
            onEditLabel={() => setDialog("label")}
            onEditContainer={() => setDialog("edit")}
            pile={{
              sort,
              onSort: (next) => {
                setSort(next);
                turn(0);
              },
              filters,
              onFilters: (next) => {
                setFilters(next);
                setStepState({ view: viewId, at: 0 });
              },
            }}
            aimed={aimed}
            found={found}
            wholeBinderDrop={wholeBinderDrop}
            reducedMotion={reducedMotion}
            headingRef={headingRef}
            deskRef={deskRef}
            onOpen={openPocket}
            onAdd={addFromPocket}
            onAim={aim}
            onShift={shift}
            rearrange={rearrange}
            status={status}
          >
            {isTradeBox && container ? (
              listCopies && cards ? (
                <TradeBox
                  pile={container}
                  copies={listCopies}
                  cards={cards}
                  homes={containers}
                  truncated={!!listPage?.truncated}
                  onMore={more}
                  onOpen={(card, copy) =>
                    openCard(card.id, {
                      copyId: copy.id,
                      seed: card,
                      list: listCopies.map((c) => c.cardId),
                    })
                  }
                  found={foundCopy}
                />
              ) : (
                <p className="py-8 text-center text-ink-2">Lifting the lid…</p>
              )
            ) : isBox && container ? (
              <div
                ref={bigRootRef}
                className="contents"
                onFocus={crossing.onFocus}
                onBlur={crossing.onBlur}
              >
                {big ? (
                  bigBox ? (
                    <BigBoxDesk
                      box={container}
                      sorted={boxSorted}
                      model={bigBox}
                      found={foundCopy}
                      onOpen={(card, copy) =>
                        openCard(card.id, {
                          copyId: copy.id,
                          seed: card,
                          list: (bigBox.window?.copies ?? []).map((c) => c.cardId),
                        })
                      }
                      onPlace={placeInBox}
                      draggingId={activeId}
                    />
                  ) : (
                    <p className="py-8 text-center text-ink-2">Lifting the lid…</p>
                  )
                ) : listCopies && cards ? (
                  <BoxDesk
                    box={container}
                    copies={listCopies}
                    cards={cards}
                    truncated={false}
                    loadingMore={boxLoading}
                    onOpen={(card, copy) =>
                      openCard(card.id, {
                        copyId: copy.id,
                        seed: card,
                        list: listCopies.map((c) => c.cardId),
                      })
                    }
                    onPlace={placeInBox}
                    found={foundCopy}
                    draggingId={activeId}
                    sorted={boxSorted}
                  />
                ) : (
                  <p className="py-8 text-center text-ink-2">Lifting the lid…</p>
                )}
                <p role="status" className="mt-2 text-sm text-ink-3">
                  {boxLoading ? "Loading more cards…" : ""}
                </p>
              </div>
            ) : undefined}
          </BinderView>
        )}

        {fitsWatched && (
          <SmartFitsStatus
            pending={needs?.pending === true}
            failed={needs?.failed === true}
            onRetry={retryFits}
          />
        )}

        {view && truncated && !isBox && !isTradeBox && (
          <div className="mt-3 flex justify-center">
            <NeonButton
              type="button"
              variant="secondary"
              outline
              onClick={more}
              className="min-h-10 max-sm:min-h-11"
            >
              {view.kind === "set" ? "Load more of the set" : "Show more cards"}
            </NeonButton>
          </div>
        )}

        {inventory && !isBox && !isTradeBox && (
          // My Boxes' shelf has no hunt tray to carry the status line.
          <NoticeLine
            notice={notice}
            onUndo={onUndo}
            onDismiss={onDismissNotice}
            floating
          />
        )}
        {(!inventory || isBox || isTradeBox) && (
          <PackTray
            mode={trayMode}
            side={surface}
            sortedBox={boxSorted}
            query={query}
            onQuery={setQuery}
            hits={trimmed ? (ownedCards ? trayHits : undefined) : NO_CARDS}
            owned={ownedCards ?? NO_CARDS}
            ownedCount={ownedIds?.length ?? 0}
            truncated={trayTruncated}
            copiesByCard={trayIds && trayIds.length ? trayCopies : {}}
            containers={containers ?? []}
            isWanted={(cardId) => isWantedIn(wants, cardId, "all")}
            targets={targets}
            moveTo={isWant || isTrade ? null : moveTo}
            choosing={pending}
            onChoose={(c) => setPending({ ...c, slot: null })}
            onCancelChoose={() => setPending(null)}
            onSlot={onSlot}
            onMove={(card, copy) =>
              moveInto(
                card,
                copy,
                pending?.card.id === card.id ? pending.slot : null,
              )
            }
            onTrade={putUpForTrade}
            onFind={findAt}
            onWant={addWant}
            aimedAt={aimedAt}
            onCancelAim={() => setAimed(null)}
            notice={notice}
            onUndo={onUndo}
            onDismissNotice={onDismissNotice}
            onSay={(text) => notify(text)}
            inputRef={searchRef}
            draggingId={
              activeId?.startsWith("card:") ? activeId.slice(5) : null
            }
            canMoveCopy={canMoveCopy}
            priceHold={holdOpen}
            onDismissPriceHold={() => setPriceHold(null)}
          />
        )}

        <DragOverlay dropAnimation={reducedMotion ? null : undefined}>
          {dragCard ? (
            <div className="p2-overlay">
              <CardFace model={dragCard} size="sm" />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {dialog === "new" && (
        <NewBinderDialog
          kind={inventory ? "box" : "binder"}
          onCreate={createContainer}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "label" && container && (
        <LabelEditorDialog
          binder={container}
          onSave={saveLabel}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "settings" && homeOpen && layout && (
        <BinderSettingsDialog
          container={homeOpen}
          layout={layout}
          follows={!!followed}
          tooBigToSort={unsortable()}
          onSettings={(patch) => void changeSettings(patch)}
          onSortNow={sortNow}
          onRule={saveRule}
          onFindCards={() => setDialog("find")}
          label={label}
          onEditLabel={() => setDialog("label")}
          onEditContainer={() => setDialog("edit")}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "find" && homeOpen?.smartRule && (
        <FindCardsDialog
          container={homeOpen}
          onAdd={addFound}
          onDecline={declineFound}
          onUndecline={undeclineFound}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "boxSettings" && container && isBox && (
        // NEO-804: a box's sort, listing, label and name in one dialog; Unsorted has no name or delete.
        <EditContainerDialog
          container={container}
          settings={(say) => (
            <>
              <BoxSortToggle box={container} onChange={(on) => sortBox(container, on, say)} />
              {listing && (
                <BoxListedToggle
                  box={container}
                  listing={listing}
                  notify={(text, refused) => {
                    notify(text);
                    say(text, refused);
                  }}
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <EditLabelButton name={container.name} onClick={() => setDialog("label")} />
                <PrintLabelLink name={container.name} label={label} />
              </div>
            </>
          )}
          onSave={saveContainer}
          onDelete={deleteContainer}
          onClose={() => setDialog(null)}
          onKeptName={(saved) => notify(`Kept the name ${saved}.`)}
        />
      )}
      {dialog === "edit" && container && !container.system && (
        <EditContainerDialog
          container={container}
          onSave={saveContainer}
          onDelete={deleteContainer}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/**
 * All my cards' copies, read only while that view is open: the owned-cards
 * list pages the server, so it is not something the shelf should pay for.
 * Hands what it has to the tab.
 */
function OwnedPileLoader({
  limit,
  onData,
}: {
  limit: number;
  onData: (pile: OwnedPile | null) => void;
}) {
  const owned = useOwnedCards({ limit });
  const ids = useMemo(() => owned?.cards.map((c) => c.id) ?? null, [owned]);
  // Binder copies only: a card for sale lives in its box, on Inventory (NEO-359).
  const held = useCopiesOfCards(ids && ids.length ? ids : null);
  const copiesByCard = useMemo(() => collectionCopiesOfCards(held), [held]);
  useEffect(() => {
    if (!owned || (ids && ids.length && !copiesByCard)) {
      onData(null);
      return;
    }
    const cards = new Map(owned.cards.map((c) => [c.id, c]));
    const copies = owned.cards.flatMap((c) => copiesByCard?.[c.id] ?? []);
    onData({ cards, copies, total: owned.total, truncated: owned.truncated });
  }, [owned, ids, copiesByCard, onData]);
  useEffect(() => () => onData(null), [onData]);
  return null;
}
