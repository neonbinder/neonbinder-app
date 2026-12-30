import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  Fragment,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useSearchParams } from "react-router";
import { useAuth } from "@clerk/clerk-react";
import { useAction, useMutation, useQueries, useQuery } from "convex/react";
import type { OptimisticLocalStore } from "convex/browser";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, type RunLineKind } from "@/components/modules/RunLedger";
import { Input } from "@/components/primitives/Input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ENTRY_TOO_MANY_PIXELS } from "@/convex/lib/extractRejections";
import { intakePrintedCount } from "@/convex/lib/intakeMatch";
import { classifyIntake } from "@/lib/placeholders/intake-kind";
import { usePlaceholderUpload } from "@/src/hooks/usePlaceholderUpload";
import { useWarmPreprocess } from "@/src/hooks/useWarmPreprocess";
import { useOneOffQuery } from "@/src/hooks/useOneOffQuery";
import { useLeaveGuard } from "@/src/hooks/useLeaveGuard";
import { Dropzone } from "@/app/print/placeholders/dropzone";
import { ScanImage } from "@/app/print/placeholders/scan-image";
import CopyButton from "@/components/modules/CopyButton";
import CardPhotoViewer, { VIEWER_WORDS } from "@/components/modules/CardPhotoViewer/CardPhotoViewer";
import ScanPhotoViewer from "@/components/modules/CardPhotoViewer/ScanPhotoViewer";
import { CardPhoto } from "@/components/modules/CardPhotoViewer/EditedPhoto";
import { copyPreviewKey } from "@/components/modules/CardPhotoViewer/convexEdits";
import { ON_THE_WAY_REASON, viewOnlySource } from "@/components/modules/CardPhotoViewer/sources";
import type { PhotoSource } from "@/components/modules/CardPhotoViewer/types";
import { PHOTO_OPENER_ATTR, photoOpenerProps, usePhotoViewer } from "@/components/modules/CardPhotoViewer/usePhotoViewer";
import { asPendingPhotoEdit } from "@/lib/photo-edit/geometry";
import Overlay from "../../prototypes/p1/Overlay";
import { EMPTY_DRILL } from "../catalog/drill";
import {
  homesOnSide,
  commonPriceRefusalVariant,
  isCommonPriceRefusal,
  useCard,
  useCardPrices,
  useCommonPrices,
  cardPricesKey,
  type CardPrices,
  useContainers,
  useCopyPhotos,
  useDefaultCondition,
  SideProvider,
  useListingGate,
  useSide,
  writeErrorMessage,
} from "../data/store";
import { setLabel, variantLabel } from "../data/labels";
import { CameoTag } from "../CameoTag";
import type { CopyPhotos, Side } from "../data/types";
import CommonPrice from "../inventory/CommonPrice";
import {
  gateNoteLabel,
  intakeGateLine,
  ListingGateNote,
  SyncStatusLink,
  unpricedCardsLine,
  useIntakeRunLock,
} from "../inventory/listing/ListingGate";
import PrintPriceStickers from "../stickers/PrintPriceStickers";
import { MINT_AT_A_TIME, stickerCaption, type StickerCopy } from "../stickers/stickerPlan";
import { usePageApi } from "../pageApi";
import {
  EMPTY_LANES,
  canRetryPhoto,
  bandOfRow,
  cardLabel,
  columnsClear,
  EDIT_RENDERING_LINE,
  editStateOf,
  parseMinPrice,
  LINE_VIEW_ONLY_LINE,
  lineRetryLine,
  scanOpenerKey,
  linePhotosOf,
  loneTarget,
  STILL_READING_LINE,
  pairTarget,
  type PhotoSideName,
  type PhotoViewerTarget,
  pressEnterIn,
  pricePrefill,
  savedPhotoLine,
  savedPhotoTarget,
  tilePrice,
  failedText,
  inNaturalOrder,
  LEAVE_INTAKE_LINE,
  laneOf,
  photoLabels,
  PHOTO_NEWS_QUIET_MS,
  PHOTO_OUT_OF_TRIES_LINE,
  PHOTO_RUN_CLOSED_LINE,
  PHOTO_SET_ASIDE_LINE,
  PHOTO_TOO_BIG_LINE,
  PHOTO_WONT_OPEN_LINE,
  photoChanges,
  photoLine,
  photoNewsOf,
  photoStates,
  type PhotoChanges,
  type PhotoStates,
  besideTwins,
  drawnTiles,
  proposedCount,
  readOf,
  rowReason,
  RUN_CLOSED_LINE,
  noticeReadsPhotos,
  runNotice,
  runSummary,
  type IntakeImage,
  type IntakeMatchRow,
  type PairRead,
  tileLabel,
  wideNames,
  whyNotSave,
  joinWideRows,
  seenCardIds,
  type CardEntry,
  type DescribedCard,
  type WideMatchRow,
  zipOverLimitLine,
  type CardSummary,
  type HeldScans,
  type Lanes,
} from "./realLanes";
import {
  BandBadge,
  HomeSelect,
  PINNED_FOOT,
  PRICE_ATTR,
  COMPACT_QTY_BOX,
  PriceInput,
  QTY_ATTR,
  RING,
  StageBadge,
  TwinLine,
  usePinnedFoot,
  useResultsInView,
} from "./ui";
import { DRAWER_PARAM } from "../drawerParams";
import CommonPrices from "./CommonPrices";
import { EbaySoldLink, PriceCaveat, SeenPriceKey, seenPrices } from "../inventory/SalesSeen";
import { goToCommonPrices, PRICE_ROW_ATTR, PRICE_UNSENT_ATTR } from "./goToCommonPrices";
import RealSetButton from "./RealSetButton";
import { SerialField, useSerials, type Serials } from "./serial";
import { asksForSerial } from "@/convex/lib/serialAsk";
import WidePickChecklist from "./WidePickChecklist";
import { CheckActions, DrawerVersions, GroupQuestion, Prompt } from "./wideChecks";
import AddCardsChecklist from "./AddCardsChecklist";
import SetChangeDialog from "./SetChangeDialog";
import ScanStockPhotoAsk from "./ScanStockPhotoAsk";
import { ScannerJoin, SPEECH_AFTER_FOCUS_MS, startRefusal } from "./ScannerJoin";
import {
  beginSend,
  finishSend,
  heldIntakeKey,
  holdFiles,
  readHeld,
  releaseForNewRun,
  removeHeld,
  retryHeld,
  sayHeld,
  setHeldHomeKind,
  updateHeldSetup,
  useHeldIntake,
  type Condition,
  type Grader,
  type HeldIntake,
  type HomeKind,
  type RunDefaults,
  pickArgs,
  pickKeyOf,
  type VariantPick,
} from "./heldIntake";
import { cardsToAsk, fitsScope, useBinderFits, type FitsReader, type SuggestedBinder } from "./binderFits";
import "./intake.css";

/**
 * The photos dropped in this tab, by file name, as object URLs: a photo still
 * cropping has no crop to sign yet, so its tile shows the file as picked.
 * Gone after a reload, when the tile falls back to its name alone.
 */
const LocalPhotos = createContext<ReadonlyMap<string, string>>(new Map());

/**
 * NEO-382 — Add cards from photos, signed in: the NEO-369 demo's "Mission
 * Control" screen on the real pipeline. One screen on both sides (the
 * collection files into binders, the inventory into boxes).
 *
 * A run is the unit: one placeholder upload session filing into one home,
 * matched in one variant (`convex/intakeRuns.ts`). It lives on the URL
 * (`?run=`), so it survives a closed tab, and recent runs are listed when no
 * run is open. The run starts with the first photos dropped; more photos join
 * it while its session is open.
 *
 * Every photo travels the lanes left to right (`./realLanes`): reading,
 * pairing and matching (one column), then "Needs you". Automation is "correct but fixable"
 * (Jason, 2026-10-27): the matcher proposes and explains, and nothing saves
 * until the collector says yes (Save, Enter in the count, or "Save all
 * matched"). Each save is idempotent per pair, so a double click never
 * counts a card twice; a card scanned twice in one run asks first.
 *
 * Keys on the selected card (as in the demo): j/k move, y saves, o opens,
 * e opens its front photo, p jumps to its price (box runs), s swaps sides,
 * u unpairs, d sets it aside, v steps through its other pictures. In the count
 * field only digits type; Enter saves and moves on.
 *
 * Photos can be dropped at any time (NEO-452). Nothing leaves the browser until
 * the run has a home and a set, plus a condition when the box lists on
 * marketplaces for a collector set up for syncing (NEO-370). Until then the
 * photos wait in the zone's tray (`./heldIntake`), then go up by themselves. The
 * server refuses a run with no set, and an unready run the same way. After "Done
 * adding photos" on a run into a box that lists, "See what's syncing" links to
 * Inventory → Sync status.
 *
 * With no set picked there is no price to ask about. NEO-975: a set with no
 * common price holds nothing back. A box run or setup for it shows the note with
 * the common price choices (`CommonPrice`) right in it, before and during the
 * run, until one is set, and never takes focus for the price alone. Each card
 * can carry its own price instead: the tile's, or the Default Price for Run in Defaults. A
 * save with neither and no common price is refused. No Start button, and nothing
 * here goes in the URL but `?tab=add` and `?run=`: the tray and the panels are
 * in-view state.
 *
 * Photos go up in this order: open a session, start the run, open it, then
 * upload into it. A refusal then comes before any bytes move, and the run is
 * there to take edits while a big drop uploads. A zip has to upload first (it
 * starts its own job), so it reads the setup as it stands afterwards.
 *
 * A saved card takes its scans with it (NEO-427): the server puts the pair on
 * the saved line after the save, and the tile says how that went (`PhotoLine`),
 * with one polite line for what landed (`usePhotoNews`).
 *
 * Past collecting, one line says where the run stands (NEO-446, `runNotice`),
 * from the job row alone so a refresh on `?run=` says the same. A run that went
 * wrong offers "Start a new run"; one where nothing reached the lanes hides them.
 *
 * Every photo on the screen opens the card photo viewer (NEO-481): a loose
 * photo, a pair in Reading & matching or Needs you, the review drawer's, and a Saved
 * tile's, failed and unread photos too ("Crop by hand"), where auto crop most
 * often misses. There the collector turns a photo a quarter turn or crops it
 * by hand, and saving makes a new image file (the viewer is a dialog, so it
 * stays out of the URL). The server decides per open what can be edited and
 * from what. A save is accepted at once and renders in the background: the
 * tile says "Touching it up…" (its thumbnail already turned) until the new
 * version lands, or what went wrong with Try again, the old photo staying up
 * meanwhile. A pair not saved yet is read and matched again after a new crop.
 *
 * A box run's tiles and its drawer also carry each card's own price (NEO-481;
 * binders never do): prefilled with the Default Price for Run, else the common
 * price. Left as it started, or blank, it writes nothing, so the default never
 * freezes onto the copy; a different price goes on that card alone, never on
 * a common price. NEO-975: a card needs it (or the Default Price for Run) only when
 * its checklist has no common price. A save with neither is refused
 * (`COMMON_PRICE_NEEDED`): for the run's own set the keyboard goes to the note
 * already on screen, and a card matched outside it gets the same choices for its
 * own checklist.
 *
 * NEO-931: the same screen is the top-level Add Cards page (`/add-cards`,
 * `anyHome`). Its one picker offers the binders and the boxes with nothing
 * picked; until a home is picked a drop is refused, no scanner code is minted
 * and no checklist shows. The screen's side (and everything side-dependent in
 * it) then follows the open run's home, else the picked one.
 *
 * Not yet: finding the set from the photos (the public demo's "Set: from the
 * photos" stays a demo).
 */

export const RUN_PARAM = "run";


const TILE_ATTR = "data-intake-tile";
const REVIEW_HEADING_ID = "intake-needs-you";
const PAIRING_HEADING_ID = "intake-pairing";
/** The card drawer's heading: its dialog is the one dialog the page's keys still act in. */
const DRAWER_TITLE_ID = "intake-drawer-title";
const DRAWER = `[role="dialog"][aria-labelledby="${DRAWER_TITLE_ID}"]`;
/** Saved lines whose photos one read asks for (the server's `MAX_PHOTOS_OF`). */
const MAX_LINE_PHOTOS = 100;
/** NEO-1102 — said when a print went through but its count could not be saved. */
export const STICKERS_NOT_RECORDED = "Printed, but we couldn't save that. You may see some of these as new again.";
/** Marks "Done adding photos" for focus moves (a control carries no DOM id). */
const DONE_ATTR = "data-intake-done";
/** Marks a lane's section, so a photo's viewer can fall back to that lane's heading. */
const LANE_ATTR = "data-intake-lane";

/**
 * NEO-481 — the photo button keyed `key` that can take focus (one in the card
 * drawer can share a key with the tile under it, which is inert then).
 */
function liveOpener(key: string): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>(`[${PHOTO_OPENER_ATTR}="${key}"]`);
  return Array.from(all).find((el) => !el.closest("[inert]")) ?? null;
}

/**
 * A stable place for focus that lost its own: "Done adding photos" when it is
 * drawn, else the Reading & matching column's heading. Used after a Back the user answered
 * "Stay" (`useLeaveGuard`), and when a close takes away the control that held
 * focus (NEO-459). False while neither is drawn yet (the page is still loading),
 * so the leave guard tries again.
 */
function parkFocus(): boolean {
  const target =
    document.querySelector<HTMLElement>(`[${DONE_ATTR}]`) ?? document.getElementById(PAIRING_HEADING_ID);
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: "nearest" });
  return true;
}

/**
 * NEO-411: a Try again moves the photo out of the pile, so its button unmounts
 * and focus would fall to the page. On the next frame, if it did, land on the
 * next photo left in the pile, or else on the pile's heading (WCAG 2.4.3).
 * NEO-446: Set aside moves a photo the same way. Bring back has its own path
 * (`settleReturningPhoto`), because it knows which tile to land on.
 */
function refocusInPile(entryIndex: number): void {
  // Always move: the photo's own tile and button leave where they are once its
  // row changes, which can land after this frame, so focus left on them would
  // drop to the page when they unmount.
  requestAnimationFrame(() => {
    const next = Array.from(document.querySelectorAll<HTMLElement>("[data-loose-photo]")).find(
      (el) => el.dataset.loosePhoto !== String(entryIndex),
    );
    (next ?? document.getElementById(PAIRING_HEADING_ID))?.focus();
  });
}

/** How long a brought-back photo's tile keeps its fallback, in case a re-pair takes the tile away. */
const RETURNED_TILE_WATCH_MS = 10_000;

/** A photo brought back, until focus has landed for it. `landedUntil` is set once it is on the tile. */
interface ReturningPhoto {
  entryIndex: number;
  landedUntil?: number;
}

/**
 * NEO-446: where focus goes after Bring back, called each time the lanes change.
 * Its button stays mounted until the photo repaints, so this waits on the lanes
 * rather than a timer. Then the photo's tile takes focus, or the Reading & matching heading
 * if it came back as something else. A done photo can re-pair a moment after
 * that and take the tile with it, which also falls to the heading. Focus the
 * collector has moved elsewhere is left alone. Answers what to keep watching.
 */
function settleReturningPhoto(wanted: ReturningPhoto, lanes: Lanes): ReturningPhoto | null {
  const { entryIndex, landedUntil } = wanted;
  if (lanes.looseAside.some((i) => i.entryIndex === entryIndex)) return wanted;
  const active = document.activeElement;
  const focusIsFree = !active || active === document.body || !active.isConnected;
  const watching = landedUntil !== undefined && Date.now() <= landedUntil;
  const tile = lanes.loose.some((i) => i.entryIndex === entryIndex)
    ? document.querySelector<HTMLElement>(`[data-loose-photo="${entryIndex}"]`)
    : null;
  if (tile) {
    if (landedUntil === undefined && focusIsFree) {
      tile.focus();
      return { entryIndex, landedUntil: Date.now() + RETURNED_TILE_WATCH_MS };
    }
    return watching && active === tile ? wanted : null;
  }
  if (focusIsFree && (landedUntil === undefined || watching)) {
    document.getElementById(PAIRING_HEADING_ID)?.focus();
  }
  return null;
}

const CONDITIONS: Condition[] = ["Mint", "Near Mint", "Excellent", "Very Good", "Good", "Poor"];
const GRADERS: Grader[] = ["PSA", "BGS", "SGC", "CGC", "TAG"];

/** The zone's line while a drop would wait rather than go. */
const WAITING_HINT =
  "JPEG, PNG, WebP or one zip. Drop them whenever. They wait here until the run is set up, then go up on their own. Keep them in scan order (front, back, front, back): that's how they pair.";

const today = () => new Date().toISOString().slice(0, 10);

const KEY_HELP: { keys: string; does: string }[] = [
  { keys: "j k ↓ ↑", does: "next, previous card" },
  { keys: "y", does: "save it" },
  { keys: "o", does: "open it" },
  { keys: "e", does: "open its front photo to turn or crop" },
  { keys: "p", does: "jump to its price (boxes)" },
  { keys: "v", does: "its next picture (variation)" },
  { keys: "s", does: "swap front and back" },
  { keys: "u", does: "unpair" },
  { keys: "d", does: "set it aside" },
  { keys: "Enter", does: "in a count: save, next card" },
];

export interface RealAddCardsTabProps {
  /** The card whose drawer is open, ringed in the checklist's rows. */
  selectedCardId: string | null;
  /** NEO-931: the top-level Add Cards page: binders and boxes in one picker, none of them preselected. */
  anyHome?: boolean;
  /** Told the screen's side whenever it changes, so the page's card drawer follows it (NEO-931). */
  onSide?: (side: Side) => void;
}

/** NEO-931: what a drop says on Add Cards before a home is picked. */
const PICK_A_HOME_LINE = "Pick a binder or box first: the cards need somewhere to go.";
/** NEO-931: the drop zone's hint until a home is picked. */
const PICK_A_HOME_HINT = "Pick a binder or box up top, then add your photos.";

/** NEO-931: a home as Add Cards names it outside the picker, whose headings already say the kind (NEO-938). One binder and one box may share a name. */
function homeLabel(name: string, kind: string): string {
  return `${name} (${kind === "box" ? "box" : "binder"})`;
}

/** NEO-931: a drop on a run still loading, with photos waiting that may not be for its kind of home. */
const RUN_LOADING_LINE = "Still loading this run. Drop more in a moment.";
/** NEO-931: why a run takes no more photos while others wait for the other kind of home. */
function otherKindLine(held: HeldIntake, then: string): string {
  const one = held.files.length === 1;
  const what = classifyIntake([...held.files]).kind === "zip" ? "zip is" : one ? "photo is" : "photos are";
  const them = one ? "it" : "them";
  const home = held.homeKind ? `a ${held.homeKind}` : "another run";
  return `Your waiting ${what} for ${home}. Press New run to send ${them}, or remove ${them}, then ${then}.`;
}

/** A run into a binder takes no Default Price for Run: the field is a box's, and a box's leftover must not ride along (NEO-931). */
function withoutMinPrice(defaults: RunDefaults): RunDefaults {
  const next = { ...defaults };
  delete next.minPriceCents;
  return next;
}

export default function RealAddCardsTab(props: RealAddCardsTabProps) {
  const side = useSide();
  const { userId } = useAuth();
  // NEO-931: one pile for the Add Cards page, whichever side its pick is on, so a new pick keeps the photos.
  const heldKey = heldIntakeKey(userId, props.anyHome ? "any" : side);
  // Keyed: the setup below is seeded once from the photos held for this key.
  return <AddCardsScreen key={heldKey} heldKey={heldKey} {...props} />;
}

/** What `createIntakeRun` was sent, to compare with the setup once the run has loaded. */
interface Handover {
  runId: Id<"intakeRuns">;
  homeId: string;
  /** The pick as it was sent (`pickKeyOf`). */
  pickKey: string;
  /** The setup's pick as it was sent: where Cancel puts the setup back (NEO-795). */
  pick: VariantPick;
  defaults: RunDefaults;
}

