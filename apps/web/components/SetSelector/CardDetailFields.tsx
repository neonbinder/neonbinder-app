import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Input } from "../primitives/Input";
import { Textarea } from "../primitives/Textarea";
import { oneLine } from "./card-titles";
import LeftOutPills from "./LeftOutPills";
import { NotesLengthMeter } from "./NotesLengthMeter";
import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { cardNameWithSpellingSwapped, cardPlayerNamesText } from "@/lib/cards/card-player-names";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import type { Id } from "../../convex/_generated/dataModel";
import TeamPicker from "./TeamPicker";
import { NO_TEAM_LABELS } from "./team-picker-labels";
import PlayerPicker from "./PlayerPicker";
import {
  ALREADY_A_PLAYER_MESSAGE,
  ALSO_ON_THIS_CARD_HEADING,
  ALSO_PICTURED_PICKER_LABELS,
} from "./player-picker-labels";
import CardFeaturesEditor, { CardFeatureRow } from "./CardFeaturesEditor";
import CardLeagueRow from "./CardLeagueRow";
import { EXPECTED_FEATURES } from "../../convex/features/expectedFeatures";
import { useReactiveField } from "../forms/useReactiveField";
import InlineTextEdit from "../forms/InlineTextEdit";
import {
  ASPECT_VALUE_MAX,
  LISTING_TITLE_MAX,
  OVER_FIELD_CLASS,
  overFieldProps,
  TitleLengthAlert,
  TitleLengthMeter,
  titleLengthState,
} from "./TitleLengthMeter";
import { chipShowsLabel, useTitlePreview } from "./useTitlePreview";
import { linkedNameNote } from "./edit-names-note";
import { startingTagMap, tagMeaningOf, type AttributeTagMap } from "../../convex/lib/attributeTags";
import {
  readOnlyTagClass,
  readOnlyTagSrSuffix,
  readOnlyTagText,
  readOnlyTagTitle,
} from "./tag-pill-title";
import { LISTING_DESCRIPTION_MAX } from "../../convex/features/listingLimits";
import { useFieldTestClass } from "@/src/hooks/useFieldTestClass";
import NeonButton from "@/components/modules/NeonButton";
import MarketplaceChips, { MARKETPLACE_SITES } from "@/components/modules/MarketplaceChips";
import CatalogPhotosField from "@/components/modules/PhotoPairField/CatalogPhotosField";
import {
  ATTRIBUTE_TOKENS,
  attributeLongForm,
  attributeShownText,
  cardTraits,
  chipAliasOf,
  hasAttribute,
  withoutAttribute,
} from "../../convex/lib/cardAttributes";
import { isBareSerialToken } from "../../convex/lib/bscAttributeTokens";
import {
  drawerChips,
  isDrawerChipOn,
  toggledDrawerChip,
  type DrawerChip,
} from "../../convex/lib/drawerChips";

const AUTOGRAPHED_FEATURE = EXPECTED_FEATURES.find(
  (f) => f.key === "autographed",
)!;

/**
 * NEO-25: right-anchored card detail panel. Replaces the old per-row edit
 * modal in CardChecklistItem. ONE instance serves the whole list — selection
 * state is hoisted into CardChecklist and the parent re-keys this component on
 * `card._id`, so switching cards (arrow nav / prev-next) remounts it fresh.
 *
 * ## NEO-216 (Jason, 2026-09-04) — this drawer autosaves per field. There is
 * ## no Save button, no draft state, and no discard bar.
 *
 * It used to seed a full draft from the `card` prop at mount and write the
 * WHOLE draft back in one `updateCard` on Save. Two things were wrong with
 * that, and both were data loss rather than annoyance:
 *
 *   1. `card` is a row out of the LIVE `getCardChecklist` query, so the server
 *      keeps patching it underneath a stale draft. The BSC per-card team queue
 *      fills in `teamOnCardIds` seconds after a commit; a Save a moment later
 *      sent `teamOnCardIds: []` from a draft seeded before that write, and the
 *      queue never re-enqueues a card it has stamped — so the team was gone
 *      for good. `playerIds` raced the same way via NEO-212's finalize.
 *   2. Because `dirty` compared the draft against that moving prop, an
 *      external patch with no operator edit made the panel look dirty, and an
 *      external patch plus an unrelated edit was invisible.
 *
 * The fix is not a conflict UI — it is to stop sending fields nobody edited.
 * Every editable control now writes ONLY its own field, immediately:
 *
 *   - text fields (`cardName`, `listingTitle`, `listingDescription`,
 *     `printRun`, `cardVariation`) are each one `useReactiveField`
 *     (components/forms/useReactiveField.ts, NEO-39) rendered through the
 *     `Input`/`Textarea` primitives — uncontrolled, external pushes mirrored
 *     only while the field is idle, value read from the DOM at commit. Commit
 *     is on blur or Enter (Cmd/Ctrl+Enter in the description, where a bare
 *     Enter is a newline). Never per keystroke: the title generator and the
 *     NEO-101 length rules must not fire mid-word.
 *   - the attribute chips write `attributes` and nothing else on every
 *     toggle (NEO-693: the chips are the card's only record of its traits);
 *   - TeamPicker / PlayerPicker write their own array on change, and now READ
 *     the live row, so a team the BSC queue fills in appears while the drawer
 *     is open instead of being overwritten by it.
 *
 * Two writers on the same field at the same instant resolve last-write-wins
 * (single-admin product), and the hook keeps the operator's text while they
 * are in the field, so a sync can never wipe in-flight typing. There is
 * nothing left for a conflict bar to arbitrate.
 *
 * Closing (Escape, the overlay, the × or Done) just closes. Nothing is
 * unsaved by then except a commit already in flight, which is left to land —
 * cancelling it would be the data loss the whole change is about. NEO-233
 * ("one persistence rule per edit dialog") is resolved in the autosave
 * direction for this dialog.
 *
 * Per-field feedback matches SetAttributesPanel, the drawer's sibling editor:
 * one `role="status"` toast that says "Saved {field}", a per-field "Saving…"
 * note, and a per-field `role="alert"` that keeps the typed value so a refusal
 * can be corrected rather than retyped.
 *
 * Card images are the stock photos (NEO-381, `CatalogPhotosField`), the old
 * `imageUrls` read-only behind them. Display-only: the
 * inherited-from-set hierarchy (sport→…→variant). The hierarchy levels stay
 * read-only: NEO-21 resolved "this card belongs somewhere else too" with the
 * additive "Also appears in" section below (cardCrossListings) rather than by
 * letting a card override its own home set, so `selectorOptionId` remains the
 * single source of truth for release year, SKU and provenance.
 *
 * Per-card feature overrides live in the embedded CardFeaturesEditor, which
 * has always persisted immediately via `setCardFeature` — the pattern this
 * whole drawer has now been brought in line with. That editor carries no
 * trait row (NEO-693: a card's traits are the chips above). The Autographed
 * control is the `features.autographed` FORMAT (On Card / Sticker), promoted
 * out of that collapsed editor and shown only while the AU chip is on: the
 * chip says the card is autographed, the control says how it was signed.
 */

// Attribute tokens the panel exposes as toggle chips. Any other token already
// on the card (e.g. the reconciliation tags "unmatched-bsc"/"unmatched-sl") is
// preserved untouched on save and shown read-only — `attributes` is a
// full-replacement patch, so we must not silently drop tokens we don't render.
//
// NEO-693: every trait chip NB reads. The text on a chip and in its aria-label
// is `attributeShownText` ("Toggle RC", "Toggle Case Hit"); only NUM is shown
// as "#'d", and its aria-label says the same ("Toggle #'d") so the visible
// text is in the accessible name (WCAG 2.5.3). Any
// other raw token (FY, IA, ...) stays read-only below, as in production.
//
// NEO-743: the list is the chip table's own (`ATTRIBUTE_TOKENS`, in its order),
// so MGR and every card-type chip (TC, CL, LL ...) are toggles too. FY is the
// one table entry that stays read-only here, as before.
const READ_ONLY_TABLE_TOKENS: ReadonlySet<string> = new Set(["FY"]);
const EDITABLE_ATTRIBUTES: readonly string[] = ATTRIBUTE_TOKENS.map((t) => t.token).filter(
  (token) => !READ_ONLY_TABLE_TOKENS.has(token),
);

const CHIP_TEXT_OVERRIDE: Record<string, string> = { NUM: "#'d" };

/**
 * NEO-743 (Jason, 2026-12-07) — the chips split into "Card attributes" and the
 * quieter "Subset attributes". NEO-915: Subset is MGR, then one toggle per chip
 * the Tags list holds (`drawerChips`: the thirteen starting chips in their
 * order, then any other chip A to Z); Card attributes are every other editable
 * chip of the code table, in the table's order.
 */
const SUBSET_TOKENS: ReadonlySet<string> = new Set(["MGR"]);
const CARD_ATTRIBUTES: readonly string[] = EDITABLE_ATTRIBUTES.filter(
  (token) => !SUBSET_TOKENS.has(token),
);
const SUBSET_CODE_ATTRIBUTES: readonly string[] = EDITABLE_ATTRIBUTES.filter((token) =>
  SUBSET_TOKENS.has(token),
);

/**
 * The hover name of a chip whose table entry has no `long` form (the table's
 * `long` leads description lines, so it is not widened for a tooltip).
 */
const CHIP_FULL_NAME: Record<string, string> = {
  RC: "Rookie Card",
  AU: "Autograph",
  RELIC: "Relic",
  SP: "Short Print",
  SSP: "Super Short Print",
  NUM: "Serial Numbered",
  REPRINT: "Reprint",
  CASEHIT: "Case Hit",
  PROSPECT: "Prospect",
  MGR: "Manager",
};

/**
 * The tokens that used to show as read-only "BSC only" / "SL only" pills. The
 * drawer's Listable section says what they stood for, so the pills are gone.
 */
const UNMATCHED_TOKENS: readonly string[] = ["UNMATCHED-BSC", "UNMATCHED-SL"];

/**
 * NEO-693 (Jason, 2026-11-29: "Show it on, read-only") — a chip a field already
 * implies shows pressed and cannot be pressed: VAR while the card has a
 * variation name or a "Variation of" link, #'d while it has a print run. The
 * explanation is the chip's accessible description. Clearing the field turns
 * the chip off; a chip that is itself stored on stays a normal toggle.
 */
const IMPLIED_CHIP_NOTE = {
  variationName: "Set by the variation name",
  variationOf: "Set by Variation of",
  printRun: "Set by the print run",
} as const;

/**
 * NEO-217 — what a print run may be, said once, in the server's own words.
 *
 * `/0` is not a print run, `/2.5` is not a quantity, and a run past 1,000,000
 * is a typo rather than a card, so all three are refused here before the round
 * trip as well as server-side (`updateCard` throws
 * "Print run must be a whole number between 1 and 1,000,000; received N."). The
 * bound and the wording are kept in step with `selectorOptions.updateCard`
 * deliberately: an operator who hits it locally and an operator who hits it on
 * the server must not be told two different rules. The "received N" tail is
 * dropped only because the value is still in the field beside the message.
 *
 * Clearing the field is a different thing entirely and is allowed: it sends
 * `printRun: null`, which removes the field — there was no way to spell "no
 * print run" on the wire before this ticket, because every arg was
 * `v.optional` and absent means untouched.
 */
const PRINT_RUN_MAX = 1_000_000;
const PRINT_RUN_MESSAGE =
  "Print run must be a whole number between 1 and 1,000,000.";
