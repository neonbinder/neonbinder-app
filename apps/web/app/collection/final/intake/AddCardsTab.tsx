import { useEffect, useId, useMemo, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import Overlay from "../../prototypes/p1/Overlay";
import {
  homesOnSide,
  useCards,
  useCollectionActions,
  useCommonPrices,
  useContainers,
  useCopiesOfCards,
  cardPricesKey,
  useCardPrices,
  useSide,
  type CardPrices,
  writeErrorMessage,
} from "../data/store";
import { demoChecklist } from "../data/demoStore";
import { setLabel, setWhereLabel, variantLabel } from "../data/labels";
import type { Card, Condition, CopyDetails, Grader, VariantId } from "../data/types";
import type { Id } from "@/convex/_generated/dataModel";
import type { PhotoEdit } from "@/lib/photo-edit/geometry";
import CardPhotoViewer from "@/components/modules/CardPhotoViewer/CardPhotoViewer";
import { numbersOnlySide } from "@/components/modules/CardPhotoViewer/sources";
import type { PhotoSideSource, PhotoSource } from "@/components/modules/CardPhotoViewer/types";
import { PHOTO_OPENER_ATTR, photoOpenerProps, usePhotoViewer } from "@/components/modules/CardPhotoViewer/usePhotoViewer";
import { EbaySoldLink, PriceCaveat, SeenPriceKey, seenPrices } from "../inventory/SalesSeen";
import { soldSearchUrlOf } from "@/convex/lib/priceGuide";
import { intakeGateLine, ListingGateNote, unpricedCardsLine } from "../inventory/listing/ListingGate";
import { usePageApi } from "../pageApi";
import LoosePile from "./loose";
import { besideTwins, pressEnterIn } from "./realLanes";
import SetButton, { type SetPick } from "./SetButton";
import {
  STAGE_LABEL,
  bandOf,
  cardTitle,
  cardSearchWords,
  cardVersionLine,
  cardsForPicking,
  inBand,
  needsDrawer,
  SET_ID,
  useIntakeSim,
  type Details,
  type HadOf,
  type IntakeSim,
  type Item,
  type Save,
  type Stage,
} from "./sim";
import { demoVariantId, sameLineItem } from "../store";
import { PriceList, type PriceLine } from "./CommonPrices";
import { goToCommonPrices, PRICE_ROW_ATTR, PRICE_UNSENT_ATTR } from "./goToCommonPrices";
import { KIND_ORDER } from "./WidePickChecklist";
import {
  AddSources,
  CardPicker,
  DetailsFields,
  FIX_TOOLS,
  FixTools,
  HomeSelect,
  ItemBadge,
  NeedsYou,
  demoScanUrl,
  PINNED_FOOT,
  PRICE_ATTR,
  PriceField,
  QTY_ATTR,
  QtyField,
  RING,
  SPLIT_ATTR,
  ScanImage,
  StageCounters,
  TwinLine,
  effectiveDetails,
  initialSetup,
  usePinnedFoot,
  type Setup,
} from "./ui";
import "./intake.css";

/**
 * NEO-369 — Add cards: the demo's intake, the "Mission Control" prototype
 * Jason picked (2026-10-27), as a tab on both sides of the demo (the
 * collection files into binders, the inventory into boxes). Saved cards land
 * in the demo store, so they show up in the binder or box straight away.
 *
 * One screen, the full width. The run's setup is a control bar that stays
 * editable the whole run; below it three lanes (reading, pairing and matching
 * share one, "Reading & matching"), and every card
 * travels left to right as the (scripted) pipeline works on it.
 *
 * Built for speed:
 * - The first card waiting for you always sits in the same place, its Yes
 *   first on its second line, so the pointer can rest on Yes and keep
 *   clicking as the next card slides up into the spot.
 * - Enter in a quantity saves that card and moves to the next quantity down
 *   the column.
 * - A selected card (green, in any lane) takes the CLI's keys: the fix tools
 *   (r R c C s x X u), y for yes, o to open it, e to open its front photo,
 *   j/k and h/l to move. In a quantity field only digits type; a letter is
 *   that card's shortcut.
 *
 * NEO-1073: a card scanned more than once is one waiting tile, its count
 * already-here plus scans; Enter saves it, or raises the line the run already
 * saved. "Different Cards" splits the scans apart.
 *
 * NEO-481: every scan opens the card photo viewer, as on the signed-in tab.
 * The demo has no backend, so a turn or crop saved there is kept in this
 * tab's state and drawn as CSS on the scan (`ScanImage`'s `edit`), never a new
 * file. A box run's cards carry their own price; a binder's never do.
 */

const LANES: { stages: Stage[]; label: string }[] = [
  { stages: ["uploading", "reading", "pairing", "matching"], label: "Reading & matching" },
  { stages: ["review"], label: STAGE_LABEL.review },
  { stages: ["saved"], label: STAGE_LABEL.saved },
];
const REVIEW_LANE = 1;

/** A lane's tile, for focus and scrolling. */
const TILE_ATTR = "data-intake-tile";

const KEY_HELP: { keys: string; does: string }[] = [
  { keys: "j k ↓ ↑", does: "next, previous card" },
  { keys: "h l", does: "lane left, right" },
  { keys: "y", does: "yes, save it" },
  { keys: "o", does: "open it" },
  { keys: "e", does: "open its front photo to turn or crop" },
  { keys: "p", does: "jump to its price (boxes)" },
  ...FIX_TOOLS.map((t) => ({ keys: t.key, does: t.label.toLowerCase() })),
  { keys: "Enter", does: "in a quantity: save, next card" },
];

/** The checklist the tab opens on (`SetButton`'s seed): the demo pile's own Base. */
const SEED_CHECKLIST = demoVariantId(SET_ID, { type: "Base", name: null });

const today = () => new Date().toISOString().slice(0, 10);

/** The run's per-card details as the store's copy fields, for `quantity` new copies. */
function copyDetails(d: Details, quantity: number, homeId: string): CopyDetails {
  return {
    quantity,
    condition: d.condition as Condition,
    graded: d.grading ? { grader: d.grading.grader as Grader, grade: d.grading.grade, cert: d.grading.cert || undefined } : undefined,
    serialNumber: d.serial || undefined,
    costBasis: d.costCents === null ? undefined : d.costCents / 100,
    acquiredAt: today(),
    location: d.location || undefined,
    notes: d.notes,
    homeId,
  };
}

export default function AddCardsTab() {
  const side = useSide();
  const homes = homesOnSide(useContainers(), side);
  const actions = useCollectionActions();
  const { notify } = usePageApi();

  // Every card the pile can turn out to be: what the collector owns of each
  // (the "Had 3 →" counts) and the store's own card to file a copy of.
  const pileIds = useMemo(() => cardsForPicking().map((c) => c.id), []);
  const copies = useCopiesOfCards(pileIds);
  const storeCards = useCards(pileIds);
  const cardById = new Map<string, Card>();
  for (const c of storeCards ?? []) if (c) cardById.set(c.id, c);
  const hadOf: HadOf = (cardId, homeId) =>
    (copies?.[cardId] ?? []).filter((c) => c.homeId === homeId).reduce((n, c) => n + c.quantity, 0);

  const [setup, setSetup] = useState<Setup>(() => initialSetup(homes[0]?.id ?? ""));
  const homeId = homes.some((h) => h.id === setup.homeId) ? setup.homeId : (homes[0]?.id ?? "");
  const [setPick, setSetPick] = useState<SetPick | null | undefined>(undefined);
  const [panel, setPanel] = useState<null | "set" | "defaults">(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** NEO-481 — the collector's turns and crops, by `item:side`: the demo's only copy of them. */
  const [edits, setEdits] = useState<Record<string, PhotoEdit>>({});
  const editOf = (itemId: string, side: "front" | "back") => edits[`${itemId}:${side}`];
  /** The card open in the viewer (a dialog: in-view state, never the URL); `viewer` puts focus back on the photo clicked. */
  const viewer = usePhotoViewer();
  const [viewItemId, setViewItemId] = useState<string | null>(null);
  const viewing = viewer.side && viewItemId ? { itemId: viewItemId, side: viewer.side } : null;
  /**
   * A tile remounts when its card moves lanes, so each photo button carries a
   * key (`demoOpenerKey`): on close focus goes to the button now showing that
   * photo, else the card's front, else the heading of the lane it was opened from.
   */
  const openPhoto = (itemId: string, side: "front" | "back", opener?: HTMLElement) => {
    setViewItemId(itemId);
    const from = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const lane = from?.closest("section")?.querySelector<HTMLElement>("h2") ?? null;
    viewer.open(side, opener, {
      key: demoOpenerKey(itemId, side),
      fallback: () => liveOpener(demoOpenerKey(itemId, side)) ?? liveOpener(demoOpenerKey(itemId, "front")) ?? lane,
    });
  };

  // NEO-939: above a single checklist, results read Matched, Likely Base or Check this.
  const wide = setPick?.wide ?? false;
  const sim = useIntakeSim({ setChosen: setPick !== null, wide, homeId, hadOf });
  const kind = side === "inventory" ? "box" : "binder";

  // NEO-1098 — common prices, as the signed-in tab holds them: a single checklist's
  // is the run's, and a wider pick (or Skip) goes by each card's own checklist.
  const picked = setPick === undefined ? SEED_CHECKLIST : (setPick?.checklistId ?? null);
  const checklistOf = (item: Item): VariantId | null =>
    picked ?? (item.match.cardId ? (cardById.get(item.match.cardId)?.variant.id ?? null) : null);
  const commonPrices = useCommonPrices([
    ...new Set([...(picked ? [picked] : []), ...[...cardById.values()].map((c) => c.variant.id)]),
  ]);
  const commonCents = (checklist: VariantId | null): number | null => {
    const price = checklist ? commonPrices?.[checklist] : undefined;
    return price === undefined ? null : Math.round(price * 100);
  };
  /** A card's defaults: with no Default Price for Run, its checklist's common price stands in. */
  const defaultsFor = (item: Item): Details => ({
    ...setup.defaults,
    priceCents: setup.defaults.priceCents ?? commonCents(checklistOf(item)),
  });

  /**
   * NEO-1073 — the saved card whose line a waiting tile's save raises: the
   * run's newest save of this card here, while a line in the home still takes
   * these details. A split tile raises nothing.
   */
  const earlierSave = (item: Item): Item | null => {
    const cardId = item.match.cardId;
    if (item.stage !== "review" || item.split || item.details.serial || !cardId) return null;
    const earlier = sim.items
      // Only a save that put copies in: one at 0 has no line.
      .filter((i) => i.stage === "saved" && i.qty > i.had && i.match.cardId === cardId && i.homeId === item.homeId && !i.details.serial)
      .sort((a, b) => (b.filed?.at ?? 0) - (a.filed?.at ?? 0))[0];
    if (!earlier) return null;
    const details = copyDetails(effectiveDetails(item, defaultsFor(item)), 1, item.homeId);
    const held = (copies?.[cardId] ?? []).some((c) => sameLineItem(c, { ...details, homeId: item.homeId, slot: c.slot }));
    return held ? earlier : null;
  };
  /** A box tile raising a line starts at that line's price; a different one typed starts a new line. */
  const withLinePrice = (item: Item): Item => {
    if (kind !== "box" || item.details.priceCents != null) return item;
    const price = earlierSave(item)?.filed?.priceCents;
    return price == null ? item : { ...item, details: { ...item.details, priceCents: price } };
  };
  const tiles = sim.items.map(withLinePrice);
  /** What a tile's price field starts at: its line's price, else the run's, else the common price. */
  const prefillOf = (item: Item) =>
    effectiveDetails(withLinePrice({ ...item, details: { ...item.details, priceCents: null } }), defaultsFor(item)).priceCents;
  /** NEO-1098: as the signed-in tab's `tilePrice`, the price a field started at is never the card's own. */
  const ownPrice = (item: Item, cents: number | null) => (cents === prefillOf(item) ? null : cents);
  /** A tile's price kept, as the signed-in tab's `keepPrice`: none of its own clears every scan's. */
  const keepPrice = (item: Item, cents: number | null) => {
    const own = ownPrice(item, cents);
    for (const scan of own === null ? (item.scans ?? [item]) : [item]) sim.actions.setDetails(scan.id, { priceCents: own });
    return own;
  };
  /** The price a save files on its line: the card's own or the run's, never the common price standing in. */
  const linePriceOf = (item: Item) => item.details.priceCents ?? setup.defaults.priceCents;
  const raisedBy = (item: Item): Item | null => {
    const earlier = earlierSave(item);
    if (!earlier) return null;
    const samePrice = kind !== "box" || linePriceOf(item) === earlier.filed?.priceCents;
    return samePrice ? earlier : null;
  };
  /** The tile holding this scan. */
  const find = (id: string) => tiles.find((i) => i.id === id || i.scans?.some((scan) => scan.id === id));
  /** The scan itself: its own photos, not its tile's lead. */
  const findScan = (id: string) => tiles.flatMap((i) => i.scans ?? [i]).find((i) => i.id === id);

  // NEO-844, NEO-975 — the demo has no server, so the rule is held here: a card goes
  // into a box with a price of its own (the tile's, or the Default Price for Run), or with
  // its checklist's common price. The note shows while the picked checklist has none; a
  // press on Save for a card with neither says why and goes to Common Prices.
  const pickedName = setPick === undefined ? "Base" : (setPick?.variant ?? null);
  const heldVariant = kind === "box" && picked && commonCents(picked) === null ? pickedName : null;
  const holdNoteId = useId();
  const unpriced = (item: Item) => kind === "box" && effectiveDetails(item, defaultsFor(item)).priceCents === null;
  /** NEO-975: the card a refused save was on, gone back to once its checklist has a price. */
  const barReturn = useRef<{ id: string; checklist: VariantId | null } | null>(null);
  /** NEO-975: the card the latest press was refused on: the keyboard doesn't move on from it. */
  const refusedPress = useRef<string | null>(null);
  const holdPress = (item: Item, line = `Set a common price for ${heldVariant ?? "this checklist"}, or price this card, first.`) => {
    const checklist = checklistOf(item);
    barReturn.current = { id: item.id, checklist };
    refusedPress.current = item.id;
    notify(line);
    goToCommonPrices(checklist ?? undefined);
  };
  /** Whether the press just made on this card was refused; asked once. */
  const refused = (id: string) => {
    const was = refusedPress.current === id;
    refusedPress.current = null;
    return was;
  };

  // --- Saving: a card saves when you say yes, enter a quantity, or save the batch.
  const written = useRef(new Set<string>());
  /** Saves tiles as drawn: each one's scans, count and price, writing what it adds. */
  const save = (list: Item[]) => {
    const saves: Save[] = [];
    for (const item of list) {
      const card = item.match.cardId ? cardById.get(item.match.cardId) : undefined;
      if (item.stage !== "review" || !item.match.cardId) continue;
      // A serial number is one copy.
      const qty = item.details.serial ? Math.min(item.qty, item.had + 1) : item.qty;
      const details = effectiveDetails(item, defaultsFor(item));
      if (barReturn.current?.id === item.id) barReturn.current = null;
      if (refusedPress.current === item.id) refusedPress.current = null;
      saves.push({
        id: item.id,
        scanIds: (item.scans ?? [item]).map((scan) => scan.id),
        had: item.had,
        qty,
        priceCents: linePriceOf(item),
        raises: raisedBy(item)?.id ?? null,
      });
      const adding = qty - item.had;
      if (!card || adding < 1 || written.current.has(item.id)) continue;
      written.current.add(item.id);
      actions.addLineItem(card, copyDetails(details, adding, item.homeId)).catch((error: unknown) => notify(writeErrorMessage(error)));
    }
    sim.actions.save(saves);
  };
  /** A bulk save: every waiting tile of one band, and only that band. */
  const saveBand = (band: "matched" | "likelyBase") => {
    const ready = tiles.filter((i) => inBand(i, band, wide));
    // NEO-975: the priced cards save; the rest are said once.
    const short = ready.filter(unpriced);
    save(ready.filter((i) => !unpriced(i)));
    if (short.length > 0) holdPress(short[0], unpricedCardsLine(short.length));
  };
  const intake: IntakeSim = {
    ...sim,
    items: tiles,
    actions: {
      ...sim.actions,
      confirm: (id) => {
        const item = find(id);
        if (!item) return;
        if (unpriced(item)) return holdPress(item);
        save([item]);
      },
      setQty: (id, qty) => {
        const item = find(id);
        if (!item) return;
        if (unpriced(item) && qty > 0) return holdPress(item);
        save([{ ...item, qty: Math.max(0, qty) }]);
      },
      saveAllConfident: () => saveBand("matched"),
      saveLikelyBase: () => saveBand("likelyBase"),
    },
  };
  // --- Lanes and selection.
  const lanes = LANES.map((lane) => tiles.filter((i) => lane.stages.includes(i.stage)));
  // NEO-1098: what recent sales say about every waiting card (samples here),
  // asked once for the lane. A graded copy's get no values.
  const gradedCopy = (item: Item) => !!effectiveDetails(item, setup.defaults).grading;
  const salesSeen = useCardPrices(
    lanes[REVIEW_LANE].flatMap((i) => (i.match.cardId ? [{ cardId: i.match.cardId, graded: gradedCopy(i) }] : [])),
  );
  const seenOf = (item: Item) =>
    item.match.cardId ? salesSeen.get(cardPricesKey(item.match.cardId, undefined, gradedCopy(item))) : undefined;
  // NEO-1073: one card's tiles side by side, and none moves as the first of them leaves.
  const [laneOrder, setLaneOrder] = useState<readonly string[]>([]);
  lanes[REVIEW_LANE] = besideTwins(lanes[REVIEW_LANE], laneOrder, (i) => i.id, (i) => i.match.cardId);
  const reviewIds = lanes[REVIEW_LANE].map((i) => i.id);
  if (reviewIds.join() !== laneOrder.join()) setLaneOrder(reviewIds);
  /** NEO-1073: several tiles of one card (split, numbered, a 1 of 1) read alike, so each says which. */
  const whichOf = (item: Item) => {
    const cardId = item.match.cardId;
    const same = cardId ? lanes[REVIEW_LANE].filter((i) => i.match.cardId === cardId) : [];
    return same.length > 1 ? `, card ${same.findIndex((i) => i.id === item.id) + 1} of ${same.length}` : "";
  };
  /** "Different Cards" shows only while saving would put scans together. */
  const merges = (item: Item) => item.stage === "review" && ((item.scans?.length ?? 1) > 1 || raisedBy(item) !== null);

  // NEO-1098: the picked checklist's line, else one for each the unsaved matched cards fall in.
  const unsaved = lanes[REVIEW_LANE].filter((i) => i.match.cardId);
  const priceChecklists = (picked ? [picked] : [...new Set(unsaved.flatMap((i) => checklistOf(i) ?? []))]).map((variantId) => ({
    variantId,
    cards: unsaved.filter((i) => checklistOf(i) === variantId).length,
  }));

  const selected = selectedId ? (find(selectedId) ?? null) : null;
  const open = openId ? (find(openId) ?? null) : null;

  /** The card after (or else before) this one in its lane: where selection goes when it leaves. */
  const neighbour = (id: string): string | null => {
    const lane = lanes.find((l) => l.some((i) => i.id === id));
    if (!lane) return null;
    const at = lane.findIndex((i) => i.id === id);
    return (lane[at + 1] ?? lane[at - 1])?.id ?? null;
  };

  const focusTile = (id: string | null, preferQty: boolean, scroll = true) => {
    if (!id) return;
    requestAnimationFrame(() => {
      const tile = document.querySelector<HTMLElement>(`[${TILE_ATTR}="${id}"]`);
      if (!tile) return;
      if (scroll) tile.scrollIntoView({ block: "nearest" });
      const qty = tile.querySelector<HTMLInputElement>(`[${QTY_ATTR}]:not(:disabled)`);
      const target = (preferQty && qty) || tile.querySelector<HTMLElement>("button:not(:disabled)");
      target?.focus({ preventScroll: true });
    });
  };

  // NEO-975: the price a save was refused for is set. Back to that card, if it is
  // still waiting, from the price's own line (or a keyboard that fell to the page).
  useEffect(() => {
    const back = barReturn.current;
    if (!back || commonCents(back.checklist) === null) return;
    barReturn.current = null;
    const tile = find(back.id);
    if (tile?.stage !== "review") return;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      // Another checklist's line keeps it, and so does a price not saved yet.
      if (at && at !== document.body) {
        if (at.closest(`[${PRICE_ROW_ATTR}]`)?.getAttribute(PRICE_ROW_ATTR) !== back.checklist) return;
        if (at.hasAttribute(PRICE_UNSENT_ATTR)) return;
      }
      focusTile(tile.id, true);
    });
  });

  /** Select a card. One that can't be saved as it stands opens its drawer;
   *  any other gets the focus (its quantity when asked). */
  const land = (id: string | null, preferQty: boolean, scroll = true) => {
    if (id !== shut.current) shut.current = null;
    setSelectedId(id);
    const item = id ? find(id) : undefined;
    if (item && needsDrawer(item)) setOpenId(item.id);
    else focusTile(id, preferQty, scroll);
  };

  /** Enter in a quantity or price: the card saved, on to the next one down
   *  the column (its drawer, when it can't be saved as it stands). A save
   *  refused for its price moves nowhere. */
  const nextQty = (id: string) => {
    if (refused(id)) return;
    const lane = lanes[REVIEW_LANE];
    const at = lane.findIndex((i) => i.id === id);
    land(lane[at + 1]?.id ?? null, true);
  };

  /** Yes clicked: exactly Enter in the quantity (Jason, 2026-10-28), the
   *  next card selected and its quantity focused, but nothing scrolls out
   *  from under the pointer. */
  const yesClicked = (id: string) => {
    const lane = lanes[REVIEW_LANE];
    const next = lane[lane.findIndex((i) => i.id === id) + 1]?.id ?? null;
    intake.actions.confirm(id);
    if (refused(id)) return;
    land(next, true, false);
  };

  /** Enter in a price: that price kept, the card saved, on to the next. */
  const savePriced = (id: string, shown: number | null) => {
    const item = find(id);
    // NEO-975: a blank falls back to the Default Price for Run, else the checklist's common price.
    if (item && kind === "box" && (shown ?? defaultsFor(item).priceCents) === null) return holdPress(item);
    if (item) {
      const priceCents = keepPrice(item, shown);
      save([withLinePrice({ ...item, details: { ...item.details, priceCents } })]);
    }
    nextQty(id);
  };

  /** NEO-1073: each scan its own card; the count of the one left here takes focus. */
  const splitTile = (item: Item) => {
    sim.actions.differentCards((item.scans ?? [item]).map((scan) => scan.id));
    setSelectedId(item.id);
    requestAnimationFrame(() => {
      const scope = open ? document.querySelector('[role="dialog"]') : document.querySelector(`[${TILE_ATTR}="${item.id}"]`);
      const count = scope?.querySelector<HTMLInputElement>(`[${QTY_ATTR}]:not(:disabled)`);
      count?.focus();
      count?.select();
    });
  };

  // The card whose drawer was just closed: focus coming back to it must not
  // open the drawer again.
  const shut = useRef<string | null>(null);
  const closeDrawer = () => {
    shut.current = openId;
    setOpenId(null);
    // NEO-1073: a pick can merge the open card into another tile; focus follows it there.
    const tile = openId ? find(openId) : undefined;
    if (tile && tile.id !== openId) {
      shut.current = tile.id;
      setSelectedId(tile.id);
      focusTile(tile.id, true);
    }
  };

  // --- Keys, on the selected card. The handler reads this render's state
  // through a ref, so the listener is added once.
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // The viewer is a dialog with keys of its own: none of these reach past it.
    if (viewing) return;
    const target = e.target as HTMLElement | null;
    // Nor from any dialog but the card drawer (the viewer, wherever it was opened from).
    const dialog = target?.closest?.('[role="dialog"]');
    if (dialog && dialog.getAttribute("aria-labelledby") !== "intake-drawer-title") return;
    const inPrice = !!target?.closest?.(`[${PRICE_ATTR}]`);
    const inQty = inPrice || !!target?.closest?.(`[${QTY_ATTR}]`);
    if (!inQty && target?.closest?.('input, textarea, select, [contenteditable="true"], [role="combobox"]')) return;
    // The arrows step through a lane like j and k, once a card is selected.
    const arrow = e.key === "ArrowDown" ? "j" : e.key === "ArrowUp" ? "k" : null;
    if (arrow && !selected) return;
    if (inQty && !arrow && (e.key.length !== 1 || /[\d.]/.test(e.key))) return;
    const key = arrow ?? e.key;
    const move = (to: string | null) => {
      if (!to) return;
      e.preventDefault();
      land(to, inQty);
    };
    if (key === "j" || key === "k" || key === "h" || key === "l") {
      if (!selected) {
        move(lanes[REVIEW_LANE][0]?.id ?? lanes.find((l) => l.length)?.[0]?.id ?? null);
        return;
      }
      const laneAt = lanes.findIndex((l) => l.some((i) => i.id === selected.id));
      const lane = lanes[laneAt];
      const at = lane.findIndex((i) => i.id === selected.id);
      if (key === "j") move(lane[at + 1]?.id ?? null);
      if (key === "k") move(lane[at - 1]?.id ?? null);
      if (key === "h" || key === "l") {
        const step = key === "h" ? -1 : 1;
        for (let n = laneAt + step; n >= 0 && n < lanes.length; n += step) {
          if (lanes[n].length) {
            move(lanes[n][Math.min(at, lanes[n].length - 1)].id);
            break;
          }
        }
      }
      return;
    }
    if (key === "Escape" && selected && !open) {
      setSelectedId(null);
      return;
    }
    if (!selected) return;
    if (key === "y" && inPrice) {
      // y in a price is Enter there: the field checks the price (and says
      // what's wrong under it), keeps it and saves the card.
      e.preventDefault();
      if (target) pressEnterIn(target);
      return;
    }
    if (key === "y") {
      e.preventDefault();
      if (selected.stage !== "review" || !selected.match.cardId) return;
      const next = neighbour(selected.id);
      // y in a quantity saves the number typed there.
      const typed = inQty ? Number.parseInt((target as HTMLInputElement).value, 10) : NaN;
      if (Number.isFinite(typed)) intake.actions.setQty(selected.id, typed);
      else intake.actions.confirm(selected.id);
      if (refused(selected.id)) return;
      land(next, inQty);
      return;
    }
    if (key === "o") {
      e.preventDefault();
      setOpenId(selected.id);
      return;
    }
    if (key === "p") {
      const field = document.querySelector<HTMLInputElement>(`[${PRICE_ATTR}="${selected.id}"]:not(:disabled)`);
      if (!field) return;
      e.preventDefault();
      field.focus();
      return;
    }
    if (key === "e") {
      e.preventDefault();
      openPhoto(selected.id, "front");
      return;
    }
    const tool = FIX_TOOLS.find((t) => t.key === key);
    if (tool) {
      e.preventDefault();
      // NEO-1073: swap and unpair act on one scan, so a tile of several opens to pick it.
      if ((key === "s" || key === "u") && (selected.scans?.length ?? 1) > 1) {
        setOpenId(selected.id);
        return;
      }
      // Reject and unpair take the card out of its lane: selection moves on.
      if (key === "x" || key === "X" || key === "u" || key === "d") setSelectedId(neighbour(selected.id));
      tool.run(intake, selected);
    }
  };
  const keyRef = useRef(onKey);
  useEffect(() => {
    keyRef.current = onKey;
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <div data-motion="high" className="space-y-4">
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset">
        <HomeSelect
          value={homeId}
          homes={homes}
          label={side === "inventory" ? "Put them in this box" : "Put them in this binder"}
          onChange={(id) => setSetup({ ...setup, homeId: id })}
        />
        <SetButton
          open={panel === "set"}
          onOpenChange={(o) => setPanel(o ? "set" : null)}
          onPick={setSetPick}
        />
        <NeonButton
          variant="secondary"
          outline
          aria-expanded={panel === "defaults"}
          aria-controls="intake-defaults-panel"
          onClick={() => setPanel(panel === "defaults" ? null : "defaults")}
        >
          Defaults: {setup.defaults.condition}
          {setup.defaults.grading ? `, ${setup.defaults.grading.grader}` : ""}
        </NeonButton>
        <div className="ml-auto min-w-[18rem] flex-1">
          <StageCounters sim={intake} compact />
        </div>
        {heldVariant && (
          <div className="w-full">
            {/* The price is set just below, in Common Prices. */}
            <ListingGateNote id={holdNoteId} line={intakeGateLine(kind, heldVariant, { needsPrice: true, needsCondition: false })} />
          </div>
        )}
        {panel === "defaults" && (
          <div id="intake-defaults-panel" className="w-full space-y-3 border-t border-rule pt-3">
            <DetailsFields
              runDefaults
              kind={kind}
              value={setup.defaults}
              onChange={(patch) => setSetup({ ...setup, defaults: { ...setup.defaults, ...patch } })}
            />
          </div>
        )}
        {kind === "box" && (
          <DemoCommonPrices
            key={picked ?? "wide"}
            checklists={priceChecklists}
            describedBy={heldVariant ? holdNoteId : undefined}
          />
        )}
      </div>

      <AddSources sim={intake} />

      <details className="rounded-md border border-rule px-3 py-2 text-sm text-ink-2">
        <summary className={`cursor-pointer rounded-sm text-ink ${RING}`}>Keyboard shortcuts</summary>
        <p className="mt-2 text-xs text-ink-3">Click or tab to a card to select it (it turns green), then:</p>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
          {KEY_HELP.map((k) => (
            <div key={k.keys} className="contents">
              <dt>
                <kbd className="font-mono text-ink">{k.keys}</kbd>
              </dt>
              <dd className="m-0">{k.does}</dd>
            </div>
          ))}
        </dl>
      </details>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2.6fr)_minmax(0,1fr)]">
        {LANES.map((lane, n) => {
          const items = lanes[n];
          const isReview = n === REVIEW_LANE;
          // Loose scans sit in this lane, above the pairs, and count towards it.
          const pile = lane.stages.includes("pairing");
          const count = items.length + (pile ? sim.loose.length : 0);
          return (
            <section
              key={lane.label}
              aria-label={`${lane.label}, ${count}`}
              className={`flex min-h-[16rem] flex-col rounded-lg border p-2 ${isReview ? "border-notice-warn-rule bg-notice-warn-bg/40" : "border-rule bg-raised"}`}
            >
              <header className="mb-2 flex items-center justify-between gap-2 px-1">
                {/* Takes programmatic focus: a photo's viewer falls back to its lane's heading. */}
                <h2 tabIndex={-1} className={`m-0 text-sm font-semibold text-ink ${RING}`}>
                  {lane.label}
                </h2>
                <span className="text-sm font-bold tabular-nums text-ink-2">{count}</span>
              </header>
              {isReview && (
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  {/* Always there, so the cards below never shift when one would appear. */}
                  <NeonButton
                    size="1"
                    variant="primary"
                    className="max-sm:min-h-11"
                    disabled={sim.counts.matched === 0}
                    onClick={intake.actions.saveAllConfident}
                  >
                    Save {sim.counts.matched} matched
                  </NeonButton>
                  {wide && (
                    <NeonButton
                      size="1"
                      variant="secondary"
                      outline
                      className="max-sm:min-h-11"
                      disabled={sim.counts.likelyBase === 0}
                      onClick={intake.actions.saveLikelyBase}
                    >
                      Save {sim.counts.likelyBase} Likely Base
                    </NeonButton>
                  )}
                  {/* NEO-1098: which colour is which, for a box run's seen prices. */}
                  {kind === "box" && <SeenPriceKey cards={items.map(seenOf)} className="ml-auto" />}
                </div>
              )}
              {pile && (
                <div className="mb-2 empty:hidden">
                  <LoosePile sim={intake} dense />
                </div>
              )}
              <ul className={`m-0 list-none space-y-2 overflow-auto p-0 ${isReview ? "" : "max-h-[36rem]"}`}>
                {items.map((i) => (
                  <li
                    key={`${i.id}-${i.stage}`}
                    {...{ [TILE_ATTR]: i.id }}
                    onFocusCapture={() => {
                      setSelectedId(i.id);
                      if (!open && needsDrawer(i) && shut.current !== i.id) setOpenId(i.id);
                    }}
                    onClick={(e) => {
                      if (needsDrawer(i)) {
                        setSelectedId(i.id);
                        if (!(e.target as HTMLElement).closest("button, input, select, a, label")) setOpenId(i.id);
                        return;
                      }
                      setSelectedId(i.id);
                      // A click on a waiting card (not on one of its controls)
                      // puts the caret in its quantity, number selected, so
                      // typing replaces it (Jason, 2026-10-28).
                      if (isReview && !(e.target as HTMLElement).closest("button, input, select, a, label")) {
                        e.currentTarget.querySelector<HTMLInputElement>(`[${QTY_ATTR}]:not(:disabled)`)?.focus();
                      }
                    }}
                    className={i.stage === "saved" ? "intake-arrive intake-saved rounded-md" : "intake-arrive"}
                  >
                    {isReview ? (
                      <ReviewTile
                        item={i}
                        which={whichOf(i)}
                        salesSeen={seenOf(i)}
                        sim={intake}
                        selected={i.id === selected?.id}
                        onOpen={() => setOpenId(i.id)}
                        onYes={() => yesClicked(i.id)}
                        onEnter={() => nextQty(i.id)}
                        onSplit={merges(i) ? () => splitTile(i) : undefined}
                        onPriceEnter={kind === "box" ? (cents) => savePriced(i.id, cents) : undefined}
                        onKeepPrice={(cents) => keepPrice(i, cents)}
                        defaults={defaultsFor(i)}
                        editOf={editOf}
                        onOpenPhoto={openPhoto}
                      />
                    ) : (
                      <MiniTile
                        item={i}
                        wide={intake.wide}
                        selected={i.id === selected?.id}
                        edit={editOf(i.id, "front")}
                        onOpenPhoto={(opener) => openPhoto(i.id, "front", opener)}
                      />
                    )}
                  </li>
                ))}
              </ul>
              {/* NEO-1098: once for every tile's seen prices (a box run's), under the last card. */}
              {isReview && kind === "box" && items.some((i) => seenPrices(seenOf(i)).length > 0) && (
                <PriceCaveat place="footnote" className="mt-2 px-1" />
              )}
            </section>
          );
        })}
      </div>

      {open && (
        <Overlay labelledBy="intake-drawer-title" onClose={closeDrawer}>
          <Drawer
            item={open}
            sim={intake}
            setup={{ ...setup, defaults: defaultsFor(open) }}
            homes={homes}
            kind={kind}
            onClose={closeDrawer}
            onKeepPrice={(cents) => keepPrice(open, cents)}
            editOf={editOf}
            onOpenPhoto={openPhoto}
            onSplit={merges(open) ? () => splitTile(open) : undefined}
            onTakeOut={(scanId) => {
              // The drawer stays on the tile when its first scan leaves it.
              const next = open.scans?.find((scan) => scan.id !== scanId)?.id;
              if (next && scanId === open.id) {
                setOpenId(next);
                setSelectedId(next);
              }
            }}
          />
        </Overlay>
      )}
      {/* After the drawer, so it opens over it; Escape closes only the viewer. */}
      {viewing &&
        (() => {
          const item = findScan(viewing.itemId);
          if (!item) return null;
          return (
            <DemoPhotoViewer
              item={item}
              label={item.match.cardId ? cardTitle(item.match.cardId) : item.front.file}
              edits={edits}
              onSave={(key, edit) => setEdits((all) => ({ ...all, [key]: edit }))}
              side={viewing.side}
              onClose={viewer.close}
            />
          );
        })()}
    </div>
  );
}