function AddCardsScreen({
  heldKey,
  selectedCardId,
  anyHome = false,
  onSide,
}: { heldKey: string } & RealAddCardsTabProps) {
  useWarmPreprocess();
  const pageSide = useSide();
  const containers = useContainers();
  const { notify } = usePageApi();
  const [params, setParams] = useSearchParams();
  const runParam = params.get(RUN_PARAM);
  // A hand-edited `?run=` that is not an id at all would throw in the query's
  // validator; it reads as a run that is gone instead.
  const runId = (runParam && /^[a-z0-9]{16,64}$/.test(runParam) ? runParam : null) as Id<"intakeRuns"> | null;

  const run = useQuery(api.intakeRuns.getIntakeRun, runId ? { runId } : "skip");
  const recent = useQuery(api.intakeRuns.listMyIntakeRuns, runParam ? "skip" : {});
  // NEO-416 — loading is not "nothing there": until the homes and the `?run=`
  // run load, a drop or "Use a scanner" would read as no home ("Make a binder
  // first") or no run (a second run, and the URL moved off this one).
  const runLoading = runId !== null && run === undefined;
  const loading = containers === undefined || runLoading;
  // NEO-931: the Add Cards page offers both sides' homes until a run is open;
  // an open run moves only among homes of its own kind (`setIntakeRunHome`).
  const everyHome = () => [...homesOnSide(containers, "collection"), ...homesOnSide(containers, "inventory")];
  const homes = !anyHome
    ? homesOnSide(containers, pageSide)
    : run
      ? homesOnSide(containers, run.homeKind === "box" ? "inventory" : "collection")
      : everyHome();

  // Setup before the run exists. Once it does, the run's own fields rule.
  // Photos already held bring back the setup they were waiting on.
  const [homeId, setHomeId] = useState<string>(() => readHeld(heldKey).setup?.homeId ?? "");
  const [variant, setVariant] = useState<VariantPick | null>(() => readHeld(heldKey).setup?.variant ?? null);
  const [defaults, setDefaults] = useState<RunDefaults>(() => readHeld(heldKey).setup?.defaults ?? { acquiredOn: today() });
  const [panel, setPanel] = useState<null | "set" | "defaults">(null);
  /**
   * NEO-795: a set pick the server held back because the run has matched, unsaved
   * scans. Nothing was written; the question shows once the Set panel has folded.
   */
  const [setChoice, setSetChoice] = useState<{
    runId: Id<"intakeRuns">;
    pick: VariantPick;
    count: number;
    fromTitle: string;
  } | null>(null);
  /** The setup's variant before the pick that raised `setChoice`; Cancel puts it back. */
  const variantBeforeChoice = useRef<VariantPick | null | undefined>(undefined);
  /** Counts live picks and returns to the run's own set: only the latest pick's answer may raise the question. */
  const pickSeq = useRef(0);
  // NEO-931: the Add Cards page never falls back to a home the collector did not pick.
  const pickedHome = homes.some((h) => h.id === homeId) ? homeId : anyHome ? "" : (homes[0]?.id ?? "");
  const pickedKind = homes.find((h) => h.id === pickedHome)?.kind === "box" ? "box" : "binder";
  const kind = !anyHome ? (pageSide === "inventory" ? "box" : "binder") : run ? run.homeKind : pickedKind;
  const side: Side = !anyHome ? pageSide : kind === "box" ? "inventory" : "collection";
  useLayoutEffect(() => onSide?.(side), [side, onSide]);
  const held = useHeldIntake(heldKey);
  // NEO-931: the setup's own home, whatever run is on screen: where a send starts
  // its run. `homes` narrows to an open run's kind, so this looks at them all.
  const allHomes = anyHome ? everyHome() : homes;
  const setupHome = allHomes.find((h) => h.id === (anyHome ? homeId : pickedHome));
  const setupHomeKind: HomeKind | undefined = setupHome && (setupHome.kind === "box" ? "box" : "binder");
  // Leaving a run (New run, Back) leaves its Default Price for Run behind: carried over, it
  // would lift the hold and send the next drop into a listing box with no press.
  // During render, so no commit ever pairs the bare URL with the old Min.
  // NEO-931: box photos that waited out a binder run keep it: it was typed for them.
  const dropMinPrice = () => setDefaults((setup) => ({ ...setup, minPriceCents: undefined }));
  const openKind = anyHome ? run?.homeKind : undefined;
  const [shown, setShown] = useState({ param: runParam, kind: openKind });
  if (shown.param !== runParam) {
    setShown({ param: runParam, kind: openKind });
    if (!runParam && !(held.homeKind === "box" && shown.kind === "binder")) dropMinPrice();
  } else if (openKind && shown.kind !== openKind) {
    setShown({ param: runParam, kind: openKind });
  }
  // NEO-931: the one rule that keeps held photos out of the other kind of home. With no
  // run open, a setup home that is not of the kind they are for stops being picked, so
  // the tray asks and the collector's next pick (which says what they are for now) sends
  // them. Unknown (dropped on a run that never loaded) asks too. During render, so no
  // commit is ever ready to send them there. Not while they are going up: if they get in,
  // the setup keeps its pick.
  if (
    anyHome &&
    !run &&
    !runLoading &&
    held.files.length > 0 &&
    !held.sending &&
    setupHomeKind &&
    setupHomeKind !== held.homeKind
  ) {
    setHomeId("");
    // Typed for that home, not for these.
    dropMinPrice();
  }

  const startStream = useMutation(api.placeholderStream.startPlaceholderStream);
  const closeStream = useMutation(api.placeholderStream.closePlaceholderStream);
  const cancelBatch = useMutation(api.placeholderPipeline.cancelPlaceholderBatch);
  const createRun = useMutation(api.intakeRuns.createIntakeRun);
  const setRunVariant = useMutation(api.intakeRuns.setIntakeRunVariant);
  const setRunDefaults = useMutation(api.intakeRuns.setIntakeRunDefaults);
  const setRunHome = useMutation(api.intakeRuns.setIntakeRunHome);
  const usualCondition = useDefaultCondition();
  const { upload } = usePlaceholderUpload();
  /** A pile `classifyIntake` refused, for the zone to explain. */
  const [refusedPile, setRefusedPile] = useState<File[]>([]);
  /** NEO-931: the line the last drop on Add Cards was refused with; the zone shows it, the status line says it. */
  const [refusedLine, setRefusedLine] = useState("");
  const [localPhotos, setLocalPhotos] = useState<ReadonlyMap<string, string>>(new Map());
  const localUrls = useRef<string[]>([]);
  useEffect(() => () => localUrls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const say = (text: string) => sayHeld(heldKey, text);

  const job = useQuery(api.placeholderPipeline.getPlaceholderJob, run ? { jobId: run.jobId } : "skip");
  /**
   * NEO-529 — a session the server has just refused photos into because it
   * stopped collecting. Known here a moment before the job row says so, and that
   * moment matters: the held photos must not go up into it again. The ref is the
   * same fact for `sendPile`, which runs outside render.
   */
  const [closedJobId, setClosedJobId] = useState<string | null>(null);
  const closedJobs = useRef(new Set<string>());
  // Still loading the run's job reads as collecting, so the drop zone and the
  // scanner code don't blink out while a just-started run catches up.
  const collecting =
    !run || (run.jobId !== closedJobId && (job === undefined || job?.status === "collecting"));
  // NEO-459 — the collector closed this run, here or from anywhere else (the
  // scanner app's `d`). The idle sweep's close is not this: nobody said "done".
  const closedByUser = job?.streamClosedBy === "user";

  // NEO-459 — any close, the idle sweep's too, takes the drop zone, the scanner
  // code and "Done adding photos" with it. Focus inside them would fall to the
  // page, so it is parked. Focus anywhere else is left alone, which is why this
  // asks the leaving controls whether they held it (a ref cleanup runs while they
  // are still in the document) rather than only checking where focus ended up.
  //
  // Every commit, so "Done adding photos" leaving without a close (its job is
  // reloading) can't leave the flag set for a later one. A layout effect, so
  // `focusParked` is answered before RunWorkspace's landing effect reads it:
  // passive effects run children first.
  const focusWentWithClose = useRef(false);
  const focusParked = useRef(false);
  const wasCollecting = useRef(collecting);
  const watchFocus = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    return () => {
      if (el.contains(document.activeElement)) focusWentWithClose.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    const went = focusWentWithClose.current;
    const closed = wasCollecting.current && !collecting;
    focusWentWithClose.current = false;
    wasCollecting.current = collecting;
    focusParked.current = went && closed && focusFell() && parkFocus();
  });
  // NEO-484 — a run that failed with photos in says what most of them did, so its
  // line waits for the photos (the same read RunWorkspace makes, so one subscription)
  // rather than saying one thing and then the other.
  const noticeNeedsPhotos = !collecting && noticeReadsPhotos(job);
  const noticePhotos = useQuery(
    api.placeholderPipeline.listPlaceholderImages,
    run && noticeNeedsPhotos ? { jobId: run.jobId } : "skip",
  );
  // `job === undefined` is spelled out: a run known closed (NEO-529) is past
  // collecting before its job row has loaded, and a missing row is a different line.
  const notice =
    collecting || job === undefined || (noticeNeedsPhotos && noticePhotos === undefined)
      ? null
      : runNotice(job, noticePhotos);

  const { matches, savedArrived } = useRunMatches(run && (!notice?.hideWorkspace || (!!run.scope && !run.variantId)) ? run : null);
  const savedRows = useSavedRows(matches);

  // NEO-370, NEO-452 — the gate, on what the run (or the setup) will give its cards.
  const shownDefaults: RunDefaults = run?.defaults ?? defaults;
  const homeKind = run ? run.homeKind : kind;
  const homeName = run ? run.homeName : (homes.find((h) => h.id === pickedHome)?.name ?? `the ${kind}`);
  const targetHome: string | null = run ? run.homeId : pickedHome || null;
  // NEO-939: a pick is one checklist (`targetVariantId`) or a wider scope; `targetKey` tells any two apart.
  const widePicks = useQuery(api.intakeIdentify.widePicksAvailable, {}) === true;
  const targetVariantId: string | null = run ? (run.variantId ?? null) : (variant?.variantId ?? null);
  const targetKey: string | null = run ? pickKeyOf(run) : variant ? pickKeyOf(variant) : null;
  const targetWide = run ? !!run.scope && !run.variantId : !!variant?.scope;
  const targetTitle = run
    ? variant && pickKeyOf(variant) === targetKey
      ? variant.title
      : (runSetName(run) ?? null)
    : (variant?.title ?? null);
  const lock = useIntakeRunLock({
    homeId: targetHome,
    variantId: targetVariantId,
    condition: shownDefaults.condition ?? usualCondition,
    graded: shownDefaults.grading !== undefined,
    wide: targetWide,
  });
  // NEO-975: the note also shows for a missing common price, which holds nothing.
  const gateShown = lock.locked || lock.needsPrice;
  /** NEO-1098: a single checklist's Common Prices line counts the run's unsaved cards. */
  const unsavedCards = matches?.filter((m) => m.cardId && m.savedAt === undefined && !m.setAside).length ?? 0;
  const gateLine = gateShown ? intakeGateLine(homeName, targetTitle, lock, { collecting }) : "";
  const noHome = !loading && !run && !pickedHome;
  // NEO-931: on the Add Cards page "nothing picked" is known before the shelf loads.
  const refuseDrop = noHome || (anyHome && !runId && !homeId);
  const noHomeLine = anyHome ? PICK_A_HOME_LINE : `Make a ${kind} first: the cards need somewhere to go.`;
  // NEO-931: the run photos were dropped on while it loaded: its kind is theirs once it has.
  const [droppedOn, setDroppedOn] = useState<Id<"intakeRuns"> | null>(null);
  const heldForThisRun = held.homeKind === undefined && droppedOn === runId;
  // NEO-931: photos held for one kind of home never go into a run of the other.
  const heldForOtherKind =
    anyHome && !!run && held.files.length > 0 && held.homeKind !== run.homeKind && !heldForThisRun;
  // NEO-931: nor do more photos join them there, since a pile goes to one home.
  const joinRefusal = (then: string) =>
    held.sending
      ? undefined
      : heldForOtherKind
        ? otherKindLine(held, then)
        : anyHome && runLoading && held.files.length > 0 && !heldForThisRun
          ? RUN_LOADING_LINE
          : undefined;
  /** Why a drop right now is turned away. */
  const dropRefusal = refuseDrop ? noHomeLine : joinRefusal("drop these");
  // NEO-931: a refused drop's line is seen in the drop zone and heard from the status line. In the
  // zone only while it is still true: a run that has loaded is no longer loading.
  const refusalSaid = refusedLine !== "" && held.note === refusedLine;
  const zoneRefusal = refusalSaid && dropRefusal === refusedLine ? refusedLine : undefined;
  /**
   * May the photos go up by themselves? `lock.loaded` is not redundant with
   * `lock.ready`: this is the guard that keeps a set pick from auto-sending with
   * the condition rule still unknown. Elsewhere a loading gate reads as open,
   * because a person is about to press something and the server still refuses.
   * Here nobody presses anything, so "don't know yet" has to mean "wait".
   */
  const ready =
    !loading &&
    lock.loaded &&
    lock.ready &&
    targetHome !== null &&
    // NEO-529 — with no run open, photos a closed session left behind wait for
    // New run (`held.waitForNewRun`, kept in the store so a remount can't send
    // them). A fast refusal can even arrive before the closed run's `?run=` lands,
    // and "no run" must not read as "start one" then either.
    (run ? job?.status === "collecting" && run.jobId !== closedJobId && !heldForOtherKind : !held.waitForNewRun);
  /**
   * What can change the server's answer to a send; a failure isn't retried until
   * this moves. Only those fields: every refused start spends the shared hourly job
   * budget, so typing a Cost, Location, Notes or Acquired must never fire another.
   */
  const config = JSON.stringify([
    targetHome,
    targetKey,
    shownDefaults.minPriceCents,
    shownDefaults.condition ?? usualCondition,
    shownDefaults.grading !== undefined,
  ]);
  const gateNoteId = useId();
  const trayId = useId();
  const dropInput = useRef<HTMLInputElement>(null);
  const setButton = useRef<HTMLButtonElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const conditionRef = useRef<HTMLSelectElement>(null);
  /** NEO-975: the note's other fix, focused when the condition is what's still missing. */
  const conditionButton = useRef<HTMLButtonElement>(null);
  /** NEO-975: where the keyboard goes once a refused save's price is set; false when that card has gone. */
  const barReturn = useRef<(() => boolean) | null>(null);
  /** NEO-975: a save was refused for the run's own common price, which Common Prices already offers. */
  const focusPriceBar = (back: () => boolean, typedSince: TypedSince) => {
    barReturn.current = back;
    // A frame on, after the save's own focus move. An open dialog keeps the keyboard, and so
    // does any field typed in since the save went: leaving it would keep a half-typed price.
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at?.closest('[role="dialog"]') || (at && typedSince(at))) return;
      goToCommonPrices(targetVariantId ?? undefined);
    });
  };
  /** The note's button: open Defaults with the condition focused (once the panel is drawn). */
  const openCondition = () => {
    setPanel("defaults");
    requestAnimationFrame(() => conditionRef.current?.focus());
  };

  const openRun = (id: Id<"intakeRuns"> | null) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (id) next.set(RUN_PARAM, id);
      else next.delete(RUN_PARAM);
      return next;
    });

  // What a new run is sent: no Default Price for Run unless it goes into a box.
  const outgoing = kind === "box" ? defaults : withoutMinPrice(defaults);
  // The same for the run a send starts, which goes by the setup's home, not the screen's.
  const setupDefaults = (anyHome ? setupHomeKind : kind) === "box" ? defaults : withoutMinPrice(defaults);

  // Read by what lands after an await or a frame: the closure that started it
  // may be several renders old by then. Declared first, so the effects below
  // read this render's values.
  const current = {
    run,
    shownDefaults,
    homeId: setupHome?.id ?? "",
    allHomes,
    variant,
    defaults: setupDefaults,
    config,
    gateLine,
  };
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    updateHeldSetup(heldKey, { homeId, variant, defaults });
  }, [heldKey, homeId, variant, defaults]);
  // NEO-931: photos dropped while a run loaded are for that run.
  useEffect(() => {
    if (openKind && heldForThisRun) setHeldHomeKind(heldKey, openKind);
  }, [openKind, heldForThisRun, held.files.length, heldKey]);

  /** Into the run if there is one, else into the setup. */
  const writeDefaults = async (next: RunDefaults) => {
    const open = latest.current.run;
    if (!open) {
      setDefaults(next);
      return;
    }
    await setRunDefaults({ runId: open._id, defaults: next });
  };
  const handover = useRef<Handover | null>(null);
  /** The last run this setup became. */
  const lastStarted = useRef<Id<"intakeRuns"> | null>(null);
  /** NEO-931: a run the scanner button started, and the home it was asked for, until the run loads. */
  const scannerStart = useRef<{ runId: Id<"intakeRuns">; homeId: string } | null>(null);

  // Leaving a run takes the button that asked for it off the screen, so focus
  // lands on the drop zone, which is the next thing to do, once it is drawn. The
  // ask waits while the URL is still on the old run ("leaving") and for the zone
  // to draw ("arrived"). A run in the URL after arriving is a Back: the ask is over.
  const dropArea = useRef<HTMLDivElement>(null);
  // NEO-459 — the zone's wrapper also tells a close whether focus went with it (`watchFocus`).
  const dropAreaRef = useCallback(
    (el: HTMLDivElement | null) => {
      dropArea.current = el;
      const leaving = watchFocus(el);
      return () => {
        leaving?.();
        dropArea.current = null;
      };
    },
    [watchFocus],
  );
  const focusDropzone = useRef<null | "leaving" | "arrived">(null);
  /** NEO-931: the frame a refused drop's line is said on. */
  const refusalFrame = useRef(0);
  const cancelRefusal = () => cancelAnimationFrame(refusalFrame.current);
  useEffect(() => () => cancelAnimationFrame(refusalFrame.current), []);

  const startNewRun = () => {
    say("");
    releaseForNewRun(heldKey);
    // NEO-931: the tray said New run sends them, so a failure before the other run was opened goes too.
    if (heldForOtherKind) retryHeld(heldKey);
    focusDropzone.current = "leaving";
    openRun(null);
  };
  useEffect(() => {
    if (!focusDropzone.current) return;
    if (runParam) {
      if (focusDropzone.current === "arrived") focusDropzone.current = null;
      return;
    }
    focusDropzone.current = "arrived";
    const area = dropArea.current;
    if (!area) return;
    // A disabled input (a send still going) can't take focus, so the zone itself does.
    (area.querySelector<HTMLElement>('input[type="file"]:not(:disabled)') ?? area).focus();
    focusDropzone.current = null;
  }, [runParam, collecting]);

  /* ---------------------------------------------------------------- */
  /* A drop, and when it goes up                                       */
  /* ---------------------------------------------------------------- */

  const onFiles = (chosen: File[]) => {
    if (chosen.length === 0 || held.sending) return;
    setRefusedPile([]);
    setRefusedLine("");
    cancelRefusal();
    if (dropRefusal) {
      if (!anyHome) return say(dropRefusal);
      // NEO-931: cleared, then said on the next frame, so a second refusal is announced too.
      say("");
      setRefusedLine(dropRefusal);
      refusalFrame.current = requestAnimationFrame(() => say(dropRefusal));
      return;
    }
    // NEO-931: dropped onto a run, they are for it (not known while it loads); else for the setup's home.
    const forKind = run ? run.homeKind : runLoading ? undefined : setupHomeKind;
    const refused = holdFiles(heldKey, chosen, { homeId, variant, defaults }, anyHome ? forKind : undefined);
    if (refused) setRefusedPile(refused);
    else if (runLoading) setDroppedOn(runId);
  };

  // A drop while the shelf loaded, onto a shelf that loaded empty.
  // NEO-931: not on the Add Cards page, which refuses that drop outright
  // (`refuseDrop`). Photos in its tray were taken with a home; if the pick goes
  // (a deleted home, New run off a linked run) they wait for the next one.
  useEffect(() => {
    if (anyHome || !noHome || held.files.length === 0 || held.sending) return;
    removeHeld(heldKey);
    sayHeld(heldKey, noHomeLine);
  }, [anyHome, noHome, held.files.length, held.sending, heldKey, noHomeLine]);

  /** Start the run over this job, from the setup as it stands now. */
  const startRun = async (jobId: string) => {
    const setup = latest.current;
    if (!setup.variant) throw new Error("Pick a set first: cards are matched in it.");
    // NEO-931: the picked home was deleted while the send was starting.
    if (anyHome && !setup.homeId) throw new Error(noHomeLine);
    // NEO-931: the pick can have moved while they went up. They are for where the run starts, so
    // a send that fails from here keeps that pick and its Default Price for Run.
    if (anyHome) {
      setHeldHomeKind(heldKey, setup.allHomes.find((h) => h.id === setup.homeId)?.kind === "box" ? "box" : "binder");
    }
    const pick = setup.variant;
    const sent = { homeId: setup.homeId, pickKey: pickKeyOf(pick)!, defaults: setup.defaults };
    const id = await createRun({
      jobId,
      homeId: sent.homeId as Id<"collectionContainers">,
      ...pickArgs(pick),
      defaults: sent.defaults,
    });
    handover.current = { runId: id, ...sent, pick };
    lastStarted.current = id;
    // Gone from this tab already: `openRun` would pull the collector back to it.
    if (mounted.current) openRun(id);
  };

  /** Answers what the status line should say, and whether the files are up. */
  const sendPile = async (pile: File[]): Promise<SendOutcome> => {
    const isZip = classifyIntake(pile).kind === "zip";
    // A zip's counts are the archive's, not its photos: the job row speaks for it now.
    const sentWords = (out: { kind: "zip" | "images"; uploaded: number; failed: number; total: number }) =>
      out.kind === "zip"
        ? ""
        : out.failed === 0
          ? `Sent ${out.uploaded} photo${out.uploaded === 1 ? "" : "s"}.`
          : `Sent ${out.uploaded} of ${out.total} photos. ${out.failed} failed.`;
    const refused = (out: { reason: string; overLimitMb?: number }) => ({
      sent: false,
      note:
        out.overLimitMb !== undefined
          ? zipOverLimitLine(out.overLimitMb)
          : `${isZip ? "Couldn't send that zip" : "Couldn't send these photos"}: ${out.reason}.`,
    });
    // Scan order is upload order, and a zip is unpacked in natural filename
    // order, so loose photos go up the same way. Here and not in the hook: the
    // hook sends in the exact order it is handed, so each screen decides its own.
    const ordered = isZip ? pile : inNaturalOrder(pile);
    // NEO-529 — the run's session stopped collecting during the send (finished
    // from another tab or the scanner, or swept), so the server refused the rest.
    // The run's own line already says it is all in, so this line carries only
    // the tally. The photos that never went in stay held: they wait in the tray
    // and go up by themselves once a new run is open, never into this one.
    const sentOrClosed = (
      out: { kind: "zip" | "images"; uploaded: number; failed: number; total: number; batchClosed?: true; closedAt?: number },
      jobId: string,
    ): SendOutcome => {
      if (!out.batchClosed) return { sent: true, note: sentWords(out) };
      // Recorded the moment the refusal is known, before anything renders.
      closedJobs.current.add(jobId);
      const keep = ordered.slice(out.closedAt ?? 0);
      const note =
        out.uploaded === 0 && keep.length === out.total
          ? out.total === 1
            ? "Your photo didn't get in. It's waiting."
            : "None of your photos got in. They're waiting."
          : `${out.uploaded} of ${out.total} got in. ${keep.length} ${keep.length === 1 ? "is" : "are"} waiting.`;
      return { sent: true, note, keep, closedJobId: jobId };
    };
    const open = latest.current.run;
    if (open) {
      // Known closed already (the job row can lag the refusal): hold them for a new run.
      if (closedJobs.current.has(open.jobId)) {
        return { sent: true, note: `${pileWords(pile)} waiting.`, keep: pile, closedJobId: open.jobId };
      }
      const out = await upload(ordered, { source: "web", jobId: open.jobId });
      return out.ok ? sentOrClosed(out, open.jobId) : refused(out);
    }
    if (isZip) {
      // A zip starts its own job, so it can't go after the run.
      const out = await upload(pile, { source: "web" });
      if (!out.ok) return refused(out);
      try {
        await startRun(out.jobId);
      } catch (error) {
        // That batch is already running, and paid for. Left alone it reads cards for
        // a run that doesn't exist, and a retry would start a second one beside it.
        await cancelBatch({ jobId: out.jobId }).catch(() => {});
        throw error;
      }
      return { sent: true, note: sentWords(out) };
    }
    const session = await startStream({ source: "web" });
    if (!session.started || !session.jobId) return { sent: false, note: startRefusal(session.reason) };
    try {
      await startRun(session.jobId);
    } catch (error) {
      // A session with no run would hold an active-batch slot until the idle sweep.
      void closeStream({ jobId: session.jobId }).catch(() => {});
      throw error;
    }
    const out = await upload(ordered, { source: "web", jobId: session.jobId });
    return out.ok ? sentOrClosed(out, session.jobId) : refused(out);
  };

  const sendHeld = useEffectEvent(async () => {
    const claimed = beginSend(heldKey);
    if (!claimed) return;
    const pile = [...claimed];
    const added = new Map(localPhotos);
    for (const file of pile) {
      // Only types every browser draws; a HEIC photo keeps its name alone.
      if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type) || added.has(file.name)) continue;
      const url = URL.createObjectURL(file);
      localUrls.current.push(url);
      added.set(file.name, url);
    }
    setLocalPhotos(added);
    say(classifyIntake(pile).kind === "zip" ? "Sending your zip…" : "Sending your photos…");
    let outcome: SendOutcome;
    try {
      outcome = await sendPile(pile);
    } catch (error) {
      outcome = { sent: false, note: writeErrorMessage(error) };
    }
    const closedId = outcome.closedJobId;
    if (closedId) {
      closedJobs.current.add(closedId);
      // Committed before the held pile changes below, so the render that sees the
      // photos still waiting already reads the run as closed and can't send them.
      flushSync(() => setClosedJobId(closedId));
    }
    const keep = outcome.keep ?? [];
    finishSend(
      heldKey,
      keep.length > 0 ? pile.filter((file) => !keep.includes(file)) : pile,
      outcome.sent ? null : latest.current.config,
      // Kept from a closed session: they wait for New run, in the store.
      keep.length > 0,
    );
    say(outcome.note);
  });
  useEffect(() => {
    if (held.files.length === 0 || held.sending || !ready || held.failedConfig === config) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the async send; its one synchronous write is the thumbnails, made from the files as the send claims them
    void sendHeld();
  }, [held.files.length, held.sending, held.failedConfig, ready, config]);

  // A late gate answer can take the tray away with focus on one of its buttons (the
  // tray steps aside in the same commit that makes the screen ready, before any
  // effect can look). `HeldTray` flags it while the button is still there.
  const trayFocusGone = useRef(false);
  const flagTrayFocus = useCallback(() => {
    trayFocusGone.current = true;
  }, []);
  useEffect(() => {
    if (!trayFocusGone.current) return;
    trayFocusGone.current = false;
    const focused = document.activeElement;
    if (!focused || focused === document.body) statusLine.current?.focus({ preventScroll: true });
  });

  /* ---------------------------------------------------------------- */
  /* The handover: from the setup to the run                           */
  /* ---------------------------------------------------------------- */

  /**
   * Between `createRun` and the run's first load, a change lands in the setup,
   * where the run never reads it. Once it loads, write across whatever moved, once.
   * A pick of the common price in the held note never touches the setup (it is the
   * collector's, not the run's), so only the set, home and Defaults move across.
   */
  /**
   * NEO-795: the one way a run's set changes (a live pick, the handover, the
   * answer to the question). "asked" means the server wrote nothing because the
   * run has matched, unsaved scans; the question is raised and nothing is
   * re-matched until the collector answers.
   */
  const changeRunSet = async (
    runId: Id<"intakeRuns">,
    pick: VariantPick,
    matched?: "keep" | "again",
    seq?: number,
  ): Promise<"applied" | "asked" | "refused" | "stale"> => {
    try {
      const answer = await setRunVariant({ runId, ...pickArgs(pick), matched });
      if (answer) {
        // A later pick, or a return to the run's own set, has overtaken this one: nothing to ask.
        if (seq !== undefined && seq !== pickSeq.current) return "stale";
        setSetChoice({ runId, pick, count: answer.choose, fromTitle: targetTitle ?? "the current set" });
        return "asked";
      }
      return "applied";
    } catch (e) {
      notify(writeErrorMessage(e));
      return "refused";
    }
  };
  /**
   * NEO-931: the Add Cards page offers both kinds until the run loads, so the
   * pick can move to the other kind after the run was asked for. The run can't
   * move there (`setIntakeRunHome`), so say where it is going. The pick stays in
   * `homeId`, and New run offers it.
   */
  const tellIfPickedOtherKind = (sentHomeId: string) => {
    if (!anyHome || !run || homeId === sentHomeId) return;
    const late = everyHome().find((h) => h.id === homeId);
    if (late && (late.kind === "box") !== (run.homeKind === "box")) {
      notify(
        `This run is going into ${homeLabel(run.homeName, run.homeKind)}. Press New run to use ${homeLabel(late.name, late.kind)}.`,
      );
    }
  };
  const reconcileHandover = useEffectEvent((id: Id<"intakeRuns">) => {
    const scanned = scannerStart.current;
    if (scanned?.runId === id) {
      scannerStart.current = null;
      tellIfPickedOtherKind(scanned.homeId);
    }
    const sent = handover.current;
    if (!sent || sent.runId !== id) return;
    handover.current = null;
    tellIfPickedOtherKind(sent.homeId);
    const refused = (e: unknown) => notify(writeErrorMessage(e));
    if (pickedHome && pickedHome !== sent.homeId) {
      setRunHome({ runId: id, homeId: pickedHome as Id<"collectionContainers"> }).catch(refused);
    }
    if (variant && pickKeyOf(variant) !== sent.pickKey) {
      // A held question can still be cancelled: the setup goes back to the pick the run started with.
      if (variantBeforeChoice.current === undefined) variantBeforeChoice.current = sent.pick;
      void changeRunSet(id, variant).then((result) => {
        if (result === "applied" || result === "refused") variantBeforeChoice.current = undefined;
      });
    }
    if (JSON.stringify(outgoing) !== JSON.stringify(sent.defaults)) {
      setRunDefaults({ runId: id, defaults: outgoing }).catch(refused);
    }
  });
  const loadedRunId = run?._id;
  useEffect(() => {
    if (loadedRunId) reconcileHandover(loadedRunId);
  }, [loadedRunId]);

  // The URL moved off the run this screen just started (or was never on it): that
  // handover must not write onto the run if it's reopened later, and what the status
  // line said belonged to where we were. Unless a send is still going to say more.
  const noteParam = useRef(runParam);
  useEffect(() => {
    if (noteParam.current === runParam) return;
    const from = noteParam.current;
    noteParam.current = runParam;
    if (scannerStart.current?.runId !== runParam) scannerStart.current = null;
    if (handover.current?.runId === runParam) return;
    handover.current = null;
    // NEO-529 — first arrival at the run this screen just started is not leaving
    // anywhere. A send that ended before the address landed (a session closed
    // under a fast upload) has already said how it went, about this run.
    if (from === null && runParam !== null && runParam === lastStarted.current) return;
    if (!readHeld(heldKey).sending) sayHeld(heldKey, "");
  }, [heldKey, runParam]);
  // A send that finishes after this still says so, once, on the way back.
  useEffect(() => () => sayHeld(heldKey, ""), [heldKey]);

  /* ---------------------------------------------------------------- */
  /* Saying the note once, on a new set or home with no price         */
  /* ---------------------------------------------------------------- */

  /**
   * A pick or home change waiting on its answer. Consumed once, so closing the
   * panel, clearing the Default Price for Run or an Undo never says it again. An effect, not
   * a focus call in the pick: `onPick` runs before the Set panel's `close()`,
   * which would take focus back.
   */
  const pendingOpen = useRef<{ via: "pick" | "home"; pickKey?: string; homeId?: string } | null>(null);
  const [pickNonce, setPickNonce] = useState(0);
  const [opened, setOpened] = useState<{ takeFocus: boolean } | null>(null);
  /** The warning, for a screen reader, when focus doesn't carry it (the note itself isn't a live region). */
  const [gateNews, setGateNews] = useState("");
  // Said once, and only while it is still the note's line (none once the note goes). Left
  // standing, the same line coming back would read it out a second time.
  if (gateNews && gateNews !== gateLine) setGateNews("");
  /**
   * A set pick that leaves the photos waiting on a condition, with no common price
   * either, moves focus to the note's "Pick a condition", which the note describes.
   * The tray's region is muted from the pick until then, or it talks over the
   * note ("2 photos waiting on a condition"). A pick that needs nothing has the
   * tray say it again instead, remounting its words so the region speaks.
   * NEO-975: a missing price alone never takes focus (nothing waits on it); the
   * status line says it.
   */
  const [trayQuiet, setTrayQuiet] = useState(false);
  const [trayEpoch, setTrayEpoch] = useState(0);
  const sayTrayAgain = () => {
    setTrayQuiet(false);
    setTrayEpoch((n) => n + 1);
  };
  const expectOpen = (next: NonNullable<typeof pendingOpen.current>) => {
    pendingOpen.current = next;
    setGateNews("");
    setPickNonce((n) => n + 1);
  };
  /** The set pick was dropped: the run keeps its set, and so does the next New run. */
  const dropPendingSetPick = (pick: VariantPick) => {
    if (pendingOpen.current?.pickKey === pickKeyOf(pick)) pendingOpen.current = null;
    sayTrayAgain();
  };
  /**
   * A pick landed back on the run's own set while an earlier pick was held back or still
   * in flight: that pick no longer stands, so neither does its question.
   */
  const dropStaleSetPick = (): boolean => {
    pickSeq.current += 1;
    if (!setChoice && variantBeforeChoice.current === undefined) return false;
    if (variantBeforeChoice.current !== undefined) setVariant(variantBeforeChoice.current);
    variantBeforeChoice.current = undefined;
    if (setChoice) {
      if (pendingOpen.current?.pickKey === pickKeyOf(setChoice.pick)) pendingOpen.current = null;
      setSetChoice(null);
    }
    sayTrayAgain();
    return true;
  };
  const closeSetChoice = () => {
    setSetChoice(null);
    requestAnimationFrame(() => setButton.current?.focus());
  };
  const cancelSetChoice = (moveFocus = true) => {
    const ask = setChoice;
    if (ask) {
      if (variantBeforeChoice.current !== undefined) setVariant(variantBeforeChoice.current);
      dropPendingSetPick(ask.pick);
      say(`Staying in ${ask.fromTitle}.`);
    }
    variantBeforeChoice.current = undefined;
    if (moveFocus) closeSetChoice();
    else setSetChoice(null);
  };
  // The Set panel opening again over a question that was already showing (a shortcut, a
  // reset) would unmount it unanswered and bring it back on the next fold: that is a Cancel.
  // A question raised while the panel is still open is not showing yet, and waits for the fold.
  const choiceShowing = useRef(false);
  const cancelShownChoice = useEffectEvent(() => cancelSetChoice(false));
  useEffect(() => {
    const showing = setChoice !== null && panel !== "set";
    if (choiceShowing.current && setChoice !== null && panel === "set") cancelShownChoice();
    choiceShowing.current = showing;
  }, [setChoice, panel]);
  const answerSetChoice = (matched: "keep" | "again") => {
    const ask = setChoice;
    if (!ask) return;
    variantBeforeChoice.current = undefined;
    closeSetChoice();
    void changeRunSet(ask.runId, ask.pick, matched).then((result) => {
      if (result === "applied") {
        const n = ask.count;
        say(
          matched === "keep"
            ? `Got it! New scans match in ${ask.pick.title}. Your ${n === 1 ? "1 match stays" : `${n} matches stay`} put.`
            : `Matching ${n === 1 ? "1 card" : `${n} cards`} again in ${ask.pick.title}…`,
        );
      } else if (result === "refused") {
        dropPendingSetPick(ask.pick);
      }
    });
  };
  const settlePendingOpen = useEffectEvent(() => {
    const pending = pendingOpen.current;
    if (!pending || loading) return;
    // An open run answers through the server: wait for its fields to get there.
    if (pending.pickKey !== undefined && pending.pickKey !== targetKey) return;
    if (pending.homeId !== undefined && pending.homeId !== targetHome) return;
    if (!lock.loaded) return;
    pendingOpen.current = null;
    if (!lock.needsPrice) {
      // Nothing opens, so nothing else says what the pick did to the waiting photos.
      if (trayQuiet) sayTrayAgain();
      return;
    }
    // NEO-975: only a missing condition still holds anything, so only it moves focus.
    setOpened({ takeFocus: pending.via === "pick" && lock.needsCondition });
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one edge, consumed once, on the server's answer for a pick; a value derived in render would reopen the panel after every close
    settlePendingOpen();
  }, [loading, targetHome, targetKey, pickNonce, lock.loaded, lock.needsPrice]);
  useEffect(() => {
    if (!opened) return;
    // A frame on, and after `close()`'s own frame that returns focus to Set.
    const frame = requestAnimationFrame(() => {
      const focused = document.activeElement;
      const free = !focused || focused === document.body || focused === setButton.current;
      // A home change never moves focus (WCAG 3.2.2).
      const fix = conditionButton.current;
      if (opened.takeFocus && free && fix) fix.focus();
      else setGateNews(latest.current.gateLine);
      // Either way something has said it: the button and its note, or the news region.
      setTrayQuiet(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [opened]);
  // A note that goes may take the keyboard with it: focus lands on the drop zone, the next
  // thing to do, unless the collector already moved it (on "Pick a condition" while the note
  // stays). NEO-975: after a refused save, setting the price goes back to that card instead.
  // NEO-1098: a price set for a refused save goes back to its card from the price's own line too, which stays.
  const wasShown = useRef(gateShown);
  const wasPriceless = useRef(lock.needsPrice);
  useEffect(() => {
    const noteWent = wasShown.current && !gateShown;
    const priceSet = wasPriceless.current && !lock.needsPrice && gateShown;
    wasShown.current = gateShown;
    wasPriceless.current = lock.needsPrice;
    if (!noteWent && !priceSet) return;
    const frame = requestAnimationFrame(() => {
      const back = barReturn.current;
      barReturn.current = null;
      const at = document.activeElement;
      // A box holding a price not saved yet keeps the keyboard: leaving it would save it.
      const onPriceLine = !!at?.closest(`[${PRICE_ROW_ATTR}]`) && !at.hasAttribute(PRICE_UNSENT_ATTR);
      // A card that can't be gone back to leaves the keyboard where it is, unless it fell.
      if (!(focusFell() || (back && onPriceLine)) || back?.() || !focusFell()) return;
      (priceSet ? conditionButton.current : (dropInput.current ?? statusLine.current))?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [gateShown, lock.needsPrice]);

  /* ---------------------------------------------------------------- */

  const setupBar = (
    <div className="flex flex-wrap items-end gap-4 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset">
      {run && run.homeKind !== kind ? (
        // A run opened from the other side (a box run under Collection) keeps
        // its home; it moves only among homes of its own kind.
        <p className="m-0 flex flex-col gap-1 text-sm">
          <span className="text-xs font-semibold text-ink-2">Going into</span>
          <span className="font-semibold text-ink">{run.homeName}</span>
        </p>
      ) : (
        <HomeSelect
          value={run ? run.homeId : pickedHome}
          homes={homes}
          label={anyHome ? "Put them in" : kind === "box" ? "Put them in this box" : "Put them in this binder"}
          placeholder={anyHome ? "Pick a binder or box" : undefined}
          groups={
            anyHome
              ? [
                  { label: "Binders", homes: homes.filter((h) => h.kind !== "box") },
                  { label: "Boxes", homes: homes.filter((h) => h.kind === "box") },
                ]
              : undefined
          }
          onChange={(id) => {
            expectOpen({ via: "home", homeId: id });
            // NEO-931: the pick answers a refused drop's line, said or about to be.
            cancelRefusal();
            if (held.note === PICK_A_HOME_LINE) say("");
            if (!run) {
              // NEO-931: a pick made while photos wait says what they are for now. Not one
              // made as they go up, or as another run loads: that pick is for what comes next.
              if (anyHome && !runLoading && !held.sending && held.files.length > 0) {
                // The tray said a pick sends them, so an earlier failure doesn't hold them.
                if (!pickedHome) retryHeld(heldKey);
                setHeldHomeKind(heldKey, homes.find((h) => h.id === id)?.kind === "box" ? "box" : "binder");
              }
              return setHomeId(id);
            }
            const name = homes.find((h) => h.id === id)?.name ?? `the ${kind}`;
            setRunHome({ runId: run._id, homeId: id as Id<"collectionContainers"> })
              .then(() => say(`The next cards you save go into ${name}.`))
              .catch((e: unknown) => {
                if (pendingOpen.current?.homeId === id) pendingOpen.current = null;
                notify(writeErrorMessage(e));
              });
          }}
        />
      )}
      <RealSetButton
        open={panel === "set"}
        onOpenChange={(o) => setPanel(o ? "set" : null)}
        current={targetTitle}
        buttonRef={setButton}
        currentKey={targetKey}
        runOpen={!!run}
        wide={widePicks}
        restore={
          widePicks && run?.pickTitle !== undefined
            ? { drill: { ...EMPTY_DRILL, ...run.pickPath }, anySport: run.scope?.kind === "any" }
            : null
        }
        onPick={async (pick) => {
          if (run && variantBeforeChoice.current === undefined) variantBeforeChoice.current = latest.current.variant;
          setVariant(pick);
          // The tray's region stays quiet while the drill is open; the fold (below) opens what the pick needs.
          setTrayQuiet(true);
          if (!run) return true;
          pickSeq.current += 1;
          const result = await changeRunSet(run._id, pick, undefined, pickSeq.current);
          if (result === "refused") dropPendingSetPick(pick);
          if (result === "applied") {
            variantBeforeChoice.current = undefined;
            // This pick took effect, so an earlier held-back one has nothing left to ask.
            setSetChoice(null);
          }
          return result === "applied";
        }}
        onReturn={dropStaleSetPick}
        onFold={(pick) => {
          expectOpen({ via: "pick", pickKey: pickKeyOf(pick)! });
          setTrayQuiet(true);
        }}
      />
      <NeonButton
        variant="secondary"
        outline
        aria-expanded={panel === "defaults"}
        aria-controls="intake-defaults-panel"
        onClick={() => setPanel(panel === "defaults" ? null : "defaults")}
      >
        Defaults: {shownDefaults.condition ?? usualCondition}
        {shownDefaults.grading ? `, ${shownDefaults.grading.grader}` : ""}
        {homeKind === "box" && shownDefaults.minPriceCents !== undefined ? `, $${centsText(shownDefaults.minPriceCents)}` : ""}
      </NeonButton>
      {/* Also with no run open, for photos a closed session left behind: they
          wait for this press (NEO-529), even after the screen remounted. */}
      {(run || held.waitForNewRun) && (
        <NeonButton variant="secondary" outline className="ml-auto" onClick={startNewRun}>
          New run
        </NeonButton>
      )}
      {/* In the bar, right above the panel: on a phone it would fall below a tall panel otherwise. */}
      {gateShown && (
        <div className="w-full">
          {/* A missing common price is set just below, in Common Prices. */}
          <ListingGateNote id={gateNoteId} line={gateLine} label={gateNoteLabel(lock)}>
            {lock.needsCondition && (
              <NeonButton
                ref={conditionButton}
                size="1"
                variant="secondary"
                outline
                className="max-sm:min-h-11"
                aria-describedby={gateNoteId}
                onClick={openCondition}
              >
                Pick a condition
              </NeonButton>
            )}
          </ListingGateNote>
        </div>
      )}
      {panel === "defaults" && (
        <div id="intake-defaults-panel" className="w-full border-t border-rule pt-3">
          <DefaultsFields
            value={shownDefaults}
            showPrice={homeKind === "box"}
            conditionRef={conditionRef}
            onChange={writeDefaults}
            onRefused={(e) => notify(writeErrorMessage(e))}
          />
        </div>
      )}
      {/* NEO-939, NEO-1098: a box run's common prices sit with its other settings: one checklist's, or each a wide pick's cards fall in. */}
      {homeKind === "box" &&
        (targetWide
          ? run && <CommonPrices key={`prices-${run._id}`} runId={run._id} />
          : targetVariantId &&
            !lock.setHasNoCards && (
              <CommonPrices
                key={`prices-${targetVariantId}`}
                variantId={targetVariantId}
                cards={unsavedCards}
                describedBy={lock.needsPrice ? gateNoteId : undefined}
              />
            ))}
    </div>
  );

  const failed = held.failedConfig === config;
  // The tray steps aside while they're going up, or about to: the status line has it then.
  const goingUp = ready && !failed;
  const waiting = held.sending || goingUp ? [] : held.files;
  const jobClosed = !!run && !collecting;
  const trayLine =
    waiting.length === 0
      ? ""
      : jobClosed
        ? `${pileWords(waiting)} waiting. This run's all in, so start a new run.`
        : heldForOtherKind || (!run && held.waitForNewRun)
          ? `${pileWords(waiting)} waiting. Press New run to send ${waiting.length === 1 ? "it" : "them"}.`
          : anyHome && noHome
            ? `${pileWords(waiting)} waiting. Pick a binder or box and they're off.`
            : !loading && lock.needsSet
              ? `${pileWords(waiting)} waiting. Pick a set and they're off.`
              : lock.setHasNoCards
                ? "That set has no cards to match against yet. Pick another one."
                : lock.needsCondition
                  ? `${pileWords(waiting)} waiting on a condition.`
                  : `${pileWords(waiting)} waiting.`;
  const tray = (
    <HeldTray
      id={trayId}
      line={trayLine}
      quiet={trayQuiet}
      epoch={trayEpoch}
      alone={jobClosed}
      onFocusGoing={flagTrayFocus}
      onRemove={() => {
        removeHeld(heldKey);
        setRefusedPile([]);
        (dropInput.current ?? statusLine.current)?.focus();
        say("Photos removed.");
      }}
      onRetry={
        failed && ready
          ? () => {
              retryHeld(heldKey);
              // The old failure is still there, and focus would read it out again.
              say("Trying again…");
              // The button is about to go with the tray; the status line says how it goes.
              statusLine.current?.focus({ preventScroll: true });
            }
          : undefined
      }
    />
  );
  // An open run can still mint its code, set or no set.
  const scannerHold =
    anyHome && noHome
      ? "Pick a binder or box first, then get a code."
      : run || !pickedHome
        ? undefined
        : lock.needsSet
          ? "Pick a set first, then get a code."
          : lock.setHasNoCards
            ? "That set has no cards to match against yet. Pick another one, then get a code."
            : lock.needsCondition
              ? "Pick a condition first, then get a code."
              : undefined;

  return (
    <SideProvider value={side}>
      <div data-motion="high" className="space-y-4">
        {setupBar}
        {setChoice && panel !== "set" && (
          <SetChangeDialog
            count={setChoice.count}
            fromTitle={setChoice.fromTitle}
            toTitle={setChoice.pick.title}
            onKeep={() => answerSetChoice("keep")}
            onAgain={() => answerSetChoice("again")}
            onCancel={() => cancelSetChoice()}
          />
        )}
        {/* NEO-976: asked after a save, until answered, whether the card photos may be stock photos. */}
        {run && <ScanStockPhotoAsk key={run._id} runId={run._id} onError={(e) => notify(writeErrorMessage(e))} />}
        {runParam && (!runId || run === null) && (
          <p className="m-0 rounded-md border border-rule p-3 text-sm text-ink-2">
            That run isn&apos;t yours or is gone.{" "}
            <button type="button" className={`text-neon-blue-text underline ${RING}`} onClick={startNewRun}>
              Start a new one
            </button>
          </p>
        )}
        {collecting && (
          <div ref={dropAreaRef} tabIndex={-1} className="space-y-4 outline-none">
            <Dropzone
              quiet
              files={refusedPile}
              disabled={held.sending}
              onFilesWhileDisabled={() => say("Still sending. Drop the rest in a moment.")}
              inputRef={dropInput}
              hint={
                anyHome && refuseDrop
                  ? PICK_A_HOME_HINT
                  : (joinRefusal("drop more") ?? (ready || noHome || heldForOtherKind ? undefined : WAITING_HINT))
              }
              refusal={zoneRefusal}
              describedBy={[lock.locked ? gateNoteId : null, trayLine ? trayId : null].filter(Boolean).join(" ") || undefined}
              tray={tray}
              trayFilled={trayLine !== ""}
              onFiles={onFiles}
            />
            <ScannerJoin
              runId={run?._id ?? null}
              newRun={
                pickedHome && variant
                  ? { homeId: pickedHome as Id<"collectionContainers">, ...pickArgs(variant), defaults: outgoing }
                  : null
              }
              kind={kind}
              loading={loading || (!run && !lock.loaded)}
              pickedHome={pickedHome}
              // NEO-931: the click's home, deleted while the code was coming.
              homeRefusal={
                anyHome
                  ? (id) => (latest.current.allHomes.some((h) => h.id === id) ? undefined : PICK_A_HOME_LINE)
                  : undefined
              }
              heldReason={scannerHold}
              // The click's own render hands this over, so `pickedHome` is the home `newRun` named.
              onRunStarted={(id) => {
                scannerStart.current = { runId: id, homeId: pickedHome };
                openRun(id);
              }}
            />
          </div>
        )}
        <div>
          {/* The run's line (NEO-446). The live region is always mounted, so a line landing in it
              is announced; the button stays outside it, so it isn't read out as part of the line. */}
          <div
            className={
              notice
                ? `mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border p-3 text-sm ${
                    notice.problem ? "border-notice-warn-rule bg-notice-warn-bg text-notice-warn-ink" : "border-rule text-ink-2"
                  }`
                : undefined
            }
          >
            <p role="status" aria-live="polite" className="m-0 min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
              {notice?.parts.map((part, i) => (i % 2 === 1 ? <bdi key={i}>{part}</bdi> : part))}
            </p>
            {notice?.problem && (
              // Outlined when the run has photos: cards may be waiting on the collector here.
              <NeonButton size="1" variant="primary" outline={!!job?.totalImages} className="max-sm:min-h-11" onClick={startNewRun}>
                Start a new run
              </NeonButton>
            )}
          </div>
          {/* Photos still held when the run closed: no zone to sit in, so the tray stands alone. */}
          {!collecting && trayLine && <div className="mb-2">{tray}</div>}
          <p
            ref={statusLine}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            aria-label="Add cards status"
            className={`m-0 min-h-5 rounded-sm text-sm text-ink-2 ${RING}`}
          >
            {/* Heard here, seen in the drop zone: never in view twice. */}
            {refusalSaid ? <span className="sr-only">{held.note}</span> : held.note}
          </p>
          {/* NEO-975: a region of its own, or the status line, read whole, says it again on every later change. */}
          <p role="status" aria-live="polite" className="sr-only">
            {gateNews}
          </p>
        </div>
        {run ? (
          !notice?.hideWorkspace && (
            <LocalPhotos.Provider value={localPhotos}>
              {/* Keyed so one run's Done, close line and open/closed memory can't carry to another on Back or Forward. */}
              <RunWorkspace
                key={run._id}
                run={run}
                matches={matches}
                jobOpen={job?.status === "collecting"}
                runEnded={
                  job?.mode === "stream" ? job.status !== "collecting" : job?.status === "succeeded" || job?.status === "failed"
                }
                sendingPhotos={held.sending}
                closedByUser={closedByUser}
                doneRef={watchFocus}
                focusParked={focusParked}
                onPriceBar={focusPriceBar}
              />
            </LocalPhotos.Provider>
          )
        ) : (
          !runParam && (
            <RecentRuns runs={(recent ?? []).filter((r) => anyHome || r.homeKind === kind)} withKind={anyHome} onOpen={openRun} />
          )
        )}
        {/* NEO-750 — the picked set's checklist, the Checklists tab's own, below the lanes; it works on the run's home. */}
        {/* NEO-931: its rows differ by side, so the Add Cards page waits for a home. */}
        {targetVariantId && (!anyHome || targetHome) && (
          <AddCardsChecklist
            variantId={targetVariantId}
            title={targetTitle}
            homeId={homeKind === kind ? targetHome : null}
            selectedCardId={selectedCardId}
          />
        )}
        {/* NEO-939: a wide pick has no one checklist: its own panel. */}
        {run && targetWide && (
          <>
            {/* Not before this pick's rows are read: every saved one would look newly saved. */}
            {matches !== undefined && savedArrived && (
              <WidePickChecklist
                key={`${run._id}:${targetKey}`}
                runId={run._id}
                homeKind={run.homeKind}
                homeId={run.homeId}
                title={targetTitle}
                selectedCardId={selectedCardId}
                savedRows={savedRows}
              />
            )}
          </>
        )}
      </div>
    </SideProvider>
  );
}

/* ------------------------------------------------------------------ */
/* Setup pieces                                                        */
/* ------------------------------------------------------------------ */

/** Cents as the Default Price for Run field shows them ("1.50"); blank for none. */
function centsText(cents: number | undefined): string {
  return cents === undefined ? "" : (cents / 100).toFixed(2);
}

/** How a send went, for the status line and the held pile. */
type SendOutcome = {
  sent: boolean;
  note: string;
  /** NEO-529 — photos that never went in because the run closed: they stay held. */
  keep?: readonly File[];
  /** NEO-529 — the session that refused them, so nothing is sent into it again. */
  closedJobId?: string;
};

/** "2 photos" or, for the one zip a pile can hold, "1 zip". */

function pileWords(files: readonly File[]): string {
  if (classifyIntake([...files]).kind === "zip") return "1 zip";
  return files.length === 1 ? "1 photo" : `${files.length} photos`;
}

/**
 * The photos waiting for the run to be ready, as a row inside the drop zone's
 * frame. Always mounted (the words are a live region, and speak only a change);
 * it draws nothing until there is something in it.
 */
function HeldTray({
  id,
  line,
  quiet = false,
  epoch = 0,
  alone = false,
  onFocusGoing,
  onRemove,
  onRetry,
}: {
  id: string;
  line: string;
  /** Change the words without saying them: focus is on its way to what explains them. */
  quiet?: boolean;
  /** A change remounts the words, so the region says them again. */
  epoch?: number;
  /** No drop zone above it: the run's job has closed. */
  alone?: boolean;
  /** A button is leaving with focus on it. Called while it is still in the page. */
  onFocusGoing: () => void;
  onRemove: () => void;
  onRetry?: () => void;
}) {
  const filled = line !== "";
  // A ref's cleanup runs before the button leaves the page; by a parent's effect,
  // focus is already gone and there is no telling it was ever here.
  const watchFocus = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        if (document.activeElement === button) onFocusGoing();
      };
    },
    [onFocusGoing],
  );
  return (
    <div
      // Under a drop zone, the zone draws the frame, so a drag lights the tray with it.
      className={
        filled
          ? `flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 text-sm text-ink-2 ${alone ? "rounded-xl border-2 border-dashed border-rule-strong" : ""}`
          : ""
      }
    >
      {/* The id is on the words, not the region: `aria-describedby` reads a node's own
          name first, so the zone would be described as "Waiting photos". */}
      <p role="status" aria-live={quiet ? "off" : "polite"} aria-label="Waiting photos" className="m-0 min-w-0 flex-1">
        <span key={epoch} id={id}>
          {line}
        </span>
      </p>
      {filled && onRetry && (
        <NeonButton
          ref={watchFocus}
          size="1"
          variant="secondary"
          outline
          className="max-sm:min-h-11"
          aria-label="Try again: send the waiting photos"
          onClick={onRetry}
        >
          Try again
        </NeonButton>
      )}
      {filled && (
        <NeonButton ref={watchFocus} size="1" variant="negative" outline className="max-sm:min-h-11" onClick={onRemove}>
          Remove photos
        </NeonButton>
      )}
    </div>
  );
}

const FIELD = `rounded-md border border-field-rule bg-field px-2 py-1 text-sm text-ink ${RING}`;

/** The run's batch defaults: every card starts with these. */
function DefaultsFields({
  value,
  onChange,
  onRefused,
  showPrice,
  conditionRef,
}: {
  value: RunDefaults;
  /** Writes the whole defaults; rejects when the server refuses. */
  onChange: (next: RunDefaults) => Promise<void>;
  onRefused: (error: unknown) => void;
  /** A box run: the cards can carry a price of their own (NEO-378). */
  showPrice: boolean;
  conditionRef?: Ref<HTMLSelectElement>;
}) {
  const priceHelpId = useId();
  const priceErrorId = useId();
  // No "your usual" choice: the field shows the seller's default (Profile →
  // Settings) until they pick another.
  const usualCondition = useDefaultCondition();
  // Seeded once, when the panel opens; every change is written straight back.
  const [draft, setDraft] = useState(value);
  // The freshest draft for a write that lands after an await.
  const latestDraft = useRef(value);
  const write = (patch: Partial<RunDefaults>) => {
    const next = { ...latestDraft.current, ...patch };
    latestDraft.current = next;
    setDraft(next);
    return onChange(next);
  };
  const commit = (patch: Partial<RunDefaults>) => {
    write(patch).catch(onRefused);
  };
  const g = draft.grading;
  const cost = draft.costCents === undefined ? "" : (draft.costCents / 100).toFixed(2);
  const [priceText, setPriceText] = useState(() => centsText(value.minPriceCents));
  const [priceBad, setPriceBad] = useState(false);
  /** Default Price for Run: blank clears it, a price sets it (shown back to the cent), anything else is refused in place. */
  const commitPrice = () => {
    const cents = parseMinPrice(priceText);
    if (cents === "invalid") {
      setPriceBad(true);
      return;
    }
    setPriceBad(false);
    setPriceText(centsText(cents));
    if (cents !== draft.minPriceCents) commit({ minPriceCents: cents });
  };
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Condition
        <select
          ref={conditionRef}
          className={FIELD}
          value={draft.condition ?? usualCondition}
          onChange={(e) => commit({ condition: e.target.value as Condition })}
        >
          {CONDITIONS.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Graded by
        <select
          className={FIELD}
          value={g?.grader ?? ""}
          onChange={(e) =>
            commit({ grading: e.target.value ? { grader: e.target.value as Grader, grade: g?.grade ?? "", cert: g?.cert } : undefined })
          }
        >
          <option value="">Raw</option>
          {GRADERS.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      {g && (
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          Grade
          <Input bare className={FIELD} defaultValue={g.grade} onBlur={(e) => commit({ grading: { ...g, grade: e.target.value } })} />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Cost each
        <Input
          bare
          className={FIELD}
          inputMode="decimal"
          placeholder="$0.00"
          defaultValue={cost}
          key={cost}
          onBlur={(e) => {
            const n = Number(e.target.value);
            commit({ costCents: e.target.value && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined });
          }}
        />
      </label>
      {showPrice && (
        <div className="flex flex-col gap-1 text-xs text-ink-3">
          {/* The help sits outside the label, so the field's name is "Default Price for Run" alone. */}
          <label className="flex flex-col gap-1">
            Default Price for Run
            <Input
              bare
              className={FIELD}
              type="text"
              inputMode="decimal"
              value={priceText}
              aria-invalid={priceBad || undefined}
              aria-describedby={[priceBad ? priceErrorId : null, priceHelpId].filter(Boolean).join(" ")}
              onChange={(e) => setPriceText(e.target.value)}
              onBlur={commitPrice}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitPrice();
                }
              }}
            />
          </label>
          {priceBad && (
            <span id={priceErrorId} role="alert" className="text-notice-danger-ink">
              Type a price like 1.50
            </span>
          )}
          <span id={priceHelpId}>Leave it blank to use the common price.</span>
        </div>
      )}
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Acquired
        <Input bare type="date" className={FIELD} value={draft.acquiredOn ?? ""} onChange={(e) => commit({ acquiredOn: e.target.value || undefined })} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Location
        <Input bare className={FIELD} placeholder="Row 2" defaultValue={draft.location ?? ""} onBlur={(e) => commit({ location: e.target.value || undefined })} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3 sm:col-span-3">
        Notes
        <Input bare className={FIELD} defaultValue={draft.notes ?? ""} onBlur={(e) => commit({ notes: e.target.value || undefined })} />
      </label>
    </div>
  );
}

type RunSummary = NonNullable<ReturnType<typeof useRunSummaryType>>;
// Only for the type: the shape `getIntakeRun` answers.
function useRunSummaryType() {
  return useQuery(api.intakeRuns.getIntakeRun, "skip");
}

/** NEO-975: what a run's set is called: its checklist's full title, else (NEO-939) its wide pick's. */
function runSetName(run: RunSummary): string | undefined {
  return run.variantTitle ?? run.variantName ?? run.pickTitle;
}

function RecentRuns({
  runs,
  withKind,
  onOpen,
}: {
  runs: RunSummary[];
  /** NEO-931: both kinds are listed, so each says which it went into. */
  withKind: boolean;
  onOpen: (id: Id<"intakeRuns">) => void;
}) {
  if (runs.length === 0) return null;
  return (
    <section aria-labelledby="intake-recent" className="space-y-2">
      <h2 id="intake-recent" className="m-0 text-sm font-semibold text-ink">
        Recent runs
      </h2>
      <ul className="m-0 list-none space-y-1 p-0">
        {runs.map((r) => (
          <li key={r._id}>
            <button type="button" onClick={() => onOpen(r._id)} className={`text-sm text-neon-blue-text underline [overflow-wrap:anywhere] ${RING}`}>
              Into {withKind ? homeLabel(r.homeName, r.homeKind) : r.homeName}
              {runSetName(r) ? `, ${runSetName(r)}` : ""},{" "}
              {new Date(r.lastActivityAt).toLocaleString()}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* The live workspace                                                  */
/* ------------------------------------------------------------------ */

/**
 * NEO-370 Rev 4 — the runs this tab saw "Done adding photos" pressed on.
 * Outside component state so a Back that the leave guard sends straight back
 * (a remount) still knows the run is waiting on its columns. NEO-459: a close
 * from elsewhere that lands while the screen is watching counts as that press.
 */
const doneRuns = new Set<string>();

const LANE_LABEL = {
  reading: "Reading & matching",
  review: "Needs you",
  saved: "Saved",
} as const;

/** The most checklists one common price read takes (`commonPrices.forVariants`). */
const MAX_PRICE_READS = 200;

/**
 * NEO-939 — a wide pick's card moves from "Reading & matching" to "Needs you"
 * once its check answers, taking the focused scan button with it. Focus follows
 * the same scan, else the column it was in; never the page body. A ref callback's
 * cleanup, so it reads focus before the tile is removed.
 */
function keepFocusOnScan(node: HTMLElement | null, frontIndex: number) {
  if (!node) return;
  return () => {
    if (!node.contains(document.activeElement)) return;
    requestAnimationFrame(() => {
      if (!focusFell()) return;
      (liveOpener(scanOpenerKey(frontIndex)) ?? document.getElementById(PAIRING_HEADING_ID))?.focus({ preventScroll: true });
    });
  };
}

/** NEO-939 — the cards one `intakeMatchCards` call describes (the server's own cap). */
const CARD_CHUNK = 100;

type CardAnswers = Record<string, DescribedCard[] | Error | undefined>;

interface HeldMatches {
  runId: string | null;
  wide: boolean;
  homeId: string | undefined;
  single: IntakeMatchRow[] | undefined;
  rows: WideMatchRow[] | undefined;
  answers: CardAnswers;
  cards: ReadonlyMap<string, CardEntry>;
  /** What the screen draws; undefined while the first read is on its way. */
  list: IntakeMatchRow[] | undefined;
  /** NEO-939: a wide pick's rows have arrived with every saved pair's cards (the panel may mount). */
  arrived: boolean;
}

const NO_CARD_IDS: readonly Id<"cardChecklist">[] = [];
const NO_MATCHES: HeldMatches = {
  runId: null,
  wide: false,
  homeId: undefined,
  single: undefined,
  rows: undefined,
  answers: {},
  cards: new Map(),
  list: undefined,
  arrived: false,
};

const sameAnswers = (a: CardAnswers, b: CardAnswers) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(b).every((key) => a[key] === b[key]);

/**
 * The open run's matches. A single checklist's come whole (`listIntakeMatches`).
 * NEO-939: a wide run's rows name their cards by id (`listIntakeMatchRows`), and
 * the cards are read apart (`intakeMatchCards`), a hundred at a time from a list
 * of ids that only grows, so a verdict never shifts the earlier reads.
 */
function useRunMatches(run: RunSummary | null): { matches: IntakeMatchRow[] | undefined; savedArrived: boolean } {
  const runId = run?._id ?? null;
  const wide = !!run?.scope && !run.variantId;
  const homeId = run?.homeId;
  const single = useQuery(api.intakeRuns.listIntakeMatches, runId && !wide ? { runId } : "skip");
  const rows = useQuery(api.intakeRuns.listIntakeMatchRows, runId && wide ? { runId } : "skip");

  const [seen, setSeen] = useState<{ runId: string | null; ids: readonly Id<"cardChecklist">[] }>({ runId: null, ids: NO_CARD_IDS });
  const ids = seen.runId === runId ? seen.ids : NO_CARD_IDS;
  const grown = rows ? seenCardIds(ids, rows) : ids;
  if (seen.runId !== runId || grown !== ids) setSeen({ runId, ids: grown });
  const requests = useMemo(() => {
    const out: Record<string, { query: typeof api.intakeRuns.intakeMatchCards; args: { homeId: Id<"collectionContainers">; cardIds: Id<"cardChecklist">[] } }> = {};
    if (!homeId || !wide) return out;
    for (let at = 0; at < ids.length; at += CARD_CHUNK) {
      out[`cards${at / CARD_CHUNK}`] = { query: api.intakeRuns.intakeMatchCards, args: { homeId, cardIds: ids.slice(at, at + CARD_CHUNK) } };
    }
    return out;
  }, [ids, homeId, wide]);
  const answers = useQueries(requests) as CardAnswers;

  const [held, setHeld] = useState<HeldMatches>(NO_MATCHES);
  if (
    held.runId === runId &&
    held.wide === wide &&
    held.homeId === homeId &&
    held.single === single &&
    held.rows === rows &&
    sameAnswers(held.answers, answers)
  ) {
    return { matches: held.list, savedArrived: held.arrived };
  }
  const before = held.runId === runId ? held : NO_MATCHES;
  // A chunk that just grew has no answer yet: its cards stay as last described.
  const cards = new Map(before.cards);
  for (const [key, answer] of Object.entries(answers)) {
    if (answer instanceof Error) throw answer;
    const asked = requests[key]?.args;
    if (!answer || !asked) continue;
    const found = new Map(answer.map((card) => [card._id, card]));
    for (const id of asked.cardIds) cards.set(id, { card: found.get(id) ?? null, homeId: asked.homeId });
  }
  // While the other read starts (the run's pick changed width), the last list stands, unsaveable.
  const waiting = () => before.list?.map((row) => ({ ...row, cardPending: true }));
  let list: IntakeMatchRow[] | undefined;
  if (!wide) list = single ?? waiting();
  else if (!rows || !homeId) list = waiting();
  else {
    const joined = joinWideRows(rows, cards, homeId, before.list);
    list = before.list === undefined && !joined.complete ? undefined : joined.rows;
  }
  // Every saved pair's cards are described, so each names its checklist. It stays true: a
  // pair saved afterwards is news to the panel, never a reason to take it down.
  const arrived =
    wide &&
    ((before.wide && before.arrived) ||
      (!!rows && seenCardIds(NO_CARD_IDS, rows.filter((r) => r.savedAt !== undefined)).every((id) => cards.has(id))));
  setHeld({ runId, wide, homeId, single, rows, answers, cards, list, arrived });
  return { matches: list, savedArrived: arrived };
}

/**
 * NEO-1102 — the record mutation's optimistic half: the printed lines leave
 * the run's still-to-print list at once, so the button updates and a second
 * press can't print the same batch. The server's maths; Convex drops it when
 * the server answers, the record failing included.
 */
function showPrinted(
  local: OptimisticLocalStore,
  { runId, lines }: { runId: Id<"intakeRuns">; lines: { copyId: Id<"collectionCopies">; printed: number }[] },
) {
  const before = local.getQuery(api.intakeRuns.listIntakeStickersToPrint, { runId });
  if (!before) return;
  const asked = new Map(lines.map((l) => [l.copyId, l.printed]));
  let { anyPrinted } = before;
  const left = before.lines.flatMap((line) => {
    const printed = asked.get(line.copyId);
    if (printed === undefined) return [line];
    const count = intakePrintedCount(line.saved - line.unprinted, printed, line.saved);
    anyPrinted ||= count > 0;
    return count < line.saved ? [{ ...line, unprinted: line.saved - count }] : [];
  });
  local.setQuery(api.intakeRuns.listIntakeStickersToPrint, { runId }, { anyPrinted, lines: left });
}

/**
 * NEO-939 — the run's saved rows for the wide checklist panel: the same array
 * until one of them changes. NEO-1073: only a row that holds a line, and
 * `savedAt` moves when that line is raised.
 */
function useSavedRows(matches: IntakeMatchRow[] | undefined) {
  const saved = (matches ?? []).flatMap((r) =>
    r.savedAt !== undefined && r.savedCopyId && r.cardId && r.checklistId
      ? [{ pairId: r.pairId, cardId: r.cardId, checklistId: r.checklistId, savedAt: r.savedAt }]
      : [],
  );
  const key = saved.map((r) => `${r.pairId}:${r.cardId}:${r.checklistId}:${r.savedAt}`).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `saved`, spelled stably
  return useMemo(() => saved, [key]);
}

function RunWorkspace({
  run,
  matches,
  jobOpen,
  runEnded,
  sendingPhotos,
  closedByUser,
  doneRef,
  focusParked,
  onPriceBar,
}: {
  run: RunSummary;
  /** The run's match rows (`useRunMatches`), read above so the panel below shares them. */
  matches: IntakeMatchRow[] | undefined;
  jobOpen: boolean;
  /**
   * The job row says this run has stopped: a stream that no longer collects, whoever closed it (NEO-1089),
   * or a zip (which includes a job with no mode) that succeeded or failed (NEO-1106). False while it loads.
   */
  runEnded: boolean;
  /** Photos are on their way up; closing the job now would refuse the rest. */
  sendingPhotos: boolean;
  /** The job says the collector closed it, on this screen or anywhere else (NEO-459). */
  closedByUser: boolean;
  doneRef: Ref<HTMLButtonElement>;
  /** This commit's close just moved focus to the Reading & matching heading (NEO-459). */
  focusParked: RefObject<boolean>;
  /** NEO-975: send focus to the run's own common price choices; `back` returns to the card. */
  onPriceBar: (back: () => boolean, typedSince: TypedSince) => void;
}) {
  const { notify, inform } = usePageApi();
  const doneWhyId = useId();
  // NEO-939: a pick above one checklist. Its cards wait for their check, and more can be done with them.
  const wide = !!run.scope && !run.variantId;
  const images = useQuery(api.placeholderPipeline.listPlaceholderImages, { jobId: run.jobId });
  const pairs = useQuery(api.placeholderPipeline.listPlaceholderPairs, { jobId: run.jobId });
  const [selected, setSelected] = useState<Id<"placeholderPairs"> | null>(null);
  const [openId, setOpenId] = useState<Id<"placeholderPairs"> | null>(null);
  /**
   * NEO-1073 — counts typed but not saved yet, by a tile's lead, each with the
   * scans the tile had: it takes no more while the number stands. `total` is
   * absent while the number is still being typed.
   */
  const [counted, setCounted] = useState<Record<string, CountedTile>>({});
  /** NEO-1073: the open drawer moved to another scan of its tile. */
  const drawerMoved = useRef(false);
  /** NEO-1073: the leads of the tiles as last drawn, so each stays where it is. */
  const [drawn, setDrawn] = useState<readonly Id<"placeholderPairs">[]>([]);
  const oneChecklist = !!run.variantId;
  const tiled = useMemo(
    () =>
      matches &&
      drawnTiles(matches, {
        held: counted,
        prefer: [openId, selected, ...Object.keys(counted)],
        drawn,
        oneChecklist,
      }),
    [matches, counted, openId, selected, drawn, oneChecklist],
  );
  if (tiled) {
    const leads = tiled.flatMap((r) => (r.tile ? [r.pairId] : []));
    if (leads.join() !== drawn.join()) setDrawn(leads);
    // A typed count whose tile changed card keeps the scans it has now.
    const moved = tiled.find((r) => r.tile && counted[r.pairId]?.total !== undefined && counted[r.pairId].cardId !== r.cardId);
    if (moved?.tile) {
      const next = { total: counted[moved.pairId].total, cardId: moved.cardId, pairIds: moved.tile.pairIds };
      setCounted((now) => ({ ...now, [moved.pairId]: next }));
    }
  }
  const lanes = useMemo(
    () => (images && pairs && tiled ? laneOf(images, pairs, tiled, wide) : EMPTY_LANES),
    [images, pairs, tiled, wide],
  );
  const rowById = useMemo(() => new Map((matches ?? []).map((m) => [m.pairId, m])), [matches]);
  /** NEO-1073: the scans a tile shows, the server's earliest first. */
  const scansOf = (row: IntakeMatchRow): IntakeMatchRow[] =>
    row.tile ? row.tile.pairIds.flatMap((id) => (id === row.pairId ? row : (rowById.get(id) ?? []))) : [row];
  /** NEO-1073: the scan whose band and reason a tile shows. */
  const bandRowOf = (row: IntakeMatchRow) => scansOf(row).find((scan) => scan.pairId === row.tile?.bandPairId) ?? row;
  /** NEO-1073: a tile's scans for a write that acts on them all; absent for one scan. */
  const tileIds = (row: IntakeMatchRow) => (row.tile && row.tile.pairIds.length > 1 ? { pairIds: [...row.tile.pairIds] } : {});
  const byIndex = useMemo(() => new Map((images ?? []).map((i) => [i.entryIndex, i])), [images]);
  const labels = useMemo(() => photoLabels(images ?? []), [images]);
  const returning = useRef<ReturningPhoto | null>(null);
  useEffect(() => {
    if (returning.current && images && pairs && matches) {
      returning.current = settleReturningPhoto(returning.current, lanes);
    }
  }, [lanes, images, pairs, matches]);

  const save = useMutation(api.intakeRuns.saveIntakeMatch);
  const setMatchPrice = useMutation(api.intakeRuns.setIntakeMatchPrice);
  const pick = useMutation(api.intakeRuns.pickIntakeCard);
  const splitTile = useMutation(api.intakeRuns.splitIntakeTile);
  const aside = useMutation(api.intakeRuns.setIntakeMatchAside);
  const photoAside = useMutation(api.intakeRuns.setIntakePhotoAside);
  const swap = useMutation(api.placeholderPairing.swapPairSides);
  const unpair = useMutation(api.placeholderPairing.unpairPlaceholderImages);
  const pairUp = useMutation(api.placeholderPairing.manuallyPairPlaceholderImages);
  const closeStream = useMutation(api.placeholderStream.closePlaceholderStream);
  const [done, setDone] = useState(() => doneRuns.has(run._id));
  const markDone = (on: boolean) => {
    if (on) doneRuns.add(run._id);
    else doneRuns.delete(run._id);
    setDone(on);
  };
  // NEO-459 — the collector's close landing while this screen watches is an
  // event: it does what the button does, once, and is said out loud. Opening a
  // closed run is not that event, nor is a close first seen while the job loads
  // (`jobOpen` is false then), nor is the idle sweep's. Only if not done already:
  // a press on a run whose columns were clear has already been forgotten. The
  // line waits for a focus move to be read first; with none, it has no reason to.
  const [closeLanded, setCloseLanded] = useState(false);
  const closeLineTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeLineTimer.current), []);
  const onCloseLanded = useEffectEvent(() => {
    if (focusParked.current) {
      closeLineTimer.current = setTimeout(() => setCloseLanded(true), SPEECH_AFTER_FOCUS_MS);
    } else {
      setCloseLanded(true);
    }
    if (!done) markDone(true);
  });
  const wasOpen = useRef(jobOpen);
  useEffect(() => {
    const landed = wasOpen.current && !jobOpen && closedByUser;
    wasOpen.current = jobOpen;
    if (landed) onCloseLanded();
  }, [jobOpen, closedByUser]);
  const retry = useMutation(api.placeholderStream.retryPlaceholderImage);
  // NEO-370: after Done, a run into a box that syncs links to Sync status.
  const syncsHere = useListingGate(run.homeId, null)?.applies === true;

  /**
   * NEO-481 — the photos open in the viewer (a dialog: in-view state, never
   * the URL). `viewer` puts focus back on the photo that opened it.
   *
   * A tile can change lanes while the viewer is open (a scan is read, a pair
   * is saved), and its button goes with it. So every photo button carries its
   * scan's key (`scanOpenerKey`), and on close focus goes to the button that
   * now shows `shown` (the photo opened), else the one showing the tile's
   * front (`tile`), else the heading of the lane it was opened from.
   */
  const viewer = usePhotoViewer();
  const [viewTarget, setViewTarget] = useState<PhotoViewerTarget | null>(null);
  const viewing = viewer.side && viewTarget ? viewTarget : null;
  const openPhoto = (target: PhotoViewerTarget, opener: HTMLElement | undefined, shown: number, tile = shown) => {
    setViewTarget(target);
    const from = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const lane = from?.closest(`[${LANE_ATTR}]`)?.querySelector<HTMLElement>("h2") ?? null;
    viewer.open(target.side, opener, {
      key: scanOpenerKey(shown),
      fallback: () => liveOpener(scanOpenerKey(shown)) ?? liveOpener(scanOpenerKey(tile)) ?? lane,
    });
  };
  // NEO-481 — the saved lines' own photos, for the Saved tiles (a line with none is absent).
  const savedCopyIds = useMemo(
    () =>
      [
        ...new Set(
          lanes.saved.flatMap((r) => {
            const copyId = savedPhotoLine(r);
            return r.photos === "attached" && copyId ? [copyId] : [];
          }),
        ),
      ].slice(0, MAX_LINE_PHOTOS),
    [lanes.saved],
  );
  // NEO-831 — the saved lines as stickers: one per copy the run put on each line
  // (NEO-974: a split save put them on two).
  const savedStickerCopies: StickerCopy[] = lanes.saved.flatMap((r) => {
    if (!r.card) return [];
    const { cardNumber } = r.card;
    const caption = stickerCaption(cardNumber, r.card.cardName);
    const line = (copyId: string, quantity: number) => ({ copyId, quantity, printedTotal: quantity, cardNumber, caption });
    return [
      ...(r.savedCopyId ? [line(r.savedCopyId, r.savedQuantity ?? 1)] : []),
      ...(r.savedRestCopyId ? [line(r.savedRestCopyId, r.savedRestQuantity ?? 1)] : []),
    ];
  });
  // NEO-1102 — which lines still need a sticker, and how many, is the server's
  // word; the card's number and name are the row's. None while it loads.
  const toPrint = useQuery(api.intakeRuns.listIntakeStickersToPrint, run.homeKind === "box" ? { runId: run._id } : "skip");
  const toPrintByCopy = new Map((toPrint?.lines ?? []).map((l) => [l.copyId as string, l]));
  const newStickerCopies: StickerCopy[] = savedStickerCopies.flatMap((copy) => {
    const left = toPrintByCopy.get(copy.copyId);
    return left ? [{ ...copy, quantity: left.unprinted, printedTotal: left.saved }] : [];
  });
  const recordStickerPrint = useMutation(api.intakeRuns.recordIntakeStickerPrint).withOptimisticUpdate(showPrinted);
  const recordStickers = async (printed: readonly StickerCopy[]) => {
    const lines = printed.map((c) => ({ copyId: c.copyId as Id<"collectionCopies">, printed: c.printedTotal ?? c.quantity }));
    // Every batch is sent at once, so every line's optimistic count is in before the button can be pressed again.
    const sent: Promise<null>[] = [];
    for (let at = 0; at < lines.length; at += MINT_AT_A_TIME) {
      sent.push(recordStickerPrint({ runId: run._id, lines: lines.slice(at, at + MINT_AT_A_TIME) }));
    }
    try {
      await Promise.all(sent);
    } catch {
      notify(STICKERS_NOT_RECORDED);
    }
  };
  // NEO-1102 — "Print new stickers" stands through an open run. On a finished
  // one it shows only while something is new and something has already printed.
  // It is never taken from under its own open dialog.
  const stickersFinished = done || runEnded;
  const [newStickersOpen, setNewStickersOpen] = useState(false);
  const offerNewStickers =
    newStickersOpen ||
    (run.homeKind === "box" &&
      (stickersFinished ? newStickerCopies.length > 0 && toPrint?.anyPrinted === true : jobOpen));
  // When it goes and focus goes with it, land on the run's other sticker button,
  // else on the header's counts, which are always there.
  const runStickers = useRef<HTMLSpanElement>(null);
  const headerCounts = useRef<HTMLDivElement>(null);
  const landOnRunStickers = useCallback(() => {
    requestAnimationFrame(() => {
      if (focusFell()) (runStickers.current?.querySelector("button") ?? headerCounts.current)?.focus();
    });
  }, []);
  // A closed dialog hands focus on from an effect, not from the close itself: React runs every effect cleanup of
  // that commit first, the dialog's release of the page from `inert` among them, so the button can take focus.
  const [stickersClosed, setStickersClosed] = useState(0);
  useEffect(() => {
    if (stickersClosed > 0) landOnRunStickers();
  }, [stickersClosed, landOnRunStickers]);
  const watchNewStickers = useCallback(
    (el: HTMLSpanElement | null) => {
      if (!el) return;
      return () => {
        if (el.contains(document.activeElement)) landOnRunStickers();
      };
    },
    [landOnRunStickers],
  );
  const savedKey = savedCopyIds.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `savedKey` is `savedCopyIds`, spelled stably
  const linePhotoArgs = useMemo(() => (savedCopyIds.length > 0 ? { copyIds: savedCopyIds } : "skip"), [savedKey]);
  const linePhotoRows = useQuery(api.copyPhotos.photosOf, linePhotoArgs);
  const linePhotos = useMemo(
    () => new Map((linePhotoRows ?? []).map((r) => [r.copyId as string, linePhotosOf(r)])),
    [linePhotoRows],
  );
  /** A saved line's photos not answered yet: its tile still opens them, and the viewer follows them in. */
  const linePhotosLoading = (copyId: string | undefined) =>
    linePhotoArgs !== "skip" && linePhotoRows === undefined && !!copyId && (savedCopyIds as readonly string[]).includes(copyId);
  const editNews = useEditNews(images, labels);
  // NEO-481 — each card's own price, on a box run only: a binder card never shows one.
  const priced = run.homeKind === "box";
  // The checklist whose common price a row starts at: the run's, or (NEO-939, a wide pick) its own card's.
  const checklistOf = (row: IntakeMatchRow) => (wide ? row.checklistId : run.variantId);
  const commonPrices = useCommonPrices(
    !priced
      ? null
      : wide
        ? [...new Set(lanes.review.flatMap((r) => (r.checklistId ? [r.checklistId] : [])))].slice(0, MAX_PRICE_READS)
        : run.variantId
          ? [run.variantId]
          : null,
  );
  /** The run's price for a row: its Default Price for Run, else the checklist's common price. */
  const runPriceOf = (row: IntakeMatchRow) => {
    const checklist = checklistOf(row);
    return pricePrefill(run.defaults?.minPriceCents, checklist ? commonPrices?.[checklist] : undefined);
  };
  /** NEO-1073: a save that raises a line starts at that line's price, else the run's. */
  const prefillOf = (row: IntakeMatchRow) => row.tile?.linePriceCents ?? runPriceOf(row);
  /**
   * NEO-481 — a price a tile just kept (`keepPrice`) that the row has not come
   * back with yet, so a price typed and then Save clicked is in that save
   * (NEO-975: without it the save may be refused). A ref, so a save in the same
   * press reads it. Keyed by the card too: a price set for one card never carries
   * to another. null is "back to the default".
   */
  const kept = useRef(new Map<string, number | null>());
  const keptKey = (row: IntakeMatchRow) => `${row.pairId}:${row.cardId ?? ""}`;
  /** One scan's own price as this screen has it: the one just kept, else the row's. */
  const scanPriceOf = (row: IntakeMatchRow) => {
    const key = keptKey(row);
    return kept.current.has(key) ? (kept.current.get(key) ?? undefined) : row.minPriceCents;
  };
  /** The card's own price: NEO-1073, its tile's first scan that has one. */
  const ownPriceOf = (row: IntakeMatchRow) =>
    scansOf(row)
      .map(scanPriceOf)
      .find((price) => price !== undefined);
  /** What a tile's price field shows: its own price, else the default. */
  const shownPriceOf = (row: IntakeMatchRow) =>
    scansOf(row).find((scan) => scan.minPriceCents !== undefined)?.minPriceCents ?? prefillOf(row);
  /**
   * NEO-844, NEO-975 — a save into a box with no price of the card's own needs
   * the common price of the card's checklist. For the run's own set the note
   * above already offers it, so only a card matched elsewhere (a wide pick, or a
   * set the run left behind, kept) gets these choices, for THAT card's checklist.
   */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  /** The card's price landed: the note goes, and focus returns to the card unless the collector moved it. */
  const priceAskSet = (ask: PriceAsk) => {
    setPriceAsk(null);
    requestAnimationFrame(() => {
      if (focusFell()) focusTile(ask.pairId, true);
    });
  };
  /** NEO-1073: presses of "Different Cards" by lead; a press drops the count being typed there. */
  const [drops, setDrops] = useState<Record<string, number>>({});
  const countedTile = (row: IntakeMatchRow, now: CountedTile | undefined): CountedTile => ({
    total: now?.total,
    apart: now?.apart,
    cardId: row.cardId,
    pairIds: now && now.cardId === row.cardId ? now.pairIds : (row.tile?.pairIds ?? [row.pairId]),
  });
  /** The count typed on a tile goes, and with it the hold on its scans. */
  const forgetCount = (pairId: Id<"placeholderPairs">) =>
    setCounted((now) => {
      if (!(pairId in now)) return now;
      const rest = { ...now };
      delete rest[pairId];
      return rest;
    });
  const saving = useRef(new Set<string>());
  /** NEO-1073: the scans a numbered save leaves behind, and the tile they were in. */
  const leftBehind = useRef<{ from: Id<"placeholderPairs">; pairId: Id<"placeholderPairs"> } | null>(null);

  const fail = (e: unknown) => notify(writeErrorMessage(e));
  const markSent = useTypedSince();
  const serials = useSerials(run._id, notify);
  const setPhotoAside = (image: IntakeImage, setAside: boolean) => {
    const label = labels.get(image.entryIndex) ?? image.originalName;
    // Before the write: the lanes can repaint ahead of the promise resolving.
    if (!setAside) returning.current = { entryIndex: image.entryIndex };
    void photoAside({ runId: run._id, entryIndex: image.entryIndex, setAside })
      .then(() => {
        inform(setAside ? `Set aside ${label}.` : `Brought back ${label}.`);
        if (setAside) refocusInPile(image.entryIndex);
      })
      .catch((e: unknown) => {
        if (!setAside) returning.current = null;
        fail(e);
      });
  };
  const photoLiveLine = usePhotoNews(matches);
  const splitNews = useSplitNews(matches);
  // NEO-1073: a numbered card or a raw 1 of 1 scanned twice waits for its answer (the server says which).
  const canSave = (row: IntakeMatchRow) => !!row.cardId && !row.cardPending && !row.tile?.asksRepeat;

  /**
   * NEO-925 — the smart binders each open card fits ("Fits: <binder>"), read
   * once per card on the one-off lane (never subscribed: this screen saves all
   * the time), and only when the shelf has a smart binder besides the run's home.
   */
  const shelf = useContainers();
  const oneOff = useOneOffQuery();
  const scope = fitsScope(shelf, run.homeId);
  const oneOffQuery = oneOff.query;
  const runHomeId = run.homeId;
  const readFits = useCallback<FitsReader>(
    (cardIds) => oneOffQuery(api.binderRules.smartBindersFor, { cardIds, exceptHomeId: runHomeId }),
    [oneOffQuery, runHomeId],
  );
  const fitCardIds = useMemo(() => cardsToAsk(lanes.review), [lanes.review]);
  const fits = useBinderFits({ cardIds: fitCardIds, read: oneOff.ready && scope !== null ? readFits : null, scope });

  /**
   * The one save door. `into`: a smart binder the card fits (a "Fits" tap),
   * sent at the count Save would use. NEO-974: the server files one copy in
   * that binder, with no price, and any others in the run's home as Save
   * would, so it carries the card's own price as a Save does, and a box with
   * no price for them refuses the whole save. `bulk`: a bulk save of a box
   * run, which says its common-price refusals once for them all (NEO-939,
   * NEO-975).
   */
  const saveRow = (row: IntakeMatchRow, total?: number, into?: SuggestedBinder, bulk?: BulkSave): boolean => {
    if (!canSave(row)) {
      notify(whyNotSave(row));
      return true;
    }
    if (saving.current.has(row.pairId)) return true;
    // A card with a serial number is one of a kind: one copy, whatever the count said.
    const typedSerial = serials.typed(row.pairId);
    const numbered = typedSerial ?? row.serialNumber;
    const quantity = numbered ? 1 : (total ?? counted[row.pairId]?.total ?? proposedCount(row)) - row.haveHere;
    if (quantity < 1) {
      notify("The count must go up by at least one to save.");
      return true;
    }
    saving.current.add(row.pairId);
    const cardId = row.cardId;
    const rest = numbered ? row.tile?.pairIds.find((id) => id !== row.pairId) : undefined;
    leftBehind.current = rest ? { from: row.pairId, pairId: rest } : null;
    // NEO-481: a price typed on the tile wins at the save (the server's own
    // order: this, then the row's kept price, then the Default Price for Run). It is
    // the card's own price only, and enough to get it into a box (NEO-975).
    // NEO-1073: exactly the scans the tile shows. A numbered card is one of a
    // kind, so it goes alone and the rest stay in the lane.
    const args: Parameters<typeof save>[0] = { runId: run._id, pairId: row.pairId, ...(numbered ? {} : tileIds(row)), quantity };
    if (typedSerial !== undefined) args.serialNumber = typedSerial;
    const own = priced ? ownPriceOf(row) : undefined;
    // NEO-974: a Fits tap sends it too, for the copies left to the run's home;
    // the server never puts a price on the binder's copy.
    if (into) args.homeId = into.id;
    if (own !== undefined) args.details = { minPriceCents: own };
    const typedSince = markSent();
    const sent = save(args)
      .then(
        // NEO-925: a copy of the card was saved, so its Fits answer may have changed (the copies setting).
        // It is asked again; the last answer stays shown until the new one lands.
        () => {
          serials.drop(row.pairId);
          if (cardId) fits.forget(cardId);
          // NEO-975: saved (at a price of its own, say), so its note has no card left to ask about.
          setPriceAsk((now) => (now?.pairId === row.pairId ? null : now));
        },
        (e: unknown) => {
          if (isCommonPriceRefusal(e) && cardId) {
            const checklist = row.checklistId ?? commonPriceRefusalVariant(e);
            // NEO-975: the run's own set. Its choices are on the note already, so no second copy of them.
            if (checklist !== undefined && checklist === run.variantId) {
              if (bulk) return void bulk.own.push(row.pairId);
              // Focus may have moved on since the press, so the line names its card.
              notify(`${cardLabel(row.card)}: ${writeErrorMessage(e)}`);
              onPriceBar(() => backToCard(row.pairId), typedSince);
              return;
            }
            if (bulk && row.checklistId) return void bulk.unpriced.push(row.checklistId);
            setPriceAsk((now) => now ?? { pairId: row.pairId, cardId, label: cardLabel(row.card), focus: true });
          }
          fail(e);
        },
      )
      .finally(() => saving.current.delete(row.pairId));
    bulk?.sent.push(sent);
    return true;
  };
  const actions: RowActions = {
    save: (row, total) => saveRow(row, total),
    fileIn: (row, binder) => saveRow(row, undefined, binder),
    fitsOf: (row) => fits.fitsOf(row.cardId),
    fitsPending: (row) => fits.pendingOf(row.cardId),
    setCount: (row, total) => setCounted((c) => ({ ...c, [row.pairId]: { ...countedTile(row, c[row.pairId]), total } })),
    typedCount: (row) => counted[row.pairId]?.total,
    holdScans: (row) => setCounted((c) => ({ ...c, [row.pairId]: countedTile(row, c[row.pairId]) })),
    releaseScans: (row) => {
      const hold = counted[row.pairId];
      if (hold?.total === undefined && !hold?.apart) forgetCount(row.pairId);
    },
    drops: (row) => drops[row.pairId] ?? 0,
    split: (row) => {
      // The number typed was for the tile as it stood: nothing saves it. A tile
      // drawn apart keeps its hold, or the scans left out of it would join it.
      const listed = matches?.find((m) => m.tile?.pairIds.includes(row.pairId))?.tile?.pairIds;
      const pairIds = row.tile?.pairIds ?? [row.pairId];
      if (listed && listed.length > pairIds.length) {
        setCounted((now) => ({ ...now, [row.pairId]: { cardId: row.cardId, pairIds, apart: true } }));
      } else forgetCount(row.pairId);
      setDrops((d) => ({ ...d, [row.pairId]: (d[row.pairId] ?? 0) + 1 }));
      void splitTile({ runId: run._id, pairId: row.pairId, ...tileIds(row) }).catch(fail);
    },
    pick: (row, cardId) => void pick({ runId: run._id, pairId: row.pairId, ...tileIds(row), cardId }).catch(fail),
    aside: (row, setAside) => {
      // Brought back, the server counts it with its card's scans again.
      if (!setAside && counted[row.pairId]?.apart) forgetCount(row.pairId);
      void aside({ runId: run._id, pairId: row.pairId, ...tileIds(row), setAside }).catch(fail);
    },
    swap: (row) => void swap({ jobId: run.jobId, frontIndex: row.frontIndex, backIndex: row.backIndex }).catch(fail),
    unpair: (row) => void unpair({ jobId: run.jobId, frontIndex: row.frontIndex, backIndex: row.backIndex }).catch(fail),
    nextVariation: (row) => {
      const ring = [...new Set([row.card?._id, ...row.variations.map((v) => v._id)].filter(Boolean))] as Id<"cardChecklist">[];
      if (ring.length < 2 || !row.cardId) return;
      const at = ring.indexOf(row.cardId);
      void pick({ runId: run._id, pairId: row.pairId, ...tileIds(row), cardId: ring[(at + 1) % ring.length] }).catch(fail);
    },
  };
  const readFor = (row: IntakeMatchRow) => readOf(byIndex, row.frontIndex, row.backIndex);
  const openFront = (row: IntakeMatchRow, opener?: HTMLElement) =>
    openPhoto(pairTarget(row, tileLabel(row, readFor(row)), "front"), opener, row.frontIndex);

  /**
   * NEO-481 — keep a tile's typed price on its row, so a refresh and "Save all
   * matched" keep it. Blank, or what the field started at, is the default:
   * the row's own price is cleared, never set to the default. The field
   * itself refuses a text that isn't a price (under it); null here too, as a
   * backstop.
   */
  const keepPrice = (row: IntakeMatchRow, text: string): { own: number | undefined } | null => {
    const typed = tilePrice(text, prefillOf(row));
    if (!typed.ok) {
      notify(typed.line);
      return null;
    }
    if (typed.own !== ownPriceOf(row)) {
      const next = typed.own ?? null;
      // NEO-1073: a price goes on the tile's first scan; back to the default
      // clears every scan that has one of its own.
      const scans = scansOf(row);
      const targets = next === null ? scans.filter((scan) => scanPriceOf(scan) !== undefined) : scans.slice(0, 1);
      for (const scan of targets) {
        const key = keptKey(scan);
        kept.current.set(key, next);
        // Once the write lands the row has it (or the server's own reading of it).
        void setMatchPrice({ runId: run._id, pairId: scan.pairId, priceCents: next })
          .then(() => {
            if (kept.current.get(key) === next) kept.current.delete(key);
          })
          .catch(fail);
      }
    }
    return typed;
  };
  /** Enter (or y) in a tile's price: keep it and save the card at it. True when it saved. */
  const savePriced = (row: IntakeMatchRow, text: string): boolean => {
    if (!canSave(row)) {
      notify(whyNotSave(row));
      return false;
    }
    if (!keepPrice(row, text)) return false;
    return actions.save(row);
  };
  const price: TilePrice | undefined = priced
    ? { run: runPriceOf, shown: shownPriceOf, keep: keepPrice, enter: savePriced }
    : undefined;

  // NEO-1073: one card's tiles side by side, and none moves as the first of them leaves.
  const [laneOrder, setLaneOrder] = useState<readonly string[]>([]);
  const review = besideTwins(lanes.review, laneOrder, (r) => r.pairId, (r) => r.cardId);
  if (images && pairs && tiled) {
    const ids = review.map((r) => r.pairId);
    if (ids.join() !== laneOrder.join()) setLaneOrder(ids);
  }
  // NEO-1098: what recent sales say about every waiting card, asked once for the
  // lane, in the run's condition (none set: the collector's default). A graded run's get no values.
  const priceCondition = run.defaults?.condition;
  const gradedRun = run.defaults?.grading !== undefined;
  const salesSeen = useCardPrices(
    review.flatMap((r) => (r.cardId ? [{ cardId: r.cardId, condition: priceCondition, graded: gradedRun }] : [])),
  );
  const salesSeenOf = (row: IntakeMatchRow) =>
    row.cardId ? salesSeen.get(cardPricesKey(row.cardId, priceCondition, gradedRun)) : undefined;
  // NEO-939: the server says which bulk save takes a row; one still being read is in none.
  const matched = review.filter((r) => r.bulkGroup === "matched" && canSave(r));
  const likelyBase = review.filter((r) => r.bulkGroup === "likelyBase" && canSave(r));
  /**
   * NEO-939 — the checklists a wide box run's bulk save was refused for, said
   * once; `focus` until the note has taken it, as the single card's note does.
   */
  const [bulkAsk, setBulkAsk] = useState<{ checklists: string[]; focus: boolean } | null>(null);
  // Still unpriced and still holding a card here. One that has a price now is
  // forgotten, so a price being read again never brings it back.
  const unpriced =
    bulkAsk?.checklists.filter(
      (id) => typeof commonPrices?.[id] !== "number" && review.some((r) => r.checklistId === id),
    ) ?? [];
  if (bulkAsk && unpriced.length < bulkAsk.checklists.length) {
    setBulkAsk(unpriced.length > 0 ? { ...bulkAsk, checklists: unpriced } : null);
  }
  const saveAll = (rows: IntakeMatchRow[]) => {
    const bulk: BulkSave | undefined = priced ? { sent: [], unpriced: [], own: [] } : undefined;
    const typedSince = markSent();
    rows.forEach((r) => saveRow(r, undefined, undefined, bulk));
    focusTile(review.find((r) => !rows.includes(r))?.pairId ?? null, true);
    if (!bulk) return;
    void Promise.all(bulk.sent).then(() => {
      // NEO-975: the run's own set: said once, at the note that sets its price.
      const [first] = bulk.own;
      if (first) {
        notify(unpricedCardsLine(bulk.own.length));
        onPriceBar(() => backToCard(first), typedSince);
      }
      if (bulk.unpriced.length === 0) return;
      setBulkAsk((now) => ({ checklists: [...new Set([...(now?.checklists ?? []), ...bulk.unpriced])], focus: true }));
    });
  };
  // NEO-939: two waiting cards of a wide pick can read the same; those also say which checklist.
  const names = wide ? wideNames(review, byIndex) : undefined;
  /** NEO-1073: several tiles of one card (split, numbered, a 1 of 1) read alike, so each says which. */
  const whichOf = (row: IntakeMatchRow) => {
    const same = row.cardId ? review.filter((other) => other.cardId === row.cardId) : [];
    return same.length > 1 ? `, card ${same.findIndex((other) => other.pairId === row.pairId) + 1} of ${same.length}` : "";
  };
  const nameOf = (row: IntakeMatchRow) => `${names?.get(row.pairId) ?? tileLabel(row, readFor(row))}${whichOf(row)}`;
  // NEO-939: "Check this" cards with one set and version list share one question, asked on the first of them.
  const groups = new Map<string, IntakeMatchRow[]>();
  if (wide) {
    for (const r of review) {
      const shown = bandRowOf(r);
      if (!shown.groupKey || shown.byUser || bandOfRow(shown) !== "check") continue;
      const group = groups.get(shown.groupKey);
      if (group) group.push(r);
      else groups.set(shown.groupKey, [r]);
    }
  }
  const [answering, setAnswering] = useState<readonly string[]>([]);
  const groupQuestion = (row: IntakeMatchRow) => {
    const shown = bandRowOf(row);
    const key = shown.groupKey;
    const group = key ? groups.get(key) : undefined;
    if (!key || !group || group.length < 2 || group[0].pairId !== row.pairId || answering.includes(key)) return null;
    return (
      <GroupQuestion
        key={key}
        runId={run._id}
        row={{ ...shown, groupKey: key }}
        label={nameOf(row)}
        more={group.length - 1}
        onStart={() => {
          // Focus first: the question leaves the tile with the press that answered it.
          focusTile(row.pairId, true);
          setAnswering((now) => [...now, key]);
        }}
        onEnd={() => setAnswering((now) => now.filter((k) => k !== key))}
      />
    );
  };
  const find = (id: Id<"placeholderPairs"> | null) => review.find((r) => r.pairId === id) ?? null;
  const open = find(openId);

  /**
   * NEO-760: focus on a tile. A card's Count when it has one; a card with none yet (no card
   * picked, or a repeat not answered) gets its Review button, the way in to pick one, and
   * focus moves on to the Count once it enables, if focus is still on that Review button or
   * has fallen to the page (`awaitCount`). Only a tile with neither falls back to its first
   * enabled button. NEO-1073: the drawer lands the same way, its title standing in for Review.
   */
  const awaitCount = useRef<{ pairId: Id<"placeholderPairs">; at: HTMLElement; scope: string } | null>(null);
  const landOnTile = (
    tile: HTMLElement,
    pairId: Id<"placeholderPairs">,
    preferCount: boolean,
    scope = `[${TILE_ATTR}="${pairId}"]`,
  ) => {
    awaitCount.current = null;
    tile.scrollIntoView({ block: "nearest" });
    const qty = tile.querySelector<HTMLInputElement>(`[${QTY_ATTR}]:not(:disabled)`);
    // The drawer scrolls to its Count; a tile was just brought into view.
    if (preferCount && qty) return qty.focus({ preventScroll: scope !== DRAWER });
    const review = preferCount ? tile.querySelector<HTMLElement>(`${REVIEW_BUTTON}, [id="${DRAWER_TITLE_ID}"]`) : null;
    const to = review ?? tile.querySelector<HTMLElement>("button:not(:disabled)");
    to?.focus({ preventScroll: true });
    if (review && to === review) awaitCount.current = { pairId, at: review, scope };
  };
  const focusTile = (id: Id<"placeholderPairs"> | null, preferCount: boolean) => {
    setSelected(id);
    if (!id) {
      // The last card is done: land on the lane, never on the page body.
      awaitCount.current = null;
      requestAnimationFrame(() => document.getElementById(REVIEW_HEADING_ID)?.focus({ preventScroll: true }));
      return;
    }
    requestAnimationFrame(() => {
      const tile = document.querySelector<HTMLElement>(`[${TILE_ATTR}="${id}"]`);
      if (tile) landOnTile(tile, id, preferCount);
    });
  };
  // The Count of the card focus waits on enabled (a card got picked): focus moves to it, but
  // only from where we put it or from nowhere. Focus anywhere else is the collector's.
  useEffect(() => {
    const waiting = awaitCount.current;
    if (!waiting) return;
    const tile = document.querySelector<HTMLElement>(waiting.scope);
    if (!tile) {
      awaitCount.current = null;
      return;
    }
    const qty = tile.querySelector<HTMLInputElement>(`[${QTY_ATTR}="${waiting.pairId}"]:not(:disabled)`);
    if (!qty) return;
    awaitCount.current = null;
    // The drawer scrolls to its Count; a tile was already brought into view.
    if (document.activeElement === waiting.at || focusFell()) qty.focus({ preventScroll: waiting.scope !== DRAWER });
  });
  /**
   * NEO-760: where focus lands when a card leaves the lane: the lane's first card
   * that is not the one just acted on (it may still be in `review` for a render),
   * or null when it was the last.
   */
  const firstLeft = (id: Id<"placeholderPairs">) => review.find((r) => r.pairId !== id)?.pairId ?? null;
  /** NEO-975: focus back on a refused card once its price is set; false when its tile has gone. */
  const backToCard = (pairId: Id<"placeholderPairs">) => {
    if (!document.querySelector(`[${TILE_ATTR}="${pairId}"]`)) return false;
    focusTile(pairId, true);
    return true;
  };
  /** NEO-1073: "Second copy" pressed in the drawer; its Count takes focus once it enables. */
  const secondCopyInDrawer = (pairId: Id<"placeholderPairs">) =>
    requestAnimationFrame(() => {
      const drawer = document.querySelector<HTMLElement>(DRAWER);
      if (drawer) landOnTile(drawer, pairId, true, DRAWER);
    });
  /** NEO-1073: "Different Cards" pressed; the Count of the card left here takes focus. */
  const splitFrom = (row: IntakeMatchRow, inDrawer: boolean) => {
    actions.split(row);
    setSelected(row.pairId);
    requestAnimationFrame(() => {
      const scope = document.querySelector(inDrawer ? DRAWER : `[${TILE_ATTR}="${row.pairId}"]`);
      const count = scope?.querySelector<HTMLInputElement>(`[${QTY_ATTR}]:not(:disabled)`);
      count?.focus();
      count?.select();
    });
  };
  /**
   * NEO-1073: one scan of an open tile is being unpaired. When it is the one the
   * tile sits on, the drawer and the typed count move to the next scan.
   */
  const takeOut = (row: IntakeMatchRow, scan: IntakeMatchRow) => {
    const next = scan.pairId === row.pairId ? row.tile?.pairIds.find((id) => id !== scan.pairId) : undefined;
    if (next) {
      drawerMoved.current = true;
      setOpenId(next);
      setSelected(next);
      setCounted((now) => {
        const { [row.pairId]: was, ...rest } = now;
        return was ? { ...rest, [next]: was } : now;
      });
    }
    actions.unpair(scan);
  };
  const closeDrawer = () => {
    const on = openId;
    setOpenId(null);
    // The photo or button that opened it left with the unpaired scan.
    if (drawerMoved.current) requestAnimationFrame(() => focusFell() && focusTile(on, true));
    drawerMoved.current = false;
  };
  /**
   * A card off the lane: focus the first card left on its Count, else the lane's
   * heading. NEO-1073: a numbered save from a tile of several leaves the other
   * scans, whose tile isn't drawn yet: focus waits for it (`awaitRest`).
   */
  const awaitRest = useRef<typeof leftBehind.current>(null);
  const landOnFirst = (leaving: Id<"placeholderPairs">) => {
    const next = firstLeft(leaving);
    const rest = leftBehind.current;
    leftBehind.current = null;
    if (!next && rest?.from === leaving) awaitRest.current = rest;
    else focusTile(next, true);
  };
  useEffect(() => {
    const waiting = awaitRest.current;
    if (!waiting) return;
    const tile = document.querySelector<HTMLElement>(`[${TILE_ATTR}="${waiting.pairId}"]`);
    if (!tile) return;
    awaitRest.current = null;
    // Only from the card just saved, or from nowhere: focus anywhere else is the collector's.
    const at = document.activeElement;
    if (focusFell() || at?.closest(`[${TILE_ATTR}="${waiting.from}"]`)) landOnTile(tile, waiting.pairId, true);
  });
  /**
   * NEO-939: the open card left the lane to be checked again ("Let the matcher
   * pick again"). Its drawer is closed for good, not held to reopen when the
   * check answers, and focus moves on as after the drawer's other ways off the
   * lane. Closed in render, so no answer can get in first.
   */
  const [leftForCheck, setLeftForCheck] = useState<{ pairId: Id<"placeholderPairs"> } | null>(null);
  if (wide && openId !== null && !open && matches?.some((m) => m.pairId === openId && m.checkState === "pending")) {
    setOpenId(null);
    setLeftForCheck({ pairId: openId });
  }
  const moveOnFrom = useEffectEvent((pairId: Id<"placeholderPairs">) => landOnFirst(pairId));
  useEffect(() => {
    if (!leftForCheck) return;
    // A frame on, after the drawer's own focus hand-back.
    const frame = requestAnimationFrame(() => moveOnFrom(leftForCheck.pairId));
    return () => cancelAnimationFrame(frame);
  }, [leftForCheck]);
  /** NEO-939: a focused Try again or Look in all went: focus stays on its card, or moves on if the card left too. */
  const stayOnTile = (pairId: Id<"placeholderPairs">) => {
    if (document.querySelector(`[${TILE_ATTR}="${pairId}"]`)) focusTile(pairId, true);
    else landOnFirst(pairId);
  };

  const priceAskNode = priceAsk ? (
    <CardPriceAsk
      key={priceAsk.cardId}
      ask={priceAsk}
      onFocused={() => setPriceAsk((now) => (now ? { ...now, focus: false } : now))}
      onSet={() => priceAskSet(priceAsk)}
    />
  ) : null;

  // Keys act only on the card that has focus (WCAG 2.1.4), or on the open
  // drawer's card; read through a ref so the listener is added once.
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // The viewer is a dialog with keys of its own ([, ], c): none of these reach past it.
    if (viewing) return;
    const target = e.target as HTMLElement | null;
    // Nor from any dialog but the card drawer (the viewer, a confirm), wherever it was opened from.
    const dialog = target?.closest?.('[role="dialog"]');
    if (dialog && dialog.getAttribute("aria-labelledby") !== DRAWER_TITLE_ID) return;
    const inQty = !!target?.closest?.(`[${QTY_ATTR}]`);
    const inPrice = !!target?.closest?.(`[${PRICE_ATTR}]`);
    const inField = inQty || inPrice;
    if (!inField && target?.closest?.('input, textarea, select, [contenteditable="true"], [role="combobox"]')) return;
    if (inField && (e.key.length !== 1 || (inPrice ? /[\d.]/ : /\d/).test(e.key))) return;
    const run1 = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (openId) {
      if (!open || !dialog) return;
      // NEO-1073: swap and unpair act on one scan, so a tile of several picks it in the drawer.
      if ((e.key === "s" || e.key === "u") && (open.tile?.pairIds.length ?? 1) > 1) return;
      if (e.key === "s") run1(() => actions.swap(open));
      else if (e.key === "e") run1(() => openFront(open));
      else if (e.key === "p" && priced) {
        const field = dialog.querySelector<HTMLInputElement>(`[${PRICE_ATTR}]:not(:disabled)`);
        if (field) run1(() => field.focus());
      } else if (e.key === "v") run1(() => actions.nextVariation(open));
      else if (e.key === "u") run1(() => closeAndMoveOn(open, () => actions.unpair(open)));
      else if (e.key === "d") run1(() => closeAndMoveOn(open, () => actions.aside(open, true)));
      return;
    }
    const tile = target?.closest?.(`[${TILE_ATTR}]`);
    const row = find((tile?.getAttribute(TILE_ATTR) as Id<"placeholderPairs"> | null) ?? null);
    if (!row) return;
    const key = e.key === "ArrowDown" ? "j" : e.key === "ArrowUp" ? "k" : e.key;
    if (key === "j" || key === "k") {
      const at = review.findIndex((r) => r.pairId === row.pairId);
      const to = review[key === "j" ? at + 1 : at - 1];
      if (to) run1(() => focusTile(to.pairId, inField));
      return;
    }
    if (key === "y") run1(() => {
      if (!canSave(row)) return notify(whyNotSave(row));
      // y in a price is Enter there: the field checks the price (and says
      // what's wrong under it), keeps it and saves the card.
      if (inPrice && target) return void pressEnterIn(target);
      const typed = inQty ? Number.parseInt((target as HTMLInputElement).value, 10) : NaN;
      if (actions.save(row, Number.isFinite(typed) ? typed : undefined)) landOnFirst(row.pairId);
    });
    else if (key === "o") run1(() => setOpenId(row.pairId));
    else if (key === "e") run1(() => openFront(row));
    else if (key === "p") {
      const field = tile?.querySelector<HTMLInputElement>(`[${PRICE_ATTR}]:not(:disabled)`);
      if (field) run1(() => field.focus());
    }
    else if (key === "v") run1(() => actions.nextVariation(row));
    else if ((key === "s" || key === "u") && (row.tile?.pairIds.length ?? 1) > 1) run1(() => setOpenId(row.pairId));
    else if (key === "s") run1(() => actions.swap(row));
    else if (key === "u") run1(() => { landOnFirst(row.pairId); actions.unpair(row); });
    else if (key === "d") run1(() => { landOnFirst(row.pairId); actions.aside(row, true); });
  };
  /** Close the drawer after an action that takes its card off the lane, landing on the first card left. */
  const closeAndMoveOn = (row: IntakeMatchRow, act: () => void) => {
    act();
    setOpenId(null);
    landOnFirst(row.pairId);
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

  const loading = images === undefined || pairs === undefined || matches === undefined;
  const working = lanes.reading.length + lanes.matching.length;
  // NEO-411: a photo that failed is not "read", so the summary says so.
  const unread = lanes.loose.filter((i) => i.status === "failed").length;
  const summary = runSummary({ loading, working, waiting: review.length, saved: lanes.saved.length, unread });
  // After Done and until every column but Saved clears, leaving warns (the
  // sync waits on those columns; leave anyway and the 15-minute round sends it).
  const clear = !loading && columnsClear(lanes);
  useEffect(() => {
    if (done && clear) doneRuns.delete(run._id);
  }, [done, clear, run._id]);
  // A Back answered "Stay" leaves focus nowhere (the page may have remounted):
  // park it on "Done adding photos" when it is drawn, else the Reading & matching heading.
  useLeaveGuard(done && !loading && !clear, LEAVE_INTAKE_LINE, { onStay: parkFocus });

  // NEO-760: cards arriving on an empty lane take focus to the first card's Count, from the
  // upload controls too (the drop zone, "browse your files", "Done adding photos"). Only a
  // collector typing into a field, or inside a dialog, keeps focus: moving it would lose work.
  // The first settled render only records the count: a lane that is already full when the
  // page opens is not "arriving".
  const reviewCount = useRef<number | null>(null);
  const waitingCount = review.length;
  useEffect(() => {
    if (loading) return;
    const was = reviewCount.current;
    reviewCount.current = waitingCount;
    if (was !== 0 || waitingCount === 0) return;
    requestAnimationFrame(() => {
      if (holdsFocusAgainstArrival(document.activeElement)) return;
      const tile = document.querySelector<HTMLElement>(`[${TILE_ATTR}]`);
      const id = tile?.getAttribute(TILE_ATTR) as Id<"placeholderPairs"> | null | undefined;
      if (tile && id) landOnTile(tile, id, true);
    });
  }, [loading, waitingCount]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* NEO-1102 — where focus lands when a sticker button goes; the group gives that stop a name. */}
        <div ref={headerCounts} tabIndex={-1} role="group" aria-label="Run counts" className={`rounded-sm ${RING}`}>
          <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1">
            {(
              [
                ["Reading & matching", working + lanes.loose.length, "text-neon-blue-text"],
                ["Needs you", review.length, "text-notice-warn-ink"],
                ["Saved", lanes.saved.length, "text-neon-green-text"],
              ] as const
            ).map(([label, n, tone]) => (
              <div key={label} className="flex items-baseline gap-1.5">
                <dt className="text-xs text-ink-3">{label}</dt>
                <dd className={`m-0 text-lg font-bold tabular-nums ${tone}`}>{n}</dd>
              </div>
            ))}
          </dl>
        </div>
        <p aria-hidden="true" className="m-0 text-sm text-ink-2">
          {summary}
        </p>
        {/* Said once while the photos work, then when they're done: not every tick. */}
        <p role="status" aria-live="polite" className="sr-only">
          {loading ? "" : working > 0 ? "Working on your photos." : summary}
        </p>
        <LiveLine text={photoLiveLine} />
        <LiveLine text={splitNews} />
        <LiveLine text={editNews} />
        <LiveLine text={closeLanded ? RUN_CLOSED_LINE : ""} />
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {/* A scanner run (NEO-386) opens before any photo, so it closes with none. */}
          {jobOpen && (
            <NeonButton
              ref={doneRef}
              size="1"
              variant="secondary"
              outline
              aria-disabled={sendingPhotos || undefined}
              aria-describedby={sendingPhotos ? doneWhyId : undefined}
              {...{ [DONE_ATTR]: "" }}
              onClick={() => {
                if (sendingPhotos) return;
                markDone(true);
                void closeStream({ jobId: run.jobId }).catch((e: unknown) => {
                  markDone(false);
                  fail(e);
                });
              }}
            >
              Done adding photos
            </NeonButton>
          )}
          {jobOpen && sendingPhotos && (
            <span id={doneWhyId} className="sr-only">
              Photos are still going up.
            </span>
          )}
          {/* NEO-1102 — the copies not yet printed, without ending the run. */}
          {offerNewStickers && (
            <span ref={watchNewStickers} className="contents">
              <PrintPriceStickers
                copies={newStickerCopies}
                label="Print new stickers"
                applyMinimum
                keepWhenEmpty
                onPrinted={(printed) => void recordStickers(printed)}
                onOpenChange={(isOpen) => {
                  setNewStickersOpen(isOpen);
                  if (!isOpen) setStickersClosed((n) => n + 1);
                }}
              />
            </span>
          )}
          {/* NEO-831 — a finished box run's saved cards, a sticker each. Never a binder run's.
              NEO-1089 — finished is Done here, or a job row that stopped collecting (a timeout, a reload).
              NEO-1106 — or a zip that succeeded or failed. */}
          {stickersFinished && run.homeKind === "box" && (
            <span ref={runStickers} className="contents">
              <PrintPriceStickers
                copies={savedStickerCopies}
                label="Print all stickers"
                applyMinimum
                onPrinted={(printed) => void recordStickers(printed)}
              />
            </span>
          )}
          {/* Always mounted (a live region announces what lands in it), empty until Done. */}
          <span role="status">{done && syncsHere && <SyncStatusLink className="inline-block max-sm:py-2" />}</span>
        </div>
      </div>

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

      {/* While the drawer is open for the same card, the note sits in the drawer instead. */}
      {priceAsk && !(open && open.pairId === priceAsk.pairId) && priceAskNode}
      {bulkAsk && unpriced.length > 0 && (
        <BulkPriceAsk
          count={unpriced.length}
          focus={bulkAsk.focus}
          onFocused={() => setBulkAsk((now) => (now ? { ...now, focus: false } : now))}
          onGo={() => {
            if (goToCommonPrices()) return;
            // The list has gone: there is nothing to go to.
            setBulkAsk(null);
            focusTile(review[0]?.pairId ?? null, true);
          }}
          onLost={() => focusTile(review[0]?.pairId ?? null, true)}
        />
      )}

      {/* NEO-1098: "Needs you" is the wide one: its price line, buttons and all, fits on one row. */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2.6fr)_minmax(0,1fr)]">
        {/* NEO-1098: everything still working, in one column. Loose photos and their pair button first (they
            may need the collector), then the pairs being matched, then the photos being read, which come and
            go and so sit where they move nothing. */}
        <Lane label={LANE_LABEL.reading} count={working + lanes.loose.length} headingId={PAIRING_HEADING_ID}>
          <LoosePile
            jobId={run.jobId}
            loose={lanes.loose}
            labels={labels}
            onOpen={(image, opener) =>
              openPhoto(loneTarget(image.entryIndex, labels.get(image.entryIndex) ?? image.originalName), opener, image.entryIndex)
            }
            onSetAside={(image) => setPhotoAside(image, true)}
            onPair={(front, back) =>
              void pairUp({ jobId: run.jobId, frontIndex: front, backIndex: back }).catch(fail)
            }
            onRetry={
              jobOpen
                ? (image) =>
                    void retry({ jobId: run.jobId, entryIndex: image.entryIndex })
                      .then((r) => {
                        if (r.retried) {
                          inform(`Trying ${labels.get(image.entryIndex) ?? image.originalName} again.`);
                          refocusInPile(image.entryIndex);
                        } else if (r.reason === "too many tries") {
                          notify(PHOTO_OUT_OF_TRIES_LINE);
                        } else if (r.reason === "closed") {
                          notify(PHOTO_RUN_CLOSED_LINE);
                        } else if (r.reason === "too big") {
                          notify(PHOTO_TOO_BIG_LINE);
                        } else if (r.reason === "not an image") {
                          notify(PHOTO_WONT_OPEN_LINE);
                        } else if (r.reason === "set aside") {
                          notify(PHOTO_SET_ASIDE_LINE);
                        }
                      })
                      .catch(fail)
                : undefined
            }
          />
          {lanes.matching.map((p) => {
            const name = labels.get(p.frontIndex) ?? "scan";
            return (
              <li
                key={`${p.frontIndex}-${p.backIndex}`}
                // NEO-939: a wide pick's card is checked here for a while, then moves on: focus on it follows it.
                ref={wide ? (node) => keepFocusOnScan(node, p.frontIndex) : undefined}
                className="intake-arrive"
              >
                <div className={`${TILE_ROW} ${PAIRING_TILE} border-rule`}>
                  <ScanThumb
                    jobId={run.jobId}
                    entryIndex={p.frontIndex}
                    image={byIndex.get(p.frontIndex)}
                    name={`Open front of ${name}`}
                    alt={`Front of ${name}`}
                    className={PAIRING_THUMB}
                    loadingClassName={PAIRING_THUMB_LOADING}
                    onOpen={(opener) => openPhoto(pairTarget(p, name, "front"), opener, p.frontIndex)}
                  />
                  <span className={`${PAIRING_WORDS} relative`}>
                    {/* The picture says which card it is; a screen reader is told in words. */}
                    <span className="sr-only">
                      {p.player ?? name}
                      {p.cardNumber ? `, #${p.cardNumber}` : ""}
                    </span>
                    <span className="block text-ink-3">Matching…</span>
                    <EditLine jobId={run.jobId} image={byIndex.get(p.frontIndex)} label={name} />
                    <EditLine jobId={run.jobId} image={byIndex.get(p.backIndex)} label={labels.get(p.backIndex) ?? "scan"} />
                  </span>
                </div>
              </li>
            );
          })}
          {lanes.reading.map((i) => (
            <li key={i.entryIndex} className="intake-arrive">
              <PhotoTile
                image={i}
                label={labels.get(i.entryIndex) ?? i.originalName}
                onOpen={(url, opener) =>
                  openPhoto({ kind: "local", url, label: labels.get(i.entryIndex) ?? i.originalName, side: "front" }, opener, i.entryIndex)
                }
              />
            </li>
          ))}
        </Lane>
        <Lane
          label={LANE_LABEL.review}
          count={review.length}
          review
          action={
            // Always there, so the cards below never shift when one would appear.
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <NeonButton size="1" variant="primary" className="max-sm:min-h-11" disabled={matched.length === 0} onClick={() => saveAll(matched)}>
                Save {matched.length} matched
              </NeonButton>
              {wide && (
                <NeonButton size="1" variant="secondary" outline className="max-sm:min-h-11" disabled={likelyBase.length === 0} onClick={() => saveAll(likelyBase)}>
                  Save {likelyBase.length} Likely Base
                </NeonButton>
              )}
              {/* NEO-1098: which colour is which, for a box run's seen prices. */}
              {price && <SeenPriceKey cards={review.map(salesSeenOf)} className="ml-auto" />}
            </div>
          }
          footer={
            // NEO-1098: once for every tile's seen prices (a box run's), under the last card.
            price && review.some((r) => seenPrices(salesSeenOf(r)).length > 0) && <PriceCaveat place="footnote" className="mt-2 px-1" />
          }
        >
          {review.map((row) => (
            <li
              key={row.pairId}
              {...{ [TILE_ATTR]: row.pairId }}
              onFocusCapture={() => setSelected(row.pairId)}
              onClick={(e) => {
                setSelected(row.pairId);
                // NEO-1087: a refused copy's line is there to be selected.
                if (!(e.target as HTMLElement).closest("button, input, select, a, label, [role='status']")) {
                  e.currentTarget.querySelector<HTMLInputElement>(`[${QTY_ATTR}]:not(:disabled)`)?.focus();
                }
              }}
              className="intake-arrive"
            >
              <ReviewTile
                row={row}
                scans={scansOf(row)}
                bandRow={bandRowOf(row)}
                bandRead={readFor(bandRowOf(row))}
                jobId={run.jobId}
                byIndex={byIndex}
                onOpenPhoto={(scan, side, opener) =>
                  openPhoto(
                    pairTarget(scan, nameOf(row), side),
                    opener,
                    side === "back" ? scan.backIndex : scan.frontIndex,
                    row.frontIndex,
                  )
                }
                price={price}
                salesSeen={salesSeenOf(row)}
                read={readFor(row)}
                selected={row.pairId === selected}
                actions={actions}
                canSave={canSave(row)}
                onOpen={() => setOpenId(row.pairId)}
                onSaved={() => landOnFirst(row.pairId)}
                onSplit={row.tile?.canSplit ? () => splitFrom(row, false) : undefined}
                onAnswered={(movesOn, toCount = false) => (movesOn ? landOnFirst(row.pairId) : focusTile(row.pairId, toCount))}
                onCheckGone={() => stayOnTile(row.pairId)}
                runId={run._id}
                wide={wide}
                name={nameOf(row)}
                which={whichOf(row)}
                serials={serials}
                group={groupQuestion(row)}
              />
            </li>
          ))}
        </Lane>
        <Lane label={LANE_LABEL.saved} count={lanes.saved.length}>
          {lanes.saved.map((row) => {
            const photoCopyId = savedPhotoLine(row);
            return (
              <li key={row.pairId} className="intake-arrive intake-saved rounded-md">
                <div className={`${TILE_ROW} border-rule`}>
                  <SavedPhoto
                    row={row}
                    jobId={run.jobId}
                    image={byIndex.get(row.frontIndex)}
                    photos={photoCopyId ? linePhotos.get(photoCopyId) : undefined}
                    photosLoading={linePhotosLoading(photoCopyId)}
                    onOpen={(target, opener) => openPhoto(target, opener, row.frontIndex)}
                  />
                  <span className={TILE_WORDS}>
                    {/* NEO-939: a wide pick reaches across sets, so its saved cards say which, and nothing is cut off. */}
                    <span className={`block font-medium text-ink-2 ${wide ? "wrap-anywhere" : "truncate"}`}>{cardLabel(row.card)}</span>
                    {wide && row.cardTitle && <span className="block wrap-anywhere text-ink-2">{row.cardTitle}</span>}
                    {/* NEO-925, NEO-974: how many went where (`savedLine`). */}
                    <span className="block wrap-anywhere text-neon-green-text">
                      {savedLine(row)}
                    </span>
                    <PhotoLine row={row} />
                    <LineEditLine photos={photoCopyId ? linePhotos.get(photoCopyId) : undefined} />
                  </span>
                </div>
              </li>
            );
          })}
          {lanes.setAside.length + lanes.looseAside.length > 0 && (
            <li className="list-none border-t border-rule pt-2">
              <h3 className="m-0 mb-1 text-xs font-semibold text-ink-2">Set aside</h3>
              <ul className="m-0 list-none space-y-1 p-0">
                {lanes.setAside.map((row) => {
                  // NEO-1073: two scans of one card read alike, so each button says which.
                  const same = row.cardId ? lanes.setAside.filter((other) => other.cardId === row.cardId) : [row];
                  return (
                    <li key={row.pairId} className="flex flex-col items-start text-xs text-ink-3">
                      <span className="max-w-full wrap-anywhere">{tileLabel(row, readFor(row))}</span>
                      <button
                        type="button"
                        className={`py-1.5 text-neon-blue-text underline ${RING}`}
                        onClick={() => {
                          actions.aside(row, false);
                          focusTile(null, false);
                        }}
                        aria-label={`Bring back ${tileLabel(row, readFor(row))}${scanName(same.indexOf(row), same.length)}`}
                      >
                        Bring back
                      </button>
                    </li>
                  );
                })}
                {lanes.looseAside.map((image) => (
                  <li key={image.entryIndex} className="flex flex-col items-start text-xs text-ink-3">
                    <span className="max-w-full wrap-anywhere" title={image.originalName}>
                      {labels.get(image.entryIndex) ?? image.originalName}
                    </span>
                    <button
                      type="button"
                      className={`py-1.5 text-neon-blue-text underline ${RING}`}
                      onClick={() => setPhotoAside(image, false)}
                      aria-label={`Bring back ${labels.get(image.entryIndex) ?? image.originalName}`}
                    >
                      Bring back
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          )}
        </Lane>
      </div>

      {open && (
        <Overlay labelledBy={DRAWER_TITLE_ID} onClose={closeDrawer}>
          <Drawer
            row={open}
            run={run}
            scans={scansOf(open)}
            bandRow={bandRowOf(open)}
            byIndex={byIndex}
            onOpenPhoto={(scan, side, opener) =>
              openPhoto(
                pairTarget(scan, cardLabel(open.card), side),
                opener,
                side === "back" ? scan.backIndex : scan.frontIndex,
                open.frontIndex,
              )
            }
            onSplit={open.tile?.canSplit ? () => splitFrom(open, true) : undefined}
            onTakeOut={(scan) => takeOut(open, scan)}
            onSecondCopy={() => secondCopyInDrawer(open.pairId)}
            price={price}
            salesSeen={salesSeenOf(open)}
            ask={priceAsk && priceAsk.pairId === open.pairId ? priceAskNode : null}
            read={readFor(bandRowOf(open))}
            actions={actions}
            canSave={canSave(open)}
            onClose={closeDrawer}
            onMoveOn={(act) => closeAndMoveOn(open, act)}
            wide={wide}
            name={names?.get(open.pairId)}
            serials={serials}
          />
        </Overlay>
      )}
      {/* After the drawer, so it opens over it; Escape closes only the viewer. Mounted only while open. */}
      {viewing?.kind === "scan" && (
        <IntakeScanViewer jobId={run.jobId} target={viewing} byIndex={byIndex} side={viewer.side ?? "front"} onClose={viewer.close} />
      )}
      {viewing?.kind === "local" && (
        <CardPhotoViewer
          source={viewOnlySource(viewing.label, { front: viewing.url }, STILL_READING_LINE, "reading")}
          onClose={viewer.close}
        />
      )}
      {viewing?.kind === "copy" && (
        <LinePhotoViewer
          copyId={viewing.copyId}
          label={viewing.label}
          photos={linePhotos.get(viewing.copyId)}
          loading={linePhotosLoading(viewing.copyId)}
          side={viewer.side ?? "front"}
          onClose={viewer.close}
        />
      )}
    </div>
  );
}

/**
 * NEO-481 — what to say out loud when a background render lands or fails. The
 * first read only learns where things stand, so opening a run says nothing.
 * A live region speaks only a change, so the same words twice differ by a
 * trailing space the ear can't hear (as `usePhotoNews` does).
 */
function useEditNews(images: IntakeImage[] | undefined, labels: ReadonlyMap<number, string>): string {
  const [news, setNews] = useState("");
  const seen = useRef<Map<number, string> | null>(null);
  const said = useRef(0);
  useEffect(() => {
    if (!images) return;
    const before = seen.current;
    const now = new Map(images.map((i) => [i.entryIndex, i.pendingEdit?.status ?? ""]));
    seen.current = now;
    if (!before) return;
    const lines: string[] = [];
    for (const image of images) {
      const was = before.get(image.entryIndex);
      const is = now.get(image.entryIndex);
      if (was === undefined || was === is) continue;
      const name = labels.get(image.entryIndex) ?? image.originalName;
      const state = editStateOf(image);
      if (was === "rendering" && is === "") lines.push(`All touched up: ${name}.`);
      else if (state?.kind === "failed") lines.push(`${name}: ${state.line}`);
    }
    const say = () => {
      said.current += 1;
      const line = lines.join(" ");
      setNews(said.current % 2 === 0 ? `${line}\u00A0` : line);
    };
    if (lines.length) say();
  }, [images, labels]);
  return news;
}

/**
 * NEO-974 — what to say out loud when a card saved into two homes: its name and
 * its tile's line. Only a row seen unsaved first, so a run opened with saved
 * cards says nothing. The same words twice differ by a trailing space the ear
 * can't hear (as `usePhotoNews` does).
 */
function useSplitNews(matches: IntakeMatchRow[] | undefined): string {
  const [news, setNews] = useState("");
  const unsaved = useRef(new Set<string>());
  const said = useRef(0);
  useEffect(() => {
    if (!matches) return;
    const lines: string[] = [];
    for (const row of matches) {
      if (row.savedAt === undefined) unsaved.current.add(row.pairId);
      else if (unsaved.current.delete(row.pairId) && row.savedRestCopyId) {
        lines.push(`${cardLabel(row.card)}: ${savedLine(row)}`);
      }
    }
    const say = () => {
      said.current += 1;
      const line = lines.join(". ");
      setNews(said.current % 2 === 0 ? `${line}\u00A0` : line);
    };
    if (lines.length) say();
  }, [matches]);
  return news;
}

/**
 * NEO-427 — what to say out loud about the run's photos. The first read only
 * learns where things stand, so opening a run says nothing. Rows land one by one
 * during a "Save all", so they gather into one line: said after a quiet spell,
 * or as soon as nothing is on its way. A failure starts a window that later
 * rows don't push back. A live region speaks only a change, so the same words
 * twice differ by a trailing space the ear can't hear.
 */
function usePhotoNews(matches: IntakeMatchRow[] | undefined): string {
  const [news, setNews] = useState("");
  const seen = useRef<PhotoStates | null>(null);
  const gathered = useRef<PhotoChanges>(new Map());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const said = useRef(0);
  useEffect(() => {
    if (!matches) return;
    const before = seen.current;
    seen.current = photoStates(matches);
    if (!before) return;
    gathered.current = new Map([...gathered.current, ...photoChanges(before, matches)]);
    if (gathered.current.size === 0) return;
    const say = () => {
      timer.current = null;
      const line = photoNewsOf(gathered.current);
      gathered.current = new Map();
      if (!line) return;
      said.current += 1;
      setNews(said.current % 2 === 0 ? `${line}\u00A0` : line);
    };
    const failing = [...gathered.current.values()].some((change) => change.kind !== "attached");
    if (timer.current !== null && failing && matches.some((row) => row.photos === "pending")) return;
    if (timer.current !== null) clearTimeout(timer.current);
    if (matches.some((row) => row.photos === "pending")) timer.current = setTimeout(say, PHOTO_NEWS_QUIET_MS);
    else say();
  }, [matches]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return news;
}

/** The glyph's colour: the shape says the state (`RunGlyph`), and these clear 4.5:1 on a tile in both modes. */
const PHOTO_TONES: Record<RunLineKind, string> = {
  waiting: "text-ink-3",
  building: "text-neon-blue-text motion-safe:animate-spin",
  built: "text-neon-green-text",
  skipped: "text-ink-3",
  blocked: "text-notice-warn-ink",
  stopped: "text-ink-3",
  failed: "text-notice-warn-ink",
  unfinished: "text-notice-warn-ink",
};
/**
 * A tile's only action, so a thumb gets 44px on a phone. The text still takes
 * one line of the stack. The extra reaches up over the words above, and down
 * only as far as the tile's own padding and border: past them it would give the
 * lane's scrolling list something to scroll. `relative` keeps it above those words.
 */
const PHOTO_ACTION = `-my-1.5 block py-1.5 max-sm:relative max-sm:-mb-2 max-sm:-mt-5 max-sm:min-w-11 max-sm:pb-2 max-sm:pt-5 text-neon-blue-text underline aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${RING}`;

/**
 * A lane tile: picture, then words. A lane can be ~135px wide at 768px, so the
 * words drop under the picture rather than push the tile past its column (a
 * column that overflows is a scroll container a keyboard can't reach).
 */
const TILE_ROW = "flex flex-wrap items-center gap-2 rounded-md border-2 bg-surface p-1.5 text-xs";
const TILE_WORDS = "min-w-0 flex-1 basis-[5.5rem]";

/**
 * NEO-943 — a Reading & matching tile and its picture, as tall as Needs you's.
 * The tile is a size container so the picture can be capped at the lane's own
 * width (`cqw`): a percentage can't, inside the shrink-wrapped thumb button.
 * Once loaded, the `<img>` takes its height from whichever cap bites first, so
 * a landscape card scales down whole with no bands. Until then it holds an
 * upright card's box, so the tile doesn't shrink to its words and grow back
 * under the pointer. A pending edit's drawing keeps the fixed height.
 */
const PAIRING_TILE = "@container";
/**
 * NEO-939 — the drawer's two photos, side by side at any width: each at most
 * half the drawer's content, keeping its proportion.
 */
const DRAWER_BOX = "h-64 w-auto max-w-[calc(50cqw-0.375rem)] rounded object-contain";
const DRAWER_THUMB_LOADING = `${DRAWER_BOX} aspect-[5/7]`;
const DRAWER_THUMB = `${DRAWER_BOX} [&:is(img)]:h-auto [&:is(img)]:max-h-64`;
const PAIRING_BOX = "h-24 w-auto max-w-[100cqw] rounded object-contain md:h-[7.5rem]";
const PAIRING_THUMB_LOADING = `${PAIRING_BOX} aspect-[5/7]`;
const PAIRING_THUMB = `${PAIRING_BOX} [&:is(img)]:h-auto [&:is(img)]:max-h-24 md:[&:is(img)]:max-h-[7.5rem]`;
/**
 * Its words: narrow enough to sit beside an upright card from 1280 up. With no
 * `min-w-0` a long name drops them under the picture before it would break.
 */
const PAIRING_WORDS = "max-w-full flex-1 basis-[4.5rem] break-words";

/** A tile's Review button: where focus goes on a card that has no Count yet. */
const REVIEW_BUTTON = 'button[aria-label^="Review "]:not(:disabled)';

/** Focus has nowhere to be: it fell to the page with something that unmounted. */
const focusFell = () => !document.activeElement || document.activeElement === document.body;

/** NEO-975 — whether the collector has typed in a field since a write was sent. */
type TypedSince = (field: Element) => boolean;

/**
 * NEO-975 — call the returned function as a write is sent; its answer says which
 * fields have been typed in since, so a late refusal never takes the keyboard
 * from one.
 */
function useTypedSince(): () => TypedSince {
  const strokes = useRef(0);
  const typedAt = useRef(new WeakMap<EventTarget, number>());
  useEffect(() => {
    const mark = (e: Event) => {
      if (e.target) typedAt.current.set(e.target, ++strokes.current);
    };
    document.addEventListener("input", mark, true);
    return () => document.removeEventListener("input", mark, true);
  }, []);
  return () => {
    const sent = strokes.current;
    return (field) => (typedAt.current.get(field) ?? 0) > sent;
  };
}

/** Input types a collector types into: focus in one is theirs, never taken by an arrival. */
const TEXT_ENTRY_TYPES = new Set([
  "text", "number", "search", "date", "datetime-local", "month", "week", "time", "email", "url", "tel", "password",
]);
/**
 * NEO-760: where focus must not be taken when cards arrive: a text-entry control (typing
 * would be lost) or anything inside a dialog. Everything else, the upload controls
 * included, gives way.
 */
const holdsFocusAgainstArrival = (el: Element | null): boolean => {
  if (!el || !el.isConnected || el === document.body) return false;
  if (el.closest('[role="dialog"], dialog[open]')) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_ENTRY_TYPES.has(el.type);
  return el.closest('[contenteditable="true"], [role="combobox"]') !== null;
};

/**
 * A Saved tile's first word: how many copies went where. NEO-925: a card filed
 * into a smart binder it fits names it. NEO-974: a split save names both, the
 * binder and then the run's home. A home since deleted goes unnamed.
 */
function savedLine(row: IntakeMatchRow): string {
  const part = (copies: number, home: string | undefined) => `+${copies}${home ? ` to ${home}` : ""}`;
  const rest = row.savedRestQuantity ? `, ${part(row.savedRestQuantity, row.savedRestHomeName)}` : "";
  return `Saved ${part(row.savedQuantity ?? 1, row.savedHomeName)}${rest}`;
}

/**
 * NEO-427 — a Saved tile's second word: its photos on their way, on the line,
 * or what to do about them. Failing never touches the save above it. A press
 * takes its own button away: Try again as the row goes back to pending, Add a
 * photo once the drawer's photo answers it (the drawer returns focus to the
 * button, if the button is still there). Whichever, focus that fell to the page
 * lands on this line's own words (WCAG 2.4.3); focus that is somewhere else
 * stays there.
 */
function PhotoLine({ row }: { row: IntakeMatchRow }) {
  const { notify, openCard } = usePageApi();
  const retryPhotos = useAction(api.intakePhotos.retryIntakePhotos);
  const [params] = useSearchParams();
  const words = useRef<HTMLSpanElement>(null);
  const [retrying, setRetrying] = useState(false);
  const pressing = useRef(false);
  const refocus = useRef(false);
  const addedFrom = useRef(false);
  const failed = row.photos === "failed";
  const drawerOpen = params.has(DRAWER_PARAM);
  const land = () => {
    if (focusFell()) words.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (failed || !refocus.current) return;
    refocus.current = false;
    land();
  }, [failed]);
  useEffect(() => {
    if (drawerOpen || !addedFrom.current) return;
    addedFrom.current = false;
    land();
  }, [drawerOpen]);
  const line = photoLine(row);
  if (!line) return null;
  const label = cardLabel(row.card);
  const kind: RunLineKind = failed ? "failed" : row.photos === "pending" ? "building" : "built";
  return (
    <>
      <span className={`mt-0.5 flex items-start gap-1 ${failed ? "text-notice-warn-ink" : "text-ink-2"}`}>
        <RunGlyph kind={kind} tones={PHOTO_TONES} />
        <span ref={words} tabIndex={-1} className={`rounded-sm ${RING}`}>
          {line}
        </span>
      </span>
      {failed && row.photoCanRetry && (
        <button
          type="button"
          className={PHOTO_ACTION}
          aria-label={`Try again: photos for ${label}`}
          aria-disabled={retrying || undefined}
          onClick={() => {
            if (pressing.current) return;
            pressing.current = true;
            refocus.current = true;
            setRetrying(true);
            retryPhotos({ matchId: row._id })
              .catch((e: unknown) => {
                refocus.current = false;
                notify(writeErrorMessage(e));
              })
              .finally(() => {
                pressing.current = false;
                setRetrying(false);
              });
          }}
        >
          Try again
        </button>
      )}
      {failed && !row.photoCanRetry && row.cardId && (
        <button
          type="button"
          className={PHOTO_ACTION}
          aria-label={`Add a photo to ${label}`}
          onClick={() => {
            if (!row.cardId) return;
            addedFrom.current = true;
            openCard(row.cardId, { copyId: row.photoAskCopyId ?? row.savedCopyId, edit: true });
          }}
        >
          Add a photo
        </button>
      )}
    </>
  );
}

interface RowActions {
  /**
   * It carries the card's own price (NEO-481), else the Default Price for Run applies.
   * The caller moves on when true.
   */
  save: (row: IntakeMatchRow, total?: number) => boolean;
  /** NEO-925 — a "Fits" tap: one copy into a smart binder the card fits, any others into the run's home (NEO-974). */
  fileIn: (row: IntakeMatchRow, binder: SuggestedBinder) => boolean;
  /** NEO-925 — the smart binders the card fits; undefined while asked, or with nothing to ask. */
  fitsOf: (row: IntakeMatchRow) => SuggestedBinder[] | undefined;
  /** NEO-925 — the card's Fits answer is on its way (the tile says it is checking). */
  fitsPending: (row: IntakeMatchRow) => boolean;
  setCount: (row: IntakeMatchRow, total: number) => void;
  /** NEO-1073 — the count typed and not yet saved, if any. */
  typedCount: (row: IntakeMatchRow) => number | undefined;
  /** NEO-1073 — a count is being typed: the tile takes no more scans. */
  holdScans: (row: IntakeMatchRow) => void;
  /** NEO-1073 — the typing was dropped. */
  releaseScans: (row: IntakeMatchRow) => void;
  /** NEO-1073 — times "Different Cards" was pressed on this tile. */
  drops: (row: IntakeMatchRow) => number;
  /** NEO-1073 — "Different Cards": each scan of the tile is its own card. */
  split: (row: IntakeMatchRow) => void;
  pick: (row: IntakeMatchRow, cardId: Id<"cardChecklist"> | null) => void;
  aside: (row: IntakeMatchRow, setAside: boolean) => void;
  swap: (row: IntakeMatchRow) => void;
  unpair: (row: IntakeMatchRow) => void;
  nextVariation: (row: IntakeMatchRow) => void;
}

/** NEO-844 — a card whose save was refused for the common price of its own checklist. */
interface PriceAsk {
  pairId: Id<"placeholderPairs">;
  cardId: Id<"cardChecklist">;
  /** The card as its tile names it. */
  label: string;
  /** Focus goes to the choices once, when the note first shows after the refusal. */
  focus: boolean;
}

/**
 * NEO-844 — the note for a card the server refused (`COMMON_PRICE_NEEDED`):
 * the common price for THAT card's checklist, which may not be the run's set
 * (a set the run left behind, its matches kept). The choices are `CommonPrice`
 * itself, so the status line and Undo are the checklist screen's. The note
 * goes once the price lands (`onSet`). Nothing on the tiles or in the drawer
 * resets: the card is saved again by hand.
 */
function CardPriceAsk({ ask, onFocused, onSet }: { ask: PriceAsk; onFocused: () => void; onSet: () => void }) {
  const card = useCard(ask.cardId);
  const variantId = card?.variant.id ?? null;
  const prices = useCommonPrices(variantId ? [variantId] : null);
  const priced = variantId !== null && typeof prices?.[variantId] === "number";
  const box = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const title = card ? `${setLabel(card.set)} ${variantLabel(card.variant)}` : "";
  useEffect(() => {
    if (priced) onSet();
  });
  useEffect(() => {
    if (!ask.focus) return;
    const choice = box.current?.querySelector<HTMLElement>("button:not(:disabled)");
    if (!choice) return;
    choice.focus({ preventScroll: false });
    onFocused();
  });
  if (!card || priced) return null;
  return (
    <div ref={box}>
      <ListingGateNote
        id={noteId}
        label={`Price tag first, ${ask.label}`}
        line={`Price tag first! ${ask.label} is in ${title}, which has no common price yet. Set one, or price this card, then save it again.`}
      >
        <CommonPrice variantId={card.variant.id} title={title} />
      </ListingGateNote>
    </div>
  );
}

/** NEO-939 — one bulk save of a box run: its writes, and what was refused for a common price. */
interface BulkSave {
  sent: Promise<unknown>[];
  /** The other checklists short of one: the note with "Common Prices". */
  unpriced: string[];
  /** NEO-975 — the cards of the run's own set, offered at the run's note. */
  own: Id<"placeholderPairs">[];
}

/**
 * NEO-939 — a wide box run's bulk save refused some cards for want of a common
 * price: one note for them all, with the way to "Common Prices". Focus lands on
 * it when it shows, as on the single card's note, so it is heard. `onLost`: the
 * note went with the keyboard in it.
 */
function BulkPriceAsk({
  count,
  focus,
  onFocused,
  onGo,
  onLost,
}: {
  count: number;
  focus: boolean;
  onFocused: () => void;
  onGo: () => void;
  onLost: () => void;
}) {
  const noteId = useId();
  const button = useRef<HTMLButtonElement>(null);
  // A frame on, after the bulk save's own focus move.
  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      button.current?.focus();
      onFocused();
    });
    return () => cancelAnimationFrame(frame);
  });
  return (
    <div
      ref={(node) => {
        if (!node) return;
        return () => {
          if (!node.contains(document.activeElement)) return;
          requestAnimationFrame(() => {
            if (focusFell()) onLost();
          });
        };
      }}
    >
      <ListingGateNote id={noteId} label="Price tag first, bulk save" line={`${count} ${count === 1 ? "checklist needs" : "checklists need"} a price first.`}>
        <NeonButton
          ref={button}
          size="1"
          variant="secondary"
          outline
          className="max-sm:min-h-11"
          aria-describedby={noteId}
          onClick={onGo}
        >
          Go to Common Prices
        </NeonButton>
      </ListingGateNote>
    </div>
  );
}

/**
 * NEO-1073 — a tile holding its scans: one with a count typed on it (the scans
 * it had, and the number once typed), or one "Different Cards" was pressed on
 * while drawn `apart` from scans the server still lists with it.
 */
type CountedTile = HeldScans & { total?: number; apart?: boolean };

/** NEO-481 — a box run's per-card price, handed to its tiles and drawer (absent for a binder). */
interface TilePrice {
  /** The Default Price for Run, else the row's checklist's common price: what the quick prices go by. */
  run: (row: IntakeMatchRow) => number | null;
  /** What the field shows: the tile's own price, else the line it would raise, else the run's. */
  shown: (row: IntakeMatchRow) => number | null;
  /** Focus left the field with a change: keep it on the row. */
  keep: (row: IntakeMatchRow, text: string) => void;
  /** Enter: keep it and save the card. True when it saved. */
  enter: (row: IntakeMatchRow, text: string) => boolean;
}

/**
 * NEO-481 — a scan's thumbnail as a button that opens the viewer (the shared
 * `ScanImage`). Its edit version mints a new signed URL; while an edit
 * renders it shows the viewer's preview with "Touching it up…" over it.
 */
function ScanThumb({
  jobId,
  entryIndex,
  image,
  name,
  alt,
  className,
  loadingClassName,
  onOpen,
}: {
  jobId: string;
  entryIndex: number;
  image: IntakeImage | undefined;
  /** The button's name: what it opens ("Open front of #47 Le'Veon Bell"). */
  name: string;
  /** What the picture is ("Front of #47 Le'Veon Bell"). */
  alt: string;
  className: string;
  /** NEO-943: worn instead of `className` until the picture's file has loaded. */
  loadingClassName?: string;
  onOpen: (opener: HTMLElement) => void;
}) {
  // The shared `ScanImage` draws the button, so its viewer key goes on from here
  // (`scanOpenerKey`): every render, as the picture inside can redraw it.
  const wrap = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    wrap.current?.querySelector("button")?.setAttribute(PHOTO_OPENER_ATTR, scanOpenerKey(entryIndex));
  });
  const [loaded, setLoaded] = useState(false);
  return (
    // React hands the picture's own load and error events up to here, so `ScanImage` needs no change.
    <span
      ref={wrap}
      {...{ [THUMB_ATTR]: entryIndex }}
      className="flex shrink-0"
      onLoad={() => setLoaded(true)}
      onError={() => setLoaded(false)}
    >
      <ScanImage
        jobId={jobId}
        entryIndex={entryIndex}
        alt={alt}
        className={loaded ? className : (loadingClassName ?? className)}
        version={image?.editVersion}
        pending={asPendingPhotoEdit(image?.pendingEdit)}
        onOpen={onOpen}
        openLabel={name}
      />
    </span>
  );
}

/**
 * NEO-481 — the viewer on a pair's scans (or one loose photo), with the rows
 * the page already holds, so it follows a pending edit and a new version.
 */
function IntakeScanViewer({
  jobId,
  target,
  byIndex,
  side,
  onClose,
}: {
  jobId: string;
  target: Extract<PhotoViewerTarget, { kind: "scan" }>;
  byIndex: ReadonlyMap<number, IntakeImage>;
  side: PhotoSideName;
  onClose: () => void;
}) {
  const frontImage = byIndex.get(target.front);
  const backImage = target.back === undefined ? undefined : byIndex.get(target.back);
  const front = useMemo(() => ({ entryIndex: target.front, image: frontImage }), [target.front, frontImage]);
  const back = useMemo(
    () => (target.back === undefined ? undefined : { entryIndex: target.back, image: backImage }),
    [target.back, backImage],
  );
  return (
    <ScanPhotoViewer
      jobId={jobId}
      label={target.label}
      front={front}
      back={back}
      viewOnly={target.viewOnly}
      initialSide={side}
      onClose={onClose}
    />
  );
}

/** A saved line's photos when the store has no viewer source (a test's): look, no edits. */
function useViewOnlyLine(_copy: { id: string }, label: string, photos: CopyPhotos | undefined): PhotoSource {
  return viewOnlySource(label, { front: photos?.front?.imageUrl, back: photos?.back?.imageUrl }, LINE_VIEW_ONLY_LINE);
}

/**
 * NEO-481 — the viewer on a saved line's own photos (the collection's copy-photo
 * source). Opened before they are answered (`loading`), it shows the side
 * asked for as loading, with no tools yet; they come once the photos do.
 */
function LinePhotoViewer({
  copyId,
  label,
  photos,
  loading,
  side,
  onClose,
}: {
  copyId: string;
  label: string;
  photos: CopyPhotos | undefined;
  loading: boolean;
  side: PhotoSideName;
  onClose: () => void;
}) {
  const ext = useCopyPhotos();
  // A store either has a viewer source or it does not, for its whole life: the hook order never changes.
  const usePhotoSourceOf = ext?.usePhotoSource ?? useViewOnlyLine;
  const copy = useMemo(() => ({ id: copyId }), [copyId]);
  const answered = usePhotoSourceOf(copy, label, photos);
  const source = useMemo((): PhotoSource => {
    if (!loading) return answered;
    const waiting = { imageUrl: undefined, previewKey: copyPreviewKey(copyId, side) };
    return side === "front" ? { label, front: waiting } : { label, back: waiting };
  }, [loading, label, side, copyId, answered]);
  return <CardPhotoViewer source={source} initialSide={side} onClose={onClose} />;
}

/**
 * NEO-481 — a Saved tile's picture: the saved line's own photo once it is
 * there (with its edit in flight or failed), else the front scan. Either
 * opens the viewer on what it shows.
 */
function SavedPhoto({
  row,
  jobId,
  image,
  photos,
  photosLoading,
  onOpen,
}: {
  row: IntakeMatchRow;
  jobId: string;
  image: IntakeImage | undefined;
  photos: CopyPhotos | undefined;
  /** The line's photos aren't answered yet: the scan shows meanwhile, but a click opens the line's photos. */
  photosLoading: boolean;
  onOpen: (target: PhotoViewerTarget, opener: HTMLElement) => void;
}) {
  const card = cardLabel(row.card);
  const name = `Open saved photo of ${card}`;
  const side: PhotoSideName = photos?.front ? "front" : "back";
  const shown = photos?.[side];
  const target = savedPhotoTarget(row, shown ? true : photosLoading ? "loading" : false, ON_THE_WAY_REASON);
  if (shown && target.kind === "copy") {
    return (
      <button
        type="button"
        aria-label={name}
        {...photoOpenerProps(scanOpenerKey(row.frontIndex))}
        className="flex shrink-0 rounded focus-outline"
        onClick={(e) => onOpen({ ...target, side }, e.currentTarget)}
      >
        <CardPhoto
          src={shown.thumbUrl}
          alt={`${side === "front" ? "Front" : "Back"} of ${card}`}
          className="h-[4.5rem] w-auto rounded"
          pending={shown.pending}
          previewKey={copyPreviewKey(target.copyId, side)}
          chip={false}
        />
      </button>
    );
  }
  return (
    <ScanThumb
      jobId={jobId}
      entryIndex={row.frontIndex}
      image={image}
      name={name}
      alt={`Front of ${card}`}
      className="h-[4.5rem] w-auto rounded"
      onOpen={(opener) => onOpen(target, opener)}
    />
  );
}

/**
 * NEO-481 — where a saved line's photo edit stands, under its Saved tile's
 * words. The viewer holds Try again and Keep the old photo, so a failure here
 * says to open it.
 */
function LineEditLine({ photos }: { photos: CopyPhotos | undefined }) {
  const state = (["front", "back"] as const)
    .map((side) => ({ side, state: editStateOf({ pendingEdit: photos?.[side]?.pending }) }))
    .find((s) => s.state);
  if (!state?.state) return null;
  if (state.state.kind === "rendering") return <EditRenderingLine />;
  return (
    <span className="mt-0.5 flex items-start gap-1 text-notice-warn-ink">
      <RunGlyph kind="failed" tones={PHOTO_TONES} />
      <span>
        {state.state.line} {lineRetryLine(state.side)}
      </span>
    </span>
  );
}

/** NEO-481 — "Touching it up…" under a tile's words, for an edit in flight with no thumbnail chip to say it. */
function EditRenderingLine() {
  return (
    <span className="mt-0.5 flex items-start gap-1 text-ink-2">
      <RunGlyph kind="building" tones={PHOTO_TONES} />
      <span>{EDIT_RENDERING_LINE}</span>
    </span>
  );
}

/** Marks a scan thumbnail, so focus can land back on it. */
const THUMB_ATTR = "data-scan-thumb";

/**
 * NEO-481 — a scan's failed hand edit, under its tile's words: what went
 * wrong, with Try again (the same save again) and Keep the old photo (drop the
 * failed edit). The old photo stays up throughout; while an edit renders the
 * thumbnail says so itself, or, on a tile with no thumbnail (`noThumb`: a
 * loose photo auto crop couldn't read, cropped by hand), this line does.
 * Either press takes its buttons away, so focus that fell to the page lands
 * on the photo itself.
 */
function EditLine({
  jobId,
  image,
  label,
  noThumb = false,
}: {
  jobId: string;
  image: IntakeImage | undefined;
  label: string;
  noThumb?: boolean;
}) {
  const { notify } = usePageApi();
  const saveEdit = useAction(api.photoEdits.saveScanEdit);
  const dismiss = useAction(api.photoEdits.dismissPhotoEditFailure);
  const pressing = useRef(false);
  const [busy, setBusy] = useState(false);
  const edit = image;
  const state = editStateOf(edit);
  // While it renders, the thumbnail's own chip says so ("Touching it up…"); with no thumbnail, this line does.
  if (state?.kind === "rendering") return noThumb ? <EditRenderingLine /> : null;
  if (!state || !edit) return null;
  const pending = edit.pendingEdit;
  const press = (box: Element | null, write: () => Promise<unknown>) => {
    if (pressing.current) return;
    pressing.current = true;
    setBusy(true);
    write()
      .then(() =>
        requestAnimationFrame(() => {
          if (focusFell()) box?.querySelector<HTMLElement>(`[${THUMB_ATTR}="${edit.entryIndex}"] button`)?.focus();
        }),
      )
      .catch((e: unknown) => notify(writeErrorMessage(e)))
      .finally(() => {
        pressing.current = false;
        setBusy(false);
      });
  };
  const container = (el: HTMLElement) => el.closest("article, li, [role='dialog']");
  return (
    <>
      <span className="mt-0.5 flex items-start gap-1 text-notice-warn-ink">
        <RunGlyph kind="failed" tones={PHOTO_TONES} />
        <span>{state.line}</span>
      </span>
      <span className="flex flex-wrap gap-x-3">
        {pending && (
          <button
            type="button"
            className={PHOTO_ACTION}
            aria-label={`Try again: touch up ${label}`}
            aria-disabled={busy || undefined}
            onClick={(e) =>
              press(container(e.currentTarget), () =>
                saveEdit({
                  jobId,
                  entryIndex: edit.entryIndex,
                  edit: { turns: pending.turns, crop: pending.crop },
                  expectVersion: edit.editVersion ?? 0,
                }),
              )
            }
          >
            Try again
          </button>
        )}
        <button
          type="button"
          className={PHOTO_ACTION}
          aria-label={`${VIEWER_WORDS.keepOld}: ${label}`}
          aria-disabled={busy || undefined}
          onClick={(e) =>
            press(container(e.currentTarget), () =>
              dismiss({ ref: { kind: "scan", jobId, entryIndex: edit.entryIndex } }),
            )
          }
        >
          {VIEWER_WORDS.keepOld}
        </button>
      </span>
    </>
  );
}

/**
 * Past this many tiles a lane stops growing and scrolls in 36rem. Up to it the
 * list is plain flow content, as tall as its tiles make it, with no scroller and
 * no Tab stop.
 */
const LANE_SCROLL_AFTER = 6;

function Lane({
  label,
  count,
  review = false,
  headingId,
  action,
  footer,
  children,
}: {
  label: string;
  count: number;
  review?: boolean;
  /** The heading's id, for focus moves that name it (every lane heading takes programmatic focus). */
  headingId?: string;
  action?: ReactNode;
  /** Said after the last tile, outside the list. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  // Never the review lane: it grows, and its tiles take the keyboard themselves.
  // `focused`: a lane draining past the threshold must not pull the Tab stop from
  // under whoever is scrolling it, which would drop them to the top of the page.
  const scrolls = !review && (count > LANE_SCROLL_AFTER || focused);
  const list = <ul className="m-0 list-none space-y-2 p-0">{children}</ul>;
  return (
    <section
      {...{ [LANE_ATTR]: "" }}
      aria-label={`${label}, ${count}`}
      className={`flex min-h-[16rem] flex-col rounded-lg border p-2 ${review ? "border-notice-warn-rule bg-notice-warn-bg/40" : "border-rule bg-raised"}`}
    >
      <header className="mb-2 flex items-center justify-between gap-2 px-1">
        <h2
          id={review ? REVIEW_HEADING_ID : headingId}
          // Focusable in every lane: a photo's viewer falls back to its lane's heading.
          tabIndex={-1}
          className={`m-0 text-sm font-semibold text-ink ${RING}`}
        >
          {label}
        </h2>
        <span className="text-sm font-bold tabular-nums text-ink-2">{count}</span>
      </header>
      {action}
      {/* A scroller a keyboard can't focus can't be scrolled from the keyboard. Both
          branches are one div to React, so crossing the threshold never remounts a tile. */}
      {scrolls ? (
        <div
          role="group"
          aria-label={`${label} list`}
          tabIndex={0}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            // Blur bubbles from every tile; only leaving the lane counts.
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
          }}
          className="max-h-[36rem] overflow-y-auto rounded-sm focus-outline"
        >
          {list}
        </div>
      ) : (
        // No overflow of any kind: a scroll container here would need a Tab stop.
        <div>{list}</div>
      )}
      {footer}
    </section>
  );
}