// NEO-714 — the same bound for the run that is not serial numbered.
const UNNUMBERED_PRINT_RUN_MESSAGE =
  "Print run (not numbered) must be a whole number between 1 and 1,000,000.";

/**
 * NEO-358 — the refusal for a cleared Card title. The same sentence as
 * `selectorOptions.BLANK_LISTING_TITLE_REFUSAL`, which `updateCard` throws for
 * any other client: the server is the rule, this saves the round trip.
 */
/**
 * NEO-528 — the "Also on this card" field's words. "Cameo" is what a
 * collector's smart binder calls such a card, so the hint says where these go.
 */
export const ALSO_PICTURED_HINT =
  "Anyone on the card besides its main player: a teammate in the photo, a name on a team leaders card, the star a Profiles card is about. Smart binders can count these as cameos.";
export { ALREADY_A_PLAYER_MESSAGE };
export const ALSO_PICTURED_SAVED = `Saved ${ALSO_ON_THIS_CARD_HEADING}`;
export const ALSO_PICTURED_MOVED_TO_PLAYERS = `Saved Players and moved them out of ${ALSO_ON_THIS_CARD_HEADING}`;
const ALSO_PICTURED_SAVE_FAILED = `Couldn't save ${ALSO_ON_THIS_CARD_HEADING}. Give it another go.`;

/** NEO-556 — the drawer's No Team toasts. */
export const NO_TEAM_SAVED_ON_CARD = "Saved No Team";
/** The card is teamless again, and is asked about its team like any other. */
export const NO_TEAM_CLEARED_ON_CARD = "Cleared No Team";

const BLANK_TITLE_MESSAGE =
  "A card needs a title. Type one in, or hit Regenerate for a fresh one.";

/**
 * NEO-535 — the refusal for a cleared Card description. The same sentence as
 * `selectorOptions.BLANK_LISTING_DESCRIPTION_REFUSAL`: the description is what
 * a collector's card search reads, so it is never stored blank.
 */
/** NEO-535 — said when Regenerate rebuilt the Card description too. */
const DESCRIPTION_REBUILT = "Description rebuilt";
/** How long after Regenerate a description change still counts as its rebuild. */
const DESCRIPTION_REBUILD_WINDOW_MS = 10_000;

const BLANK_DESCRIPTION_MESSAGE =
  "A card needs a description. It's what collectors search, so type one in.";

/**
 * NEO-535 — the refusal for a Card description over `LISTING_DESCRIPTION_MAX`
 * (eBay's description cap). `updateCard` refuses the same length; refusing
 * here keeps the operator's text in the field with the reason beside it.
 */
function overLongDescriptionMessage(length: number): string {
  return (
    `Not saved — that description runs ${length.toLocaleString("en-US")} characters, ` +
    `past the ${LISTING_DESCRIPTION_MAX.toLocaleString("en-US")} limit. Trim it down and save again.`
  );
}

type CardDetailCard = {
  _id: Id<"cardChecklist">;
  selectorOptionId: Id<"selectorOptions">;
  cardNumber: string;
  cardName: string;
  playerIds?: Array<Id<"players">>;
  /**
   * NEO-254 — the name this card PRINTED for each player, when it was kept.
   *
   * A 1986 card says "Doc Gooden" and links to Dwight Gooden. The player's
   * name is NB data that can be corrected or re-aliased; the printed string is
   * the card's own fact, so the panel reports it rather than letting the
   * canonical name speak for the card.
   */
  playerLinks?: Array<{ playerId: Id<"players">; nameOnCard: string }>;
  /** Names the card printed that no player answers yet (NEO-742: read by the "Edit names" line). */
  pendingPlayerNames?: string[];
  /**
   * NEO-528 — players PICTURED on the card who are not its subject (a
   * teammate in the photo, a manager). "Also on this card" here; a smart binder
   * that opts in counts the card as a cameo. Admin-entered NB data, never
   * read from a marketplace, never touched by a re-sync. Absent when empty,
   * and never holds an id that is also in `playerIds`.
   */
  secondaryPlayerIds?: Array<Id<"players">>;
  teamOnCardIds?: Array<Id<"teams">>;
  /**
   * NEO-208 — team names an operator typed that no `teams` row exists for yet.
   *
   * Read-only here, and shown above the picker rather than folded into it: a
   * chip in `TeamPicker` is a real `teams._id` the rest of the product can act
   * on, and putting a bare string among them would be claiming a link that
   * does not exist. The drawer's job is to make the name VISIBLE (it rendered
   * nowhere before this ticket) and to say what will happen to it.
   *
   * Never edited here. It is retired by the server, derived from a real team
   * write — see `updateCard`, which clears it in the same patch as a non-empty
   * `teamOnCardIds`. So an operator "replaces" a pending name by picking a
   * team; there is nothing here for them to edit or delete directly.
   */
  pendingTeamNames?: string[];
  /**
   * NEO-556 — the operator (or a checklist that said so) confirmed this card
   * carries no team. Server-stamped; the drawer shows it as the pressed
   * "No Team" toggle beside the picker, and picking a team retires it.
   */
  teamNoneConfirmedAt?: number;
  attributes?: string[];
  printRun?: number;
  /** NEO-714 — print run that is not serial numbered ("PR25812"); never read as "/N". */
  unnumberedPrintRun?: number;
  cardVariation?: string;
  /** NEO-693 — the detail behind an ERR / UER chip; read only while one is on. */
  cardError?: string;
  // NEO-189: the card this one varies, when it is a variation.
  variationOfCardId?: Id<"cardChecklist">;
  listingTitle?: string;
  /**
   * NEO-101: the auto-generated title did not fit and was cut at a word
   * boundary, so what is stored is not the whole card. Written with every
   * generated title (creation, Regenerate) from its assessment, and cleared
   * server-side by a title the operator typed — so rewriting the title clears
   * it by construction, with no flag to remember.
   */
  listingTitleTruncated?: boolean;
  listingDescription?: string;
  /** NEO-367 — NB's own note about the card; absent when blank. */
  notes?: string;
  imageUrls?: { front?: string; back?: string };
  // NEO-137: ref = marketplace card identity, src = slot on the parent row.
  platformData: {
    bsc?: { ref: string; src?: string };
    sportlots?: { ref: string; src?: string };
  };
  features?: Record<string, string>;
};

type AncestorLevel = { level: string; value: string };

type CardDetailPanelProps = {
  card: CardDetailCard;
  // Ancestor chain (sport→…→variant) already queried once in CardChecklist.
  ancestorChain?: Array<AncestorLevel>;
  ancestorSport?: string;
  /** NEO-96: sport-level selectorOptions row id, for the entity pickers. */
  ancestorSportId?: Id<"selectorOptions">;
  /**
   * NEO-331 — the checklist's selectorOptions row (the set being worked on).
   * Orders the Teams picker by the set's league and year; omit and the picker
   * falls back to name order.
   */
  contextOptionId?: Id<"selectorOptions">;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  hasPrev: boolean;
  hasNext: boolean;
};

// Human label for each hierarchy level shown in the inherited section.
const LEVEL_LABEL: Record<string, string> = {
  sport: "Sport",
  year: "Year",
  manufacturer: "Manufacturer",
  setName: "Set",
  variantType: "Variant",
  insert: "Insert",
  parallel: "Parallel",
};

/**
 * The per-field busy/error line, rendered under every autosaving control.
 *
 * At module scope, not inside the panel: a component declared in another
 * component's body is a new type on every render, so React remounts it rather
 * than updating it — which would blow away focus and re-announce the alert on
 * each keystroke (react-hooks/static-components).
 *
 * "Saving…" is words, not a spinner or a colour, so the busy state survives
 * both a screen reader and a monochrome display. The error is `role="alert"`
 * (announced once, when it appears) and the hook deliberately leaves the typed
 * value in the field behind it, so a refusal is corrected, never retyped.
 */
function FieldFeedback({
  busy,
  error,
  errorId,
}: {
  busy: boolean;
  error: string | null;
  errorId: string;
}) {
  return (
    <>
      {busy && (
        <p className="mt-1 text-[10px] text-ink-3">
          Saving…
        </p>
      )}
      {error && (
        // a11y: the error ink is neon pink (`notice-danger-ink` IS
        // `neon-pink-text`, NEO-606: one pink for errors). This drawer is the
        // `raised` surface, where it reads 4.55:1 in dark and 5.92:1 in light;
        // it would miss on a row or chip tile (`TEXT_NEVER_ON`).
        <p
          id={errorId}
          role="alert"
          className="mt-1 text-[10px] text-notice-danger-ink"
        >
          {error}
        </p>
      )}
    </>
  );
}

/** The drawer's sections, in the order they render. */
export type CardDetailSection =
  | "name"
  | "teams"
  | "league"
  | "features"
  | "title"
  | "description"
  | "notes"
  | "attributes"
  | "printRun"
  | "variation"
  | "variationOf"
  | "players"
  | "alsoPictured"
  | "inherited"
  | "crossListings"
  | "images";

/** The side panel renders every section. */
export const ALL_CARD_DETAIL_SECTIONS: readonly CardDetailSection[] = [
  "name",
  "teams",
  "league",
  "attributes",
  "features",
  "title",
  "description",
  "notes",
  "printRun",
  "variation",
  "variationOf",
  "players",
  "alsoPictured",
  "inherited",
  "crossListings",
  "images",
];

/**
 * NEO-645 — the sections the Tidy Up card screen does NOT promote to a tile of
 * its own: players, teams and the listing title have tiles. "More about this
 * card" renders the rest, the stock photos (NEO-381) included: the drawn card
 * shows them, and they are added and edited here.
 */
export const MORE_ABOUT_SECTIONS: readonly CardDetailSection[] = [
  "name",
  "league",
  "attributes",
  "features",
  "description",
  "notes",
  "printRun",
  "variation",
  "variationOf",
  "alsoPictured",
  "inherited",
  "crossListings",
  "images",
];

/**
 * The one live-region message for a set of fields: "Saved Card name". The host
 * renders `toast` where it likes (the drawer's footer, a tile's own line) and
 * hands the rest to `CardDetailFields`.
 */
export function useFieldToast() {
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 6000);
  }, []);
  const announce = useCallback(
    (message: string) => {
      setToast(message);
      arm();
    },
    [arm],
  );
  /** Appended to what is already showing, so "Saved Card title" is kept. */
  const announceAppended = useCallback(
    (message: string) => {
      setToast((prev) => (prev && prev !== message ? `${prev}. ${message}` : message));
      arm();
    },
    [arm],
  );
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return { toast, announce, announceAppended };
}

export type FieldToast = ReturnType<typeof useFieldToast>;

export type CardDetailFieldsProps = {
  card: CardDetailCard;
  ancestorChain?: Array<AncestorLevel>;
  ancestorSport?: string;
  /** NEO-96: sport-level selectorOptions row id, for the entity pickers. */
  ancestorSportId?: Id<"selectorOptions">;
  /** NEO-331 — the checklist's row; orders the Teams picker. */
  contextOptionId?: Id<"selectorOptions">;
  /**
   * NEO-743 — the card-tag vocabulary (`api.attributeTags.list`), read once by
   * the host. Names a read-only tag pill's hover: the name when named, "Left
   * out of listings" when dropped. Omitted or no row: the pill keeps its
   * "Set when the card was made or matched" text. NEO-915: it is also the list
   * of the "Subset attributes" chip toggles; while it is `undefined` (not read
   * yet) the starting chips show held, and no chip toggle acts.
   */
  knownTags?: AttributeTagMap;
  /** Which sections to render. */
  sections: readonly CardDetailSection[];
  status: FieldToast;
  /** Focus the Card name field on mount (the drawer does; a tile does not). */
  autoFocusName?: boolean;
};