/**
 * NEO-1098 — the demo run bar's "Common Prices": the signed-in list itself
 * (`PriceList`), its lines read off the demo store.
 */
function DemoCommonPrices({
  checklists,
  describedBy,
}: {
  checklists: { variantId: VariantId; cards: number }[];
  describedBy: string | undefined;
}) {
  const prices = useCommonPrices(checklists.map((c) => c.variantId));
  const lines = checklists.flatMap(({ variantId, cards }): PriceLine[] => {
    const checklist = demoChecklist(variantId);
    if (!checklist || !prices) return [];
    const { set, variant } = checklist;
    const price = prices[variantId];
    return [
      {
        variantId: variantId as Id<"selectorOptions">,
        name: {
          title: `${setLabel(set)} ${variantLabel(variant)}`,
          where: setWhereLabel(set),
          order: [set.sport.name, set.season, set.brand.name, set.name, KIND_ORDER[variant.kind]],
        },
        cards,
        priceCents: price === undefined ? null : Math.round(price * 100),
      },
    ];
  });
  return <PriceList lines={lines} describedBy={describedBy} />;
}

/**
 * NEO-481 — the card photo viewer on a demo card: the turn and crop are kept
 * as numbers in the tab (`edits`, by `item:side`) and drawn over the scan,
 * never uploaded.
 */