function PhotoTile({
  image,
  label,
  onOpen,
}: {
  image: IntakeImage;
  /** The photo's name for its control (`photoLabels`). */
  label: string;
  /** NEO-481: open this browser's copy of it in the viewer (still reading, so view-only there). */
  onOpen: (url: string, opener: HTMLElement) => void;
}) {
  const failed = image.status === "failed";
  const local = useContext(LocalPhotos).get(image.originalName);
  return (
    <div className={`${TILE_ROW} border-rule`}>
      {local && (
        <button
          type="button"
          aria-label={`Open photo ${label}`}
          {...photoOpenerProps(scanOpenerKey(image.entryIndex))}
          onClick={(e) => onOpen(local, e.currentTarget)}
          className={`block shrink-0 cursor-zoom-in rounded ${RING}`}
        >
          <img src={local} alt="" className="h-[4.5rem] w-[3.25rem] rounded object-cover" />
        </button>
      )}
      <span className={TILE_WORDS}>
        <span className="block truncate font-medium text-ink-2" title={image.originalName}>
          {image.originalName}
        </span>
        <span className="block">
          {failed ? (
            <span className="text-neon-pink-text">Couldn&apos;t read this photo</span>
          ) : (
            <StageBadge stage={image.status === "awaiting_upload" ? "uploading" : "reading"} />
          )}
        </span>
      </span>
    </div>
  );
}