export type { CardDetailCard, AncestorLevel };

export function CardDetailFields({
  card,
  ancestorChain,
  ancestorSport,
  ancestorSportId,
  contextOptionId,
  knownTags,
  sections,
  status,
  autoFocusName = false,
}: CardDetailFieldsProps) {
  const has = (id: CardDetailSection) => sections.includes(id);
  const updateCard = useMutation(api.selectorOptions.updateCard);
  const setCardFeature = useMutation(api.selectorOptions.setCardFeature);
  const editCardNames = useMutation(api.tidyEditNames.editCardNames);
  // The card's text beside its pencil is hidden while the edit field stands in its place.
  const [namesEditing, setNamesEditing] = useState(false);
  const playerNamesText = cardPlayerNamesText(card);
  // The last names save, before and after, for "Apply to card name". Tied to the
  // card it was saved on, so another card never shows it.
  const [namesSaved, setNamesSaved] = useState<{
    cardId: Id<"cardChecklist">;
    before: string;
    after: string;
  } | null>(null);
  // The refusal, tied to the card it came from like the save above.
  const [applyError, setApplyError] = useState<{
    cardId: Id<"cardChecklist">;
    message: string;
  } | null>(null);
  const applyErrorMessage =
    applyError && applyError.cardId === card._id ? applyError.message : null;
  const applyErrorId = useId();
  // The ref guards a second press in the same tick; the state reads as
  // `aria-disabled` while the write is in flight.
  const [applying, setApplying] = useState(false);
  const applyingRef = useRef(false);
  const swappedCardName =
    namesSaved && namesSaved.cardId === card._id
      ? cardNameWithSpellingSwapped(card.cardName, namesSaved.before, namesSaved.after)
      : null;
  const setVariationParent = useMutation(
    api.selectorOptions.setCardVariationParent,
  );
  // NEO-189: the other cards in this checklist, so a variation can be pointed
  // at the one it varies. Convex dedupes same-arg queries, so this rides along
  // with the checklist the panel is already open inside.
  const siblingCards = useQuery(api.selectorOptions.getCardChecklist, {
    selectorOptionId: card.selectorOptionId,
  });
  const [parentError, setParentError] = useState<string | null>(null);
  const [parentNumber, setParentNumber] = useState("");
  // a11y: announced once a link/clear actually commits — see the effect below.
  // This is the ONLY feedback a screen reader gets for either action: there is
  // no Save step for this field (it writes immediately), and the visual swap
  // from input → static text (or back) is silent otherwise.
  const [parentStatus, setParentStatus] = useState<string | null>(null);
  const parentCard = useMemo(
    () =>
      card.variationOfCardId
        ? (siblingCards ?? []).find((c) => c._id === card.variationOfCardId)
        : undefined,
    [card.variationOfCardId, siblingCards],
  );

  // a11y: focus targets either side of the input ↔ static-text swap below.
  // Whichever element had focus when a link/clear commits gets removed from
  // the DOM (input unmounts on link, the Clear button unmounts on clear), and
  // an unmounted focused element drops focus to <body> with no further
  // warning — costly in a tool built around long keyboard-driven review
  // sessions. The effect below moves focus to the element that replaces it.
  const parentInputRef = useRef<HTMLInputElement | null>(null);
  const clearButtonRef = useRef<HTMLButtonElement | null>(null);
  // Tracks the previous linked state so the focus/announce effect only fires
  // on a real transition, not on this component's initial mount (every
  // remount — e.g. arrow-key nav to the next card — would otherwise steal
  // focus and announce a link that isn't new).
  const prevVariationOfIdRef = useRef(card.variationOfCardId);
  useEffect(() => {
    const prev = prevVariationOfIdRef.current;
    const curr = card.variationOfCardId;
    if (prev === curr) return;
    prevVariationOfIdRef.current = curr;
    if (curr) {
      requestAnimationFrame(() => clearButtonRef.current?.focus());
      // Reacting to an external system (the setVariationParent mutation
      // committing and this card's reactive query updating), not deriving
      // render state.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setParentStatus(
        parentCard
          ? `Linked as a variation of #${parentCard.cardNumber}.`
          : "Linked.",
      );
    } else if (prev) {
      requestAnimationFrame(() => parentInputRef.current?.focus());
      setParentStatus("Variation link cleared.");
    }
    // parentCard intentionally omitted: it derives from curr + siblingCards,
    // and re-running this on every siblingCards tick would re-focus/re-announce
    // on unrelated reactive updates, not just on curr actually changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.variationOfCardId]);

  /**
   * Resolve a typed card number to a sibling and set (or clear) the link.
   *
   * An empty value clears. A number that matches nothing is reported rather
   * than silently ignored — a typo that quietly does nothing is worse than one
   * that says so.
   */
  const applyVariationParent = async (raw: string) => {
    setParentError(null);
    const wanted = raw.trim();
    try {
      if (!wanted) {
        await setVariationParent({ cardId: card._id });
        setParentNumber("");
        return;
      }
      const match = (siblingCards ?? []).find(
        (c) => c.cardNumber.toLowerCase() === wanted.toLowerCase(),
      );
      if (!match) {
        setParentError(`No card #${wanted} in this checklist.`);
        return;
      }
      await setVariationParent({ cardId: card._id, parentCardId: match._id });
      setParentNumber("");
    } catch (err) {
      // The mutation refuses self-parenting, cross-checklist parents and
      // nesting, and each refusal is a ConvexError carrying the reason. Read
      // `data`, never `.message`: production redacts a plain Error to "Server
      // Error", and even a surviving message arrives wrapped in
      // "[CONVEX M(...)] [Request ID: ...]" noise.
      setParentError(
        userFacingMessage(err, "Could not set the parent card"),
      );
    }
  };
  // NEO-21: every guest set this card is cross-listed into. A property of the
  // card itself, so it renders whether the panel was opened from the card's
  // home checklist or from one of its guest checklists.
  const crossListings = useQuery(api.selectorOptions.getCrossListingsForCard, {
    cardChecklistId: card._id,
  });
  const removeCrossListing = useMutation(
    api.selectorOptions.removeCrossListing,
  );
  const cardNameInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLTextAreaElement | null>(null);
  // Unique per-field marker class so Maestro's inputText targets the tapped
  // field rather than the first input in the drawer (see useFieldTestClass).
  const fieldClass = useFieldTestClass();
  const uid = useId();

  // ----- per-field autosave plumbing -----------------------------------
  const { announce, announceAppended } = status;
  /**
   * Write ONE field and say so. Every editable control in this drawer goes
   * through here, and the patch it passes carries only the field it owns —
   * that single rule is what makes the sync race impossible rather than
   * merely unlikely (`updateCard` treats an absent key as untouched).
   *
   * A refusal is re-thrown as a plain `Error` carrying the user-facing text:
   * `useReactiveField` surfaces `error.message` verbatim, and a raw Convex
   * rejection reads "[CONVEX M(selectorOptions:updateCard)] [Request ID: …]"
   * in front of the sentence that matters.
   */
  const commitField = useCallback(
    async (patch: Record<string, unknown>, done: string) => {
      try {
        await updateCard({ id: card._id, ...patch });
      } catch (err) {
        throw new Error(userFacingMessage(err, "Could not save that change"));
      }
      announce(done);
    },
    [updateCard, card._id, announce],
  );

  // NEO-742 — the card name takes the spelling the names edit just fixed, by
  // the same write the Card name field makes.
  const applyToCardName = async () => {
    if (!swappedCardName || applyingRef.current) return;
    applyingRef.current = true;
    setApplying(true);
    setApplyError(null);
    try {
      await commitField({ cardName: swappedCardName }, "Saved Card name");
      setNamesSaved(null);
      // The button leaves with the write: focus goes to the field it changed.
      // The field is uncontrolled and ignores the server's echo while focused,
      // so show the saved spelling first; else blur writes the old one back.
      nameField.setValue(swappedCardName);
      cardNameInputRef.current?.focus();
    } catch (err) {
      setApplyError({
        cardId: card._id,
        message: err instanceof Error ? err.message : "Could not save that change",
      });
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };

  const nameField = useReactiveField({
    value: card.cardName,
    onSave: (trimmed) => commitField({ cardName: trimmed }, "Saved Card name"),
  });

  /**
   * NEO-101's cap, enforced at commit rather than on the Save button that no
   * longer exists. Refusing here (instead of letting the server refuse) keeps
   * the over-length text in the field with the explanation beside it; the
   * server enforces the same constant either way.
   */
  const titleField = useReactiveField<HTMLTextAreaElement>({
    value: card.listingTitle ?? "",
    onSave: async (trimmed) => {
      const state = titleLengthState(trimmed.length, LISTING_TITLE_MAX);
      if (state.over) {
        // Says what HAPPENED, not what is wrong: `TitleLengthAlert` already
        // renders "Title is 157 characters, 77 over the 80-character limit.
        // Shorten it before saving." directly below this input, and throwing
        // that same sentence put two identical `role="alert"` nodes on screen,
        // announced twice for one mistake.
        throw new Error(
          `Not saved — the title is over the ${LISTING_TITLE_MAX}-character limit.`,
        );
      }
      await commitField({ listingTitle: trimmed }, "Saved Card title");
    },
    // NEO-358 — a card's title is what a collector searches, so it is never
    // stored blank (`updateCard` refuses one with the same sentence). A
    // cleared field puts the stored title back and says why, rather than
    // silently reverting as it did before.
    onEmptyCommit: () => {
      const stored = card.listingTitle ?? "";
      if (titleInputRef.current) titleInputRef.current.value = stored;
      setTitleText(stored);
      throw new Error(BLANK_TITLE_MESSAGE);
    },
  });

  const descriptionInputRef = useRef<HTMLTextAreaElement | null>(null);
  const descriptionField = useReactiveField<HTMLTextAreaElement>({
    value: card.listingDescription ?? "",
    // A bare Enter here is a paragraph break the operator typed, not a save.
    enterCommit: "modEnter",
    onSave: async (trimmed) => {
      if (trimmed.length > LISTING_DESCRIPTION_MAX) {
        throw new Error(overLongDescriptionMessage(trimmed.length));
      }
      await commitField({ listingDescription: trimmed }, "Saved Card description");
    },
    // NEO-535 — the description is what a collector searches, so it is never
    // stored blank (`updateCard` refuses one with the same sentence). A
    // cleared field puts the stored description back and says why.
    onEmptyCommit: () => {
      if (descriptionInputRef.current) {
        descriptionInputRef.current.value = card.listingDescription ?? "";
      }
      throw new Error(BLANK_DESCRIPTION_MESSAGE);
    },
  });
  const { ref: descriptionHookRef, ...descriptionInputProps } =
    descriptionField.inputProps;

  // NEO-367 — NB's own note about the card. Multi-line like the description,
  // so a bare Enter is a line break. Blank is a real answer ("no note"), sent
  // as "" — the server stores that as the field's absence.
  const notesField = useReactiveField<HTMLTextAreaElement>({
    value: card.notes ?? "",
    enterCommit: "modEnter",
    onSave: (trimmed) => commitField({ notes: trimmed }, "Saved Notes"),
    onEmptyCommit: () => commitField({ notes: "" }, "Cleared Notes"),
  });

  // Mirrors the live row while the box is idle, like the title counter below.
  const [notesLength, setNotesLength] = useState((card.notes ?? "").length);
  const notesInputRef = useRef<HTMLTextAreaElement | null>(null);
  const { ref: notesHookRef, ...notesInputProps } = notesField.inputProps;
  useEffect(() => {
    if (typeof document !== "undefined" && document.activeElement === notesInputRef.current) {
      return;
    }
    setNotesLength((card.notes ?? "").length);
  }, [card.notes]);

  const printRunField = useReactiveField({
    value: card.printRun != null ? String(card.printRun) : "",
    onSave: async (trimmed) => {
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > PRINT_RUN_MAX) {
        throw new Error(PRINT_RUN_MESSAGE);
      }
      await commitField({ printRun: parsed }, "Saved Print run");
    },
    // NEO-217: blank is a real answer ("this card is not numbered"), and
    // `null` is the only spelling of it on the wire — every other arg is
    // optional, so an omitted number means "leave it alone".
    onEmptyCommit: () => commitField({ printRun: null }, "Cleared Print run"),
  });

  // NEO-714 — the card's print run when it is known but NOT serial numbered.
  // Saved and cleared exactly like Print run (/N): `null` is the only spelling
  // of "none" on the wire. It never changes the row's own print run.
  const unnumberedPrintRunField = useReactiveField({
    value: card.unnumberedPrintRun != null ? String(card.unnumberedPrintRun) : "",
    onSave: async (trimmed) => {
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > PRINT_RUN_MAX) {
        throw new Error(UNNUMBERED_PRINT_RUN_MESSAGE);
      }
      await commitField(
        { unnumberedPrintRun: parsed },
        "Saved Print run (not numbered)",
      );
    },
    onEmptyCommit: () =>
      commitField(
        { unnumberedPrintRun: null },
        "Cleared Print run (not numbered)",
      ),
  });

  const variationField = useReactiveField({
    value: card.cardVariation ?? "",
    onSave: (trimmed) =>
      commitField({ cardVariation: trimmed }, "Saved Variation"),
  });

  // NEO-693 — what the error is (BSC's own note on creation, the operator's
  // afterwards). Saved like Variation; blank is a real answer ("no detail"),
  // sent as "" — the string-field clear every `updateCard` text arg uses.
  //
  // The field goes away the moment ERR / UER is toggled off, and a blur
  // commit started by that very click may still be in flight. The hook can
  // settle after the field unmounts (its state setters are no-ops by then),
  // but a refusal would show nowhere. So a refusal that lands with the field
  // gone is routed to the chips' own error line.
  const [attributesBusy, setAttributesBusy] = useState(false);
  const [attributesError, setAttributesError] = useState<string | null>(null);
  const attributesErrorId = `${uid}-attributes-error`;
  const impliedChipNoteId = `${uid}-implied-chip-note`;
  const chipLongFormId = `${uid}-chip-long-form`;
  const errorFieldMountedRef = useRef(false);
  const saveCardError = async (value: string, done: string) => {
    try {
      await commitField({ cardError: value }, done);
    } catch (e) {
      if (!errorFieldMountedRef.current) {
        setAttributesError(e instanceof Error ? e.message : String(e));
      }
      throw e;
    }
  };
  const errorField = useReactiveField({
    value: card.cardError ?? "",
    onSave: (trimmed) => saveCardError(trimmed, "Saved Error"),
    onEmptyCommit: () => saveCardError("", "Cleared Error"),
  });

  // ----- live length readouts (NEO-101) --------------------------------
  //
  // The two capped fields are uncontrolled, so their length cannot come from
  // React state the way it did from the old draft. It is tracked here instead:
  // updated on input while the operator types, and re-derived from the live row
  // whenever that changes and the field is idle — the same focus-guard the hook
  // itself applies, for the same reason (a reactive push must not renumber a
  // counter for text the operator can still see in front of them).
  // NEO-535 — the title's TEXT, not only its length: "Left out to fit" is
  // read from what the field holds now.
  const [titleText, setTitleText] = useState(card.listingTitle ?? "");
  const titleLength = titleText.length;
  const [variationLength, setVariationLength] = useState(
    (card.cardVariation ?? "").length,
  );
  const variationInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (
      typeof document !== "undefined" &&
      document.activeElement === titleInputRef.current
    ) {
      return;
    }
    // Mirroring an external (reactive) value, not deriving render state.
    setTitleText(card.listingTitle ?? "");
  }, [card.listingTitle]);

  useEffect(() => {
    if (
      typeof document !== "undefined" &&
      document.activeElement === variationInputRef.current
    ) {
      return;
    }
    setVariationLength((card.cardVariation ?? "").length);
  }, [card.cardVariation]);

  const titleState = titleLengthState(titleLength, LISTING_TITLE_MAX);
  const titleAlertId = `${uid}-title-limit`;
  const variationAlertId = `${uid}-variation-limit`;
  const nameErrorId = `${uid}-name-error`;
  const titleErrorId = `${uid}-title-error`;
  const descriptionErrorId = `${uid}-description-error`;
  const descriptionHintId = `${uid}-description-hint`;
  const titleHintId = `${uid}-title-hint`;
  const notesErrorId = `${uid}-notes-error`;
  const notesHintId = `${uid}-notes-hint`;
  const notesId = `${uid}-notes`;
  const printRunErrorId = `${uid}-print-run-error`;
  const unnumberedPrintRunErrorId = `${uid}-unnumbered-print-run-error`;
  const variationErrorId = `${uid}-variation-error`;
  const errorErrorId = `${uid}-card-error-error`;

  // Regenerate. Lazy: no preview is fetched until the operator asks for one,
  // because the drawer opens for every card they arrow through.
  //
  // The fetched title lands in the DOM and is then committed through the SAME
  // single-field path as typing it by hand, so Regenerate inherits the cap
  // check, the busy state, the error line and the "Saved Card title" toast for
  // free. Held in a ref because the callback's identity changes with the row,
  // and `applyTitle` is a dependency of an effect inside useTitlePreview.
  //
  // `replace`, NOT `el.value = … ; commit()` (CI, PR #225): a refused over-cap
  // title leaves an error AND leaves the stored title unchanged, so the title
  // Regenerate hands back is often identical to the stored one — the commit
  // then no-ops and the old refusal sits above a field that no longer holds
  // the text it refers to. `replace` retires the error with the value.
  const replaceTitleRef = useRef<((next: string) => Promise<void>) | null>(null);
  useEffect(() => {
    replaceTitleRef.current = titleField.replace;
  }, [titleField.replace]);
  // NEO-535 — Regenerate rebuilds the description too, on the server's rule
  // (`regeneratedDescription`): one that reads as the builder's own is rebuilt
  // from the facts now, one an operator wrote is left alone. Its own write,
  // so a title refused for length still gets its description rebuilt; the
  // description field hydrates from the row like any reactive update.
  // a11y (NEO-535) — the rebuilt description arrives on the subscription
  // after the write, in a field the operator is not looking at. Armed with
  // the description as it stood when Regenerate was pressed; the first
  // different value the row brings is said once ("Description rebuilt"), on
  // the drawer's one status line. An unchanged description (an operator's
  // own, left alone) says nothing and the arm lapses.
  const descriptionRebuildRef = useRef<{ from: string; until: number } | null>(null);
  const regenerateDescription = useCallback(async () => {
    descriptionRebuildRef.current = {
      from: card.listingDescription ?? "",
      until: Date.now() + DESCRIPTION_REBUILD_WINDOW_MS,
    };
    try {
      await updateCard({ id: card._id, regenerateDescription: true });
    } catch (err) {
      descriptionRebuildRef.current = null;
      announce(userFacingMessage(err, "Couldn't rebuild the card description"));
    }
  }, [updateCard, card._id, card.listingDescription, announce]);
  useEffect(() => {
    const armed = descriptionRebuildRef.current;
    if (!armed) return;
    const now = card.listingDescription ?? "";
    if (now === armed.from) return;
    descriptionRebuildRef.current = null;
    if (Date.now() > armed.until) return;
    // Mirroring a reactive write into the drawer's status line, not deriving
    // render state; appended so a "Saved Card title" just said is kept.
    announceAppended(DESCRIPTION_REBUILT);
  }, [card.listingDescription, announceAppended]);
  const regenerateDescriptionRef = useRef(regenerateDescription);
  useEffect(() => {
    regenerateDescriptionRef.current = regenerateDescription;
  }, [regenerateDescription]);
  const applyTitle = useCallback((title: string) => {
    setTitleText(title);
    void replaceTitleRef.current?.(title);
    void regenerateDescriptionRef.current();
  }, []);
  const preview = useTitlePreview(card._id, applyTitle);
  const titleLeftOut = useMemo(() => preview.leftOutOf(titleText), [preview, titleText]);
  /** Does the field hold something other than what is stored? Read live. */
  const titleIsEdited = () =>
    (titleInputRef.current?.value ?? "") !== (card.listingTitle ?? "");

  // ----- attributes: one mutation per toggle ---------------------------
  const attributes = useMemo(() => card.attributes ?? [], [card.attributes]);
  // The one reading of the chips: the format control shows only while AU is
  // on, the Error field only while ERR or UER is.
  const traits = useMemo(
    () =>
      cardTraits(
        {
          attributes: card.attributes,
          features: card.features,
          cardVariation: card.cardVariation,
          variationOfCardId: card.variationOfCardId,
          cardError: card.cardError,
        },
        knownTags,
      ),
    [
      knownTags,
      card.attributes,
      card.features,
      card.cardVariation,
      card.variationOfCardId,
      card.cardError,
    ],
  );

  // The chip toggles of "Subset attributes" (NEO-915), from the Tags list. While
  // the list loads the starting tags stand in, so the group keeps its shape and
  // nothing moves when the answer arrives; a toggle acts only on a loaded list.
  const tagsLoaded = knownTags !== undefined;
  const chipTags = useMemo(() => knownTags ?? startingTagMap(), [knownTags]);
  const subsetChips = useMemo(() => drawerChips(knownTags), [knownTags]);

  const toggleAttribute = async (token: string) => {
    // Busy-guard: two toggles in flight would both derive `attributes` from
    // the same pre-toggle array, and the second would undo the first.
    if (attributesBusy) return;
    // NEO-743: a stored tag the vocabulary matches to this chip counts as the
    // chip, so pressing it off takes that tag off too ("HC" matched to CO).
    const on = hasAttribute(attributes, token, knownTags);
    // `withoutAttribute` also takes a stored bare "SN" off with NUM (NEO-743).
    const next = on ? withoutAttribute(attributes, token, knownTags) : [...attributes, token];
    await saveAttributes(next);
  };

  // NEO-915: one toggle per chip text. On adds the tag spelled like the chip
  // (else the first tag using it); off takes every tag with the chip off the card.
  const toggleChip = async (chip: DrawerChip) => {
    if (attributesBusy || !tagsLoaded) return;
    await saveAttributes(toggledDrawerChip(chip, attributes, knownTags));
  };

  const saveAttributes = async (next: string[]) => {
    // A chip can add or remove a control (the Card error field with ERR / UER,
    // the autograph format choices with AU). A screen-reader user is told, in
    // the same announcement as the save. Compared as `cardTraits` reads them,
    // so UER going off while ERR is still on claims nothing.
    const traitsOf = (list: string[]) =>
      cardTraits(
        {
          attributes: list,
          features: card.features,
          cardVariation: card.cardVariation,
          variationOfCardId: card.variationOfCardId,
          cardError: card.cardError,
        },
        knownTags,
      );
    const before = traitsOf(attributes);
    const after = traitsOf(next);
    const controlNotes: string[] = [];
    if (!before.error && after.error) controlNotes.push("Card error field added");
    if (before.error && !after.error) controlNotes.push("Card error field removed");
    if (!before.autograph && after.autograph) {
      controlNotes.push("Autograph format choices added");
    }
    if (before.autograph && !after.autograph) {
      controlNotes.push("Autograph format choices removed");
    }
    // Cleared as the toggle starts, not when it settles: a refusal of the
    // Card error field's own save can land in between (see `saveCardError`)
    // and must not be wiped by this toggle's success.
    setAttributesError(null);
    setAttributesBusy(true);
    try {
      await commitField(
        {
          // Full-replacement: send the entire desired token array. The chips
          // are the card's only record of its traits (NEO-693), so nothing
          // else is written with them: no `isRookie`/`isRelic` columns.
          attributes: next,
        },
        ["Saved Attributes", ...controlNotes].join(". "),
      );
    } catch (e) {
      setAttributesError(e instanceof Error ? e.message : String(e));
    } finally {
      setAttributesBusy(false);
    }
  };

  // ----- teams / players: write their own array, read the live row -----
  //
  // `pending` holds the operator's choice only until the mutation resolves.
  // Convex updates the subscribed query BEFORE the mutation promise settles,
  // so by the time this clears, `card` already carries the new array and the
  // chips never flicker. On a refusal it clears too — the picker snapping back
  // to server truth beside the error is the honest reading of what happened.
  const [teamsPending, setTeamsPending] = useState<Array<Id<"teams">> | null>(
    null,
  );
  const [teamsError, setTeamsError] = useState<string | null>(null);
  const [playersPending, setPlayersPending] = useState<Array<
    Id<"players">
  > | null>(null);
  const [playersError, setPlayersError] = useState<string | null>(null);
  const teamsErrorId = `${uid}-teams-error`;
  const playersErrorId = `${uid}-players-error`;

  const teamIds = teamsPending ?? card.teamOnCardIds ?? [];
  const playerIds = playersPending ?? card.playerIds ?? [];
  /**
   * NEO-254 — the links whose printed name differs from what we hold.
   *
   * Compared against the picker's own labels rather than re-reading `players`:
   * the picker has already resolved every id on screen, so this costs nothing
   * and cannot disagree with the name shown beside it. A link whose player the
   * picker has not resolved yet is skipped rather than guessed at.
   *
   * Suppressed entirely while a save is in flight (`playersPending`): the
   * stored links still describe the OLD list, and captioning the new chips
   * with the old card's printed names would be actively wrong for the length
   * of the round trip.
   */
  const linkedPlayerRows = useQuery(
    api.players.getManyByIds,
    (card.playerLinks ?? []).length > 0
      ? { ids: (card.playerLinks ?? []).map((l) => l.playerId) }
      : "skip",
  );
  const printedNameNotes = useMemo(() => {
    if (playersPending !== null) return [];
    const canonicalById = new Map(
      (linkedPlayerRows ?? []).map((p) => [p._id as string, p.name]),
    );
    return (card.playerLinks ?? []).filter((link) => {
      const canonical = canonicalById.get(link.playerId as string);
      return (
        canonical !== undefined &&
        canonical.trim().toLowerCase() !== link.nameOnCard.trim().toLowerCase()
      );
    });
  }, [card.playerLinks, linkedPlayerRows, playersPending]);

  /**
   * NEO-556 — No Team, as the picker's toggle. `null` = show what is stored.
   * Pressing it asks the server to stamp the card (the same patch empties the
   * teams); pressing it again sends `teamNone: false`, which takes the stamp
   * off and leaves the card teamless, so it is asked about its team again.
   * Picking a team retires the stamp too (the server's rule on a team write).
   */
  const [noTeamPending, setNoTeamPending] = useState<boolean | null>(null);
  const noTeamOn =
    noTeamPending ??
    (teamsPending !== null && teamsPending.length > 0
      ? false
      : card.teamNoneConfirmedAt !== undefined && teamIds.length === 0);
  const saveNoTeam = async (next: boolean) => {
    setNoTeamPending(next);
    if (next) setTeamsPending([]);
    try {
      await commitField(
        { teamNone: next },
        next ? NO_TEAM_SAVED_ON_CARD : NO_TEAM_CLEARED_ON_CARD,
      );
      setTeamsError(null);
    } catch (e) {
      setTeamsError(e instanceof Error ? e.message : String(e));
    } finally {
      setNoTeamPending(null);
      setTeamsPending(null);
    }
  };

  const saveTeams = async (next: Array<Id<"teams">>) => {
    setTeamsPending(next);
    try {
      await commitField({ teamOnCardIds: next }, "Saved Teams");
      setTeamsError(null);
    } catch (e) {
      setTeamsError(e instanceof Error ? e.message : String(e));
    } finally {
      setTeamsPending(null);
    }
  };

  // ----- also pictured (NEO-528) ---------------------------------------
  //
  // Its own mutation (`cardSecondaryPlayers.setSecondaryPlayers`, the one
  // writer of the list and its index), reached through the client at CALL
  // time: the tests that render this drawer hand-build their `api` mock, and
  // a `useMutation(api.cardSecondaryPlayers…)` here would read a module those
  // mocks do not have, at render, in every one of them.
  const convex = useConvex();
  const [alsoPending, setAlsoPending] = useState<Array<
    Id<"players">
  > | null>(null);
  const [alsoError, setAlsoError] = useState<string | null>(null);
  const alsoErrorId = `${uid}-also-pictured-error`;
  const alsoHintId = `${uid}-also-pictured-hint`;
  const alsoPicturedIds = alsoPending ?? card.secondaryPlayerIds ?? [];

  /** Write the card's also-pictured list; the server drops the card's own players. */
  const writeAlsoPictured = async (next: Array<Id<"players">>) =>
    await convex.mutation(api.cardSecondaryPlayers.setSecondaryPlayers, {
      cardId: card._id,
      playerIds: next,
    });

  const saveAlsoPictured = async (next: Array<Id<"players">>) => {
    // A card's own player is never also its cameo. Said here, beside the
    // field, rather than letting the server quietly drop the pick (it would:
    // `strippedPrimary`), so the chip never appears and then vanishes.
    const own = new Set<string>(playerIds as string[]);
    const kept = next.filter((id) => !own.has(id as string));
    if (kept.length < next.length) {
      setAlsoError(ALREADY_A_PLAYER_MESSAGE);
      const current = card.secondaryPlayerIds ?? [];
      if (
        kept.length === current.length &&
        kept.every((id, i) => id === current[i])
      ) {
        return;
      }
    } else {
      setAlsoError(null);
    }
    setAlsoPending(kept);
    try {
      await writeAlsoPictured(kept);
      announce(ALSO_PICTURED_SAVED);
    } catch (e) {
      setAlsoError(userFacingMessage(e, ALSO_PICTURED_SAVE_FAILED));
    } finally {
      setAlsoPending(null);
    }
  };

  const savePlayers = async (next: Array<Id<"players">>) => {
    setPlayersPending(next);
    try {
      await commitField({ playerIds: next }, "Saved Players");
      setPlayersError(null);
    } catch (e) {
      setPlayersError(e instanceof Error ? e.message : String(e));
      setPlayersPending(null);
      return;
    }
    setPlayersPending(null);
    // NEO-528 — a player just added under Players who was listed as also
    // pictured is the card's subject now, so he leaves that list (the server
    // strips the card's own players only when THAT list is written).
    const own = new Set<string>(next as string[]);
    const cameos = card.secondaryPlayerIds ?? [];
    const kept = cameos.filter((id) => !own.has(id as string));
    if (kept.length === cameos.length) return;
    setAlsoPending(kept);
    try {
      await writeAlsoPictured(kept);
      setAlsoError(null);
      announce(ALSO_PICTURED_MOVED_TO_PLAYERS);
    } catch (e) {
      setAlsoError(userFacingMessage(e, ALSO_PICTURED_SAVE_FAILED));
    } finally {
      setAlsoPending(null);
    }
  };

  // Read-only tokens we render but don't expose as toggles (preserved on save).
  const subsetChipKeys = useMemo(() => new Set(subsetChips.map((c) => c.key)), [subsetChips]);
  const readOnlyTokens = useMemo(
    () =>
      attributes.filter((t) => {
        if (
          EDITABLE_ATTRIBUTES.includes(t.trim().toUpperCase()) ||
          UNMATCHED_TOKENS.includes(t.trim().toUpperCase()) ||
          // NEO-743: a bare "SN" is the #'d chip, never a locked pill.
          isBareSerialToken(t) ||
          // NEO-743: a tag matched to RC is the RC toggle, never a locked pill
          // of its own.
          chipAliasOf(knownTags, t) !== undefined
        ) {
          return false;
        }
        // NEO-915: a tag with a chip is that chip's toggle, never a pill of its
        // own. While the list loads the starting tags stand in, so a starting
        // chip's token never flashes as a pill.
        const chip = tagMeaningOf(chipTags, t)?.chip;
        return chip === undefined || !subsetChipKeys.has(chip.toUpperCase());
      }),
    [attributes, knownTags, chipTags, subsetChipKeys],
  );

  // One chip of the attributes panel (NEO-743: shared by Card and Subset).
  const renderChip = (token: string) => {
    const stored = hasAttribute(attributes, token, knownTags);
    // On because a field says so (and the chip itself is not stored).
    const impliedNote = stored
      ? undefined
      : token === "VAR" && traits.variation.isVariation
        ? traits.variation.name !== undefined
          ? IMPLIED_CHIP_NOTE.variationName
          : IMPLIED_CHIP_NOTE.variationOf
        : token === "NUM" && card.printRun != null
          ? IMPLIED_CHIP_NOTE.printRun
          : undefined;
    const implied = impliedNote !== undefined;
    const active = stored || implied;
    const shown = attributeShownText(token);
    const describedBy = implied ? `${impliedChipNoteId}-${token}` : undefined;
    return (
      <Fragment key={token}>
        <button
          type="button"
          aria-label={`Toggle ${CHIP_TEXT_OVERRIDE[token] ?? shown}`}
          aria-pressed={active}
          // A read-only chip stays focusable (aria-disabled, never
          // native `disabled`) so a keyboard user can reach its note.
          aria-describedby={describedBy}
          // Every chip names itself on hover (Jason, 2026-12-07); the
          // implied note still wins while it applies.
          title={impliedNote ?? attributeLongForm(token) ?? CHIP_FULL_NAME[token]}
          // a11y (audit fix, NEO-216/217): NOT native `disabled`.
          // The busy flag is shared by the whole row (see
          // `toggleAttribute`'s comment), so setting it disables
          // EVERY chip on the very next render — including the one
          // just clicked. A native `disabled` attribute forces a
          // browser blur on the instant it applies, dropping focus
          // to `<body>` mid-toggle with zero warning to a keyboard
          // user. `aria-disabled` keeps the button focusable and
          // reachable while still announcing the state; the
          // existing `if (attributesBusy) return` guard in
          // `toggleAttribute` already makes a second click while
          // busy a no-op, so nothing depends on the native
          // click-blocking behaviour `disabled` would have added.
          aria-disabled={attributesBusy || implied || undefined}
          onClick={() => {
            if (implied) return;
            void toggleAttribute(token);
          }}
          className={`text-xs px-2 py-0.5 rounded border transition-colors ${
            implied
              ? "bg-neon-green text-on-neon-green border-dashed border-neon-green-text font-semibold cursor-default"
              : `aria-disabled:cursor-progress aria-disabled:opacity-60 ${
                  active
                    ? "bg-neon-green text-on-neon-green border-neon-green-text font-semibold"
                    : "bg-transparent text-ink-3 border-control hover:border-neon-green-text hover:text-neon-green-text"
                }`
          }`}
        >
          {CHIP_TEXT_OVERRIDE[token] ?? shown}
          {implied && (
            <span id={`${impliedChipNoteId}-${token}`} className="sr-only">
              {impliedNote}
            </span>
          )}
        </button>
      </Fragment>
    );
  };

  // One chip toggle of "Subset attributes" (NEO-915), from the Tags list. The
  // toggle says the chip ("Toggle LL"); its hover and its description are the
  // names of the tags that carry it. aria-disabled (never native `disabled`, see
  // `renderChip`) while a save is in flight or the list has not loaded.
  const renderChipToggle = (chip: DrawerChip, index: number) => {
    const active = isDrawerChipOn(chip, attributes, chipTags);
    const words = chip.names.length > 0 ? chip.names.join(", ") : undefined;
    const wordsId = `${chipLongFormId}-${index}`;
    return (
      <Fragment key={chip.key}>
        <button
          type="button"
          aria-label={`Toggle ${chip.chip}`}
          aria-pressed={active}
          aria-describedby={words !== undefined ? wordsId : undefined}
          title={words}
          aria-disabled={attributesBusy || !tagsLoaded || undefined}
          onClick={() => void toggleChip(chip)}
          className={`text-xs px-2 py-0.5 rounded border transition-colors aria-disabled:cursor-progress aria-disabled:opacity-60 ${
            active
              ? "bg-neon-green text-on-neon-green border-neon-green-text font-semibold"
              : "bg-transparent text-ink-3 border-control hover:border-neon-green-text hover:text-neon-green-text"
          }`}
        >
          {chip.chip}
        </button>
        {words !== undefined && (
          // `hidden`: out of the accessibility tree as text, still the target
          // of aria-describedby, so it is read once, as the description
          // (`sr-only` could be read twice).
          <span id={wordsId} hidden>
            {words}
          </span>
        )}
      </Fragment>
    );
  };

  const inheritedLevels = (ancestorChain ?? []).filter(
    (a) => LEVEL_LABEL[a.level],
  );

  const { ref: nameHookRef, ...nameInputProps } = nameField.inputProps;
  const { ref: titleHookRef, ...titleInputProps } = titleField.inputProps;
  const { ref: variationHookRef, ...variationInputProps } =
    variationField.inputProps;
  // Focus the card-name input on mount (each remount = new card).
  useEffect(() => {
    if (autoFocusName) cardNameInputRef.current?.focus();
  }, [autoFocusName]);


  return (
    <div className="space-y-4">
      {/* Card name */}
      {has("name") && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Card name
          </label>
          <Input
            bare
            {...nameInputProps}
            ref={(el) => {
              nameHookRef(el);
              cardNameInputRef.current = el;
            }}
            type="text"
            // readOnly, never `disabled`, while a commit is in flight: a
            // disabled control leaves the tab order, so committing with
            // Enter would drop focus to <body> mid-edit. readOnly keeps the
            // caret exactly where the operator left it.
            readOnly={nameField.busy}
            aria-busy={nameField.busy || undefined}
            aria-invalid={nameField.error ? true : undefined}
            aria-describedby={nameField.error ? nameErrorId : undefined}
            className={`${fieldClass("cardName")} w-full p-1.5 text-sm`}
            placeholder="Card name"
            aria-label="Card name"
          />
          <FieldFeedback
            busy={nameField.busy}
            error={nameField.error}
            errorId={nameErrorId}
          />
        </div>
      )}

      {/* Teams */}
      {has("teams") && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Teams
          </label>
          {/* NEO-208 — unresolved typed names, above the picker and
              read-only. TEXT ONLY, never an anchor or a button: there is no
              action to offer. The name is retired server-side when a real
              team is saved (updateCard clears `pendingTeamNames` in the same
              patch as a non-empty `teamOnCardIds`), so the two things that
              can happen to it are stated in the hint rather than wired to a
              control the operator would have to find. */}
          {(card.pendingTeamNames?.length ?? 0) > 0 && (
            <div className="mb-2 text-xs text-ink-3">
              <div className="flex flex-wrap gap-x-2">
                {/* Index-qualified key, not the name itself: `pendingTeamNames`
                    is not deduplicated, and legacy rows written before
                    NEO-208 can carry the same typed name twice. A bare
                    `key={name}` then hands React duplicate sibling keys —
                    a dev-mode warning, and the second entry silently
                    dropped/mis-reconciled in the render. This list is
                    read-only and never reordered, so the index is a stable
                    identity here. */}
                {card.pendingTeamNames!.map((name, index) => (
                  <span key={`${index}-${name}`}>
                    {name}{" "}
                    {/* a11y: `text-ink-3`, the container's own role (two
                        lines up), which clears WCAG 1.4.3's 4.5:1 on this
                        panel in both modes. To dim this relative to the
                        name, use weight or size, never a paler ink. */}
                    <span className="text-ink-3">
                      (unconfirmed)
                    </span>
                  </span>
                ))}
              </div>
              {/* Same a11y note as above: text-ink-3 clears 4.5:1 on this
                  panel in both modes. */}
              <p className="mt-0.5 text-[11px] text-ink-3">
                Typed on the card before it was linked — resolves at the next
                sync, or pick a team to replace it.
              </p>
            </div>
          )}
          <TeamPicker
            value={teamIds}
            onChange={(next) => void saveTeams(next)}
            sportId={ancestorSportId}
            contextOptionId={contextOptionId}
            noTeam={{
              value: noTeamOn,
              onChange: (next) => void saveNoTeam(next),
              label: NO_TEAM_LABELS.card,
            }}
          />
          <FieldFeedback
            busy={teamsPending !== null || noTeamPending !== null}
            error={teamsError}
            errorId={teamsErrorId}
          />
        </div>
      )}

      {/* NEO-569: the card's league, directly under the teams it is
          settled from. Writes only `leagueId`, through the same
          commitField as every field here. */}
      {has("league") && (
        <CardLeagueRow
          key={`card-league-${card._id}`}
          cardId={card._id}
          onCommit={(leagueId) =>
            commitField(
              { leagueId },
              leagueId === null ? "Cleared League" : "Saved League",
            )
          }
        />
      )}

      {/* NEO-693 — Attributes sit ABOVE the title on purpose. A chip toggle
          changes the title block under it (the "Left out to fit" line comes
          and goes, the "Title built from" chips re-wrap), so anything below
          the title moved under the cursor and the next click missed. Nothing
          above this row changes when a chip is toggled, so it stays put. */}
      {has("attributes") && (
        <div>
          <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            <span>Card attributes</span>
            {/* The busy state in words as well as the dimmed chips: a
                disabled-looking pill is a colour-only signal, and this row is
                the one control here with no text field to carry a note. */}
            {attributesBusy && <span className="normal-case">Saving…</span>}
          </div>
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Card attributes"
            aria-busy={attributesBusy || undefined}
            aria-describedby={
              attributesError ? attributesErrorId : undefined
            }
          >
            {CARD_ATTRIBUTES.map(renderChip)}
            {readOnlyTokens.map((token) => {
              const spoken = readOnlyTagSrSuffix(knownTags, token);
              return (
                <span
                  key={token}
                  title={readOnlyTagTitle(knownTags, token)}
                  className={readOnlyTagClass(knownTags, token)}
                >
                  {readOnlyTagText(knownTags, token)}
                  {spoken && <span className="sr-only">{spoken}</span>}
                </span>
              );
            })}
          </div>
          {/* NEO-743 (Jason, 2026-12-07) — the newer chips sit below the
              established ones, under a smaller, quieter heading, and are
              always shown. Same chips, same toggles: only their place moved. */}
          <div className="mt-3 mb-1 text-[10px] uppercase tracking-wide text-ink-3">
            Subset attributes
          </div>
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Subset attributes"
            aria-busy={attributesBusy || undefined}
            aria-describedby={
              attributesError ? attributesErrorId : undefined
            }
          >
            {SUBSET_CODE_ATTRIBUTES.map(renderChip)}
            {subsetChips.map(renderChipToggle)}
          </div>
          <FieldFeedback
            busy={false}
            error={attributesError}
            errorId={attributesErrorId}
          />
          {/* NEO-693 — what the error is. Present only while ERR or UER is
              on; the text lives in `cardError`, never in the chip. a11y
              (WCAG 2.5.3): the caption is a visual label with no `htmlFor`
              (the Input primitive never emits an id, same as the Variation
              of field below), so the input's `aria-label` repeats the
              caption word for word. */}
          {traits.error && (
            <div className="mt-2">
              <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
                Error on the card
              </label>
              <Input
                bare
                {...errorField.inputProps}
                ref={(el: HTMLInputElement | null) => {
                  errorFieldMountedRef.current = el !== null;
                  errorField.inputProps.ref(el);
                }}
                type="text"
                readOnly={errorField.busy}
                aria-busy={errorField.busy || undefined}
                aria-invalid={errorField.error ? true : undefined}
                aria-describedby={errorField.error ? errorErrorId : undefined}
                className={`${fieldClass("cardError")} w-full p-1.5 text-sm`}
                placeholder="e.g. Wrong birth year"
                aria-label="Error on the card"
              />
              <FieldFeedback
                busy={errorField.busy}
                error={errorField.error}
                errorId={errorErrorId}
              />
            </div>
          )}
          {/* NEO-743 (Jason, 2026-12-07), NEO-793 (Jason, 2026-12-10) — where
              this card can be listed, replacing the read-only "BSC only" /
              "SL only" pills. Status only: nothing here is pressed and
              nothing is stored. BSC is on when the card carries a BSC link;
              eBay and MySlabs are always on, because this drawer is the
              admin's catalogue view (MySlabs has no card-level link; its
              holds belong to inventory). Jason: "Just green is on and not
              colored is off." The chip shows only its name; the state is
              a green fill + border + text when on, and an unfilled dashed
              grey chip when off (the fill, not just the border style, is the
              non-text cue: WCAG 1.4.1); sr-only ", on" / ", off" for the rest,
              after the long form (name, long form, state). The fill is the
              same selected-chip tint as ChecklistSourceFilter. */}
          <div className="mt-3 mb-1 text-[10px] uppercase tracking-wide text-ink-3">Listable</div>
          <MarketplaceChips
            label="Listable"
            items={MARKETPLACE_SITES.map(({ key, label, fullName, srLongForm }) => ({
              key,
              label,
              fullName,
              ...(srLongForm ? { srLongForm } : {}),
              state: (key === "bsc" ? Boolean(card.platformData?.bsc) : true) ? "on" : "off",
            }))}
          />
        </div>
      )}

      {/* Per-card feature overrides (persists immediately via setCardFeature).
          Kept directly under the attributes (Jason, 2026-12-09) so the
          collapsed "Show features" link reads as their "more" link. */}
      {has("features") && (
        <div>
          <CardFeaturesEditor
            cardChecklistId={card._id}
            cardFeatures={card.features}
            ancestorSport={ancestorSport}
            // a11y (audit fix, NEO-216/217): route into this drawer's own
            // single toast region rather than adding a second one — see
            // CardFeaturesEditor's `onFieldSaved` doc comment.
            onFieldSaved={announce}
          />
        </div>
      )}

      {/* Listing title + description (marketplace-agnostic).

          NEO-101: the header row is a <div>, not the <label> it used to be,
          because Regenerate lives in it and a <button> inside a <label> is
          a click-target fight. Nothing is lost: the label carried no
          `htmlFor` and never wrapped the input, so the field's accessible
          name has always come from its `aria-label` — which is also the
          handle every Maestro flow taps (`id: "Card title"`), so it and the
          field's position in the drawer are both unchanged. */}
      {has("title") && (
        <div>
          <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            <span>Card title</span>
            <span className="flex items-center gap-2">
              <TitleLengthMeter length={titleLength} />
              <button
                type="button"
                onClick={() => preview.request(titleIsEdited())}
                // a11y (2.5.3, audit fix): the visible text also becomes
                // "Rebuilding…"/"Replace?", neither a substring of a fully
                // static name. "Replace?" is kept as the fixed string on
                // purpose — this exact query
                // (`getByLabelText("Regenerate card title")`) is asserted
                // while `confirming` is true in
                // CardDetailPanel.titleLimits.test.tsx, so changing it here
                // would desync from that locked test. The confirm text
                // below (already wired via aria-describedby) covers the
                // gap for screen-reader users.
                aria-label={
                  preview.loading ? "Regenerate card title — rebuilding" : "Regenerate card title"
                }
                aria-describedby={
                  preview.confirming ? `${uid}-regen-confirm` : undefined
                }
                // a11y (1.4.3, audit fix): the neon blue as text role —
                // #00C2FF in dark (6.44:1 on the raised surface), deepened
                // in light, where #00C2FF alone is 2.28:1 on white.
                // inline-flex + min-h-6: the 10px label alone is a 15px-tall target;
                // SC 2.5.8 needs 24px (axe target-size).
                className="inline-flex min-h-6 items-center rounded px-1 uppercase tracking-wide text-neon-blue-text underline decoration-dotted hover:text-ink focus-outline"
              >
                {preview.loading
                  ? "Rebuilding…"
                  : preview.confirming
                    ? "Replace?"
                    : "Regenerate"}
              </button>
            </span>
          </div>
          {/* NEO-535: a wrapping one-line field, the Card titles step's
              shape, so the whole title is in view on a phone. Enter still
              saves (the hook's default), and a pasted line break reads as
              a space: a title is one line. */}
          <Textarea
            bare
            {...titleInputProps}
            ref={(el) => {
              titleHookRef(el);
              titleInputRef.current = el;
            }}
            rows={2}
            onChange={(e) => {
              const flat = oneLine(e.target.value);
              if (flat !== e.target.value) e.target.value = flat;
              setTitleText(flat);
              // Typing is the operator changing their mind about replacing
              // the draft — drop the pending confirm rather than leaving a
              // second click armed against text they just wrote.
              preview.cancelConfirm();
            }}
            readOnly={titleField.busy}
            aria-busy={titleField.busy || undefined}
            // No maxLength, deliberately: it would silently swallow the tail
            // of a pasted title, and an over-length title the operator cannot
            // SEE is one they cannot fix. Let it overflow and say so.
            className={`${fieldClass("cardTitle")} block w-full resize-none p-1.5 text-sm [field-sizing:content] ${OVER_FIELD_CLASS}`}
            placeholder="Listing title reused across marketplaces"
            aria-label="Card title"
            aria-invalid={titleState.over || Boolean(titleField.error) || undefined}
            {...overFieldProps(titleState.over)}
            aria-describedby={
              [
                titleState.over ? titleAlertId : null,
                titleField.error ? titleErrorId : null,
                // NEO-535: a wrapping field reads as one where Enter makes
                // a new line; the hint says Enter saves.
                titleHintId,
              ]
                .filter(Boolean)
                .join(" ")
            }
          />
          <TitleLengthAlert id={titleAlertId} length={titleLength} />
          <FieldFeedback
            busy={titleField.busy}
            error={titleField.error}
            errorId={titleErrorId}
          />
          {preview.confirming && (
            <p
              id={`${uid}-regen-confirm`}
              role="status"
              aria-atomic="true"
              // a11y (1.4.3, audit fix): the same text role as the
              // Regenerate button above, for the same reason.
              className="mt-1 text-[10px] text-neon-blue-text"
            >
              Regenerate again to replace the title you have typed.
            </p>
          )}
          {/* NEO-535: read from the text in the field now, so retyping a
              cut word takes it off the list. NEO-665: one purple pill each. */}
          <LeftOutPills items={titleLeftOut} className="mt-1" />
          {preview.chips.length > 0 && (
            // What the title was built from. Plain text, never links: a card's
            // variation text is operator- and marketplace-sourced content, so
            // it is something to read, not something to follow.
            <ul
              aria-label="Title built from"
              className="mt-1.5 flex flex-wrap gap-1"
            >
              {preview.chips.map((chip, idx) => (
                <li
                  key={`${chip.label}-${chip.value}-${idx}`}
                  // a11y (1.4.3, audit fix): TitleFixer.tsx renders the
                  // same chip. The ink-2 value and ink-3 label clear 4.5:1
                  // on this panel in both modes (NEO-356 roles).
                  className="rounded-full border border-rule-strong bg-raised/60 px-2 py-0.5 text-[10px] text-ink-2"
                >
                  {chipShowsLabel(chip) && (
                    <>
                      <span className="uppercase tracking-wide text-ink-3">
                        {chip.label}
                      </span>
                      {" "}
                    </>
                  )}
                  {chip.value}
                </li>
              ))}
            </ul>
          )}
          <p id={titleHintId} className="text-[10px] text-ink-3 mt-1">
            Enter saves it. Stored once and reused by every marketplace listing.
          </p>
        </div>
      )}

      {has("description") && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Card description
          </label>
          <Textarea
            bare
            {...descriptionInputProps}
            ref={(el) => {
              descriptionHookRef(el);
              descriptionInputRef.current = el;
            }}
            rows={3}
            readOnly={descriptionField.busy}
            aria-busy={descriptionField.busy || undefined}
            aria-invalid={descriptionField.error ? true : undefined}
            aria-describedby={
              [descriptionHintId, descriptionField.error ? descriptionErrorId : null]
                .filter(Boolean)
                .join(" ") || undefined
            }
            // a11y (audit fix, NEO-216/217): the shortcut this field
            // actually listens for (see `enterCommit: "modEnter"` above) —
            // a bare Enter is a newline here, unlike every other field in
            // this drawer where Enter commits. `aria-keyshortcuts` is the
            // ARIA-native way to expose that to AT that support it; the
            // visible hint below (wired via aria-describedby) covers
            // everyone else.
            aria-keyshortcuts="Control+Enter Meta+Enter"
            className={`${fieldClass("cardDescription")} w-full p-1.5 text-sm resize-y`}
            placeholder="Listing description reused across marketplaces"
            aria-label="Card description"
          />
          {/* a11y (audit fix): text-ink-3 clears WCAG 1.4.3's 4.5:1 on
              this panel in both modes, matching FieldFeedback's own
              busy-text two lines below. */}
          <p
            id={descriptionHintId}
            className="mt-1 text-[10px] text-ink-3"
          >
            Enter adds a line break. ⌘/Ctrl+Enter or leaving the field saves.
          </p>
          <FieldFeedback
            busy={descriptionField.busy}
            error={descriptionField.error}
            errorId={descriptionErrorId}
          />
        </div>
      )}

      {/* NEO-367 — Notes: NB's own facts about the card ("short print,
          about 1:120 packs"). NEO-773: the listing description states them; no sync writes them. */}
      {has("notes") && (
        <div>
          <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            <label htmlFor={notesId}>Notes</label>
            <NotesLengthMeter length={notesLength} />
          </div>
          <Textarea
            bare
            id={notesId}
            {...notesInputProps}
            ref={(el) => {
              notesHookRef(el);
              notesInputRef.current = el;
            }}
            rows={2}
            onChange={(e) => setNotesLength(e.target.value.length)}
            readOnly={notesField.busy}
            aria-busy={notesField.busy || undefined}
            aria-invalid={notesField.error ? true : undefined}
            aria-describedby={
              [notesHintId, notesField.error ? notesErrorId : null]
                .filter(Boolean)
                .join(" ") || undefined
            }
            aria-keyshortcuts="Control+Enter Meta+Enter"
            className={`${fieldClass("cardNotes")} w-full p-1.5 text-sm resize-y`}
            placeholder="e.g. Short print, about 1:120 packs"
            aria-label="Card notes"
          />
          <p id={notesHintId} className="mt-1 text-[10px] text-ink-3">
            Facts about this card, shown to collectors and in the listing description. Enter adds a line break. ⌘/Ctrl+Enter or leaving the field saves.
          </p>
          <FieldFeedback
            busy={notesField.busy}
            error={notesField.error}
            errorId={notesErrorId}
          />
        </div>
      )}

      {/* Print run / autograph. Autographed is the same features.autographed
          control CardFeaturesEditor uses elsewhere (via the shared
          CardFeatureRow), promoted to always-visible here instead of
          hidden behind "Show features" — this used to be a separate
          free-text autographType input with its own On-Card/Sticker/Cut
          vocabulary, disagreeing with this dropdown's None/On Card/
          Sticker/Label options. Removed in favor of one control. */}
      {has("printRun") && (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
              Print run (/N)
            </label>
            <Input
              bare
              {...printRunField.inputProps}
              type="number"
              readOnly={printRunField.busy}
              aria-busy={printRunField.busy || undefined}
              aria-invalid={printRunField.error ? true : undefined}
              aria-describedby={
                printRunField.error ? printRunErrorId : undefined
              }
              className={`${fieldClass("printRun")} w-full p-1.5 text-sm`}
              placeholder="e.g. 99"
              aria-label="Print run"
              // 1, not 0: a print run of zero is not a card. Clearing the
              // field is how "not numbered" is expressed — see PRINT_RUN_MESSAGE.
              // `max` mirrors the server's own bound so the browser's stepper
              // cannot walk past a value the mutation would refuse.
              min={1}
              max={PRINT_RUN_MAX}
              step={1}
            />
            <FieldFeedback
              busy={printRunField.busy}
              error={printRunField.error}
              errorId={printRunErrorId}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
              Print run (not numbered)
            </label>
            <Input
              bare
              {...unnumberedPrintRunField.inputProps}
              type="number"
              readOnly={unnumberedPrintRunField.busy}
              aria-busy={unnumberedPrintRunField.busy || undefined}
              aria-invalid={unnumberedPrintRunField.error ? true : undefined}
              aria-describedby={
                unnumberedPrintRunField.error
                  ? unnumberedPrintRunErrorId
                  : undefined
              }
              className={`${fieldClass("unnumberedPrintRun")} w-full p-1.5 text-sm`}
              placeholder="e.g. 25812"
              aria-label="Print run (not numbered)"
              min={1}
              max={PRINT_RUN_MAX}
              step={1}
            />
            <FieldFeedback
              busy={unnumberedPrintRunField.busy}
              error={unnumberedPrintRunField.error}
              errorId={unnumberedPrintRunErrorId}
            />
          </div>
          {traits.autograph && (
            <CardFeatureRow
              feat={AUTOGRAPHED_FEATURE}
              cardValue={card.features?.autographed}
              onSave={async (value) => {
                await setCardFeature({
                  cardChecklistId: card._id,
                  key: "autographed",
                  value,
                });
                // a11y (audit fix, NEO-216/217): this row was silent — see
                // CardFeaturesEditor's `onFieldSaved` doc comment for why
                // that matters now that "None" is a real, clearable outcome.
                // This is a `toggleOptions` field (see AUTOGRAPHED_FEATURE):
                // its off-value is `options[0]` ("None"), never "" — unlike
                // the text/select rows, which spell "cleared" as "". Reads
                // `options[0]` rather than hardcoding "None" to match
                // ToggleOptionsValueControl's own `offValue` derivation
                // exactly (see CardFeaturesEditor's identical check).
                announce(
                  value === (AUTOGRAPHED_FEATURE.options?.[0] ?? "")
                    ? "Cleared Autographed"
                    : "Saved Autographed",
                );
              }}
            />
          )}
        </div>
      )}

      {has("variation") && (
        <div>
          {/* NEO-101: warn-only. This is the field most likely to be sent as
              a marketplace item-specific value, which caps at 65 — but which
              NB field maps to which aspect is not settled, so the counter
              tells the truth and the save goes through either way. */}
          <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            <span>Variation</span>
            <TitleLengthMeter
              length={variationLength}
              max={ASPECT_VALUE_MAX}
            />
          </div>
          <Input
            bare
            {...variationInputProps}
            ref={(el) => {
              variationHookRef(el);
              variationInputRef.current = el;
            }}
            type="text"
            onChange={(e) => setVariationLength(e.target.value.length)}
            readOnly={variationField.busy}
            aria-busy={variationField.busy || undefined}
            className={`${fieldClass("cardVariation")} w-full p-1.5 text-sm ${OVER_FIELD_CLASS}`}
            placeholder="e.g. Gold Refractor"
            aria-label="Card variation"
            aria-invalid={variationField.error ? true : undefined}
            // Advisory past 65 (it still saves): pink box, no `aria-invalid`.
            {...overFieldProps(variationLength > ASPECT_VALUE_MAX)}
            aria-describedby={
              [
                variationLength > ASPECT_VALUE_MAX ? variationAlertId : null,
                variationField.error ? variationErrorId : null,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
          />
          <TitleLengthAlert
            id={variationAlertId}
            length={variationLength}
            max={ASPECT_VALUE_MAX}
            what="Variation"
            blocking={false}
          />
          <FieldFeedback
            busy={variationField.busy}
            error={variationField.error}
            errorId={variationErrorId}
          />
        </div>
      )}

      {/* NEO-189 — which card this one is a variation OF.

          The import derives this from the card number (BSC suffixes it,
          SportLots brackets the description), but that cannot cover a
          variation whose number shares no stem with its parent, or a set
          being built by hand. This is the escape hatch, and the only way a
          custom set gets variations at all.

          A CARD NUMBER, not a picker. A checklist runs to hundreds of
          cards, so a dropdown would be hundreds of options to scroll and
          toggle pills are not an option at that size. The operator already
          thinks "this is a variation of #1" — typing 1 is both faster and
          how they hold the problem. It is also keyboard-first, which this
          app requires.

          A choice made here is marked manual and the next sync leaves it
          alone — see setCardVariationParent. */}
      {has("variationOf") && (
        <div>
          {/* a11y: no `htmlFor` here — the Input primitive deliberately
              never emits its own `id` (see components/primitives/Input.tsx)
              because Maestro's resource-id falls back to aria-label when no
              id is set, and `.maestro/flows/set-selector/
              variation-link-group-and-unlink.yaml` targets this exact field
              by its aria-label text. Adding an id to satisfy `htmlFor` would
              switch Maestro's resource-id to that id and break the flow, so
              this label stays a purely visual caption — same pattern every
              other field in this panel already uses — and the input's own
              `aria-label` below carries the accessible name instead. */}
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Variation of
          </label>
          {parentCard ? (
            <div className="flex items-center gap-2">
              <span className="text-sm flex-1 truncate">
                #{parentCard.cardNumber} {parentCard.cardName}
              </span>
              <NeonButton
                ref={clearButtonRef}
                type="button"
                variant="negative"
                outline
                size="1"
                onClick={() => void applyVariationParent("")}
                aria-label="Clear variation parent"
              >
                Clear
              </NeonButton>
            </div>
          ) : (
            <Input
              bare
              ref={parentInputRef}
              type="text"
              value={parentNumber}
              onChange={(e) => setParentNumber(e.target.value)}
              onBlur={() => void applyVariationParent(parentNumber)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void applyVariationParent(parentNumber);
                }
              }}
              className="w-full p-1.5 text-sm"
              placeholder="Card number, e.g. 1"
              aria-label="Card number this one is a variation of"
            />
          )}
          {parentError && (
            // a11y: the error ink is neon pink (`notice-danger-ink` IS
            // `neon-pink-text`, NEO-606). On this panel's `raised` surface
            // it reads 4.55:1 in dark and 5.92:1 in light; it would miss on
            // a row or chip tile (`TEXT_NEVER_ON`).
            <p className="text-xs text-notice-danger-ink mt-1" role="alert">
              {parentError}
            </p>
          )}
          {/* a11y: the only feedback a screen reader gets that the link
              (or clear) actually committed — see the effect that sets this
              and moves focus, above. `aria-live="polite"` rather than
              `role="alert"` because this is a success confirmation, not
              something demanding interruption. */}
          {parentStatus && !parentError && (
            <p
              className="text-xs text-ink-2 mt-1"
              role="status"
              aria-live="polite"
            >
              {parentStatus}
            </p>
          )}
        </div>
      )}

      {/* Players */}
      {has("players") && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Players
          </label>
          <PlayerPicker
            value={playerIds}
            onChange={(next) => void savePlayers(next)}
            sportId={ancestorSportId}
          />
          {/*
            NEO-706, NEO-742 — the names the card's players printed, edited in
            place. The pencil edits the players only, never `cardName`. Saving
            writes the names as waiting, links the ones a single player answers
            to, and rebuilds the title and description.
          */}
          <div className="mt-1 flex flex-wrap items-start gap-x-2 gap-y-1">
            {!namesEditing && playerNamesText ? (
              <p className="min-w-0 text-sm text-ink wrap-anywhere">
                {playerNamesText}
              </p>
            ) : null}
            <InlineTextEdit
              currentValue={playerNamesText}
              editLabel="Edit names"
              fieldLabel="Names on this card"
              describeError={(e) =>
                userFacingMessage(e, "Couldn't save the names. Try again.")
              }
              onBusyChange={setNamesEditing}
              onSave={async (text) => {
                const before = playerNamesText;
                const { linked } = await editCardNames({
                  cardId: card._id,
                  text,
                });
                setNamesSaved({ cardId: card._id, before, after: text });
                setApplyError(null);
                const notes = linked.map(linkedNameNote);
                announce(
                  notes.length > 0
                    ? `Saved names. ${notes.join(" ")}`
                    : "Saved names",
                );
              }}
            />
            {swappedCardName ? (
              <NeonButton
                variant="secondary"
                size="1"
                type="button"
                aria-disabled={applying || undefined}
                aria-describedby={applyErrorMessage ? applyErrorId : undefined}
                onClick={() => void applyToCardName()}
              >
                Apply to card name
              </NeonButton>
            ) : null}
          </div>
          {applyErrorMessage ? (
            <p id={applyErrorId} role="alert" className="mt-1 text-xs text-neon-pink-text">
              {applyErrorMessage}
            </p>
          ) : null}
          {/*
            NEO-254 — what the card actually says, when that is not what the
            player is filed under.

            Shown only on a difference: on the overwhelming majority of cards
            the two match, and repeating the name under itself would be noise
            on every row. Read-only — the printed name is a fact about the
            card, not a field to edit here; correcting a mis-linked player is
            what the picker above is for.
          */}
          {printedNameNotes.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {printedNameNotes.map((note) => (
                <li key={note.playerId} className="text-[11px] text-ink-3">
                  As printed: {note.nameOnCard}
                </li>
              ))}
            </ul>
          )}
          <FieldFeedback
            busy={playersPending !== null}
            error={playersError}
            errorId={playersErrorId}
          />
        </div>
      )}

      {/* NEO-528 — Also on this card: the second PlayerPicker in this drawer,
          so every name it renders is reworded apart from the one above
          (`ALSO_PICTURED_PICKER_LABELS`). The hint is the trigger's
          description, so a keyboard user hears what the field is for on
          the control they land on. */}
      {has("alsoPictured") && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            {ALSO_ON_THIS_CARD_HEADING}
          </label>
          <PlayerPicker
            value={alsoPicturedIds}
            onChange={(next) => void saveAlsoPictured(next)}
            sportId={ancestorSportId}
            labels={ALSO_PICTURED_PICKER_LABELS}
            ariaDescribedBy={
              alsoError ? `${alsoHintId} ${alsoErrorId}` : alsoHintId
            }
          />
          <p id={alsoHintId} className="mt-1 text-[11px] text-ink-3">
            {ALSO_PICTURED_HINT}
          </p>
          <FieldFeedback
            busy={alsoPending !== null}
            error={alsoError}
            errorId={alsoErrorId}
          />
        </div>
      )}

      {/* Inherited from set (read-only) — where this card was printed.
          Cross-release membership is additive and lives in "Also appears
          in" below; these levels are never overridden per-card. */}
      {has("inherited") && inheritedLevels.length > 0 && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Inherited from set
          </label>
          <dl className="rounded border border-rule-strong divide-y divide-rule-strong">
            {inheritedLevels.map((lvl) => (
              <div
                key={lvl.level}
                className="flex items-center justify-between px-2.5 py-1.5 text-xs"
              >
                <dt className="text-ink-3">{LEVEL_LABEL[lvl.level]}</dt>
                <dd className="text-ink-3 truncate ml-3">
                  {lvl.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {/* NEO-21: guest sets this card also completes. Unlinking here drops
          only the junction row — the card itself stays in the set it was
          printed in, which is why this is separate from any delete. */}
      {has("crossListings") && crossListings && crossListings.length > 0 && (
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-ink-3 mb-1">
            Also appears in
          </label>
          <ul className="rounded border border-rule-strong divide-y divide-rule-strong">
            {crossListings.map((link) => (
              <li
                key={link._id}
                className="flex items-center justify-between px-2.5 py-1.5 text-xs gap-3"
              >
                <span className="text-ink-3 truncate">
                  {link.setLabel}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void removeCrossListing({ crossListingId: link._id });
                  }}
                  aria-label={`Unlink card from ${link.setLabel}`}
                  title="Remove this card from that set — the card itself is not deleted"
                  className="px-2 py-0.5 rounded text-neon-pink-text hover:bg-neon-pink/10 border border-transparent hover:border-neon-pink-text/50 shrink-0"
                >
                  Unlink
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Images (bottom). NEO-381 (NEO-646): the card's stock photos, added,
          turned, cropped, swapped and removed here; the old imageUrls show
          read-only while the card has none. */}
      {has("images") && (
        <CatalogPhotosField
          cardId={card._id}
          label={[card.cardNumber && `#${card.cardNumber}`, card.cardName].filter(Boolean).join(" ")}
          legacy={card.imageUrls}
          legacyAlt={card.cardName}
        />
      )}
    </div>
  );
}