function DemoPhotoViewer({
  item,
  label,
  edits,
  onSave,
  side,
  onClose,
}: {
  item: Item;
  label: string;
  edits: Record<string, PhotoEdit>;
  onSave: (key: string, edit: PhotoEdit) => void;
  side: "front" | "back";
  onClose: () => void;
}) {
  const sideOf = (s: "front" | "back"): PhotoSideSource | undefined => {
    const imageUrl = demoScanUrl(item, s);
    const key = `${item.id}:${s}`;
    return imageUrl
      ? numbersOnlySide({ imageUrl, edit: edits[key], previewKey: `demo-intake:${key}`, onSave: (edit) => onSave(key, edit) })
      : undefined;
  };
  const source: PhotoSource = { label, front: sideOf("front"), back: sideOf("back") };
  return <CardPhotoViewer source={source} initialSide={side} onClose={onClose} />;
}

/** NEO-1073 — "scan 2 of 3" for a tile of several scans; nothing for one. */
function scanName(index: number, of: number): string | undefined {
  return of > 1 ? `scan ${index + 1} of ${of}` : undefined;
}

/** NEO-481 — the key a demo photo button carries in every lane (`photoOpenerProps`). */
function demoOpenerKey(itemId: string, side: "front" | "back"): string {
  return `demo:${itemId}:${side}`;
}