/** What was read off a loose photo, a line each: side, player, number. A missing one has no line. */
const readLines = (i: IntakeImage) =>
  [
    { text: i.side, tone: "text-ink-3" },
    { text: i.players?.join(", "), tone: "font-medium text-ink-2" },
    { text: i.cardNumber ? `#${i.cardNumber}` : undefined, tone: "text-ink-3" },
  ].filter((line) => line.text);

/**
 * The loose pile: read photos not in a pair yet. Pick two (the front first)
 * and pair them by hand; pairing usually finds them on its own.
 */
function LoosePile({
  jobId,
  loose,
  labels,
  onOpen,
  onSetAside,
  onPair,
  onRetry,
}: {
  jobId: string;
  loose: IntakeImage[];
  /** Each photo's name for its controls (`photoLabels`). */
  labels: ReadonlyMap<number, string>;
  /** NEO-481: open a photo in the viewer; a failed one is cropped by hand there. */
  onOpen: (image: IntakeImage, opener: HTMLElement) => void;
  /** NEO-446: take a photo out of the pile. Brought back from the Set aside list. */
  onSetAside: (image: IntakeImage) => void;
  onPair: (front: number, back: number) => void;
  /** NEO-411: send a failed photo through again; absent once the run is closed. */
  onRetry?: (image: IntakeImage) => void;
}) {
  const [chosen, setChosen] = useState<number[]>([]);
  const live = chosen.filter((n) => loose.some((i) => i.entryIndex === n));
  const toggle = (n: number) =>
    setChosen(live.includes(n) ? live.filter((x) => x !== n) : [...live, n].slice(-2));
  return (
    <>
      {loose.map((i) => {
        const read = i.status === "failed" ? [] : readLines(i);
        return (
          <li key={i.entryIndex} className="intake-arrive">
            {/* The photo opens the viewer; the words beside it pick it for pairing. */}
            <div
              className={`${TILE_ROW} ${PAIRING_TILE} ${live.includes(i.entryIndex) ? "border-neon-green-text" : "border-rule"}`}
            >
              {i.status !== "failed" && (
                <ScanThumb
                  jobId={jobId}
                  entryIndex={i.entryIndex}
                  image={i}
                  name={`Open photo ${labels.get(i.entryIndex) ?? i.originalName}`}
                  alt={labels.get(i.entryIndex) ?? i.originalName}
                  className={PAIRING_THUMB}
                  loadingClassName={PAIRING_THUMB_LOADING}
                  onOpen={(opener) => onOpen(i, opener)}
                />
              )}
              <button
                type="button"
                data-loose-photo={i.entryIndex}
                aria-pressed={live.includes(i.entryIndex)}
                // The stacked lines, comma-separated so they aren't run together, then the file name,
                // which tells photos apart by ear as the picture does by eye (WCAG 2.5.3: shown words first).
                aria-label={
                  read.length ? [...read.map((line) => line.text), labels.get(i.entryIndex) ?? i.originalName].join(", ") : undefined
                }
                aria-describedby={i.status === "failed" ? `loose-why-${i.entryIndex}` : undefined}
                onClick={() => toggle(i.entryIndex)}
                className={`${PAIRING_WORDS} relative min-h-11 self-stretch rounded-sm text-left sm:min-h-8 ${RING}`}
              >
                {i.status === "failed" ? (
                  // No picture to tell it by, so it says its file name.
                  <>
                    <span className="block truncate font-medium text-ink-2">{i.originalName}</span>
                    <span className="block text-ink-3" id={`loose-why-${i.entryIndex}`}>
                      {failedText(i, !!onRetry && canRetryPhoto(i))}
                    </span>
                  </>
                ) : read.length ? (
                  read.map((line) => (
                    <span key={line.tone + line.text} className={`block ${line.tone}`}>
                      {line.text}
                    </span>
                  ))
                ) : (
                  <>
                    <span className="block text-ink-2">Waiting for its other side</span>
                    <span className="sr-only">, {labels.get(i.entryIndex) ?? i.originalName}</span>
                  </>
                )}
              </button>
            </div>
            {/* A failed photo has no thumbnail to carry "Touching it up…" while its hand crop renders, so the line says it. */}
            <EditLine
              jobId={jobId}
              image={i}
              label={labels.get(i.entryIndex) ?? i.originalName}
              noThumb={i.status === "failed"}
            />
            <div className="mt-1 flex flex-wrap gap-2">
              {/* NEO-481: auto crop missed it; the collector can cut it out by hand (never one over the pixel ceiling). */}
              {i.status === "failed" && i.errorCode !== ENTRY_TOO_MANY_PIXELS && (
                <NeonButton
                  size="1"
                  variant="tertiary"
                  outline
                  className="min-h-11 sm:min-h-8"
                  aria-label={`Crop by hand: ${labels.get(i.entryIndex) ?? i.originalName}`}
                  aria-describedby={`loose-why-${i.entryIndex}`}
                  {...photoOpenerProps(scanOpenerKey(i.entryIndex))}
                  onClick={(e) => onOpen(i, e.currentTarget)}
                >
                  Crop by hand
                </NeonButton>
              )}
              {/* Not while a hand crop renders: a read started now would race it. */}
              {onRetry && canRetryPhoto(i) && editStateOf(i)?.kind !== "rendering" && (
                <NeonButton
                  size="1"
                  variant="secondary"
                  outline
                  className="min-h-11 sm:min-h-8"
                  aria-label={`Try again: ${labels.get(i.entryIndex) ?? i.originalName}`}
                  aria-describedby={`loose-why-${i.entryIndex}`}
                  onClick={() => onRetry(i)}
                >
                  Try again
                </NeonButton>
              )}
              <NeonButton
                size="1"
                variant="negative"
                outline
                className="min-h-11 sm:min-h-8"
                aria-label={`Set aside ${labels.get(i.entryIndex) ?? i.originalName}`}
                aria-describedby={i.status === "failed" ? `loose-why-${i.entryIndex}` : undefined}
                onClick={() => onSetAside(i)}
              >
                Set aside
              </NeonButton>
            </div>
          </li>
        );
      })}
      {loose.length > 1 && (
        <li className="list-none">
          <NeonButton
            size="1"
            variant="secondary"
            outline
            aria-disabled={live.length !== 2 || undefined}
            // Wraps inside its border where the lane is narrowest (about 768-800px).
            className="h-auto min-h-11 max-w-full whitespace-normal py-1 sm:min-h-8"
            onClick={() => {
              if (live.length !== 2) return;
              onPair(live[0], live[1]);
              setChosen([]);
            }}
          >
            {live.length === 2 ? "Pair Images" : live.length === 1 ? "Select Partner" : "Select 2 to Pair"}
          </NeonButton>
        </li>
      )}
    </>
  );
}

