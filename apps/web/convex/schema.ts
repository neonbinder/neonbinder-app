import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { rejectedSummaryValidator } from "./lib/extractRejections";
import { fetchFailureKindValidator, fetchLineFailureKindValidator } from "./lib/marketplaceFetchFailure";
import { minorLeagueClassesValidator } from "./lib/leagueClass";
import {
  mlbSyncLastRunValidator,
  mlbSyncHistoryValidator,
  mlbSyncStatePassValidator,
  mlbSyncSuggestionValidator,
} from "./lib/mlbSyncSuggestion";
import { parentClubsValidator } from "./lib/parentClubs";
import { playerSourceSlotValidator } from "./lib/sourceSlots";
import {
  cfbdCallsValidator,
  cfbdStagedBlobValidator,
  collegeHistoryValidator,
  footballCoachHistoryValidator,
  footballSyncPassValidator,
  syncLastRunValidator,
} from "./lib/footballSync/state";
import {
  basketballCoachHistoryValidator,
  basketballLastRunValidator,
  basketballSyncPassValidator,
  wnbaRosterHistoryValidator,
  basketballStagedBlobValidator,
  collegeRosterHistoryValidator,
} from "./lib/basketballSync/state";
import {
  hockeyCoachHistoryValidator,
  hockeyLastRunValidator,
  hockeyRosterHistoryValidator,
  hockeySyncPassValidator,
} from "./lib/hockeySync/state";
import { npbSyncPassValidator } from "./lib/npbSync/state";
import {
  soccerHeldPersonValidator,
  soccerLeagueSeasonValidator,
  soccerSyncPassValidator,
} from "./lib/soccerSync/state";
import { cflSyncPassValidator } from "./lib/cflSync/state";
import { tidyLookupEnrichmentValidator } from "./lib/tidyLookupEnrichment";
import { stintRoleValidator } from "./lib/stintRole";

/**
 * NEO-356 — the collector's saved theme preference, shared by the schema and
 * by convex/userProfile.ts's `getUserProfile` returns and the two write args.
 * Defined once so the stored shape and the wire shapes cannot drift apart
 * (the light | dark literal used to be copied three times). "system" follows
 * the OS `prefers-color-scheme`; an absent value means the same thing. The
 * client mirror of the union is `ThemePreference` in src/theme/theme-mode.ts.
 */
export const themePreferenceValidator = v.union(
  v.literal("light"),
  v.literal("dark"),
  v.literal("system"),
);

/**
 * NEO-374 — where My Collection opens: on All (the default; absent means
 * this) or on the binder the collector last picked.
 */
export const binderOpenPreferenceValidator = v.union(
  v.literal("all"),
  v.literal("last"),
);

/**
 * NEO-118 — a postal address, shared by the schema and by convex/shipping.ts's
 * query `returns` / mutation `args`. Defined once and exported so the stored
 * shape and the wire shape cannot drift apart; the matching TypeScript
 * interface is `PostalAddress` in lib/shipping/address.ts.
 *
 * `country` is stored even though it is always "US" today — see the note on
 * PostalAddress for why it is carried from the start.
 */
export const postalAddressValidator = v.object({
  name: v.string(),
  company: v.optional(v.string()),
  line1: v.string(),
  line2: v.optional(v.string()),
  city: v.string(),
  state: v.string(),
  postalCode: v.string(),
  country: v.string(),
});

/**
 * NEO-121 — one USPS scan as EasyPost reports it, normalised at the browser
 * service boundary (`tracking_details[]` → this shape, `datetime` → ms).
 * Exported so the stored shape, the browser service's response typing, and
 * `shipmentTracking.applyTrackerSnapshot`'s args cannot drift apart.
 *
 * `message` is USPS's own wording ("Origin Primary Processing", "Delivery")
 * and is rendered as TEXT, never HTML. Every string here is truncated by
 * `applyTrackerSnapshot` before it is stored — see `labelPurchases` below.
 */
export const trackingScanValidator = v.object({
  at: v.number(),          // scan time in ms
  status: v.string(),      // EasyPost scan status, verbatim
  message: v.string(),     // USPS's own message, verbatim
  // The whole location is optional: EasyPost omits `tracking_location`
  // entirely on some scans, and omits individual parts on others.
  city: v.optional(v.string()),
  state: v.optional(v.string()),
  zip: v.optional(v.string()),
  country: v.optional(v.string()),
});

/**
 * NEO-121 — a whole tracker as of one moment: what a `tracker.created` /
 * `tracker.updated` webhook event carries, and what `GET /shipments/:id`
 * returns for a bought shipment. Exported for convex/postage.ts,
 * convex/shipmentTracking.ts, and the browser service response typing.
 *
 * `updatedAt` is the monotonic guard: a snapshot is applied only when it is
 * strictly newer than the row's `trackerUpdatedAt`, which makes out-of-order
 * and duplicate webhook deliveries no-ops. `scans` is the FULL list every
 * time — EasyPost resends the whole history — so applying a snapshot is a
 * replace, not a merge.
 */
export const trackerSnapshotValidator = v.object({
  trackerId: v.string(),                        // trk_…
  status: v.string(),                           // EasyPost status enum, verbatim
  statusDetail: v.optional(v.string()),
  updatedAt: v.number(),                        // EasyPost updated_at, ms
  lastScanAt: v.optional(v.number()),           // newest scan's `at`
  estDeliveryAt: v.optional(v.number()),
  publicTrackingUrl: v.optional(v.string()),    // https only
  scans: v.array(trackingScanValidator),        // oldest → newest, full list
});

/**
 * NEO-137 — a card's identity on one marketplace, plus which of its parent
 * row's mapping SLOTS that identity came from. Exported so the stored shape
 * and every wire shape that carries it cannot drift apart.
 *
 * See `cardChecklist.platformData` below and convex/platformSlots.ts.
 */
export const cardPlatformRefValidator = v.object({
  ref: v.string(),
  // Absent when the ref cannot be attributed to any set attached to this
  // card's parent row. The ref is still the card's marketplace identity and
  // must never be dropped for want of a source — an unattributed ref is
  // reported, the same way an orphaned one is. It simply cannot participate
  // in sync-by-set until an operator attaches the set it came from.
  src: v.optional(v.string()),
});

export const cardPlatformDataValidator = v.object({
  bsc: v.optional(cardPlatformRefValidator),
  sportlots: v.optional(cardPlatformRefValidator),
});

/**
 * WIRE form of the same thing: `setId` is the marketplace set id, not a slot.
 *
 * Clients and adapters know nothing about slots — a slot only has meaning
 * relative to one `selectorOptions` row. `commitCardChecklist` resolves
 * `setId` to a slot on the card's own parent row, allocating one if that set
 * is not attached there yet. That keeps the invariant simple: a stored card's
 * `src` ALWAYS names a slot on its own parent.
 */
export const cardPlatformWireRefValidator = v.object({
  ref: v.string(),
  setId: v.optional(v.string()),
});

export const cardPlatformWireDataValidator = v.object({
  bsc: v.optional(cardPlatformWireRefValidator),
  sportlots: v.optional(cardPlatformWireRefValidator),
});

export const selectorOptionLevelValidator = v.union(
  v.literal("sport"),
  v.literal("year"),
  v.literal("manufacturer"),
  v.literal("setName"),
  v.literal("variantType"),
  v.literal("insert"),
  v.literal("parallel"),
);

/**
 * NEO-137 phase 0 — the `selectorOptions` document fields, defined once and
 * exported so every hand-written `returns` validator can be built FROM the
 * schema instead of re-listing it.
 *
 * Several queries used to enumerate these fields by hand
 * (`getSelectorOptions`, `getSelectorOptionById`,
 * `getInsertTreeByVariantType`). Convex validates `returns` STRICTLY, so every
 * field added to the table had to be copied into each of them or the query would
 * throw `Object contains extra field '<name>'` at runtime for any row carrying
 * it. That is exactly how `getInsertTreeByVariantType` came to be missing
 * `platformLabels`, `primaryPlatformId` and `sportConfig` — it broke Group
 * Parallels in prod for every reconciled row, the second occurrence of the
 * same bug after `sportConfig` (NEO-96).
 *
 * Deriving the validator from this object makes that drift structurally
 * impossible: a new field is in the `returns` of every one the moment it is in
 * the table. See `selectorOptionDocValidator` in convex/selectorOptions.ts.
 */
/**
 * NEO-239 — the `metadata` FIELDS, exported so every validator that speaks
 * metadata is BUILT from this one definition.
 *
 * Same lesson as `selectorOptionFields` above, learned the same way. Four
 * places re-typed this three-field object by hand — `getAncestorChain`'s
 * `returns`, `storeReconciledOptions`' args, `setVariantTypePlatformData`'s
 * args and the since-deleted `updateSelectorOptionMetadata`'s args — and
 * when NEO-239 added `isBase` to the table, `getAncestorChain` started
 * throwing `Object contains extra field 'isBase'` for every chain containing
 * a Base row. Server-side, so the SetSelector page error-boundaried the
 * moment the flag existed: the seed flow synced variant types, the flag was
 * written correctly, and the NEXT query to walk that chain took the page
 * down.
 *
 * A required-object caller writes `v.object(selectorOptionMetadataFields)`;
 * an optional one uses `selectorOptionFields.metadata`. Neither re-lists a
 * field, so the next addition here reaches every READER for free.
 *
 * NEO-291 — WRITERS are a different matter. No public mutation takes this
 * whole object from a client any more: `updateSelectorOptionMetadata` is
 * gone, `storeReconciledOptions` admits only `cardNumberPrefix` on the wire
 * (deliberately a hand-narrowed validator, so a client cannot send a role),
 * and each remaining key has its own owner —
 *   cardNumberPrefix  `setSelectorOptionCardNumberPrefix` (operator-typed)
 *   isBrandUnknown    `ensureBrandUnknownRow` (minted or adopted by the
 *                     manufacturer and set syncs) / `backfillBrandUnknownRole`
 *   setNamePrefix     the manufacturer row's value at creation
 *                     (`storeSelectorOptions`, `addCustomSelectorOption`),
 *                     then `setSelectorOptionSetNamePrefix` (operator-typed)
 *                     and the one-shot `backfillBrandPrefixAndUnknownName`;
 *                     never on a row carrying `isBrandUnknown`
 *   brandSetByOperator  the attributes panel's move control
 *                     (`brandView.moveSetToBrand`); never written by a sync
 */
export const selectorOptionMetadataFields = {
  cardNumberPrefix: v.optional(v.string()),   // e.g. "DK-" for Diamond Kings
  /**
   * NEO-272 — "NB has not identified the brand of this row's sets", as an NB
   * ROLE on a `manufacturer` row.
   *
   * The row it lands on is the marketplace's ALL-BRANDS FILTER OPTION, carried
   * as a `manufacturer` row because the brand axis is where a marketplace
   * offers it. "All Brands" is not a brand and never was one: it means "show
   * all cards from all brands". NB keeps it as a row because
   * `syncSetsAcrossManufacturers` needs a parent for a BSC set whose name
   * prefix-matches no real brand, so what hangs off it is exactly the sets
   * whose brand NB has not identified. That is a CURRENT DATA STATE, not a
   * category — those sets are expected to acquire real brands — and this flag
   * records the part the row plays while they have not.
   *
   * Why the name must never reach generated text: a row whose name means "show
   * everything" carries no information about any card beneath it, so composing
   * it into a listing title is worse than wasteful, it is meaningless text in a
   * buyer-facing field. It is not free either — the name spends ten
   * characters of an 80-character budget, eleven with its separator, which is
   * routinely the difference between a title that fits and one the Cards
   * Needing Attention walker flags as cut short.
   *
   * A FIELD, never a name comparison. The name here is a MARKETPLACE FILTER
   * LABEL that NB does not own, so keying NB behaviour on it is precisely the
   * forward dependency product invariant 4 in CLAUDE.md forbids ("NB
   * behaviour is never keyed on a marketplace value or name"); and an
   * operator may rename the row besides. The field is `isBrandUnknown` rather than anything spelled
   * "placeholder" because this repo already spends that word on the unrelated
   * placeholder-CARD upload pipeline (`placeholderJobs`, `placeholderImages`,
   * `convex/placeholderPipeline.ts`).
   *
   * The role is decided ONCE — when `syncSetsAcrossManufacturers` mints the
   * row, or when it first adopts a pre-existing one — and read from here
   * afterwards. Absent means "the brand is known", including on every row
   * written before this field existed; the one-time
   * `backfillBrandUnknownRole` sets it on the existing ones.
   *
   * The flag changes NOTHING else about the row: it is still an ordinary
   * `manufacturer` row, still the parent of its sets, still in the breadcrumb
   * and the manufacturer picker. The only behaviour it drives is that listing
   * generation treats the manufacturer as ABSENT.
   *
   * NEO-237 — the row is now named "Unknown" when NB mints it, and the
   * marketplace's own all-brands option is ROUTED to it rather than stored
   * as a row (see `ensureBrandUnknownRow`). The flag is unchanged: it is
   * still the only thing anything reads.
   */
  isBrandUnknown: v.optional(v.boolean()),
  /**
   * NEO-237 — the SET-NAME PREFIX this manufacturer row owns: "a set whose
   * name starts with this word belongs to this brand", as an NB fact about
   * the row, the same kind of fact as `cardNumberPrefix`.
   *
   * Two things read it, both inside the sync/adapter boundary. The Sync Sets
   * BSC phase files a set that no NB row already holds by id under the brand
   * whose prefix matches its name (`routeBscSets`); and the SportLots adapter
   * narrows the ALL-BRANDS set list — the list SportLots returns when a
   * brand row's SL id is SportLots' own all-brands option — to the sets that
   * start with it (`fetchSetNames`, only when the request's `brd` IS that
   * option; a row with a real SL brand id is never narrowed). Creating a
   * brand, or editing this value, re-homes the prefix-matching sets out of
   * the year's Unknown row (`brandRehome.ts`).
   *
   * A FIELD, never derived from `value` at read time: the row's display
   * value is an operator's to rename and is seeded from a marketplace label,
   * so keying either behaviour on it would be the forward dependency product
   * invariant 4 forbids. It is DEFAULTED from the value ONCE, at creation
   * (`storeSelectorOptions`' manufacturer insert, `addCustomSelectorOption`),
   * and edited afterwards through
   * `setSelectorOptionSetNamePrefix` only. ABSENT means "buckets nothing":
   * a row lacking it (written before this field; the one-shot
   * `backfillBrandPrefixAndUnknownName` fills those) neither claims BSC sets
   * nor narrows anything, and nothing falls back to `value`.
   *
   * Never written on a row carrying `isBrandUnknown`: that row holds the
   * sets whose brand NB has NOT identified, so a prefix on it is a
   * contradiction. Writers trim, drop the key on `""`, and cap at
   * `MAX_SELECTOR_VALUE_LENGTH`. No index — it is read off rows already in
   * hand (a year's manufacturers, an ancestor chain).
   */
  setNamePrefix: v.optional(v.string()),
  /**
   * NEO-294 — "an operator put this set under this brand by hand", as an NB
   * ROLE on a `setName` row. Written by the attributes panel's move control
   * (`brandView.moveSetToBrand`) and by nothing else; read by every
   * AUTOMATIC re-home, where it means exactly one thing: LEAVE THIS ROW
   * WHERE IT IS.
   *
   * Why it has to exist. A move to another brand already survives a sync on
   * its own — the set sync routes id-first and never moves a row that sits
   * under a brand. A move to UNKNOWN does not: the row's name still matches
   * whatever prefix or known-brand entry sent it to that brand in the first
   * place, so the next Sync Sets would quietly take it back and the
   * operator's decision would last until the next run. This flag is the
   * difference between "NB files what nobody has filed" and "NB overrules
   * the operator", and only the first is allowed.
   *
   * The paths that honour it: `rehomeSetsFromBrandUnknown` (a new brand, or
   * an edited prefix, claiming Unknown's sets), `routeBscSets` (the sync's
   * Unknown → brand move, including the NEO-294 known-brand route), and
   * `backfillKnownBrands`. The operator's own move passes
   * `includeOperatorPlaced` and moves the row again, because a second
   * decision is still theirs.
   *
   * Absent means "nobody has placed this row by hand", which is every row
   * written before NEO-294. Never set by a sync, never cleared by one: only
   * the operator writes it, and re-stamping on each move keeps it true.
   */
  brandSetByOperator: v.optional(v.boolean()),
  /**
   * NEO-335 — a SHORTER NAME FOR LISTING TITLES, operator-typed, on a
   * `setName`, `variantType`, `insert` or `parallel` row. "Upper Deck
   * Hologram" in place of "Upper Deck Collector's Choice Hologram Holograms".
   *
   * Read by the listing title generator only: the nearest row up the chain
   * (self first, stopping at the `setName` row) that carries one supplies it,
   * and when the title would otherwise be cut or drop a token the short name
   * REPLACES the set-name + insert-name words in the title's core. Nothing
   * else reads it — not a features key, so it never reaches a card's
   * aspects; never derived from a marketplace value.
   *
   * Writers: `setSelectorOptionListingShortName` (the set attributes panel)
   * and the card-checklist commit (the wizard's Card titles step, patched on
   * the LEAF row before any chunk titles a card). Both trim, drop the key on
   * `""`, refuse control characters and cap at
   * `MAX_LISTING_SHORT_NAME_LENGTH`. Absent means "use the full names".
   * Existing titles are never rewritten when it changes (write-once titles).
   * NEO-535 — one exception: a PARALLEL's Card titles dialog
   * (`parallelCopyTitles.saveTitleFixes`) writes it on the parallel row and
   * rewrites that parallel's still-failing cards with it; see the next field.
   */
  listingShortName: v.optional(v.string()),
  /**
   * NEO-816 — a DISPLAY NAME for a variant, operator-typed, on an `insert` or
   * `parallel` row. What a collector sees in place of the row's full name
   * ("Anime" in place of "Anime Red Refractors (Series One)").
   *
   * Read by the collector-facing labels only (the collection, the shared box,
   * the packing list). Listing titles, finish colour, sort order and grouping
   * keys all stay on the full name; the admin Set Builder keeps full names.
   * Blank until typed by hand: never pre-filled, never derived from the name,
   * never copied down, never written by a sync.
   *
   * Writer: `setSelectorOptionDisplayName` (the set attributes panel), the
   * only door. Trim, drop the key on `""`, refuse control characters, cap at
   * `MAX_DISPLAY_NAME_LENGTH`. Absent means "show the full name". No backfill.
   */
  displayName: v.optional(v.string()),
  /**
   * NEO-535 — when the parallel Card titles dialog last saved
   * `listingShortName` (ms since epoch), and so the run id of the background
   * chain that save started (`parallelCopyTitles.rewriteFailingTitlesPage`).
   * A chain runs only while this still holds its run id AND the box is still
   * the one it writes with, so saving A, then B, then A again leaves one live
   * chain, not two.
   *
   * Written by `saveTitleFixes`, beside the box, and by
   * `tidyCards.applySetNameToTitles` (NEO-645), which starts a chain of its own
   * the same way (two quick saves leave one live chain). Every other writer of
   * `listingShortName` (the attributes panel, the wizard commit, the
   * short-name backfill) spreads `metadata` and leaves it as it is: none of
   * them starts a chain, and a box they change stops the live one by itself.
   * Absent on every row the dialog never saved; no backfill.
   */
  listingShortNameSavedAt: v.optional(v.number()),
  /**
   * NEO-619 — on an INSERT-role row (an insert-level row under an Insert type):
   * the parallels beneath it (its sub-variants) name themselves in a card's
   * title, leaving the insert's name out ("2026 Pulse Aura Aeon Special Gold",
   * not "... Aeon Special Purple Gold"). The insert's own cards still name the
   * insert. One switch covers every parallel beneath it, later ones included.
   *
   * Writer: `setSelectorOptionParallelsNameThemselves` (the set attributes
   * panel), the only door. Reader: `titleChainFacts`, which drops the insert's
   * level and skips the insert's own `listingShortName` for a parallel leaf.
   * An operator choice: never derived, never written by a sync. `true` or
   * absent; off deletes the key. Existing titles are never rewritten when it
   * flips (write-once titles); Regenerate reads the new value.
   */
  parallelsNameThemselves: v.optional(v.boolean()),
  /**
   * NEO-711 — on a card-bearing row (Base variantType, insert, parallel): a card
   * in THIS checklist whose title waits in Tidy Up only because its whole team
   * (resp. its card number) was cut is not a Tidy Up warning. Operator choice;
   * one writer, `titleDrops.setTitleDrop`; never derived, never written by a
   * sync, never copied down (node-only, read live by attention against the
   * card's `listingTitleCutReason`). `true` or absent; off deletes the key.
   * Titles are never rewritten by it.
   */
  dropTeamWhenNecessary: v.optional(v.literal(true)),
  dropNumberWhenNecessary: v.optional(v.literal(true)),
};

export const selectorOptionFields = {
  level: selectorOptionLevelValidator,
  value: v.string(), // Display value (e.g., "Football")
  // NEO-137: the marketplace sets this row maps to, keyed by SLOT rather than
  // held as a bare list. A row's cards point back here by slot key instead of
  // repeating a full BSC slug / SL set id on every card.
  //
  // Slot keys (`b0`, `s0`, …) come from `platformSlotSeq` and are NEVER
  // reused. A positional index would silently repoint every card below a
  // detached entry at a different marketplace set; a retired slot key instead
  // resolves to nothing and is reported as an orphaned ref.
  //
  // Two sibling rows may hold the SAME marketplace set id in their own slots —
  // that is the M-NB-rows-to-1-marketplace-set mapping (NEO-137). NEO-6's
  // inverse (1 row → N sets) is just a row with several slots on a side.
  //
  // Helpers live in convex/platformSlots.ts; read through those, not by hand.
  platformData: v.object({
    bsc: v.optional(v.record(v.string(), v.string())),       // slot → BSC set slug
    sportlots: v.optional(v.record(v.string(), v.string())), // slot → SL set id
  }),
  // Human-readable label per SLOT (not per marketplace ID — the id is not
  // unique across rows, the slot is). Every slot gets one at attach time; the
  // SL label is the display name that used to live in
  // `platformData.sportlotsDisplay`, which had no meaning once a row could
  // hold several SL sets.
  platformLabels: v.optional(v.object({
    bsc: v.optional(v.record(v.string(), v.string())),
    sportlots: v.optional(v.record(v.string(), v.string())),
  })),
  // NEO-189 — slot → which BSC FACET that slot's id belongs to.
  //
  // A BSC id is not self-describing: `topps-series-1` is a value of the
  // `setName` facet, `dugout-collection-artists-proofs` is a value of the
  // `variantName` facet. The checklist fetch used to guess from the NB LEVEL
  // of the row holding the id, which is wrong for the case this feature
  // exists for — BSC files Topps Series 1 and Series 2 as two `setName` sets
  // while SportLots has one set, so a **setName** id has to hang off a Base
  // (`variantType`) row. Level-guessing discarded those ids silently.
  //
  // Keyed by SLOT, in a map parallel to `platformLabels`, rather than encoded
  // into the slot key or the id:
  //   • the slot key is already stored on every card as `platformData.*.src`,
  //     so re-namespacing it would mean rewriting card pointers — the exact
  //     silent-repointing hazard slots were introduced to avoid;
  //   • folding it into the id would corrupt the value adapters filter on and
  //     every equality check that compares ids;
  //   • a parallel slot-keyed map inherits the allocation and detach
  //     lifecycle that already works, and gets the right default for free.
  //
  // ABSENT = written before NEO-189. That is inert, not unknown: the fetch
  // falls back to the old level rule and nothing infers a facet, because a
  // wrong guess changes which marketplace sets a live checklist sources.
  //
  // BSC only — SportLots has one unit of attachment, so there is nothing to
  // disambiguate. See convex/bscFacets.ts.
  //
  // NEO-239 widened the union with `variant`. THE VALIDATOR MUST BE DEPLOYED
  // BEFORE ANYTHING WRITES ONE — a `variant` tag written against the old
  // two-literal union is rejected at write time, and a row that already
  // carries one cannot be READ back by a rolled-back deployment either (Convex
  // validates documents on read as well). Rolling this deployment back after
  // the backfill has run therefore breaks reads on every tagged row; the
  // recovery is to roll forward, not back.
  platformFacets: v.optional(v.object({
    bsc: v.optional(
      v.record(
        v.string(),
        v.union(
          v.literal("setName"),
          v.literal("variantName"),
          v.literal("variant"),
        ),
      ),
    ),
  })),
  // The SLOT that storeReconciledOptions matched against. Used during
  // re-reconciliation to refresh that one entry without clobbering
  // operator-attached extras. Absent → treat the lowest-numbered slot as
  // primary.
  primaryPlatformId: v.optional(v.object({
    bsc: v.optional(v.string()),
    sportlots: v.optional(v.string()),
  })),
  // Monotonic high-water mark per side: the next slot number to issue. Only
  // ever increases, including across detach/re-attach, which is what
  // guarantees a freed slot key is never handed out to a different
  // marketplace set while cards still point at it.
  platformSlotSeq: v.optional(v.object({
    bsc: v.optional(v.number()),
    sportlots: v.optional(v.number()),
  })),
  parentId: v.optional(v.id("selectorOptions")), // For hierarchical relationships
  children: v.optional(v.array(v.id("selectorOptions"))), // Child options
  /**
   * NEO-673 — meaningful only on a Parallel-kind variantType row: the insert
   * (a base parallel, e.g. Silver) the type's other parallels are built from
   * when the set has no Base. Absent = no pick (no backfill). Re-verified on
   * every read (the row exists, `level === "insert"`, `parentId` is this
   * type); anything invalid reads as absent. Only writer:
   * `parallelTypeSource.setParallelTypeSource`. Only reader:
   * `sourceOfParallelType` (parallelChecklistBuild.ts), and only when the set
   * has zero Bases: a real Base always wins. NB data only: no adapter or sync
   * reads it. No index (read by `db.get` on the type row). Cleared when the
   * type's subtree is wiped.
   */
  parallelSourceId: v.optional(v.id("selectorOptions")),
  /**
   * @deprecated NEO-239 — DEAD FIELD. Nothing reads it and nothing writes it.
   *
   * It used to mean "a human typed this row", and five unrelated behaviours
   * hung off that one bit: whether marketplaces were queried, whether the
   * attach panel rendered, whether the row could be renamed, whether its cards
   * survived a re-sync, and a "Custom" badge. Every one of those is now
   * expressed as what the row actually CARRIES — marketplace ids per side, a
   * variant type's title (its kind), a card's `platformData.<side>.ref`. There is no custom kind
   * of row.
   *
   * Kept optional and unread rather than dropped: removing a field from the
   * schema needs a backfill over every existing row, and the `city` /
   * `league → leagueId` precedent (NEO-236) is to leave the tombstone until a
   * ticket clears the data. Do not reintroduce a read.
   */
  isCustom: v.optional(v.boolean()),
  createdByUserId: v.optional(v.string()), // Audit trail for hand-added entries
  // Built from `selectorOptionMetadataFields` above — never re-listed here.
  metadata: v.optional(v.object(selectorOptionMetadataFields)),
  // NEO-96: self-describing config for a `level: "sport"` row. Absent on
  // every other level, and absent on custom sports (which degrade explicitly:
  // slugified SKU prefix, no Wikidata/ESPN enrichment).
  //
  // These values used to live in five module-level maps keyed by the sport's
  // DISPLAY NAME — SPORT_QIDS/HOF_QIDS (adapters/wikidata.ts),
  // SPORT_TO_ESPN_LEAGUE (adapters/espn.ts), SPORT_SKU_CODE (sku.ts),
  // SPORT_TO_LEAGUE (features/deriveCardFeatures.ts). Keying on the display
  // name meant renaming a sport would silently break SKU generation and
  // enrichment. Holding the config on the row makes it rename-proof: the maps
  // survive only as bootstrap DEFAULTS applied at row creation
  // (see convex/sportConfig.ts), never as runtime lookups.
  //
  // NOT to be confused with `platformData`, which holds marketplace WIRE
  // formats (bsc "baseball", sportlots "BB"). Those are resolved at the
  // adapter boundary and must never be persisted onto a domain entity.
  sportConfig: v.optional(v.object({
    skuCode: v.optional(v.string()),  // 2-char NeonBinder SKU prefix, e.g. "BB"
    league: v.optional(v.string()),   // e.g. "MLB"
    espn: v.optional(v.object({
      path: v.string(),               // e.g. "baseball/mlb"
      leagueName: v.string(),
    })),
    wikidata: v.optional(v.object({
      sportQid: v.string(),               // e.g. "Q5369" (baseball)
      hallOfFameQid: v.optional(v.string()),
    })),
    // NEO-771: what a stint with `role: "manager"` is called on this sport's
    // careers ("Head coach" on football). NB data on the sport row; absent
    // reads "Manager". Never keyed on the sport's name at read time.
    managingStintLabel: v.optional(v.string()),
  })),
  // NEO-211 — a marketplace label this row's operator has already said NO to.
  //
  // The sync never renames a row: it stores what the marketplace calls the set
  // (`platformLabels[side][primarySlot]`) and `getSelectorSyncSuggestions`
  // derives "upstream calls this something else" from the difference. Without
  // this field a deliberate NB rename would be re-suggested on every single
  // re-sync forever, which trains the operator to dismiss the one notice that
  // matters.
  //
  // Stored NORMALISED (`selectorValueKey`, i.e. lowercase+trim) and compared
  // normalised, so a re-cased "TOPPS" does not re-open a decision already made
  // about "Topps". Cleared the moment that side's label becomes something
  // genuinely new — a decline is a decision about ONE label, not a permanent
  // mute on the side.
  declinedUpstreamLabels: v.optional(v.object({
    bsc: v.optional(v.string()),
    sportlots: v.optional(v.string()),
  })),
  // NEO-24: marketplace-agnostic feature map. Keys come from
  // `convex/features/expectedFeatures.ts` (e.g. "league", "era",
  // "isReprint"). Values are strings ("MLB", "Modern",
  // "true"/"false", "Base Card"). When set at a higher level
  // (sport/year/manufacturer/setName/variant), the propagation engine
  // writes the value down to every descendant `cardChecklist` row that
  // has not explicitly overridden the key. See `setSelectorOptionFeature`.
  features: v.optional(v.record(v.string(), v.string())),
  /**
   * NEO-277 — the TEAM this row's cards carry by default, picked once at set
   * level and carried down to every card beneath it.
   *
   * A TYPED field, not a `features` key: a team is an ENTITY NB acts on by id — livery on the
   * row, hall-of-fame and stint lookups, the picker, the missing-team
   * attention lane — and a string in the feature map is none of those things.
   * `features` holds attributes that are only ever displayed and compared as
   * text (League, Era, Release Date); a team has a row of its own and every
   * reader wants that row.
   *
   * An ARRAY, mirroring `cardChecklist.teamOnCardIds`, so the set-level value
   * and the per-card value have one shape and `TeamPicker` is reused unchanged
   * for both. A single team is the overwhelming case (a team set, a stadium
   * giveaway); the array is there for the rare multi-team product, exactly as
   * it is on cards.
   *
   * ABSENT means "no set-level team", which is what every row written before
   * this field existed says, so there is nothing to backfill. An empty array
   * is never stored — a clear removes the field (`setSelectorOptionTeams`).
   *
   * Reaches rows and cards two ways, both NB-internal:
   *  - CREATION copy-down, like `features`: a child node minted under a parent
   *    that carries `teamIds` inherits them (the three node-creation sites),
   *    and a card inserted under a leaf that carries them is born with them as
   *    `teamOnCardIds` — unless the card arrived WITH a team of its own (a
   *    picker value, a reviewed wizard row, a typed name), which always wins.
   *  - EDIT cascade (`setSelectorOptionTeams` → `cascadeSelectorOptionTeams`,
   *    the NEO-24 "equal-to-previous follows" rule): a descendant node or card
   *    whose value is empty, or set-equal to what this row carried BEFORE the
   *    edit, takes the new value; any other value is an operator override and
   *    stays. A card an operator marked teamless (`teamNoneConfirmedAt`) never
   *    moves. CLEARING the set-level team touches nothing below it — a clear
   *    means "stop defaulting", never "un-team N cards".
   *
   * NEO-859 — a `setName` row also gets the team its own NB name says, when
   * exactly one NB team of the sport that played the season has its name or an
   * alias anywhere in that name (`lib/setTeamFromName`). It is written just
   * after creation by a scheduled job, and the same read fills a set on file
   * once, at its first Set Up (`setUpTeamFill`). A starting value, read once:
   * nothing stores or depends on the name's reading afterwards.
   *
   * No adapter or sync reads or writes this field. A marketplace never names
   * a set's team (product invariant: marketplaces are input and linkage, never
   * truth), and `teamOnCardIds` is already in `NB_CONTENT_FIELDS`, so a re-sync
   * treats a card's team as NB content it may only SUGGEST a change to.
   */
  teamIds: v.optional(v.array(v.id("teams"))),
  /**
   * NEO-277 — when a `teamIds` edit on THIS row last handed its subtree to
   * `cascadeSelectorOptionTeams`, and that cascade has not yet reported back.
   *
   * The cascade is chunked and self-rescheduling, so for a large set the
   * cards beneath a row keep changing for a while after the mutation returns.
   * A second edit scheduled into that window would race the first chunk by
   * chunk — the mutation's "previous value" is what the row held a moment
   * ago, not what half the cards still hold — so `setSelectorOptionTeams`
   * refuses a new value (or a clear) while this is set and younger than
   * `TEAM_CASCADE_STALE_MS`, and the cascade's final invocation removes it.
   *
   * ABSENT means "no cascade in flight", which is what every row written
   * before this field existed says. A stamp older than the stale window is
   * treated as a cascade that never finished (a failed chunk, a deploy
   * mid-run) and is overwritten, so a set can never be locked for good. A
   * CLEAR never sets it: a clear schedules nothing.
   */
  teamCascadeStartedAt: v.optional(v.number()),
  /**
   * NEO-569 — the NB leagues this set's cards belong to, picked at set level
   * (multi-select). Settable only on `setName`, `variantType`, `insert` and
   * `parallel` rows; a sport, year or brand never carries it (sport rows are
   * reference-seed data, and a league picked there would answer for every set
   * beneath it).
   *
   * LOOKED UP, never copied down: a row's effective leagues are its own when
   * it has them, else the nearest ancestor's on the walk self → parent that
   * stops after `setName` (`lib/selectorLeagues.effectiveSetLeagueIds`). A
   * parallel of the Base set sits under the Parallel variant type, so it
   * inherits from there, not from the Base variant type.
   *
   * Never stored empty (a clear removes the field and the row inherits again),
   * deduped, every league in the row's own sport, at most `MAX_SET_LEAGUES`
   * (`selectorOptions.setSelectorOptionLeagues`, the one operator door). A new
   * `setName` row is born with the sport's major league
   * (`leagues.bornSetLeagueIds`), or, when the set's name says exactly one
   * team, that team's league in its place (NEO-859, `setUpTeamFill`, which
   * replaces the sport's default list only, just after creation or at the first
   * Set Up of a set on file); nothing else writes it except the armed
   * `leagueBackfill`.
   *
   * Read any-of: a team is "in the set's league" when it is in any of these
   * (team suggestions, the picker ranking, the wizard's Teams step). NB data
   * only; no adapter or sync reads or writes it. Replaces the free-text
   * `features.league`, which only `leagueBackfill.ts` still reads.
   */
  leagueIds: v.optional(v.array(v.id("leagues"))),
  /**
   * NEO-569 — the set's ONE league-cascade lock, set on the `setName` row
   * only: when a `leagueIds` edit on this set or any row within it handed
   * teamless cards to `cardLeague.cascadeSetLeagues`, and that cascade has not
   * yet reported back. A fresh stamp refuses every league edit within the set
   * (so two cascades never overlap), a stale one is overwritten, the
   * cascade's last invocation removes it. ABSENT means no cascade in flight.
   */
  leagueCascadeStartedAt: v.optional(v.number()),
  /**
   * NEO-556 — "No Team": the operator said the cards beneath this row carry
   * no team, as a set-level answer. The third state of the team default:
   * ABSENT with no `teamIds` is "no set-level team" (unset), `teamIds` is a
   * team, this is "No Team". Never stored beside `teamIds`: the one writer
   * (`setSelectorOptionTeams`) removes either when it writes the other, and
   * every copy-down goes through `inheritedTeamDefault`, which returns one or
   * the other, never both.
   *
   * `setAt` / `setByUserId` are server-stamped (the time and `requireAdmin`'s
   * subject), never client arguments, because the value is what lets a
   * background path stamp a card `teamNoneConfirmedByUserId` on the
   * operator's behalf. A copy-down keeps the original stamp: it is the same
   * decision, made once, by that person.
   *
   * Reaches rows and cards exactly as `teamIds` does (copy-down at creation,
   * the NEO-24 edit cascade for NODES), with one difference: a No Team value
   * never touches an EXISTING card. A new card under a No Team leaf is born
   * stamped `teamNoneConfirmedAt` when `noTeamCardVerdict` says so (it never
   * is when a listing names a team, or a BSC lookup is still outstanding —
   * product invariant 8); existing cards are stamped only by the operator's
   * explicit run (`cardNoTeamBulk`). A card's own "No team" claim from a
   * checklist does NOT beat a set team X (NEO-556 Q3): `defaultTeamOnCardIds`
   * is unchanged. No index, no backfill: absent is what every row said.
   */
  noTeamDefault: v.optional(
    v.object({ setAt: v.number(), setByUserId: v.string() }),
  ),
  /**
   * NEO-426 — this SPORT has no teams (Non Sport, Golf, Tennis): a card whose
   * every player's HOME sport (`players.sportId`; extra `playerSports` never
   * count) carries this stamp saves as "No team" by default, with nothing to
   * answer in the wizard's Teams step.
   *
   * Meaningful on `level: "sport"` rows only, and set only there
   * (`sportTeamless.setTeamlessSport` refuses any other level). Same shape as
   * `noTeamDefault`, for the same reason: `setAt` / `setByUserId` are
   * server-stamped (the time and `requireAdmin`'s subject), because a
   * background path (`applyBscTeamResolution`) stamps the card on the
   * operator's behalf and needs someone to credit.
   *
   * A DEFAULT, never a block: one more reason to stamp, decided by
   * `noTeamCardVerdict` on the card as it is born (so a listing that names a
   * team, a pending team name, or a lookup still owed holds it back — product
   * invariant 8). Nothing refuses, strips or hides a team because of it; a
   * team from any source wins. Read only through `convex/lib/teamlessSport.ts`,
   * never by the sport's display name (invariant 4).
   *
   * ABSENT means "this sport has teams"; switching it off removes the field
   * (a stored `false` would be a second way to say the same thing). Touches
   * no existing card. NB data only: no adapter or sync reads or writes it. No
   * index (sports are a handful of rows under `by_level`); no backfill.
   */
  teamlessSport: v.optional(
    v.object({ setAt: v.number(), setByUserId: v.string() }),
  ),
  /**
   * NEO-528 round 3 — "Player on every card": the player every NEW card
   * beneath this row is born with, when it arrives with no player of its own
   * (no resolved player and no name waiting for review).
   *
   * Settable at ANY level (sport, year, manufacturer, set, variant type,
   * insert, parallel) and LOOKED UP at card creation, never copied down: the
   * card's checklist row and its ancestors are walked nearest first and the
   * nearest row carrying this field wins, as a whole
   * (`cardPlayersBulk.effectiveCardPlayerDefaults`). A parallel's walk also
   * passes through the row it is a parallel of (an insert's parallels its
   * insert; the inserts under a Parallel variant type the set's Base).
   *
   * An array for the shape cards use, capped at ONE by the only writer
   * (`cardPlayersBulk.setCardPlayerDefault`): a new pick replaces it. ABSENT
   * when empty; nothing to backfill. Clearing it edits no card, and a new pick
   * never moves cards already carrying the old player.
   *
   * NB data only: no adapter or sync reads or writes it. Not named like a
   * card's `playerIds`, which the player-link pin tests grep for.
   */
  defaultPlayerIds: v.optional(v.array(v.id("players"))),
  /**
   * NEO-528 round 3 — the cameos ("Also on this card") every NEW card beneath
   * this row is born with. Same level rules, lookup and nearest-wins as
   * `defaultPlayerIds`, resolved independently of it (a nearer row's cameos
   * replace a farther row's; lists are never merged). Capped at
   * `MAX_CARD_PLAYERS`; never holds this row's own `defaultPlayerIds` player.
   * ABSENT when empty. NB data only.
   */
  defaultCameoIds: v.optional(v.array(v.id("players"))),
  /**
   * NEO-358 — how many `cardChecklist` rows point at THIS row
   * (`by_selector_option`), stored so a collector's "1 of N" never reads a
   * whole checklist. Meaningful on the card-bearing levels (`variantType`,
   * `insert`, `parallel`); absent elsewhere. Counts home rows only, variations
   * included; cross-listed guests are not counted.
   *
   * Kept by the per-mutation `CardCountLedger` (convex/cardCounts.ts): every
   * card insert, delete and move adds a delta and flushes once at the end of
   * the transaction. ABSENT means "never counted" — the ledger recounts in
   * place on its first write, and the armed backfill
   * (`backfillVariantCardCounts`) fills the rest. A set's total (and every
   * other row's) is `subtreeCardCount` below.
   *
   * NB data only: no adapter or sync reads or writes it.
   */
  cardCount: v.optional(v.number()),
  /**
   * NEO-358 (Jason) — the same count WITHOUT variations: the `cardChecklist`
   * rows on this row that carry no `variationOfCardId`. A collector's default
   * "N of M" is over these (a set's base checklist is its regular cards; a
   * photo variation is an extra chase, not a hole in the set). `cardCount`
   * above stays the all-rows count for "N of M with variations".
   *
   * Kept by the same `CardCountLedger` as `cardCount`, in the same flush, and
   * absent under the same rule (never counted; the ledger recounts in place).
   */
  nonVariationCardCount: v.optional(v.number()),
  /**
   * NEO-358 (Jason, 2026-10-24) — the cards homed on this row OR on any row
   * beneath it: `cardCount` of this row plus `subtreeCardCount` of every
   * child. Kept FROM THE SET ROW DOWN only (`setName`, `variantType`,
   * `insert`, `parallel`; NEO-364), so each of those steps of the collector's
   * drill knows whether anything sits below it and an exact zero can be
   * hidden. Absent on sport, year and manufacturer rows, which carry
   * `hasCards` below instead. Never shown to a collector.
   *
   * Kept by the same `CardCountLedger` flush as the two counts above: each
   * card delta lands on its row and on every ancestor up the `parentId`
   * chain as far as the set, one read and one patch per row per flush; a
   * writer that moves a row under a new parent (`ledger.moveSubtree`) moves
   * its subtree count with it. A new row from the set down is born with both
   * subtree counts at 0 (`newRowSubtreeCounts`).
   *
   * ABSENT means UNKNOWN: a row written before this field, or one the ledger
   * cleared because the stored value had drifted (it would have gone
   * negative) or a row of unknown size moved under it. An unknown count is
   * never hidden, never recounted inside a mutation, and never written
   * partially; the armed backfill (`backfillSubtreeCardCounts`) fills it
   * bottom-up from the stored own counts.
   *
   * NB data only: no adapter or sync reads or writes it.
   */
  subtreeCardCount: v.optional(v.number()),
  /**
   * NEO-358 — the same subtree count WITHOUT variations: the sum of
   * `nonVariationCardCount` over this row and every row beneath it. Kept and
   * absent under exactly the rule of `subtreeCardCount`, always written
   * together with it.
   */
  subtreeNonVariationCardCount: v.optional(v.number()),
  /**
   * NEO-364 (Jason, 2026-10-25) — true once any card has landed anywhere
   * beneath this row. Meaningful on `sport`, `year` and `manufacturer` rows
   * only; absent on every other level, whose drill rule reads the exact
   * subtree counts above.
   *
   * Set ONCE, by the `CardCountLedger` flush that first carries a card added
   * beneath the row (or a re-home that brings cards or an unknown-size
   * subtree under it), and never written by the ledger again: never set
   * false, never cleared when the cards go. That is the point. Writing these
   * three levels on every card write made them hot rows that serialised
   * every concurrent card writer in a sport.
   *
   * ABSENT means no card is known beneath the row, and the collector's drill
   * hides it (`collectionCatalog.drill`). The armed backfill
   * (`backfillSubtreeCardCounts`) sets it where cards sit below and clears
   * it where none do.
   *
   * NB data only: no adapter or sync reads or writes it.
   */
  hasCards: v.optional(v.boolean()),
  /**
   * NEO-532 — when a card last LANDED on this row (an insert, or a move in),
   * as the landing mutation's `Date.now()`. Meaningful on the card-bearing
   * levels (`variantType`, `insert`, `parallel`); absent elsewhere, never
   * written on an ancestor.
   *
   * Kept by the same `CardCountLedger` flush as `cardCount`: every flush that
   * lands a card on the row stamps it (even when the mutation also took one
   * off, so the count is unchanged), and a flush that leaves `cardCount` at 0
   * clears it, but only when that 0 is known (a row whose recount is skipped
   * is never cleared). A flush that only takes cards off brings it down to
   * the newest card left (clears it when none is left). It is still a
   * discovery hint, never a time to show. ABSENT means no card has landed
   * since the field existed and the armed backfill (`backfillLastCardAt`)
   * has not reached the row.
   *
   * Read by New on NeonBinder (`dashboard.newSets`) through
   * `by_last_card_at`, to find the variants with the newest cards without
   * walking the whole checklist table.
   *
   * NB data only: no adapter or sync reads or writes it.
   */
  lastCardAt: v.optional(v.number()),
  /**
   * NEO-616 — the print run this variant's cards share ("/5"): set when the
   * most common run among the row's own cards covers at least 90% of them
   * (variations and unnumbered cards count in the total), cleared otherwise.
   * Meaningful on the card-bearing levels (`variantType`, `insert`,
   * `parallel`); absent elsewhere and on a row whose cards share no run.
   *
   * Derived from the cards, never typed: `convex/variantPrintRun.ts` computes
   * it (`refreshVariantPrintRun`) at the end of a parallel build, after a card
   * edit, delete or add, and after a re-sync changes a card's run; the armed
   * backfill (`backfillVariantPrintRun`) fills and repairs the rest. It is
   * NOT a card count: it moves no `lastUpdated` and takes no ledger.
   *
   * NB data only: no adapter or sync reads or writes it.
   */
  printRun: v.optional(v.number()),
  lastUpdated: v.number(),
};

/**
 * NEO-358 — the collection's closed vocabularies, exported so
 * convex/collection.ts's `args`/`returns` validators and the table below
 * cannot drift apart.
 */
export const collectionContainerKindValidator = v.union(
  v.literal("binder"),
  v.literal("box"),
);
export const collectionCopyConditionValidator = v.union(
  v.literal("Mint"),
  v.literal("Near Mint"),
  v.literal("Excellent"),
  v.literal("Very Good"),
  v.literal("Good"),
  v.literal("Poor"),
);
export const collectionCopyGradingValidator = v.object({
  grader: v.union(
    v.literal("PSA"),
    v.literal("BGS"),
    v.literal("SGC"),
    v.literal("CGC"),
    v.literal("TAG"),
  ),
  grade: v.string(),
  cert: v.optional(v.string()),
});

/**
 * NEO-500 — one box copy a sale's item was taken from, snapshotted by the
 * apply (`marketplaceSales.items[].from`): the box, the copy row (which may
 * be gone since: a copy lowered to 0 is deleted), how many came off it, and
 * the copy's slot, condition and serial as they were. A raw copy (what the BSC
 * and eBay applies lower) carries `condition`; NEO-749: a MySlabs slab sale
 * lowers a graded copy, which carries `grading` instead.
 */
export const saleItemFromValidator = v.object({
  homeId: v.id("collectionContainers"),
  copyId: v.id("collectionCopies"),
  quantity: v.number(),
  slot: v.optional(v.number()),
  /**
   * NEO-749: optional. A raw copy carries its condition; a graded copy (a
   * MySlabs slab sale) carries `grading` instead.
   */
  condition: v.optional(collectionCopyConditionValidator),
  grading: v.optional(collectionCopyGradingValidator),
  serialNumber: v.optional(v.string()),
  /** NEO-979 — the copy's title add-on, so the seller pulls the right one of two alike. */
  listingLabel: v.optional(v.string()),
});

/**
 * NEO-509 — the card a sale line describes, as the platform listed it
 * (`marketplaceSales.items[].listed`): sport, year, set, players, card number
 * and variant words, read by the order poll at the sync boundary
 * (`lib/bscOrders.ts`, bounded there: an over-long value is dropped, never
 * truncated). It lets the Pick List name a line NB could not match ("2021
 * Score · Justin Fields · #TB2 · 1991 Throwback"). NEO-520 adds eBay's line
 * `title` (below).
 *
 * Kept on the SALE only. It is never written to an NB card, set, player or
 * team row, and nothing outside the Pick List's labels and walking order,
 * (NEO-520) the Sales tab's `listed.title` label read through
 * `listingSync.publicSale`, and (NEO-590) the dashboard's Out the Door label
 * for a line with no card (`dashboard.sales`), reads it. `sportId` is NB's own sport row, resolved once when the line is stored
 * from the platform's item-level sport id against the sport rows'
 * `platformData.bsc` slots (exactly one match, else absent); `sport` is the
 * platform's own word, a fallback label only. Every field is optional: the
 * line keeps whatever the platform sent that NB could read.
 */
export const saleItemListedValidator = v.object({
  sport: v.optional(v.string()),
  sportId: v.optional(v.id("selectorOptions")),
  year: v.optional(v.string()),
  setName: v.optional(v.string()),
  players: v.optional(v.string()),
  cardNo: v.optional(v.string()),
  variant: v.optional(v.string()),
  variantName: v.optional(v.string()),
  /**
   * NEO-520 — eBay only: the order line's own title as the buyer saw it
   * (`lineItems[].title`), stored on every eBay line whose title was
   * readable, and shown only where NB holds no card for the line (a listing
   * NB did not make): the Pick List, the Sales tab via
   * `listingSync.publicSale`, and the dashboard's Out the Door
   * (`dashboard.sales`, NEO-590). Bounded at the
   * sync boundary (`lib/ebayListing.ts`): trimmed, control characters
   * refused, an over-long title dropped, never cut. Parsed for Pick List
   * order only (NEO-590: its year, its set words and the sport of an NB
   * player or team it names), never matched to a card or written to any NB
   * row. BSC lines never carry it.
   */
  title: v.optional(v.string()),
});

/**
 * NEO-810 — the carrier a marketplace NAMED for a shipment, case-folded at the
 * sync boundary (eBay `shippingCarrierCode`: usps/ups/fedex/dhl, any other
 * code is `other`). Stored only when the marketplace names one; NB's own guess
 * from the number's shape (`lib/shipping/carrier-links.guessCarrier`) is made
 * at read time and never stored. `other` is a stated carrier too: it holds
 * the guess back (CLAUDE.md rule 8), so the buyer page shows no carrier link.
 */
export const saleShipmentCarrierValidator = v.union(
  v.literal("usps"),
  v.literal("ups"),
  v.literal("fedex"),
  v.literal("dhl"),
  v.literal("other"),
);

/**
 * NEO-810 — one shipment the marketplace reports for an order
 * (`marketplaceSales.shipments[]`): the tracking number, the carrier when
 * the marketplace names one, and when it shipped when the marketplace says.
 * The number is held to `^[A-Za-z0-9]{8,40}$` at the sync boundary (a
 * number that fails is dropped, never cut). The cap of 5 per order is
 * enforced in code, not here. No address, label or buyer field, ever.
 */
export const saleShipmentValidator = v.object({
  trackingNumber: v.string(),
  carrier: v.optional(saleShipmentCarrierValidator),
  shippedAt: v.optional(v.number()),
});

/**
 * NEO-379 — the batch defaults an intake run applies to every card it files,
 * each overridable per card. The fields mirror `collectionCopies`;
 * `minPriceCents` is the box floor (NEO-378), meaningful for boxes only.
 */
export const intakeDefaultsValidator = v.object({
  condition: v.optional(collectionCopyConditionValidator),
  grading: v.optional(collectionCopyGradingValidator),
  costCents: v.optional(v.number()),
  acquiredOn: v.optional(v.string()),
  location: v.optional(v.string()),
  notes: v.optional(v.string()),
  minPriceCents: v.optional(v.number()),
});
/** NEO-481 — a hand crop, in source pixels of the frame srcW x srcH. */
export const photoEditCropValidator = v.object({
  cx: v.number(),
  cy: v.number(),
  w: v.number(),
  h: v.number(),
  // Degrees clockwise, (-180, 180]; the box's own top edge becomes the output's top.
  angle: v.number(),
  srcW: v.number(),
  srcH: v.number(),
});
/**
 * NEO-481 — `PhotoEdit`: quarter turns clockwise, applied last; crop null =
 * the whole source. Shared by function `args` AND stored rows, so never
 * tighten it in place.
 */
export const photoEditValidator = v.object({
  turns: v.union(v.literal(0), v.literal(1), v.literal(2), v.literal(3)),
  crop: v.union(v.null(), photoEditCropValidator),
});
/** NEO-481 — a scan's current edit: the parameters plus the write-once output version they rendered to. */
export const storedPhotoEditValidator = v.object({
  ...photoEditValidator.fields,
  version: v.number(),
  editedAt: v.number(),
});
/** NEO-481 — the scan a copy photo was made from. Server-only; never projected to a client. */
export const copyPhotoScanValidator = v.object({
  jobId: v.string(),
  entryIndex: v.number(),
  // NEO-988: an Auto crop, or a hand edit of one. The photo still came off the
  // scan, but its edits start from the stored photo, never the scan's original.
  storedOnly: v.optional(v.literal(true)),
});
/**
 * NEO-481 — an edit accepted but not yet rendered (the save is asynchronous:
 * the reserve returns at once, a scheduled action renders, a commit lands the
 * new file). `failed` keeps the edit and its error so the UI can offer Try
 * again; the old photo stays live throughout.
 */
export const pendingPhotoEditValidator = v.object({
  ...photoEditValidator.fields,
  version: v.number(),
  requestedAt: v.number(),
  status: v.union(v.literal("rendering"), v.literal("failed")),
  error: v.optional(v.string()),
  // NEO-988: an Auto crop. The edit is the identity edit, the service finds
  // the box, and it gets the longer stale window (`renderStaleMs`).
  auto: v.optional(v.boolean()),
});
/** NEO-427 — a saved pair's scans on their way onto its line (`intakeMatches.photos`). */
export const intakePhotosValidator = v.union(v.literal("pending"), v.literal("attached"), v.literal("failed"));
/** NEO-427 — why a "failed" attach failed (`intakeMatches.photoFailure`). */
export const intakePhotoFailureValidator = v.union(v.literal("scanGone"), v.literal("unusable"), v.literal("error"));

/** NEO-379 — the matcher's confidence band (`convex/lib/intakeMatch.ts`). */
export const intakeBandValidator = v.union(
  v.literal("matched"),
  v.literal("check"),
  v.literal("none"),
);
/** NEO-379 — why the matcher decided what it did (`IntakeReason`). */
export const intakeReasonValidator = v.union(
  v.literal("numberAndPlayer"),
  v.literal("numberOnly"),
  v.literal("playerUnconfirmed"),
  v.literal("numberPlayerConflict"),
  v.literal("numberSharedPlayerPicked"),
  v.literal("numberShared"),
  v.literal("numberFuzzy"),
  v.literal("playerOnly"),
  v.literal("playerShared"),
  v.literal("noMatch"),
  v.literal("nothingRead"),
  v.literal("noVariant"),
  v.literal("byUser"),
);
/**
 * NEO-939 — where a wide intake run looks for its cards: everything under one
 * catalog row (any level; an insert means the insert and its parallels), or
 * "Any sport". One checklist is never a scope: that run has a `variantId`.
 */
export const intakeScopeValidator = v.union(
  v.object({ kind: v.literal("row"), rowId: v.id("selectorOptions") }),
  v.object({ kind: v.literal("any") }),
);
/**
 * NEO-939 — a pair's read and version check (`intakeMatches.checkState`).
 * "capped": a daily limit stopped it, so it is Check this.
 */
export const intakeCheckStateValidator = v.union(
  v.literal("pending"),
  v.literal("done"),
  v.literal("failed"),
  v.literal("capped"),
);
/**
 * NEO-939 — a wide run's answer for one pair: Matched, Likely Base or Check
 * this (`IntakeVerdictBand`, `convex/lib/intakeVerdict.ts`).
 */
export const intakeVersionBandValidator = v.union(
  v.literal("matched"),
  v.literal("likelyBase"),
  v.literal("checkThis"),
);
/** NEO-939 — what settled that answer (`IntakeDecider`). */
export const intakeDecidedByValidator = v.union(
  v.literal("serial"),
  v.literal("single"),
  v.literal("printedName"),
  v.literal("haiku"),
  v.literal("sonnet"),
);
/** NEO-939 — why the answer is what it is (`IntakeVerdictReason`, which says what each means). */
export const intakeVersionReasonValidator = v.union(
  v.literal("lookupFailed"),
  v.literal("notFound"),
  v.literal("tie"),
  v.literal("serialDisagrees"),
  v.literal("serialUnconfirmed"),
  v.literal("serial"),
  v.literal("singleVersion"),
  v.literal("printedName"),
  v.literal("confident"),
  v.literal("baseLessSure"),
  v.literal("unsure"),
);
/**
 * NEO-939 — what is printed on a pair, as `/read-card-pair` returned it. A
 * field the read left empty is absent. Untrusted text: data, never an
 * instruction, and never written to NB's catalog.
 */
export const intakePairReadValidator = v.object({
  cardNumber: v.optional(v.string()),
  names: v.array(v.string()),
  copyrightYear: v.optional(v.string()),
  setText: v.optional(v.string()),
  insertTitle: v.optional(v.string()),
  serial: v.optional(v.string()),
});
/**
 * NEO-939 — how sure NB is that a reference scan shows its version; higher is
 * tried first. Numbers, as the ranks below take them.
 */
export const MATCH_REFERENCE_TIER = {
  /** A Matched card the collector kept. */
  keptMatched: 1,
  /** Saved from a run on one checklist. */
  singleChecklist: 2,
  /** The collector picked the version, or changed it later. */
  collector: 3,
  /** Printed evidence: the serial's print run or the insert's name. */
  printed: 4,
} as const;
export const matchReferenceTierValidator = v.union(
  v.literal(MATCH_REFERENCE_TIER.keptMatched),
  v.literal(MATCH_REFERENCE_TIER.singleChecklist),
  v.literal(MATCH_REFERENCE_TIER.collector),
  v.literal(MATCH_REFERENCE_TIER.printed),
);
/**
 * NEO-976 — which stock photo of a version is compared against first; higher
 * is tried first. Numbers, so `stockReferences.by_checklist` sorts by them.
 * Between the two ends, a photo no admin has reviewed keeps the tier its scan
 * earned (`catalogCardPhotos.evidence`).
 */
export const STOCK_REFERENCE_RANK = {
  /** Not reviewed, and nothing says how its version was decided: tried last. */
  unsure: 0,
  ...MATCH_REFERENCE_TIER,
  /** An admin approved it or added it. */
  reviewed: 5,
} as const;
export const stockReferenceRankValidator = v.union(
  v.literal(STOCK_REFERENCE_RANK.unsure),
  v.literal(STOCK_REFERENCE_RANK.keptMatched),
  v.literal(STOCK_REFERENCE_RANK.singleChecklist),
  v.literal(STOCK_REFERENCE_RANK.collector),
  v.literal(STOCK_REFERENCE_RANK.printed),
  v.literal(STOCK_REFERENCE_RANK.reviewed),
);
/**
 * NEO-358 — one collector's whole collection in three numbers, kept on their
 * Main binder (see `collectionContainers.tally`): physical copies (quantities
 * summed), line items, and distinct cards. NEO-364: binder homes only, never
 * a box (`tallyScope`).
 */
export const collectionTallyValidator = v.object({
  copies: v.number(),
  lines: v.number(),
  cards: v.number(),
});

/**
 * NEO-359 — the containers NB makes rather than the collector. "main" is the
 * default home (lazy, on first add). "want" and "trade" are SHELF rows only:
 * a spine and a label for the Want List (`collectionWants`) and for the
 * copies flagged `upForTrade`. Neither is ever a home (`resolveHome` refuses
 * them). Made by `collectionContainers.ensureSystem`; never renamed or
 * deleted, label only.
 */
export const collectionContainerSystemValidator = v.union(
  v.literal("main"),
  v.literal("want"),
  v.literal("trade"),
  // NEO-364 — "unsorted": a box, the inventory's counterpart to Main: where a
  // for-sale add lands with no box named, and where a deleted box empties.
  // Lazy like Main; never in the tally; never on a collection screen.
  v.literal("unsorted"),
);

/**
 * NEO-364 — what a kept tally (Main's `tally`) or a building set's `cards`
 * counts. Only `"collection"` exists: binder homes only, never a box (the
 * hard line: collection numbers never touch a for-sale copy). A NEO-358/359
 * number carries no marker because it counted every home, boxes included, so
 * a reader treats an unmarked number as ABSENT: recounted (collection-only)
 * and stamped on the next write, counted by hand on a read until then.
 */
export const collectionTallyScopeValidator = v.literal("collection");

/**
 * NEO-359 — a spine label the collector designed; mirrors the client's
 * `BinderLabel`. Stored as strings: the handler checks both colours against
 * /^#[0-9a-f]{6}$/i (stored lower-cased) and `fontId` against the spine-font
 * list (lib/print/spine-fonts.ts), so a new font never needs a schema change.
 * Absent means the default livery.
 */
export const collectionLabelValidator = v.object({
  background: v.string(),
  text: v.string(),
  fontId: v.string(),
});

/**
 * NEO-359 — what one container holds, kept in place so a shelf never walks
 * copies. A home (Main, a binder, a box): its copies (quantities summed) and
 * line items. Trade: the same over the copies flagged `upForTrade`. Want:
 * both numbers are the want count (a want is one card). See
 * `collectionContainers.count` for who moves it and what absent means.
 */
/**
 * NEO-815 — where a BOX's section rows (`collectionBoxSections`) stand.
 * Absent: not built yet, or cleared because a count drifted; the next open
 * of a big box builds them (`collectionBoxSections.ensureBoxSections`).
 * `built`: every write keeps them equal to the box's lines. `building`: a
 * chain of internal steps is counting the box's lines, in index order
 * (`slot` ascending, unplaced first, then `_creationTime`):
 *   - `phase: "clear"`: stale section rows are being deleted first;
 *   - `phase: "walk"`: lines at or before (`slot`, `time`) are counted.
 * `slot` is -1 for a line in no row. `token` names the chain, so a restart
 * stands the older one down; `lastTime` is the last step's wall clock, for
 * the stuck-chain test. NB's bookkeeping, never shown.
 *
 * Both states also carry the sums of the section rows per box row, kept by
 * the same writer in the same transaction, so the desk's subscribed read is
 * this one document, never the section rows themselves (the subscribed-query
 * rule in CLAUDE.md):
 *   - `rows[s]`: lines and copies in row slot `s` (`BOX_ROWS` entries);
 *   - `unplaced`: lines and copies in no row;
 *   - `version`: bumped by every write that moves a section row, and by a
 *     (re)build, so the desk knows when to read the section list again
 *     (`boxPages.boxSectionList`) even when no row total moved (a re-point).
 * Counts of the collector's own copies only, like `count` (product rule 9).
 * While building, they sum what the walk (and the writes behind its cursor)
 * has counted so far.
 */
const collectionBoxRowTotalValidator = v.object({ copies: v.number(), lines: v.number() });
const collectionBoxSectionTotals = {
  rows: v.array(collectionBoxRowTotalValidator),
  unplaced: collectionBoxRowTotalValidator,
  version: v.number(),
};
export const collectionBoxSectionsStateValidator = v.union(
  v.object({ state: v.literal("built"), ...collectionBoxSectionTotals }),
  v.object({
    state: v.literal("building"),
    token: v.string(),
    phase: v.union(v.literal("clear"), v.literal("walk")),
    slot: v.number(),
    time: v.number(),
    lastTime: v.number(),
    ...collectionBoxSectionTotals,
  }),
);

export const collectionCountValidator = v.object({
  copies: v.number(),
  lines: v.number(),
});

/**
 * NEO-359 / NEO-362 — one test in a smart binder's rule. Every leaf names NB
 * data only: NB ids, NB numbers, NB feature keys. Never a marketplace value
 * or a display name. An id list means "any of these". Lists are capped in the
 * handler (`convex/binderRules.ts` `cleanRule`). A leaf whose id no longer
 * resolves (a deleted set, a merged player) matches nothing; it never throws.
 */
export const collectionRuleLeafValidator = v.union(
  v.object({ kind: v.literal("player"), playerIds: v.array(v.id("players")) }),
  // The team printed on the card (`cardChecklist.teamOnCardIds`): the uniform.
  v.object({ kind: v.literal("team"), teamIds: v.array(v.id("teams")) }),
  // NEO-362 — any player on the card had a stint with the team
  // (`players.teamYears`, college included once NEO-285 loads it).
  v.object({ kind: v.literal("playedFor"), teamIds: v.array(v.id("teams")) }),
  // `level: "sport"` rows.
  v.object({ kind: v.literal("sport"), sportIds: v.array(v.id("selectorOptions")) }),
  // `level: "manufacturer"` rows: one per year, so a brand across years is
  // every year's row, collected when the rule is made.
  v.object({ kind: v.literal("brand"), brandIds: v.array(v.id("selectorOptions")) }),
  // `level: "setName"` rows.
  v.object({ kind: v.literal("set"), setIds: v.array(v.id("selectorOptions")) }),
  // Inclusive; either end open, at least one present (handler).
  v.object({ kind: v.literal("year"), from: v.optional(v.number()), to: v.optional(v.number()) }),
  // NEO-362 — one of the features a collector sees on a card
  // (`lib/catalogView.ts` `cardFeatures`, the single source of what each means).
  v.object({
    kind: v.literal("feature"),
    // NEO-743 — the chip tokens a rule may match, beside the original four.
    feature: v.union(
      v.literal("RC"),
      v.literal("AU"),
      v.literal("Relic"),
      v.literal("SP"),
      v.literal("SSP"),
      v.literal("PROSPECT"),
      v.literal("MGR"),
      v.literal("VAR"),
      v.literal("ERR"),
      v.literal("UER"),
      v.literal("FY"),
      v.literal("CASEHIT"),
      v.literal("REPRINT"),
      v.literal("TC"),
      v.literal("CL"),
      v.literal("LL"),
      v.literal("AS"),
      v.literal("HL"),
      v.literal("RB"),
      v.literal("PS"),
      v.literal("AW"),
      v.literal("CO"),
      v.literal("DP"),
      v.literal("IR"),
      v.literal("PB"),
      v.literal("1ST"),
    ),
  }),
  // A NUMBERED card whose `cardChecklist.printRun` is in range, inclusive;
  // either end open, at least one present. "Numbered under /50" is `max: 49`.
  v.object({ kind: v.literal("printRun"), min: v.optional(v.number()), max: v.optional(v.number()) }),
  // Any player on the card carries `players.isHallOfFame`.
  v.object({ kind: v.literal("hallOfFame") }),
);

/**
 * NEO-359 — a smart binder's rule: ONE level of and/or over leaves, each
 * optionally negated. No nesting, so no recursion in the validator or the
 * evaluator. `version` lets a later ticket reshape it additively. NEO-362
 * shipped the evaluator; no row carried a rule before it (create refused one).
 */
export const collectionRuleValidator = v.object({
  version: v.literal(1),
  match: v.union(v.literal("all"), v.literal("any")),
  terms: v.array(
    v.object({
      negate: v.optional(v.literal(true)),
      test: collectionRuleLeafValidator,
    }),
  ),
  /**
   * NEO-528 — the collector's per-binder "also take cards where they are
   * pictured but not the subject" switch, off (absent) by default. On, a
   * positive `player` or `hallOfFame` line also reads the card's
   * `secondaryPlayerIds`; `team`, `playedFor` and every negated line still
   * read the card's own players only (`lib/collection/binder-rule.ts`
   * `ruleFit`). `cleanRule` drops it from a rule with no positive player or
   * Hall of Fame line, where it would mean nothing.
   */
  secondaryPlayers: v.optional(v.literal(true)),
});

/**
 * NEO-362 — how a binder lays out and fills, each its own (Jason,
 * 2026-10-27). Every field absent means the default:
 *   - `show`: absent is pockets (the real binder's pages); `"list"` a flat list.
 *   - `sort`: absent is unsorted (a new card takes the first open pocket and
 *     the collector drags to arrange). A sort is drawn when the binder is
 *     read, never written per add: the stored pockets stay as they were, and
 *     turning the sort off writes the drawn layout (`relayPockets`).
 *   - `emptySlots`: missing cards get an empty Need slot, and each checklist,
 *     player or team starts a new page. ABSENT means "decide from the
 *     binder": on when its pockets follow a checklist, off otherwise.
 *   - `publicEmptySlots`: the public page shows those slots too. Private
 *     (absent) by default.
 */
export const collectionBinderSettingsValidator = v.object({
  show: v.optional(v.literal("list")),
  sort: v.optional(v.union(v.literal("checklist"), v.literal("player"), v.literal("team"))),
  emptySlots: v.optional(v.boolean()),
  publicEmptySlots: v.optional(v.literal(true)),
  /**
   * NEO-925 — a smart binder shows an empty slot for every parallel its rule
   * takes in, not only the parallels it holds a card of (Jason, 2026-12-21:
   * "That should be a display only rule, not a 'could fit' rule. We should
   * include that in the binder's settings."). Absent = off, today's rule.
   * Only `true` is stored.
   */
  allParallels: v.optional(v.literal(true)),
  /**
   * NEO-925 — the binder may hold more than one copy of a card (Jason: "some
   * collectors wall of the cards some only want one copy"; "default to
   * off"). Off (absent): Add cards and Find cards never suggest a card the
   * binder already holds, and "Could fit" skips one filed here. Only `true`
   * is stored. It never gates a save.
   */
  extraCopies: v.optional(v.literal(true)),
});

/**
 * NEO-361 — where a collector's request stands. `waiting`: an admin has not
 * decided. `added`: the card (or set) is NB catalog data now, and the
 * collector's copies were moved onto it. `declined`: it stays the collector's
 * own private card (or set), still ownable, never catalog data. A withdrawn
 * request is deleted with everything it made, so it has no status.
 */
export const cardRequestStatusValidator = v.union(
  v.literal("waiting"),
  v.literal("added"),
  v.literal("declined"),
);

/** NEO-361 — "Request a Card" (into a set NB has) or "Request a Set" (one NB lacks). */
export const cardRequestKindValidator = v.union(v.literal("card"), v.literal("set"));

/**
 * NEO-370 — a marketplace NB lists a collector's for-sale copies on.
 * BuySportsCards (sheet-level, one row per BSC card id) and, since NEO-415,
 * eBay (card-level: one NB-owned listing per card and condition bucket, see
 * `marketplaceListingLinks`). A wider union is additive, but it must DEPLOY
 * before anything writes the new value (a document carrying a literal the
 * deployed union lacks is refused on write, and on read by a rolled-back
 * deployment; see `platformFacets`). SportLots is not a listing destination,
 * so it is not here.
 *
 * NEO-720: `requests.subject.platform` pins this union (a collector's sync
 * request about a held-back set), so removing a literal needs those rows
 * cleared first.
 */
export const listingPlatformValidator = v.union(v.literal("bsc"), v.literal("ebay"), v.literal("myslabs"));

/**
 * NEO-982 — a listing the marketplace would not take down (`up`) or, on eBay,
 * would not lower (`over`), kept on its link row until a later write lands or
 * the seller says they fixed it by hand (`stuckListings`). Set only for a
 * refusal that will stand (`lib/listingStuck`). `at` is the first refusal and
 * stays on repeats; `quantity` is what NB asked for (`over`); `reason` is the
 * marketplace's own sanitised line, never NB's words.
 */
export const listingStuckValidator = v.object({
  kind: v.union(v.literal("up"), v.literal("over")),
  at: v.number(),
  quantity: v.optional(v.number()),
  reason: v.optional(v.string()),
});

/**
 * NEO-831 — where a stored sale happened: a listing platform, or in person (a
 * buyer at the seller's table, through a sticker). Only `marketplaceSales`
 * uses it. `listingOutbox`, `marketplaceListing*`, `requests.subject` and
 * every LISTING_PLATFORMS loop stay on `listingPlatformValidator`. Additive:
 * it must deploy before anything writes "inPerson" (the same PR is fine).
 */
export const salePlatformValidator = v.union(
  ...listingPlatformValidator.members,
  v.literal("inPerson"),
);

/** NEO-831 — how an in-person buyer said they paid (the seller's own handles, or cash). */
export const inPersonPaymentMethodValidator = v.union(
  v.literal("paypal_ff"),
  v.literal("paypal_gs"),
  v.literal("venmo"),
  v.literal("cashapp"),
  v.literal("cash"),
);

/** NEO-831 — a slab sticker's grader: the copy's own grader union. */
export const stickerGraderValidator = collectionCopyGradingValidator.fields.grader;

/**
 * NEO-415: NB's condition buckets for a card-level listing (eBay's four
 * ungraded card grades, `lib/ebayListing.EBAY_CONDITION_CODES`). Part of the
 * link row's key (`marketplaceListingLinks.by_owner_platform_card_condition`).
 */
export const ebayConditionCodeValidator = v.union(v.literal("NM"), v.literal("EX"), v.literal("VG"), v.literal("PR"));

/**
 * NEO-749: MySlabs' five condition grades for an ungraded card (A best, E
 * worst). Part of a raw slab's listing key.
 */
export const myslabsConditionValidator = v.union(
  v.literal("A"),
  v.literal("B"),
  v.literal("C"),
  v.literal("D"),
  v.literal("E"),
);

/**
 * NEO-749: what one MySlabs slab is, in NB's words: a raw card at a MySlabs
 * condition, or one graded copy (grader, grade, and its cert when it has one).
 * Part of `myslabsListingLinks`' key (`listingKey` is this, as text).
 */
export const myslabsListingTargetValidator = v.union(
  v.object({ kind: v.literal("raw"), condition: myslabsConditionValidator }),
  v.object({
    kind: v.literal("graded"),
    grader: collectionCopyGradingValidator.fields.grader,
    grade: v.string(),
    cert: v.optional(v.string()),
  }),
);

/**
 * NEO-370 — why one card of a variant did not list on a platform, as the
 * variant panel's "Can't list on <platform>" disclosure reports it.
 * NB-authored: every value is decided by NB's own pre-flight or by NB's
 * reading of the platform's answer, never copied from the platform.
 *   noLink         the card carries no id for this platform (`platformData`)
 *   sharedLink     the id is shared with another NB card, either direction
 *                  (the exactly-one guard; never list the wrong card)
 *   numberMismatch historical only (NEO-719): old sync records carry it;
 *                  nothing produces it now, the card's link is trusted
 *   noPrice        no floor: no `minPriceCents` and no common price; a live
 *                  listing is taken down (NEO-973)
 *   priceTooHigh   historical only (NEO-809): nothing produces it now, BSC has
 *                  no price ceiling; old sync records carry it
 *   noCondition    a copy with no condition NB can map to the platform's
 *   graded         a graded copy (raw only, NEO-373 does slabs)
 *   notOnSheet     the platform's sheet for this variant has no row for it
 *   rejected       the platform refused the row; `detail` is NB's sentence
 *                  for a refusal NB has seen the platform return, else the
 *                  platform's own one-line reason, sanitised and capped
 *                  (NEO-762), else NB's sentence for the step
 *   missingAspect  (eBay) a field eBay requires for the card category is not
 *                  one NB can fill for this card; `detail` is eBay's aspect
 *                  name as eBay sent it: it describes eBay's requirement,
 *                  never NB data
 *   noPhoto        (eBay) no copy in the (card, condition) group has a photo,
 *                  and no raw copy of the card outside the listed boxes in
 *                  that group has one to lend (NEO-973); eBay needs one and a
 *                  live listing is withdrawn. Also a photo NB holds but cannot
 *                  send this run, which never withdraws
 *   setupIncomplete (eBay) the collector's eBay settings (shipping, payment,
 *                  returns, location) are not complete, so nothing was sent
 *   noLeague       (eBay, NEO-569) the card carries no NB league yet
 *                  (`cardChecklist.leagueId`), so eBay's League cannot be
 *                  filled; an admin sets it in the card panel. Never
 *                  withdraws a live listing
 *   titleTooLong   (eBay, NEO-535) the card's stored title is over eBay's 80
 *                  characters; NB never cuts it (a cut would chop the print
 *                  run), so the card waits for a shorter title in the set
 *                  builder. NB's own hold, not a platform refusal
 *   noAutographType (eBay, NEO-978) the card carries AU and nobody has
 *                  said how it was signed (On Card or Sticker/Label); an admin
 *                  answers it in the card panel. NB's own hold; a live listing
 *                  is left as it is
 *   sharedTitle    (eBay, NEO-979) a distinct copy whose listing title another
 *                  copy of the card already lists under; the collector says what
 *                  sets it apart (`collectionCopies.listingLabel`)
 *   graderNotTaken (MySlabs, NEO-749) a graded copy whose grader the
 *                  platform does not take (TAG). NB's hold; a live listing
 *                  is left alone
 *   mayBeListed    (MySlabs, NEO-774) the answer to this card's slab create was
 *                  lost and MySlabs' for-sale list came back empty while NB
 *                  has a slab on the account that is, or may be, live (NEO-819:
 *                  vacation mode), so the slab cannot be ruled out; NB never posts a second
 *                  one; the collector checks MySlabs and releases it
 *                  (`releaseMyslabsPosting`)
 * A new reason widens this union (additive, deploy before writing it).
 * Removing one needs every row carrying it cleared first: the listing tables
 * here and, since NEO-720, `requests.detail.cards[].reason` (a collector's sync
 * request keeps the reason it was sent with until the crew closes it, and after).
 */
export const listingProblemReasonValidator = v.union(
  v.literal("noLink"),
  v.literal("sharedLink"),
  v.literal("numberMismatch"),
  v.literal("noPrice"),
  v.literal("priceTooHigh"),
  v.literal("noCondition"),
  v.literal("graded"),
  v.literal("notOnSheet"),
  v.literal("rejected"),
  v.literal("missingAspect"),
  v.literal("noPhoto"),
  v.literal("setupIncomplete"),
  v.literal("noLeague"),
  v.literal("titleTooLong"),
  v.literal("noAutographType"),
  v.literal("sharedTitle"),
  v.literal("graderNotTaken"),
  v.literal("mayBeListed"),
);

/**
 * NEO-720 — what a request is about. A new kind adds a literal here AND a
 * member to `requestValidator` (both additive; see the widening rule in the
 * `requests` table comment). `lib/requests/kinds.ts` keys its registry on
 * this, and `requests.ts` pins the two together at compile time.
 */
export const requestKindValidator = v.union(v.literal("sync"), v.literal("card"), v.literal("set"), v.literal("photo"));

/** NEO-720 — `open` until either side closes it; any reply on a closed one reopens it. */
export const requestStateValidator = v.union(v.literal("open"), v.literal("closed"));

/** NEO-720 — the two sides of every thread. The crew is one shared side. */
export const requestSideValidator = v.union(v.literal("collector"), v.literal("crew"));

/** NEO-720 — how a sync request was closed by the crew (was the NEO-536 sync report's `fixed`/`notABug` status). */
export const syncResolutionValidator = v.union(v.literal("fixed"), v.literal("notABug"));
/** NEO-720 — how a card or set request was decided (was `cardRequestStatusValidator` minus `waiting`). */
export const catalogResolutionValidator = v.union(v.literal("added"), v.literal("declined"));
/** Every resolution, for a close event on a message. Widen with each kind's own validator. */
export const requestResolutionValidator = v.union(syncResolutionValidator, catalogResolutionValidator);

/** NEO-720 — a thread event a message may carry. */
export const requestEventValidator = v.union(v.literal("closed"), v.literal("reopened"));

/** One held-back card a sync request names (the NEO-536 sync report's `cards` shape, unchanged). */
export const syncRequestCardValidator = v.object({
  cardId: v.id("cardChecklist"),
  reason: listingProblemReasonValidator,
  /** `rejected`/`missingAspect` only, at most 200 characters. Display-only for the crew. */
  detail: v.optional(v.string()),
});

export const syncRequestSubjectValidator = v.object({
  variantId: v.id("selectorOptions"),
  platform: listingPlatformValidator,
});
export const syncRequestDetailValidator = v.object({
  /** At most 30; may be empty for a failed-sync report. */
  cards: v.array(syncRequestCardValidator),
  /** Every reportable held-back card, cut or not. */
  heldBack: v.number(),
  /** NB's own failure sentence (`marketplaceListingSyncs.lastError`, at most 300), display only. */
  failure: v.optional(v.string()),
});

export const cardRequestSubjectValidator = v.object({
  /** The private card the request made; absent once an approval moved it onto the NB card. */
  privateCardId: v.optional(v.id("privateCards")),
});
export const cardRequestDetailValidator = v.object({
  /** The search box's text when the collector asked, raw, at most 200. */
  searched: v.optional(v.string()),
  /** On an added request: the NB card it became. */
  addedCardId: v.optional(v.id("cardChecklist")),
});

export const setRequestSubjectValidator = v.object({
  /** The private set the request made; absent once its last private card was filed. */
  privateSetId: v.optional(v.id("privateSets")),
});
export const setRequestDetailValidator = v.object({
  searched: v.optional(v.string()),
  /** On an added request: the NB set it became. */
  addedSetId: v.optional(v.id("selectorOptions")),
});

/** NEO-381 — one side of a card photo. */
export const photoSideValidator = v.union(v.literal("front"), v.literal("back"));

/** NEO-381 — where a `catalogCardPhotos` row stands (see the table). */
export const catalogPhotoStatusValidator = v.union(
  v.literal("pending"),
  v.literal("submitted"),
  v.literal("live"),
  v.literal("replaced"),
  v.literal("failed"),
);
/**
 * NEO-381 — how a `catalogCardPhotos` row was made:
 *   upload      an admin's upload in the set builder or Tidy Up
 *   edit        an admin's turn/crop of the side's live stock photo
 *   suggestion  a collector's copy photo, re-rendered (a `photo` request)
 *   cardRequest a "Request a card" photo the approving admin chose to use
 * NEO-976 — copies of photos whose owner agreed to share them:
 *   scan        a saved Add Cards scan
 *   handPhoto   a photo they added to a copy by hand
 *   ownerLoad   the one-time load of an owner's earlier photos. Its own
 *               value, so the load never counts against the daily sharing cap
 * Each source is counted for its caps through `by_added_by_source`.
 */
export const catalogPhotoSourceValidator = v.union(
  v.literal("upload"),
  v.literal("edit"),
  v.literal("suggestion"),
  v.literal("cardRequest"),
  v.literal("scan"),
  v.literal("handPhoto"),
  v.literal("ownerLoad"),
);
/** NEO-976 — the `catalogCardPhotos` sources made from a photo its owner shared. */
export const SHARED_PHOTO_SOURCES = ["scan", "handPhoto", "ownerLoad"] as const;

/**
 * NEO-381 — a collector's suggested stock photo for a catalog card. The
 * suggested files are `catalogCardPhotos` rows carrying this request's id
 * (`by_request`), never fields here.
 */
export const photoRequestSubjectValidator = v.object({
  cardId: v.id("cardChecklist"),
});
export const photoRequestDetailValidator = v.object({
  /** The sides suggested, front first; one or two, no repeats. A snapshot for the thread. */
  sides: v.array(photoSideValidator),
});

/** Fields every request carries, whatever its kind. */
const requestCommonFields = {
  ownerId: v.string(),
  state: requestStateValidator,
  /** Who closed it last; cleared on reopen. */
  closedBy: v.optional(requestSideValidator),
  /** The crew member's id on a crew close. Server-only: never in a collector projection. */
  closedById: v.optional(v.string()),
  /** When it was closed last; cleared on reopen. While `awaitingSync` is set it is the fix time. */
  closedAt: v.optional(v.number()),
  /** Snapshot of what it is about, for lists after the subject is gone. */
  label: v.string(),
  /** When it was first opened (backfill: the legacy row's `_creationTime`). Never moves. */
  openedAt: v.number(),
  /**
   * The newest thing either side would see: open, every message (body or
   * event), a re-report that changed the snapshot. The collector lists and
   * both unread lists sort on it. Never bumped by markRead or the settle.
   */
  activityAt: v.number(),
  /** Who posted the newest message; absent with no messages ("Your move" / "Waiting on our crew"). */
  lastMessageFrom: v.optional(requestSideValidator),
  /** When the crew first posted (body or event). Set once. Hides a sync report's Withdraw. */
  crewMessageAt: v.optional(v.number()),
  /** Messages on the thread (bodies and events). The thread cap reads this, never a count query. */
  messageCount: v.number(),
  /** The collector has something they have not opened. Set by a crew post with a body, cleared by markRead. */
  collectorUnread: v.boolean(),
  /** The crew (shared) has something unopened. Set by a collector post with a body, cleared by crewMarkRead. */
  crewUnread: v.boolean(),
  lastUpdated: v.number(),
};

export const syncRequestValidator = v.object({
  ...requestCommonFields,
  kind: v.literal("sync"),
  /** Survives a reopen. */
  resolution: v.optional(syncResolutionValidator),
  subject: syncRequestSubjectValidator,
  detail: syncRequestDetailValidator,
  /**
   * Mark fixed set it; the drain's settle clears it when a sync that started
   * after `closedAt` finishes cleanly holding none of `detail.cards`. A reopen
   * clears it. Only ever `true` or absent (index reads use eq(true)).
   */
  awaitingSync: v.optional(v.literal(true)),
});
export const cardRequestValidator = v.object({
  ...requestCommonFields,
  kind: v.literal("card"),
  resolution: v.optional(catalogResolutionValidator),
  subject: cardRequestSubjectValidator,
  detail: cardRequestDetailValidator,
});
export const setRequestValidator = v.object({
  ...requestCommonFields,
  kind: v.literal("set"),
  resolution: v.optional(catalogResolutionValidator),
  subject: setRequestSubjectValidator,
  detail: setRequestDetailValidator,
});
/** NEO-381 — `added`: the suggestion is the card's live stock photo now; `declined`: its files were deleted. */
export const photoRequestValidator = v.object({
  ...requestCommonFields,
  kind: v.literal("photo"),
  resolution: v.optional(catalogResolutionValidator),
  subject: photoRequestSubjectValidator,
  detail: photoRequestDetailValidator,
});
/** A whole stored request. Returns validators that echo a row use this (or a projection of it). */
export const requestValidator = v.union(
  syncRequestValidator,
  cardRequestValidator,
  setRequestValidator,
  photoRequestValidator,
);

/**
 * NEO-415 — one step of a variant's listing run, as the Sync status tab shows
 * it (`marketplaceListingSyncs.progress`). NB vocabulary only: the web writes
 * each label from `kind` and NB's condition names; no marketplace value is
 * stored here.
 *   check    compare the collector's boxes with what is listed: the first step
 *            of an eBay run, and all of a run that finds nothing to do, so a
 *            run that sent nothing still says what it did
 *   read     (BSC) read one condition's sheet
 *   send     (BSC) the PUT carrying the changes
 *   confirm  (BSC) read one condition back after the PUT
 *   photos   (BSC seller photos, eBay pictures) upload photos
 *   items    (eBay) create or replace inventory items
 *   offers   (eBay) create or update offers, and price-and-quantity updates
 *   publish  (eBay) publish offers
 *   withdraw (eBay) take down listings whose count went to 0
 * `condition` and `conditions` are set on read and confirm only: the NB
 * conditions that sheet carries (`conditions`, best first; BSC folds Mint
 * and Near Mint into one modern sheet), `condition` its first. A read or
 * confirm with neither covers the sheets NB lists nothing under (old rows
 * NB may still have to zero).
 */
export const listingSyncStepKindValidator = v.union(
  v.literal("check"),
  v.literal("read"),
  v.literal("send"),
  v.literal("confirm"),
  v.literal("photos"),
  v.literal("items"),
  v.literal("offers"),
  v.literal("publish"),
  v.literal("withdraw"),
);
export const listingSyncStepStatusValidator = v.union(
  v.literal("waiting"),
  v.literal("working"),
  v.literal("done"),
  v.literal("failed"),
);
/**
 * NEO-415 — one step of eBay "Set me up" (`ebayConnect.createStandardPolicies`):
 * which policy (or the look at the account before any), its label in NB's
 * words (NB's own policy names), and where it stands. `had`: the account
 * already has it, so nothing is made; `stopped`: an earlier step stopped the
 * run before this one.
 */
export const ebaySetupStepValidator = v.object({
  step: v.union(
    v.literal("check"),
    v.literal("tracked"),
    v.literal("free"),
    v.literal("payment"),
    v.literal("returns"),
    v.literal("ese"),
  ),
  label: v.string(),
  status: v.union(
    v.literal("waiting"),
    v.literal("working"),
    v.literal("done"),
    v.literal("failed"),
    v.literal("had"),
    v.literal("stopped"),
  ),
});

/** The latest Set me up run on `ebaySellerSettings.setupProgress`. */
export const ebaySetupProgressValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  steps: v.array(ebaySetupStepValidator),
});

export const listingSyncStepValidator = v.object({
  kind: listingSyncStepKindValidator,
  condition: v.optional(collectionCopyConditionValidator),
  conditions: v.optional(v.array(collectionCopyConditionValidator)),
  status: listingSyncStepStatusValidator,
  finishedAt: v.optional(v.number()),
  /**
   * PR 451 (NEO-487) — measured by the BSC call recorder, never the step's
   * elapsed time: set while a BSC call of this step is outstanding (written on
   * the recorder's 0 → 1 edge, cleared on its debounced 1 → 0 edge), and the
   * total time this step has spent waiting on BSC so far.
   */
  marketplaceWaitingSince: v.optional(v.number()),
  marketplaceWaitMs: v.optional(v.number()),
});
export const listingSyncProgressValidator = v.object({
  /** The claim that started this run (`listingDrain.claimVariant`). */
  runStartedAt: v.number(),
  steps: v.array(listingSyncStepValidator),
});

/**
 * NEO-496 — one stored row of a publisher checklist (`publishedChecklistChunks`).
 * The server re-check (`convex/lib/publishedChecklistCheck.ts`) is the only
 * thing that builds one: `noNumber` / `noTeam` / `prospect` are only ever
 * stored as `true`.
 *
 * NEO-591 — `prospect`: the team cell said "Prospect" / "Prospect (X)", so the
 * card is born with the Prospect Card attribute. The X of "Prospect (X)" is
 * the card's printed team (Jason, 2026-11-19) and is stored in `teams` like any
 * other. `prospectTeams` is DEPRECATED: an earlier build stored the X here, out
 * of `teams`. Nothing writes it now; the fetch folds it into `teams` on read
 * (`foldLegacyProspectTeams`). Kept optional so a row stored by that build
 * still passes the schema; remove it once no deployment holds one.
 */
export const publishedChecklistStoredRowValidator = v.object({
  number: v.string(),
  players: v.array(v.string()),
  teams: v.array(v.string()),
  noNumber: v.optional(v.boolean()),
  noTeam: v.optional(v.boolean()),
  /**
   * NEO-616 — the card's print run ("/5" is 5) as the file printed it, an
   * integer 1..MAX_BSC_PRINT_RUN; absent when the file gives none. Only the
   * re-check sets it, and only from a valid value.
   */
  printRun: v.optional(v.number()),
  /**
   * NEO-714 — the card's print run when the file gives one that is NOT
   * serial numbered ("PR25812", "PR: 25812"), an integer 1..MAX_BSC_PRINT_RUN.
   * Never read as "/N".
   */
  unnumberedPrintRun: v.optional(v.number()),
  prospect: v.optional(v.boolean()),
  /**
   * NEO-715 — the checklist prints the card as a rookie ("RC" / "ROOKIE") or as
   * a manager card. Claims about the card, like `prospect`: only `true` is ever
   * stored (`checkPublishedChecklist`). A card created from the row is born with
   * the RC / MGR chip; nothing reads them to pair.
   */
  rookie: v.optional(v.boolean()),
  manager: v.optional(v.boolean()),
  /**
   * NEO-743 — card-type chips the checklist prints for the card ("LL", "CL",
   * "AS", ...), upper-cased tokens. A claim like `rookie` / `manager`: a card
   * made from the row is born with them. Nothing reads them to pair.
   */
  chips: v.optional(v.array(v.string())),
  /** DEPRECATED (NEO-591): never written; see the note above. */
  prospectTeams: v.optional(v.array(v.string())),
  // NEO-591 — which of `teams` sat INSIDE the Prospect parens when only some
  // did ("Cincinnati Reds / Prospect (Frisco)": ["Frisco"]; `[]` for a
  // "Prospect" beside plain teams). Display only, so the row reads as printed:
  // `teams` and `prospect` keep their meaning and nothing reads this back as
  // data. Set by `checkPublishedChecklist` only for such a mixed row, always a
  // subset of `teams` (so at most a card's team cap, each within the name cap);
  // a row without it (an all-prospect cell, or stored before the field) reads
  // every team as inside. Not the DEPRECATED `prospectTeams` above.
  prospectClaimedTeams: v.optional(v.array(v.string())),
  // NEO-591 (variations) — the checklist's own note for a variation row
  // ("photo variation"), at most `MAX_VARIATION_NAME` characters with no
  // control characters (`checkPublishedChecklist`). Becomes the variation
  // name of a card created from the row.
  variationName: v.optional(v.string()),
  // NEO-645 — the subject a row printed that names no person ("Checklist",
  // "Team Card", "Mets TC"), as printed and cleansed, for a row with no
  // players. The card made from the row is named by it. Never a player and
  // never read for pairing. At most `MAX_PLAYER_NAME_LENGTH` characters
  // (`checkPublishedChecklist`).
  cardName: v.optional(v.string()),
});
/** NEO-496 — a publisher checklist's life: uploading → ready → retired, or uploading → retired. */
export const publishedChecklistStatusValidator = v.union(
  v.literal("uploading"),
  v.literal("ready"),
  v.literal("retired"),
);
/** NEO-496 — what the operator uploaded. */
export const publishedChecklistFormatValidator = v.union(
  v.literal("xlsx"),
  v.literal("pdf"),
  v.literal("csv"),
  v.literal("tsv"),
  v.literal("txt"),
  v.literal("paste"),
);
/**
 * NEO-941 — where a stored set checklist came from, so an agent can weigh it
 * (Jason, 2026-12-22: "so long as the agent feels it is reliable it is
 * acceptable but the agent must then be aware of the status if there are
 * conflicts then BSC/SL should be more trusted than an uploaded checklist").
 * `upload` is a file an operator chose in the browser (a row with no field is
 * one), `link` a file the server fetched from an allowlisted address, and
 * `agentText` text an MCP agent pasted. Display and weighing only; no rule
 * keys on it.
 */
export const publishedChecklistSourceKindValidator = v.union(
  v.literal("upload"),
  v.literal("link"),
  v.literal("agentText"),
);

/**
 * NEO-681 — the Set Up wizard's fetch cache and build queue. Shared by the
 * schema and the args/returns of marketplaceFetchCache.ts, setUpFetch.ts and
 * setUp.ts. Widen only while rows exist.
 */
export const fetchCacheSideValidator = v.union(v.literal("bsc"), v.literal("sportlots"));
export const fetchCacheKindValidator = v.union(v.literal("checklist"), v.literal("options"));
export const fetchCacheStatusValidator = v.union(
  v.literal("waiting"),
  v.literal("fetching"),
  v.literal("ok"),
  v.literal("failed"),
);
export const setUpJobKindValidator = v.union(v.literal("checklist"), v.literal("parallel"));
export const setUpJobStatusValidator = v.union(
  v.literal("queued"),
  v.literal("building"),
  v.literal("parked"),
  v.literal("failed"),
  v.literal("built"),
  // NEO-681: an operator-skipped row (and the parallels that cannot build
  // without it). Never claimed; the leaf is left as it is.
  v.literal("skipped"),
);
/** Mirrors `fetchSourceValidator` (selectorOptions.ts, `fetchCardChecklist`'s `sources`). */
export const setUpFetchSourceValidator = v.union(
  v.literal("bsc"),
  v.literal("sportlots"),
  v.literal("checklist"),
);
/** NEO-1107: what a built parallel's row has to say (`lib/setUp/buildNote`). */
export const setUpJobNoteValidator = v.object({
  check: v.optional(v.string()),
  leftOff: v.optional(v.string()),
});

/**
 * PR 451 (NEO-478) — where the operator's publisher checklist disagrees with
 * the marketplace on one card. `marketplace` is what the card carries (the
 * merged marketplace answer), `checklist` what the publisher's row says. Each
 * side is present only when that field disagrees. Bounded by
 * `startCandidateBatch` (MAX_CARD_PLAYERS / MAX_CARD_TEAMS, name length).
 */
export const checklistConflictSidesValidator = v.object({
  marketplace: v.array(v.string()),
  checklist: v.array(v.string()),
  /**
   * NEO-736 — the server read this players disagreement with the Tidy Up cameo
   * rule (`tidyCameo.cameoOfferForValues`) and the button would be offered.
   * Match Cards shows no name pills for it; Tidy Up asks. Written once at
   * fetch (or for a hand link), read by Match Cards; absent means no.
   */
  cameoShaped: v.optional(v.literal(true)),
});
/**
 * The teams side of a conflict. `prospectClaim` is DEPRECATED (NEO-591): an
 * earlier build marked a "Prospect (X)" checklist side with it. Nothing writes
 * or reads it now; kept optional so a stored conflict still passes the schema.
 */
export const checklistTeamConflictSidesValidator = v.object({
  marketplace: v.array(v.string()),
  checklist: v.array(v.string()),
  prospectClaim: v.optional(v.literal(true)),
});
export const checklistConflictValidator = v.object({
  players: v.optional(checklistConflictSidesValidator),
  teams: v.optional(checklistTeamConflictSidesValidator),
});

/**
 * NEO-640 — which lookup paired a matched row's BSC and SportLots halves:
 * a stored link ("stored"), the cross-reference ("crossRef"), the variation
 * rules ("variation"), the card number ("number") or the player/card name
 * ("name"). Defined here, beside the table that stores it, so the schema's
 * `checklistCandidates.pairedBy` and the fetch's wire shape cannot drift;
 * `checklistCandidates.ts` imports it (and re-exports it for its callers).
 */
export const marketplacePairViaValidator = v.union(
  v.literal("stored"),
  v.literal("crossRef"),
  v.literal("variation"),
  v.literal("number"),
  v.literal("name"),
);

/**
 * NEO-496 — a publisher-checklist row a fetched card was paired with on the
 * server, in the shape Match Cards lists a row (`ChecklistLinkRow`) plus the
 * name the row has as a card of its own (`checklistOnlyCard`). `teams` are
 * resolved like a checklist-only card's; `noTeam` is the row's "No Team".
 *
 * NEO-591 — `prospect` is the row's Prospect claim; its X is in `teams`, so
 * `teams` and `prospect` rebuild the row exactly and an unlinked row that is
 * linked again still carries its claim. `prospectTeams` is DEPRECATED: an
 * earlier build held the X there; nothing writes it now.
 */
export const checklistPairedRowValidator = v.object({
  number: v.string(),
  players: v.array(v.string()),
  teams: v.array(v.string()),
  noNumber: v.optional(v.literal(true)),
  noTeam: v.optional(v.literal(true)),
  prospect: v.optional(v.literal(true)),
  // NEO-715 — the row's rookie / manager claims, so an Unlink or a relink puts
  // back the same row and the card made from it keeps its RC / MGR chip.
  rookie: v.optional(v.literal(true)),
  manager: v.optional(v.literal(true)),
  /**
   * NEO-743 — card-type chips the checklist prints for the card ("LL", "CL",
   * "AS", ...), upper-cased tokens. A claim like `rookie` / `manager`: a card
   * made from the row is born with them. Nothing reads them to pair.
   */
  chips: v.optional(v.array(v.string())),
  /** DEPRECATED (NEO-591): never written. */
  prospectTeams: v.optional(v.array(v.string())),
  // Collector review — the row's team cell AS PRINTED ("Seattle", "Prospect
  // (Oklahoma)"), for display only: Match Cards reads it on the row and in its
  // Unlink label. Present only when it differs from `teams` joined (a settled
  // Prospect (X) or a team printed as a place); nothing reads it back as data.
  claim: v.optional(v.string()),
  // NEO-591 (variations) — the checklist's own note for a variation row
  // ("Photo variation"), so an Unlink or a relink puts back the same
  // checklist-only variation card, name included. Bounded when the row is
  // stored (`MAX_VARIATION_NAME`).
  variationName: v.optional(v.string()),
  cardName: v.string(),
});

/**
 * NEO-496 — the card as it was before the paired row was applied, for an
 * operator Unlink in Match Cards.
 *
 *  - `players`: the card's own players (absent: it had none).
 *  - `teamsFromRow`: the row settled the card's team (`teamLookup:
 *    "checklist"`), so BSC was never asked. Only then do `teams` /
 *    `teamLookup` say what to put back; otherwise the card's teams are its
 *    own (or its lookup's, which lands later) and Unlink leaves them alone.
 *  - `teams`: the card's own teams before the row (absent: none).
 *  - `teamLookup: "failed"`: the card had no team of its own and a BSC
 *    listing whose team lookup was skipped because the row answered it.
 *    "failed" is the data-missing state (rule 8): no listing claim stands,
 *    so the wizard's Teams step pre-fills it from NB's own evidence like any
 *    other card (NEO-639), and the operator confirms the team.
 */
export const checklistPairRevertValidator = v.object({
  players: v.optional(v.array(v.string())),
  teamsFromRow: v.boolean(),
  teams: v.optional(v.array(v.string())),
  teamLookup: v.optional(v.literal("failed")),
  // NEO-591 (names first, numbers confirm) — the card's own number before the
  // row was applied. Present only when the pair changed it (the row's number
  // outranks the marketplace's, `preferCardNumber`), so Unlink puts it back.
  cardNumber: v.optional(v.string()),
});

/**
 * NEO-591 — the numbers each source printed for a card the sources paired by
 * NAME while their numbers differ ("OV-ANFI" on BuySportsCards, "NNO" on the
 * publisher checklist). Names pair a card; a number only confirms, so a pair
 * whose numbers differ is kept and shown with all of them. The card itself
 * carries one number (`preferCardNumber`: letters over digits over none).
 * Absent on every pair whose numbers agree. A key is present only when that
 * source is in the pair. Each value is held to `MAX_SOURCE_NUMBER_LENGTH`
 * (checklistCandidates.ts) when written.
 */
export const sourceNumbersValidator = v.object({
  bsc: v.optional(v.string()),
  sportlots: v.optional(v.string()),
  checklist: v.optional(v.string()),
});

/**
 * NEO-711 — why a card's CURRENT generated title waits in Tidy Up, stored in
 * the same patch as the title by every title writer (`titleCutFields`,
 * features/listingInputs.ts). Named facts, never the cut list's step numbers
 * (those renumber when a step is inserted). Present only when the written title
 * is the generator's own, flagged `listingTitleTruncated`, within eBay's cap,
 * and a whole team or the card number is out of it; otherwise absent. A reason
 * implies the flag. It counts only while `title === card.listingTitle`
 * (`titleCutReasonOf`), so a writer that changed only the title releases
 * nothing. Read by attention against the card's own checklist row's
 * `metadata.dropTeamWhenNecessary` / `dropNumberWhenNecessary`.
 */
export const listingTitleCutReasonValidator = v.object({
  /** The title this reason describes; it counts only while === card.listingTitle. */
  title: v.string(),
  /** Which Drop chips apply: the whole team / the card number is out of the title. */
  cut: v.object({ team: v.boolean(), number: v.boolean() }),
  /** Whether the card stops waiting with team / number / both quiet. */
  releasedBy: v.object({ team: v.boolean(), number: v.boolean(), both: v.boolean() }),
});

// ── NEO-645: One-card Tidy Up ───────────────────────────────────────────────
//
// The shared validators below are exported and imported by `getCardChecklist`
// and the card attention code. No hand copies: the strict-returns memory
// records hand-copied validators as a past source of drift.

/**
 * NEO-645 — which source printed a value, as a LABEL for the Sources-disagree
 * tile. The same slot keys `sourceNumbersValidator` uses. A closed union, and
 * widening it for a new source is additive. Keys are labels only: no rule may
 * prefer a source by key (product invariant 4).
 */
export const sourceKeyValidator = v.union(
  v.literal("bsc"),
  v.literal("sportlots"),
  v.literal("checklist"),
);

/**
 * NEO-645 — one field on which the sources still disagree AFTER parsing
 * through the shared name matcher ("Judge / Soto" and "Judge | Soto" are one
 * value, Acuña and Acuna are one value; those are never stored).
 *
 * While an entry is present the field holds nothing: no links and no pending
 * names, which is what keeps the losing side out of the walk. NB never picks a
 * side: the operator's pick writes the field and removes the entry (NEO-656).
 *
 * Bounds, enforced by the writer (the validator cannot): at most 3 values per
 * field, at most MAX_CARD_PLAYERS (20) / MAX_CARD_TEAMS (8) names per value,
 * each name at most 120 characters, and `getConvexSize(sourceDisagreements)`
 * at most 4096 bytes. The array lands on rows `getCardChecklist` reads for the
 * whole leaf, so an uncapped worst case (about 43 KB a card) would pass the
 * 16 MiB query read limit on a 900-card leaf.
 */
export const sourceDisagreementValidator = v.object({
  field: v.union(v.literal("players"), v.literal("teams")),
  values: v.array(
    v.object({
      value: v.array(v.string()),
      sources: v.array(sourceKeyValidator),
    }),
  ),
});

/**
 * NEO-645 — why the commit wrote a team onto a card that would otherwise have
 * saved teamless (Jason, 2026-11-21, Q1 = A): "otherCards" is the same player's
 * team on other cards (this batch, or the set's stored cards); "career" is the
 * one team his career window gives. Copy only; no rule keys on it.
 */
export const tidyTeamFillReasonValidator = v.union(
  v.literal("otherCards"),
  v.literal("career"),
);

/**
 * NEO-335 / PR 451 — how a card's fetch-time team answer was reached:
 * "answered" (BSC replied), "failed" (the BSC call failed), "checklist" (the
 * operator's publisher checklist answered it; BSC was not asked). The one
 * definition the candidate row, the preview card and the commit chunk share.
 */
export const cardTeamLookupValidator = v.union(
  v.literal("answered"),
  v.literal("failed"),
  v.literal("checklist"),
);

/**
 * NEO-370 — why a sold line was not (fully) applied to the collector's box
 * copies. NB-authored, like the listing reasons above.
 *   unmatched    no NB card could be found for the line (SKU and id both fail)
 *   linkMismatch the SKU's NB card does not carry the line's platform id
 *   oversold     more sold than NB held for sale; the copies went to 0 and
 *                `shortBy` says how many could not be taken off
 */
export const saleItemProblemValidator = v.union(
  v.literal("unmatched"),
  v.literal("linkMismatch"),
  v.literal("oversold"),
);

/**
 * NEO-475 — why a BuySportsCards call failed, as the telemetry classifies it.
 *   http         BSC answered with a non-2xx status
 *   timeout      no response headers before the call's deadline
 *   body_timeout headers arrived, the body did not before the deadline
 *   network      the fetch threw (connection reset, DNS, TLS); `errCode` says which
 *   parse        a 2xx body that would not parse
 */
export const bscCallKindValidator = v.union(
  v.literal("http"),
  v.literal("timeout"),
  v.literal("body_timeout"),
  v.literal("network"),
  v.literal("parse"),
);

/**
 * NEO-475 — one failed BSC call, the `bsc_call_failed` detail line minus its
 * `msg`. Every string is already scrubbed by the emitter
 * (`convex/lib/bscCallTelemetry.ts`) and capped again by
 * `bscCallStats.record`. `headers` is an allowlist of response headers only;
 * no request header, token, credential or seller id is ever stored.
 */
export const bscCallSampleValidator = v.object({
  op: v.optional(v.string()),
  pathTemplate: v.optional(v.string()),
  bscCardId: v.optional(v.string()),
  kind: bscCallKindValidator,
  status: v.optional(v.number()),
  durationMs: v.optional(v.number()),
  timeoutMs: v.optional(v.number()),
  attempt: v.optional(v.number()),
  inflight: v.optional(v.number()),
  errCode: v.optional(v.string()),
  headers: v.optional(v.record(v.string(), v.string())),
  body: v.optional(v.string()),
  deployment: v.optional(v.string()),
  at: v.optional(v.number()),
});

/**
 * NEO-475 — one action invocation's (or one seller session's) BSC calls,
 * mergeable with any other: counts add, `maxInflight` and `lat.max` take the
 * max, `lat.min` the min, and `lat.buckets` add element-wise. The buckets have
 * FIXED edges (`BSC_LATENCY_BUCKET_EDGES_MS` in `bscCallStats.ts`: ten edges
 * plus the overflow bucket, so always eleven), which is what lets p50/p95 be
 * computed across invocations. `deployment` is optional because
 * `observability.deploymentName()` is undefined off-cloud (tests, local).
 */
export const bscCallSummaryFields = {
  op: v.string(),
  deployment: v.optional(v.string()),
  startedAt: v.number(),
  endedAt: v.number(),
  calls: v.number(),
  ok: v.number(),
  byKind: v.record(v.string(), v.number()),
  byStatus: v.record(v.string(), v.number()),
  maxInflight: v.number(),
  suppressed: v.number(),
  lat: v.object({
    min: v.number(),
    max: v.number(),
    sum: v.number(),
    buckets: v.array(v.number()),
  }),
  /** At most five failure samples (`bscCallStats.record` caps it). */
  samples: v.array(bscCallSampleValidator),
  /**
   * NEO-552 — calls the BSC call gate refused, by reason (open, probing,
   * throttled, gate_unavailable). Never sent, so in no other count.
   */
  refused: v.optional(v.record(v.string(), v.number())),
};
export const bscCallSummaryValidator = v.object(bscCallSummaryFields);

/**
 * NEO-743 / NEO-915 — what an `attributeTags` row says a chip token means.
 * Shared by the table and the retitle job's `oldMeaning`, so the stored shapes
 * cannot drift. Our own code writes it, so it is a closed union: a new meaning
 * is additive and must deploy before anything writes it.
 *
 * NEO-915 (Jason, 2026-12-19: "If a tag has no name and no chip then it is
 * dropped"; a chip is free text of at most 4 characters; a name is printed in
 * the description) — new saves write ONLY `tag`; the three older members are
 * still read, because the table holds rows of every kind. Every reader goes
 * through `readTagMeaning` (`lib/attributeTags.ts`), which gives it `{chip?,
 * name?}` whatever the row holds:
 *
 * - `tag`: the admin's chip and name, each optional. Neither: the tag is left
 *   out of listings.
 * - `named` (old): a name only.
 * - `dropped` (old): neither.
 * - `chip` (old): the token was one of NB's own card-type chips (or RC); read as
 *   that chip with its starting name.
 *
 * There is no "unknown" member: unknown is the ABSENCE of a row.
 */
export const attributeTagMeaningValidator = v.union(
  v.object({ kind: v.literal("named"), name: v.string() }),
  v.object({ kind: v.literal("dropped") }),
  v.object({ kind: v.literal("chip"), chip: v.string() }),
  v.object({
    kind: v.literal("tag"),
    chip: v.optional(v.string()),
    name: v.optional(v.string()),
  }),
);

// Using Clerk for authentication - users are identified by Clerk user IDs
/**
 * NEO-787 — one usage count as the admin dashboard shows it: the total, how
 * many were added in the 7 complete US Central days ending yesterday, and
 * whether a bound stopped the count early (shown "N+"). `daily` is that
 * window split by day, oldest first (the row's `days` names them) and
 * `new7d` is its sum; optional so a row written before it stays valid. Shared by the `usageSnapshots` row and the `latest`
 * query so the stored and wire shapes cannot drift.
 */
export const usageStatValidator = v.object({
  total: v.number(),
  new7d: v.number(),
  partial: v.boolean(),
  daily: v.optional(v.array(v.number())),
});
/** NEO-787 — the three counts for one view (Everyone, or Without admins). */
export const usageViewValidator = v.object({
  users: usageStatValidator,
  collection: usageStatValidator,
  inventory: usageStatValidator,
});

export default defineSchema({
  /**
   * NEO-120 — one row per postage label actually bought from EasyPost.
   *
   * **This IS the shipments table** (NEO-121 decision 2). The ticket named a
   * separate `shipments` table before NEO-120 landed this one; renaming a
   * Convex table is a copy migration for no gain, so scan visibility was added
   * here as optional fields instead. Rows bought before NEO-121 stay valid and
   * simply render as "no scans yet".
   *
   * `easypostShipmentId` is stored alongside `labelUrl` on purpose — **EasyPost
   * label URLs expire.** The shipment id is how a reprint re-fetches a fresh
   * URL; a stored URL alone silently stops working after a while. It is also
   * the webhook's lookup key, hence `by_shipment`.
   *
   * `toAddress` is a snapshot, not a reference: what was on the label is a
   * historical fact and must not change if anything else is later edited.
   *
   * **The tracker fields below are seller-forgeable and are never proof of
   * delivery.** A seller can read their own webhook URL and HMAC secret in
   * their EasyPost dashboard, so they can post whatever tracker they like to
   * their own ingest path. That is acceptable — the blast radius is fake scan
   * lines on their own rows — but nothing downstream may treat these fields as
   * evidence that a package moved, was delivered, or was ever mailed. For a
   * letter there is no delivery scan at all: `out_for_delivery` is the normal
   * terminal state.
   *
   * Every stored tracker string is TRUNCATED and `scans` is CAPPED (newest
   * kept) by `shipmentTracking.applyTrackerSnapshot`, so a hostile payload
   * cannot push a row past the Convex document limit and turn EasyPost's
   * retry policy into a loop. Scans are a snapshot on the row rather than a
   * table because every event carries the full history (decision 3).
   *
   * **Orders link from the order's side** (NEO-800, replacing decision 7's
   * "no sale linkage yet"). A label carries one or more orders, and an order
   * sits on at most one label, so the link is ONE optional field on the sale:
   * `marketplaceSales.labelPurchaseId` (index `by_label`). Nothing is stored
   * here: the label row, its validator and every reader of it are unchanged,
   * and a label's orders are read through `marketplaceSales.by_label`.
   */
  labelPurchases: defineTable({
    userId: v.string(), // Clerk user ID
    easypostShipmentId: v.string(),
    trackingCode: v.string(),
    // Integer cents. Postage arrives as a decimal string ("0.78") and float
    // money accumulates error the moment you total a month of it.
    costCents: v.number(),
    weightOz: v.number(),
    toAddress: postalAddressValidator,
    labelUrl: v.string(),
    purchasedAt: v.number(),

    // NEO-121 — scan visibility. All optional: absent on every row bought
    // before this shipped, and on any row whose tracker has not reported yet.
    trackerId: v.optional(v.string()),            // trk_…, from the buy response or the first event
    trackingStatus: v.optional(v.string()),       // EasyPost status enum verbatim; the UI maps it to words
    trackingStatusDetail: v.optional(v.string()),
    trackerUpdatedAt: v.optional(v.number()),     // EasyPost updated_at (ms) — the monotonic guard
    lastScanAt: v.optional(v.number()),           // newest scan's time
    estDeliveryAt: v.optional(v.number()),
    publicTrackingUrl: v.optional(v.string()),    // EasyPost public_url; https only, checked before storing
    scans: v.optional(v.array(trackingScanValidator)), // capped at 50, newest kept
    // Server-side cooldown for the seller-facing "Check for new scans"
    // button: a refresh within 60 s is answered from the row without calling
    // EasyPost, so a click loop cannot burn the seller's key or 429 the buy
    // path. Distinct from `trackerUpdatedAt`, which is EasyPost's clock.
    lastRefreshAt: v.optional(v.number()),

    // NEO-764 — the buyer's scan page, `/track/<token>`. A BEARER CREDENTIAL:
    // anyone holding the token reads this row's status and scans, with no
    // sign-in. 16 random bytes as 22 base64url characters, minted at purchase
    // (`shipmentTracking.newScanPageToken`). Never a Convex id and never the
    // tracking code. It must never reach a log, an error message or a
    // returned row (`publicTracking.scanPage` reads it only as the index key).
    // Optional for good: rows bought before this shipped are filled by
    // `backfillScanPageTokens`, and a row with none simply has no link.
    scanPageToken: v.optional(v.string()),
  })
    .index("by_user", ["userId"])
    .index("by_shipment", ["easypostShipmentId"])
    .index("by_scan_page_token", ["scanPageToken"]),

  /**
   * NEO-121 — one row per seller, holding that seller's EasyPost webhook
   * registration. Under NEO-120 every seller has their own EasyPost account,
   * so a webhook has to be registered on each account with that seller's key
   * (through the browser service — the key never reaches Convex).
   *
   * **Why a per-seller token AND a per-seller secret** (decision 4): Convex
   * mints a random 32-byte URL token and a separate random 32-byte HMAC
   * secret per seller, and registers
   * `${CONVEX_SITE_URL}/webhooks/easypost/<urlToken>` with that secret. The
   * token finds this row; the row's secret verifies the body. There is no
   * shared platform secret to keep in sync across dev / preview / prod, and
   * one seller's secret forges nothing for another seller.
   *
   * **`urlToken` is a bearer credential**, not just an identifier: anyone
   * holding it can post to that seller's ingest path (the HMAC still gates
   * the write, but the token must be handled like the secret). Neither
   * `urlToken` nor `secret` may ever appear in a public validator, in any
   * response, or in a log line on either service.
   *
   * `lastError` is an NB-authored enum for exactly that reason: EasyPost's own
   * error text echoes the URL it rejected, and that URL contains the token, so
   * storing the upstream message would write the bearer credential into a
   * field a client could read.
   *
   * One row per user. Re-registration patches this row rather than inserting;
   * `url` is stored so a changed `CONVEX_SITE_URL` re-registers.
   */
  easypostWebhooks: defineTable({
    userId: v.string(), // Clerk user ID
    urlToken: v.string(), // SECRET — bearer credential, never leaves the server
    secret: v.string(),   // SECRET — HMAC key, never leaves the server
    webhookId: v.optional(v.string()), // hook_…; absent while registration is pending or failed
    mode: v.optional(v.union(v.literal("test"), v.literal("production"))),
    url: v.string(), // what was actually registered
    registeredAt: v.optional(v.number()),
    lastAttemptAt: v.number(), // read by the retry gate (>= 1h between attempts)
    lastError: v.optional(
      v.union(
        v.literal("rejected"),     // EasyPost refused the registration
        v.literal("unauthorized"), // the seller's key was rejected
        v.literal("unavailable"),  // browser service unreachable, or a preview site
        v.literal("no_key"),       // the seller has no EasyPost key saved
      ),
    ),
    lastEventAt: v.optional(v.number()), // last verified event we accepted
    disabledAt: v.optional(v.number()),  // mirrored from EasyPost if we learn of it
  })
    .index("by_user", ["userId"])
    .index("by_token", ["urlToken"]),

  // Users table for storing Clerk user data
  users: defineTable({
    email: v.optional(v.string()),
    name: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    // Store the Clerk user ID as a string (not as a Convex ID)
    clerkUserId: v.optional(v.string()),
  }).index("by_clerk_user_id", ["clerkUserId"]),

  numbers: defineTable({
    value: v.number(),
  }),

  // User profiles for storing site credential references and preferences
  // Using Clerk user IDs as strings
  userProfiles: defineTable({
    userId: v.string(), // Clerk user ID as string
    siteCredentials: v.optional(v.array(v.object({
      site: v.string(),
      hasCredentials: v.boolean(),
      lastUpdated: v.optional(v.string()),
      // Per-(user, site) credential-operation lock. A credential op (store /
      // test-login / delete) is mutually exclusive so a Clear can't race an
      // in-flight marketplace login and corrupt the stored token. lockedAt is
      // the lease anchor (epoch ms); a lock older than CRED_LOCK_LEASE_MS is
      // stale and reclaimable (crash recovery). lockToken is server-minted and
      // never sent to the client — release requires a matching token. All
      // optional: existing rows read as "not locked" (no migration).
      lockedAt: v.optional(v.number()),
      lockedOp: v.optional(
        v.union(v.literal("store"), v.literal("test"), v.literal("delete")),
      ),
      lockToken: v.optional(v.string()),
      // NEO-141: the marketplace session is dead and cannot be renewed from
      // what we hold (we no longer store a password), so the user must supply
      // it again. Distinct from `hasCredentials: false` — the secret still
      // exists and still holds the username. `needsReauthSince` is the epoch-ms
      // first-detection time (not refreshed on repeat detections). Both
      // optional: existing rows read as "no re-auth needed" (no migration).
      needsReauth: v.optional(v.boolean()),
      needsReauthSince: v.optional(v.number()),
      // NEO-278: epoch-ms of the MOST RECENT `reauth_required` observation
      // (unlike `needsReauthSince`, refreshed on every repeat detection).
      // Drives the re-auth backoff in `credentials.getSiteToken`: while
      // `needsReauth` is set and this is younger than the retry interval, a
      // fetch-driven refresh is skipped instead of paying a doomed login on
      // every call. Cleared with the flag. Optional: rows flagged before this
      // field existed simply retry once, which stamps it.
      reauthObservedAt: v.optional(v.number()),
    }))),
    // Per-marketplace account identifiers captured at login time so callers
    // (e.g. fetchBscChecklist) don't have to re-derive them on every request.
    marketplaceAccountIds: v.optional(v.object({
      bscSellerId: v.optional(v.string()),
      // NEO-415: eBay's immutable user id for the connected seller account
      // (Commerce Identity `userId`, returned by the browser service's
      // `/oauth/ebay/connect`). The seller-conflict key and the account
      // deletion lookup; never the display username, which a seller can change.
      ebayUserId: v.optional(v.string()),
      // NEO-749: sha256 hex of the MySlabs API client id the owner connected
      // (the one-owner-per-account key, like `ebayUserId`; never the id or
      // the secret themselves, which live only in Secret Manager).
      myslabsAccountKey: v.optional(v.string()),
    })),
    preferences: v.optional(v.object({
      // NEO-96: `defaultSport: v.optional(v.string())` removed — it had zero
      // readers anywhere in the app, so it was dropped rather than converted to
      // a reference. Re-add as v.id("selectorOptions") if a consumer appears.
      defaultYear: v.optional(v.number()),
      // NEO-356: the collector's Profile → Settings theme. Absent means
      // "system" (follow the OS); no backfill. Mirrored client-side to
      // localStorage so the pre-paint script can read it.
      theme: v.optional(themePreferenceValidator),
      // NEO-374: Profile → Settings, where My Collection opens. Absent means
      // "all". `lastBinder` is the binder last picked in the Binder picker,
      // kept only while `binderOpen` is "last"; absent means All. It is read
      // back through the shelf, so a binder deleted since reads as All.
      binderOpen: v.optional(binderOpenPreferenceValidator),
      lastBinder: v.optional(v.id("collectionContainers")),
      // NEO-380: the condition a raw copy gets when the collector names none
      // (Profile → Settings). Absent means `DEFAULT_CONDITION` (Excellent,
      // `convex/collection.ts`); no backfill of the setting itself.
      defaultCondition: v.optional(collectionCopyConditionValidator),
    })),
    // NEO-118: the seller's own address, printed in the FROM block of a 4x6
    // shipping label. Lives here rather than in `publicProfiles` because a home
    // address is not public profile content — publicProfiles is served
    // unauthenticated at /u/:username. Optional so existing rows need no
    // migration; /labels treats absent as "not set up yet".
    returnAddress: v.optional(postalAddressValidator),
    /**
     * NEO-831: the least a card's live price may be, in cents, for a batch print
     * of price stickers to include it (Profile → Settings → "Minimum price to
     * print a QR"). Absent means 90 (`lib/stickerMinimum`); no backfill. A single
     * print from a card's own panel ignores it.
     */
    minStickerPriceCents: v.optional(v.number()),
    /**
     * NEO-464 — the dashboard's "since your last visit". `seenAt`: the last
     * time the dashboard opened. `sinceAt`: where the current visit's "new"
     * starts (the `seenAt` of the visit before; absent on the first visit).
     * A visit runs while the dashboard reopens within `VISIT_GAP_MS` of the
     * last open, so Back to the dashboard keeps its news. Written only by
     * `dashboard.markVisit` (`nextVisit` is the rule). Top level, not under
     * `preferences`: `getUserProfile` returns `preferences` through a fixed
     * validator, and `updateUserProfile` replaces it whole. Optional, no
     * backfill: absent reads as a first visit.
     */
    dashboardVisit: v.optional(
      v.object({
        seenAt: v.number(),
        sinceAt: v.optional(v.number()),
      }),
    ),
    /**
     * NEO-464 — the collector's first dashboard open since NB stamps when
     * cards were added (`collectionCopies.addedAt`) and listed (`listedAt`).
     * A line with no stamp written before this moment predates the stamps,
     * so Fresh Pulls and New Listings read its `_creationTime` instead; one
     * written after it was never an add (a move, a split, an undo's
     * put-back). Set once, by `dashboard.markVisit`; no backfill. Absent: the
     * dashboard has not opened since, and nothing reads a line without a
     * stamp.
     */
    dashboardStampsFrom: v.optional(v.number()),
    /**
     * NEO-976 — whether NB may turn this collector's card photos into stock
     * photos, and when they last answered. Absent: never asked. Top level, not
     * under `preferences`, which `updateUserProfile` replaces whole.
     */
    stockPhotoConsent: v.optional(v.object({ allowed: v.boolean(), at: v.number() })),
  })
    .index("by_user", ["userId"])
    // NEO-415: eBay's Marketplace Account Deletion notice names the seller by
    // eBay user id; this finds the NB owner(s) holding that account.
    .index("by_ebay_user", ["marketplaceAccountIds.ebayUserId"]),

  // Selector Options - stores all possible values for each selector level.
  // Fields live in `selectorOptionFields` above so query `returns` validators
  // are built from the schema rather than re-listing it (NEO-137 phase 0).
  selectorOptions: defineTable(selectorOptionFields)
    .index("by_level", ["level"])
    .index("by_parent", ["parentId"])
    .index("by_value", ["value"])
    .index("by_level_and_parent", ["level", "parentId"])
    // NEO-532: New on NeonBinder (`dashboard.newSets`) reads the rows whose
    // cards landed most recently, newest first. Rows without the stamp sort
    // first and are ranged out (`gt 0`).
    .index("by_last_card_at", ["lastCardAt"])
    // NEO-527: the collector's set column reads sets with cards (count > 0,
    // biggest first) and then the uncounted ones, so a brand with hundreds
    // of empty synced sets never pushes a set that holds cards past the cap.
    .index("by_level_parent_and_subtree_count", ["level", "parentId", "subtreeCardCount"])
    // NEO-358: the collector's set suggestions ("Topps Chrome" → the set, so
    // picking it opens its checklist). Filtered to `level: "setName"` by the
    // reader (`collectionCatalog.suggest`), which re-checks every word.
    .searchIndex("search_value", {
      searchField: "value",
      filterFields: ["level"],
    }),

  // Transient per-(level, parentId) marketplace-sync status for SetSelector
  // columns (NEO-47 sync redesign). A row exists only while a sync is in flight
  // ("syncing") or has errored ("error"); the happy path deletes it. The FE
  // derives a column's loading/error/Retry state from this reactively, replacing
  // EntityColumn's old sync state-machine + fragile onDone handoff. parentId
  // omitted = root (sport) level.
  selectorSyncStatus: defineTable({
    level: v.union(
      v.literal("sport"),
      v.literal("year"),
      v.literal("manufacturer"),
      v.literal("setName"),
      v.literal("variantType"),
      v.literal("insert"),
      v.literal("parallel"),
    ),
    parentId: v.optional(v.id("selectorOptions")),
    // NEO-211 adds "done": a sync that SUCCEEDED but has something the admin
    // needs to see — marketplace links that were detached because upstream
    // stopped listing them, and/or a platform that could not be reached while
    // the other one stored fine. The happy-and-quiet path still deletes the
    // row, so "done" means "there is a notice here", not "finished".
    status: v.union(v.literal("syncing"), v.literal("error"), v.literal("done")),
    message: v.optional(v.string()),
    requestId: v.optional(v.string()),
    // NEO-211 D — rows whose marketplace link was removed because that side
    // was fetched successfully and did not return the id. The ROW is never
    // deleted (sets are fixed), so this is the only trace the event leaves;
    // per Jason 2026-09-03 nothing else is persisted to remember it.
    //
    // Capped at UNLINK_NOTICE_LIMIT entries with the true count in
    // `unlinkedTotal` — a status row is read reactively by every open column,
    // and an unbounded list on a bad re-sync would be shipped to the browser
    // on every keystroke elsewhere in the tree.
    unlinked: v.optional(
      v.array(
        v.object({
          // NEO-219: may DANGLE. `deleteSelectorOption` sweeps the status rows
          // keyed on the deleted row (its child columns'), but not one that
          // merely NAMES it here — a sibling column's notice can outlive the
          // row it points at. Inert today: the notice renders `value`, which
          // is denormalised right here, and the id is only ever used to scroll
          // to a row that is either present or not. Anything that starts
          // dereferencing this id must tolerate a null `ctx.db.get`.
          id: v.id("selectorOptions"),
          value: v.string(),
          side: v.union(v.literal("bsc"), v.literal("sportlots")),
          // Whether the row carries a stored checklist. Only meaningful at the
          // levels that can (variantType/insert/parallel); absent elsewhere.
          hasCards: v.optional(v.boolean()),
        }),
      ),
    ),
    unlinkedTotal: v.optional(v.number()),
    // NEO-325 — names this sync LEFT FOR THE OPERATOR because two or more
    // marketplace ids share them on one side (name twins): no row was created
    // or paired for them. Only names with at least one id no NB row holds yet
    // are listed. Capped at TWIN_NOTICE_LIMIT names with the true count in
    // `twinsLeftTotal`, for the same reactive-payload reason as `unlinked`.
    twinsLeft: v.optional(
      v.array(
        v.object({
          // The marketplace's label as listed (first seen). Display only.
          name: v.string(),
          // The UNHELD ids under that name, per side (capped per side).
          bsc: v.array(v.string()),
          sportlots: v.array(v.string()),
        }),
      ),
    ),
    twinsLeftTotal: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_level_and_parent", ["level", "parentId"]),

  // NEO-306 — the SportLots-only names a Sync Sets run found under one brand
  // (`manufacturerId`, the Unknown brand included) of one year, waiting for
  // the operator to file each as its own set or as a row under one of the
  // brand's BSC-linked sets' variant types (`convex/slSetReview.ts`).
  //
  // One doc per (year, brand), because a single-brand Sync Sets must not wipe
  // the other brands' pending reviews and a per-year doc can pass 1 MiB. The
  // doc holds only what SportLots lists minus what NB already covers — no
  // operator decision — so it is not per-operator. Replaced by the next sync
  // of that brand only when its SportLots list came back ok; entries leave as
  // the save files them; the doc is deleted when none are left. Transient:
  // swept with its brand row, never a holding.
  slSetReviews: defineTable({
    yearId: v.id("selectorOptions"),
    manufacturerId: v.id("selectorOptions"),
    // Bounded at MAX_SL_SETS_PER_SYNC, sorted by folded label; labels are the
    // brand-stripped SportLots names (≤ MAX_SLOT_LABEL_LENGTH).
    // NEO-325 — `twin: true` when two or more distinct SportLots ids share the
    // entry's folded label in its brand scope's list (covered ones included);
    // absent otherwise. The review shows a twin with its id and the operator
    // names it.
    // NEO-325 — `lastRefusal`: why the last save that reached this line
    // refused it for its NAME (the line stays; the operator renames it), so
    // a reopened review still says why. Overwritten by the next save that
    // reaches the line (filed → the entry leaves; refused again → the new
    // refusal). Kept across a sync that leaves the line's id and label as
    // they were; dropped otherwise. Absent = never refused.
    entries: v.array(
      v.object({
        slId: v.string(),
        label: v.string(),
        twin: v.optional(v.boolean()),
        lastRefusal: v.optional(
          v.object({
            reason: v.union(
              v.literal("nameTaken"),
              v.literal("existsElsewhere"),
              v.literal("invalid"),
            ),
            name: v.string(),
            target: v.union(v.literal("set"), v.literal("variantType")),
            variantTypeId: v.optional(v.id("selectorOptions")),
            clashWith: v.optional(
              v.object({
                _id: v.id("selectorOptions"),
                value: v.string(),
                brand: v.optional(v.string()),
              }),
            ),
            detail: v.optional(v.string()),
          }),
        ),
      }),
    ),
    // How many SportLots-only names did not fit this sync ("more next sync").
    rootsTruncated: v.optional(v.number()),
    classifiedAt: v.number(),
    // Set when a save starts. Cleared when that save finishes without
    // stopping part-way (even if it left name-refused or undecided lines),
    // and when a sync changes the entries. A doc that still has entries and
    // a `saveStartedAt` is a save that STOPPED part-way ("save again").
    saveStartedAt: v.optional(v.number()),
  }).index("by_year_and_manufacturer", ["yearId", "manufacturerId"]),

  // NEO-237 history: a `setCandidates` table (per-brand "new on SportLots"
  // roots with an operator Create / Skip) existed only on this branch and was
  // removed before it shipped — Jason, 2026-09-21: "If a set exists in a
  // marketplace it should be saved whether it is in SL or BSC or both." The
  // Sync Sets SportLots phase now writes SportLots-only sets straight into
  // `selectorOptions` (`createSetsFromSlRoots` → `insertSetWithBaseFromSl`),
  // the way it already stores BSC's sets. Its rows were drained on dev and on
  // the PR preview before this schema deployed; no migration exists or is
  // needed because no deployment ever carried the table past that.

  // Card Checklist - stores individual cards within a set variant.
  // Carries enough metadata to drive an eBay Sell Inventory API listing
  // without re-fetching from marketplaces. Inventory-copy fields (grade,
  // condition, cert #) belong on a future cardInventory table — NOT here.
  cardChecklist: defineTable({
    selectorOptionId: v.id("selectorOptions"), // Points to variant-level option
    cardNumber: v.string(),
    cardName: v.string(),
    // NEO-26: DEPRECATED. The free-text `team` column was the source of
    // the "Team field is always blank when editing a card" bug — the
    // BSC/SL fetch path wrote here but the form UI read from
    // `teamOnCardIds[]`. The schema field is kept as `v.optional`
    // strictly so the `backfillTeamToOnCardIds` internal migration
    // (see `convex/cardChecklist.ts`) can read legacy rows on the way
    // to clearing the column. No code path writes to it anymore. A
    // follow-up PR removes the field outright once backfill has run
    // on prod + dev Convex.
    team: v.optional(v.string()),
    // Many-to-many links to entity tables. Multi-player cards (dual autos,
    // checklist tickets) carry multiple playerIds. teamOnCardIds is the
    // team(s) printed on the card — independent of players[].teamYears,
    // which can drift in the offseason before sets are released.
    playerIds: v.optional(v.array(v.id("players"))),
    /**
     * NEO-528 — players PICTURED on the card who are not its subject (a
     * teammate in the dugout, a cameo on a highlight card). NB's own data,
     * admin-entered only: never derived from a marketplace and never touched
     * by a re-sync (it is not in `NB_CONTENT_FIELDS`). Absent when empty, and
     * never holds an id that is in `playerIds` at write time.
     *
     * Kept OUT of listing titles, the sync diff, entity review, team
     * suggestions, collector player search and the admin cards-for-player
     * list, all of which read `playerIds`. Only a smart binder that turns its
     * cameo option on reads it (`collectionRuleValidator.secondaryPlayers`).
     *
     * One writer, `setCardSecondaryPlayers` in convex/cardSecondaryPlayers.ts,
     * which also keeps the `cardSecondaryPlayerLinks` index in step;
     * `cardSecondaryPlayers.pin.test.ts` greps for any other.
     */
    secondaryPlayerIds: v.optional(v.array(v.id("players"))),
    /**
     * NEO-528 round 3 — the listing this card was born from named a player
     * (`lib/cardPlayerDefaults.listingNamesAPlayer`), whatever became of the
     * name: resolved, waiting for review, or ruled "not a person" in entity
     * review (which leaves the card no id and no pending name). Provenance
     * only, written once at birth: by the checklist commit's insert, and by a
     * parallel copy of a card that carries it. A hand-added card has no
     * listing and never carries it. Absent otherwise; no backfill.
     *
     * Read by exactly one thing: a card born from one that carries it never
     * takes the "Player on every card" default player (Jason, 2026-11-15;
     * product invariant 8: a data claim holds back a guess). Default cameos
     * still apply. Never a marketplace value: only that a name was printed.
     */
    listingNamedPlayer: v.optional(v.literal(true)),
    /**
     * ── NEO-254: which NAME this card printed for each player ────────────────
     *
     * Jason, 2026-09-08: a card has to record the name it actually carries. A
     * 1986 card says "Doc Gooden" and a 1990 card says "Dwight Gooden"; both
     * link to one player row, and until now the card kept no trace of which
     * string it was printed with. That string is the card's own fact — the
     * player's name is NB data that can be corrected, renamed or aliased at any
     * time, and correcting it must not silently rewrite what a 1986 card says.
     *
     * `nameOnCard` is the raw string that was RESOLVED: the checklist's
     * per-player name off BSC/SportLots, or the name the operator reviewed in
     * the wizard. It is stored whether that string matched the player's primary
     * name, one of their aliases, or nothing at all until a human linked it.
     *
     * ## The invariant
     *
     *     playerIds === playerLinks.map(l => l.playerId)   — same ids, SAME ORDER
     *
     * `playerIds` stays as the fast list: it is what the sync diff compares,
     * what listing titles iterate, and what the `cardPlayerLinks` index is
     * derived from (NEO-313 — there is no index on this array itself; Convex
     * cannot index array members, which is why that side table exists and
     * why every `playerIds` writer must also run its single writer,
     * `syncCardPlayerLinks`). `playerLinks` is
     * the same list with the printed name attached. Two copies of one list can
     * disagree, so every writer builds both together and
     * `cardChecklist.playerLinksPin.test.ts` greps for one written without the
     * other.
     *
     * Optional because every row written before this field predates it; the
     * backfill (`backfillPlayerLinks`) fills them in with the canonical name,
     * which is the honest answer for a row whose printed name was never kept.
     */
    playerLinks: v.optional(v.array(v.object({
      playerId: v.id("players"),
      nameOnCard: v.string(),
    }))),
    teamOnCardIds: v.optional(v.array(v.id("teams"))),
    // NEO-569 — the NB league this card belongs to: a saved, editable copy,
    // settled from its teams whenever `teamOnCardIds` changes
    // (`cardLeague.ts`, through `syncCardTeamLinks`): every team in one league
    // gives that league; no team gives the set's league when the set has
    // exactly one; anything else (teams in two leagues, a team without a
    // league, no team in a many-league set) leaves it ABSENT for an admin to
    // pick in the card panel (`updateCard.leagueId`). A team's own league
    // change re-settles the cards that followed it
    // (`cardLeague.recomputeTeamCards`). eBay holds a card without one
    // (`noLeague`). No index yet: nothing filters cards by league.
    leagueId: v.optional(v.id("leagues")),
    // NEO-90: set once the BSC per-card team-enrichment queue has checked
    // this card's `platformData.bsc` detail endpoint for a team, regardless
    // of outcome. Distinct from `teamOnCardIds` being empty, which can also
    // mean "not checked yet" — without this marker a card that legitimately
    // has no team (an insert/subset card) would be re-fetched forever on
    // every future sync. Not touched by `lastUpdated`-driven logic.
    teamCheckDoneAt: v.optional(v.number()),
    // NEO-345: WHY the lookup above finished. "answered" — BSC replied (with a
    // team or without one); "gaveUp" — every retry failed and the queue
    // stopped asking. Written in the same patch as every `teamCheckDoneAt`
    // stamp the lookup makes. ABSENT means the stamp predates this field (or
    // was an operator's "no team" ruling, which is not a lookup at all), so a
    // re-ask treats absent like "gaveUp". No index: only the armed re-ask
    // (`enqueueBscTeamBackfill` mode "reask") reads it, and it pages the table.
    //
    // PR 451 (NEO-478): "checklist" — the operator's publisher checklist
    // answered this card at fetch (a matched row), so BSC was never asked. A
    // card that ends teamless with it was claimed teamless by the checklist;
    // a re-ask never selects it. Revert hazard: a revert must keep this
    // literal while rows carry it.
    teamCheckOutcome: v.optional(
      v.union(v.literal("answered"), v.literal("gaveUp"), v.literal("checklist")),
    ),
    // NEO-236: the team name BSC returned that we could not match to a row.
    //
    // The BSC per-card lookup used to CREATE a `teams` row from whatever
    // string it got back. It links-or-leaves now (creation takes Location +
    // Name from an operator, and a background queue has neither), and without
    // this column the miss threw the marketplace's answer away — leaving the
    // operator to work out from nothing which team a card was meant to carry.
    // Kept so `MissingTeamFixer` can show them "Marketplace says: …" and let
    // them split it into a real Location + Name.
    //
    // A HINT, and only a hint. It is NOT a team, and nothing may treat it as
    // one: `features/cardAttention.ts` still badges the card "missing team",
    // and this is deliberately not `pendingTeamNames` (which the attention
    // rule reads as the card HAVING a team). Written by
    // `cardChecklist.applyBscTeamResolution` and the commit's pre-save answer
    // (`settleCardTeamAnswer`), capped at 120 characters to match
    // `MAX_TEAM_NAME_LENGTH`. Code may read it only as a PRESENCE check that
    // stops an automated team fill (product invariant 8: a listing that
    // names a team holds back a guess, as the parallel build's Set Team fill
    // does), never match it against a team and never write it as one — a
    // marketplace string is input for a human, never a source of truth.
    bscTeamName: v.optional(v.string()),
    // NEO-102: an OPERATOR decided this card carries no team at all.
    //
    // DISTINCT FROM `teamCheckDoneAt` above, which means only that the BSC
    // per-card lookup RAN, regardless of outcome. The distinction is
    // load-bearing rather than pedantic: every teamless card synced before
    // this feature existed already carries `teamCheckDoneAt`, so conflating
    // the two would make every one of those cards permanently invisible to the
    // reconciliation this field exists to drive. A card the background queue
    // merely CHECKED still needs a human — that is the whole point — while a
    // card a human deliberately marked teamless does not.
    //
    // The two together are what `features/cardAttention.ts` reads to decide
    // whether a stored card is badged "missing team": empty `teamOnCardIds`
    // alone cannot distinguish "no team on this card" from "nobody has looked
    // yet", and these two fields are exactly the missing bits.
    //
    // Set ONLY by an operator action: `cardChecklist.confirmCardNoTeam`, or
    // (NEO-335) the operator answering "No team on this card" in the wizard
    // before save, which `commitCardChecklist` writes for a card that ends the
    // commit with no team; or (NEO-556) the operator's set-level "No Team"
    // (`selectorOptions.noTeamDefault`) — at card birth, through the
    // `teamNone` arg of `updateCard` / `addCustomCard`, or the operator's
    // explicit run, every one gated by `noTeamCardVerdict`. A background path
    // that stamps from the set-level answer records that answer's
    // `setByUserId`. Always server-stamped — the time is the server's
    // and the user id is `requireAdmin`'s; no client-supplied argument
    // anywhere on either path carries a timestamp, because a forgeable one is
    // operator-review suppression the client can mint for itself. CLEARED the
    // moment a non-empty `teamOnCardIds` is actually written in the same
    // transaction (`updateCard`, or the commit's reviewed content patch), so
    // it can never contradict the teams on the row. A team the operator picked
    // in the wizard before save does NOT clear it: the commit never fills a
    // row an operator already ruled teamless. Never touched by a linkage-only
    // re-sync, and never set by marketplace data alone — only by that
    // explicit operator answer, and never over an existing confirmation.
    teamNoneConfirmedAt: v.optional(v.number()),
    // The Clerk subject of the operator who confirmed it — same shape and
    // purpose as `players.createdByUserId`. Audit only: no UI reads it.
    // (`getCardChecklist` does list it in its `returns`, because that
    // validator is strict and would otherwise reject every row carrying it —
    // that query is admin-gated.)
    //
    // A Clerk subject STRING rather than an `Id<"users">`: `requireAdmin`
    // returns the subject, and while a `users` table exists in this schema,
    // nothing in `convex/` has ever written or read a row in it — so there is
    // no document to point at, and every other audit column in this codebase
    // is the subject string.
    // NEO-556: a background stamp (BSC's no-team answer, the parallel build,
    // a commit with no operator) carries the No Team default-setter's id.
    teamNoneConfirmedByUserId: v.optional(v.string()),
    // De-duped union of BSC playerAttribute[] + BSC features[] + variant
    // metadata. Tokens: ["RC","AU","RELIC","SP","SSP","NUM",...]. Drives
    // the eBay Features aspect; the RC / RELIC chips here are the card's one
    // record of those traits (there are no separate boolean columns).
    attributes: v.optional(v.array(v.string())),
    // Numbered card print run (e.g. /99). Derived from BSC printRun or
    // set-level metadata; absent on unnumbered cards.
    printRun: v.optional(v.number()),
    // NEO-714: the card's own print run when it is known but NOT serial
    // numbered ("PR25812"). A whole number 1..1,000,000, never read as "/N":
    // no row default, no variant refresh, no attention. No index.
    unnumberedPrintRun: v.optional(v.number()),
    // LEGACY (NEO-217). The raw marketplace autograph string ("On-Card" /
    // "Sticker" / "Cut", and SportLots' literal "Unknown"). Still arrives on
    // the commit wire and is still derived into `features.autographed` at
    // insert — that derived value is the one truth for "this card is an
    // autograph". No longer written on insert, no longer displayed on the
    // row, and no longer diffed by the NEO-203 re-sync review. Kept only for
    // rows written before NEO-217; there is no backfill.
    autographType: v.optional(v.string()),
    // NEO-189: this card's VARIATION name — "Action", "Nickname", "Sliding",
    // "Standing by bucket". One NeonBinder name per card, settled when the
    // sources are paired at import; a marketplace's own wording is never
    // stored.
    //
    // A plain string, deliberately, with no vocabulary table behind it:
    // variation names are per-card and very often have no reuse at all, so a
    // shared list would be one row per card wearing a join.
    //
    // Feeds the eBay Parallel/Variety aspect (via deriveCardFeatures'
    // `parallelName`) and listing-title generation, which is why only a real
    // printing variety may reach it — see `parseVariationDescription` in
    // adapters/buysportscards.ts for the shelf notes that used to leak in here.
    cardVariation: v.optional(v.string()),
    // NEO-693: the detail behind an ERR or UER chip (what the error is, e.g.
    // "wrong birth year"). Read only while ERR or UER is on `attributes`; the
    // chip is the record that the card is an error card, this is its optional
    // note. At creation BSC's own error note may fill it; NB's afterwards, and
    // a sync never overwrites it.
    cardError: v.optional(v.string()),
    // NEO-189: when this card is a VARIATION of another card in the same set,
    // the card it varies. Absent on a normal card and on a parent.
    //
    // A variation is the same checklist slot printed a second way — a different
    // photo, a nickname on the nameplate, an outright error. NOT a parallel: a
    // parallel is a whole alternate printing of a set and is already its own
    // `selectorOptions` row with its own checklist. The two axes are
    // orthogonal; a parallel's checklist can itself contain variations.
    //
    // WHY A POINTER, NOT A DERIVED GROUPING
    //
    // The obvious alternative is to derive the relationship from the card
    // number — BSC suffixes a variation (`11` → `11b`), so `11b` "obviously"
    // belongs to `11`. Three things kill that:
    //
    //   1. `updateCard` lets `cardNumber` be patched freely. A derived grouping
    //      silently breaks the first time an operator corrects a number.
    //   2. The parent is not always the bare number. 2021 Topps has no card #1
    //      at all — it ships `1a` (base), `1b`, `1c`. 150 of its 660 stems have
    //      no bare-numbered row.
    //   3. SportLots does not suffix at all. It gives every variation of #13
    //      the number `13` and distinguishes them in the description, so there
    //      is nothing to derive from on that side.
    //
    // The suffix is still how the link is DERIVED at import (see
    // `resolveVariationParents` in lib/cards/variations.ts) — it just is not
    // what the link IS.
    //
    // A variation is a FULL CARD, not a delta on its parent: `playerIds`,
    // `cardName`, `teamOnCardIds`, `printRun`, `features`, `sku` and both
    // platform refs are all independently its own. Do not inherit-and-lock from
    // the parent — under the hobby's "Legend" convention a variation is
    // routinely a different player entirely (2021 Topps #52 is Archie Bradley;
    // 52b/52c/52d are Mickey Mantle).
    //
    // Deleting a parent must clear this on its children — see `deleteCard`,
    // which follows the same discipline `deleteCardCrossListingsFor` already
    // establishes for junction rows.
    variationOfCardId: v.optional(v.id("cardChecklist")),
    // NEO-189: the operator set this parent by hand, so automation must leave
    // it alone.
    //
    // Without this a re-sync silently undoes the correction: the commit pass
    // re-derives every link from the card-number stem and clears any row it
    // did not derive, so a hand-set parent survives exactly until the next
    // fetch. That is the same failure NEO-137 fixed for card pairing, and it
    // is fixed the same way — `placeholderPairs.mechanism: "manual"` marks a
    // pair the automatic diff must skip, and this marks a parent link the
    // automatic diff must skip.
    //
    // Set only by `setCardVariationParent` and by a custom card created with a
    // parent. Never set by the marketplace commit path.
    variationParentManual: v.optional(v.boolean()),
    // NEO-367: NB's own free-text note about this card ("short print, about
    // 1:120 packs"). Admin-written only (`addCustomCard`, `updateCard`, both
    // through `normalizeCardNotes`); no sync or marketplace value ever writes
    // it, and nothing reads it to decide behaviour. Absent when blank. Not the
    // per-copy `collectionCopies.notes`.
    notes: v.optional(v.string()),
    // NEO-25: marketplace-agnostic listing title & description, authored once
    // and reused by every marketplace adapter (eBay/SportLots/BSC/MySlabs/
    // MyCardPost) so a listing doesn't recompute the title each time. NOT
    // eBay-specific.
    //
    // NEO-363: REQUIRED, and never blank (Jason: a card's title is required).
    // Every insert writes one: `insertCardRow` and `addCustomCard` generate it
    // (`assessListingTitle` always says the year and set words, so it cannot
    // come out empty, with or without a card number: NEO-1075) unless the
    // operator's own pre-save title rides on the card. After insert only
    // `updateCard` writes it, and it refuses a blank one
    // (`BLANK_LISTING_TITLE_REFUSAL`). The NEO-358 backfill filled every
    // older row before this flipped.
    listingTitle: v.string(),
    // NEO-535: every fact NB knows about the card, in prose
    // (`generateListingDescription`), and what a collector's free-text card
    // search reads (`search_listing_description` below): the title is cut to
    // fit 80 characters, the description never is. Written at insert by
    // `insertCardRow` and `addCustomCard`; after insert only `updateCard`
    // writes it, and it refuses a blank one
    // (`BLANK_LISTING_DESCRIPTION_REFUSAL`). Optional: a row the NEO-535
    // backfill (`backfillListingDescriptions`) has not reached may lack it,
    // and such a row is not found by the search until it is filled.
    listingDescription: v.optional(v.string()),
    // NEO-831: the short line under the card-show price sticker's QR code,
    // generated like the title (`stickerCaptionFor`, `convex/lib/stickerCaption.ts`)
    // and stored on the catalog card. At most 20 characters once saved; 16-20
    // is blue and over 20 pink in Tidy Up, read live from this string (no flag
    // is stored). Optional with no index: a row the NEO-831 backfill has not
    // reached has none, and prints from a freshly generated caption.
    stickerCaption: v.optional(v.string()),
    // NEO-101 / NEO-609: the card is in Tidy Up. The auto-generated title fit
    // eBay's 80-character cap only by a cut from the Tidy Up line down (a
    // whole team, the card number, RELIC, a first name or AUTO; NEO-746: Case Hit, SP
    // and RC are cut above the line, so they are not Tidy Up; the
    // "#" alone is not one), or it was built from the set's box text and that
    // version still leaves something out or is over the cap. A title that fits
    // only because the set name was shortened, with nothing left out, is not
    // flagged (NEO-645, `titleFitsOnShortName`).
    // The title is valid and listable — it is just missing identifying words a
    // human may want to decide differently, which is why this drives a "needs attention" item
    // (`features/cardAttention.ts` → `titleTruncated`) rather than an error.
    //
    // Written with every GENERATED title (insert, Regenerate, a player link,
    // a team removal), from `assessListingTitle(...).coreFits === false`
    // (`generatedTitleTruncatedFlag`), and omitted entirely otherwise.
    // CLEARED (patched to `undefined`) by an operator's own typed title
    // through `updateCard`: once a human has authored the title, whether the
    // machine's attempt fit is no longer a question anyone is asking. A title
    // `updateCard` is handed that is exactly what the generator builds for the
    // card as it stands (Regenerate) is generated, not typed, and takes the
    // flag its assessment gives it.
    //
    // WHY IT IS STORED AT ALL, when nothing else about the write-once
    // generation is: a stored row does not carry the player names or the set
    // name the title was built from — those live behind `playerIds` and an
    // ancestor walk — so "did the core fit?" cannot be re-derived from the row
    // the way `titleOverLimit` (just measure the string) can. Recomputing it
    // would mean re-resolving names for every row on every render.
    listingTitleTruncated: v.optional(v.boolean()),
    // NEO-711 — why the generated title waits (see `listingTitleCutReasonValidator`).
    // Written and cleared beside `listingTitle` by every title writer; never
    // copied by a parallel copy (it computes its own) and carried untouched by
    // a card move (the title does not change, so it still describes it).
    listingTitleCutReason: v.optional(listingTitleCutReasonValidator),
    // User-uploaded scans only — we do NOT mirror BSC image URLs into our
    // schema (their CDN, their quotas). Empty at fetch time.
    imageUrls: v.optional(v.object({
      front: v.optional(v.string()),
      back: v.optional(v.string()),
    })),
    // NEO-137: this card's identity on each marketplace, plus which of the
    // parent row's mapping SLOTS that identity came from.
    //
    // A card carries AT MOST ONE ref per platform, and may carry none — a card
    // absent from both BSC and SportLots is still a real card, listable on
    // eBay and trackable in personal inventory.
    //
    //   ref — BSC: the card id (`r.id` from the bulk-upload row).
    //         SportLots: the raw un-tokenized description. SL exposes no
    //         per-card id and reuses card numbers across variation rows, so
    //         the description is its only identity (NEO-91).
    //   src — slot key on the parent selectorOptions row (see platformData
    //         there). This replaces NEO-6's `sourcePlatformIds`, which stored
    //         the full set id on every card.
    //
    // Two NB rows sharing one marketplace set is resolved HERE: each row's
    // cards name their own SL refs (`#A1…` vs `#B1…`) out of the same slot.
    platformData: cardPlatformDataValidator,
    /**
     * @deprecated NEO-239 — DEAD FIELD on the write side. Nothing writes it.
     *
     * "Is this card ours or the marketplace's?" is answered by the row itself:
     * `platformData.bsc?.ref || platformData.sportlots?.ref` (see
     * `hasMarketplaceRef`). A card with no ref is preserved across a re-sync,
     * sorts after the marketplace numbers and is never reported as dropped
     * upstream — because it has no upstream, not because a human made it.
     *
     * Still READ by an old SPA bundle to render the retired "Custom" badge, so
     * it stays in the validator (a whole-row `returns` must list every field a
     * document can carry) until a backfill ticket clears the data.
     */
    isCustom: v.optional(v.boolean()),
    // Player names declared on a hand-added card before the players exist as
    // entities. fetchCardChecklist's reconciliation surfaces these as
    // unknownPlayers in the UnknownEntitiesDialog; commitCardChecklist
    // clears entries that the user confirms (so subsequent fetches don't
    // re-prompt for the same player).
    pendingPlayerNames: v.optional(v.array(v.string())),
    pendingTeamNames: v.optional(v.array(v.string())),
    // ── NEO-645: One-card Tidy Up review state ───────────────────────────────
    //
    // Both optional and additive. Parallel copies do NOT carry either: they
    // are review state of the source card, and carrying them would put the
    // source card's stops on every parallel. See the validators beside
    // `sourceKeyValidator`.
    //
    // Fields on which the sources still disagree after parsing. Written only on
    // NEW rows (D4: a re-synced row keeps NB's data, NEO-203). While an entry
    // is present the field holds nothing; the operator's pick removes it.
    sourceDisagreements: v.optional(v.array(sourceDisagreementValidator)),
    // What each source numbered the card, for the "Numbers didn't match" note.
    // The commit used to accept this and drop it.
    sourceNumbers: v.optional(sourceNumbersValidator),
    // NEO-1107 — the number a parallel build lettered this card with
    // (`bornVariationNumbers`, so held to a card number's cap). While
    // `cardNumber` still equals it, `heldAsPrinted` reads `sourceNumbers`.
    letteredNumber: v.optional(v.string()),
    // NEO-24: per-card override of marketplace-agnostic feature map. Inherits
    // merged ancestor `selectorOptions.features` at card-creation time
    // (`commitCardChecklist`). Subsequent edits via `setSelectorOptionFeature`
    // propagate down only to cards whose key is undefined OR equal to the
    // previous set-level value. Overridden entries stay put.
    features: v.optional(v.record(v.string(), v.string())),
    // NEO-91: NeonBinder-generated cross-marketplace SKU (see convex/sku.ts
    // for the generation algorithm + length rationale). Optional since
    // existing rows predate this field — no backfill planned, this data
    // gets deleted and resynced fresh.
    sku: v.optional(v.string()),
    /**
     * NEO-358 — the SPORT this card belongs to: the root of its
     * `selectorOptionId` ancestor chain (`findSportForSelectorOption`),
     * denormalised so the collector's card search can filter by sport
     * (`search_listing_description`). Set once at insert and never changed: a card
     * only ever moves between rows under one brand, so its sport is fixed.
     *
     * Writers: `insertCardRow` (convex/cardRowCreate.ts) and `addCustomCard`.
     * NEO-363: REQUIRED. Both writers refuse a card whose row has no sport
     * above it (`requireCardSport`) rather than insert one the sport filter
     * cannot find. The NEO-358 backfill filled every older row before this
     * flipped.
     */
    sportId: v.id("selectorOptions"),
    sortOrder: v.number(),
    lastUpdated: v.number(),
  })
    .index("by_selector_option", ["selectorOptionId"])
    // NEO-359 — one variant's cards in checklist order, paged, for whole-set
    // browse (`collection.cardsInSet`). `by_selector_option` is a prefix of
    // this and could later be retired; its callers are many, so not here.
    .index("by_selector_option_and_sort", ["selectorOptionId", "sortOrder"])
    .index("by_selector_option_and_number", ["selectorOptionId", "cardNumber"])
    // NEO-189: "give me this card's variations" as one indexed read rather than
    // a scan of the set. Also what `deleteCard` uses to find the children whose
    // pointer it must clear.
    .index("by_variation_parent", ["variationOfCardId"])
    // NEO-358: the collector's free-text card search. Full-text search is OR
    // over the query's words, so the reader (`collectionCatalog.search`)
    // re-checks every hit: every unquoted word must appear and every quoted
    // phrase must appear verbatim (case-insensitive). Convex caps a search at
    // 1024 results, which is why set and entity suggestions exist beside it.
    // NEO-535: searches the listing DESCRIPTION, not the title. The title is
    // cut to fit eBay's 80 characters and may lose a first name or a team;
    // the description keeps every fact, in long and short forms. Filtered by
    // sport only (no reader filters by row).
    .searchIndex("search_listing_description", {
      searchField: "listingDescription",
      filterFields: ["sportId"],
    }),

  // NEO-21: cross-release guest appearances. Some cards complete one set's
  // checklist but were physically printed inside a different product (2021
  // Score #301-320 shipped in 2022 Chronicles packs). The card's
  // `cardChecklist.selectorOptionId` stays pinned to where it was PRINTED —
  // that pointer is what release-year, SKU generation and provenance resolve
  // off, so it must never be repointed at the guest set. This junction table
  // is purely additive: it says "also show this card under that other
  // variant". Deleting a row here never touches the card.
  cardCrossListings: defineTable({
    cardChecklistId: v.id("cardChecklist"),    // the home card row (owns provenance/pricing/year)
    selectorOptionId: v.id("selectorOptions"), // the OTHER variant-level set this card also appears under
    createdByUserId: v.optional(v.string()),
    lastUpdated: v.number(),
  })
    .index("by_selector_option", ["selectorOptionId"]) // guest-side lookup: "who's cross-listed into me"
    .index("by_card", ["cardChecklistId"]),            // home-side lookup: "where else does this card appear"

  /**
   * ── NEO-313: the player → cards index `cardChecklist.playerIds` cannot be ──
   *
   * A card lists its players in an ARRAY, and Convex indexes fields, not array
   * members, so "which cards carry this player?" has no index on
   * `cardChecklist`. The Players admin needs exactly that question twice: to
   * list a player's cards, and to REFUSE removing one of a player's sports
   * (`playerSports` below) while a card in that sport still links to them —
   * removing it would leave the card pointing at a player the sport no longer
   * claims.
   *
   * So the links are ALSO stored flat, one row per (card, player). This table
   * is DERIVED, never authored: it holds nothing that is not already on the
   * card, it is rebuilt from `playerIds` alone, and no reader treats it as the
   * truth about a card. If the two ever disagree the card wins and the index is
   * repaired from it.
   *
   * ## Why `sportId` and not the card's `selectorOptionId`
   *
   * `sportId` is the sport the CARD belongs to (the root of its
   * `selectorOptionId` ancestor chain, `findSportForSelectorOption`), NOT the
   * player's home sport — a football player guest-linked onto a baseball card
   * gets a row with baseball here. That is the column the sport-removal guard
   * asks about, as one point read on `by_player_and_sport`. It is also stable:
   * a card can MOVE between rows (`setShapeMove.moveCards` re-points
   * `selectorOptionId`, including from one set into another when a set is
   * converted into an insert or parallel), but only between sets under the
   * same brand, so never across sports, and denormalising `selectorOptionId`
   * instead would have made every card move a second writer here. A reader that wants the card's set reads the card,
   * which it has to do anyway for its number and name.
   *
   * ## The cost, and how it is contained
   *
   * Two copies of one fact can disagree. Every write goes through
   * `syncCardPlayerLinks` in convex/cardPlayerLinks.ts — the single writer,
   * called by every `cardChecklist.playerIds` writer AND every `cardChecklist`
   * delete — and `cardPlayerLinks.pin.test.ts` greps every non-test module for
   * anything else inserting into or deleting from this table, and for a
   * `playerIds` write that does not reach the helper. The helper diffs against
   * `by_card`, so a card saved with its players unchanged costs no writes.
   *
   * Rows written before this table existed are filled by the armed
   * `backfillCardPlayerLinks` internalAction (dry-run by default; applies only
   * with its confirm argument AND the deployment env flag), the
   * `backfillCardFeatures` pattern. The E2E head-of-run reset drains this
   * table alongside `cardChecklist`, and the subtree wipe deletes a wiped
   * card's rows with the card.
   *
   * A card that lists the same player twice gets ONE row: the question is
   * "does this card carry this player", not "how many times".
   */
  cardPlayerLinks: defineTable({
    cardChecklistId: v.id("cardChecklist"),
    playerId: v.id("players"),
    // The CARD's sport, not the player's. See above.
    sportId: v.id("selectorOptions"),
  })
    // "This player's cards" (prefix: playerId alone) and "does any card in
    // THIS sport still carry this player?" (both fields, `.first()`) — the
    // Players admin card list and the sport-removal guard. One index serves
    // both; a bare ["playerId"] index would be a strict prefix of this one.
    .index("by_player_and_sport", ["playerId", "sportId"])
    // Every row for one card, for the diff `syncCardPlayerLinks` performs and
    // for the delete that must follow a card's.
    .index("by_card", ["cardChecklistId"]),

  /**
   * ── NEO-358: the team → cards index `cardChecklist.teamOnCardIds` cannot be ──
   *
   * The twin of `cardPlayerLinks` above, for the team PRINTED on the card
   * (`teamOnCardIds`), which a collector searches by ("every Padres card I
   * could own"). Convex cannot index array members, so the links are stored
   * flat, one row per (card, team). DERIVED, never authored: rebuilt from
   * `teamOnCardIds` alone, and if the two ever disagree the card wins.
   *
   * Every write goes through `syncCardTeamLinks` in convex/cardTeamLinks.ts,
   * called by every `teamOnCardIds` writer, and every card delete goes through
   * `removeCardRow` (convex/cardRowDelete.ts), which deletes a card's links
   * with it. `cardTeamLinks.pin.test.ts` greps for anything else. A card that
   * lists the same team twice gets ONE row.
   *
   * No `sportId`: a team belongs to one league and so to one sport, so "this
   * team's cards" needs no sport filter. Franchise-wide reads fan out over the
   * franchise's teams (`teams.franchiseId`) on `by_team`.
   */
  cardTeamLinks: defineTable({
    cardChecklistId: v.id("cardChecklist"),
    teamId: v.id("teams"),
  })
    .index("by_team", ["teamId"])
    .index("by_card", ["cardChecklistId"]),

  /**
   * ── NEO-528: the player → cards index for `cardChecklist.secondaryPlayerIds` ──
   *
   * The twin of `cardPlayerLinks`, for the players a card PICTURES without
   * being about them. Convex cannot index array members, so the links are
   * stored flat, one row per (card, player). DERIVED from the card's raw
   * `secondaryPlayerIds` alone; if the two ever disagree the card wins.
   * Kept apart from `cardPlayerLinks` on purpose: everything that reads that
   * index (collector player search, the admin cards-for-player list, the
   * sync) must never see a cameo.
   *
   * `sportId` is the CARD's sport, as on `cardPlayerLinks`, so the player
   * sport-removal guard is one point read here too.
   *
   * Every write goes through convex/cardSecondaryPlayers.ts
   * (`setCardSecondaryPlayers`, and `deleteCardSecondaryPlayerLinks` from
   * `removeCardRow`); `cardSecondaryPlayers.pin.test.ts` greps for anything
   * else.
   */
  cardSecondaryPlayerLinks: defineTable({
    cardChecklistId: v.id("cardChecklist"),
    playerId: v.id("players"),
    // The CARD's sport, not the player's.
    sportId: v.id("selectorOptions"),
  })
    // A smart binder's player walk (prefix playerId) and the sport-removal
    // guard (both fields, `.first()`).
    .index("by_player_and_sport", ["playerId", "sportId"])
    // Every row for one card: the writer's diff and the card delete.
    .index("by_card", ["cardChecklistId"]),

  // Players — first-class entity. Created from BSC `players[]` / SL desc
  // parse / user input. Enriched async from Wikidata SPARQL after user
  // confirmation in the UnknownEntitiesDialog.
  players: defineTable({
    name: v.string(),
    // Diacritics-folded + lowercase + token-sort dedup key. Built by
    // normalizePlayerName(), which since NEO-253 is an alias for the one
    // shared implementation in lib/entities/normalize-name.ts — the same key
    // teams and leagues use. NEO-322 added the join of initial runs ("C. J."
    // and "C.J." both key as "cj"). A value written by an older version of
    // that chain is stale and unreachable through the index, so after ANY
    // change to it the re-key action in convex/rekeyEntityNames.ts must run
    // on every deployment — production holds data that stays. See that
    // module's note.
    nameNormalized: v.string(),
    // NEO-96: a REFERENCE to the sport-level selectorOptions row, not a copy of
    // its display label. Previously `primarySport: v.string()`, which three
    // writers populated with two different casings — commitCardChecklist wrote
    // fetchCardChecklist's lowercased "baseball" (a BSC wire format that leaked
    // out of the adapter layer), while the pickers wrote the raw "Baseball".
    // Reads are exact matches, so the same player was invisible to whichever
    // path didn't create it and got silently duplicated.
    sportId: v.id("selectorOptions"),
    // Career teams from Wikidata P54 with P580/P582 qualifiers. teamId
    // points at our teams table once the team is created/known.
    //
    // NEO-285 — `fromYear` is optional: an UNDATED stint is a real fact
    // ("played college ball at West Virginia", years unknown), and the college
    // load writes one whenever its source carries the school and no years.
    // Synthesising a year from the player's pro career would fabricate a
    // stint that never happened (the NEO-235 rule), so absent means unknown.
    // An undated stint never carries `toYear`. Readers that need years (career
    // span, the card-year team fill, the spine label's default) skip it; every
    // list that shows a career shows it, without years, after the dated ones.
    teamYears: v.optional(v.array(v.object({
      teamId: v.id("teams"),
      fromYear: v.optional(v.number()),
      toYear: v.optional(v.number()),
      // NEO-676: absent = a playing stint. "manager" marks a managing stint;
      // NEO-858: "coach" marks a coaching one. Stint identity is
      // (teamId, fromYear, role ?? "player"), so a player-manager can hold both
      // in one season. Readers that treat every stint as playing are NEO-678's
      // to change.
      role: v.optional(stintRoleValidator),
    }))),
    isHallOfFame: v.optional(v.boolean()),
    /**
     * ── NEO-254: the other names this player's cards carry ──────────────────
     *
     * Jason, 2026-09-08: "cards from different years read differently for one
     * person." Ron Artest and Metta World Peace are one man; so are B.J. Upton
     * and Melvin Upton Jr., Mike and Giancarlo Stanton, Fausto Carmona and
     * Roberto Hernández, Chad Johnson and Chad Ochocinco, Lloyd Free and World
     * B. Free, Lew Alcindor and Kareem Abdul-Jabbar. A checklist prints
     * whichever name was current, so without this the 2010 card and the 2011
     * card resolve to two rows and one player's inventory is split in half.
     *
     * Stored RAW, matched NORMALIZED — the same contract `leagues.aliases`
     * (NEO-240) has, and deliberately the same shape so the two do not become
     * two ideas. The operator's spelling is what an editor shows back; the
     * key everything matches on is `normalizePlayerName`, so NEO-253's
     * diacritic folding applies to an alias exactly as it does to a name
     * ("Roberto Hernández" answers to "Roberto Hernandez").
     *
     * A row's own primary name is never also an alias: it is dropped on the
     * way in, because an operator typing it has expressed a redundancy rather
     * than an error and the row already answers to it.
     *
     * Bounded like every other array written from an upstream payload — see
     * MAX_PLAYER_ALIASES in convex/players.ts.
     *
     * NOT the index. An alias lives inside an array, and Convex indexes fields
     * rather than array members, so the lookup goes through the `playerAliases`
     * side table below. This column is what an operator edits and what an
     * editor renders; that table is how a card name finds this row.
     */
    aliases: v.optional(v.array(v.string())),
    // NEO-254: the one fact that tells two players with the same name apart
    // (Lahman alone has 750 first-plus-last collisions, and both Tony Gwynns
    // are real). Written by the bulk preload from the source dataset; optional
    // because every hand-created and Wikidata-enriched row predates it.
    birthYear: v.optional(v.number()),
    // NEO-676: the full ISO birth date, `YYYY-MM-DD`, written through
    // `assertBirthDate` (convex/lib/birthDate.ts). Beside `birthYear`, never in
    // place of it; an admin edit that makes the two disagree keeps both and
    // is left for an operator to review.
    birthDate: v.optional(v.string()),
    /**
     * NEO-792: the player's country, as English display text ("Czechoslovakia"
     * is a real answer, which is why this is not an ISO code). NB data an
     * operator edits; never a marketplace value and read by no rule.
     */
    country: v.optional(v.string()),
    /**
     * NEO-856: the short name a sticker caption says for this player when the
     * last name makes the caption too long ("Pete Crow-Armstrong" -> "PCA").
     * NB data an operator edits on the player; read by the caption generator
     * only, through the card's own player ids; never a marketplace value.
     */
    shortCaptionName: v.optional(v.string()),
    /**
     * NEO-792: the years the player's career ran, for a sport whose people
     * have no team stints to date them (tennis). Either end may be absent
     * (`to` absent = still active). NB data an operator edits.
     */
    careerYears: v.optional(v.object({
      from: v.optional(v.number()),
      to: v.optional(v.number()),
    })),
    /**
     * NEO-792: the player's own league (a tennis player's tour). NB data an
     * operator edits, never a marketplace value. Read ONLY for a card with no
     * team: such a card takes the one league its players share
     * (`cardLeague.deriveCardLeagueId`); a card with teams never asks it. No
     * index: the cascade walks `cardPlayerLinks.by_player_and_sport`.
     */
    leagueId: v.optional(v.id("leagues")),
    /**
     * NEO-318: a DERIVED copy of this player's `playerSports` sport ids, in
     * that table's `by_player_id` order, so the Players admin list renders its
     * "Also: Football" chip from the row it already holds instead of one
     * indexed read per row.
     *
     * Written ONLY by `syncPlayerSports` (convex/players.ts), the same single
     * writer that keeps `playerSports` itself, and only when the copy differs.
     * Absent means none — it is never stored as `[]`. Read only by
     * `listForManagement`.
     *
     * `playerSports` stays the authority: `playerBelongsToSport`,
     * `sameNamePlayers`, `getByIdParam`, `search` and the pickers all read the
     * side table, never this. `toPublicPlayer` strips it, so no public
     * validator carries it raw. No index — a copy for display is not a lookup.
     */
    alsoSportIds: v.optional(v.array(v.id("selectorOptions"))),
    externalIds: v.optional(v.object({
      wikidataId: v.optional(v.string()), // e.g. "Q123456"
      // NEO-676: MLB's own person id, a link only (guard: lib/mlbamId.ts).
      mlbamId: v.optional(v.number()),
    })),
    createdByUserId: v.optional(v.string()),
    /**
     * NEO-591: the client-minted token of the career check's "New player named
     * X" answer that created this row (`players.createCareerNewPlayers`). Its
     * one job is retry safety: a Confirm retried from the same wizard state
     * carries the same ref, so the commit ADOPTS the row it already made
     * instead of minting a second. Never read anywhere else, never shown, and
     * `toPublicPlayer` strips it. Absent on every other player.
     */
    creationRef: v.optional(v.string()),
    lastUpdated: v.number(),
  })
    .index("by_name_normalized", ["nameNormalized"])
    // Compound index for the hot path in commitCardChecklist's per-player
    // resolution: lookup by normalized name AND sport in one indexed read.
    // Without this, the by_name_normalized index returned every row sharing
    // a normalized name across all sports (e.g. "smith" baseball + basketball
    // + football + …), so a 300-player BSC fetch scanned 300 × N cross-sport
    // duplicates and could blow past Convex's 4096 document-scan budget on
    // a single mutation.
    .index("by_name_normalized_and_sport_id", ["nameNormalized", "sportId"])
    .index("by_sport_id", ["sportId"])
    // NEO-147: the first search index in the codebase, backing
    // `PlayerAutocomplete`. Every typeahead before this one fetched up to 500
    // rows and filtered client-side with `.includes()` — workable for an admin
    // scoped to one sport, not for a collector searching the whole player
    // universe from the spine-label designer.
    //
    // Indexed on `name`, NOT `nameNormalized`: `normalizePlayerName()` sorts
    // the name's tokens alphabetically for dedup, so "Ken Griffey Jr" is
    // stored as "griffey jr ken". Prefix search over that returns nonsense
    // ordering and misses the obvious query. The search index does its own
    // tokenization and is case-insensitive, so the raw display name is both
    // correct and what the user is actually typing.
    .searchIndex("search_name", {
      searchField: "name",
      filterFields: ["sportId"],
    })
    // NEO-676: route an MLB person id to the NB player it is linked to. Not
    // enforced unique by the index; the writers check with `.take(2)`.
    .index("by_mlbam_id", ["externalIds.mlbamId"]),

  // NEO-156: leagues as a first-class entity.
  //
  // `teams.league` was a free-text string, and nothing populated it reliably —
  // 0 of 35 dev teams and 2 of 58 prod teams carried one. Every team belongs to
  // a league, so the relationship is modelled rather than typed.
  //
  // A REFERENCE, not a copied display label. Same lesson as NEO-96: when
  // `teams.sport`/`players.primarySport` held display strings, three writers
  // populated them with two different casings and reads silently missed each
  // other, duplicating entities. A league renamed here stays the same row.
  //
  // Rows are seeded on demand from the sport's `sportConfig` — `league` gives
  // the abbreviation ("MLB") and `espn.leagueName` the full name ("Major League
  // Baseball") — so neither is invented here. Leagues an operator adds by hand
  // carry whatever they typed.
  leagues: defineTable({
    name: v.string(),
    // Short form for dense UI (a team list showing league beside each name).
    // Optional because an operator-added league may only have one form.
    abbreviation: v.optional(v.string()),
    nameNormalized: v.string(),
    // Leagues are per-sport: "National League" means nothing without one, and
    // two sports can legitimately hold the same league name.
    sportId: v.id("selectorOptions"),
    // NEO-240: where this league sits in the professional pyramid.
    //
    // Added now, rather than when someone asks for a filter, because Wikidata
    // career-team enrichment (`players.teamYears`, P54) routinely returns MiLB
    // clubs — a player's stints at Durham and Scranton arrive alongside the MLB
    // ones — and each of those clubs creates a league row through
    // `findOrCreateLeague`. Without a level, an operator opening League
    // Management sees "Major League Baseball" and "International League" as
    // peers, with nothing on the row saying which one a card set is about.
    //
    // NEO-331: REQUIRED. Optional in NEO-240 because no backfill was run;
    // the unleveled rows were classified by hand before this flipped, and every
    // writer now supplies one. An operator creating a league picks a level (the
    // forms force the choice), a bulk-load dataset carries its own, and the
    // sport's configured default league is "major" by definition. Automatic
    // paths (enrichment, a legacy league string, Wikidata P118) no longer
    // create leagues at all — they link an existing row or leave the team
    // without one — so nothing is left that could insert a row without knowing
    // its level. The team picker's tier 2 ("minor league, active in the set's
    // year") reads this, which is why an unknown level stopped being tolerable.
    level: v.union(
      v.literal("major"),
      v.literal("minor"),
      v.literal("college"),
      // NEO-1099: a high school league. Its team names shorten to the school.
      v.literal("highSchool"),
      v.literal("international"),
      v.literal("independent"),
      v.literal("other"),
    ),
    // NEO-1099: this league's season spans two calendar years ("2026-27").
    // Absent means no. Set on the NBA and NHL rows.
    splitSeason: v.optional(v.boolean()),
    // NEO-240: the league's own lifespan, mirroring `teams.yearsActive`.
    //
    // Vintage sets reference leagues that no longer exist (the Federal League,
    // the ABA, the Negro Leagues), and "when did this exist" is the fact that
    // tells an operator whether a 1914 set's league is the row in front of them
    // or a same-named successor. `to` absent means still active.
    yearsActive: v.optional(
      v.object({
        from: v.number(),
        to: v.optional(v.number()),
      }),
    ),
    // NEO-240: same container shape as `players.externalIds` / `teams.externalIds`.
    // A `Q<digits>` id validated through `lib/players/wikidata-id.ts` at every
    // write; nothing else stores an unvalidated id here, because a malformed one
    // is worse than a missing one (it reads as "already enriched" forever).
    externalIds: v.optional(
      v.object({
        wikidataId: v.optional(v.string()), // e.g. "Q1163715"
        // NEO-676: MLB's own league id, a link only (guard: lib/mlbamId.ts).
        // No index: a sport holds a couple of dozen leagues.
        mlbamId: v.optional(v.number()),
      }),
    ),
    // NEO-676: the minor-league class this league held, as year ranges
    // (convex/lib/leagueClass.ts). Meaningful only while `level === "minor"`;
    // `saveLeagueFields` clears it when the level moves off "minor".
    minorLeagueClasses: v.optional(minorLeagueClassesValidator),
    // NEO-240: other names the SAME league answers to.
    //
    // Two independent sources of them. (1) Operators: "MLB", "the American
    // League" and "Major League Baseball" are one row in this hobby's usage,
    // and typing any of the three anywhere a league is resolved must land on
    // it rather than mint a fourth row. (2) Wikidata: a club's P118 (league)
    // resolves to a label whose wording is often not ours ("Major League
    // Baseball" vs "MLB"), and matching on the canonical name alone would
    // duplicate the row on every enrichment pass.
    //
    // Marketplaces contribute NOTHING here — none of the five sends a league
    // string at all — so this list is entirely NB's own vocabulary, and no NB
    // behaviour keys on a marketplace value through it.
    //
    // Matched normalised (`normalizeLeagueName`), so casing and punctuation
    // differences do not need their own entries. An alias equal to the row's
    // own name is redundant and is dropped rather than stored.
    aliases: v.optional(v.array(v.string())),
    lastUpdated: v.number(),
  })
    .index("by_name_normalized_and_sport_id", ["nameNormalized", "sportId"])
    .index("by_sport_id", ["sportId"]),

  /**
   * NEO-254 — the continuous thread through a franchise's renames and moves.
   *
   * `teams` deliberately holds ONE ROW PER HISTORICAL NAME: "Houston Oilers",
   * "Tennessee Oilers" and "Tennessee Titans" are three rows, because that is
   * what a card says and what a stint should read as ("Oilers 1993-96", never
   * "Titans 1993-96"). That is right for cards and useless for the question a
   * collector actually asks — Jason, 2026-09-06: "building a collection of all
   * Tennessee Titans and letting the user determine if that should also include
   * Houston Oilers and Tennessee Oilers players."
   *
   * A franchise is the operator's answer to that question and nothing more: a
   * NAME, a sport, and the set of team rows an operator has pointed at it
   * (`teams.franchiseId`). It carries no years, no colours and no marketplace
   * anything — every fact about a season still lives on the team row that
   * played it.
   *
   * ## Entirely NB's own, in both directions
   *
   * No marketplace sends a franchise concept and none is derived from one. The
   * linkage is an operator decision made on `/admin/franchises`, never inferred
   * from a name (there is no rule that reads "Oilers" and guesses "Titans" —
   * the Oilers/Titans thread and the Browns/Ravens split look identical from
   * the outside, and only a human knows which is which).
   *
   * Optional on `teams` and always will be: a team with no franchise is a
   * normal team, exactly as a team with no league is. Nothing user-facing may
   * require one.
   */
  franchises: defineTable({
    // The operator's own label for the thread — "Titans / Oilers", "Athletics",
    // whatever reads right to them. Not required to equal any team's name.
    name: v.string(),
    // `normalizeTeamName`'s key (token-sorted, punctuation-stripped), so
    // "Titans / Oilers" and "Oilers Titans" cannot become two rows.
    nameNormalized: v.string(),
    // Per-sport, for the same reason leagues are: "Cardinals" is a franchise in
    // two sports and they are not the same thread.
    sportId: v.id("selectorOptions"),
    lastUpdated: v.number(),
  })
    .index("by_name_normalized_and_sport_id", ["nameNormalized", "sportId"])
    .index("by_sport_id", ["sportId"]),

  // Teams — first-class entity. Modeled with location + yearsActive to support
  // defunct franchises (Expos → Nationals, SuperSonics, etc.) since vintage
  // sets reference teams that no longer exist.
  teams: defineTable({
    name: v.string(),
    nameNormalized: v.string(),
    // NEO-96: reference, not a copied display label — see players.sportId.
    sportId: v.id("selectorOptions"),
    // NEO-156: the league this team plays in. NEO-331: only ever the league
    // someone chose (an operator, or a dataset row that names it) — absent
    // means nobody did, or "No league" was answered. No creation path files
    // a team under its sport's default league (Jason, 2026-10-10).
    leagueId: v.optional(v.id("leagues")),
    // DEPRECATED (NEO-156) — the free-text predecessor of `leagueId`. Kept so
    // existing rows still validate and so the backfill has something to read;
    // `backfillLeagueIds` resolves it to a real row. Nothing writes it any
    // more, and reads prefer `leagueId`. Remove once prod shows zero rows
    // carrying it and no `leagueId`.
    league: v.optional(v.string()),
    // NEO-254: which franchise thread this team row belongs to, if an operator
    // has said. Optional and staying that way — see the `franchises` table for
    // why nothing may require one, and why it is never inferred from a name.
    franchiseId: v.optional(v.id("franchises")),
    // NEO-676: which MLB club this (minor-league) team was affiliated with,
    // and when. The parent is an NB team row, never an MLB id; `toYear` absent
    // = still affiliated; capped at MAX_PARENT_CLUBS (convex/lib/parentClubs.ts).
    // A reader must tolerate a parent row that is gone.
    parentClubs: v.optional(parentClubsValidator),
    // NEO-236: the place part of the franchise name — "San Diego" in "San
    // Diego Padres". Location, not city: wherever the team is FROM, so a bay
    // (Tampa Bay), a region (New England), a state (Wisconsin / Badgers) and a
    // school (San Diego State / Aztecs) all belong here. Optional, and empty
    // only when the name carries no place at all — "Athletics", "Liverpool",
    // "Orix Buffaloes". `name` holds only the nickname once a row is split, and
    // `nameNormalized` keeps the WHOLE name (see lib/teams/team-name.ts):
    // because `normalizeTeamName` token-sorts, splitting a row cannot change
    // its dedup key, which is what lets the split roll out a row at a time.
    location: v.optional(v.string()),
    /**
     * ── NEO-284: the other names this team answers to ───────────────────────
     *
     * A checklist prints "LSU"; Wikidata's P54 label says "LSU Tigers
     * baseball"; a dealer types "Louisiana State University". All three are
     * one program, and until now every spelling but the row's own parked in
     * the review wizard for a human to link — again, on every set. Players
     * (NEO-254) and leagues (NEO-240) already carry "also known as" names for
     * exactly this reason; teams get the same thing, in the same shape, so
     * the three do not become three ideas.
     *
     * Stored RAW, matched NORMALISED — the contract `players.aliases` and
     * `leagues.aliases` share. The operator's spelling is what an editor shows
     * back; the key everything matches on is `normalizeTeamName`, the same
     * token-sorted, diacritic-folded key `nameNormalized` uses, so "Tigers
     * LSU" and "LSU Tigers" are one alias and "Montréal" answers to
     * "Montreal".
     *
     * A row's own FULL name is never also an alias: `teamFullName(row)`
     * (Location + Name) is dropped on the way in, because an operator typing
     * it has expressed a redundancy rather than an error and the row already
     * answers to it through `nameNormalized`. The nickname ALONE is not the
     * full name and IS a legitimate alias — "Padres" for "San Diego / Padres"
     * — precisely because NEO-236 made `nameNormalized` key the whole name.
     *
     * Two ways an alias gets here, both operator decisions and both NB's own:
     * typed into Team Management or the New Team step, or saved at commit
     * when the operator links a parked checklist string to a team and leaves
     * "Remember … as a name for this team" on. A string that ARRIVED from a marketplace is
     * initial input (product invariant 2a): once stored it is NB vocabulary,
     * nothing keys on where it came from, and no sync ever adds, removes or
     * rewrites an entry. The NCAA/ABL preload (`convex/bulkLoad.ts`) unions
     * aliases onto a row it adopts and never removes one.
     *
     * Bounded like every other array written from operator or upstream input
     * — see MAX_TEAM_ALIASES (64) and MAX_TEAM_ALIAS_LENGTH (120, equal to
     * MAX_TEAM_NAME_LENGTH, because a team alias is a whole team-name string)
     * in convex/teams.ts. Deliberately not the players' 32×64: the college
     * dataset measured 64 aliases on one row and 80 characters on one alias.
     *
     * NOT the index. An alias lives inside an array, and Convex indexes fields
     * rather than array members, so the lookup goes through the `teamAliases`
     * side table below. This column is what an operator edits and what an
     * editor renders; that table is how a checklist string finds this row.
     */
    aliases: v.optional(v.array(v.string())),
    // NEO-852: the shorter names a listing title may call this team, in the
    // operator's order ("Hokkaido Nippon-Ham Fighters" -> ["Nippon-Ham
    // Fighters", "Fighters"]). For listing titles only: it is NEVER a matching
    // alias (nothing reads it to find a row, `teamAliases` is never written
    // from it) and the full name is not stored in it. A non-empty list
    // replaces the automatic short form at title step 13. Absent behaves
    // exactly as before; saving it rewrites no stored title. Bounded by
    // MAX_TEAM_SHORT_NAMES / MAX_TEAM_SHORT_NAME_LENGTH in convex/teams.ts.
    titleShortNames: v.optional(v.array(v.string())),
    yearsActive: v.optional(v.object({
      from: v.number(),
      to: v.optional(v.number()),
    })),
    // NEO-91: hex color strings (e.g. "#008348"), from ESPN's public site
    // API — Wikidata's P462 was confirmed empty for every real team tested
    // (including the Boston Celtics), so this is intentionally sourced
    // elsewhere. Absent for defunct/historical teams ESPN doesn't carry.
    colors: v.optional(v.object({
      primary: v.optional(v.string()),
      secondary: v.optional(v.string()),
    })),
    // NEO-147: provenance for `colors`, now that teamcolorcodes.com is the
    // primary source (see convex/adapters/teamColorCodes.ts). Presence means
    // "this row has been resolved against that site", and it is what makes the
    // backfill re-runnable without redoing work: `enrichUnenrichedTeams` skips
    // any row carrying it, including one a human resolved by hand.
    colorSource: v.optional(v.object({
      url: v.string(),
      // The source-side name that won, kept so a human auditing a suspicious
      // match can see what it matched against — our "UConn Huskies baseball"
      // resolves to the site's "connecticut huskies", which looks wrong until
      // you see both names side by side.
      matchedName: v.string(),
      resolvedAt: v.number(),
    })),
    // NEO-147: set when a name matched MORE THAN ONE source page — there are
    // 10+ distinct "Huskies" teams on the site. Never guessed: the team editor
    // presents these for a human to pick, which writes `colorSource` and
    // clears this. A human confirms ambiguity; it is never guessed.
    colorCandidates: v.optional(v.array(v.object({
      name: v.string(),
      url: v.string(),
    }))),
    externalIds: v.optional(v.object({
      wikidataId: v.optional(v.string()),
      espnId: v.optional(v.string()),
      // NEO-676: MLB's own club id, a link only (guard: lib/mlbamId.ts). NOT
      // unique: one MLB club spans several NB era rows (renames, moves), so
      // `by_mlbam_id` can return more than one and the caller picks by year.
      mlbamId: v.optional(v.number()),
      // NEO-771: nflverse's team code ("CHI"), a link only (guard:
      // lib/sourceSlots.ts isNflverseTeamCode). NOT unique: one code spans NB
      // era rows, so `by_nflverse_team` can return several and the caller
      // picks by season, exactly as with `mlbamId`.
      nflverseTeam: v.optional(v.string()),
      // NEO-772: CollegeFootballData.com's team id, a link only (guard:
      // lib/sourceSlots.ts isCfbdTeamId). NOT unique: a school spans NB era
      // rows, so `by_cfbd_team_id` can return several and the caller picks by
      // season, exactly as with `mlbamId`.
      cfbdTeamId: v.optional(v.number()),
      // NEO-827: npb.jp's team code (seven digits: a year plus a sequence),
      // kept as text, a link only (guard: lib/sourceSlots.ts isNpbTeamCode).
      // NOT unique: a club spans NB era rows, so `by_npb_team_code` can return
      // several and the caller picks by season, exactly as with `cfbdTeamId`.
      npbTeamCode: v.optional(v.string()),
      // NEO-834: ESPN's NBA and WNBA team ids, kept as text, a link only
      // (guard: lib/sourceSlots.ts isEspnTeamId). One slot per league because
      // ESPN's ids are league-scoped. NOT unique: a club spans NB era rows, so
      // each index can return several and the caller picks by stint year.
      espnNbaTeamId: v.optional(v.string()),
      espnWnbaTeamId: v.optional(v.string()),
      // NEO-835: ESPN's college basketball team id, text, a link only (guard: isEspnTeamId). One slot for
      // men and women: one row per school. NOT unique: the caller picks the era row by the season label.
      espnCollegeBasketballTeamId: v.optional(v.string()),
      // NEO-907: the NHL's own team id, kept as text, a link only (guard:
      // lib/sourceSlots.ts isNhlTeamId). NOT unique: one id can span two NB era
      // rows (a club that was renamed), so `by_nhl_team_id` can return several
      // and the caller picks by season. The NHL only: another hockey league's
      // ids never go here.
      nhlTeamId: v.optional(v.string()),
      // NEO-956: ESPN's soccer team id, text, a link only (guard: isEspnTeamId).
      // One slot for men's and women's clubs: ESPN's soccer team ids are one id
      // space, and each club is its own row. NOT unique: a club spans NB era
      // rows, so the index can return several and the caller picks by year.
      espnSoccerTeamId: v.optional(v.string()),
      // NEO-1033: cfl.ca's team id, kept as text, a link only (guard:
      // lib/sourceSlots.ts isCflTeamId). NOT unique: a club spans NB era rows,
      // so `by_cfl_team_id` can return several and the caller picks by season,
      // exactly as with `npbTeamCode`.
      cflTeamId: v.optional(v.string()),
    })),
    lastUpdated: v.number(),
  })
    .index("by_name_normalized", ["nameNormalized"])
    // Same compound-index optimization as players above. See its comment.
    .index("by_name_normalized_and_sport_id", ["nameNormalized", "sportId"])
    .index("by_sport_id", ["sportId"])
    // NEO-240: the reverse of `teams.leagueId`, for League Management's
    // "teams in this league" panel. Without it that panel is a full `teams`
    // scan filtered in memory per selected league — the same shape the
    // `by_sport_id` index above exists to avoid, and it gets worse as the
    // MiLB/defunct-franchise rows arrive.
    .index("by_league_id", ["leagueId"])
    // NEO-254: the reverse of `teams.franchiseId`, for the franchise view's
    // "every team on this thread" list — the same shape, and the same reason,
    // as `by_league_id` above.
    .index("by_franchise_id", ["franchiseId"])
    // NEO-676: every NB era row carrying one MLB club id.
    .index("by_mlbam_id", ["externalIds.mlbamId"])
    // NEO-771: every NB era row carrying one nflverse team code (roster and
    // coach rows find their team by code + season; the link pass fills it).
    .index("by_nflverse_team", ["externalIds.nflverseTeam"])
    // NEO-772: every NB era row carrying one CFBD team id (college roster and
    // coach rows find their school by id + season; the link script fills it).
    .index("by_cfbd_team_id", ["externalIds.cfbdTeamId"])
    // NEO-827: every NB era row carrying one npb.jp team code (the nightly
    // finds its club by code + season; the load script fills it).
    .index("by_npb_team_code", ["externalIds.npbTeamCode"])
    // NEO-834: every NB era row carrying one ESPN NBA / WNBA team id (the
    // nightly and the histories find their team by id + stint year; the link
    // script fills it). Never query with `undefined`: every unlinked row sits there.
    .index("by_espn_nba_team_id", ["externalIds.espnNbaTeamId"])
    .index("by_espn_wnba_team_id", ["externalIds.espnWnbaTeamId"])
    // NEO-835: every NB era row carrying one ESPN college basketball team id
    // (team detection, and every linked school for the coach pass). Never query
    // with `undefined`: every unlinked row sits there.
    .index("by_espn_college_basketball_team_id", ["externalIds.espnCollegeBasketballTeamId"])
    // NEO-907: every NB era row carrying one NHL team id (the nightly and the
    // histories find their team by id + season; the link script fills it).
    // Never query with `undefined`: every unlinked row sits there.
    .index("by_nhl_team_id", ["externalIds.nhlTeamId"])
    // NEO-956: every NB era row carrying one ESPN soccer team id (the load finds
    // its club by id + season). Never query with `undefined`: every unlinked row
    // sits there.
    .index("by_espn_soccer_team_id", ["externalIds.espnSoccerTeamId"])
    // NEO-1033: every NB era row carrying one cfl.ca team id (the nightly finds
    // its club by id + season; the link pass fills it). Never query with
    // `undefined`: every unlinked row sits there.
    .index("by_cfl_team_id", ["externalIds.cflTeamId"])
    // NEO-212: mirrors players.search_name. The entity-review wizard's team
    // pickers (and the team editor's) were the same 500-row fetch + client-side
    // `.includes()` filter that NEO-147 removed from the player typeahead —
    // fine while a sport had a few dozen teams, wrong once the league/defunct
    // franchise backfill grew the table. Filterable by `sportId` so a football
    // set never matches a baseball team.
    //
    // NEO-236: indexed on `nameNormalized`, not `name`. Once a row is split,
    // `name` is the nickname alone ("Padres") and an operator typing "San
    // Diego Padres" would match nothing; `nameNormalized` still carries every
    // token of the full name. The token SORT in `normalizeTeamName` is
    // irrelevant to matching — a search index scores tokens, not order — but
    // it does mean the QUERY must not be sorted before it is handed to
    // `withSearchIndex`, because the backend prefix-matches only the final
    // term. `teams.search` normalises the term in source order for exactly
    // that reason.
    .searchIndex("search_name", {
      searchField: "nameNormalized",
      // `leagueId` serves `loadTeams`' probable-duplicate hold (NEO-676), which
      // must read one league's rows so id-carrying teams elsewhere cannot crowd
      // the cap. Optional field, so no migration; callers that filter by
      // `sportId` alone are unaffected.
      filterFields: ["sportId", "leagueId"],
    }),

  /**
   * ── NEO-284: the alias index `teams.aliases` cannot be ───────────────────
   *
   * The twin of `playerAliases` below, for the same reason: an alias lives
   * inside an array on the team row, and Convex indexes FIELDS, not array
   * members. `leagues` gets away with a scan because a sport holds a couple
   * of dozen leagues; `teams` holds thousands once the NCAA D1 preload lands
   * (1,300+ programs carrying ~12,000 aliases between them), and the alias
   * leg sits on the hot path — the commit prelude resolves one team name per
   * card, and the review gate one per unknown. A scan there would turn a
   * per-name index read into a per-name table read, the shape NEO-189
   * diagnosed and removed.
   *
   * So the aliases are ALSO stored flat, one row per (team, alias), and the
   * lookup is one indexed read exactly like the primary-name lookup beside
   * it.
   *
   * ## How it is read
   *
   * Never directly. `findTeamsByFullName` in convex/lib/teamRow.ts is the one
   * identity lookup every path shares, and it UNIONS the primary-name leg
   * (`teams.by_name_normalized_and_sport_id`) with this table's leg, deduped
   * by `_id`. Alias hits JOIN the candidate set on equal footing; they are
   * not a fallback. That is what keeps the exactly-one guard honest: a
   * string that is row A's name and row B's alias is a question for the
   * operator, not a pick — the same rule `players.sameNamePlayers` applies.
   * Era narrowing (`resolveTeamForSetYear`) runs over the union unchanged;
   * an alias row has no era, its team does. The one reader that takes the
   * two legs separately is the NCAA/ABL loader, because it reports HOW a row
   * matched.
   *
   * ## The cost, and how it is contained
   *
   * Two copies of one fact can disagree. Every write goes through
   * `syncTeamAliases` in convex/teams.ts — the single writer — and
   * `teams.aliasIndexPin.test.ts` greps every non-test module for anything
   * else inserting into or deleting from this table, the same guard
   * `players.aliasIndexPin.test.ts` puts on `playerAliases` and
   * `teams.dedupPin.test.ts` puts on the team dedup key. `syncTeamAliases`
   * diffs against `by_team_id` rather than delete-all-and-reinsert, so a
   * team saved with its alias list unchanged costs no writes here.
   *
   * `aliasNormalized` is `normalizeTeamName(alias)` — the token-sorted,
   * diacritic-folded team key, identical to how `teams.nameNormalized` is
   * derived — so an alias matches under exactly the rules a name does and a
   * reader can hand the same normalised string to both legs.
   *
   * `sportId` is denormalised onto the row so the lookup is one compound
   * index read rather than a read plus a `db.get` per hit to check the
   * sport. A row whose team's `sportId` no longer agrees is stale residue
   * (nothing supports moving a team between sports) and readers skip it, as
   * the player lookup does.
   *
   * The E2E head-of-run reset drains this table alongside `teams`
   * (`selectorOptions.resetTeamAliasesBatch`, mirroring
   * `resetPlayerAliasesBatch`); without that the CI seed would leave alias
   * rows pointing at deleted teams.
   */
  teamAliases: defineTable({
    teamId: v.id("teams"),
    sportId: v.id("selectorOptions"),
    /** `normalizeTeamName(alias)` — never the raw spelling. */
    aliasNormalized: v.string(),
  })
    // The lookup: "which teams in this sport answer to this string?" — read by
    // `findTeamsByAlias` (`.take(TEAM_ERA_SCAN_LIMIT)`, the same cap as the
    // primary leg), by `teams.search`'s exact-alias leg, and by
    // `findTeamAliasCollision` for the "X also answers to that name" note.
    .index("by_alias_normalized_and_sport_id", ["aliasNormalized", "sportId"])
    // Every row for one team, for the diff `syncTeamAliases` performs and for
    // the cleanup a deleted team would need.
    .index("by_team_id", ["teamId"]),

  /**
   * ── NEO-254: the alias index `players.aliases` cannot be ────────────────
   *
   * An alias lives inside an array on the player row, and Convex indexes
   * FIELDS, not array members. `leagues` gets away with a scan because a sport
   * holds a couple of dozen leagues; `players` holds hundreds of thousands,
   * and the alias leg sits on the hot path — the commit prelude resolves one
   * name per card, and the review gate one per unknown. A scan there would
   * turn a per-name index read into a per-name table read, which is precisely
   * the shape NEO-189 diagnosed and removed.
   *
   * So the aliases are ALSO stored flat, one row per (player, alias), and the
   * lookup is one indexed read exactly like the primary-name lookup beside it.
   *
   * ## The cost, and how it is contained
   *
   * Two copies of one fact can disagree. Every write goes through
   * `syncPlayerAliases` in convex/players.ts — the single writer — and
   * `players.aliasIndexPin.test.ts` greps for anything else inserting into
   * this table, the same guard `teams.dedupPin.test.ts` puts on the team
   * dedup key. `aliasNormalized` is `normalizePlayerName(alias)`, so NEO-253's
   * diacritic folding reaches an alias the same way it reaches a name.
   *
   * `sportId` is denormalised onto the row so the lookup is one compound index
   * read rather than a read plus a `db.get` per hit to check the sport.
   */
  playerAliases: defineTable({
    playerId: v.id("players"),
    sportId: v.id("selectorOptions"),
    /** `normalizePlayerName(alias)` — never the raw spelling. */
    aliasNormalized: v.string(),
  })
    .index("by_alias_normalized_and_sport_id", ["aliasNormalized", "sportId"])
    // Every row for one player, for the rewrite `syncPlayerAliases` performs
    // and for the cleanup a deleted player would need.
    .index("by_player_id", ["playerId"]),

  /**
   * ── NEO-313: the sports a player belongs to beyond their home sport ──────
   *
   * Bo Jackson played baseball and football; Deion Sanders too. `players.sportId`
   * is the HOME sport and stays a single required reference — every existing
   * reader keys on it and nothing about this table changes that. A row here
   * says "this player ALSO belongs to that sport": a baseball set's checklist
   * resolves "Bo Jackson" to the one row an operator made in football, instead
   * of minting a baseball twin and splitting his inventory in half.
   *
   * Membership is an OPERATOR decision and only ever one. Jason, 2026-09-28:
   * nothing automated ever looks across sports, and the default is always the
   * set's sport. So no lookup, sync or enrichment adds a row here; the Players
   * admin does, and so does the review wizard's `decision.addSetSport` at
   * commit (the operator linked or created a player from another sport and
   * said "he plays this one too"). A guest link WITHOUT that flag — a
   * football player on one baseball card — writes nothing here: the card's
   * `playerIds` carries the id and the player row is untouched.
   *
   * ## Why a side table and not `players.sportIds[]`
   *
   * Convex indexes fields, not array members, and the resolution this exists
   * for is on the hot path: the commit prelude resolves one name per card, and
   * the review gate one per unknown, both as an indexed read on
   * `(nameNormalized, sportId)`. An array on the player row would turn that
   * into a scan. So the lookup is one more indexed leg beside
   * `players.by_name_normalized_and_sport_id` and `playerAliases`, unioned and
   * deduped by id in `sameNamePlayers` — same footing, same exactly-one guard.
   *
   * ## The cost, and how it is contained
   *
   * `nameNormalized` is DENORMALISED from `players.nameNormalized` so the
   * lookup is one compound read rather than a read plus a `db.get` per hit.
   * Two copies of one fact can disagree, so every write — add, remove, and the
   * rewrite a player RENAME must trigger — goes through `syncPlayerSports` in
   * convex/players.ts, the single writer, and a pin test greps every non-test
   * module for anything else inserting into, patching or deleting from this
   * table (the `players.aliasIndexPin.test.ts` shape). The writer diffs
   * against `by_player_id`, never stores the home sport here, and never stores
   * a (player, sport) pair twice.
   *
   * NEO-318: the same writer also keeps a third copy, `players.alsoSportIds`
   * (the sport ids in `by_player_id` order), patched only when it differs, so
   * the Players admin list reads its chips off the player row. This table stays
   * the authority; that column is display-only.
   *
   * ## Aliases follow the player into every sport
   *
   * `playerAliases` is keyed `(aliasNormalized, sportId)`, so an alias only
   * answers in a sport that has a row for it. A player's aliases get ONE ROW
   * PER SPORT THEY BELONG TO — home plus every row here — so "Vincent Jackson"
   * finds Bo in baseball exactly as it does in football, and every lookup stays
   * a single-sport indexed read (never a cross-sport one). `syncPlayerAliases`
   * derives that sport set itself from `players.sportId` + this table's
   * `by_player_id`, and `syncPlayerSports` calls it whenever the set changes.
   *
   * Removing a sport is refused while a card in that sport still carries the
   * player (`cardPlayerLinks.by_player_and_sport`).
   *
   * The E2E head-of-run reset drains this table alongside `players`, as it
   * does `playerAliases`.
   */
  playerSports: defineTable({
    playerId: v.id("players"),
    // An ADDITIONAL sport — never equal to the player's own `sportId`.
    sportId: v.id("selectorOptions"),
    /** `players.nameNormalized`, denormalised — rewritten on every rename. */
    nameNormalized: v.string(),
  })
    // The lookup: "which players in this sport are called this?" — the third
    // leg of `sameNamePlayers`, bounded like the other two (`.take(limit + 1)`:
    // the picker's 8 or the auto-link window's 32, NEO-873).
    .index("by_name_normalized_and_sport_id", ["nameNormalized", "sportId"])
    // Every row for one player: the diff `syncPlayerSports` performs, the
    // rename rewrite, the alias writer's sport set, and the Players admin's
    // detail panel. (NEO-318: the list's "also plays" chips no longer read
    // it; they read the `players.alsoSportIds` copy.)
    .index("by_player_id", ["playerId"])
    // Every extra-sport member of one sport, for the Players admin's
    // per-sport list, which must show Bo under baseball too.
    .index("by_sport_id", ["sportId"]),

  /**
   * NEO-771 — a player's link to an outside source's own id, one row per
   * (player, slot), except `cfbdAthleteId` (NEO-822: CFBD gives one person
   * several athlete ids), which may have several rows per player; one value
   * still belongs to one player. THE home of these slots (not a copy): `players` carries
   * only `externalIds.mlbamId`/`wikidataId`; every later source id lives here,
   * because a new index on `players` (100k+ docs) blocks the production deploy
   * and a staged one cannot be queried. Linkage only (invariant 2b): nothing
   * user-facing reads a value, no public function returns one, and no NB
   * behaviour keys on one. Not unique by index; the owner checks with
   * `.take(2)` before every insert. Every read and write goes through
   * `convex/lib/playerSourceIds.ts` (`playerSourceIds.pin.test.ts`); the E2E
   * reset drains it before `players`. Not in the reference-seed bundle.
   */
  playerSourceIds: defineTable({
    playerId: v.id("players"),
    slot: playerSourceSlotValidator,
    /** Canonical text, checked by the slot's guard in lib/sourceSlots.ts. */
    value: v.string(),
  })
    // value → player: the gsis match (nightly step 1, link-pass duplicate
    // check), the coach slot (D18 step 1), PR 2's espnAthleteId bridge (D8
    // step 2) and cfbd slots. `.take(2)`: a second holder is a question.
    .index("by_slot_and_value", ["slot", "value"])
    // player → his ids: "candidate holds another id" (D5/D8 step 3), the fill
    // check before an insert, merge, and the delete sweep. Prefix `playerId`
    // alone reads every slot.
    .index("by_player_and_slot", ["playerId", "slot"]),

  /**
   * NEO-677 — what the nightly MLB sync found that an operator should look at:
   * a renamed club, a parent club that differs, a renamed player, a birth date
   * that disagrees with the stored year, a roster person NB cannot place with
   * certainty. A QUESTION, never NB data: the row names the NB target and
   * carries MLB's value; approving or dismissing it deletes it, and nothing
   * remembers the answer (CLAUDE.md rule 9). The target's own name is read
   * live. The union (`convex/lib/mlbSyncSuggestion.ts`) holds the per-kind
   * fields; `playerIdentity.mlbamId` is server-only and never projected.
   *
   * Not an NB-id carrier for selectorOptions or cardChecklist, so no subtree
   * delete or move has to touch it. The E2E head-of-run reset drains it
   * (`mlbSyncSuggestionsDeleted`), and only `convex/mlbSyncSuggestions.ts` and
   * that reset write it (`mlbSyncSuggestions.pin.test.ts`).
   */
  mlbSyncSuggestions: defineTable(mlbSyncSuggestionValidator)
    // The nightly upsert key, per SOURCE (NEO-771): one row per (target, kind,
    // source), so a rerun updates in place and writes nothing when the
    // source's value is unchanged, and an MLB question and an nflverse
    // question about one multi-sport player never overwrite each other.
    // Prefix (targetId) = every kind for one target (the per-row "Needs
    // review" badge and detail panel); prefix (targetId, kind) = every
    // source's row of a kind. MLB rows match `.eq("syncSource", undefined)`.
    .index("by_target_kind_and_source", ["targetId", "kind", "syncSource"])
    // The count per kind for the admin screens' "N to review" and the
    // re-verify sweep's page-through of one kind at a time.
    .index("by_kind", ["kind"])
    // The "Needs review" list for one sport (NEO-907): every row of a kind a
    // given source raised, so a sport's own sources are read directly instead
    // of behind another sport's older rows. MLB rows match
    // `.eq("syncSource", undefined)`.
    .index("by_kind_and_source", ["kind", "syncSource"])
    // One open identity question per MLB person: the raise replaces an earlier
    // night's row, and the roster pass leaves a person with an open row alone.
    .index("by_kind_and_mlbam_id", ["kind", "mlbamId"])
    // NEO-771: one open identity question per source person (gsis id or coach
    // key), wherever its target is: the twin of by_kind_and_mlbam_id.
    .index("by_kind_and_source_id", ["kind", "sourceId.slot", "sourceId.value"]),

  /**
   * NEO-677 — one row per nightly pass (teams, rosters, people): where it last
   * succeeded and how its latest run went. Ops state, internal only, never
   * shown to a collector and NOT drained by the set-builder reset.
   *
   * `lastSuccessStartedAt` is the people pass's delta cursor: it only moves
   * after a pass finishes without a failed fetch, so a failed night re-reads
   * the same window. `lease` stops a second run overlapping the first; it is
   * taken at start, released at finish, and an expired lease is takeable.
   */
  mlbSyncState: defineTable({
    pass: mlbSyncStatePassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(mlbSyncLastRunValidator),
    // NEO-679: the one-time history run's record (only the "history" row has it).
    history: v.optional(mlbSyncHistoryValidator),
    lease: v.optional(
      v.object({ runId: v.string(), expiresAt: v.number() }),
    ),
  })
    // The one read: a pass's row, at the start of a run (cursor + lease) and
    // when it finishes.
    .index("by_pass", ["pass"]),

  /**
   * NEO-771 — the football sync's ops state, one row per pass, each with its
   * own lease (D11). A sibling of `mlbSyncState`, not a sport discriminator on
   * it, so the MLB pass union, its lease and its history row stay untouched.
   * Internal only, never shown to a collector, NOT drained by the set-builder
   * reset, and holding no NB-catalogue id.
   */
  footballSyncState: defineTable({
    pass: footballSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    // Source-neutral already: the same validator as mlbSyncState.lastRun.
    lastRun: v.optional(syncLastRunValidator),
    // D18: only the nflCoachHistory row has it.
    coachHistory: v.optional(footballCoachHistoryValidator),
    // NEO-772 (P11): only the collegeHistory row has it.
    collegeHistory: v.optional(collegeHistoryValidator),
    // NEO-772 (P3): CFBD calls reserved this UTC month; only the
    // collegeRosters row has it.
    cfbdCalls: v.optional(cfbdCallsValidator),
    // NEO-772 (P2): the run's staged CFBD blob in file storage, so the next
    // run deletes an orphan; only the collegeRosters row (the college lease).
    cfbdStagedBlob: v.optional(cfbdStagedBlobValidator),
    lease: v.optional(v.object({ runId: v.string(), expiresAt: v.number() })),
  })
    // The one read: a pass's row at the start of a run (cursor + lease) and at the end.
    .index("by_pass", ["pass"]),

  /**
   * NEO-827 — the npb.jp nightly's ops state, one row per pass, with its own
   * lease. A sibling of `footballSyncState`, not a pass on it (that table is
   * football's, with four football-only fields). Its `lastRun` carries the
   * `season` the night read, so the take-off undoes that season. Internal only,
   * NOT drained by the set-builder reset, and holding no NB-catalogue id.
   */
  npbSyncState: defineTable({
    pass: npbSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(syncLastRunValidator),
    lease: v.optional(v.object({ runId: v.string(), expiresAt: v.number() })),
  })
    // The one read: a pass's row at the start of a run (cursor + lease) and at the end.
    .index("by_pass", ["pass"]),

  /**
   * NEO-834 — the NBA / WNBA nightly's ops state. One row is one pass of one
   * league, so a row's years never mix conventions (every season field is NB's
   * stint year; `sourceSeason` is ESPN's own). Only `nbaRosters` holds the run
   * lease: the nightly and the three one-time histories take that same lease.
   * Internal only, NOT drained by the set-builder reset, and holding no
   * NB-catalogue id.
   *
   * NEO-835: the college nightly's six rows too. Their season fields are the
   * season's ending year (the stint's `toYear`), and `mcbbRosters` holds the
   * college lease, separate from the pro one, so the two runs may overlap.
   */
  basketballSyncState: defineTable({
    pass: basketballSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(basketballLastRunValidator),
    coachHistory: v.optional(basketballCoachHistoryValidator),
    wnbaRosterHistory: v.optional(wnbaRosterHistoryValidator),
    // NEO-835: only the mcbbRosterHistory and wcbbRosterHistory rows have it.
    collegeRosterHistory: v.optional(collegeRosterHistoryValidator),
    // NEO-835: only the mcbbRosters row (the college lease) has it.
    stagedBlob: v.optional(basketballStagedBlobValidator),
    lease: v.optional(
      v.object({
        runId: v.string(),
        expiresAt: v.number(),
        // NEO-835: the college history's step that is running, or about to.
        stepId: v.optional(v.id("_scheduled_functions")),
      }),
    ),
  })
    // The one read: a pass's row at the start of a run and at the end.
    .index("by_pass", ["pass"]),

  /**
   * NEO-907 — the NHL nightly's ops state, one row per pass. A sibling of
   * `basketballSyncState`, not a pass on it. Every season field is NB's stint
   * year, the season's START year (2026-27 is 2026); the roster file's own label
   * is only ever `sourceSeason`. Only `nhlRosters` holds the run lease: the
   * nightly and the two one-time histories take that same lease. Internal only,
   * NOT drained by the set-builder reset, and holding no NB-catalogue id.
   */
  hockeySyncState: defineTable({
    pass: hockeySyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(hockeyLastRunValidator),
    // Only the nhlRosterHistory row has it.
    rosterHistory: v.optional(hockeyRosterHistoryValidator),
    // Only the nhlCoachHistory row has it.
    coachHistory: v.optional(hockeyCoachHistoryValidator),
    lease: v.optional(v.object({ runId: v.string(), expiresAt: v.number() })),
  })
    // The one read: a pass's row at the start of a run and at the end.
    .index("by_pass", ["pass"]),

  /**
   * NEO-956 - the soccer nightly's ops state, one row per pass (men's clubs,
   * women's clubs). `lastRun.season` stays absent: leagues do not share a label,
   * so each club's is in `leagueSeasons`. Only `mensClubs` holds the run lease.
   * Internal only, NOT drained by the set-builder reset, and holding no
   * NB-catalogue id (`lib/soccerSync/state.ts`).
   */
  soccerSyncState: defineTable({
    pass: soccerSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(syncLastRunValidator),
    leagueSeasons: v.optional(v.array(soccerLeagueSeasonValidator)),
    // People ESPN listed on two clubs at once, at most SOCCER_HELD_MAX.
    heldPeople: v.optional(v.array(soccerHeldPersonValidator)),
    lease: v.optional(v.object({ runId: v.string(), expiresAt: v.number() })),
  })
    // The one read: a pass's row at the start of a run and at the end.
    .index("by_pass", ["pass"]),

  /**
   * NEO-1033 — the cfl.ca nightly's ops state, one row per pass, with its own
   * lease. A sibling of `npbSyncState`, not a pass on `footballSyncState`. Its
   * `lastRun` carries the `season` the night read (a calendar year), so the
   * take-off undoes that season. Internal only, NOT drained by the set-builder
   * reset, and holding no NB-catalogue id.
   */
  cflSyncState: defineTable({
    pass: cflSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(syncLastRunValidator),
    lease: v.optional(v.object({ runId: v.string(), expiresAt: v.number() })),
  })
    // The one read: a pass's row at the start of a run (cursor + lease) and at the end.
    .index("by_pass", ["pass"]),

  // NEO-402 — a checklist fetch's player names that matched exactly one NB
  // player, kept so the commit that follows does not look each one up again.
  // Scratch for one (set, operator) review session; see
  // convex/checklistNameResolutions.ts for the rules.
  checklistNameResolutions: defineTable({
    selectorOptionId: v.id("selectorOptions"),
    createdByUserId: v.string(),
    sportId: v.id("selectorOptions"),
    createdAt: v.number(),
    players: v.array(
      v.object({
        nameNormalized: v.string(),
        playerId: v.id("players"),
      }),
    ),
  })
    .index("by_selector_option_and_user", ["selectorOptionId", "createdByUserId"])
    .index("by_created_at", ["createdAt"]),

  // NEO-195: candidate cards for ONE checklist fetch, written as reconciliation
  // produces them so the review modal can fill in live instead of waiting for
  // the whole fetch.
  //
  // WHY A SEPARATE TABLE AND NOT cardChecklist
  //
  // The modal promises, in its own subtitle, "No cards are saved until you
  // confirm." Candidates are exactly the things that are NOT saved yet — the
  // operator may discard any of them — so they cannot live in the catalog.
  // Confirm promotes them; cancel drops them.
  //
  // WHY status EXISTS
  //
  // A fetch is fast (~6s) but the per-card BSC team lookup that follows is not
  // (~74s on a 743-card set). Showing a card before its team resolves is worse
  // than making the operator wait: it looks reviewable, so they either wait
  // anyway and gain nothing, or approve a card that was not ready. `status` is
  // the gate that makes streaming safe rather than merely faster.
  //
  // A row is `ready` only when everything a reviewer needs is on it — its
  // variation grouping, its players, its team.
  checklistCandidates: defineTable({
    selectorOptionId: v.id("selectorOptions"),
    // One fetch run. Scopes cleanup and keeps a stale run from bleeding into a
    // fresh one if an operator re-syncs before cancelling.
    batchId: v.string(),
    createdByUserId: v.string(),

    // ── the reconciled card, mirroring previewCardValidator ────────────────
    cardNumber: v.string(),
    cardName: v.string(),
    teams: v.optional(v.array(v.string())),
    players: v.optional(v.array(v.string())),
    attributes: v.optional(v.array(v.string())),
    isRookie: v.optional(v.boolean()),
    isRelic: v.optional(v.boolean()),
    // NEO-591 — the publisher checklist's team cell said "Prospect" /
    // "Prospect (X)": the card is born with the Prospect Card attribute
    // (`features.isProspect`). Follows `isRookie`'s route to NEW cards only.
    isProspect: v.optional(v.boolean()),
    // NEO-715 — the publisher checklist's row is a manager card: the card is
    // born with the MGR chip (`bornCardAttributes`). Follows `isProspect`'s
    // route to NEW cards only. A checklist's rookie claim needs no field: it is
    // folded into `isRookie`, so the card gets the one RC chip.
    isManager: v.optional(v.boolean()),
    // NEO-743 — card-type chips the checklist prints for the row (`chips` on
    // the stored row); the card is born with them (`bornCardAttributes`).
    chips: v.optional(v.array(v.string())),
    // NEO-591 — a checklist-only row's team cell AS PRINTED ("Cincinnati Reds /
    // Prospect (Frisco)"), for display only: Match Cards prints it on the row.
    // Present only when the printed cell differs from `teams` read as one
    // Prospect claim (a mixed Prospect row); nothing reads it back as data.
    teamCell: v.optional(v.string()),
    // DEPRECATED (NEO-591): an earlier build held the X of a "Prospect (X)"
    // cell here, apart from `teams`. Nothing writes or reads either field now
    // (the X is one of `teams`); kept optional so a stored candidate row still
    // passes the schema.
    prospectTeam: v.optional(v.string()),
    prospectTeams: v.optional(v.array(v.string())),
    printRun: v.optional(v.number()),
    // NEO-714: print run that is not serial numbered; see cardChecklist.
    unnumberedPrintRun: v.optional(v.number()),
    autographType: v.optional(v.string()),
    cardVariation: v.optional(v.string()),
    // NEO-693 (Q6): BSC's note behind an UER / ERR chip, offered once when the
    // card is created. Never written to an existing card.
    cardError: v.optional(v.string()),
    isVariation: v.optional(v.boolean()),
    platformData: cardPlatformWireDataValidator,
    // NEO-199 — BSC and SportLots name this card differently. Written only on a
    // `matched` row whose two sides disagreed (see lib/cards/card-name.ts), so
    // a set where the marketplaces agree stores nothing extra on any of its
    // ~900 rows. `cardName` above is still BSC's answer; this is the one the
    // merge used to discard, kept so the review modal can offer the choice.
    nameConflict: v.optional(
      v.object({ bsc: v.string(), sportlots: v.string() }),
    ),
    // NEO-251 — BSC and SportLots list different PLAYERS on this card. The
    // sibling of `nameConflict` above and written under the same rule: only on
    // a `matched` row whose two sides disagreed (see `conflictingPlayers` in
    // lib/cards/card-name.ts), so a set where the rosters agree stores nothing
    // extra on any of its ~900 rows.
    //
    // Separate from `nameConflict` rather than folded into it because the two
    // fields fail independently. BSC hands back a structured `players[]` while
    // SportLots hands back one subject string; a card can carry the same title
    // on both sides and still carry a different roster ("Alec Bohm|Spencer
    // Howard" against a BSC row listing only Bohm). Those names become
    // `playerIds`, which the listing title is generated from — so an unreported
    // disagreement surfaces to a buyer instead of to the operator.
    //
    // `players` above is still BSC's answer; this is the one the merge used to
    // discard. `preferred` is a HINT only, never a decision: it says the NB row
    // this card matches already carries SportLots' roster, which is evidence an
    // operator settled it that way on an earlier sync.
    playersConflict: v.optional(
      v.object({
        bsc: v.array(v.string()),
        sportlots: v.array(v.string()),
        preferred: v.optional(
          v.union(v.literal("bsc"), v.literal("sportlots")),
        ),
      }),
    ),

    // ── which column of the modal this belongs in ──────────────────────────
    bucket: v.union(
      v.literal("matched"),
      v.literal("bscOnly"),
      v.literal("slOnly"),
      // NEO-496 — a publisher checklist row no marketplace card matched
      // (`platformData: {}`). Widening only: no existing row changes.
      v.literal("checklistOnly"),
    ),
    // NEO-591 — see `sourceNumbersValidator`.
    sourceNumbers: v.optional(sourceNumbersValidator),
    // NEO-591 (variations) — a checklist-only candidate the server created for
    // a row that is a variation of a paired card (card "38" took row "38a";
    // row "38b" becomes its own card). The operator is presumed to want it, so
    // the client seeds it as Keeping. Optional; absent on every other row.
    preKept: v.optional(v.literal(true)),
    // NEO-591 — the number was DERIVED by the sync (minted for a SportLots-only
    // variation, or swapped in by `preferCardNumber`), so it is not a number a
    // marketplace printed for this card. The commit never matches a stored
    // row by slot+number or by number alone for such a card (it matches by its
    // own ref or inserts), so a derived "38b" cannot land on a stored "38b".
    // A forged flag only narrows matching.
    numberMinted: v.optional(v.literal(true)),
    // NEO-591 (variations) — an opaque NB-side token shared by a card that took a
    // checklist row and the variation cards made from that row's siblings, so
    // the commit links them without searching by number. Never a marketplace
    // value; held to 32 characters by the commit.
    variationGroup: v.optional(v.string()),
    // NEO-779 — Set Up link mode: the existing NB card (this leaf's own row)
    // this candidate pairs with; a `checklistOnly` row carrying it IS that NB
    // card, unpaired. The commit attaches linkage to it (never inserts, never
    // renames or renumbers) and refuses a miss. A hint, re-verified against the
    // leaf's snapshot at commit. Optional; absent outside link mode. No index:
    // the table is drained at commit, so nothing to backfill.
    nbCardId: v.optional(v.id("cardChecklist")),
    // NEO-496 — how a card paired with a publisher-checklist row, for Match
    // Cards' badge. Optional; absent on every existing row.
    checklistLink: v.optional(
      v.object({
        via: v.union(
          v.literal("number"),
          v.literal("caseFolded"),
          v.literal("prefixStripped"),
          v.literal("player"),
          v.literal("playerName"),
          v.literal("playerFuzzy"),
          // NEO-591 — one row standing for several cards that share its
          // number's stem (row "38" for cards 38, 38b, 38c).
          v.literal("stem"),
        ),
        // NEO-591 — the row's index in the rows the fetch was given, set when
        // more than one card holds the same row, so Match Cards can tell which
        // links share it (an Unlink re-lists the row only on the last holder).
        rowKey: v.optional(v.number()),
        // playerFuzzy only, 0.92..1.
        confidence: v.optional(v.number()),
        // NEO-591 — the row's number as printed ("NNO" for a no-number row),
        // set when it is not the number the card was fetched with. The card
        // itself carries the more specific of the two (`preferCardNumber`;
        // `revert.cardNumber` holds the one it replaced).
        checklistNumber: v.optional(v.string()),
        // NEO-496 — the row the server paired, and the card as it was before
        // the row was applied, so Match Cards can undo a wrong pair. Shapes:
        // `checklistPairedRowValidator`, `checklistPairRevertValidator`.
        row: v.optional(checklistPairedRowValidator),
        revert: v.optional(checklistPairRevertValidator),
      }),
    ),
    // Pairing confidence for a matched row; the modal surfaces a fuzzy match
    // differently from an exact one.
    confidence: v.optional(v.number()),
    // NEO-640 — which lookup paired a matched row's two marketplace halves.
    // Written on matched rows only; missing = written before NEO-640 (the
    // client treats a missing value on a matched row as "needs the operator").
    // A rule 7 name pair whose numbers differ is not told apart here: it is
    // scored below 1 and carries `sourceNumbers`. `marketplacePairViaValidator`
    // is defined above this table and shared with `checklistCandidates.ts`.
    pairedBy: v.optional(marketplacePairViaValidator),

    // ── streaming ─────────────────────────────────────────────────────────
    // Card-number stem. A parent and its variations share one, and the whole
    // group is released together — otherwise an operator reviews #20 and #20b
    // appears underneath it afterwards.
    stem: v.string(),
    status: v.union(v.literal("pending"), v.literal("ready")),
    // NEO-335 — how this card's fetch-time BSC team lookup ended, written by
    // `resolveCandidateTeams` beside `status: "ready"`. "answered": BSC
    // replied (with a team, or with none on file). "failed": the call itself
    // failed. Absent: no lookup ran (the team came from the bulk parse, or the
    // card has no BSC ref). Rides to the client on the preview card so the
    // commit can stamp an answered card's `teamCheckDoneAt` instead of
    // re-asking BSC after save. Optional and additive; the table is drained at
    // commit, so no backfill.
    //
    // PR 451 (NEO-478): "checklist" — the team came from the operator's
    // publisher checklist (an exactly-one number match), so no BSC lookup ran.
    // NEO-489: "checklist" with no team on the row means the checklist said
    // "No Team" (`lib/checklists/no-team.ts`, `checklistClaimsNoTeam`); the
    // commit stamps that card confirmed no-team. No separate field marks it.
    teamLookup: v.optional(cardTeamLookupValidator),
    // PR 451 (NEO-478) — the operator's publisher checklist disagrees with the
    // marketplace on this card's players and/or teams. Written only on a
    // candidate the checklist matched by number (exactly one on both sides).
    // `players` / `teams` on the row still hold the marketplace's answer; the
    // wizard's "Checklist says otherwise" step settles it and the commit
    // refuses a card that still carries it. Bounded like `playersConflict`
    // (`startCandidateBatch`). The checklist itself is never stored.
    checklistConflict: v.optional(checklistConflictValidator),
    // NEO-335 — BSC's team value for this card exactly as the lookup returned
    // it (trimmed, UNSPLIT; NEO-333's `rawTeamName`), written by
    // `resolveCandidateTeams` only when `teams` does not already say it — a
    // split card ("Cleveland Guardians, Washington Nationals" carried as two
    // parts) or one whose split was refused over the cap. Rides to the commit
    // on the preview card, where an answered card that ends teamless stores it
    // as `bscTeamName`: the same raw hint `applyBscTeamResolution` keeps, so
    // the missing-team fixer's "Listed as:" reads the same whichever path
    // settled the card. A listing claim, never NB team data. At most
    // `MAX_PLAYER_NAME_LENGTH` (dropped above it, never truncated — the
    // adapter's N1 rule). Optional and additive; drained at commit, no
    // backfill.
    rawTeamName: v.optional(v.string()),
    lastUpdated: v.number(),
  })
    .index("by_batch", ["batchId"])
    .index("by_batch_and_status", ["batchId", "status"])
    // Cleanup, and the modal's live read. Both are per-OPERATOR, not per-row:
    // two admins syncing the same selectorOption at once each own their own
    // candidate set, so one operator's fetch must neither clear nor surface
    // the other's rows (NEO-195). `createdByUserId` therefore has to be part
    // of the index rather than an in-memory filter, and it comes second
    // because every caller fixes the selectorOption first.
    //
    // This REPLACED a bare ["selectorOptionId"] index. That index is a prefix
    // of this one, so a future genuinely-global per-row query is still served
    // here and a second index would only add write cost — a batch is ~900
    // inserts.
    .index("by_selector_option_and_user", [
      "selectorOptionId",
      "createdByUserId",
    ]),

  // Set Selections - stores user's selected set parameters
  setSelections: defineTable({
    name: v.string(),
    description: v.string(),
    sport: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    year: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    manufacturer: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    setName: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    variantType: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    insert: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    parallel: v.optional(v.array(v.object({ site: v.string(), value: v.string() }))),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),

  // Public profiles for the Linktree-style collector page at /u/[username]
  publicProfiles: defineTable({
    userId: v.string(),             // Clerk user ID
    username: v.string(),           // URL slug, unique, lowercase a-z0-9-
    displayName: v.optional(v.string()),
    photoUrl: v.optional(v.string()),
    // NEO-810: a logo for the QR sticker's centre. Owner-only; never on a public read.
    qrLogoUrl: v.optional(v.string()),
    tagline: v.optional(v.string()),
    brandColor1: v.optional(v.string()),   // hex e.g. "#00D558"
    brandColor2: v.optional(v.string()),   // hex e.g. "#A44AFF"
    // Marketplace full URLs
    ebayUrl: v.optional(v.string()),
    buySportsCardsUrl: v.optional(v.string()),
    sportlotsUrl: v.optional(v.string()),
    mySlabsUrl: v.optional(v.string()),
    myCardPostUrl: v.optional(v.string()),
    // Payment handles (links constructed at render time)
    paypalUsername: v.optional(v.string()),
    paypalEmail: v.optional(v.string()),     // PayPal email for G&S payments
    venmoUsername: v.optional(v.string()),
    cashAppUsername: v.optional(v.string()),
    // Social media full URLs
    twitterUrl: v.optional(v.string()),
    instagramUrl: v.optional(v.string()),
    tiktokUrl: v.optional(v.string()),
    youtubeUrl: v.optional(v.string()),
    facebookUrl: v.optional(v.string()),
    threadsUrl: v.optional(v.string()),
    // NEO-360 — Up for Trade and the for-sale stock are public by default, so
    // their switches say "private" and absent means public. Only `true` is
    // ever stored. Set by `publicProfile.setShelfVisibility`.
    tradePrivate: v.optional(v.literal(true)),
    forSalePrivate: v.optional(v.literal(true)),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_username", ["username"]),

  // Prize Pool - stores prizes for the wheel of fortune spin
  prizePool: defineTable({
    userId: v.string(), // Clerk user ID as string
    prizeName: v.string(),
    percentage: v.number(), // 0-100, represents the likelihood of winning this prize
    pokemonImageUrl: v.optional(v.string()), // URL to the Pokemon variant image stored in Google Cloud Storage
    sportsImageUrls: v.optional(v.array(v.string())), // Array of URLs to sports variant images stored in Google Cloud Storage
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // Placeholder-upload job ownership record (NEO-148). Written by
  // createPlaceholderUploadUrl (convex/adapters/placeholderUploads.ts)
  // immediately after minting the signed POST policy, so the row exists
  // before the client ever uploads a byte.
  //
  // Its entire purpose is to make the path confinement enforceable AFTER
  // mint time, not just at mint time: every downstream function (NEO-151/152)
  // must take `jobId` ONLY, look up this row, verify `row.userId ===
  // identity.subject`, and re-derive `objectPath` FROM THE ROW — never
  // from a client-supplied argument.
  //
  // =====================================================================
  // NO FUNCTION ANYWHERE MAY ACCEPT `objectPath` AS AN ARGUMENT.
  // Scope: ALL THREE placeholder tables (placeholderJobs,
  // placeholderImages, placeholderPairs) and every function that touches
  // them — convex/placeholderPipeline.ts, placeholderBatch.ts,
  // placeholderPairing.ts, adapters/preprocess.ts.
  // =====================================================================
  // Both `neonbinder-convex` and the preprocess runtime SA hold
  // bucket-wide `roles/storage.objectViewer` on the placeholder-uploads
  // bucket (see neonbinder_ioc/main.tf) — they can read ANY user's
  // object, not just the caller's own. `jobId` (opaque, unguessable,
  // looked up server-side) is the only thing that keeps that bucket-wide
  // read grant from becoming a cross-user read oracle. An `objectPath`
  // argument would let a caller ask to read/process any other user's path
  // directly, bypassing the ownership check entirely — it doesn't matter
  // how well the check is written if the path never goes through it.
  //
  // NEO-170 extended this table with the batch lifecycle the original comment
  // reserved for NEO-151 (progress counts, per-image status, failure states),
  // and added the two tables below it. The rule above did NOT relax when it
  // did; it widened, which is why its scope line names three tables. In
  // practice every function takes `jobId` as its only client-supplied handle,
  // looks up THIS row, checks `row.userId === identity.subject`, and passes
  // `jobId` + `userId` to the preprocess service — which re-derives the object
  // path on its own side. `placeholderImages` and `placeholderPairs` carry
  // `userId` too so an ownership check never has to hop through a join it
  // might forget to make.
  placeholderJobs: defineTable({
    jobId: v.string(), // server-generated (crypto.randomUUID()) in createPlaceholderUploadUrl / startPlaceholderStream
    userId: v.string(), // Clerk user ID as string — ownership check is row.userId === identity.subject
    // Where this job's bytes live. In "zip" mode that is the single uploaded
    // archive, placeholders/{userId}/{jobId}/input.zip. In "stream" mode there
    // is no archive — the browser POSTs one image at a time straight into
    // extracted/ — so the row records the job PREFIX,
    // placeholders/{userId}/{jobId}/, which is what both modes actually have in
    // common. Either way it is re-derived server-side and is never client input.
    objectPath: v.string(),
    createdAt: v.number(),
    // How images get into this job (NEO-170 streaming intake). Optional, and
    // ABSENT MEANS "zip" — every row written before streaming existed is a zip
    // job, so backfilling the field would be a migration that changes nothing.
    // Readers must treat `undefined` and `"zip"` as the same thing; the one
    // place that must not is `startPlaceholderBatch`, which refuses `"stream"`
    // explicitly (there is no archive for it to extract).
    mode: v.optional(v.union(v.literal("zip"), v.literal("stream"))),
    // Which client started this run — a DISPLAY hint for the admin page ("ran
    // from the scanner CLI" vs "from the web app"), nothing more. Absent means
    // unknown, which is every row that predates the field. It is NOT a security
    // boundary and is deliberately spoofable: the client passes it, the server
    // stores it verbatim, and no decision anywhere is gated on it — so there is
    // nothing to gain by faking it. Kept to the two known clients as a union so
    // the value is at least well-formed.
    source: v.optional(v.union(v.literal("scanner"), v.literal("web"))),
    // Lifecycle (NEO-170). "pending" is what `insertPlaceholderJob` writes at
    // mint time. "uploaded" is RESERVED — nothing writes it yet, because
    // confirming that the client actually finished its PUT is a NEO-152
    // concern; it is in the union so that adding the confirm step later is not
    // a schema migration. Until then a batch is startable straight from
    // "pending", and starting one before the upload has landed fails with
    // INPUT_NOT_FOUND from `/extract` — a clean terminal failure on a job the
    // user can simply start again, which is why startable-from-pending is
    // safe rather than merely convenient.
    //
    // The batch then runs "extracting" → "processing" → "pairing" →
    // "succeeded", or lands on "failed" from any of them. "failed" is
    // deliberately re-entrant: starting a batch from "failed" re-registers the
    // zip's entries over the existing image rows, KEEPING the ones that already
    // reached "done" (see registerExtractedImages) and sweeping the previous
    // attempt's pairs. That is what makes a restart cheap — it never re-pays
    // Vision/Anthropic for an image that already succeeded — and it is the
    // difference between a retryable upload and a dead one.
    // `cancelPlaceholderBatch` forces this same "failed" state, so a job wedged
    // mid-flight has a recovery lever: cancel, then start again.
    //
    // "collecting" is the stream-mode entry state and has no zip-mode
    // counterpart: the job is open, the scanner is still feeding it images, and
    // each confirmed image is enqueued as it arrives. It leaves that state ONLY
    // through `closePlaceholderStream` (explicitly, or via the idle-timeout
    // cron), landing in "processing" when work is still draining or going
    // straight to "pairing" when it is not. It is deliberately NOT startable:
    // there is no archive to extract, and Start on a stream job is a category
    // error rather than a retry.
    status: v.union(
      v.literal("pending"),
      v.literal("uploaded"),
      v.literal("collecting"),
      v.literal("extracting"),
      v.literal("processing"),
      v.literal("pairing"),
      v.literal("succeeded"),
      v.literal("failed"),
    ),
    // NEO-370 — how a stream job left "collecting": `"user"` when the
    // collector closed it (`closePlaceholderStream`, the intake screen's "Done
    // adding photos"), `"idle"` when the idle sweep closed an abandoned one.
    // Only an intake run whose stream the USER closed triggers a listing sync
    // when it settles (`intakeRuns.kickListingIfRunSettled`); an idle-closed
    // run waits for the 15-minute cron. Absent on zip jobs and on every row
    // closed before the field existed (read as "not closed by the user").
    streamClosedBy: v.optional(v.union(v.literal("user"), v.literal("idle"))),
    // Progress counters (NEO-170). All optional so pre-NEO-170 rows — and the
    // row `insertPlaceholderJob` writes at mint time — stay valid without a
    // migration. `processedImages + failedImages === totalImages` is the
    // batch-complete condition; see recordImageOutcomeImpl.
    totalImages: v.optional(v.number()), // accepted entries the extract step found
    processedImages: v.optional(v.number()),
    failedImages: v.optional(v.number()),
    rejectedEntries: v.optional(v.number()), // zip members extract declined (not images, too big, etc.)
    // NEO-446 — why, as a collector can act on it: counts that add up to
    // `rejectedEntries` and the first few file names (never one that failed
    // name validation). On the job, not in rows of their own, because a rejected
    // entry has no work to do and a row would join the counters, the prune and
    // the lanes. See convex/lib/extractRejections.ts.
    rejected: v.optional(rejectedSummaryValidator),
    startedAt: v.optional(v.number()), // when the batch was started, not when the job was created
    finishedAt: v.optional(v.number()),
    // Terminal failure detail. `errorCode` is the low-cardinality tag to group
    // and alert on (e.g. "ZIP_REJECTED", "TOO_MANY_IMAGE_FAILURES");
    // `errorDetail` is free text for a human reading one specific job.
    errorCode: v.optional(v.string()),
    errorDetail: v.optional(v.string()),
    // ---- stream mode only (NEO-170) ----
    // Next entry index `createPlaceholderImageUploadUrl` will hand out. The
    // transactional allocation counter: read, bounds-checked against
    // PLACEHOLDER_MAX_ENTRY_INDEX, and incremented inside one mutation, which
    // is what makes two concurrent upload-URL requests get 3 and 4 rather than
    // both getting 3 and writing over each other's object. Zip mode never sets
    // it — there the indexes come from `/extract`.
    nextEntryIndex: v.optional(v.number()),
    // Last time this job saw the user do anything: an upload-URL allocation, a
    // confirm, or an image completing. The idle sweep (crons.ts, every 10
    // minutes) closes any "collecting" job whose last activity is older than
    // PLACEHOLDER_STREAM_IDLE_MS, so a scanner session abandoned mid-batch
    // still reaches a terminal state instead of holding one of the user's two
    // active-job slots forever.
    lastActivityAt: v.optional(v.number()),
    // How many times pairing fell back to the identity resolver — as measured by
    // the FINAL pairing run, over the complete batch.
    //
    // PURE DIAGNOSTICS — not a spend figure, and NOT expected to be zero.
    //
    // This comment used to say "the number that matters is ZERO", on the
    // reasoning that the adjacency pre-pass should pair an in-order scan without
    // consulting identity once. That was true while pairing lived in preprocess
    // and `resolveIdentity` was a Haiku call. NEO-170 ended both halves of it:
    // identity is now produced by /process-entry and sits on this row, so
    // `resolveIdentity` is an in-memory Map lookup costing nothing, and pairing
    // is identity-first for EVERY card — the adjacency pre-pass matched on
    // side-disagreement alone, produced real mispairs, and was removed in
    // NEO-327 (see `computePairingDiff` in placeholderPairing.ts).
    //
    // So one call per done image is the healthy reading, not a regression: the
    // release E2E asserts `resolver calls: 6` for a six-image batch, precisely
    // to prove identity-first pairing ran over all of them. What this number is
    // still good for is noticing that pairing ran at all, and over how much.
    //
    // ONLY the final run records it, and that is load-bearing rather than an
    // optimisation. Incremental pairing recomputes the whole batch after every
    // completion, and a run over a partial batch that ends on an odd prefix
    // ALWAYS has one trailing image with no partner yet — which goes to the pool
    // and costs a resolver call. Summing across runs would therefore report
    // roughly one per odd-length intermediate pass even for a perfectly ordered
    // scan, so the total would track how the completions happened to interleave
    // rather than anything about the batch, and "assert 0" would be unusable.
    // The final run sees every row, so its count is the honest answer for the
    // batch as a whole — and an image that genuinely needs the pool still needs
    // it there.
    //
    // Absent means 0, and nothing writes it on the healthy path. Reset with the
    // other counters on restart.
    resolverCalls: v.optional(v.number()),
    // Debounce latch for incremental pairing. Set when a completion schedules a
    // pairing run, cleared by that run before it reads any rows — so a
    // completion landing mid-run re-schedules and the result converges, while a
    // burst of completions between runs costs one run rather than one each.
    // Not a lock: it bounds how many runs are QUEUED, and the pairing writes are
    // an idempotent diff precisely because it does not bound how many overlap.
    pairingScheduled: v.optional(v.boolean()),
    // When the HEAVY preprocess service's warm-gate first fired for this batch
    // (NEO-175). Set by `settleImageOutcome` the first time a fast completion
    // escalates an image, alongside scheduling the heavy warm-up fan-out (which
    // enqueues one warm-up per heavy instance on the heavy workpool, NEO-299).
    // Its ONLY job is to make that fan-out fire exactly once per batch — every
    // later escalation reads it set and skips it. (The fan-out is also deduped
    // deployment-wide — see `preprocessWarmupState` — so even the first
    // escalation's round is skipped when another batch or a page mount warmed
    // the fleet inside the window.) Absent means this batch has never needed the
    // heavy service. Reset with the other counters on restart.
    heavyWarmStartedAt: v.optional(v.number()),
  })
    .index("by_job", ["jobId"])
    .index("by_user", ["userId"])
    // Feeds the idle-stream sweep, and nothing else. The equality on `status`
    // keeps the scan inside the "collecting" jobs of the whole deployment
    // (there are never many — a job stops collecting within minutes), and the
    // range on `lastActivityAt` narrows it to the idle ones, so the cron reads
    // the rows it is about to close and no others. Without it the sweep would
    // be a full scan of every placeholder job ever created, ten minutes apart,
    // forever.
    .index("by_status_and_activity", ["status", "lastActivityAt"]),

  // One row per image the extract step accepted out of a placeholder upload
  // (NEO-170). This is the unit of work the preprocess workpool operates on:
  // one row ⇄ one `/process-entry` call ⇄ one work item.
  //
  // `entryIndex` is the entry index WITHIN the zip, assigned by the preprocess
  // service's extract step, and it is the only handle passed back to
  // `/process-entry`. It is not a path and cannot be pointed at another user's
  // upload — see the placeholderJobs comment above. (`index` would have been
  // the obvious name; it is spelled `entryIndex` because "index" next to
  // `.index(...)` in this file reads as the database concept, and because
  // `entry_index` is what crosses the wire to the service.)
  //
  // `workId` is the workpool's opaque handle, stored so cancelPlaceholderBatch
  // can cancel in-flight work. It is `v.string()` rather than a branded type
  // because the brand (`WorkId`) is a TypeScript-only phantom; the value on the
  // wire is a string.
  placeholderImages: defineTable({
    jobId: v.string(),
    userId: v.string(), // denormalized from placeholderJobs so ownership needs no join
    entryIndex: v.number(), // entry index within the zip (assigned by extract) or the stream (allocated by placeholderJobs.nextEntryIndex)
    originalName: v.string(), // the zip member's / uploaded file's name — shown under each side in review and logged with every pairing decision
    // "awaiting_upload" is the stream-mode entry state: the row and its object
    // key exist and a signed POST policy has been handed out, but the browser
    // has not yet told us the bytes landed. Such a row is NOT counted in
    // `totalImages` and is NEVER enqueued — `confirmPlaceholderImageUpload` is
    // what moves it to "queued" and does both. Closing or canceling the job
    // deletes whatever is still in this state, which is what keeps an allocation
    // whose upload was abandoned from wedging the batch-complete condition.
    status: v.union(
      v.literal("awaiting_upload"),
      v.literal("queued"),
      v.literal("processing"),
      v.literal("done"),
      v.literal("failed"),
    ),
    workId: v.optional(v.string()), // workpool handle, set once the row is enqueued
    // Identity + orientation, populated from the /process-entry response.
    // `players` is the canonical list (many for leaders/combo cards). There is
    // deliberately no `player` column: the service derives its `player` field
    // as `players[0]`, so a stored copy could never legitimately differ from
    // `players[0]` and could only ever go stale. Callers that want the single
    // headline name read `players[0]` themselves.
    players: v.optional(v.array(v.string())),
    team: v.optional(v.string()),
    cardNumber: v.optional(v.string()),
    // "front" | "back" as classified; string, not a union, because the service
    // owns the vocabulary. Absent when the classifier was unsure (it answers
    // `side: null` rather than guess, NEO-327). A LABEL, not a verdict: pairing
    // decides which image of a pair is the front only once the pair is formed,
    // text count first, so a wrong label here does not by itself mis-orient a
    // pair. See `sideByUser` for the one case a label does win outright.
    side: v.optional(v.string()),
    // True when a USER set `side` (`updatePlaceholderImageIdentity`), as
    // opposed to the classifier (NEO-327). A user-set side outranks every
    // automatic orientation rule — text count included — because it is the one
    // label a person checked against the card. Absent means the classifier's
    // label (or none). Cleared with the rest of the per-image state when a
    // restart re-queues a non-done row, since the label it vouched for goes too.
    sideByUser: v.optional(v.boolean()),
    rotationDegrees: v.optional(v.number()), // CCW rotation applied before classification
    orientConfidence: v.optional(v.number()),
    textCount: v.optional(v.number()), // Vision word count — the free signal pairing orients a pair on (the clearly wordier image is the back, NEO-327)
    croppedSource: v.optional(v.string()), // which stage of the crop cascade won
    dhash: v.optional(v.string()), // 16-char lowercase hex perceptual hash, consumed by pairing
    // Set true when the FAST preprocess service declined this image
    // (`needs_escalation: true`) and it was re-routed to the HEAVY service
    // (NEO-175). While `escalated === true && status === "processing"` the image
    // is heavy-processing: its `workId` (if any) is a HEAVY-pool handle, so
    // cancel must target the heavy pool for it, and the batch-level cold-start
    // notice scopes to exactly these rows. Absent/false = fast tier (the common
    // case). It stays set after the heavy result lands (a done/failed escalated
    // row keeps the flag), which is what lets the notice clear once the heavy
    // service has produced its first result. Reset with the other per-image
    // fields when a restart re-queues a non-done row.
    escalated: v.optional(v.boolean()),
    // File extension of the PROCESSED output object ("jpg" | "png" | "webp"),
    // memoised the first time a download URL is minted for this image.
    //
    // Not a copy of anything: the service does not report which extension it
    // wrote (`ProcessEntryResponse` has no such field, and the output's format
    // is whatever the CROPPED image sniffed as, not necessarily the input's), so
    // `createPlaceholderImageDownloadUrl` finds the object by trying the known
    // extensions in the service's own order and records the answer here. Absent
    // means "not looked up yet", never "no output" — the row's `status` is what
    // says whether an output exists.
    //
    // A cache, so it must stay derivable: deleting it costs one extra probe, not
    // correctness. If the service ever starts reporting the output type, this is
    // the column to populate at completion time instead.
    outputExtension: v.optional(v.string()),
    errorCode: v.optional(v.string()),
    errorDetail: v.optional(v.string()),
    // Set by the pairing pass, not by processing. Absent means pairing has not
    // run for this row yet — distinct from "unmatched", which means it ran and
    // found nothing.
    pairStatus: v.optional(v.union(v.literal("paired"), v.literal("unmatched"))),
    // Entry indexes this image must never be AUTO-paired with again, because
    // the user explicitly split them (NEO-152).
    //
    // A manual PAIR was always durable — the row carries mechanism "manual" and
    // the matcher is told to leave it alone. A manual UNPAIR left no trace at
    // all, so on a still-running batch the very next incremental pass was free
    // to re-form the pair the user had just rejected. That made correcting a
    // live batch impossible and forced review to wait for the batch to finish,
    // which does not survive contact with a set upload of several hundred
    // cards: nobody waits.
    //
    // Scoped to the PAIRING, not the image: splitting A from B says "these two
    // are not partners", and leaves A free to pair with its real partner. A
    // flag on the image would have said "never pair A again", which is a much
    // bigger claim than the user made.
    //
    // Absent means no rejections. Cleared for a specific partner if the user
    // later pairs them by hand after all.
    unpairedFrom: v.optional(v.array(v.number())),
    // Stage timestamps (NEO-315), epoch ms, for measuring where an image's time
    // goes: queued → (escalated →) settled. Each is written by the MUTATION that
    // already moves the row through that stage, never by a worker action:
    //   - `queuedAt`    — the row becomes "queued" (stream upload confirmed, or
    //                     zip registration);
    //   - `escalatedAt` — settle routes a fast decline to the heavy pool;
    //   - `settledAt`   — settle marks the row done or failed.
    // Diagnostics only: nothing branches on them and no index reads them. Absent
    // on rows from before NEO-315. A restart that re-queues a row restamps
    // `queuedAt` and clears the other two with the rest of its per-image state.
    queuedAt: v.optional(v.number()),
    escalatedAt: v.optional(v.number()),
    settledAt: v.optional(v.number()),
    // NEO-411: when the heavy worker first started on this escalated row, epoch
    // ms. Stamped once, by `noteHeavyStart`, which also schedules the photo's
    // deadline (`HEAVY_PHOTO_DEADLINE_MS`): a heavy photo with no answer by then
    // is marked failed (errorCode "PHOTO_TIMED_OUT") instead of staying in
    // "Working on your photos." for the length of the retry ladder. Counted from
    // the start of work, not from escalation, so a photo waiting its turn behind
    // other photos in a large batch is not failed for the queue. Cleared with
    // the rest of the per-image state on a restart or a retry.
    heavyStartedAt: v.optional(v.number()),
    // NEO-411: how many times the collector has pressed Try again on this photo
    // (`retryPlaceholderImage`). Capped at PLACEHOLDER_MAX_IMAGE_RETRIES so one
    // photo cannot be sent to the paid services without end.
    retries: v.optional(v.number()),
    // NEO-446: the collector set this loose photo aside on an intake run
    // (`setIntakePhotoAside`), usually a side whose partner the zip turned away.
    // Pairing never picks it up (`computePairingDiff`, and a re-check inside
    // `applyPairDiffImpl`) and it leaves the Pairing lane. Status and the job's
    // counters stay as they were, so it never changes how a job is judged. Only
    // ever on a done or failed row: a restart that re-reads the photo clears it
    // and one that keeps a done row keeps it, like the row's other user decisions.
    setAside: v.optional(v.boolean()),
    // NEO-481: the collector's current hand edit (turns + crop) and the
    // write-once output version it rendered to. Absent = the pipeline's own
    // output is current. Cleared (with `autoCrop`) when a restart or Try
    // again re-reads the photo; `edits` is never reset.
    edit: v.optional(storedPhotoEditValidator),
    // NEO-481: the box the winning crop stage cut, in the EXIF-uprighted
    // original's pixels (`crop_box` from /process-entry). Built field by
    // field in adapters/preprocess.ts so a malformed box is dropped, never
    // refused at settle.
    autoCrop: v.optional(photoEditCropValidator),
    // NEO-481: scan-form renders reserved on this scan — the version
    // allocator and the paid-call cap (PLACEHOLDER_MAX_IMAGE_EDITS). Absent = 0.
    edits: v.optional(v.number()),
    // NEO-481: an edit accepted and rendering in the background, or one whose
    // render failed (with the reason, for Try again). Cleared at commit.
    pendingEdit: v.optional(pendingPhotoEditValidator),
  })
    // The ONLY index this table needs. It answers both "every image of this
    // job" (prefix `jobId` alone) and "this job's images in filename order", so a
    // separate `by_job` on `["jobId"]` would be a strict prefix of this one —
    // a second copy of the same index, paid for on every write, that Convex
    // would never choose over this one for anything. Ordered iteration is a
    // hot path rather than a convenience: pairing's adjacency pre-pass assumes
    // a sheet's front and back are neighbours in the zip.
    .index("by_job_and_index", ["jobId", "entryIndex"]),

  // Front/back pairs produced by the pairing pass (NEO-170), one row per
  // matched pair. Unmatched images are NOT recorded here — they are marked
  // `pairStatus: "unmatched"` on placeholderImages instead, so "every image is
  // accounted for" is a property of one table rather than a set difference.
  //
  // `confidence` and `mechanism` are kept separate on purpose: `mechanism`
  // says HOW the pair was found (the free zip-adjacency pre-pass, or the paid
  // identity-resolver pool pass) and `confidence` says how strong the evidence
  // was. They vary independently — an adjacency match can be side-only, and a
  // pool match can be exact — and the pair of them is what tells us whether
  // the adjacency pre-pass is earning its keep.
  placeholderPairs: defineTable({
    jobId: v.string(),
    // Denormalized from placeholderJobs. Defense in depth for a future
    // per-user sweep (delete/export everything belonging to one user without
    // joining through the jobs table) — it is NOT what ownership checks read
    // today: every read path here resolves the job row from `jobId` and
    // compares THAT row's `userId`, because the job row is the record the
    // whole path-confinement design is anchored on.
    userId: v.string(),
    frontIndex: v.number(), // placeholderImages.entryIndex of the front
    backIndex: v.number(), // placeholderImages.entryIndex of the back
    player: v.optional(v.string()),
    team: v.optional(v.string()),
    cardNumber: v.optional(v.string()),
    confidence: v.union(
      v.literal("exact"),
      v.literal("fuzzy"),
      v.literal("side-only"),
    ),
    // How the pair was made. "adjacency" / "pool" are the automatic mechanisms.
    // "manual" (NEO-152) is a pair a USER forced — for a card whose identity the
    // model misread or could not read — and it is STICKY: the automatic pairing
    // pass excludes manually-paired images from its input and never touches
    // manual pair rows in its diff. That stickiness is the whole reason a manual
    // pair needs its own mechanism value rather than being an ordinary pair the
    // next auto-run would recompute away. See `runPairing` and
    // `manuallyPairPlaceholderImages`.
    mechanism: v.union(v.literal("adjacency"), v.literal("pool"), v.literal("manual")),
    score: v.number(),
    // Which rule decided that `frontIndex` is the front (NEO-327). Pairing forms
    // a pair on identity first and only then orients it, so this records the
    // second decision the way `mechanism` / `confidence` record the first:
    //   - "user"  a person set it — a manual pair or swap, or a side the user
    //             set on one of the images (`placeholderImages.sideByUser`);
    //   - "text"  the image with clearly more Vision text is the back;
    //   - "label" the text counts were too close to call and the classifier's
    //             side labels broke the tie.
    // Entry order never decides a side, so there is no value for it. Absent on
    // rows from before NEO-327. Diagnostics and the pairing decision log read
    // it; the public `listPlaceholderPairs` shape deliberately does not carry it
    // (the scanner CLI reads that shape). No index: nothing queries by it.
    orientedBy: v.optional(
      v.union(v.literal("text"), v.literal("label"), v.literal("user")),
    ),
    // No `createdAt` column: `_creationTime` already records when the pair was
    // first found, and a hand-maintained copy could only ever drift from it.
    //
    // These rows ARE patched now — incremental pairing (NEO-170) re-runs after
    // image completions and revises a pair whose merged identity, confidence,
    // mechanism or score changed once a later image arrived, rather than
    // deleting and re-inserting it. That is deliberate and load-bearing: the
    // client subscribes to this table, and a delete+insert of an unchanged-
    // looking pair is a visible flicker. The identity of a pair row is
    // (jobId, frontIndex, backIndex); everything else on it is revisable until
    // the job reaches a terminal status.
  }).index("by_job", ["jobId"]),

  // NEO-379 — an intake run: one placeholder job (the photos) filed into one
  // home (a binder or a box). A thin row over the placeholder pipeline, which
  // stays the record of the images and pairs; this holds only what intake
  // adds: where the cards go, the variant they are matched in, the batch
  // defaults. Its `_id` is the `?run=` handle; every function checks
  // `userId === identity.subject` on it.
  //
  // NEO-452: every new run starts with a `variantId` (`createIntakeRun` refuses
  // without one). It stays optional for runs from before that, whose collector
  // skipped the set pick; every pair of such a run is "noVariant" until a variant
  // is picked or pinned. `variantPinned` marks one chosen mid-run ("these are all
  // from <set>") rather than up front.
  //
  // NEO-939: a wide run has a `scope` instead of a `variantId`, never both. A
  // run with neither is the pre-NEO-452 kind above.
  intakeRuns: defineTable({
    userId: v.string(),
    jobId: v.string(),
    homeId: v.id("collectionContainers"),
    variantId: v.optional(v.id("selectorOptions")),
    variantPinned: v.optional(v.boolean()),
    scope: v.optional(intakeScopeValidator),
    // NEO-939: the run's pick has been moved off a wide `scope`, so on one
    // checklist its rows may still carry a wide check's notes.
    wasWide: v.optional(v.boolean()),
    defaults: v.optional(intakeDefaultsValidator),
    // Debounce latch for `syncIntakeMatches`, the same shape as
    // `placeholderJobs.pairingScheduled`: set when a sync is queued, cleared
    // by that sync before it reads anything, so a burst of pair changes costs
    // one sync and a change landing mid-sync queues another.
    matchScheduled: v.optional(v.boolean()),
    createdAt: v.number(),
    // Recent runs are listed newest activity first.
    lastActivityAt: v.number(),
    // NEO-386: the short code the screen shows so the scanner script can join
    // this run. Minted on first ask; unique among the owner's runs only, since
    // a join looks it up under the caller's own user id.
    scannerCode: v.optional(v.string()),
  })
    .index("by_job", ["jobId"])
    .index("by_user_and_activity", ["userId", "lastActivityAt"])
    .index("by_user_and_scanner_code", ["userId", "scannerCode"]),

  // NEO-379 — the matcher's answer for one placeholder pair of an intake run.
  // One row per pair, keyed on the pair's `_id` (a swap patches the pair in
  // place, so the id outlives it). `readKey` is the input the answer was
  // computed from (indexes, read identity; NEO-795: not the run's set); a sync
  // re-matches a row whose pair now reads differently, unless the collector
  // picked the card (`byUser`), which nothing automatic overwrites. A set change
  // clears the key of the rows to match again (`setIntakeRunVariant`). A pair that is gone takes
  // its row with it.
  intakeMatches: defineTable({
    runId: v.id("intakeRuns"),
    userId: v.string(),
    pairId: v.id("placeholderPairs"),
    frontIndex: v.number(),
    backIndex: v.number(),
    readKey: v.string(),
    cardId: v.optional(v.id("cardChecklist")),
    confidence: v.number(),
    band: intakeBandValidator,
    reason: intakeReasonValidator,
    candidates: v.array(v.id("cardChecklist")),
    variations: v.array(v.id("cardChecklist")),
    byUser: v.optional(v.boolean()),
    // NEO-1073: no longer read or written (open scans of one card are grouped
    // when listed, `intakeTiles`). Optional so rows from before still validate.
    repeatOfPairId: v.optional(v.id("placeholderPairs")),
    // NEO-382 — the collector's answers on the intake screen: "Different
    // Cards" (NEO-1073: on every scan of the tile it was pressed on, so each
    // saves on its own line; on a numbered card or a raw 1 of 1 it answers
    // "Second copy"; cleared when the row's card changes or it is brought
    // back), a pair set aside ("Reject card"), and the save: the line
    // the copies went on, how many were added, and when. A saved or set-aside
    // row is never re-matched. NEO-1073: of the scans saved together only the
    // lead has `savedCopyId`; the others have `savedAt` and `savedQuantity` 0,
    // as do all the scans of a save that raised an earlier row's line.
    repeatIsSecondCopy: v.optional(v.boolean()),
    setAside: v.optional(v.boolean()),
    savedCopyId: v.optional(v.id("collectionCopies")),
    savedQuantity: v.optional(v.number()),
    savedAt: v.optional(v.number()),
    // NEO-925 — the binder the card was filed in when that is not the run's
    // home (a "Fits" tap on a smart binder). Where it went, like
    // `savedCopyId`; absent = the run's home.
    savedHomeId: v.optional(v.id("collectionContainers")),
    // NEO-974 — a "Fits" save of more than one copy is two lines: one copy in
    // that binder (`savedCopyId`, `savedQuantity`, `savedHomeId` above) and the
    // rest in the run's home. These are the run home's line: the copy, how many
    // went on it, the home it was then, and its own `photoSidesAttached`.
    // Absent on every other save.
    savedRestCopyId: v.optional(v.id("collectionCopies")),
    savedRestQuantity: v.optional(v.number()),
    savedRestHomeId: v.optional(v.id("collectionContainers")),
    savedRestPhotoSides: v.optional(v.array(v.union(v.literal("front"), v.literal("back")))),
    // NEO-1102 — how many price stickers this run has printed for the copies
    // on `savedCopyId`'s line, and on `savedRestCopyId`'s. A count, so copies
    // a later scan adds to the line are still to print (saved minus printed).
    // Only ever raised, by `recordIntakeStickerPrint`. Absent = none.
    savedPrintedQuantity: v.optional(v.number()),
    savedRestPrintedQuantity: v.optional(v.number()),
    // NEO-427 — the pair's scans going onto the saved line
    // (`intakePhotos.attachIntakePhotos`). "pending" from the save until the
    // attach reports, and it holds the run's listing kick; a row saved before
    // this shipped has neither field and holds nothing. `photoFailure` says
    // why a "failed" attach failed: "scanGone" (the scan aged out of the
    // upload bucket) or "unusable" (no photo can be made of it), where Try
    // again can't help, or "error", where it might. `photoAttempt` counts the
    // save and each Try again, and a stale timeout does nothing by it.
    // `photoSidesAttached` is the sides a scan has landed on, so Try again never
    // brings back a photo the collector has since removed.
    photos: v.optional(intakePhotosValidator),
    photoFailure: v.optional(intakePhotoFailureValidator),
    photoAttempt: v.optional(v.number()),
    photoSidesAttached: v.optional(v.array(v.union(v.literal("front"), v.literal("back")))),
    // NEO-481 — this tile's own price (box runs), overriding the run's
    // default at save. Absent = the run's default. Set by
    // `setIntakeMatchPrice`; cleared when the row's card changes. Only ever
    // this card's `minPriceCents`, never a common price.
    minPriceCents: v.optional(v.number()),
    // NEO-939 — the serial number the save puts on the copy: filled from the
    // read, then the collector's to edit. "" = they cleared it, so a later
    // read leaves it alone.
    serialNumber: v.optional(v.string()),
    // NEO-939 — the pair's read (every run) and version check (wide runs).
    // `checkAttempt` counts the tries, caps them per card, and makes a late
    // result from an earlier try do nothing. What the check read and weighed
    // is on `intakePairChecks`: this row is re-read by every screen and settle
    // check on each change to the run, so only what a tile shows goes here.
    checkState: v.optional(intakeCheckStateValidator),
    checkAttempt: v.optional(v.number()),
    // Wide runs only. `cardId` is the card in the version chosen, or the best
    // guess on a Check this. `band` and `reason` are still written, with the
    // nearest of their own values.
    versionBand: v.optional(intakeVersionBandValidator),
    versionReason: v.optional(intakeVersionReasonValidator),
    // Absent when neither a rule nor a model settled it.
    decidedBy: v.optional(intakeDecidedByValidator),
    // Check this pairs of the run with the same set and version list share it,
    // and are asked about once. A short digest, never the ids.
    groupKey: v.optional(v.string()),
    // The collector tapped "Look in all <sport>" on this pair: where it looks
    // instead of the run's `scope`.
    scope: v.optional(intakeScopeValidator),
  })
    .index("by_run", ["runId"])
    // NEO-1073 — the rows of one card, for its tile and the line a save
    // raises; and (NEO-939) the rows of one group question.
    .index("by_run_and_card", ["runId", "cardId"])
    .index("by_run_and_group", ["runId", "groupKey"])
    .index("by_pair", ["pairId"])
    // A line whose scans are still due stays out of the fold (`lineAwaitingScans`).
    .index("by_saved_copy", ["savedCopyId"])
    // NEO-974 — the same, for a split save's run-home line.
    .index("by_saved_rest_copy", ["savedRestCopyId"]),

  /**
   * ── NEO-939: what an intake pair's check read and weighed ──────────────────
   *
   * At most one row per `intakeMatches` row, written by its check and deleted
   * with it. Apart from the match row because it is many times its size (a
   * card can have over 100 versions) and only the check, the version picker,
   * the group question and a saved copy's reference (`border`) need it.
   * Working notes for one scan, never card data.
   */
  intakePairChecks: defineTable({
    matchId: v.id("intakeMatches"),
    read: v.optional(intakePairReadValidator),
    // The front's 12 border numbers exactly as preprocess returned them (L, A,
    // B of the left, right, top and bottom strips). Never recomputed here.
    border: v.optional(v.array(v.number())),
    // The cards the pair could be, in the versions still possible of the one
    // leading set. A card's version is its own row, so it is not repeated here.
    versions: v.optional(v.array(v.id("cardChecklist"))),
    // The sets that lead together, on a tie: listed, never picked between.
    tiedSetIds: v.optional(v.array(v.id("selectorOptions"))),
    // The deciding model's own 0-100 and its second choice of version; absent
    // when no model decided.
    sure: v.optional(v.number()),
    runnerUpChecklistId: v.optional(v.id("selectorOptions")),
  }).index("by_match", ["matchId"]),

  /**
   * ── NEO-939: a player's cards by number ───────────────────────────────────
   *
   * How a wide intake run finds a scanned card: "this player's cards whose
   * number is 27". `cardPlayerLinks` answers only "this player's cards", so
   * every one of a star's thousands of cards would have to be read to compare
   * numbers. One row per (card, player); a card with no linked player has none
   * (the find falls back to text search).
   *
   * DERIVED, never authored: rebuilt from the card's `playerIds`, `cardNumber`
   * and row, and if the two disagree the card wins. It has one writer,
   * convex/cardMatchKeys.ts, called when a card is created or deleted, its
   * players or number change, or it moves to another row
   * (`setShapeMove.moveCards`, the only re-pointer). Rows from before this
   * table are filled by that module's armed backfill. A card number is never
   * unique, so a reader takes every row and ranks them; it never takes the
   * first.
   *
   * The three number fields come from the functions the find normalises a
   * read number with (`convex/lib/intakeFind.ts`):
   *   - `numberKey`: the whole number, letters and digits only ("BCP-121" is
   *     "BCP121");
   *   - `numberTail`: the part after the last "-" or space ("121");
   *   - `numberPrefix`: what is before it ("BCP"), "" when there is none.
   */
  cardMatchKeys: defineTable({
    cardId: v.id("cardChecklist"),
    playerId: v.id("players"),
    numberKey: v.string(),
    numberTail: v.string(),
    numberPrefix: v.string(),
    // The card's row, its set and its sport, so a pick filters hits without
    // reading a card. A year or brand pick reads each hit's set row once.
    checklistId: v.id("selectorOptions"),
    setId: v.id("selectorOptions"),
    sportId: v.id("selectorOptions"),
  })
    // The find's two lookups. The exact one cannot be served by the tail:
    // "BCP121" read off a card must find "BCP-121". Both take player + number
    // for a pick above a set, and `setId` too for a pick at or below one.
    .index("by_player_and_number", ["playerId", "numberKey", "setId"])
    .index("by_player_and_tail", ["playerId", "numberTail", "setId"])
    // The writer's diff, the card delete and the verify walk.
    .index("by_card", ["cardId"]),

  /**
   * ── NEO-976: stock photos that show what a version looks like ─────────────
   *
   * One row per card with a live front stock photo: the version check may
   * compare a scan against it as an example of `checklistId`.
   *
   * DERIVED, never authored: rebuilt from the card and its live front in
   * `catalogCardPhotos` by its one writer, `stockReferences.syncStockReference`,
   * and if they disagree the card and the photo win. A reader uses a row only
   * while the card is still on `checklistId` and `photoId` is its live front.
   */
  stockReferences: defineTable({
    checklistId: v.id("selectorOptions"),
    cardId: v.id("cardChecklist"),
    photoId: v.id("catalogCardPhotos"),
    rank: stockReferenceRankValidator,
    // The photo's 12 border numbers, as on `intakePairChecks`. Only for a Base's
    // sample of `MAX_BASE_BORDER_SAMPLE` photos that may give them
    // (`stockReferences.topUpBaseSample`).
    border: v.optional(v.array(v.number())),
    // When its measurement was queued: still coming for `BORDER_IN_FLIGHT_MS`,
    // and left behind by one that failed. Cleared when the numbers are saved.
    borderQueuedAt: v.optional(v.number()),
    // On one row of a Base: when a booked turn of it runs.
    borderNextTurnAt: v.optional(v.number()),
    // That turn only checks on measurements in flight, and holds back no other.
    borderFollowUp: v.optional(v.boolean()),
  })
    // A version's best example (eq checklist, order desc: highest rank first,
    // then newest) and the rows a Base samples from.
    .index("by_checklist", ["checklistId", "rank"])
    // A Base's sample (eq checklist, border set), however many other rows it has.
    .index("by_checklist_and_border", ["checklistId", "border"])
    // Its measurements still coming.
    .index("by_checklist_and_queued", ["checklistId", "borderQueuedAt"])
    // Its booked turns.
    .index("by_checklist_and_next_turn", ["checklistId", "borderNextTurnAt"])
    // The one row of a card: the writer.
    .index("by_card", ["cardId"]),

  /**
   * NEO-939 — the checklists an admin has stopped NB using reference scans of.
   * A row means stopped; turning it back on deletes the row. The references
   * themselves stay, unread. `stoppedBy` is the admin's Clerk id.
   */
  matchReferenceStops: defineTable({
    checklistId: v.id("selectorOptions"),
    stoppedBy: v.string(),
    stoppedAt: v.number(),
  }).index("by_checklist", ["checklistId"]),

  // Deployment-wide preprocess warm-up state (NEO-299). One row per fixed
  // `key`; today the only key is "heavyWarmup", read and written solely by
  // `enqueueHeavyWarmups` (convex/placeholderHeavyPool.ts).
  //
  // Why it exists: every heavy warm-up fan-out puts HEAVY_MAX_PARALLELISM items
  // on the SHARED heavy workpool, ahead of every user's escalations, and the
  // public `warmPreprocess` action can be called by any signed-in user as often
  // as they like. Without a deployment-wide window a caller looping it would
  // grow that queue without bound, and queued escalations do not heartbeat, so
  // the wedged-batch watchdog would eventually fail other users' batches. The
  // row records when the last fan-out was enqueued; a fan-out inside
  // HEAVY_WARMUP_WINDOW_MS of it is skipped. Reading and patching the one row
  // in the same mutation makes the window race-free under Convex's OCC.
  //
  // Its own table rather than a field on an existing one: no existing table is
  // deployment-wide state (every other table is per user, per job or per
  // taxonomy row), and bolting a singleton onto one would put a row with a
  // different shape and meaning among its real rows. Holds no user data.
  preprocessWarmupState: defineTable({
    key: v.string(),
    heavyWarmEnqueuedAt: v.number(),
  }).index("by_key", ["key"]),

  /**
   * NEO-407 — the latency probe's one write target. `latencyProbe.pingWrite`
   * patches a single row (insert on first use) so the probe can tell a stalled
   * WRITE path (commits queued behind something else) from a stalled read
   * path. One row in practice (two racing first calls could insert two;
   * harmless, nothing reads it); never written in production (the probe's
   * functions fail closed where TESTING_RESET_SECRET is unset). No reader.
   */
  latencyProbeBeats: defineTable({
    at: v.number(),
  }),

  /**
   * NEO-475 — BuySportsCards call telemetry, one row per action invocation
   * (or seller session) that called BSC: the `bsc_call_summary` log line plus
   * up to five failure samples. Written only through
   * `ctx.scheduler.runAfter(0, internal.bscCallStats.record, …)`, never on the
   * call's hot path. Insert-only; rows are kept forever (Jason, 2026-11-09,
   * decision D3: no prune cron). Deployment-wide operational data, no user
   * data and no NB catalog data: nothing user-facing reads it, nothing
   * subscribes to it, and the only reader is the paginated internal
   * `bscCallStats.exportRange`. Holds no marketplace linkage, so it sits
   * outside the product invariant entirely.
   */
  bscCallSummaries: defineTable(bscCallSummaryFields)
    // exportRange's `startedAt` window, oldest first, paged.
    .index("by_startedAt", ["startedAt"]),

  /**
   * PR 451 (NEO-487) — "Waiting on BuySportsCards…": how long one BSC call
   * recorder (one adapter invocation) has been waiting on BSC, for one run the
   * client is watching.
   *
   * ONE ROW PER RECORDER, inserted on the recorder's first wait edge
   * (`marketplaceWaits.open`) and then patched by `_id` on every later edge
   * (`marketplaceWaits.edge`), so two adapter invocations of one run never
   * write the same document; the public reader (`marketplaceWaits.forRun`)
   * sums them. Never a shared counter: a counter leaks when an action dies
   * between its increment and decrement, a row with a stale `waitingSince`
   * just expires.
   *
   * `runKey` is minted by the CLIENT for one fetch / build / probe (≤ 64,
   * `[A-Za-z0-9_-]`), and `ownerId` is the caller's identity subject, taken
   * from the action's auth, never from an argument. The table holds no
   * `selectorOptions` id, so it stays out of the wipe graph and the
   * reference seed. Each row deletes itself an hour after insert
   * (`marketplaceWaits.expire`, scheduled by the inserting mutation).
   *
   * No marketplace value is stored: only times.
   */
  marketplaceWaits: defineTable({
    ownerId: v.string(),
    runKey: v.string(),
    platform: v.literal("bsc"),
    /** Set while the recorder has a BSC call outstanding; absent between waits. */
    waitingSince: v.optional(v.number()),
    /** Closed waiting time so far, in ms (the open interval is not included). */
    accumulatedMs: v.number(),
    updatedAt: v.number(),
  }).index("by_owner_and_run", ["ownerId", "runKey"]),

  /**
   * NEO-552 — the BSC call gate: the breaker and token bucket
   * every BuySportsCards call passes through (`bscFetch`, `bscCallGate.ts`;
   * policy in `lib/bscCallGatePolicy.ts`). It replaced the PR 451 per-endpoint
   * 429 cooldown table, whose definition is gone.
   *
   * One row per rate-limit domain (platform + scope): `deployment` for real
   * BSC, `ns:<namespace>` per test user on the fake. No ids, no user data:
   * counters and times.
   * NEO-628: `scope` is the gate KEY (`lib/bscGateKey.ts`): `"deployment"`
   * (the only one against real BSC), or `ns:<fake namespace>` against the
   * fake, one per test user. A plain string, checked in code by one helper
   * (`bscCallGate.gateScopeFor`) on every insert and read, which fails closed.
   *  - `tokens` / `refilledAt`: a debt bucket (may go negative: that is a wait
   *    the caller sleeps), refilled at the tuning's rate up to its burst.
   *  - `openUntil`: no call before it. `openCause` says which ladder opened it
   *    (a 429, or a run of failures); `streak` counts openings with no success
   *    between them; `lastOpenedAt` is when the latest opened.
   *  - `consecutiveFailures` / `lastFailureAt`: the failure run.
   *  - `probeLeaseUntil` / `probeGrantedAt`: while half-open, the one
   *    probe's lease and the grant that holds it (only that grant may hand it
   *    back early).
   */
  marketplaceCallGates: defineTable({
    platform: v.literal("bsc"),
    scope: v.string(),
    tokens: v.number(),
    refilledAt: v.number(),
    openUntil: v.number(),
    openCause: v.optional(v.union(v.literal("429"), v.literal("failures"))),
    streak: v.number(),
    lastOpenedAt: v.number(),
    consecutiveFailures: v.number(),
    lastFailureAt: v.number(),
    probeLeaseUntil: v.optional(v.number()),
    probeGrantedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_platform_scope", ["platform", "scope"]),

  /**
   * NEO-644 — the `bscTeamPool` work items a test user has on the lane, so an
   * E2E spec can cancel its own (`testing.cancelMyBscTeamChecks`) and leave
   * the one slot to the other shards. The workpool cannot list its items by
   * argument, so the lane keeps the ids itself.
   *
   * Fake only: a row is written only for an item that carries `queuedBy`,
   * which `queuedByForLane` sets only on the fake. Against real BSC nothing is
   * ever written here. `bscTeamPool.enqueueItem` inserts the row; the item's
   * completion (`onBscTeamCheckComplete`, cancelled included) deletes it.
   * No card data: the Clerk subject and the pool's work id.
   */
  bscTeamLaneFakeItems: defineTable({
    queuedBy: v.string(),
    workId: v.string(),
  })
    .index("by_queuedBy", ["queuedBy"])
    .index("by_workId", ["workId"]),

  /**
   * ── NEO-358: a collector's places to keep cards ───────────────────────────
   *
   * A HOME for copies: a binder, or a box (for-sale cards live in boxes). Every
   * `collectionCopies` row has exactly one. Per user (`ownerId` is the Clerk
   * subject, the house identity — `getCurrentUserId`).
   *
   * `system` marks a container NB made rather than the collector (NEO-359):
   *   - `"main"` is the default binder every add lands in when no binder or
   *     box is named. It is get-or-created lazily on the first add
   *     (`.unique()` on `by_owner_and_system`; two racing first adds are
   *     serialised by OCC on that index range).
   *   - `"want"` and `"trade"` are SHELF rows only: the spine and label for
   *     the Want List (`collectionWants`) and for the copies flagged
   *     `upForTrade`. Neither is ever a home; the add and move paths refuse
   *     both. Made by `collectionContainers.ensureSystem` (idempotent).
   *   - `"unsorted"` (NEO-364) is a BOX, the inventory's Main: where a
   *     for-sale add lands with no box named, and where a deleted box's
   *     copies go. Lazy like Main (`getOrCreateUnsorted`), born counted,
   *     never in the tally, never on a collection screen.
   * Absent means a container the collector named (a binder or a box; a copy
   * is for sale exactly when its home is a box). System rows are never
   * renamed or deleted; only their label changes.
   *
   * `tally` is on the Main row only, and it is the OWNER's tally, not Main's:
   * every copy, line and distinct card they hold in a COLLECTION home (Main
   * or a binder; NEO-364: never a box, see `tallyScope`) (Jason,
   * 2026-10-23: no per-account cap, dealers hold tens of thousands of cards,
   * so "how many do I own" can never be a walk). Every write in
   * convex/collection.ts moves it in the same transaction (`moveTally`).
   * Absent means "not counted yet": the next write counts by hand, and the
   * summary reads a bounded count marked inexact until then. Main is the one
   * row every collector already has, and both resets delete it with the
   * copies, so the tally can never outlive what it counts.
   */
  collectionContainers: defineTable({
    ownerId: v.string(),
    kind: collectionContainerKindValidator,
    system: v.optional(collectionContainerSystemValidator),
    name: v.string(),
    // NEO-359 — trimmed, blank stored absent, capped in the handler.
    description: v.optional(v.string()),
    label: v.optional(collectionLabelValidator),
    // NEO-362 — a smart binder: a binder the collector made that carries a
    // rule. The rule never moves a card; "Find cards" suggests and the
    // collector adds (`convex/binderRules.ts`). Never on Main, a box or a shelf.
    rule: v.optional(collectionRuleValidator),
    /**
     * NEO-362 — a binder's own layout and fill settings (Main included; never
     * a box or a shelf). See `collectionBinderSettingsValidator`.
     */
    settings: v.optional(collectionBinderSettingsValidator),
    /**
     * NEO-359 — this container's own count (see `collectionCountValidator`).
     * Moved in the same transaction by every copy write (home: always; Trade:
     * when a flagged copy changes, if the Trade row exists) and by
     * `collectionWants.set` (Want, if the row exists). A container NB or the
     * collector makes is born counted ({0,0}, or counted at birth for
     * Want/Trade). ABSENT means "not counted": NEO-358 Main rows, or a row
     * cleared on drift. Same rule as `tally`: the next write recounts in
     * place (bounded), and a read shows it as unknown (or a bounded count)
     * until then.
     */
    count: v.optional(collectionCountValidator),
    /**
     * NEO-815 — a BOX's section rows state (see
     * `collectionBoxSectionsStateValidator`). Boxes only; a box made after
     * the field is born `built`, an older one builds lazily on its first
     * big-box open. Absent also means "cleared on drift". No backfill.
     */
    sections: v.optional(collectionBoxSectionsStateValidator),
    tally: v.optional(collectionTallyValidator),
    /**
     * NEO-360 — a binder's public link is `/u/<username>/binders/<slug>`;
     * NEO-804 — a box's is `/u/<username>/boxes/<slug>`.
     * `slug` is the link name the collector controls (lowercase `[a-z0-9-]`,
     * 3 to 50 characters, suggested from the name at create; a rename never
     * touches it), unique among the owner's binders and boxes together (one
     * namespace, one `by_owner_and_slug` index). Only the collector's own
     * binders and boxes carry it (never Main, Unsorted, Up for Trade or the
     * Want List). Absent on a binder or box made before until its owner first
     * opens Share (`collectionContainers.ensureLink`).
     */
    slug: v.optional(v.string()),
    /**
     * Retired before release: an early NEO-360 draft added a random suffix to
     * binder links. Never read or written; kept only so a preview deployment
     * holding draft rows still validates. Drop once no row carries it.
     */
    slugKey: v.optional(v.string()),
    /**
     * NEO-360 — readable by anyone with the link. Only `"public"` is ever
     * stored; private is ABSENT, so every binder, box and the Want List start
     * private. Only a collector's own binder or box and the Want List row take
     * it (NEO-804: boxes); every write refuses Main, Unsorted and Up for
     * Trade, and the public reads ignore it on any row that is not a
     * collector-made binder or box, or the Want List. Up for Trade and
     * for-sale are public by default, so their switches live on
     * `publicProfiles` (`tradePrivate`, `forSalePrivate`). A public box is
     * read through `publicCollection.box`, whatever the for-sale switch says.
     */
    visibility: v.optional(v.literal("public")),
    /**
     * A binder's (Main included) first pocket that may be open: every pocket
     * below it holds a card. Every card in a binder sits in a pocket, and a
     * write that names none takes the first open one (`firstOpenPocket` in
     * collection.ts), which starts its search here instead of at pocket 0, so
     * Main with tens of thousands of lines still costs a few reads. Raised by
     * that search, lowered when a pocket empties. A hint, never truth: too
     * high only means a new card skips a gap; absent means 0.
     */
    openPocket: v.optional(v.number()),
    /**
     * NEO-364 — `tally` counts collection homes only (binders and Main, never
     * a box) exactly when this says "collection". Absent: the tally is from
     * before NEO-364 (every home) and reads as not kept.
     */
    tallyScope: v.optional(collectionTallyScopeValidator),
    /**
     * NEO-370 — a BOX's one marketplace setting, "Listed on marketplaces".
     * Only `false` means anything: the box is in-person inventory, and its
     * copies count 0 on every listing platform (they stay for sale in NB, on
     * the box, just not listed). Absent (every box made before the field,
     * and every box by default) and `true` both mean listed; no backfill.
     * Per box only, never per copy: a card is held back by moving it to an
     * in-person box. Written only by `collectionContainers.setContainerListed`,
     * which refuses a binder; never set on a binder or a shelf row.
     */
    listedOnMarketplaces: v.optional(v.boolean()),
    /**
     * NEO-765 — a BOX's "Sort by set" setting. Only `true` means anything: the
     * box shows its cards in set order, flowing through its rows, and ignores
     * the rows they were put in. Display only: a copy's row slot is never
     * written or cleared by it, so turning it off brings the rows back as
     * they were. Absent (every box made before the field, and every box by
     * default) means the rows rule. Written only by
     * `collectionContainers.setBoxSort`, which refuses a binder; no index,
     * no backfill.
     */
    sortBySet: v.optional(v.literal(true)),
    /**
     * NEO-370 — when the walk that queues this box's cards after a
     * "Listed on marketplaces" flip started (`listingSync.queueBoxForListing`);
     * cleared by the walk's last page. NB's bookkeeping, never shown. A flip
     * while a walk stamped within `LISTED_WALK_PENDING_MS` is pending
     * schedules nothing (that walk follows the box's current setting); an
     * older stamp is taken as a walk that died, and a fresh one replaces it.
     * Each page carries the stamp it was started with and stands down when
     * the box holds another, so one box never has two walks running.
     */
    listedQueuedAt: v.optional(v.number()),
    lastUpdated: v.number(),
  })
    // Unchanged. Serves: Main/Want/Trade get-or-create (all fields, .unique()),
    // list() (prefix ownerId), and the 200-container cap
    // (eq system undefined, take 201).
    .index("by_owner_and_system", ["ownerId", "system"])
    // NEO-360 — a public binder link (`publicCollection.binder`): owner from the
    // username, then the link name. Also the uniqueness check when a link
    // name is minted or changed. `.first()`, never `.unique()`, on reads.
    .index("by_owner_and_slug", ["ownerId", "slug"]),

  /**
   * ── NEO-358: one pile of a card the collector owns ────────────────────────
   *
   * A row is ONE physical copy, or a stack of copies identical in EVERY field
   * (condition, grading, cost, acquired date, location, notes, home). Adding a
   * copy that matches an existing row on all of them folds into it
   * (`quantity + n`); a copy carrying a grading cert or a serial number is
   * unique by definition and never folds. Splitting a stack makes two rows.
   * The fold rule lives in one place, `addLineItem` (convex/collection.ts).
   *
   * `variantId` and `setId` are DENORMALISED from the card (its
   * `selectorOptionId`, and that row's `setName` ancestor) so a variant's
   * "1 of N" and a set's completion are one indexed range, never a walk. They
   * change only when the card itself moves (`setShapeMove.moveCards`, the
   * single re-pointer), which patches the copies on `by_card`: the first
   * `MAX_COPIES_PER_MOVE` in the move, the rest in the scheduled
   * `repointMovedCardCopies` chain. A move never refuses for copies.
   *
   * NB data only: no marketplace field, and no listing state, ever (NEO-370).
   * A for-sale copy (home is a box) reaches a marketplace through
   * `listingOutbox` (a card's count changed, so every linked platform must
   * show it), `marketplaceListingSyncs` (how a variant's last push went) and
   * `marketplaceSales` (what sold, applied back to these rows). NB stores no
   * mirror of what a platform lists: every push re-reads the platform and
   * sets it to NB's count.
   *
   * A card with copies cannot be deleted from the catalog: every card delete
   * goes through `removeCardRow`, whose first step asks `by_card`.
   */
  collectionCopies: defineTable({
    ownerId: v.string(),
    /**
     * NEO-361 — the card this is a copy of: an NB catalog card, or one of the
     * owner's own PRIVATE cards (a requested card that is waiting or was
     * declined, `privateCards`). A private card is never catalog data, so
     * its copies carry no `variantId` or `setId`: they sit outside every
     * checklist's "1 of N" and every set's completion, and no catalog-side
     * walk (`by_card` with a catalog id, the set indexes) ever meets them.
     * An approval re-points them (`collectionRequests.moveOntoCatalogCard`).
     */
    cardId: v.union(v.id("cardChecklist"), v.id("privateCards")),
    // Both ABSENT exactly when `cardId` is a private card (NEO-361).
    variantId: v.optional(v.id("selectorOptions")),
    setId: v.optional(v.id("selectorOptions")),
    homeId: v.id("collectionContainers"),
    /**
     * NEO-359 — where in its home the copy sits. Binder: page * 9 + pocket
     * (one line per pocket, checked on `by_owner_home_slot`). Box: row 0-4
     * (many lines per row). Absent means not placed yet. A whole number,
     * checked against the home's kind in the handler. Cleared when the home
     * changes unless the move names one. Part of the fold key.
     */
    slot: v.optional(v.number()),
    /**
     * NEO-359 — on the Up for Trade shelf. Only `true` is ever stored; off is
     * ABSENT, never `false`, so the fold key has one spelling and
     * `by_owner_and_trade` has one value to ask for. The wire stays a boolean
     * and `cleanDetails` drops `false`. Part of the fold key.
     */
    upForTrade: v.optional(v.literal(true)),
    // An integer >= 1, capped in the handler (`MAX_COPY_QUANTITY`).
    quantity: v.number(),
    condition: v.optional(collectionCopyConditionValidator),
    grading: v.optional(collectionCopyGradingValidator),
    serialNumber: v.optional(v.string()),
    // Integer cents, PER COPY.
    costCents: v.optional(v.number()),
    /**
     * NEO-378 — the lowest price this copy may sell for, integer cents per
     * copy. An OVERRIDE: absent means the owner's common price for the
     * copy's variant (`variantCommonPrices`), read live, so changing the
     * common price moves every copy that has no floor of its own. Part of the
     * fold key. Private to the owner, like cost.
     */
    minPriceCents: v.optional(v.number()),
    // `YYYY-MM-DD`, checked by the handler.
    acquiredOn: v.optional(v.string()),
    location: v.optional(v.string()),
    // Blank is stored as absent, so a blank note never blocks a fold.
    notes: v.optional(v.string()),
    /**
     * NEO-979 — what sets this copy apart, in the owner's words ("FOX silver
     * dress"): the end of its own listing title when it lists alone
     * (`lib/copyListingTitle`). Buyers see it, unlike `notes`. Blank is absent.
     * Part of the fold key.
     */
    listingLabel: v.optional(v.string()),
    /**
     * NEO-377 — this line has a photo (`collectionCopyPhotos`, front and/or
     * back). Only `true` is stored; none is ABSENT. Kept on the row so the
     * fold rule can see it without a read: a line with photos never folds,
     * either way, like a cert or a serial (`isOneOfAKind`). Set and cleared
     * only by `convex/copyPhotos.ts`.
     */
    hasPhotos: v.optional(v.literal(true)),
    lastUpdated: v.number(),
    /**
     * NEO-464 — when cards last arrived in this line's home (Jason,
     * 2026-11-10: "adding cards to a binder in any way is filed"): any add
     * into a binder (Main included) or a box, Add cards saves, a box raise
     * (`collection.addOne`, `collectionInventory.setBoxQuantity`), a move or
     * split into another home, and a container emptied back to Main or
     * Unsorted (`collection.moveCopyCore`, `collectionContainers.empty`). A
     * line that folds arriving cards into itself takes the stamp too; a part
     * split off inside the same home keeps its source's. Never set by an
     * edit, a sale, a trade flag, a pocket shuffle inside the same home, or
     * an undo's put-back. The dashboard's "since your last visit" reads only
     * this (`dashboard.newSince`). Optional, no backfill: absent is "not
     * filed since this shipped".
     */
    filedAt: v.optional(v.number()),
    /**
     * NEO-464 — when this line's cards were added straight into the
     * collection (a binder, Main included), as new cards: what the
     * dashboard's Fresh Pulls reads (`dashboard.freshPulls`; Jason,
     * 2026-11-10: "only cards new to the collection, never moves"). Stamped
     * only by an add (`collection.addOne`: Add cards, a pasted range, an
     * intake save) into a binder, folded or a new line. A move, a split, a
     * container emptied and a merge carry it (a split part keeps its
     * source's; a merge keeps the newer of the two), never set it; a box
     * add or raise, an edit and an undo's put-back never stamp it. Unlike
     * `filedAt`, which every arrival in a home stamps. A move INTO a box
     * drops it (cards for sale are not pulls), so a later Take off sale back
     * into a binder is a move, never a pull. Optional, no backfill: a line
     * with none that was written before the collector's first dashboard
     * open under this rule (`userProfiles.dashboardStampsFrom`) reads its
     * `_creationTime` instead (`dashboard.freshPulls`).
     */
    addedAt: v.optional(v.number()),
    /**
     * NEO-464 — when this line's cards landed in Inventory (a box, Unsorted
     * included): what the dashboard's New Listings reads
     * (`dashboard.newListings`; Jason, 2026-11-10: "Listings come from our
     * Inventory ... don't worry about if it has sync'd yet or not"). Stamped
     * by an add into a box (`collection.addOne`), a box raise
     * (`collectionInventory.setBoxQuantity`) and a move from a binder into a
     * box (Sell). A move between boxes, a split, a box emptied into Unsorted
     * and a merge carry it (a merge keeps the newer); a move out to a binder
     * drops it; an edit and an undo's put-back never stamp it. NB data only:
     * never a marketplace's listing state. Optional, no backfill: a line with
     * none written before `userProfiles.dashboardStampsFrom` reads its
     * `_creationTime` instead.
     */
    listedAt: v.optional(v.number()),
  })
    // copiesOf, the fold lookup, and "all my copies" (prefix: ownerId alone).
    .index("by_owner_and_card", ["ownerId", "cardId"])
    // "Everything I own", most recently touched first, paged
    // (`collection.ownedCards`). Every write to a row stamps `lastUpdated`.
    .index("by_owner_and_lastUpdated", ["ownerId", "lastUpdated"])
    // NEO-464 — the dashboard's "since your last visit": the lines filed
    // after a stamp, newest first (`dashboard.newSince`, a bounded range). A
    // line never stamped has no `filedAt` and sorts below every stamp.
    .index("by_owner_and_filedAt", ["ownerId", "filedAt"])
    // NEO-464 — Fresh Pulls: the lines added into the collection after a
    // stamp, newest first (`dashboard.freshPulls`, a bounded range). A line
    // never stamped has no `addedAt` and sorts below every stamp.
    .index("by_owner_and_addedAt", ["ownerId", "addedAt"])
    // NEO-464 — New Listings: the lines that landed in a box after a stamp,
    // newest first (`dashboard.newListings`, a bounded range). The lines with
    // no stamp sit first, in `_creationTime` order, for the legacy read.
    .index("by_owner_and_listedAt", ["ownerId", "listedAt"])
    // copiesInVariant and variantCompletion (all three), set completion
    // (prefix: ownerId + setId).
    .index("by_owner_set_variant", ["ownerId", "setId", "variantId"])
    // The catalog delete guard and the moveCards fan-out.
    .index("by_card", ["cardId"])
    // NEO-359 — a home's contents in slot order (unplaced first). Serves:
    // copiesInContainer (prefix ownerId+homeId, paged); the occupied-pocket
    // check in moveCopy/placeCopy (all three, .first()); `empty` (prefix,
    // take 200); `remove`'s must-be-empty check (prefix, .first()); and a
    // home's count recount (prefix, bounded take).
    .index("by_owner_home_slot", ["ownerId", "homeId", "slot"])
    // NEO-359 — scoped reads. copiesInVariant / variantCompletion with homeId
    // (all four fields); setCompletion with homeId (prefix to setId).
    .index("by_owner_home_set_variant", ["ownerId", "homeId", "setId", "variantId"])
    // NEO-815 — one row of a big box's lines of one variant (all five), so a
    // row page reads that row's lines only, never the variant's lines in the
    // box's other rows (`boxPages`: a small stream, and the private lines of a
    // row, prefix to variantId plus `_creationTime`). Not a replacement for
    // `by_owner_home_slot`: that one keeps `_creationTime` right after `slot`,
    // which the section build's cursor and the binder pocket check rely on.
    .index("by_owner_home_slot_set_variant", ["ownerId", "homeId", "slot", "setId", "variantId"])
    // NEO-359 — tradeCopies (eq true, paged) and the Trade row's recount.
    .index("by_owner_and_trade", ["ownerId", "upForTrade"]),

  /**
   * ── NEO-815: how many lines of one variant a box row holds ─────────────────
   *
   * Counts only, for the big-box desk (a box over 2,000 lines): one row per
   * (box, row slot, set, variant) that holds lines, deleted when `lines`
   * reaches 0. Ids and the collector's own counts, nothing derived from card
   * data (product rule 9): the order the cards page in is read live from NB's
   * catalog rows, never stored here. `slot` absent is a line in no row;
   * `setId` and `variantId` are absent together for the owner's private
   * cards (one section, last). Boxes only (Unsorted included).
   *
   * Written ONLY by `collectionBoxSections.moveSections`, called by
   * `collection.applyCopyChanges` in the write's own transaction, by the
   * `setShapeMove` re-points, and by the lazy build chain
   * (`buildBoxSectionsStep`). Whether it is complete is
   * `collectionContainers.sections`.
   */
  collectionBoxSections: defineTable({
    ownerId: v.string(),
    homeId: v.id("collectionContainers"),
    slot: v.optional(v.number()),
    setId: v.optional(v.id("selectorOptions")),
    variantId: v.optional(v.id("selectorOptions")),
    lines: v.number(),
    copies: v.number(),
    lastUpdated: v.number(),
  })
    // A box's section list read on demand (`boxPages.boxSectionList`, prefix
    // ownerId + homeId, paged), a row page's sets (prefix to slot), the
    // writer's point read (all five fields) and the build's section lookup.
    // Never subscribed: the desk subscribes to the box's own sums
    // (`collectionContainers.sections`).
    .index("by_owner_home_slot_set_variant", ["ownerId", "homeId", "slot", "setId", "variantId"]),

  /**
   * ── NEO-378: a collector's common card price per exact variant ─────────────
   *
   * What a plain card of one variant (Base, a Refractor parallel, an insert)
   * sells for at least, for this owner: a dealer's floor. Every copy in that
   * variant with no `minPriceCents` of its own sells at no less than this.
   * Manual for now, never defaulted (Jason, 2026-10-27: dealers' floors
   * differ). One row per (owner, variant); `variantId` is a variantType,
   * insert or parallel row. Owner-only: never on a public page. NB data only.
   */
  variantCommonPrices: defineTable({
    ownerId: v.string(),
    variantId: v.id("selectorOptions"),
    // Integer cents, zero or more; capped in the handler.
    priceCents: v.number(),
    lastUpdated: v.number(),
  }).index("by_owner_and_variant", ["ownerId", "variantId"]),

  /**
   * ── NEO-358: the sets a collector has said they are building ──────────────
   *
   * Explicit only — a set appears here because the collector picked it (the
   * SetPicker, the Wall toggle), never because they happen to own a card from
   * it. `setId` is a `setName` row. One row per (owner, set).
   *
   * `by_set` is for the catalog side: deleting an empty set row sweeps its
   * entries, and a set conversion re-points them to the target set.
   */
  collectionBuildingSets: defineTable({
    ownerId: v.string(),
    setId: v.id("selectorOptions"),
    /**
     * NEO-359 — distinct cards the collector holds in this set (copies whose
     * `setId` is this set), so "Everything else" (cards off every set build)
     * is the tally's `cards` minus these, exact, without walking the pile.
     * Counted when the set is marked (bounded), moved by every copy write
     * that gains or loses a whole card in this set, and cleared when the
     * catalog re-points copies into or out of the set (`moveCards`, a set
     * conversion). ABSENT means "not counted": NEO-358 rows, a count too big
     * to finish, or a cleared one. The next write that touches it recounts
     * (bounded) and a read counts it by hand until then.
     */
    cards: v.optional(v.number()),
    /**
     * NEO-364 — `cards` counts copies in collection homes only (never a box)
     * exactly when this says "collection". Absent: a NEO-359 count over every
     * home, read as not counted.
     */
    tallyScope: v.optional(collectionTallyScopeValidator),
    lastUpdated: v.number(),
  })
    .index("by_owner_and_set", ["ownerId", "setId"])
    .index("by_set", ["setId"]),

  /**
   * ── NEO-359: the cards a collector is looking for ───────────────────────
   *
   * One row per (owner, card). `binderId` scopes the want to one of the
   * caller's binders or boxes (never a system container). Absent means the
   * Want List at large. No denormalised variant or set (Jason): a card move
   * never touches a want. Capped at 2,000 per owner in `collectionWants.set`.
   * NB data only.
   *
   * A deleted card takes its wants with it (`removeCardRow`, on `by_card`).
   * A want never refuses a card delete. Removing a container un-scopes its
   * wants (`by_owner_and_binder`).
   */
  /**
   * ── NEO-362: cards the collector said no to for one smart binder ──────────
   *
   * "Find cards for this binder" leaves these out by default; the Declined
   * view lists them so the collector can pull one back in (Jason,
   * 2026-10-27). Per CARD, not per copy: copy rows fold and split, so a
   * decline names the card. Deleted with the binder (`collectionContainers.remove`)
   * and by `binderRules.undecline`. At most `MAX_DECLINES` per binder.
   */
  collectionBinderDeclines: defineTable({
    ownerId: v.string(),
    binderId: v.id("collectionContainers"),
    cardId: v.id("cardChecklist"),
    declinedAt: v.number(),
  })
    // The decline check (all three, `.first()`), the Declined view and the
    // binder delete (prefix ownerId + binderId).
    .index("by_owner_binder_card", ["ownerId", "binderId", "cardId"])
    // NEO-925: every binder one card is declined for (prefix ownerId + cardId),
    // so `smartBindersFor` past `MAX_DECLINES` reads one range per card.
    .index("by_owner_card", ["ownerId", "cardId"]),

  /**
   * ── NEO-401: the catalog cards a smart binder's rule matches, stored ──────
   *
   * One row per card the rule fits, in catalog order (`order`), written by
   * `binderRules.recomputeFits` when the rule is saved, when a parallel the
   * binder did not hold before arrives, and nightly (`crons.ts`) so new
   * catalog cards are slotted in. The binder's empty slots (`binderRules.needs`)
   * are these rows minus what the binder holds, read live and indexed; the
   * catalog walk and rule test never run inside a subscribed query again
   * (NEO-392: they re-ran on every write and held every save in the tab).
   * NEO-925: a parallel the binder holds no card of is stored only for the
   * cards the collector owns (for "Could fit"), or whole when the binder's
   * `allParallels` setting is on; `binderFits.noteArrivals` adds a newly
   * owned parallel card between passes (`binderRules.fitOwnedCards`).
   * Derived from NB data only; deleted with the rule and with the binder.
   */
  collectionBinderFits: defineTable({
    ownerId: v.string(),
    binderId: v.id("collectionContainers"),
    cardId: v.id("cardChecklist"),
    /** The card's variant row, so a parallel the binder no longer holds is skipped live. */
    variantId: v.id("selectorOptions"),
    /** Position in the catalog walk: the order the empty slots are drawn in. */
    order: v.number(),
    /**
     * The recompute that last wrote this row (`recomputeFits`). A recompute
     * writes its rows in pages under one new generation, then deletes every
     * row of an older one, so a rule's old cards leave in the same pass that
     * brings the new ones, and never in a user's own mutation.
     */
    generation: v.number(),
    /**
     * The collector has a copy of it in a binder other than this one. Kept
     * current by `binderFits.refreshHeld` on every copy write, and rewritten
     * by every recompute.
     */
    held: v.optional(v.boolean()),
    /**
     * NEO-925 — the collector has a copy of it in any home other than this
     * binder: a box counts, so "Could fit" can bring a boxed card across from
     * Inventory. Written with `held` by the same read
     * (`binderFits.homeMarks`), always as a boolean. Absent only on a row
     * stored before NEO-925, which reads `held` instead until the nightly
     * pass rewrites it.
     */
    owned: v.optional(v.boolean()),
    /**
     * NEO-528 — the card fits only because the binder's cameo option let a
     * positive player or Hall of Fame line read the card's
     * `secondaryPlayerIds`. Absent means it fits on the card's own players.
     * Rewritten by every recompute, so a card that comes to fit on its own
     * players loses the mark.
     */
    secondary: v.optional(v.literal(true)),
  })
    // The empty-slots read and the stale sweep (prefix binderId).
    .index("by_binder_order", ["binderId", "order"])
    // The paged write: is this card already stored for this binder?
    .index("by_binder_card", ["binderId", "cardId"])
    .index("by_binder_variant", ["binderId", "variantId"])
    // `held` upkeep: every smart binder of the owner that stores this card.
    .index("by_owner_card", ["ownerId", "cardId"]),

  /**
   * NEO-401 — one row per smart binder: when its fits were last computed and
   * what the walk said. Absent means "not computed yet" (a rule just saved;
   * the recompute is scheduled). `by_computed` is the nightly refresh's
   * order, oldest first.
   */
  collectionBinderFitsState: defineTable({
    ownerId: v.string(),
    binderId: v.id("collectionContainers"),
    computedAt: v.number(),
    /** False when the rule has no way into the catalog (`catalogCandidates`). */
    supported: v.boolean(),
    /** False when the walk stopped at its cap, so there may be more. */
    complete: v.boolean(),
    /** Rows stored. */
    count: v.number(),
    /**
     * A recompute is scheduled or running (the rule was just saved). The
     * rows, if any, are the previous rule's until it lands; `needs` says so.
     */
    pending: v.optional(v.boolean()),
    /**
     * NEO-410 — when `pending` was set (`scheduleFits`). A binder pending for
     * longer than `binderRules.FITS_STUCK_AFTER_MS` is re-queued by
     * `requeueStuckFits`, so a recompute Convex dropped can't leave it stuck.
     */
    pendingSince: v.optional(v.number()),
    /** NEO-410 — every attempt of the last recompute failed; the screen offers "Try again". */
    failed: v.optional(v.boolean()),
    /** The generation the rows carry; the next recompute writes the one after. */
    generation: v.optional(v.number()),
    /**
     * NEO-410 — the highest generation a recompute has claimed
     * (`claimFitsGeneration`), so overlapping recomputes never share one.
     */
    nextGeneration: v.optional(v.number()),
  })
    .index("by_binder", ["binderId"])
    .index("by_computed", ["computedAt"])
    // NEO-410: the stuck-pending sweep (rows with no `pendingSince` sort first and are skipped).
    .index("by_pending_since", ["pendingSince"]),

  collectionWants: defineTable({
    ownerId: v.string(),
    cardId: v.id("cardChecklist"),
    binderId: v.optional(v.id("collectionContainers")),
    lastUpdated: v.number(),
  })
    // set (all fields, .unique()); list and the cap check (prefix ownerId,
    // take 2001).
    .index("by_owner_and_card", ["ownerId", "cardId"])
    // collectionContainers.remove: un-scope this container's wants.
    .index("by_owner_and_binder", ["ownerId", "binderId"])
    // removeCardRow: sweep a deleted card's wants.
    .index("by_card", ["cardId"]),

  /**
   * ── NEO-361: a set a collector asked for, theirs alone ───────────────────
   *
   * Made by a set request. Free text as the collector read it off the card
   * (`year` is a string: "1996-97" exists), plus the NB sport they picked.
   * Never read by any catalog, set builder, sync or adapter code; every read
   * is owner-scoped. It survives a decline (still the collector's), and an
   * approval leaves only the cards no NB card could be matched to.
   */
  privateSets: defineTable({
    ownerId: v.string(),
    requestId: v.id("requests"),
    sportId: v.id("selectorOptions"),
    year: v.string(),
    brand: v.string(),
    name: v.string(),
    lastUpdated: v.number(),
  }).index("by_owner", ["ownerId"]),

  /**
   * ── NEO-361: a card a collector owns that NB does not have ───────────────
   *
   * Exactly one of two homes in the hobby's terms:
   *   - `setId` (+ `variantId` when they picked one): a real NB set (and
   *     checklist) the card belongs in. The card itself is still NOT catalog
   *     data: no checklist lists it and no count includes it.
   *   - `privateSetId`: one of the collector's own requested sets.
   * `variantName` is the checklist as typed ("Gold Refractor /50"), required
   * when no NB variant was picked. The rest is what the collector typed.
   *
   * Photos (`frontImageId`, `backImageId`) are Convex file storage. Their
   * URLs are only ever handed to the owner and admins, but a storage URL is a
   * bearer link: anyone it is passed on to can open it. One photo belongs to
   * one card (`checkPhoto` refuses a reused id); an upload attached to no
   * card is swept after an hour (`sweepPhotoUploads`).
   *
   * Every copy of it (`collectionCopies.cardId`) belongs to the same owner.
   * Approval moves those copies onto the NB card and deletes this row.
   */
  privateCards: defineTable({
    ownerId: v.string(),
    requestId: v.id("requests"),
    setId: v.optional(v.id("selectorOptions")),
    variantId: v.optional(v.id("selectorOptions")),
    privateSetId: v.optional(v.id("privateSets")),
    variantName: v.optional(v.string()),
    cardNumber: v.string(),
    player: v.string(),
    notes: v.optional(v.string()),
    frontImageId: v.optional(v.id("_storage")),
    backImageId: v.optional(v.id("_storage")),
    lastUpdated: v.number(),
  })
    .index("by_owner", ["ownerId"])
    // A requested set's cards (withdraw, approval, the set's list).
    .index("by_private_set", ["privateSetId"])
    // Which card a photo is on: a reused id is refused, an unattached one swept.
    .index("by_front_image", ["frontImageId"])
    .index("by_back_image", ["backImageId"]),

  /**
   * NEO-361 — one row per photo upload URL handed out, so a caller can't mint
   * them without limit (`generateUploadUrl` caps the last hour's). Deleted by
   * `sweepPhotoUploads` once an hour old.
   */
  photoUploadTickets: defineTable({
    ownerId: v.string(),
    createdAt: v.number(),
  })
    .index("by_owner_and_created", ["ownerId", "createdAt"])
    .index("by_created", ["createdAt"]),

  /**
   * NEO-377 — a copy line's photos: at most one LIVE row per (copy, side).
   * One physical copy's front and back, for the collector's screens, public
   * share pages and, later, marketplace listings.
   *
   * The bytes are in Cloudflare R2 (the NEO-377 cost analysis: R2 egress is
   * free), never in Convex. `token` is a random id naming both objects
   * (`copyPhotoObjectKey`): `image`, the listing-sized photo (long edge
   * 1600px, eBay's recommended size), and `thumb`, the small one binder pages
   * show. The browser makes both from the original, which is never kept.
   * Pages load them through `GET /copy-photo/<token>/<size>`, which
   * redirects to a short-lived signed R2 URL; the token is the bearer.
   *
   * `status`, and `since` (when it got there):
   *   - `pending`: upload URLs handed out, not finished. Counts toward the
   *     hourly cap; swept with its objects after an hour.
   *   - `live`: on its copy. Never more than one per (copy, side).
   *   - `detached`: its copy was removed; kept an hour so the Undo can put it
   *     back (`restoreCopy`, `undoBoxQuantity`), then swept with its objects.
   * All reads and writes go through `convex/copyPhotos.ts`.
   */
  /**
   * ── NEO-481: one row per hand photo edit sent to the renderer ───────────
   *
   * Renders run on the shared preprocess service outside the capacity-pinned
   * pipeline pool, so each owner is held to a rate (renders an hour) and a
   * number in flight (`settledAt` unset, newer than the stale window). The
   * reserve inserts one; the commit or the failure settles it. Rows older
   * than an hour are swept hourly (`photoEditRows.sweepPhotoEditTickets`).
   */
  photoEditTickets: defineTable({
    ownerId: v.string(),
    createdAt: v.number(),
    settledAt: v.optional(v.number()),
    // NEO-988: an Auto crop's render, in flight for longer (`renderStaleMs`).
    auto: v.optional(v.boolean()),
  })
    .index("by_owner_and_created", ["ownerId", "createdAt"])
    // The hourly sweep.
    .index("by_created", ["createdAt"]),

  collectionCopyPhotos: defineTable({
    ownerId: v.string(),
    copyId: v.id("collectionCopies"),
    side: v.union(v.literal("front"), v.literal("back")),
    token: v.string(),
    contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
    imageBytes: v.number(),
    thumbBytes: v.number(),
    // "replaced": a side's old photo, kept (unserved) for an hour so the
    // hourly upload cap still counts it and the sweep deletes its files.
    status: v.union(v.literal("pending"), v.literal("live"), v.literal("detached"), v.literal("replaced")),
    since: v.number(),
    // NEO-427 — "intake": made from a scanned pair when it was saved, not
    // added by hand. Exempt from the hourly upload cap, either way.
    // NEO-481 — "edit": a hand turn/crop of the side's live photo. Counted
    // against its own hourly cap (MAX_COPY_PHOTO_EDITS_PER_HOUR), never the
    // hand-upload cap.
    // NEO-973 — "passedOn": a sold or removed copy's photo, given to a boxed
    // copy with none (`copyPhotos.passPhotosOn`). It shares its `token`, so its
    // files, with the row it was made from: files go only with a token's last
    // row. Outside both caps, carries no `scan`, and the Undo of the removal
    // takes it back.
    source: v.optional(v.union(v.literal("intake"), v.literal("edit"), v.literal("passedOn"))),
    // NEO-481 — the scan this photo was made from, so an edit inside the
    // scan's two days can re-render from its original. Server-only: never
    // projected to a client. Carried onto every edit row.
    scan: v.optional(copyPhotoScanValidator),
    // NEO-481 — on a `pending` edit row only: the edit being rendered in the
    // background, or the reason its render failed (Try again re-saves).
    pendingEdit: v.optional(pendingPhotoEditValidator),
    // NEO-481 — on a landed edit row: the photo it replaced, while Undo can
    // still put that one back. Undo clears it, so an edit is undone once.
    replacesPhotoId: v.optional(v.id("collectionCopyPhotos")),
    // NEO-976 — on an edit row an Undo took back: the photo that came back, so
    // a stock photo offer naming the edit can follow it. Nothing else reads it.
    undoneToPhotoId: v.optional(v.id("collectionCopyPhotos")),
    // NEO-976 — an admin rejected this photo as a stock photo, so it is never
    // offered again. A fact about this image, on its own row: it survives the
    // rejected stock photo's sweep and an Undo that gives the photo a new
    // copy, and goes when the photo does. A landed edit takes it from the photo
    // it replaces. Server-only.
    stockRejected: v.optional(v.literal(true)),
  })
    .index("by_copy_and_status", ["copyId", "status"])
    // The per-account test reset.
    .index("by_owner", ["ownerId"])
    // The hourly upload cap counts hand uploads only: `source` absent, range
    // on _creationTime.
    .index("by_owner_and_source", ["ownerId", "source"])
    .index("by_token", ["token"])
    .index("by_status_and_since", ["status", "since"]),

  /**
   * ── NEO-381: a catalog card's stock photos ───────────────────────────────
   *
   * At most one LIVE row per (card, side). Card data, NB's own (invariant 9:
   * the photo is data, not an answer); never a marketplace image. Shown
   * wherever a card has no photo of the collector's own copy.
   *
   * Bytes are in R2 under the catalog key (`catalog-photos/<token>/<size>`,
   * `image` at most CATALOG_PHOTO_LONG_EDGE = 1000 px on the long edge, and
   * `thumb`), never in Convex; no original is kept. Served through
   * `GET /catalog-photo/<token>/<size>`. A collector's suggestion is copied
   * into its own catalog key when it is made, so removing the copy or its
   * photo never removes it.
   *
   * `status`, and `since` (when it got there):
   *   - `pending`: files not landed yet (an admin upload, an edit or a render
   *     in flight). Swept with its objects after an hour.
   *   - `submitted`: a suggestion rendered and waiting for the crew's review
   *     (`requestId`), or a shared photo waiting for one (NEO-976, no
   *     request). Served only to its submitter and admins.
   *   - `live`: the card's stock photo for `side`.
   *   - `replaced`: was live; kept an hour for Undo, then swept.
   *   - `failed`: a suggestion or card-request render that failed; swept.
   *
   * `addedBy` is the Clerk id of whoever added the row (the admin, or the
   * suggesting collector). Server-only: never projected to a collector.
   * All reads and writes go through `convex/catalogPhotos.ts`.
   *
   * NEO-976 — a photo its owner agreed to share (`SHARED_PHOTO_SOURCES`) is
   * copied here too. Until an admin approves it, it carries `needsReview`, and
   * `status` says which of two states it is in:
   *   - `live`: shown and compared against already, below the reviewed ones;
   *   - `submitted`: waiting, shown to nobody but admins. It has no request,
   *     so the hourly sweep must not take it for an orphaned suggestion.
   * Approval clears `needsReview`. A rejected row leaves like any other, and
   * the photo it came from remembers (`collectionCopyPhotos.stockRejected`).
   */
  catalogCardPhotos: defineTable({
    cardId: v.id("cardChecklist"),
    side: photoSideValidator,
    token: v.string(),
    contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
    imageBytes: v.number(),
    thumbBytes: v.number(),
    // The `image` file's pixels, read from its stored header (or the
    // render's report); absent only while `pending`.
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    status: catalogPhotoStatusValidator,
    since: v.number(),
    source: catalogPhotoSourceValidator,
    addedBy: v.string(),
    // A `suggestion` row's `photo` request, or a `cardRequest` row's card
    // request (NEO-381: its render's outcome is posted on that thread).
    // Absent on every other source.
    requestId: v.optional(v.id("requests")),
    // On a `pending` edit row only: the edit being rendered, or why it failed.
    pendingEdit: v.optional(pendingPhotoEditValidator),
    // On an edit or replacement: the row it replaced, while Undo can still
    // put that one back. Undo clears it.
    replacesPhotoId: v.optional(v.id("catalogCardPhotos")),
    // On a `pending` cardRequest row only: the private card's upload the
    // render reads. The commit, the failure and the sweep delete it.
    fromStorageId: v.optional(v.id("_storage")),
    // NEO-976 — on a shared photo, and carried onto an admin's edit of it: the
    // copy it is of, and the exact photo it was made from (the one a rejection
    // marks). Either may be gone: a copy sells, a photo is replaced. An Undo
    // that puts the copy back under a new id re-points `copyId`.
    copyId: v.optional(v.id("collectionCopies")),
    copyPhotoId: v.optional(v.id("collectionCopyPhotos")),
    // NEO-976 — beside those two: the Clerk id of the collector whose photo it
    // is (on an admin's edit, `addedBy` is the admin). Server-only. All three
    // go when the collector's account does (`stockPhotoConsent.forgetSharer`).
    sharedBy: v.optional(v.string()),
    // NEO-976 — what the photo says about its version, worked out once when it
    // is made from the copy photo (`stockPhotoEvidence.ts`). All three describe
    // the image, so they stay through a swap, a removal and its Undo; an
    // admin's edit carries the first two, and its picture has no numbers yet.
    //   fromScan    it came off an Add Cards scan (or an edit of one): only
    //               such a photo gives a Base its border numbers
    //   evidence    the tier its intake pair earned; absent: none
    //   scanBorder  the 12 border numbers that pair's check measured on it
    fromScan: v.optional(v.literal(true)),
    evidence: v.optional(matchReferenceTierValidator),
    scanBorder: v.optional(v.array(v.number())),
    // NEO-976 — no admin has reviewed this shared photo. Set when the row is
    // made and cleared by approval, never by leaving `live`, so an Undo cannot
    // bring it back as reviewed. A list keeps only `live` and `submitted` rows.
    needsReview: v.optional(v.literal(true)),
    // NEO-976 — the card's checklist, while `needsReview` is set: the review
    // list's group. The card wins if they disagree; `setShapeMove.moveCards`
    // re-points it.
    checklistId: v.optional(v.id("selectorOptions")),
  })
    // Live by card (eq card + "live", at most 2); the card's open
    // suggestions (eq card + "submitted"/"pending"); deleteCard and the
    // wipe guard (prefix card).
    .index("by_card_and_status", ["cardId", "status"])
    // The serve route and the render commit.
    .index("by_token", ["token"])
    // The hourly sweep (pending, replaced, failed older than an hour).
    .index("by_status_and_since", ["status", "since"])
    // Approve, decline, withdraw (eq request).
    .index("by_request", ["requestId"])
    // Each source's hourly cap (eq user + source, range _creationTime); the
    // per-user test reset (prefix user).
    .index("by_added_by_source", ["addedBy", "source"])
    // NEO-976 — sharing turned off: that collector's waiting and unfinished
    // shared photos (eq user + source + "submitted"/"pending").
    .index("by_added_by_source_and_status", ["addedBy", "source", "status"])
    // NEO-976 — every stock photo made from one copy: its version changed, or
    // an Undo gave it a new id.
    .index("by_copy", ["copyId"])
    // NEO-976 — account deletion: `forgetSharer` pages the deleted user's.
    .index("by_shared_by", ["sharedBy"])
    // NEO-976 — the admins' review list, both states: how many photos it shows
    // (eq true + "live", then "submitted"), and one checklist's, or checklist
    // by checklist.
    .index("by_needs_review_and_status", ["needsReview", "status"])
    .index("by_needs_review_and_checklist", ["needsReview", "checklistId"]),

  /**
   * ── NEO-370: a card whose for-sale count changed, per platform ───────────
   *
   * NB is the only truth: every platform shows NB's count in the owner's
   * LISTED boxes (a box with `listedOnMarketplaces: false` counts 0), and
   * nothing about a listing is stored here. This is the change list. One row
   * per (owner, platform, card) means "this card's for-sale count on that
   * platform may be stale". The copy-change hook upserts one row per platform
   * the owner lists on (a saved sign-in, `marketplaceListingStates`) whenever a
   * box-side write touches the card: an add, move, remove or recount, a sale
   * applied from ANY platform (so a sale on one reaches all the others), and
   * a box's listed setting flipped. The per-owner drainer pushes and deletes
   * it. The Sync status tab lists the oldest rows (`listingSync.syncStatus`).
   *
   * One row per PLATFORM rather than one per card with a flag per platform:
   *   - the drainers never write the same document, so a BSC run clearing its
   *     rows cannot roll back an eBay run (or the user's own box write)
   *     through OCC on a shared row;
   *   - the indexes are platform-generic (`platform` is a key field), where a
   *     flag per platform needs an index per platform;
   *   - a row exists only while work is pending, so the table stays as small
   *     as the backlog. The hook pays one point read and one write per linked
   *     platform, which is one or two.
   *
   * Idempotent upsert: the hook looks the row up on `by_owner_platform_card`
   * and patches it (bumping `seq`) or inserts it, so five changes before a
   * drain are one row. `seq` is what makes the clear safe: the drainer
   * snapshots `seq` when it reads a row, pushes, then deletes the row only if
   * `seq` is unchanged, so a change landing mid-push keeps its row for the
   * next run. The drainer selects rows in a QUERY and its clearing mutation
   * point-reads them by id (no range in its read set, so a concurrent box
   * write never rolls it back).
   *
   * Granularity is the platform adapter's:
   *   - by-set (BSC): take the first row on `by_owner_platform_variant`
   *     (prefix owner + platform), then every row of that variant; re-read
   *     and correct the WHOLE variant on the platform; clear those rows.
   *   - by-card (eBay, later): page the same index and push card by card.
   *
   * `variantId` is the card's variant when the change was recorded (the
   * copy's denormalised `variantId`), a GROUPING HINT only: a card re-homed
   * by `setShapeMove.moveCards` after that keeps its old value here, so the
   * drainer reads the card's current `selectorOptionId` and treats a row
   * whose card has gone as done. Private cards (`privateCards`) are never
   * listed and never get a row. NB data only: no marketplace value.
   */
  listingOutbox: defineTable({
    ownerId: v.string(),
    platform: listingPlatformValidator,
    cardId: v.id("cardChecklist"),
    variantId: v.id("selectorOptions"),
    /** Bumped by every upsert; the drainer clears a row only at the seq it pushed. */
    seq: v.number(),
    /** When the latest change was recorded (ms). */
    changedAt: v.number(),
    /**
     * NEO-481 — a photo of this card changed: the BSC drain uploads the card's
     * photo even over an existing seller photo. Only `true` is stored; the
     * upsert sets it and never clears it, and the row's delete at its `seq`
     * takes it away.
     */
    refreshPhotos: v.optional(v.literal(true)),
    /**
     * NEO-481 — BSC runs that tried this card's photo refresh and could not
     * finish it. At `MAX_PHOTO_REFRESH_ATTEMPTS` the drain drops the refresh
     * and records a listing problem, so a refresh that keeps failing never
     * retries forever. A new photo change starts the count again.
     */
    refreshAttempts: v.optional(v.number()),
  })
    // The hook's upsert (all three, `.unique()`), and nothing else.
    .index("by_owner_platform_card", ["ownerId", "platform", "cardId"])
    // The drainer: "anything pending?" and "next variant" (prefix owner +
    // platform, take 1), then that variant's rows (all three). The per-user
    // test reset (prefix ownerId).
    .index("by_owner_platform_variant", ["ownerId", "platform", "variantId"])
    // The Sync status tab's "queued for the next sync", oldest first (prefix
    // owner + platform, capped `take`).
    .index("by_owner_platform_changed", ["ownerId", "platform", "changedAt"]),

  /**
   * ── NEO-370: how one variant's last push to one platform went ────────────
   *
   * One row per (owner, variant, platform), made by the variant's first sync
   * and patched by every run after it. A SUMMARY, never a mirror: the counts
   * and problems of the last run, not the listings, and no run log (the last
   * result per set only). The Sync status tab lists the most recent ones
   * (`listingSync.syncStatus`, capped, `problems` hydrated for the first few
   * only; the rest on demand through `syncSetProblems`). `problems` is capped,
   * the true count in `problemsTotal` (the `selectorSyncStatus.unlinked`
   * rule); the drainer reads and writes it once per variant.
   *
   * `status` with a lease is the per-variant lock that stops two drainers
   * (a drain kicked by the cron and one kicked by a Sync) running one variant
   * at once: a run claims the row by writing `running`, a fresh `leaseToken`
   * and `leaseExpiresAt`; it finishes by writing `idle` or `error` and
   * dropping both. A `running` row past `leaseExpiresAt` is a run that died
   * and may be reclaimed. `leaseToken` is server-minted and never returned to
   * a client (the `userProfiles.siteCredentials.lockToken` rule): a public
   * reader strips it.
   *
   * `conditionsPushed` is every platform condition string NB has ever posted
   * for this variant (BSC: one sheet per condition). Every BSC run reads the
   * conditions NB's copies map to now plus these, and nothing else, so a row
   * NB once listed under a condition it no longer uses is still found and
   * corrected (NEO-475: no run reads the whole era any more, a first sync or
   * a Sync press included, so stock NB never listed under is left alone). A
   * run adds the conditions it is about to list under BEFORE its first PUT
   * (`listingDrain.recordConditionsPushed`), so a run that dies mid-push still
   * leaves the record; `finishVariant` adds the rest. Only ever grows; small
   * (BSC has 4 modern and 10 vintage conditions). ABSENT `lastSuccessAt` means
   * the variant has never synced cleanly. eBay's first run, and its first run
   * after a Sync press (`resyncRequestedAt` later than `lastRunAt`, see
   * `listingSync.syncVariant`), reads every card of the variant.
   *
   * `lastError` is an NB-written sentence, truncated by the writer; never a
   * raw platform response body (it can echo the request, and this row is
   * client-readable).
   */
  marketplaceListingSyncs: defineTable({
    ownerId: v.string(),
    variantId: v.id("selectorOptions"),
    platform: listingPlatformValidator,
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("error")),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    lastRunAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    /**
     * The last finished run: rows NB holds a count for (`listed`), rows the
     * push changed (`pushed`), rows set to 0 because NB holds none for sale
     * (`zeroed`), and cards refused by the pre-flight (`skipped`).
     * Absent until the first run finishes.
     */
    counts: v.optional(
      v.object({
        listed: v.number(),
        pushed: v.number(),
        zeroed: v.number(),
        skipped: v.number(),
      }),
    ),
    /**
     * NEO-749 (MySlabs): how many of the run's cards sat under the owner's
     * minimum price. One summary number, never a per-card problem (Jason: one
     * line on Sync status). Top level, not in `counts`, which two writers
     * copy field by field. Absent on every other platform's run.
     */
    belowMinimum: v.optional(v.number()),
    /**
     * At most 200 (the writer caps; `problemsTotal` holds the true count).
     * `cardId` is absent only for a platform row NB cannot tie to a card
     * (then `platformCardId` names it, server-side only: no public reader
     * returns it). `detail` is a short NB-written sentence or, on a
     * `rejected` card, the marketplace's own one-line reason, sanitised and
     * capped at 160 (`lib/refusalDetail`; NEO-762); never a raw
     * marketplace value.
     */
    problems: v.array(
      v.object({
        cardId: v.optional(v.id("cardChecklist")),
        platformCardId: v.optional(v.string()),
        reason: listingProblemReasonValidator,
        detail: v.optional(v.string()),
        /** NEO-979 — the copy a `sharedTitle`, `noPrice` or `noPhoto` (NEO-973) hold is about (`cardListedOn.sharedTitleCopy`). */
        copyId: v.optional(v.id("collectionCopies")),
        /**
         * NEO-982 — this refusal left a listing offering more than NB holds, so
         * it is flagged on its link row (`stuck`). The dashboard shows it there
         * (`stuckListings.mine`), and `syncAlerts` leaves this line out.
         */
        stillUp: v.optional(v.literal(true)),
      }),
    ),
    problemsTotal: v.optional(v.number()),
    conditionsPushed: v.array(v.string()),
    /**
     * The last Sync press that asked for a full read (`listingSync.syncVariant`
     * does not stamp a press within a minute of this one: that press only runs
     * the drain for a change no recent drain has tried, or is ignored). The
     * variant's next eBay run reads every card while this is later than
     * `lastRunAt` (the claim stamps `lastRunAt`, so one run); a BSC run reads
     * what any run reads (NEO-475).
     */
    resyncRequestedAt: v.optional(v.number()),
    /**
     * NEO-415 — the run's steps, in run order, so the Sync status tab can tick
     * them off as they land. The claim starts an empty ledger; the drainer
     * writes the plan and flips one step per small write (`working` → `done`),
     * appending steps it learns later and dropping ones the run turns out not
     * to need. The finish drops every step still `waiting`; a failed run ends
     * with the step it died on `failed`; a clean run with nothing to do ends
     * on its one `check` step (`listingDrain.finishVariant`). Kept as the last
     * run's ledger until the next claim replaces it. Small (a vintage BSC run
     * is ~22 steps).
     */
    progress: v.optional(listingSyncProgressValidator),
    lastUpdated: v.number(),
  })
    // The drainer's claim and a Sync press (all three, `.unique()`); a
    // variant's rows across platforms (prefix owner + variant); the per-user
    // test reset (prefix ownerId).
    .index("by_owner_variant_platform", ["ownerId", "variantId", "platform"])
    // The Sync status tab: one platform's sets, most recent run first
    // (prefix owner + platform, order desc, capped `take`).
    .index("by_owner_platform_run", ["ownerId", "platform", "lastRunAt"])
    // NEO-759: the listed-total recount walk only (`listedTotals.recountPage`):
    // one platform's records in variant order, so a page's cursor is a variant
    // id. `by_owner_platform_run` can't serve it (`lastRunAt` moves while the
    // walk pages); `by_owner_variant_platform` splits platforms across a page.
    .index("by_owner_platform_variant", ["ownerId", "platform", "variantId"]),

  /**
   * ── NEO-370: one collector's standing with one listing platform ──────────
   *
   * One row per (owner, platform). Revision 5 (Jason, 2026-11-01: "If you
   * have credentials you are syncing"): a saved sign-in for the platform's
   * site IS listing. The row is made when that sign-in is saved
   * (`userProfile.updateSiteCredentialStatus` → `listingSync.setUpListing`;
   * a save while the platform is paused sets up too, and nothing reaches the
   * platform until the pause lifts), or, for a sign-in saved before this
   * rule, by the order-poll cron's one-time pass over saved sign-ins
   * (`listingSync.setUpSavedSignInsPage`, done once `listingBackfillState`
   * says so), and then kept:
   * never deleted by the app (the per-user test reset and the global drain
   * clear it). It holds no credential; the token is read through
   * `credentials` as for every marketplace call, and the pause switch
   * (`marketplacePause`) is honoured there and by the poll, Sync and setup.
   * There is no per-platform switch, no Start button and no pause: every
   * card in a listed box lists on every platform the collector has a saved,
   * unpaused sign-in for.
   *
   * Read through `listingOutbox.pushesCounts` / `pollsSales` (one rule):
   *   - `listingStartedAt` is when the saved sign-in started listing (the
   *     "since" the Profile shows). NB pushes counts AND polls orders only
   *     while it is set, the row is not dormant and no test marker is set.
   *     Saving the sign-in stamps it (again, on every save that starts
   *     listing; it also names the walk that queues the owner's boxes, so a
   *     walk from an earlier save stands down). Removing the sign-in clears
   *     it (`listingOutbox.stopListingForSite`).
   *   - `dormant` is NB's: set when the platform can't be used for this owner
   *     at all, and it stops BOTH the poll and the drain.
   *       `noCredentials`: the owner's saved sign-in was removed
   *       (`userProfile.removeSiteCredentialStatus`, which also clears
   *       `listingStartedAt` and the queue); cleared when it is saved again.
   *       `sellerConflict`: another NB owner already lists from the same
   *       platform seller account (`platformAccountId`); checked again, and
   *       cleared when the conflict is gone, each time the sign-in is saved.
   *   - `testListingOff` is the E2E marker: an account the testing seed
   *     signed in WITHOUT asking for listing (`testing.seedMyTestCredentials`
   *     with `listing` false), so the suite's accounts never push to a real
   *     marketplace unless a spec asks. Written ONLY by the testing seed
   *     (testing deployments only); no product path reads it except through
   *     `pushesCounts`, and a real save through the product UI clears it.
   *   - `enabled` is RETIRED (Revision 3's per-platform switch). Never read
   *     or written; kept optional only because preview deployments hold rows
   *     carrying it, and removing a field with rows present fails the deploy.
   *
   * `platformAccountId` is the platform seller account this owner lists from
   * (BSC: `sellerProfile.sellerId`), stamped when it is first known (at
   * setup from the profile, or by the drainer before its first PUT), never
   * on a row held back by a conflict. One NB owner per seller account:
   * setup, and the drainer, refuse an account another owner's row holds
   * while that row LISTS (`listingOutbox.sellerAccountHolder`); a stopped,
   * dormant or marked row holds nothing, so two owners can never lock each
   * other out.
   *
   * Order poll: `orderCursorAt` is the newest order date seen. The 15-minute
   * cron lists non-dormant owners on `by_platform_dormant_polled` and polls
   * the listing ones (a row not listing, the test marker's, is stamped and
   * skipped; nothing is read while the platform is paused)
   * (never-polled first, then oldest poll), and each owner's poll reads order
   * history newer than the cursor across ALL statuses, so an order that ships
   * within the 15 minutes is still caught. While the owner's credentials need
   * a fresh sign-in, the poll runs at most hourly (`reauthPollAt`), so a dead
   * session is not logged into every tick.
   *
   * Drain triggers (no timer): a Sync press (`listingSync.syncVariant`), an
   * intake run the collector closed with "Done adding photos" once it is
   * settled, the end of the walk a saved sign-in starts, and the 15-minute cron (after each
   * owner's poll). The Sync status tab reads `drainLeaseToken` (never
   * returned) / `drainLeaseExpiresAt` as "a sync is running now". Each kick schedules the drainer at once and stamps
   * `drainScheduledAt` only when no drain is scheduled or running; a kick
   * that lands while a drain runs sets `drainRequested`, and that drain's
   * release runs the next one at once. `drainLeaseToken` /
   * `drainLeaseExpiresAt` are held while a drain runs, so two kicks never run
   * two drains. The hook READS this row on every box write, so the drainer
   * writes it as little as it can: claim once, release once, per-variant
   * progress on `marketplaceListingSyncs`. `drainLeaseToken` never reaches a
   * client.
   */
  marketplaceListingStates: defineTable({
    ownerId: v.string(),
    platform: listingPlatformValidator,
    orderCursorAt: v.optional(v.number()),
    lastPolledAt: v.optional(v.number()),
    lastPollError: v.optional(v.string()),
    drainScheduledAt: v.optional(v.number()),
    drainLeaseToken: v.optional(v.string()),
    drainLeaseExpiresAt: v.optional(v.number()),
    /**
     * NEO-1098: set while the lease above is held by a price read
     * (`priceGuide.claimPriceRead`), not a drain: no sync is running, and its
     * release stamps no `lastDrainAt`. Absent for a drain.
     */
    drainLeaseFor: v.optional(v.literal("prices")),
    /**
     * NEO-1098: set on a BuySportsCards row when a price read ended because the
     * marketplace was not answering, cleared when it next answers. No price
     * read calls it until a minute after `failedAt` (`priceGuide`). `again`:
     * the second failure in a row, so the wait is just over five minutes and
     * only something queued since asks again.
     * `readDue`: a read is already scheduled for the end of that minute.
     * It also holds the time a read was put off to because the shared call gate
     * was not clear: no read of this seller's failed, and `failedAt` is a minute
     * before that time. A drain and a Sync never read it.
     */
    priceHold: v.optional(v.object({ failedAt: v.number(), again: v.boolean(), readDue: v.boolean() })),
    /**
     * NEO-555: held while one poll of this owner's orders runs, so the cron's
     * poll and the testing "poll now" never overlap (`listingSales.claimPoll`).
     * A poll that died holding it is replaced once `pollLeaseExpiresAt` passes.
     */
    pollLeaseToken: v.optional(v.string()),
    pollLeaseExpiresAt: v.optional(v.number()),
    /**
     * NEO-1118 (eBay only): when the next poll asked for by an order notice is
     * due (ms). While it is in the future, further notices are covered by that
     * run (`listingSales.requestEbayNudge`). Never cleared: a past value means
     * nothing is pending.
     */
    pollNudgeAt: v.optional(v.number()),
    /** A kick landed while a drain ran: its release runs the next one at once. */
    drainRequested: v.optional(v.boolean()),
    /**
     * NEO-433: the drain run a kick just scheduled, until a run claims. Only
     * the run handed `drainKickToken` is the one `drainKickFnId` names, and its
     * claim starts `listingDrain.watchDrainRun` on that function's own record.
     */
    drainKickToken: v.optional(v.string()),
    drainKickFnId: v.optional(v.id("_scheduled_functions")),
    /**
     * NEO-433: when the platform recorded the lease holder's function as over
     * without a release. The lease stands only through the grace after it
     * (`DRAIN_DEATH_GRACE_MS`); nothing reads the run as running meanwhile.
     */
    drainRunDeadAt: v.optional(v.number()),
    /**
     * When the last claimed drain released, whether it succeeded or failed. A
     * refused claim never stamps it. `listingSync.syncVariant` reads it: a row
     * no newer than this was already tried, so it waits out the minute.
     */
    lastDrainAt: v.optional(v.number()),
    /** RETIRED (Revision 3's switch): never read or written; see the table comment. */
    enabled: v.optional(v.boolean()),
    /** When the saved sign-in started listing; absent = not listing (see the table comment). */
    listingStartedAt: v.optional(v.number()),
    /** E2E only: the testing seed signed this account in without listing (see the table comment). */
    testListingOff: v.optional(v.boolean()),
    /** NB stopped both poll and drain; see the table comment. */
    dormant: v.optional(v.union(v.literal("noCredentials"), v.literal("sellerConflict"))),
    /** The platform seller account this owner lists from (BSC seller id). */
    platformAccountId: v.optional(v.string()),
    /**
     * NEO-749 (MySlabs): ms. The platform answered 429 and named when to come
     * back ("Expected available in N seconds", else 15 minutes). `claimDrain`
     * and the poll refuse until then; Sync status shows it. Written on a 429
     * only; an old value is simply in the past (cleared lazily).
     */
    throttledUntil: v.optional(v.number()),
    /**
     * NEO-483 (BSC only): the owner's background seller-account read
     * (`bscSellerId.ts`). `token` names the chain (a tick whose token no
     * longer matches stands down); `startedAt` is when the chain began.
     * RUNNING while `endedAt` is unset: older than
     * `BSC_SELLER_ID_FETCH_STALE_MS` it reads as stale and a new chain
     * replaces it. ENDED once `endedAt` is set, with `endReason`: "gaveUp"
     * (every read failed), "noSellerProfile" (BSC answered with no seller
     * profile) or "stopped" (a tick found the owner no longer listing, BSC
     * paused, the owner signed out, or no token). An ended chain is kept so
     * renewals and drain claims wait `BSC_SELLER_ID_FETCH_COOLDOWN_MS` (only
     * the 60 s floor after "stopped") and even a user action waits
     * `BSC_SELLER_ID_FETCH_USER_RETRY_MS`. Cleared only when the account is
     * known (it lands, or a tick finds it stored). Holds no marketplace value.
     */
    sellerIdFetch: v.optional(
      v.object({
        token: v.string(),
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
        endReason: v.optional(v.union(v.literal("gaveUp"), v.literal("noSellerProfile"), v.literal("stopped"))),
      }),
    ),
    /** When the poll last ran while the owner's credentials needed a fresh sign-in. */
    reauthPollAt: v.optional(v.number()),
    /**
     * NEO-520: which version of the platform's order read this row is caught
     * up to (absent = 1). While it is below the platform's
     * (`ORDER_READ_VERSION` in `listingSales.ts`), the poll reads from the
     * earlier of the cursor and the platform's floor (eBay only) until a read
     * completes or the catch-up runs out; the stored cursor never moves back.
     * New rows are stamped at insert (`listingSync`). Never lowered.
     */
    orderReadVersion: v.optional(v.number()),
    lastUpdated: v.number(),
  })
    // Get-or-create and the drainer's claim (both fields, `.unique()`); the
    // hook's "which platforms does this owner list on" (prefix ownerId), and
    // the per-user test reset.
    .index("by_owner_platform", ["ownerId", "platform"])
    // The order-poll cron: one platform's non-dormant owners (`dormant`
    // absent), never-polled first (an absent `lastPolledAt` sorts before
    // every number), then oldest poll.
    .index("by_platform_dormant_polled", ["platform", "dormant", "lastPolledAt"])
    // One NB owner per seller account: who else holds this account.
    .index("by_platform_account", ["platform", "platformAccountId"]),

  /**
   * ── NEO-759: one collector's listed total on one listing platform ────────
   *
   * The Sync status tab's "Listed now" number: the sum of `counts.listed`
   * over the owner's `marketplaceListingSyncs` records on that platform, kept
   * as a running total so the subscribed read is one point read instead of a
   * walk. `listingDrain.finishVariant` moves it by each ok finish's delta
   * (`listedTotals.applyListedDelta`); a recount from the records
   * (`listedTotals.startListedRecount`) builds it when it is missing and
   * repairs it when it would go negative.
   *
   * Its own table, not fields on `marketplaceListingStates`: the hook reads
   * that row on every box write, and the drainer keeps its writes to it
   * minimal (see above). A recount's progress (`recount`) lives here too, so
   * the state row is never written by it.
   *
   * Never a source of truth: the records are. A user-facing number only.
   * `listed` is absent until the first recount finishes (the read falls back
   * to the sum of the records it already reads). The eBay purge deletes the
   * eBay row; the per-user test reset and the global reset clear them.
   */
  marketplaceListedTotals: defineTable({
    ownerId: v.string(),
    platform: listingPlatformValidator,
    /** Σ `counts.listed` over the owner's records on this platform; absent until the first recount finishes. */
    listed: v.optional(v.number()),
    /** When the last recount finished. */
    countedAt: v.optional(v.number()),
    /**
     * A recount in progress: its `token` (a stale continuation stops), the last
     * variant it has summed (`afterVariantId`, absent before the first page),
     * the running `sum` of the records up to there, and when it started. A
     * finish of a record at or before the cursor adds its delta to `sum` too.
     */
    recount: v.optional(
      v.object({
        token: v.string(),
        afterVariantId: v.optional(v.id("selectorOptions")),
        sum: v.number(),
        startedAt: v.number(),
      }),
    ),
    lastUpdated: v.number(),
  })
    // The hook's point read (`.unique()`), the tab's read, the recount, the
    // eBay purge and the per-user test reset (prefix ownerId).
    .index("by_owner_platform", ["ownerId", "platform"]),

  /**
   * ── NEO-370: deployment-wide listing backfill state ──────────────────────
   *
   * One row per finished one-time listing backfill, by fixed `key`. Today the
   * only key is "savedSignInsSetUp": the order-poll cron's pass that sets up
   * marketplace sign-ins saved before Revision 5 (when saving made no
   * `marketplaceListingStates` row) records itself done here after a full
   * pass that left nothing to set up (`listingSync.setUpSavedSignInsPage`),
   * and the cron (`listingSales.pollAll`) starts it only while no row exists.
   * Every save since sets itself up, so the pass never needs to run again.
   *
   * Its own table for the reason `preprocessWarmupState` has one: no existing
   * table is deployment-wide state, and a singleton bolted onto one would sit
   * among rows of a different shape. Holds no user data; the per-user test
   * reset never touches it.
   */
  listingBackfillState: defineTable({
    key: v.string(),
    doneAt: v.number(),
  }).index("by_key", ["key"]),

  /**
   * ── NEO-370: one order a collector received on a platform ────────────────
   *
   * One doc per (owner, platform, orderId), upserted by the order poll from
   * the platform's order history. The Sales screen lists them (read-only:
   * order no., date, status, items, totals). The seller can link an order to
   * the postage label that ships it (`labelPurchaseId`, NEO-800).
   *
   * THE IDEMPOTENCY RECORD for applying a sale to NB: applying one item
   * (lowering the oldest matching box copy, the SKU's box preferred) and
   * flipping its `applied` happen in the SAME mutation, so a poll that reads
   * the order again, or two polls racing, can never take a sold card off
   * twice. A re-poll updates `status` and `totals` and never resets
   * `applied`. A sale applied here is a box-side change like any other, so
   * the hook queues the card for every platform (`listingOutbox`). The copy
   * lowered is a box copy in a LISTED box, or one in the box the SKU names
   * (a listing pushed before that box was set to in-person).
   *
   * NO BUYER PII, ever: no name, address, email or phone, not even
   * transiently on the row. The poll projects the platform's order to these
   * fields before anything is stored.
   * The pull list and shipping come later
   * and will decide then where (and whether) a ship-to lives.
   * NEO-831: an in-person sale (`platform: "inPerson"`, a buyer's tap through
   * a card-show sticker) follows the same rule. The only buyer-originated
   * values are the random cart id (`orderId`), the sticker tokens, the
   * quantities, the payment method and the agreed total: no name, handle,
   * email, phone, IP or device id, ever.
   *
   * `orderId` is the platform's internal id (the lookup key); `orderNo` is
   * the number the platform shows the seller (displayed). `status` is the
   * platform's status string, verbatim. Money is integer cents; each total
   * is absent when the platform did not report it.
   *
   * Items: `platformCardId` is the platform's card id (BSC: `card.id`; eBay:
   * the line's `legacyItemId`) and `sellerSku` the SKU NB pushed (it carries
   * the NB card id and box); the poll resolves `cardId` from them, checked
   * against the card's `platformData.<platform>.ref` (a point read, the
   * exactly-one guard; eBay checks NB's link row for the SKU instead).
   * `condition` is the platform's condition string (eBay: the SKU's bucket on
   * an NB line, `""` on a line that is not NB's). An order's items are
   * well under Convex's 8,192-element array cap in practice; the poll refuses
   * (and reports) an order that is not.
   *
   * NEO-520 — eBay stores every readable line, NB's or not; a line with no NB
   * SKU is refused as unmatched and lowers nothing. An eBay order with no NB
   * line is stored only when placed on or after the state row's floor
   * (`listingSales.ebayOrdersFloor`); one with an NB line is stored whatever
   * its date.
   */
  marketplaceSales: defineTable({
    ownerId: v.string(),
    platform: salePlatformValidator,
    orderId: v.string(),
    orderNo: v.string(),
    orderDate: v.number(),
    status: v.string(),
    totals: v.object({
      subtotalCents: v.optional(v.number()),
      shippingCents: v.optional(v.number()),
      feesCents: v.optional(v.number()),
      netCents: v.optional(v.number()),
      totalCents: v.optional(v.number()),
      /**
       * NEO-903 — what eBay reports refunded on the order (done refunds only).
       * eBay's total is never lowered by it. Written only when above zero;
       * readers treat absent as 0.
       */
      refundedCents: v.optional(v.number()),
    }),
    items: v.array(
      v.object({
        platformCardId: v.string(),
        cardId: v.optional(v.id("cardChecklist")),
        condition: v.string(),
        quantity: v.number(),
        /** Per copy, integer cents. */
        priceCents: v.number(),
        sellerSku: v.optional(v.string()),
        applied: v.boolean(),
        appliedAt: v.optional(v.number()),
        problem: v.optional(saleItemProblemValidator),
        /** `oversold` only: how many sold that NB held no copy for. */
        shortBy: v.optional(v.number()),
        /**
         * NEO-500 — where the apply took this item's copies from, one entry
         * per box copy lowered, in the order taken (capped at
         * `MAX_PICK_FROM`, `lib/pickLines.ts`). A snapshot for the Pick List
         * (the copy may be gone or moved since): its box, slot and the
         * copy's condition, grade and serial as they were. Written by the
         * apply only; absent on an item applied before NEO-500, not
         * applied at all, or past the sale's `MAX_FROM_PER_SALE` entries
         * (the line then shows "Box not recorded"). A re-poll never touches it.
         */
        from: v.optional(v.array(saleItemFromValidator)),
        /**
         * NEO-500 — after the apply no box copy of this card remained (the
         * collector pulled the last ones). Only `true` is stored. Unset when
         * the copy read was truncated, so it never claims what it did not see.
         */
        lastOnes: v.optional(v.literal(true)),
        /**
         * NEO-500 — when the collector marked this item pulled on the Pick
         * List (`pickList.setPulled`). Absent = not pulled. A re-poll keeps it.
         */
        pulledAt: v.optional(v.number()),
        /**
         * NEO-509 — the card as the platform described it
         * (`saleItemListedValidator`). Written when the line is stored; a
         * re-poll that reads one replaces it, a re-poll that reads none keeps
         * the old one. Not part of the line's key (`lib/pickLines.saleItemKey`),
         * so line ids do not move. Absent on a line past the sale's
         * `MAX_LISTED_BYTES_PER_SALE` budget (`listingSales.ts`).
         */
        listed: v.optional(saleItemListedValidator),
      }),
    ),
    /**
     * NEO-500 — this order has an item still to pull (applied or refused as
     * unmatched/linkMismatch, no `pulledAt`) and has not shipped or been
     * cancelled. Only `true` is stored; none open is ABSENT, written as an
     * explicit `undefined` because a patch merges. Recomputed by every write
     * to the items or status (`lib/pickLines.pullOpenOf`).
     */
    pullOpen: v.optional(v.literal(true)),
    /**
     * NEO-800 — the postage label this order ships on, set by the seller
     * (`shipping.setLabelOrders`, or at purchase `shipping.linkOrdersAtPurchase`).
     * One field per sale, so "an order sits on at most one label" holds by
     * construction; a label carries several orders through `by_label`.
     * Absent = on no label. The order poll PATCHES the row and never replaces
     * it, and its patch never names this field, so a re-poll keeps the link.
     * The per-user test reset deletes sales and keeps labels, so it leaves no
     * dangling id behind. The owner of a linked label is the sale's `ownerId`:
     * every writer checks it, and the buyer's read re-checks it.
     */
    labelPurchaseId: v.optional(v.id("labelPurchases")),
    /**
     * NEO-810 — the shipments the marketplace reports for this order
     * (`saleShipmentValidator`), at most 5 (enforced in code). A re-read that
     * carries shipments replaces them; a re-read without them keeps the stored
     * ones (the `items[].listed` rule), so the poll's patch names this field
     * only when the read carried it. Absent = none reported yet.
     */
    shipments: v.optional(v.array(saleShipmentValidator)),
    /**
     * NEO-903 — eBay rows only: the upper-cased tracking number of the first
     * shipment, so orders of one owner that ship on the same label are read as
     * one order (`lib/saleGroups`). Recomputed by every eBay write in
     * `recordOrderCore` from the merged shipments (the fresh read's when it
     * has any, else the stored ones). Never set for bsc, myslabs or inPerson,
     * never returned to a client (it is a tracking number), never queried
     * with an absent value. Optional for good: no backfill (the eBay order
     * read version re-reads stored rows).
     */
    shipGroupKey: v.optional(v.string()),
    /**
     * NEO-810 — the buyer's order page, `/track/<token>`, printed as a QR
     * sticker INSIDE the envelope. A BEARER CREDENTIAL with the same shape and
     * rules as `labelPurchases.scanPageToken` (16 random bytes, 22 base64url
     * characters, `shipmentTracking.newScanPageToken`): never a Convex id or an
     * order number, never logged, never returned to a client except to the
     * owner who prints it (`publicTracking.scanPage` reads it only as the
     * index key). A separate credential from the label's token: it opens this
     * one order and, for an eBay order, the eBay orders of the same owner that
     * share its `shipGroupKey` and were placed within 30 days of one another
     * (NEO-903); never the label's other orders. Minted at insert
     * (`recordOrderCore`) and lazily on the first Print QR press for a row
     * that has none; never rewritten once set. Optional for good: no backfill.
     */
    trackPageToken: v.optional(v.string()),
    /**
     * NEO-831 — in-person sales only. The buyer's tapped payment method, the
     * stack's list subtotal (whole-dollar prices x quantity, before an offer),
     * and when an unconfirmed sale lapses. `expiresAt` is absent on a sale
     * the seller's own tap applied at once. No buyer field, ever.
     */
    inPerson: v.optional(
      v.object({
        method: inPersonPaymentMethodValidator,
        listCents: v.number(),
        expiresAt: v.optional(v.number()),
      }),
    ),
    firstSeenAt: v.number(),
    lastUpdated: v.number(),
  })
    // The poll's upsert (all three, `.unique()`).
    .index("by_owner_platform_order", ["ownerId", "platform", "orderId"])
    // The Sales screen, every platform, newest first, paginated (prefix
    // ownerId, order desc); the per-user test reset (prefix ownerId).
    .index("by_owner_date", ["ownerId", "orderDate"])
    // NEO-500 — the Pick List: the owner's orders with something to pull
    // (prefix ownerId + pullOpen `true`; absent is the other value), oldest
    // or newest order first.
    .index("by_owner_pull_open", ["ownerId", "pullOpen", "orderDate"])
    // NEO-800 — the orders on one label (the buyer's packing list, Label
    // History). The owner is checked in code, never trusted from the index.
    .index("by_label", ["labelPurchaseId"])
    // NEO-810 — the buyer's order page: `publicTracking.scanPage` looks a
    // shape-checked token up here (`.first()`) after a miss on
    // `labelPurchases.by_scan_page_token`; `orderSticker.forSale` never needs
    // it (it reads the row by id). Never queried with an absent value.
    .index("by_track_page_token", ["trackPageToken"])
    // NEO-903 — the eBay orders of one owner on one tracking number (eq all
    // three; take MAX_SHIP_GROUP + 1). Never queried with an absent key.
    .index("by_owner_platform_ship_group", ["ownerId", "platform", "shipGroupKey"])
    // NEO-831 — an owner's in-person sales waiting for confirmation: the
    // pending cap (eq owner, "inPerson", "PENDING"; take cap+1), the Sales
    // screen's Waiting section and the dashboard's confirm action (same eq,
    // order desc, small take).
    .index("by_owner_platform_status_date", ["ownerId", "platform", "status", "orderDate"]),

  /**
   * ── NEO-831: a card-show price sticker's token ───────────────────────────
   *
   * A sticker means "this card from this seller", looked up live. The row
   * holds only the key: it never stores a price, a count or a copy id, so
   * nothing in it can go stale (product rule 9), and it is never patched
   * after insert. `grader` and `cert` are both absent (the raw sticker for
   * this owner and card) or both present (one slab, by its cert).
   *
   * `token` is 9 random bytes, 12 base64url characters (72 bits), printed on
   * the sticker. It is not a bearer credential for anything private: it names
   * a card the seller put on a table, so it only has to stop enumeration. The
   * scan resolves it globally (`by_token`) so a username change never breaks
   * a printed sticker; the token's `ownerId` decides whose card it is. Catalog
   * cards only, never a `privateCards` id. Written only by
   * `convex/saleStickers.ts`.
   */
  saleStickers: defineTable({
    ownerId: v.string(),
    token: v.string(),
    cardId: v.id("cardChecklist"),
    grader: v.optional(stickerGraderValidator),
    cert: v.optional(v.string()),
  })
    // The scan, the stack, the record and mint's collision check.
    .index("by_token", ["token"])
    // Mint's idempotency (all four, `undefined` for a raw sticker), the
    // per-card read (prefix owner, card) and the per-user reset (prefix owner).
    .index("by_owner_card_grader_cert", ["ownerId", "cardId", "grader", "cert"]),

  /**
   * ── NEO-831: a dealer's own sticker caption ─────────────────────────────
   *
   * The line under the QR code on a dealer's price stickers is the catalog
   * card's `stickerCaption`; this row is that dealer's override of it, for
   * their own stickers only (Jason: "ability for a dealer to override the
   * default value"). One row per (owner, card); a blank save deletes it, so
   * the card's caption shows again. Never longer than 20 characters
   * ("do not allow any saves over 20"). Catalog cards only, and only a dealer
   * who holds a copy can write one. Written only by
   * `convex/stickerCaptions.ts`; mint reads it (`convex/saleStickers.ts`).
   */
  stickerCaptions: defineTable({
    ownerId: v.string(),
    cardId: v.id("cardChecklist"),
    caption: v.string(),
    lastUpdated: v.number(),
  })
    // The read, the write and the per-user reset (prefix owner).
    .index("by_owner_card", ["ownerId", "cardId"]),

  /**
   * ── NEO-415: one collector's eBay listing settings ──────────────────────
   *
   * One row per owner, made by the first Connect press (`ebayConnect
   * .beginConnect`) or the first settings save, and patched after. NB's own
   * choices about HOW cards list on the collector's eBay account; never a
   * copy of eBay data. The policy ids are the collector's OWN eBay business
   * policies (Account API), picked on /profile/ebay; their names are read live
   * when the page opens, so nothing here goes stale when the seller renames
   * one on eBay. Two shipping slots: `fulfillmentPolicyUnder20Id` for a card
   * priced under $20.00 and `fulfillmentPolicy20PlusId` for $20.00 and up
   * (eBay Standard Envelope only covers items under $20, so a policy whose
   * only domestic service is the envelope is refused for the $20+ slot when
   * saved, `lib/ebayListing.policyFitness`).
   *
   * Listing needs all four policies and a ship-from location: until then the
   * drain refuses with `setupIncomplete` (`listingDrain.claimDrain`), so
   * nothing reaches eBay half-configured. `location` is what the collector
   * typed; it is pushed to eBay as the inventory location
   * `merchantLocationKey` when saved (`ebayConnect.saveLocation`) and only
   * stored once eBay took it. `bestOffer` absent means ON (the default).
   * `cardWeightOz` is the collector's "weight of a single card", whole
   * ounces 1–3 (`ebayConnect.setCardWeight`; Standard Envelope tops out at
   * 3 oz); absent means 1. It is the weight of the letter package every card
   * under $20 lists with (`lib/ebayListing.ebayPackageFor`); $20 and up ships
   * in a 6 oz mailer whatever it says.
   *
   * `connectNonce` / `connectNonceAt` are the OAuth `state` of the Connect
   * press in flight: server-minted, single-use, short-lived, and never
   * returned to a client (`connectionState` strips them).
   */
  ebaySellerSettings: defineTable({
    ownerId: v.string(),
    fulfillmentPolicyUnder20Id: v.optional(v.string()),
    fulfillmentPolicy20PlusId: v.optional(v.string()),
    paymentPolicyId: v.optional(v.string()),
    returnPolicyId: v.optional(v.string()),
    /** The inventory location key NB created on the seller's account (fixed per owner). */
    merchantLocationKey: v.optional(v.string()),
    location: v.optional(
      v.object({
        postalCode: v.string(),
        city: v.string(),
        stateOrProvince: v.string(),
      }),
    ),
    /** Absent = on. */
    bestOffer: v.optional(v.boolean()),
    /** Whole ounces 1–3; absent = 1 (`lib/ebayListing.EBAY_DEFAULT_CARD_WEIGHT_OZ`). */
    cardWeightOz: v.optional(v.number()),
    /** The connected seller's eBay username, for display only (eBay's; may change). */
    ebayUsername: v.optional(v.string()),
    /** When the current eBay connection was made. */
    connectedAt: v.optional(v.number()),
    connectNonce: v.optional(v.string()),
    connectNonceAt: v.optional(v.number()),
    /**
     * NEO-1124: whether the Connect attempt `connectNonce` names asked eBay
     * for the shipping scope. Kept with the attempt, since the switch may
     * change before eBay sends the collector back. Cleared with the nonce.
     */
    connectAsksShipped: v.optional(v.boolean()),
    /**
     * NEO-1124: when the current connection was granted the shipping scope
     * (a Connect that asked for it succeeded). Absent: it was not, so no
     * shipped-order subscription is made.
     */
    shippedConsent: v.optional(v.number()),
    /**
     * The latest "Set me up" run, step by step, so the page can tick each
     * policy off as eBay answers (`ebayConnect.createStandardPolicies`). One
     * run at a time: `runId` is the writer's guard (a stale run writes
     * nothing), `startedAt` orders runs. NB's own words (labels are NB's
     * policy names); nothing reads it but the page.
     */
    setupProgress: v.optional(ebaySetupProgressValidator),
    lastUpdated: v.number(),
  })
    // Every read and write is one owner's row (`.unique()`); the per-user test
    // reset and the account-deletion sweep too.
    .index("by_owner", ["ownerId"]),

  /**
   * ── NEO-749: one owner's MySlabs listing settings ───────────────────────
   *
   * One row per owner who connected MySlabs (like `ebaySellerSettings`).
   * The API key itself is never here: it lives only in Secret Manager, behind
   * the browser service. Every setting is optional and its absence is its
   * default, applied by `lib/myslabsListing`: `minimumCents` absent = $10
   * (1000), `allowOffers` absent = ON, `shippingCents` absent = 0,
   * `minimumOfferPercent` (whole percent of the price, 1-100) absent = 70.
   *
   * `webhookToken` is the 43-character base64url secret in the owner's
   * MySlabs webhook URL (`/webhooks/myslabs/<token>`): owner-only, plain like
   * `easypostWebhooks.urlToken`. Disconnect clears it; Replace key keeps it.
   * No account key here: that is `userProfiles.marketplaceAccountIds`.
   */
  myslabsSellerSettings: defineTable({
    ownerId: v.string(),
    minimumCents: v.optional(v.number()),
    allowOffers: v.optional(v.boolean()),
    shippingCents: v.optional(v.number()),
    minimumOfferPercent: v.optional(v.number()),
    webhookToken: v.optional(v.string()),
    connectedAt: v.optional(v.number()),
    lastUpdated: v.number(),
  })
    // Every read and write is one owner's row (`.unique()`); the per-user test
    // reset too.
    .index("by_owner", ["ownerId"])
    // The webhook: the URL's token names the owner.
    .index("by_webhook_token", ["webhookToken"]),

  /**
   * ── NEO-749: NB's link to one slab it listed on MySlabs ─────────────────
   *
   * One row per (owner, card, listing key): `listingKey` is `R-<A..E>` for a
   * raw card at a MySlabs condition or `G-<grader>-<grade>[-<cert>]` for one
   * graded copy, and `sku` is the `external_id` NB sends verbatim,
   * `NB3-<owner>-<cardId>-<listingKey>` (<owner> is 8 hex characters of the owner id's sha256; at most 255 characters; a cert outside the
   * safe charset is a hold, never mangled). LINKAGE, not a mirror: the slab id
   * NB needs to update or end its own slab and to route a sale on it back to
   * the card, plus what NB last pushed so a run sends only what changed.
   * It lives inside the listing boundary: the one user-facing read is the
   * Inventory panel's three-state chip (`cardListedOn.forCard`, NEO-793), which
   * returns the state only, never a slab id, SKU or key. Its
   * own table, not rows of `marketplaceListingLinks`, whose key is eBay's.
   *
   * `status`: `posting` (intent written before the POST; after a crash NB
   * searches the seller's slabs for the SKU before posting again), `live`,
   * `pending` (a payment-pending sale was seen: the drain leaves the slab
   * alone), `ended` (NB deleted it; posting the same SKU again is fine),
   * `sold` (a paid sale was applied; the next drain posts a new slab if
   * copies remain, and the old id moves to `previousSlabIds`). `slabId` is
   * decimal text, absent until the POST was answered. `previousSlabIds` is
   * newest first, at most five, and not indexed (the poll catches a late sale
   * by SKU). No `images`: MySlabs re-hosts a picture at create; the photo
   * tokens ride in `pushed.contentHash`.
   *
   * Never deleted by the drain. Cleared only by Disconnect (after the
   * withdraw), the per-user test reset and the set-builder reset.
   */
  myslabsListingLinks: defineTable({
    ownerId: v.string(),
    cardId: v.id("cardChecklist"),
    listingKey: v.string(),
    target: myslabsListingTargetValidator,
    sku: v.string(),
    slabId: v.optional(v.string()),
    /** NEO-979 — the one distinct copy this slab is for, as `marketplaceListingLinks.copyId`. */
    copyId: v.optional(v.id("collectionCopies")),
    /**
     * NEO-979 — the copy whose photos NB last sent with this slab, so a sale before any copy
     * owns it takes the pictured one. Absent on a row pushed before it.
     */
    photoCopyId: v.optional(v.id("collectionCopies")),
    /**
     * NEO-982 — the photo tokens NB last sent with this slab, so a slab whose
     * copy is gone holds back a new post that shows the same photos. Absent on
     * a row pushed before it (`pushed.contentHash` is compared instead).
     */
    photoTokens: v.optional(v.array(v.string())),
    previousSlabIds: v.optional(v.array(v.string())),
    status: v.union(
      v.literal("posting"),
      v.literal("live"),
      v.literal("pending"),
      v.literal("ended"),
      v.literal("sold"),
    ),
    pushed: v.optional(
      v.object({
        priceCents: v.number(),
        shippingCents: v.number(),
        allowOffer: v.boolean(),
        // Whole cents of the `minimum_offer` NB sent; absent when offers were off (and on rows pushed before NEO-761).
        minimumOfferCents: v.optional(v.number()),
        contentHash: v.string(),
      }),
    ),
    checkRequestedAt: v.optional(v.number()),
    /** NEO-982 — MySlabs refused to take this slab down (`stuckListings`). */
    stuck: v.optional(listingStuckValidator),
    lastPushedAt: v.optional(v.number()),
    lastUpdated: v.number(),
  })
    // The drain's get-or-create, and the per-user reset (prefix ownerId).
    .index("by_owner_card_key", ["ownerId", "cardId", "listingKey"])
    // Crash recovery and sale routing by the SKU NB sent.
    .index("by_owner_sku", ["ownerId", "sku"])
    // Sale routing by the slab id MySlabs holds.
    .index("by_owner_slab", ["ownerId", "slabId"])
    // Connect's "does NB still have a slab out on this account" check (live, posting or pending).
    .index("by_owner_status", ["ownerId", "status"])
    // NEO-982 — the dashboard's stuck listings, oldest first (`stuck.at > 0`).
    .index("by_owner_stuck", ["ownerId", "stuck.at"])
    // NEO-1075 — whether any owner has a slab of this card up (`backfillNoNumberTitles`).
    .index("by_card", ["cardId"]),

  /**
   * ── NEO-415: NB's link to one listing it made on a card-level platform ──
   *
   * One row per (owner, platform, card, condition bucket): the listing NB
   * created for that card on the collector's account (eBay: one inventory
   * item + one offer, SKU `NB2-<cardId>-<bucket>`, `lib/ebayListing`). LINKAGE,
   * not a mirror: the platform ids NB needs to update or end its own listing
   * and to route a sale on it back to the card (product invariant 5), plus
   * what NB last pushed so a run only sends what changed (eBay caps revisions
   * per listing per day). It lives inside the listing boundary
   * (`listingDrainEbay`, `listingSales`); the one user-facing read is the
   * Inventory panel's three-state chip (`cardListedOn.forCard`, NEO-793),
   * which returns the state only, never an id, SKU or listing id.
   *
   * `status`: `draft` (item and offer made, not yet live), `live` (published;
   * `listingId` set), `ended` (NB withdrew it because the count went to 0; the
   * offer is kept so the listing is published again when stock returns).
   * `pushed` is what the live listing carries, as NB sent it; absent until a
   * publish succeeds. `images` are the eBay-hosted pictures NB uploaded from
   * the copy's photos, at most two (front, back), front first (`photoToken` names which photo, so a new
   * photo uploads again; `expiresAt` from eBay, an unused upload expires).
   *
   * Never deleted by the drain: a card that leaves the variant or the
   * catalog keeps its row (an `ended` one costs nothing; a gone card's live
   * listing is withdrawn when the drain settles its queued row). Cleared only
   * by Disconnect (every row except one still `live` because eBay would not
   * end it), the per-user test reset and the eBay account-deletion sweep
   * (every row: eBay ends a deleted account's listings itself).
   */
  marketplaceListingLinks: defineTable({
    ownerId: v.string(),
    platform: listingPlatformValidator,
    cardId: v.id("cardChecklist"),
    /** NB's condition bucket for the listing (`ebayConditionCodeValidator`). */
    conditionCode: ebayConditionCodeValidator,
    sku: v.string(),
    offerId: v.optional(v.string()),
    listingId: v.optional(v.string()),
    /**
     * NEO-979 — the one copy this listing is for: a distinct copy (a 1/1, or
     * one with a serial number, `lib/distinctCopies`) has a listing of its own,
     * and a sale on it takes this copy only. Absent on a listing that stands
     * for every ordinary copy of the card in the bucket. Set once, kept after
     * the copy is gone.
     */
    copyId: v.optional(v.id("collectionCopies")),
    /**
     * Listing ids this link carried before a republish gave it a new one
     * (eBay ends a withdrawn listing and publishes a new one when stock
     * returns), newest first, at most five. A late sale on an earlier
     * listing still routes to this card (`listingSales.applyEbayLine`).
     */
    previousListingIds: v.optional(v.array(v.string())),
    /**
     * NEO-979 — the copy whose photos the listing was last sent, so a listing
     * of ordinary copies is never handed to a copy it does not show
     * (`distinctCopies.keeperOfCardListing`). Absent on a row last pushed
     * before NB recorded it.
     */
    photoCopyId: v.optional(v.id("collectionCopies")),
    status: v.union(v.literal("draft"), v.literal("live"), v.literal("ended")),
    pushed: v.optional(
      v.object({
        quantity: v.number(),
        priceCents: v.number(),
        fulfillmentPolicyId: v.string(),
        paymentPolicyId: v.string(),
        returnPolicyId: v.string(),
        bestOffer: v.boolean(),
        /** Hash of the item content NB sent (title, description, aspects, picture). */
        contentHash: v.string(),
      }),
    ),
    images: v.optional(
      v.array(
        v.object({
          url: v.string(),
          photoToken: v.string(),
          expiresAt: v.optional(v.number()),
        }),
      ),
    ),
    /** NEO-982 — eBay refused to take this listing down, or to lower it (`stuckListings`). */
    stuck: v.optional(listingStuckValidator),
    lastPushedAt: v.optional(v.number()),
    lastUpdated: v.number(),
  })
    // The drainer's per-card read (prefix to the card: one row per bucket, and
    // NEO-979's one per distinct copy); the per-user test reset and the
    // account-deletion sweep (prefix owner + platform, paged).
    .index("by_owner_platform_card_condition", ["ownerId", "platform", "cardId", "conditionCode"])
    // A sale line's exactly-one guard: the link whose SKU the order names
    // (all three), then its `listingId` must equal the line's. The drainer's
    // upsert too (`.unique()`).
    .index("by_owner_platform_sku", ["ownerId", "platform", "sku"])
    // NEO-982 — the dashboard's stuck listings, oldest first (`stuck.at > 0`).
    .index("by_owner_platform_stuck", ["ownerId", "platform", "stuck.at"])
    // NEO-1075 — whether any owner has a listing of this card up (`backfillNoNumberTitles`).
    .index("by_card", ["cardId"]),

  // ── NEO-496: the set's publisher checklist ───────────────────────────────
  // One READY checklist per set (the header), its sections in file order,
  // the sections' rows in byte-bounded chunks, and the M:N links from a
  // variant row to the section names it uses. Sections and chunks are
  // written once and never patched; a replace retires the old header and a
  // scheduled purge (`publishedChecklists.purge`) deletes it. Links name a
  // section KEY (`sectionKeyOf`, a stored format) and are resolved against
  // the set's current ready checklist at read time, so a replace or remove
  // never touches them (rule 5). All limits live in
  // `convex/lib/publishedChecklistSections.ts`.
  publishedChecklists: defineTable({
    // A `setName` selector row, checked at start.
    setId: v.id("selectorOptions"),
    status: publishedChecklistStatusValidator,
    fileName: v.string(),
    format: publishedChecklistFormatValidator,
    // NEO-941: absent = `upload`. Stamped by `start`.
    sourceKind: v.optional(publishedChecklistSourceKindValidator),
    // Only the uploader may send batches to, or finish, an upload.
    createdByUserId: v.string(),
    startedAt: v.number(),
    lastActivityAt: v.number(),
    finishedAt: v.optional(v.number()),
    retiredAt: v.optional(v.number()),
    sectionCount: v.number(),
    rowCount: v.number(),
    byteSize: v.number(),
  })
    // The set's ready checklist (`.order("desc").first()`); finish / remove
    // retire the ready one; start retires the caller's own unfinished upload.
    .index("by_set_and_status", ["setId", "status"])
    // The purge's next retired checklist, and abandoned uploads (idle 1 h).
    .index("by_status_and_activity", ["status", "lastActivityAt"])
    // Account deletion: `forgetUploader` pages the deleted user's headers.
    .index("by_created_by_user_id", ["createdByUserId"]),

  publishedChecklistSections: defineTable({
    checklistId: v.id("publishedChecklists"),
    // 0..n-1 in file order, no gaps.
    ordinal: v.number(),
    // The publisher's section name as written, and its folded key.
    name: v.string(),
    sectionKey: v.string(),
    group: v.optional(v.string()),
    rowCount: v.number(),
    byteSize: v.number(),
    chunkCount: v.number(),
    // The first / last NUMBERED row's card number, display only.
    firstNumber: v.optional(v.string()),
    lastNumber: v.optional(v.string()),
  })
    .index("by_checklist_and_ordinal", ["checklistId", "ordinal"])
    .index("by_checklist_and_key", ["checklistId", "sectionKey"]),

  publishedChecklistChunks: defineTable({
    checklistId: v.id("publishedChecklists"),
    sectionId: v.id("publishedChecklistSections"),
    seq: v.number(),
    // Index of this chunk's first row within its section.
    firstRow: v.number(),
    rows: v.array(publishedChecklistStoredRowValidator),
  }).index("by_section_and_seq", ["sectionId", "seq"]),

  publishedChecklistLinks: defineTable({
    // The set the link was written under; a link counts only while it is
    // the row's own set.
    setId: v.id("selectorOptions"),
    // A variantType / insert / parallel row under `setId`.
    selectorOptionId: v.id("selectorOptions"),
    sectionKey: v.string(),
    createdAt: v.number(),
    createdByUserId: v.string(),
  })
    .index("by_selector_option_and_key", ["selectorOptionId", "sectionKey"])
    .index("by_set_and_key", ["setId", "sectionKey"])
    // Account deletion: `forgetUploader` pages the deleted user's links.
    .index("by_created_by_user_id", ["createdByUserId"]),

  // ── NEO-681: the Set Up wizard ───────────────────────────────────────────
  // A set's temporary marketplace fetch cache (one header per marketplace
  // REQUEST, its raw answer as JSON text in chunks) and the build queue Go
  // makes (one run per set, one job per Base / insert / parallel leaf).
  // Marketplace input only (rule 2a): never NB data, never returned to a
  // client (queries return status and counts only), cache purged when the
  // run's last job is built, everything 7 idle days after the run's last
  // activity. Limits live in `convex/lib/fetchCacheKey.ts`.
  marketplaceFetchCache: defineTable({
    setId: v.id("selectorOptions"),
    side: fetchCacheSideValidator,
    kind: fetchCacheKindValidator,
    // fetchCacheKey(side, kind, domain, request): sorted-key JSON of the request
    // as sent (BSC: callFilters; options: the adapter's args), at most
    // MAX_REQUEST_KEY_CHARS. Longer → never cached (fetch live, write nothing).
    requestKey: v.string(),
    // bscCallDomainFor(...).gateKey; "deployment" for SportLots. Never returned.
    domain: v.string(),
    // Fetch-step line display only (cut to 200 chars). variantTypeId re-verified on read.
    label: v.optional(v.string()),
    platformValue: v.optional(v.string()),
    variantTypeId: v.optional(v.id("selectorOptions")),
    status: fetchCacheStatusValidator,
    failureKind: v.optional(fetchLineFailureKindValidator),
    // failed only: answer over MAX_ENTRY_CHUNKS, not kept, used live. No Retry.
    skippedOverCap: v.optional(v.object({ rowCount: v.number(), byteSize: v.number() })),
    // Write generation: begin bumps; chunks carry it; writeChunks/finish refuse
    // stale; readers read only this generation; purge deletes chunks below it.
    generation: v.number(),
    // A `fetching` row older than FETCHING_STALE_MS reads as failed, may be taken over.
    attemptStartedAt: v.optional(v.number()),
    rowCount: v.optional(v.number()),
    nonVariationCount: v.optional(v.number()),
    byteSize: v.optional(v.number()),
    chunkCount: v.optional(v.number()),
    fetchedAt: v.optional(v.number()),
    createdByUserId: v.string(),
  })
    .index("by_set_side_key", ["setId", "side", "requestKey"]),

  marketplaceFetchCacheChunks: defineTable({
    cacheId: v.id("marketplaceFetchCache"),
    generation: v.number(),
    seq: v.number(), // 0..chunkCount-1 within one generation
    // Slice of JSON.stringify(raw rows), ≤ CHUNK_CHARS UTF-16 units, never cut
    // inside a surrogate pair. Concatenate by seq, then JSON.parse.
    json: v.string(),
  })
    .index("by_cache_generation_seq", ["cacheId", "generation", "seq"]),

  setUpRuns: defineTable({
    setId: v.id("selectorOptions"), // one run per set
    startedByUserId: v.string(),
    startedAt: v.number(),
    lastActivityAt: v.number(), // touched only when older than ACTIVITY_TOUCH_MS (1 h)
    purgeCheckId: v.optional(v.id("_scheduled_functions")), // self-re-arming 7-day idle check
    linking: v.optional(v.literal(true)), // NEO-779: run links an existing set's NB cards (stamped by ensureRun); absent = build
    // ── NEO-940: the server executor (builds and the fetch run as the admin who started them) ──
    // The actor is whoever last pressed Go / Retry or started the fetch: written ONLY from
    // `requireAdmin`'s userId by setUp.go, setUp.retry and setUpFetch.start, never from args,
    // and read ONLY through `effectiveActorOf` (lib/setUpRunState.ts). Cleared only by
    // `clearActor`, which sets the tombstone in the same patch (absent = never stamped,
    // `actorCleared` = deliberately revoked; a new run is inserted with the tombstone, so
    // "neither" is a row written before this deployed and falls back to startedByUserId).
    actorUserId: v.optional(v.string()),
    actorCleared: v.optional(v.literal(true)),
    // The pending (or last) scheduled pump, so a second ask reuses or pulls it earlier
    // (`schedulePump`, patterned on purgeCheckId / armIdleCheck).
    pumpId: v.optional(v.id("_scheduled_functions")),
    // Last time a job changed status for a reason other than a claim (report, retry, skip, go,
    // kick): the 10-minute window a held parallel is re-checked in. Never stamped by renew.
    lastMovedAt: v.optional(v.number()),
    // The server fetch driver's own lease on the run and its generation (a driver whose lease
    // lapsed but is still running loses its renew). Absent = no driver.
    fetchDriverLeaseUntil: v.optional(v.number()),
    fetchDriverGen: v.optional(v.number()),
    // The hook's state, held on the run so the fetch survives a closed tab. Absent = the default
    // `fetchDriverStateOf` names. Lists asks: number of the latest ask started (0 = the on-open
    // ask) and the highest that answered (-1 = none).
    fetchAsks: v.optional(v.number()),
    fetchSettledAsk: v.optional(v.number()),
    fetchListsState: v.optional(
      v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    ),
    // An arrival while the lists call ran, remembered for one follow-up (NEO-718).
    fetchAskAgain: v.optional(v.boolean()),
    // Retry all is under way.
    fetchRetrying: v.optional(v.boolean()),
    // NEO-1176: when the marketplace lists were last asked for (never stamped by anything else).
    // `setUp.linkRemaining` on a built run is gated on it; absent = not asked since before the field.
    fetchAskedAt: v.optional(v.number()),
  }).index("by_set", ["setId"]),

  /**
   * NEO-940: the ONE Clerk session the server executor (set-up builds and the fetch driver) acts
   * through for an actor (an admin), reused across runs, fetches, laps and retries. Clerk's Create SignIn
   * limit is per IP and shared by every Convex action, so a session per phase per run starved it.
   * `userId` is the Clerk user id and the owner an owner-checked revoke needs. Internal only: never in
   * a public return, never in a scheduler arg (written by `executorSessions.ts` only). Small: one row
   * per admin who has built or fetched; not a hot table.
   *
   * `sessionId` is absent only while a creator holds the row's claim (`creatingUntil`): the
   * single-flight that makes N workers starting at once make ONE session. Rotated after 24 h.
   *
   * `retiring` holds sessions this actor's workers made and could not revoke (Clerk 5xx or unreachable):
   * a rotated-away session, a race loser's own, a refused mint's. The hourly sweep revokes them (owner
   * checked) and clears them; at most RETIRING_CAP: while it is full no new session is made for the
   * actor, and an entry pushed out anyway logs `retiring_evicted`. A row may hold only these (no
   * `sessionId`, no claim). `sweptAt` is when the sweep last looked at the row, so a sweep that runs out
   * of time starts with the rows it has not seen.
   */
  executorActorSessions: defineTable({
    userId: v.string(),
    sessionId: v.optional(v.string()),
    createdAt: v.number(),
    lastUsedAt: v.number(),
    creatingUntil: v.optional(v.number()),
    retiring: v.optional(v.array(v.object({ sessionId: v.string(), since: v.number() }))),
    sweptAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_createdAt", ["createdAt"]),

  /**
   * NEO-1185: the ONE Clerk session the MCP opened for a user, reused by every request of theirs that
   * echoes no usable `Mcp-Session-Id` (`mcpSessions.ts`, the only writer; `mcp/session.ts` checks with
   * Clerk that it is still the user's and active before minting against it). A hosted MCP client may
   * reconnect around nearly every tool call, and a session per reconnect runs into the sign-in caps.
   * `userId` is the Clerk user id. Internal only: never in a public return, never in a scheduler arg.
   * Small: one row per MCP user of the last day or so; the daily sweep ends rows not claimed for 24 h.
   * A request that echoes its session never claims, so a client that only echoes gets a new session
   * about once a day.
   *
   * `sessionId` is absent while a creator holds the row's claim (`creatingUntil`), and stays absent
   * after a refused create, whose claim is held for the wait (`heldAfterRefusal`) and then lapses.
   * `lastUsedAt` is when the row was last claimed, refreshed at most once an hour, so parallel calls
   * don't conflict on the row.
   */
  mcpSessions: defineTable({
    userId: v.string(),
    sessionId: v.optional(v.string()),
    lastUsedAt: v.number(),
    creatingUntil: v.optional(v.number()),
    heldAfterRefusal: v.optional(v.boolean()),
  })
    .index("by_user", ["userId"])
    .index("by_lastUsedAt", ["lastUsedAt"]),

  setUpJobs: defineTable({
    runId: v.id("setUpRuns"),
    setId: v.id("selectorOptions"),
    leafId: v.id("selectorOptions"), // re-verified on every read
    kind: setUpJobKindValidator,
    status: setUpJobStatusValidator,
    leaseExpiresAt: v.optional(v.number()), // building only; expired reads as queued
    candidateBatchId: v.optional(v.string()), // parked only
    sources: v.optional(v.array(setUpFetchSourceValidator)), // parked only
    // NEO-942: a Match Cards confirm for this parked row is running until this time (a numeric lease, no
    // identity). Set by `matchCards.claimConfirm`, cleared by the tail (compare-and-clear on the value),
    // by every report, and by expiry (a dead tail). Absent or past = confirmable.
    confirmingUntil: v.optional(v.number()),
    // NEO-942: who holds that lease: the admin's own browser (Match Cards' Confirm) or the server's
    // scheduled tail (an agent's confirm). A literal, never an identity. Cleared with `confirmingUntil`.
    confirmingBy: v.optional(v.union(v.literal("browser"), v.literal("tail"))),
    failure: v.optional(v.string()), // failed only, fixed operator sentence ≤300 chars
    // NEO-1107: parallel builds only (built, or failed with no card written): the build's own
    // sentences, ≤300 chars each. Run status, like `failure`: cleared by the next report, claim,
    // retry or requeue, and purged with the run.
    note: v.optional(setUpJobNoteValidator),
    attempts: v.number(), // bumped per claim; claim generation for report/retry
    // NEO-940: laps that ended with no settle (lease expired, Clerk 5xx, limiter refusal). The third
    // fails the job. Reset by report, retry and a re-arm. Absent = 0.
    strandedLaps: v.optional(v.number()),
    // NEO-940: Clerk (a 429, its sign-in bucket, another worker creating the session) said wait. Waits
    // are not stranded laps, inside a 10-minute budget from the first (`since`); `until` is the earliest
    // the pump claims the job again, `count` sizes the next back-off. Cleared with strandedLaps.
    clerkWait: v.optional(v.object({ since: v.number(), count: v.number(), until: v.number() })),
    updatedAt: v.number(),
  })
    .index("by_run_and_status", ["runId", "status"])
    .index("by_leaf", ["leafId"])
    .index("by_candidate_batch", ["candidateBatchId"]),

  /**
   * ── NEO-694: Tidy Up's name lookups, queued at open and read as they land ──
   *
   * One short-lived row per (leaf, kind, normalized name, sport), holding ONE
   * thing: what Wikidata and ESPN answered for that name. It is the result of a
   * `wikidataPool` work item, nothing more. It never holds an operator answer
   * and never the same-name players or the set's preselect, which
   * `tidyLookups.nameLookup` reads live and merges on every call (Jason's
   * accepted exception to "nothing stored", for this lane only).
   *
   * `gen` is bumped by a retry; a result for an older generation is dropped.
   * `expiresAt` is 2 hours after the last touch; `tidyLookups.reap` deletes an
   * expired row and the walk's `forgetLeaf` deletes the leaf's rows on close.
   */
  tidyLookups: defineTable({
    leafId: v.id("selectorOptions"),
    kind: v.union(v.literal("player"), v.literal("team")),
    nameKey: v.string(),
    name: v.string(),
    sportId: v.id("selectorOptions"),
    status: v.union(v.literal("queued"), v.literal("ready"), v.literal("error")),
    gen: v.number(),
    enrichment: v.optional(tidyLookupEnrichmentValidator),
    expiresAt: v.number(),
    /** When `runNow` last claimed the row; a claim under a minute old refuses another. A retry clears it. */
    runNowAt: v.optional(v.number()),
  })
    .index("by_leaf_key", ["leafId", "kind", "nameKey", "sportId"])
    .index("by_leaf_expires", ["leafId", "expiresAt"]),

  /**
   * ── NEO-720: a collector's request to the crew, one thread each ─────────
   *
   * One generic engine for every kind (`kind`): a held-back or failed sync
   * (`sync`, was `syncReports`), a card or a set NB lacks (`card`/`set`, was
   * `cardRequests`), a suggested stock photo (`photo`, NEO-381). Each kind is one member of the union with its own
   * `subject` (what it is about; indexed), `detail` (the kind's snapshot) and
   * `resolution` literals. The thread is `requestMessages`;
   * `requests.postMessage` is its only writer and keeps `messageCount`,
   * `lastMessageFrom`, `crewMessageAt`, `activityAt` and the unread flags.
   *
   * `state` open|closed; either side closes; any reply on a closed request
   * reopens it (clears closedBy/closedById/closedAt/awaitingSync, keeps
   * `resolution`: an added card request stays added). Unread flags are
   * booleans, one per side; the crew's is shared by every admin.
   *
   * NB data only. `subject.platform` is NB's listing-destination enum;
   * `detail.cards[].detail` and `detail.failure` are snapshots, display only,
   * and nothing reads a message body or a detail to derive card data
   * (invariant 9). `closedById` and message `authorId` never reach a collector.
   *
   * NB ids live in the member validators above defineSchema, so the
   * subtree-wipe pin does not list this table: a wiped variant or card leaves
   * `subject.variantId`, `detail.cards[].cardId` or `detail.addedCardId`
   * dangling, and every reader skips a gone row (`label` is a snapshot), the
   * NEO-536 rule. It IS a reference-seed dependant (`SELECTOR_DEPENDANT_TABLES`).
   *
   * Pins `listingPlatformValidator` and `listingProblemReasonValidator`:
   * narrowing either needs these rows cleared or mapped first.
   *
   * Widening (a new kind, subject or literal) is additive: it must DEPLOY
   * before anything writes the new value.
   */
  requests: defineTable(requestValidator)
    // Collector: one state's list, newest first, per kind (merge kinds for
    // "all"); kind-chip presence (prefix owner+kind, .first()); the open caps
    // (eq owner+kind+"open", take cap); per-user test reset (prefix owner).
    .index("by_owner_kind_state_activity", ["ownerId", "kind", "state", "activityAt"])
    // Collector: "New reply" chip, the Requests badge count, the dashboard's
    // plain-reply rows (eq owner + true, newest first, take cap).
    .index("by_owner_collector_unread", ["ownerId", "collectorUnread", "activityAt"])
    // Collector: dashboard "Sync to see it land" rows (eq owner + true), and
    // the drain's settle (all four eq) in listingDrain.finishVariant.
    .index("by_owner_awaiting_subject", ["ownerId", "awaitingSync", "subject.variantId", "subject.platform"])
    // The open group on a set+platform (eq variant+platform+"open"), and one
    // collector's live request on it: eq all four + "open" .first(), else
    // eq all four with "closed", order desc (newest by openedAt) .first().
    .index("by_subject_state_owner", ["subject.variantId", "subject.platform", "state", "ownerId", "openedAt"])
    // Crew: one kind's queue by state, oldest first; the card+set lane and
    // "From collectors" merge kinds; the waiting counts.
    .index("by_kind_state_opened", ["kind", "state", "openedAt"])
    // Crew: unread (Admin badge, "New message" rows sorted first).
    .index("by_crew_unread", ["crewUnread", "activityAt"])
    // Crew: closed by resolution, newest first (the Resolved rows on Collector Requests).
    .index("by_kind_state_resolution_closed", ["kind", "state", "resolution", "closedAt"]),

  /**
   * ── NEO-720: one message on a request's thread ──────────────────────────
   *
   * Written ONLY by `requests.postMessage` (and the one-off backfill). A
   * message carries a `body`, an `event`, or both: a crew close with a note is
   * one message (event "closed" + resolution + body); a reply that reopens is
   * one message (event "reopened" + body). `at` is explicit, not
   * `_creationTime`, because backfilled messages keep their legacy times.
   * `ownerId` is the request's owner (for the hourly cap and the per-user
   * reset), whoever wrote it; `authorId` is the crew member's id on a crew
   * message, server-only, never projected to a collector. Bodies are at most
   * 2,000 UTF-16 units. Never read to derive card data (invariant 9).
   */
  requestMessages: defineTable({
    requestId: v.id("requests"),
    ownerId: v.string(),
    from: requestSideValidator,
    authorId: v.optional(v.string()),
    body: v.optional(v.string()),
    event: v.optional(requestEventValidator),
    /** With event "closed" from the crew; absent on a collector's close. */
    resolution: v.optional(requestResolutionValidator),
    at: v.number(),
  })
    // The thread, oldest first (or newest MAX_THREAD_READ desc, reversed);
    // a sync Withdraw's delete (prefix requestId).
    .index("by_request_at", ["requestId", "at"])
    // The hourly cap (eq owner + "collector", gt at now-1h, take cap); the
    // per-user test reset (prefix owner).
    .index("by_owner_from_at", ["ownerId", "from", "at"]),

  /**
   * ── NEO-743: the card-tag vocabulary the code chip table doesn't know ────
   *
   * Jason, 2026-12-07: "We should keep the mapping in a table so that we can
   * update it on the fly. Tidy Up should present an unknown tag to the admin
   * to define. They should have the option to fill in a name for it or drop
   * it from the listings."
   *
   * One row per token, GLOBAL: no sport, set or owner key (rules are
   * general, never set-specific). NB's own vocabulary about NB's own chips
   * (`cardChecklist.attributes`); nothing here is read from or sent to a
   * marketplace as an id, and no row is ever written by a sync.
   *
   * - `token` is the chip as `cardTraits` compares it: trimmed, upper-cased,
   *   1-32 UTF-16 units. Never a code-table token (`ATTRIBUTE_TOKENS`, the
   *   named traits, `UNMATCHED-*`, a print run `SN<n>` / `1/1`): the code
   *   table wins, and the define mutation refuses those.
   * - UNIQUE by token. Convex has no unique index, so the one writer (the
   *   requireAdmin define mutation) reads `by_token` eq and patches the row
   *   it finds or inserts; the read and the insert are one serialisable
   *   transaction, so two concurrent defines cannot both insert. Readers use
   *   `.first()`, never `.unique()`, so a duplicate can never brick a page.
   * - `meaning.name` is trimmed, 1-40 characters, no control characters;
   *   `meaning.chip` (NEO-915) is trimmed, 1-4 characters, kept as typed, no
   *   brackets or control characters.
   * - At most MAX_ATTRIBUTE_TAGS tags in force (the writers refuse past it),
   *   plus the hidden rows of forgotten starting tags, so the whole vocabulary
   *   is one bounded `by_token` range read.
   * - NEO-915: the STARTING tags (`STARTING_TAGS`: the staff codes AT SCO HC PC
   *   BC CM GM ACO MP TA MAS SC INH GA KYU SAGM N, and the thirteen card-type
   *   chips TC CL LL AS HL RB PS AW CO DP IR PB 1ST) are an overlay in the one
   *   reader (`lib/attributeTagStore.ts`), not a seed: a starting tag with no
   *   row reads as its starting record (a staff code has neither chip nor name,
   *   so it is left out of listings). A stored row always wins. Forget on a starting tag
   *   keeps its row with `forgotten: true`, which the reader hides.
   *
   * Not a per-card answer: the card's chips stay the record (rule 9); this
   * is vocabulary, like a league. Unknown = a token in `cardTraits().other`
   * with no row here; attention reads this table live, no seen flag.
   *
   * Holds no ids, so neither the subtree-wipe pin nor the reference-seed
   * dependant walk lists it, and it is NOT in the reference-seed bundle.
   * The set-builder reset drains it in every scope (an E2E deployment starts
   * with an empty vocabulary); the per-user `/testing/reset` leaves it alone.
   */
  attributeTags: defineTable({
    token: v.string(),
    meaning: attributeTagMeaningValidator,
    lastUpdated: v.number(),
    /**
     * NEO-915 — set only on a STARTING tag's row (`STARTING_TAGS`), by Forget:
     * the row stays so the starting tag does not come back, and every reader
     * hides it. Saving a meaning or adding the tag again clears it. Any other
     * tag's row is deleted by Forget, as before.
     */
    forgotten: v.optional(v.boolean()),
  })
    // Every read: the define/forget upsert (eq token, .first()); the tag map
    // and the live known-tags set (full range, take MAX_ATTRIBUTE_TAGS); the
    // admin list, which wants token order anyway.
    .index("by_token", ["token"]),

  /**
   * ── NEO-856: the sticker caption's words ─────────────────────────────────
   *
   * Jason: "I would suggest we build a table in the admin section
   * that holds these accepted abbreviations for captions and only use those."
   * And: "we will need a list of 'droppable' words, Dual would be on that list.
   * We should attempt full titles of variants first and then try to drop the
   * droppables. We can add to that list over time." A player's short name lives
   * on the player (`players.shortCaptionName`), not here (Jason, 2026-12-18).
   *
   * One table, two kinds, GLOBAL: no sport, set, owner or marketplace field
   * (rules are general, never set-specific). NB's own vocabulary for NB's own
   * captions; nothing here is read from or sent to a marketplace.
   *
   * - `abbreviation`: a variant level's name and the short text a caption says
   *   for it ("Diamond King" -> "DK"). `key` is the name as the caption reads
   *   it (`captionWordKey`: singular, lower case, single spaces). `name` is as
   *   typed, `short` is the caption text.
   * - `droppable`: one word a caption may leave out of a variant level
   *   ("Dual"). `key` is the word as `captionWordKey` reads it; `name` as typed.
   * - UNIQUE by (kind, key). Convex has no unique index, so the one writer
   *   (`captionWords.ts`, every function requireAdmin) reads `by_kind_key` eq
   *   and patches or inserts in one serialisable transaction. Readers use
   *   `.first()`, never `.unique()`, so a duplicate can never brick a page.
   * - At most `MAX_CAPTION_WORDS` rows (a save past it is refused), so the
   *   whole table is one bounded read.
   *
   * Never a per-card answer: a card's saved caption is left alone when this
   * table changes (Jason, 2026-12-18), and a card's caption is read live
   * against it everywhere else. Not in the reference-seed bundle (its rows are
   * not reference data). The set-builder reset drains it in every scope; the
   * per-user `/testing/reset` leaves it alone.
   */
  captionWords: defineTable({
    kind: v.union(v.literal("abbreviation"), v.literal("droppable")),
    key: v.string(),
    name: v.optional(v.string()),
    short: v.optional(v.string()),
    lastUpdated: v.number(),
  })
    // Every read: the upsert (eq kind, eq key, .first()); the whole table
    // (full range, take MAX_CAPTION_WORDS).
    .index("by_kind_key", ["kind", "key"]),

  /**
   * ── NEO-1098: price guidance, one card's values ──────────────────────────
   *
   * The sale values read from an owner's own seller sheet for one card under
   * one condition. Latest values only, no history. Guidance to show the owner:
   * never a source of truth, and never written into `minPriceCents` or
   * `variantCommonPrices`. Each owner sees only what was read through their own
   * connection. One row per card (not one per checklist), so a refresh writes
   * only the cards that changed.
   *
   * `source` and `conditionKey` are the sync boundary's own words and are never
   * returned to a client. Written by `priceGuide.saveSheetValues` only. Cleared
   * when the owner's connection is removed. Never `.unique()` on
   * `by_owner_card`: the newest row wins.
   */
  priceGuideValues: defineTable({
    ownerId: v.string(),
    source: v.literal("bsc"),
    checklistId: v.id("selectorOptions"),
    conditionKey: v.string(),
    cardId: v.id("cardChecklist"),
    lastSoldCents: v.optional(v.number()),
    lowestListedCents: v.optional(v.number()),
  })
    .index("by_owner_card", ["ownerId", "cardId"])
    .index("by_owner_source_checklist_condition", ["ownerId", "source", "checklistId", "conditionKey"]),

  /**
   * ── NEO-1098: price guidance, one checklist's read state ─────────────────
   *
   * Per owner, checklist and condition: `queuedAt` while a read waits (the
   * queue `priceGuide.readQueued` drains), `triedAt` when one last started,
   * `readAt` when values were last saved, and `suggestedCents`, the common price
   * suggested from the checklist's cards' last sold and lowest listed
   * (`lib/priceGuide.suggestedPriceCents`).
   */
  priceGuideChecklists: defineTable({
    ownerId: v.string(),
    source: v.literal("bsc"),
    checklistId: v.id("selectorOptions"),
    conditionKey: v.string(),
    queuedAt: v.optional(v.number()),
    triedAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    suggestedCents: v.optional(v.number()),
  })
    .index("by_owner_checklist_source_condition", ["ownerId", "checklistId", "source", "conditionKey"])
    .index("by_owner_queued", ["ownerId", "queuedAt"]),

  /**
   * ── NEO-787: the admin dashboard's nightly usage counts ──────────────────
   *
   * Jason, 2026-12-10: "can we just cache the numbers nightly rather than
   * calculating every time the page opens? we don't need true real time".
   *
   * ONE row, kept by upsert (`adminUsage.saveSnapshot`): the latest nightly
   * count, never a history. `everyone` counts every account; `withoutAdmins`
   * leaves out the accounts whose Clerk role is admin (read from Clerk when
   * the count runs, never stored per user). A derived stat for an admin
   * screen, not NB card data: nothing reads it but `adminUsage.latest`, and
   * no marketplace value is in it.
   */
  usageSnapshots: defineTable({
    computedAt: v.number(),
    // The 7 Central dates ("YYYY-MM-DD", oldest first) each stat's `daily` counts; absent on a row from before them.
    days: v.optional(v.array(v.string())),
    everyone: usageViewValidator,
    withoutAdmins: usageViewValidator,
  }),

  /**
   * ── NEO-1159: the admin's "Oldest year" for building sets ──────────────
   *
   * ONE row, kept by upsert (`setsToBuild.setOldestYear`). `oldestYear` is the
   * first year Sets to Build lists and the nightly new-set check walks; both
   * run from it through the current UTC year. One value for every sport. No
   * row means the current year only. Admin configuration, not NB card data.
   */
  setsToBuildSettings: defineTable({
    oldestYear: v.number(),
    updatedAt: v.number(),
    // The Clerk user id of the admin who saved it.
    updatedBy: v.string(),
  }),

  /**
   * ── NEO-1159: the nightly BSC new-set check's run lease ────────────────
   *
   * ONE row (`bscNewSetCheck.takeLease`), so a night still running keeps the
   * next cron or `runNow` from starting a second one. `lease` is absent between
   * runs. Internal only; it holds no NB-catalogue data.
   */
  bscNewSetCheckState: defineTable({
    lease: v.optional(v.object({ runId: v.string(), expiresAt: v.number() })),
  }),
});