/** The photo button keyed `key` that can take focus (the drawer's shares keys with the inert tile under it). */
function liveOpener(key: string): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>(`[${PHOTO_OPENER_ATTR}="${key}"]`);
  return Array.from(all).find((el) => !el.closest("[inert]")) ?? null;
}

/** NEO-481 — a demo scan as a button that opens the viewer, drawn with the collector's edit. */
function PhotoButton({
  item,
  side,
  size,
  edit,
  onOpen,
  hideFileName,
  scan,
  which = "",
}: {
  item: Item;
  side: "front" | "back";
  size: "sm" | "md" | "lg";
  hideFileName?: boolean;
  /** NEO-1073: which of a tile's scans this is ("scan 2 of 3"), when it shows several. */
  scan?: string;
  /** NEO-1073: ", card 2 of 2" where several tiles are this card. */
  which?: string;
  edit: PhotoEdit | undefined;
  onOpen: (opener: HTMLElement) => void;
}) {
  const card = item.match.cardId ? cardTitle(item.match.cardId) : (side === "front" ? item.front : item.back)?.file;
  return (
    <button
      type="button"
      aria-label={`Open ${side} of ${card ?? "this scan"}${which}${scan ? `, ${scan}` : ""}`}
      {...photoOpenerProps(demoOpenerKey(item.id, side))}
      onClick={(e) => onOpen(e.currentTarget)}
      className={`block shrink-0 cursor-zoom-in rounded-md ${RING}`}
    >
      <ScanImage item={item} side={side} size={size} edit={edit} hideFileName={hideFileName} />
    </button>
  );
}