/**
 * The band, as a pill. A single checklist's says how sure it is; a wide pick's
 * (NEO-939) doesn't, and neither does a wide verdict kept into one checklist.
 */
function RowBand({ row, wide }: { row: IntakeMatchRow; wide: boolean }) {
  return (
    <BandBadge band={bandOfRow(row)} percent={wide || row.versionBand ? undefined : row.confidence} byUser={row.byUser} className="inline-block max-w-full" />
  );
}

function edge(row: IntakeMatchRow, selected: boolean): string {
  if (selected) return "border-neon-green-text";
  if (row.byUser) return "border-rule";
  const band = bandOfRow(row);
  if (band === "likelyBase") return "border-notice-info-rule";
  return band === "none" ? "border-neon-pink-text" : band === "check" ? "border-notice-warn-rule" : "border-rule";
}

function readLine(read: PairRead): string {
  const parts = [read.number ? `#${read.number}` : null, read.players.join(", ") || null].filter(Boolean);
  return parts.length ? `Read: ${parts.join(" · ")}` : "Nothing read yet";
}

/**
 * A card waiting for you. Its first line is the scans beside the title;
 * its second starts with Save, so the top card's Save stays in one spot and
 * the next card slides up under the pointer.
 */
function ReviewTile({
  row,
  scans,
  bandRow,
  bandRead,
  jobId,
  byIndex,
  onOpenPhoto,
  price,
  salesSeen,
  read,
  selected,
  actions,
  canSave,
  onOpen,
  onSaved,
  onSplit,
  onAnswered,
  onCheckGone,
  runId,
  wide,
  name,
  which,
  serials,
  group,
}: {
  row: IntakeMatchRow;
  /** NEO-1073 — every scan of the card here. */
  scans: IntakeMatchRow[];
  /** NEO-1073 — the scan whose band and reason show (the least sure), and what was read off it. */
  bandRow: IntakeMatchRow;
  bandRead: PairRead;
  jobId: string;
  byIndex: Map<number, IntakeImage>;
  onOpenPhoto: (scan: IntakeMatchRow, side: "front" | "back", opener: HTMLElement) => void;
  /** NEO-481: the card's own price, on a box run only. */
  price: TilePrice | undefined;
  /** NEO-1098: what recent sales say about the card; `undefined`: nothing to show. */
  salesSeen: CardPrices | undefined;
  read: PairRead;
  selected: boolean;
  actions: RowActions;
  canSave: boolean;
  onOpen: () => void;
  onSaved: () => void;
  /** NEO-1073: present only while saving this tile would put scans together. */
  onSplit: (() => void) | undefined;
  onAnswered: (movesOn: boolean, toCount?: boolean) => void;
  /** NEO-939: a focused Try again or Look in all went. */
  onCheckGone: () => void;
  runId: Id<"intakeRuns">;
  /** NEO-939: the run's pick reaches wider than one checklist. */
  wide: boolean;
  /** The card's name on its controls, told apart from any other waiting tile that reads the same. */
  name: string;
  /** NEO-1073: ", card 2 of 2" where several tiles are this card; "" otherwise. */
  which: string;
  serials: Serials;
  /** NEO-939: the question this tile's group shares, on its first card. */
  group: ReactNode;
}) {
  const label = name;
  const band = bandOfRow(bandRow);
  const why = rowReason(bandRow, bandRead, wide);
  const reasonId = useId();
  const titleId = useId();
  /** NEO-1098: the serial field has the keyboard, so it stays however its card reads meanwhile. */
  const [serialHeld, setSerialHeld] = useState(false);
  const serialShown =
    serialHeld || asksForSerial(row) || serials.shown(row) !== "" || serials.refused(row.pairId) !== undefined;
  return (
    <article aria-label={label} className={`@container rounded-md border-2 bg-surface p-2 ${edge(bandRow, selected)}`}>
      <div className="flex flex-wrap gap-2">
        {/* NEO-1073: every scan of the card, its front and back kept together. */}
        <div className="flex max-w-full shrink-0 flex-wrap gap-2">
          {scans.map((scan, n) => {
            const of = scanName(n, scans.length);
            return (
              // Two sideways cards can be wider than the lane; the back then goes under the front.
              <div key={scan.pairId} className="flex max-w-full flex-wrap gap-1">
                <ScanThumb
                  jobId={jobId}
                  entryIndex={scan.frontIndex}
                  image={byIndex.get(scan.frontIndex)}
                  name={`Open front of ${label}${of}`}
                  alt={`Front of ${label}${of}`}
                  className="h-24 w-auto rounded md:h-[7.5rem]"
                  onOpen={(opener) => onOpenPhoto(scan, "front", opener)}
                />
                <ScanThumb
                  jobId={jobId}
                  entryIndex={scan.backIndex}
                  image={byIndex.get(scan.backIndex)}
                  name={`Open back of ${label}${of}`}
                  alt={`Back of ${label}${of}`}
                  className="h-24 w-auto rounded md:h-[7.5rem]"
                  onOpen={(opener) => onOpenPhoto(scan, "back", opener)}
                />
              </div>
            );
          })}
        </div>
        {/* Under the scans when the lane is too narrow for both (tablets and small laptops). */}
        <div className="min-w-0 flex-1 basis-[7rem] space-y-1">
          {/* NEO-1087: the copy button sits on the title's line and outside the
              title, which describes Count. `contents` lets a refused copy's
              instruction take a line of its own under them. */}
          <div className="flex flex-wrap items-start gap-x-1">
            <p id={titleId} className="m-0 min-w-0 max-w-[calc(100%-1.75rem)] wrap-anywhere text-sm font-semibold text-ink">
              {cardLabel(row.card)}
              {/* NEO-1073: what Count and Different Cards are described by. */}
              {which && <span className="sr-only">{which}</span>}
            </p>
            {row.card && row.compsLine && (
              <CopyButton
                // A card picked again starts over: no check mark left from the last one.
                key={row.card._id}
                variant="icon"
                tone="blue"
                // `relative`: over the eBay link's taller tap area where the link wraps under it.
                className="contents! [&>button]:relative [&>button]:-my-0.5 [&>[role=status]]:wrap-anywhere"
                value={row.compsLine}
                copyLabel={`Copy ${label}`}
                copiedMessage="Copied"
                failedMessage={`Copy failed — select and copy: ${row.compsLine}`}
              />
            )}
            {row.card && row.soldSearchUrl && <EbaySoldLink href={row.soldSearchUrl} card={label} className="sm:-my-0.5" />}
          </div>
          <TwinLine which={which} />
          {wide && row.cardTitle && <p className="m-0 text-xs text-ink-2 wrap-anywhere">{row.cardTitle}</p>}
          <RowBand row={bandRow} wide={wide} />
          <p className="m-0 text-xs text-ink-3">{readLine(bandRead)}</p>
          {!bandRow.byUser && band !== "matched" && why && <p className="m-0 text-xs text-ink-3">{why}</p>}
          <div className="text-xs empty:hidden">
            {scans.map((scan, n) => (
              <Fragment key={scan.pairId}>
                <EditLine jobId={jobId} image={byIndex.get(scan.frontIndex)} label={`the front of ${label}${scanName(n, scans.length)}`} />
                <EditLine jobId={jobId} image={byIndex.get(scan.backIndex)} label={`the back of ${label}${scanName(n, scans.length)}`} />
              </Fragment>
            ))}
          </div>
          {!canSave && (
            <p id={reasonId} className="sr-only">
              {whyNotSave(row)}
            </p>
          )}
        </div>
      </div>
      {group && <div className="mt-2">{group}</div>}
      <Prompts row={row} shown={bandRow} wide={wide} actions={actions} onAnswered={onAnswered} />
      {wide && !bandRow.byUser && band === "check" && (
        <div className="mt-2 empty:hidden">
          {/* NEO-1073: a later scan checked again leaves; the card stays here. */}
          <CheckActions runId={runId} row={bandRow} label={label} onQueued={() => onAnswered(bandRow.pairId === row.pairId)} onGone={onCheckGone} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <NeonButton
          size="1"
          variant="primary"
          // aria-disabled keeps it reachable, so its reason can be heard.
          aria-disabled={!canSave}
          aria-describedby={!canSave ? reasonId : undefined}
          aria-keyshortcuts="y"
          aria-label={`Save ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            if (actions.save(row) && canSave) onSaved();
          }}
        >
          Save
        </NeonButton>
        <NeonButton size="1" variant="secondary" outline aria-keyshortcuts="o" onClick={onOpen} aria-label={`Review ${label}`}>
          Review
        </NeonButton>
        <CountField
          compact
          row={row}
          actions={actions}
          disabled={!canSave}
          held={serials.shown(row).trim() !== ""}
          onEnter={onSaved}
          describedBy={row.cardPending ? `${titleId} ${reasonId}` : titleId}
        />
        {/* A box run's own price, on the same line when it fits and as one piece below when it doesn't
            (NEO-1098): the binder's copy takes no price; copies left for the box do (NEO-974). */}
        {price && (
          <PriceInput
            tile
            owner={row.pairId}
            cardLabel={label}
            cents={price.shown(row)}
            disabled={!row.cardId}
            shortcuts={{ runCents: price.run(row) }}
            seen={salesSeen}
            onCommit={(text) => price.keep(row, text)}
            onEnter={(text) => {
              if (price.enter(row, text)) onSaved();
            }}
          />
        )}
        {/* After the price: a second scan arriving doesn't push the field to another line mid-type. */}
        {onSplit && <SplitButton size="1" describedBy={titleId} onSplit={onSplit} />}
      </div>
      {/* Under Save, so the top card's Save stays put when the answer lands. */}
      <FitsRow
        label={label}
        fits={actions.fitsOf(row)}
        pending={actions.fitsPending(row)}
        canSave={canSave}
        reasonId={!canSave ? reasonId : undefined}
        buttonClassName="max-sm:min-h-11"
        onFile={(binder) => {
          if (actions.fileIn(row, binder) && canSave) onSaved();
        }}
      />
      {/* NEO-1098: asked only of a card that has a serial to give; typed or refused text is never
          hidden. The review panel always asks. */}
      {serialShown ? (
        <div
          className="mt-2 flex flex-wrap items-center gap-2"
          onFocus={() => setSerialHeld(true)}
          onBlur={(e) => {
            // The window losing focus blurs the field with the keyboard still in it.
            if (e.target !== document.activeElement) setSerialHeld(false);
          }}
        >
          <SerialField
            row={row}
            label={label}
            serials={serials}
            reading={!wide && row.checkState === "pending"}
            onEnter={() => {
              if (actions.save(row) && canSave) onSaved();
            }}
          />
        </div>
      ) : (
        // In the field's place while the scan may still give one; a wide pick's checks say their own progress.
        !wide && row.checkState === "pending" && <p className="mx-0 mb-0 mt-2 text-xs text-ink-3">{SERIAL_READING_LINE}</p>
      )}
    </article>
  );
}

/** NEO-1098 — a tile with no serial field while its card is still being checked. */
export const SERIAL_READING_LINE = "Still reading the serial number.";

/** NEO-925 — the Fits row while its answer is on its way. */
export const FITS_CHECKING_LINE = "Checking your binders…";

/**
 * NEO-925 — one button per smart binder the card fits: "Fits: <binder>",
 * a tap files one copy there; any others go in the run's home (NEO-974). Every binder is
 * shown (Jason, 2026-12-21: "show them all"), wrapping, never clipped. A
 * card that fits a binder only as a cameo wears the Cameo tag; a screen
 * reader hears it as the button's description. They follow Save: held
 * (aria-disabled, its reason heard) while the card can't be saved.
 */
function FitsRow({
  label,
  fits,
  pending,
  canSave,
  reasonId,
  onFile,
  className = "mt-2",
  buttonClassName,
}: {
  label: string;
  fits: SuggestedBinder[] | undefined;
  /** The answer is on its way: a quiet line holds the row's place until it lands. */
  pending: boolean;
  canSave: boolean;
  /** Why the card can't be saved yet, when it can't. */
  reasonId?: string;
  onFile: (binder: SuggestedBinder) => void;
  className?: string;
  /** Extra size classes for each button (the phone touch target). */
  buttonClassName?: string;
}) {
  // Not a live region: with many tiles it would be read out once per card.
  // It is plain text in the tile, so a screen reader meets it in place.
  if (!fits && pending) return <p className={`mx-0 mb-0 min-h-6 text-xs text-ink-3 max-sm:min-h-11 ${className}`}>{FITS_CHECKING_LINE}</p>;
  if (!fits || fits.length === 0) return null;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {fits.map((binder) => (
        <FitsButton
          key={binder.id}
          label={label}
          binder={binder}
          canSave={canSave}
          reasonId={reasonId}
          onFile={onFile}
          className={buttonClassName}
        />
      ))}
    </div>
  );
}

function FitsButton({
  label,
  binder,
  canSave,
  reasonId,
  onFile,
  className,
}: {
  label: string;
  binder: SuggestedBinder;
  canSave: boolean;
  reasonId?: string;
  onFile: (binder: SuggestedBinder) => void;
  className?: string;
}) {
  const cameoId = useId();
  const describedBy = [binder.secondary ? cameoId : null, reasonId ?? null].filter(Boolean).join(" ");
  return (
    <NeonButton
      size="1"
      variant="tertiary"
      outline
      aria-disabled={!canSave}
      aria-describedby={describedBy || undefined}
      aria-label={`Fits: ${binder.name}, file ${label} here`}
      className={`h-auto min-h-6 max-w-full py-1 text-left wrap-anywhere${className ? ` ${className}` : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onFile(binder);
      }}
    >
      Fits: {binder.name}
      {binder.secondary && (
        <span id={cameoId} className="inline-flex">
          <CameoTag names={[]} />
        </span>
      )}
    </NeonButton>
  );
}

/** NEO-1073 — which of a tile's scans a control shows (", scan 2 of 3"); nothing for a tile of one. */
function scanName(index: number, of: number): string {
  return of > 1 ? `, scan ${index + 1} of ${of}` : "";
}

/**
 * NEO-1073 — keeps the scans of a tile apart. A press must not take focus from
 * the count being typed, and nothing saves that number.
 */
function SplitButton({
  size,
  describedBy,
  onSplit,
}: {
  size?: "1";
  /** The id of the card's title, so the button is heard with its card. */
  describedBy: string;
  onSplit: () => void;
}) {
  return (
    <NeonButton
      size={size}
      variant="secondary"
      outline
      className={size ? "max-sm:min-h-11" : "max-sm:min-h-11 sm:min-h-8"}
      aria-describedby={describedBy}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSplit}
    >
      Different Cards
    </NeonButton>
  );
}

/** The questions only the collector can answer, with one-click answers. */
function Prompts({
  row,
  shown,
  wide,
  actions,
  onAnswered,
}: {
  row: IntakeMatchRow;
  /** NEO-1073 — the tile's least sure scan: its candidates and variations are the ones asked about. */
  shown: IntakeMatchRow;
  wide: boolean;
  actions: RowActions;
  /** The answer's button is gone; where focus goes: `movesOn` when the card leaves the lane, `toCount` to its Count. */
  onAnswered: (movesOn: boolean, toCount?: boolean) => void;
}) {
  const answer = (act: () => void, movesOn = false, toCount?: boolean) => {
    act();
    onAnswered(movesOn, toCount);
  };
  const parts: ReactNode[] = [];
  if (row.tile?.asksRepeat) {
    parts.push(
      <Prompt key="repeat" text="This card is already in this run. Is it a second copy, or the same card scanned twice?">
        <NeonButton size="1" variant="secondary" onClick={() => answer(() => actions.split(row), false, true)}>
          Second copy
        </NeonButton>
        <NeonButton size="1" variant="negative" outline onClick={() => answer(() => actions.aside(row, true), true)}>
          Same card, set it aside
        </NeonButton>
      </Prompt>,
    );
  }
  const others = shown.candidates.filter((c) => c._id !== row.cardId);
  // NEO-939: a wide pick's candidates can be one card in several sets, and their names don't say which.
  // Buttons that read alike are no choice: the version picker (which names the sets) asks instead.
  const named = [...(row.card ? [row.card] : []), ...others];
  const readsAlike = wide && new Set(named.map(cardLabel)).size < named.length;
  if (!shown.byUser && others.length > 0 && !readsAlike) {
    parts.push(
      <Prompt key="cands" text={row.cardId ? "Or is it:" : "Which card is it?"}>
        {others.map((c) => (
          <NeonButton key={c._id} size="1" variant="secondary" outline onClick={() => answer(() => actions.pick(row, c._id))}>
            {cardLabel(c)}
          </NeonButton>
        ))}
      </Prompt>,
    );
  }
  if (shown.variations.length > 0) {
    parts.push(
      <Prompt key="vars" text="This card has other pictures (variations). Is it one of these?">
        {[row.card, ...shown.variations]
          .filter((c): c is NonNullable<typeof c> => !!c && c._id !== row.cardId)
          .map((c) => (
            <NeonButton key={c._id} size="1" variant="secondary" outline onClick={() => answer(() => actions.pick(row, c._id))}>
              {c.variation ?? "The regular picture"}
            </NeonButton>
          ))}
      </Prompt>,
    );
  }
  return parts.length ? <div className="mt-2 space-y-2">{parts}</div> : null;
}

/**
 * "Had 3 → 4": the count already in this home and the line's count once
 * saved. Enter saves at the number shown and moves on. Only digits type: any
 * other key is a shortcut for this card.
 */
function CountField({
  row,
  actions,
  disabled,
  held,
  onEnter,
  describedBy,
  compact = false,
}: {
  row: IntakeMatchRow;
  actions: RowActions;
  disabled: boolean;
  /** NEO-939: the card has a serial number, so it is one copy. */
  held: boolean;
  onEnter?: () => void;
  /** The id of the card's title, so the field is heard with the card it counts. */
  describedBy?: string;
  /** NEO-1098: a tile's: "×" for the word, and a narrow box. The field keeps its name. */
  compact?: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const grown = useRef<HTMLSpanElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  // NEO-1073: "Different Cards" makes the typed number another tile's: it goes.
  const drops = actions.drops(row);
  const [seenDrops, setSeenDrops] = useState(drops);
  if (seenDrops !== drops) {
    setSeenDrops(drops);
    setDraft(null);
  }
  const typed = actions.typedCount(row);
  const count = held ? row.haveHere + 1 : (typed ?? proposedCount(row));
  const shown = held ? String(count) : (draft ?? String(count));
  /**
   * NEO-1073 — a tile's count grows as the same card is scanned again. With
   * nothing typed, the new number is selected (or typing 3 over 2 would read
   * 23) and said.
   */
  const drawn = useRef(count);
  useLayoutEffect(() => {
    if (drawn.current === count) return;
    drawn.current = count;
    if (draft !== null || typed !== undefined || document.activeElement !== field.current) return;
    field.current?.select();
    if (grown.current) grown.current.textContent = `Count is now ${count}.`;
  }, [count, draft, typed]);
  /** NEO-939: the card is still loading. Held with aria-disabled, as Save is, so focus stays. */
  const pending = !!row.cardPending;
  const times = compact && !(row.haveHere > 0);
  return (
    <div className={`flex items-center text-sm ${compact ? "gap-1" : "gap-2"}`}>
      <label htmlFor={id} aria-hidden={times || undefined} className="whitespace-nowrap text-ink-3">
        {row.haveHere > 0 ? `Had ${row.haveHere} →` : times ? "×" : "Count"}
      </label>
      <Input
        bare
        ref={field}
        id={id}
        {...{ [QTY_ATTR]: row.pairId }}
        aria-label={times ? "Count" : undefined}
        inputMode="numeric"
        value={shown}
        disabled={disabled && !pending}
        readOnly={held || pending}
        aria-disabled={pending || undefined}
        onChange={(e) => {
          if (draft === null) actions.holdScans(row);
          setDraft(e.target.value.replace(/\D/g, ""));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            // Said why, and the keyboard stays on this card.
            if (pending) return void actions.save(row);
            const n = Number.parseInt(shown, 10);
            let went = true;
            if (held) {
              went = actions.save(row);
            } else if (Number.isFinite(n)) {
              // NEO-1073: only a number that was typed is kept; the default follows the scans.
              if (draft !== null) actions.setCount(row, n);
              went = actions.save(row, n);
            } else {
              actions.releaseScans(row);
            }
            setDraft(null);
            // A card waiting for a price keeps it: focus went to the card's Price field.
            if (went) onEnter?.();
          } else if (e.key === "Escape") {
            // Undo the typing only; inside the drawer this must not close it too.
            if (draft !== null) {
              e.stopPropagation();
              actions.releaseScans(row);
            }
            setDraft(null);
          } else if (e.key.length === 1 && !/\d/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
          }
        }}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => {
          if (grown.current) grown.current.textContent = "";
          if (draft === null) return;
          const n = Number.parseInt(draft, 10);
          if (Number.isFinite(n)) actions.setCount(row, n);
          else actions.releaseScans(row);
          setDraft(null);
        }}
        className={`${compact ? COMPACT_QTY_BOX : "w-14 px-2 text-right"} rounded-md border border-field-rule bg-field py-1 tabular-nums max-sm:min-h-11 sm:min-h-8 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${held ? "border-dashed text-ink-2" : "text-ink"} ${RING}`}
        aria-describedby={[describedBy, `${id}-hint`, held ? `${id}-one` : null].filter(Boolean).join(" ")}
        aria-keyshortcuts="Enter"
      />
      <span id={`${id}-hint`} className="sr-only">
        Enter saves and moves to the next card.
      </span>
      <span ref={grown} aria-live="polite" className="sr-only" />
      {held && (
        <span id={`${id}-one`} className="sr-only">
          A card with a serial number is one copy.
        </span>
      )}
    </div>
  );
}