/** The border every tile shares: green when selected, else pink (no match), orange (check it) or blue (likely Base). */
function edge(item: Item, selected: boolean, wide = false): string {
  if (selected) return "border-neon-green-text";
  if (item.stage !== "review") return "border-rule";
  const band = bandOf(item, wide);
  if (band === "likelyBase") return "border-notice-info-rule";
  return band === "none" ? "border-neon-pink-text" : band === "check" ? "border-notice-warn-rule" : "border-rule";
}

function MiniTile({
  item,
  wide,
  selected,
  edit,
  onOpenPhoto,
}: {
  item: Item;
  /** NEO-939: a wide pick's saved card names its checklist, and nothing is cut off. */
  wide: boolean;
  selected: boolean;
  edit: PhotoEdit | undefined;
  onOpenPhoto: (opener: HTMLElement) => void;
}) {
  const title = item.stage === "saved" ? cardTitle(item.match.cardId) : (item.read.player ?? "Reading…");
  const wideSaved = wide && item.stage === "saved";
  // NEO-943: in Reading & matching the file name is for a screen reader only.
  const inPairing = item.stage === "pairing" || item.stage === "matching";
  // The scan opens the viewer; the words beside it select the card. A narrow
  // lane (three or more columns at desktop) has no room for both on a row, so
  // the words wrap under the scan at full width rather than squeezing to a
  // sliver (WCAG 2.5.8: the button stays at least 24px either way).
  return (
    <div
      className={`flex w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md border-2 bg-surface p-1.5 ${edge(item, selected)}`}
    >
      <PhotoButton item={item} side="front" size="sm" edit={edit} onOpen={onOpenPhoto} hideFileName={inPairing} />
      <button
        type="button"
        aria-pressed={selected}
        className={`relative min-h-6 min-w-24 flex-1 self-stretch rounded-sm px-1 text-left text-xs ${RING}`}
      >
        <span className={`block font-medium text-ink-2 ${wideSaved ? "wrap-anywhere" : "truncate"}`}>{title}</span>
        {wideSaved && item.match.cardId && (
          <span className="block wrap-anywhere text-ink-2">{cardVersionLine(item.match.cardId)}</span>
        )}
        <span className="block truncate text-ink-3">
          {item.stage === "saved"
            ? `qty ${item.qty}`
            : item.read.number
              ? `#${item.read.number}`
              : !inPairing && item.front.file}
        </span>
        {inPairing && <span className="sr-only">, {item.front.file}</span>}
      </button>
    </div>
  );
}