/** Search the run's variant and pick the card by hand. */
function CardSearch({ row, run, actions, onDone }: { row: IntakeMatchRow; run: RunSummary; actions: RowActions; onDone: () => void }) {
  const id = useId();
  const wide = !!run.scope && !run.variantId;
  const [q, setQ] = useState("");
  const hits = useQuery(api.intakeRuns.searchIntakeCards, { runId: run._id, q });
  const [active, setActive] = useState(0);
  // A wide pick's hits also carry the checklist each card is on.
  const list: (CardSummary & { title?: string })[] = hits ?? [];
  const results = useResultsInView(list.length, active);
  const choose = (cardId: Id<"cardChecklist">) => {
    actions.pick(row, cardId);
    onDone();
  };
  return (
    <div ref={results} data-clears-foot className="space-y-2">
      <label htmlFor={id} className="block text-xs font-semibold text-ink-2">
        Find the card in {runSetName(run) ?? "this set"}
      </label>
      <Input
        bare
        id={id}
        role="combobox"
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-activedescendant={list[active] ? `${id}-${list[active]._id}` : undefined}
        autoFocus
        value={q}
        placeholder="Number or player"
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(list.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && list[active]) {
            e.preventDefault();
            choose(list[active]._id);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onDone();
          }
        }}
        className={`w-full rounded-md border border-field-rule bg-field px-2 py-1.5 text-sm text-ink ${RING}`}
      />
      <ul id={`${id}-list`} role="listbox" aria-label="Cards" className="m-0 max-h-56 list-none space-y-0.5 overflow-auto p-0">
        {list.map((c, n) => (
          <li
            key={c._id}
            id={`${id}-${c._id}`}
            role="option"
            aria-selected={n === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(c._id)}
            className={`cursor-pointer rounded-md px-2 py-1 text-sm ${n === active ? "bg-pick-blue text-pick-blue-ink" : "text-ink-2 hover:bg-list-hover"}`}
          >
            {cardLabel(c)}
            {/* NEO-939: a wide pick searches across sets, so each hit says which checklist it is on. */}
            {c.title && <span className="block text-xs wrap-anywhere">{c.title}</span>}
          </li>
        ))}
        {/* A wide pick lists nothing until something is typed. */}
        {hits !== undefined && list.length === 0 && (!wide || q.trim() !== "") && (
          <li className="px-2 py-1 text-sm text-ink-3">{wide ? "No card matches that." : "Nothing in this set matches."}</li>
        )}
      </ul>
    </div>
  );
}