/**
 * A card waiting for you. Clicking it (anywhere but a control) puts the
 * caret in its quantity. Its first line is the scans beside the title (the
 * words go under the scans where the lane is too narrow for both, so that
 * line's height then follows its words); its second line starts with Yes.
 * The next card slides up into the top card's spot.
 */
function ReviewTile({
  item,
  which,
  salesSeen,
  sim,
  selected,
  onOpen,
  onYes,
  onEnter,
  onSplit,
  onPriceEnter,
  onKeepPrice,
  defaults,
  editOf,
  onOpenPhoto,
}: {
  item: Item;
  /** NEO-1073: ", card 2 of 2" where several tiles are this card; "" otherwise. */
  which: string;
  /** NEO-1098: what recent sales say about the card; `undefined`: nothing to show. */
  salesSeen: CardPrices | undefined;
  sim: IntakeSim;
  selected: boolean;
  onOpen: () => void;
  onYes: () => void;
  onEnter: () => void;
  /** NEO-1073: present only while saving this tile would put scans together. */
  onSplit: (() => void) | undefined;
  /** NEO-481: a box run's price field; absent for a binder, which never shows a price. */
  onPriceEnter: ((priceCents: number | null) => void) | undefined;
  /** Keep what the price field holds, without saving. */
  onKeepPrice: (cents: number | null) => void;
  defaults: Details;
  editOf: (itemId: string, side: "front" | "back") => PhotoEdit | undefined;
  onOpenPhoto: (scanId: string, side: "front" | "back", opener: HTMLElement) => void;
}) {
  const titleId = useId();
  return (
    <div className={`rounded-md border-2 bg-surface p-2 ${edge(item, selected, sim.wide)}`}>
      <div className="flex flex-wrap gap-2">
        {/* Every scan of the card, its front and back kept together. */}
        <div className="flex max-w-full shrink-0 flex-wrap gap-2">
          {(item.scans ?? [item]).map((scan, n, all) => (
            <div key={scan.id} className="flex max-w-full flex-wrap gap-1">
              {(["front", "back"] as const).map((s) => (
                <PhotoButton
                  key={s}
                  item={scan}
                  side={s}
                  size="sm"
                  which={which}
                  scan={scanName(n, all.length)}
                  edit={editOf(scan.id, s)}
                  onOpen={(o) => onOpenPhoto(scan.id, s, o)}
                />
              ))}
            </div>
          ))}
        </div>
        {/* Under the scans when the lane is too narrow for both, as on the signed-in screen. */}
        <div className="min-w-0 flex-1 basis-[7rem] space-y-1">
          <p id={titleId} className="m-0 truncate text-sm font-semibold text-ink">
            {cardTitle(item.match.cardId)}
            {which && <span className="sr-only">{which}</span>}
          </p>
          <TwinLine which={which} />
          {item.match.cardId && (
            <EbaySoldLink
              href={soldSearchUrlOf(cardSearchWords(item.match.cardId))}
              card={`${cardTitle(item.match.cardId)}${which}`}
            />
          )}
          {sim.wide && item.match.cardId && (
            <p className="m-0 text-xs text-ink-2 wrap-anywhere">{cardVersionLine(item.match.cardId)}</p>
          )}
          <ItemBadge item={item} wide={sim.wide} />
          {item.match.reason && <p className="m-0 line-clamp-3 text-xs text-ink-3">{item.match.reason}</p>}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <NeonButton
          size="1"
          variant="primary"
          disabled={!item.match.cardId}
          onClick={(e) => {
            // The card's own click would select the card just saved.
            e.stopPropagation();
            onYes();
          }}
          aria-keyshortcuts="y"
        >
          Yes
        </NeonButton>
        <NeonButton size="1" variant="secondary" outline onClick={onOpen} aria-keyshortcuts="o">
          Review
        </NeonButton>
        <QtyField compact item={item} sim={sim} onEnter={onEnter} describedBy={titleId} />
        {onPriceEnter && (
          <PriceField
            tile
            item={item}
            defaults={defaults}
            which={which}
            seen={salesSeen}
            onKeep={onKeepPrice}
            onEnter={onPriceEnter}
          />
        )}
        {onSplit && (
          <NeonButton
            size="1"
            variant="secondary"
            outline
            className="max-sm:min-h-11"
            {...{ [SPLIT_ATTR]: item.id }}
            aria-describedby={titleId}
            // A press must not take focus from the count: leaving it would save.
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSplit}
          >
            Different Cards
          </NeonButton>
        )}
      </div>
    </div>
  );
}