function Drawer({
  row,
  run,
  scans,
  bandRow,
  byIndex,
  onOpenPhoto,
  onSplit,
  onTakeOut,
  onSecondCopy,
  price,
  salesSeen,
  ask,
  read,
  actions,
  canSave,
  onClose,
  onMoveOn,
  wide,
  name,
  serials,
}: {
  row: IntakeMatchRow;
  run: RunSummary;
  /** NEO-1073 — every scan of the card here. */
  scans: IntakeMatchRow[];
  /** NEO-1073 — the scan whose band and reason show; `read` is what was read off it. */
  bandRow: IntakeMatchRow;
  byIndex: Map<number, IntakeImage>;
  onOpenPhoto: (scan: IntakeMatchRow, side: "front" | "back", opener: HTMLElement) => void;
  onSplit: (() => void) | undefined;
  /** NEO-1073 — unpair one scan of several. */
  onTakeOut: (scan: IntakeMatchRow) => void;
  /** NEO-1073 — "Second copy" answered: focus goes to the Count. */
  onSecondCopy: () => void;
  /** NEO-481: the card's own price, on a box run only. */
  price: TilePrice | undefined;
  /** NEO-1098: what recent sales say about the card, as the tile has it. */
  salesSeen: CardPrices | undefined;
  /** NEO-844: this card's save was refused for its checklist's common price; the note that sets it. */
  ask: ReactNode;
  read: PairRead;
  actions: RowActions;
  canSave: boolean;
  onClose: () => void;
  /** Do something that takes the card off the lane, close, and land on the next card. */
  onMoveOn: (act: () => void) => void;
  wide: boolean;
  name: string | undefined;
  serials: Serials;
}) {
  const [searching, setSearching] = useState(false);
  const pendingId = useId();
  const foot = usePinnedFoot();
  /** NEO-939: Count and Save are heard with why, as the tile's are, while the card loads. */
  const pendingDescribedBy = !canSave && row.cardPending ? pendingId : undefined;
  const band = bandOfRow(bandRow);
  const why = rowReason(bandRow, read, wide);
  const checking = wide && !bandRow.byUser && band === "check";
  const label = name ?? tileLabel(row, read);
  const several = scans.length > 1;
  // NEO-1073: the matcher answers again for every scan, so any picked one offers it.
  const picked = scans.some((scan) => scan.byUser);
  // A control that took focus with it (a prompt answer, the search): focus goes back to the title.
  const toTitle = () => requestAnimationFrame(() => document.getElementById(DRAWER_TITLE_ID)?.focus());
  const tool = `min-h-11 rounded-md border border-rule bg-button-neutral px-2 py-1 text-xs text-ink-2 hover:bg-button-neutral-hover sm:min-h-8 ${RING}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-rule-strong px-5 py-3">
        <h2 id={DRAWER_TITLE_ID} tabIndex={-1} className="m-0 min-w-0 wrap-anywhere text-xl font-bold text-ink">
          {cardLabel(row.card)}
        </h2>
        <NeonButton size="1" variant="secondary" outline onClick={onClose}>
          Close
        </NeonButton>
      </div>
      {/* Only this part scrolls, so Close is always in reach (as the card drawer does). */}
      <div className="@container relative min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        {wide && row.cardTitle && <p className="m-0 text-sm text-ink-2 wrap-anywhere">{row.cardTitle}</p>}
        <RowBand row={bandRow} wide={wide} />
        <p className="m-0 text-sm text-ink-2">{readLine(read)}</p>
        {why && <p className="m-0 text-sm text-ink-3">{why}</p>}
        {scans.map((scan, n) => {
          const of = scanName(n, scans.length);
          const front = byIndex.get(scan.frontIndex);
          const back = byIndex.get(scan.backIndex);
          return (
            <div key={scan.pairId} className="space-y-2">
              <div className="@container flex gap-3">
                <ScanThumb
                  jobId={run.jobId}
                  entryIndex={scan.frontIndex}
                  image={front}
                  name={`Open front of ${cardLabel(row.card)}${of}`}
                  alt={`Front of ${cardLabel(row.card)}${of}`}
                  className={DRAWER_THUMB}
                  loadingClassName={DRAWER_THUMB_LOADING}
                  onOpen={(opener) => onOpenPhoto(scan, "front", opener)}
                />
                <ScanThumb
                  jobId={run.jobId}
                  entryIndex={scan.backIndex}
                  image={back}
                  name={`Open back of ${cardLabel(row.card)}${of}`}
                  alt={`Back of ${cardLabel(row.card)}${of}`}
                  className={DRAWER_THUMB}
                  loadingClassName={DRAWER_THUMB_LOADING}
                  onOpen={(opener) => onOpenPhoto(scan, "back", opener)}
                />
              </div>
              <div className="text-sm empty:hidden">
                <EditLine jobId={run.jobId} image={front} label={`the front of ${cardLabel(row.card)}${of}`} />
                <EditLine jobId={run.jobId} image={back} label={`the back of ${cardLabel(row.card)}${of}`} />
              </div>
              {/* NEO-1073: swap and unpair act on one scan, so each scan has its own. */}
              {several && (
                <div role="group" aria-label={`Fix scan ${n + 1} of ${scans.length}`} className="flex flex-wrap gap-1.5">
                  <button type="button" className={tool} aria-label={`Swap sides${of}`} onClick={() => actions.swap(scan)}>
                    Swap sides
                  </button>
                  <button
                    type="button"
                    className={tool}
                    aria-label={`Unpair${of}`}
                    onClick={() => {
                      onTakeOut(scan);
                      toTitle();
                    }}
                  >
                    Unpair
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <Prompts
          row={row}
          shown={bandRow}
          wide={wide}
          actions={actions}
          onAnswered={(movesOn, toCount) => (movesOn ? onMoveOn(() => {}) : toCount ? onSecondCopy() : toTitle())}
        />
        {checking && (
          <CheckActions
            runId={run._id}
            row={bandRow}
            label={label}
            onQueued={() => (bandRow.pairId === row.pairId ? onMoveOn(() => {}) : toTitle())}
            onGone={toTitle}
          />
        )}
        {/* NEO-939: every waiting card of a wide pick, so a wrong one can be put right.
            A card nothing was found for has no versions to offer. */}
        {wide && bandRow.versionReason !== "notFound" && bandRow.versionReason !== "lookupFailed" && (
          <DrawerVersions
            key={bandRow.pairId}
            runId={run._id}
            row={bandRow}
            checking={checking}
            onPickCard={(cardId) => {
              actions.pick(row, cardId);
              toTitle();
            }}
          />
        )}
        {searching ? (
          <CardSearch
            row={row}
            run={run}
            actions={actions}
            onDone={() => {
              setSearching(false);
              toTitle();
            }}
          />
        ) : (
          <button type="button" onClick={() => setSearching(true)} className={`text-sm text-neon-blue-text underline ${RING}`}>
            Wrong card? Find it
          </button>
        )}
        <div role="group" aria-label={several ? "Fix this card" : "Fix this scan"} className="flex flex-wrap gap-1.5">
          {!several && (
            <>
              <button type="button" className={tool} aria-keyshortcuts="s" onClick={() => actions.swap(row)}>
                <kbd className="mr-1 font-mono">s</kbd>Swap sides
              </button>
              <button type="button" className={tool} aria-keyshortcuts="u" onClick={() => onMoveOn(() => actions.unpair(row))}>
                <kbd className="mr-1 font-mono">u</kbd>Unpair
              </button>
            </>
          )}
          {picked && (
            <button
              type="button"
              className={tool}
              onClick={() => {
                actions.pick(row, null);
                toTitle();
              }}
            >
              Let the matcher pick again
            </button>
          )}
          <NeonButton size="1" variant="negative" outline aria-keyshortcuts="d" className="min-h-11 sm:min-h-8" onClick={() => onMoveOn(() => actions.aside(row, true))}>
            <kbd className="mr-1 font-mono">d</kbd>Set aside
          </NeonButton>
        </div>
        {/* Top-aligned: a seen price's caption hangs below the line Count, Price and the buttons share. */}
        <div ref={foot} className={`flex flex-wrap items-start gap-3 ${PINNED_FOOT}`}>
          <CountField
            row={row}
            actions={actions}
            disabled={!canSave}
            held={serials.shown(row).trim() !== ""}
            onEnter={() => onMoveOn(() => {})}
            describedBy={pendingDescribedBy}
          />
          {price && (
            <PriceInput
              owner={row.pairId}
              cardLabel={cardLabel(row.card)}
              cents={price.shown(row)}
              disabled={!row.cardId}
              shortcuts={{ runCents: price.run(row) }}
              seen={salesSeen}
              onCommit={(text) => price.keep(row, text)}
              onEnter={(text) => {
                if (price.enter(row, text)) onMoveOn(() => {});
              }}
            />
          )}
          <SerialField
            row={row}
            label={cardLabel(row.card)}
            serials={serials}
            reading={!wide && row.checkState === "pending"}
            onEnter={() => {
              if (!canSave) return void actions.save(row);
              if (actions.save(row)) onMoveOn(() => {});
            }}
          />
          <NeonButton
            variant="primary"
            className="max-sm:min-h-11 sm:min-h-8"
            aria-disabled={!canSave}
            aria-describedby={pendingDescribedBy}
            onClick={() => {
              if (!canSave) return void actions.save(row);
              if (actions.save(row)) onMoveOn(() => {});
            }}
          >
            Save this card
          </NeonButton>
          {onSplit && <SplitButton describedBy={DRAWER_TITLE_ID} onSplit={onSplit} />}
          {pendingDescribedBy && (
            <span id={pendingId} className="sr-only">
              {whyNotSave(row)}
            </span>
          )}
          {/* NEO-1098: the drawer is modal, so it says it itself, whatever the page behind says. */}
          {price && seenPrices(salesSeen).length > 0 && <PriceCaveat place="form" className="w-full" />}
        </div>
        <FitsRow
          label={cardLabel(row.card)}
          fits={actions.fitsOf(row)}
          pending={actions.fitsPending(row)}
          canSave={canSave}
          className="-mt-1"
          buttonClassName="max-sm:min-h-11"
          onFile={(binder) => {
            if (!canSave) return void actions.fileIn(row, binder);
            if (actions.fileIn(row, binder)) onMoveOn(() => {});
          }}
        />
          {ask}
      </div>
    </div>
  );
}