function Drawer({
  item,
  sim,
  setup,
  homes,
  kind,
  onClose,
  onKeepPrice,
  editOf,
  onOpenPhoto,
  onSplit,
  onTakeOut,
}: {
  item: Item;
  sim: IntakeSim;
  setup: Setup;
  homes: { id: string; name: string }[];
  kind: "binder" | "box";
  onClose: () => void;
  /** As the tile's: keep what the price field holds. */
  onKeepPrice: (cents: number | null) => void;
  editOf: (itemId: string, side: "front" | "back") => PhotoEdit | undefined;
  onOpenPhoto: (scanId: string, side: "front" | "back", opener: HTMLElement) => void;
  onSplit: (() => void) | undefined;
  /** A tool is about to take this scan off the tile. */
  onTakeOut: (scanId: string) => void;
}) {
  const scans = item.scans ?? [item];
  const several = scans.length > 1;
  const [picking, setPicking] = useState(false);
  const foot = usePinnedFoot();
  const details = effectiveDetails(item, setup.defaults);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-rule-strong px-5 py-3">
        <h2 id="intake-drawer-title" tabIndex={-1} className="m-0 min-w-0 wrap-anywhere text-xl font-bold text-ink">
          {cardTitle(item.match.cardId)}
        </h2>
        <NeonButton size="1" variant="secondary" outline onClick={onClose}>
          Close
        </NeonButton>
      </div>
      {/* Only this part scrolls, so Close is always in reach (as the card drawer does). */}
      <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        <ItemBadge item={item} wide={sim.wide} />
        {/* Two large cards are wider than a phone's drawer; the back then goes under the front. */}
        {scans.map((scan, n) => (
          <div key={scan.id} className="space-y-2">
            <div className="flex flex-wrap gap-3">
              {(["front", "back"] as const).map((s) => (
                <PhotoButton
                  key={s}
                  item={scan}
                  side={s}
                  size="lg"
                  scan={scanName(n, scans.length)}
                  edit={editOf(scan.id, s)}
                  onOpen={(o) => onOpenPhoto(scan.id, s, o)}
                />
              ))}
            </div>
            {several && (
              <FixTools
                item={scan}
                sim={sim}
                part="scan"
                scan={scanName(n, scans.length)}
                onRun={(key) => {
                  if (key !== "x" && key !== "X" && key !== "u") return;
                  onTakeOut(scan.id);
                  // The button leaves with the scan: focus goes back to the title.
                  requestAnimationFrame(() => document.getElementById("intake-drawer-title")?.focus());
                }}
              />
            )}
          </div>
        ))}
        <NeedsYou item={item} sim={sim} onPick={() => setPicking(true)} />
        {picking ? (
          <CardPicker item={item} sim={sim} onDone={() => setPicking(false)} />
        ) : (
          <button type="button" onClick={() => setPicking(true)} className={`text-sm text-neon-blue-text underline ${RING}`}>
            Wrong card? Find it
          </button>
        )}
        <FixTools item={item} sim={sim} showKeys part={several ? "card" : undefined} />
        <HomeSelect
          value={item.homeId}
          homes={homes}
          label="This card goes in"
          onChange={(id) => sim.actions.moveHome(item.id, id)}
        />
        <DetailsFields
          kind={kind}
          value={details}
          onChange={(p) => (p.priceCents !== undefined ? onKeepPrice(p.priceCents) : sim.actions.setDetails(item.id, p))}
          dense
        />
        <div ref={foot} className={`flex flex-wrap items-center gap-3 ${PINNED_FOOT}`}>
          <QtyField item={item} sim={sim} onEnter={onClose} />
          <NeonButton
            variant="primary"
            disabled={!item.match.cardId || item.stage !== "review"}
            onClick={() => {
              sim.actions.confirm(item.id);
              onClose();
            }}
          >
            Save this card
          </NeonButton>
          {onSplit && (
            <NeonButton
              variant="secondary"
              outline
              className="max-sm:min-h-11"
              aria-describedby="intake-drawer-title"
              {...{ [SPLIT_ATTR]: item.id }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onSplit}
            >
              Different Cards
            </NeonButton>
          )}
        </div>
      </div>
    </div>
  );
}
