/**
 * NEO-973 — the reads and the refusal of the take-down check (the rule is
 * `lib/listingTakeDown`). A gated mutation:
 *
 *   const watch = await watchListings(ctx, ownerId, [row.cardId], args.takeDown); // before any write
 *   ... the writes, `applyCopyChanges` included (its photo hand-off counts) ...
 *   await refuseTakeDown(watch);                                                 // after them
 *
 * The throw rolls the whole mutation back. Sales, the photo hand-off, crons and
 * the crew's and admins' writes are not gated.
 *
 * A listing is LIVE as the Inventory card panel reads it
 * (`lib/collection/listed-on.ts`): a `live` eBay or MySlabs link row, or a
 * BSC state `bscListedOn` calls listed (BSC keeps no per-card row, so each
 * BSC condition the card's stock sits in stands for one listing). One
 * difference, here only: where the panel reads BSC "off" just because the set's
 * last run failed or its problems overflow the kept list, the listing counts as
 * up once the set has synced and no stored problem names the card.
 *
 * Cost. A gated mutation has to fit beside its own writes in one transaction
 * (`collection.removeCopies` takes up to 100 lines), so the reads are ordered to be spent only
 * where an answer could change:
 *  - an owner who never listed anywhere, or who confirmed every platform they
 *    list on: one index read;
 *  - before the writes, per touched card: its lines (and, on BSC, whether a
 *    change is queued: one read for a whole batch);
 *  - after them, per card with stock before: its lines again. A card with
 *    nothing left for sale, none of it moved to another card, ends here;
 *  - a listing link (or the BSC sync record) is read only for a card and
 *    platform where the rule would refuse if that listing were live;
 *  - a distinct copy's photos are read once, before and after sharing the read
 *    (`Reads.photoKeys`), and only beside an eBay listing no copy owns yet. A
 *    card with such a listing is handed out before the writes too: a photo a
 *    write deletes is not there to be read afterwards;
 *  - a read made per distinct copy asks for room first and, with none left,
 *    refuses the write in plain words (`Reads.spare`): it is never skipped.
 *    Before the writes it also leaves them their room.
 *
 * NEO-979: on eBay and MySlabs a listing is one SKU or key, handed out as the
 * drain hands it (`assignEbaySkus`, `assignMyslabsKeys`), which reads the card's
 * link rows. A card with a distinct copy reads them at once. Any other card is
 * first judged on the fold's own keys, as though every listing were live and
 * new, and reads them only when that would refuse.
 *
 * Everything is read by the caller's `ownerId`.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { bscListedOn } from "../lib/collection/listed-on";
import { copyPhotoObjectKey, copyPhotoTokenOf } from "./copyPhotos";
import type { ListingPlatformKey } from "../lib/marketplace/listing-copy";
import { COLLECTION_ERRORS, MAX_LINES_PER_CARD, refuse } from "./collection";
import { commonPriceCentsOf } from "./listingGate";
import { carriesPlatformRef, listingStatesOf, listsOnMarketplaces, pushesCounts } from "./listingOutbox";
import type { BscEra } from "./lib/bscConditions";
import { bscSyncFactsOf } from "./lib/bscSyncFacts";
import { eraOfVariant } from "./lib/eraOfVariant";
import { ebayCardLeague, newEbayLeagueCache } from "./lib/ebayLeagueCheck";
import { copyListingTitle, type CopyTitleFacts } from "./lib/copyListingTitle";
import {
  ebayCopySkuOf,
  ebayListingText,
  EBAY_TITLE_MAX,
  foldEbayTargets,
  UNCHECKED_EBAY_SKUS,
  type EbaySkuLink,
} from "./lib/ebayListing";
import { listingCopyOf } from "./lib/listingCopyRow";
import {
  bscView,
  ebayView,
  hasStock,
  isUnlistedKey,
  LISTING_COMES_DOWN,
  membersOf,
  minimumTakeDownMessage,
  myslabsView,
  reasonsThatTakeItDown,
  takeDownMessage,
  type ListingComesDownData,
  type EbayHandOut,
  type ListingView,
  type TakeDownEntry,
  type TakeDownReason,
} from "./lib/listingTakeDown";
import {
  buildMyslabsSku,
  myslabsListingText,
  myslabsSkuOwnerPart,
  myslabsYearOf,
  MYSLABS_TITLE_MAX,
  type MyslabsKeyLink,
  type MyslabsListingCopy,
} from "./lib/myslabsListing";
import { myslabsSettingsOf } from "./lib/myslabsSettings";

type Platform = ListingPlatformKey;
type Card = Doc<"cardChecklist">;

const PLATFORMS: readonly Platform[] = ["bsc", "ebay", "myslabs"];
/** Link rows read for one card, as the drains read them: a listing per bucket or condition, and one per distinct copy. */
const EBAY_LINKS_PER_CARD = 500;
const MYSLABS_LINKS_PER_CARD = 500;
/** Live MySlabs links a minimum change looks through once it has found one to report. */
export const MINIMUM_CHECK_LINKS = 200;
/**
 * The furthest a minimum change walks while it has found none under the new
 * minimum: one index read per card, inside a transaction's 4,096.
 */
export const MINIMUM_WALK_LINKS = 2000;
/** Card lines a minimum change reads before it stops short. */
export const MINIMUM_CHECK_LINES = 8000;
/** Cards of one variant read to see whether a BSC id is held twice. */
const SHARED_REF_SCAN_CARDS = 3000;
/** How often that read asks what is left of the transaction's read limit. */
const SHARED_REF_CHECK_EVERY = 50;
/**
 * The read bytes every open-ended read here leaves unspent of the transaction's
 * 16 MiB. Past the limit Convex throws an error the collector cannot confirm
 * past, so these reads stop first and answer from what they have.
 */
export const READ_BYTES_RESERVE = 4 * 1024 * 1024;
/** The database calls every open-ended walk leaves unmade of the transaction's limit. */
const DATABASE_QUERIES_RESERVE = 500;
/** Photo rows read for one copy: two sides live, and the hour's detached and replaced ones. */
const PHOTO_ROWS_PER_COPY = 32;
/** The database calls a per-copy read made before the writes leaves for them and the re-reads after. */
const BEFORE_WRITES_QUERIES_RESERVE = 1500;
/** Past this many cards, the owner's queued BSC changes are read once, not per card. */
const OUTBOX_SCAN_FROM_CARDS = 20;
/** The most queued rows that one read takes; with more, it is per card again. */
const OUTBOX_SCAN_ROWS = 200;

/** A batch whose distinct copies are more than one transaction can check. */
const TOO_MANY_TO_CHECK = "That's too many cards to check at once. Try fewer at a time.";

/** Whether there is room for one more read (`READ_BYTES_RESERVE`, `DATABASE_QUERIES_RESERVE`). */
async function roomToRead(ctx: MutationCtx, queriesReserve = DATABASE_QUERIES_RESERVE): Promise<boolean> {
  const metrics = await ctx.meta.getTransactionMetrics();
  return (
    metrics.bytesRead.remaining >= READ_BYTES_RESERVE && metrics.databaseQueries.remaining >= queriesReserve
  );
}

/** What the eBay hand-out reads of a link row, and whether it is up. */
type EbayLink = EbaySkuLink & { status: "draft" | "live" | "ended" };

function ebayLinkOf(row: Doc<"marketplaceListingLinks">): EbayLink {
  return {
    status: row.status,
    copyId: row.copyId ?? null,
    images: row.images ?? [],
    pushed: row.pushed ?? null,
    photoCopyId: row.photoCopyId ?? null,
  };
}

/** One transaction's reads, each made once. Homes, prices, years and settings are not written by a gated mutation. */
class Reads {
  private readonly homes = new Map<string, boolean>();
  private readonly prices = new Map<string, number | null>();
  private readonly eras = new Map<string, BscEra | null>();
  private readonly sports = new Map<string, Doc<"selectorOptions"> | null>();
  private readonly leagues = newEbayLeagueCache();
  private readonly cards = new Map<string, Card | null>();
  /** A card's variant as its lines file it (the drains read lines by it). */
  private readonly variants = new Map<string, Id<"selectorOptions">>();
  private readonly ebayRows = new Map<string, Map<string, EbayLink | null>>();
  private readonly myslabsRows = new Map<string, Map<string, MyslabsKeyLink>>();
  private readonly myslabsLive = new Map<string, boolean>();
  /** A distinct copy's photo keys: every row's, and the live ones'. */
  private readonly photos = new Map<string, { all: string[]; live: string[] }>();
  /** For a link with no recorded photo copy, by SKU: whose photos it carries. */
  private readonly picturedOwners = new Map<string, string | null>();
  private readonly bscRefs = new Map<Id<"selectorOptions">, Map<string, number>>();
  private readonly syncs = new Map<string, Doc<"marketplaceListingSyncs"> | null>();
  private skuPart: string | undefined;
  private minimum: number | undefined;
  linesRead = 0;
  /** Set once the gated writes are done (`refuseTakeDown`). */
  written = false;

  constructor(
    readonly ctx: MutationCtx,
    readonly ownerId: string,
  ) {}

  /** The owner's lines of a card, as the drains' folds read them. */
  async lines(cardId: Id<"cardChecklist">): Promise<MyslabsListingCopy[]> {
    const rows = await this.ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", this.ownerId).eq("cardId", cardId))
      .take(MAX_LINES_PER_CARD + 1);
    this.linesRead += rows.length;
    const out: MyslabsListingCopy[] = [];
    for (const row of rows) {
      let listed = this.homes.get(row.homeId);
      if (listed === undefined) {
        const home = await this.ctx.db.get(row.homeId);
        listed = home !== null && home.ownerId === this.ownerId && listsOnMarketplaces(home);
        this.homes.set(row.homeId, listed);
      }
      if (row.variantId) this.variants.set(cardId, row.variantId);
      // The card says whether a raw copy is its own item (NEO-979): read as the drain reads it.
      const asked = row.grading === undefined && (listed || row.hasPhotos === true);
      out.push(listingCopyOf(row, cardId, listed, asked ? (await this.card(cardId))?.printRun : undefined));
    }
    return out;
  }

  async card(cardId: Id<"cardChecklist">): Promise<Card | null> {
    let card = this.cards.get(cardId);
    if (card === undefined) {
      card = await this.ctx.db.get(cardId);
      this.cards.set(cardId, card);
    }
    return card;
  }

  private async variantOf(cardId: Id<"cardChecklist">): Promise<Id<"selectorOptions"> | null> {
    return this.variants.get(cardId) ?? (await this.card(cardId))?.selectorOptionId ?? null;
  }

  private async commonPrice(variantId: Id<"selectorOptions">): Promise<number | null> {
    let cents = this.prices.get(variantId);
    if (cents === undefined) {
      cents = await commonPriceCentsOf(this.ctx, this.ownerId, variantId);
      this.prices.set(variantId, cents);
    }
    return cents;
  }

  async myslabsMinimum(): Promise<number> {
    if (this.minimum === undefined) {
      const row = await this.ctx.db
        .query("myslabsSellerSettings")
        .withIndex("by_owner", (q) => q.eq("ownerId", this.ownerId))
        .unique();
      this.minimum = myslabsSettingsOf(row).minimumCents;
    }
    return this.minimum;
  }

  async skuOwnerPart(): Promise<string> {
    this.skuPart ??= await myslabsSkuOwnerPart(this.ownerId);
    return this.skuPart;
  }

  /**
   * One platform's view of a card's lines. `handOut`: eBay and MySlabs listings
   * keyed as the drain hands them out, from the card's link rows (NEO-979);
   * `asItWas` says the lines are from before the writes. Without it the fold's
   * own keys, and no link is read.
   */
  async view(
    platform: Platform,
    cardId: Id<"cardChecklist">,
    lines: readonly MyslabsListingCopy[],
    handOut?: { asItWas: boolean },
  ): Promise<ListingView> {
    if (platform === "myslabs") {
      const minimum = await this.myslabsMinimum();
      const part = await this.skuOwnerPart();
      if (!handOut) return myslabsView(lines, minimum, part);
      const rows = await this.myslabsLinks(cardId);
      return myslabsView(lines, minimum, part, (sku) => rows.get(sku) ?? null);
    }
    const variantId = await this.variantOf(cardId);
    const common = variantId ? await this.commonPrice(variantId) : null;
    if (platform === "ebay") {
      if (!handOut) return ebayView(lines, common);
      return ebayView(lines, common, await this.ebayHandOut(cardId, lines, common, handOut.asItWas));
    }
    return bscView(lines, variantId ? await eraOfVariant(this.ctx, variantId, this.eras) : null, common);
  }

  /** The card's eBay link rows by SKU. */
  private async ebayLinks(cardId: Id<"cardChecklist">): Promise<Map<string, EbayLink | null>> {
    let rows = this.ebayRows.get(cardId);
    if (!rows) {
      const links = await this.ctx.db
        .query("marketplaceListingLinks")
        .withIndex("by_owner_platform_card_condition", (q) =>
          q.eq("ownerId", this.ownerId).eq("platform", "ebay").eq("cardId", cardId),
        )
        .take(EBAY_LINKS_PER_CARD);
      rows = new Map(links.map((l) => [l.sku, ebayLinkOf(l)]));
      this.ebayRows.set(cardId, rows);
    }
    return rows;
  }

  /** The card's MySlabs link rows, by the SKU the drain gives each row's listing key. */
  async myslabsLinks(cardId: Id<"cardChecklist">): Promise<Map<string, MyslabsKeyLink>> {
    let rows = this.myslabsRows.get(cardId);
    if (!rows) {
      const links = await this.ctx.db
        .query("myslabsListingLinks")
        .withIndex("by_owner_card_key", (q) => q.eq("ownerId", this.ownerId).eq("cardId", cardId))
        .take(MYSLABS_LINKS_PER_CARD);
      const part = await this.skuOwnerPart();
      rows = new Map(
        links.map((l) => [
          buildMyslabsSku(part, cardId, l.listingKey) ?? l.sku,
          { status: l.status, copyId: l.copyId ?? null, photoCopyId: l.photoCopyId ?? null },
        ]),
      );
      this.myslabsRows.set(cardId, rows);
    }
    return rows;
  }

  /** Refuses the write when there is no room left for one more per-copy read. */
  private async spare(): Promise<void> {
    const reserve = this.written ? DATABASE_QUERIES_RESERVE : BEFORE_WRITES_QUERIES_RESERVE;
    if (!(await roomToRead(this.ctx, reserve))) refuse(COLLECTION_ERRORS.limit, TOO_MANY_TO_CHECK);
  }

  /** Whether the card has an eBay listing no copy owns yet, still up or on its way. */
  async hasUnclaimedEbayListing(cardId: Id<"cardChecklist">): Promise<boolean> {
    return [...(await this.ebayLinks(cardId)).values()].some(
      (link) => link !== null && link.copyId === null && link.status !== "ended",
    );
  }

  /**
   * What `assignEbaySkus` reads for a card (`listingDrainEbay.syncEbayVariant`):
   * its links, a distinct copy's own listing still filed under the card it left
   * (by SKU), and, for a listing no copy owns yet, whose photos it carries.
   */
  private async ebayHandOut(
    cardId: Id<"cardChecklist">,
    lines: readonly MyslabsListingCopy[],
    common: number | null,
    asItWas: boolean,
  ): Promise<EbayHandOut> {
    const rows = await this.ebayLinks(cardId);
    const { targets } = foldEbayTargets({ copies: lines, commonPriceCents: common, skus: UNCHECKED_EBAY_SKUS });
    const distinct: Array<Id<"collectionCopies">> = [];
    const unclaimed = new Map<string, EbayLink>();
    for (const t of targets) {
      if (!t.copy) continue;
      distinct.push(t.copy.copyId);
      if (!rows.has(t.sku)) {
        const sku = ebayCopySkuOf(t.copy.copyId, t.conditionCode);
        await this.spare();
        const row = await this.ctx.db
          .query("marketplaceListingLinks")
          .withIndex("by_owner_platform_sku", (q) =>
            q.eq("ownerId", this.ownerId).eq("platform", "ebay").eq("sku", sku),
          )
          .first();
        rows.set(t.sku, row ? ebayLinkOf(row) : null);
      }
      const cardSku = UNCHECKED_EBAY_SKUS.card(cardId, t.conditionCode);
      const link = rows.get(cardSku);
      if (link && link.copyId === null && link.status !== "ended") unclaimed.set(cardSku, link);
    }
    const keys = new Map<string, string[]>();
    const owners = new Map<string, string | null>();
    if (unclaimed.size > 0) {
      const photographed = new Set(lines.filter((l) => l.hasPhotos).map((l) => l.copyId));
      for (const copyId of distinct) {
        // Now, a line with no photo shows nothing, whatever was read of it before the writes.
        if (!asItWas && !photographed.has(copyId)) continue;
        const read = await this.photoKeys(copyId);
        keys.set(copyId, asItWas ? read.all : read.live);
      }
      for (const [sku, link] of unclaimed) {
        if (!link.photoCopyId) owners.set(sku, await this.picturedOwner(sku, link));
      }
    }
    return {
      linkOf: (sku) => {
        const link = rows.get(sku) ?? null;
        return link && owners.has(sku) ? { ...link, photoCopyId: owners.get(sku) } : link;
      },
      photoKeysOf: (copyId) => keys.get(copyId) ?? [],
    };
  }

  /** Reads the photos, and whose a listing pictures, again: a write may have taken a side off. */
  forgetPhotos(): void {
    this.photos.clear();
    this.picturedOwners.clear();
  }

  /**
   * A copy's photo keys, read once: `live`, and `all` it had too (`detached`,
   * `replaced`), since a photo a write took off is no longer live.
   */
  private async photoKeys(copyId: Id<"collectionCopies">): Promise<{ all: string[]; live: string[] }> {
    let keys = this.photos.get(copyId);
    if (!keys) {
      await this.spare();
      const rows = await this.ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId))
        .take(PHOTO_ROWS_PER_COPY);
      keys = { all: [], live: [] };
      for (const p of rows) {
        if (p.ownerId !== this.ownerId || (p.status !== "live" && p.status !== "detached" && p.status !== "replaced")) continue;
        const key = copyPhotoObjectKey(p.token, "image", p.contentType);
        keys.all.push(key);
        if (p.status === "live") keys.live.push(key);
      }
      this.photos.set(copyId, keys);
    }
    return keys;
  }

  /** For a link that did not record whose photos it carries, as the drain asks it. */
  private async picturedOwner(sku: string, link: EbayLink): Promise<string | null> {
    if (link.pushed?.quantity !== 1) return null;
    const known = this.picturedOwners.get(sku);
    if (known !== undefined) return known;
    let owner: string | null = null;
    for (const image of link.images) {
      const token = copyPhotoTokenOf(image.photoToken);
      if (token === null) continue;
      await this.spare();
      const photo = await this.ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_token", (q) => q.eq("token", token))
        .first();
      if (photo && photo.ownerId === this.ownerId) {
        owner = photo.copyId;
        break;
      }
    }
    this.picturedOwners.set(sku, owner);
    return owner;
  }

  /**
   * Whether this listing is up (`lib/collection/listed-on`). `before` is the
   * platform's view of the card as it was, `queued` whether a BSC change was
   * already waiting then: the writes of this transaction must not count.
   */
  async isLive(
    platform: Platform,
    cardId: Id<"cardChecklist">,
    key: string,
    before: ListingView,
    queued: boolean,
  ): Promise<boolean> {
    if (isUnlistedKey(key)) return false;
    if (platform === "ebay") return (await this.ebayLinks(cardId)).get(key)?.status === "live";
    if (platform === "myslabs") {
      const rows = this.myslabsRows.get(cardId);
      if (rows) {
        return rows.get(buildMyslabsSku(await this.skuOwnerPart(), cardId, key) ?? "")?.status === "live";
      }
      // The one link of this listing: a card keeps a link for every slab it ever had.
      const linkKey = `${cardId}|${key}`;
      let live = this.myslabsLive.get(linkKey);
      if (live === undefined) {
        const link = await this.ctx.db
          .query("myslabsListingLinks")
          .withIndex("by_owner_card_key", (q) =>
            q.eq("ownerId", this.ownerId).eq("cardId", cardId).eq("listingKey", key),
          )
          .unique();
        live = link?.status === "live";
        this.myslabsLive.set(linkKey, live);
      }
      return live;
    }
    // BSC keeps no row per card: the card is listed, in each condition it has stock in.
    const conditions = [...before.reasons.keys()].filter((k) => !isUnlistedKey(k));
    if (queued || !conditions.includes(key)) return false;
    const card = await this.card(cardId);
    if (!card || !carriesPlatformRef(card, "bsc")) return false;
    let record = this.syncs.get(card.selectorOptionId);
    if (record === undefined) {
      record = await this.ctx.db
        .query("marketplaceListingSyncs")
        .withIndex("by_owner_variant_platform", (q) =>
          q.eq("ownerId", this.ownerId).eq("variantId", card.selectorOptionId).eq("platform", "bsc"),
        )
        .unique();
      this.syncs.set(card.selectorOptionId, record);
    }
    const sync = record ? bscSyncFactsOf(record) : null;
    const bscRef = card.platformData?.bsc?.ref;
    const listedOn = bscListedOn({
      cardId,
      bscRef,
      hasBscLink: true,
      syncing: true,
      pushableConditions: conditions.length,
      outboxPending: false,
      sync,
    });
    if (listedOn === "listed") return true;
    // The panel reads "off" for what it cannot confirm: the set's last run
    // failed, or it has more problems than are kept. The listing may well be
    // up, so this check (only this one) counts it, when the set has ever
    // synced and no stored problem names the card.
    if (sync === null || sync.lastSuccessAt === undefined) return false;
    const unconfirmed = sync.status === "error" || (sync.problemsTotal ?? 0) > sync.problems.length;
    return (
      unconfirmed &&
      !sync.problems.some((p) => p.cardId === cardId || (bscRef !== undefined && p.platformCardId === bscRef))
    );
  }

  /**
   * Whether another card of its variant holds this card's BSC id: the drain
   * lists neither of them (`planBscSheet`, `shared_bsc_id`). A variant too big
   * to read whole is judged on the cards read: a twin past them goes unasked.
   */
  async sharesBscRef(card: Card): Promise<boolean> {
    const ref = card.platformData?.bsc?.ref;
    if (!ref) return false;
    let holders = this.bscRefs.get(card.selectorOptionId);
    if (!holders) {
      holders = new Map();
      let read = 0;
      if (await roomToRead(this.ctx)) {
        for await (const row of this.ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", card.selectorOptionId))) {
          const held = row.platformData?.bsc?.ref;
          if (held) holders.set(held, (holders.get(held) ?? 0) + 1);
          read += 1;
          if (read >= SHARED_REF_SCAN_CARDS) break;
          if (read % SHARED_REF_CHECK_EVERY === 0 && !(await roomToRead(this.ctx))) break;
        }
      }
      this.bscRefs.set(card.selectorOptionId, holders);
    }
    return (holders.get(ref) ?? 0) > 1;
  }

  private async sportValue(sportId: Card["sportId"]): Promise<Doc<"selectorOptions"> | null> {
    let sport = this.sports.get(sportId);
    if (sport === undefined) {
      sport = await this.ctx.db.get(sportId);
      this.sports.set(sportId, sport);
    }
    return sport;
  }

  /** The title one distinct copy's listing would go under (`lib/copyListingTitle`, as the drain composes it). */
  private async copyTitle(card: Card, copy: CopyTitleFacts, view: ListingView, max: number): Promise<string> {
    const sport = (await this.sportValue(card.sportId))?.value;
    return copyListingTitle({
      title: card.listingTitle,
      ...(typeof card.printRun === "number" ? { printRun: card.printRun } : {}),
      ...(sport ? { sport } : {}),
      copy,
      hasOtherListing: [...view.reasons.keys()].filter((k) => !isUnlistedKey(k)).length > 1,
      max,
    });
  }

  /**
   * Why the card itself keeps a listing from going up, whatever the copy.
   * `newListing`: judged as a listing not up yet (eBay holds a missing league
   * only then, `listingDrainEbay`).
   */
  async cardReasons(
    platform: Platform,
    card: Card,
    key: string,
    view: ListingView,
    newListing: boolean,
  ): Promise<Set<TakeDownReason>> {
    const out = new Set<TakeDownReason>();
    if (isUnlistedKey(key)) return out;
    // NEO-979: a distinct copy's listing goes under its own title.
    const copy = view.copies.get(key);
    const title = async (max: number): Promise<string> =>
      copy ? await this.copyTitle(card, copy, view, max) : card.listingTitle;
    switch (platform) {
      case "ebay": {
        if (!ebayListingText({ ...card, listingTitle: await title(EBAY_TITLE_MAX) }).ok) out.add("titleTooLong");
        if (newListing) {
          const { noLeague } = await ebayCardLeague(this.ctx, card, await this.sportValue(card.sportId), this.leagues);
          if (noLeague) out.add("noLeague");
        }
        break;
      }
      case "myslabs": {
        if (myslabsYearOf(card.features?.season) === null) out.add("noYear");
        const listingTitle = await title(MYSLABS_TITLE_MAX);
        if (!myslabsListingText({ ...card, listingTitle }, view.gradings.get(key)).ok) out.add("titleTooLong");
        break;
      }
      case "bsc":
        if (!carriesPlatformRef(card, "bsc")) out.add("noLink");
        break;
    }
    return out;
  }
}

/**
 * Whether a BSC change for a card is still queued (the card then reads
 * "queued", not listed). One card at a time, or for a batch one bounded read of
 * the owner's queue: a full batch has to fit the transaction's read limit.
 */
async function queuedOnBsc(
  ctx: MutationCtx,
  ownerId: string,
  cards: number,
): Promise<(cardId: Id<"cardChecklist">) => Promise<boolean>> {
  const rows = () =>
    ctx.db
      .query("listingOutbox")
      .withIndex("by_owner_platform_card", (q) => q.eq("ownerId", ownerId).eq("platform", "bsc"));
  if (cards > OUTBOX_SCAN_FROM_CARDS) {
    const all = await rows().take(OUTBOX_SCAN_ROWS + 1);
    if (all.length <= OUTBOX_SCAN_ROWS) {
      const queued = new Set<string>(all.map((row) => row.cardId));
      return async (cardId) => queued.has(cardId);
    }
  }
  return async (cardId) =>
    (await ctx.db
      .query("listingOutbox")
      .withIndex("by_owner_platform_card", (q) => q.eq("ownerId", ownerId).eq("platform", "bsc").eq("cardId", cardId))
      .first()) !== null;
}

interface Watched {
  cardId: Id<"cardChecklist">;
  /** Its lines as they were. */
  before: MyslabsListingCopy[];
  /** A BSC change was already waiting. */
  queued: boolean;
  /** eBay's hand-out of `before`, read before the writes where an unclaimed listing needs it. */
  ebayWas?: ListingView;
}

export interface ListingWatch {
  reads: Reads;
  /** The platforms still to ask about. */
  platforms: Platform[];
  cards: Watched[];
}

/** A line a write moves onto another card (`copyVersion.changeVersion`). */
export interface MovedLine {
  from: Id<"collectionCopies">;
  cardId: Id<"cardChecklist">;
  to: Id<"collectionCopies">;
}

/**
 * Before a write: the touched cards with stock for sale, as they are. Null
 * when nothing could come down that `takeDown` has not already confirmed.
 * `moreCardIds` is asked only past that point (it costs reads of its own).
 */
export async function watchListings(
  ctx: MutationCtx,
  ownerId: string,
  cardIds: ReadonlyArray<string>,
  takeDown: ReadonlyArray<Platform> | undefined,
  moreCardIds?: () => Promise<ReadonlyArray<string>>,
): Promise<ListingWatch | null> {
  const states = await listingStatesOf(ctx, ownerId);
  const platforms = PLATFORMS.filter((platform) => {
    if (takeDown?.includes(platform)) return false;
    const state = states.find((s) => s.platform === platform);
    // BSC is listed only while it syncs; an eBay or MySlabs link says so itself.
    return state !== undefined && (platform !== "bsc" || pushesCounts(state));
  });
  if (platforms.length === 0) return null;

  const wanted = new Set<Id<"cardChecklist">>();
  for (const raw of [...cardIds, ...(moreCardIds ? await moreCardIds() : [])]) {
    // A private card never lists.
    const id = ctx.db.normalizeId("cardChecklist", raw);
    if (id) wanted.add(id);
  }

  const reads = new Reads(ctx, ownerId);
  // A queued BSC row reads "queued", not listed: asked before the writes queue theirs.
  const isQueued = platforms.includes("bsc") ? await queuedOnBsc(ctx, ownerId, wanted.size) : null;
  const cards: Watched[] = [];
  for (const cardId of wanted) {
    const before = await reads.lines(cardId);
    if (!before.some((line) => line.homeIsBox)) continue;
    const handedOut =
      platforms.includes("ebay") &&
      before.some((line) => line.distinct && line.homeIsBox) &&
      (await reads.hasUnclaimedEbayListing(cardId));
    cards.push({
      cardId,
      before,
      queued: isQueued ? await isQueued(cardId) : false,
      ...(handedOut ? { ebayWas: await reads.view("ebay", cardId, before, { asItWas: true }) } : {}),
    });
  }
  return cards.length > 0 ? { reads, platforms, cards } : null;
}

/** One live listing that comes down. */
interface Down {
  platform: Platform;
  reason: TakeDownReason;
  listing: string;
}

/** What the writes so far would take down among the watched cards' listings. */
async function takenDown(watch: ListingWatch, moved: ReadonlyArray<MovedLine>): Promise<Down[]> {
  const { reads } = watch;
  const movedBy = new Map(moved.map((m) => [m.from as string, m]));
  const linesAfter = new Map<string, MyslabsListingCopy[]>();
  const linesOf = async (cardId: Id<"cardChecklist">) => {
    let lines = linesAfter.get(cardId);
    if (!lines) linesAfter.set(cardId, (lines = await reads.lines(cardId)));
    return lines;
  };
  const views = new Map<string, ListingView>();
  const viewOf = async (platform: Platform, cardId: Id<"cardChecklist">, handOut: boolean) => {
    const key = `${platform}|${cardId}|${handOut}`;
    let view = views.get(key);
    if (!view) {
      const lines = await linesOf(cardId);
      views.set(key, (view = await reads.view(platform, cardId, lines, handOut ? { asItWas: false } : undefined)));
    }
    return view;
  };

  const out: Down[] = [];
  for (const { cardId, before, queued, ebayWas } of watch.cards) {
    const left = await linesOf(cardId);
    // All its stock left sale, and none went to another card: nothing to ask.
    if (!left.some((l) => l.homeIsBox) && !before.some((l) => movedBy.has(l.copyId))) continue;
    // NEO-979: a distinct copy among the lines, or where one of them went.
    let split = [...before, ...left].some((l) => l.distinct && l.homeIsBox);
    for (const line of before) {
      const move = movedBy.get(line.copyId);
      if (move && (await linesOf(move.cardId)).some((l) => l.distinct && l.homeIsBox)) split = true;
    }
    for (const platform of watch.platforms) {
      /**
       * The listings this card loses. `handOut`: keyed as the drain keys them,
       * and judged on the links; otherwise on the fold's own keys, as though
       * every listing were up and any other one new (nothing is read for it).
       */
      const lostOf = async (handOut: boolean): Promise<Down[]> => {
        const judged = handOut || platform === "bsc";
        const was =
          handOut && platform === "ebay" && ebayWas
            ? ebayWas
            : await reads.view(platform, cardId, before, handOut ? { asItWas: true } : undefined);
        const after = await viewOf(platform, cardId, handOut);
        const isLive = async (onto: Id<"cardChecklist">, key: string) =>
          !judged || (await reads.isLive(platform, onto, key, was, queued));
        const lostListings: Down[] = [];
        for (const key of new Set(was.keyOf.values())) {
          if (isUnlistedKey(key)) continue;
          const stuck = new Set(was.reasons.get(key) ?? []);
          const options: Array<Set<TakeDownReason>> = [];
          // NEO-979: a key now a distinct copy's, none of whose lines were in this
          // listing, does not keep it up: its own lines are judged where they went.
          const taker = after.copies.has(key) && !membersOf(after, key).some((id) => was.keyOf.get(id) === key);
          if (hasStock(after, key) && !taker) {
            options.push(after.reasons.get(key) ?? new Set());
          } else {
            // Its stock left this listing: judge wherever it is still for sale.
            for (const copyId of membersOf(was, key)) {
              const move = movedBy.get(copyId);
              const onto = move ? move.cardId : cardId;
              const view = await viewOf(platform, onto, handOut);
              const nextKey = view.keyOf.get(move ? move.to : copyId);
              const card = nextKey === undefined ? null : await reads.card(onto);
              if (nextKey === undefined || !card) continue;
              // NEO-979: a distinct copy's eBay SKU names the copy, so its listing
              // follows it to another card and is revised, not made again.
              const followed = judged && platform === "ebay" && nextKey === key;
              const newListing =
                !followed && (!judged || onto !== cardId || !(await reads.isLive(platform, onto, nextKey, was, queued)));
              const reasons = new Set(view.reasons.get(nextKey) ?? []);
              for (const r of await reads.cardReasons(platform, card, nextKey, view, newListing)) reasons.add(r);
              // Only a version change can land on a card whose BSC id another
              // card holds too; looked up only when the old listing is up.
              if (platform === "bsc" && onto !== cardId && (await isLive(cardId, key)) && (await reads.sharesBscRef(card))) {
                reasons.add("noLink");
              }
              options.push(reasons);
            }
            const card = options.length === 0 ? null : await reads.card(cardId);
            if (!card) continue;
            for (const r of await reads.cardReasons(platform, card, key, was, false)) stuck.add(r);
          }
          const lost = reasonsThatTakeItDown(stuck, options);
          // The listing is read last: only a card that would lose one costs it.
          if (lost.length === 0 || !(await isLive(cardId, key))) continue;
          for (const reason of lost) lostListings.push({ platform, reason, listing: `${cardId}|${platform}|${key}` });
        }
        return lostListings;
      };
      if (platform === "bsc") out.push(...(await lostOf(false)));
      // A card whose listings could not be lost on the fold's own keys has none
      // to lose however they are handed out, unless a distinct copy is in play.
      else if (split || (await lostOf(false)).length > 0) out.push(...(await lostOf(true)));
    }
  }
  return out;
}

/**
 * After the writes: refuse (rolling them all back) when a live listing would
 * no longer be listable and its platform was not confirmed (`watchListings`
 * already left the confirmed ones out).
 */
export async function refuseTakeDown(
  watch: ListingWatch | null,
  moved: ReadonlyArray<MovedLine> = [],
): Promise<void> {
  if (!watch) return;
  watch.reads.written = true;
  // A few cards can afford it; a bigger batch keeps what it read (the transaction's read limit).
  if (watch.cards.length <= 3) watch.reads.forgetPhotos();
  const down = await takenDown(watch, moved);
  if (down.length === 0) return;

  const platforms = PLATFORMS.filter((p) => down.some((d) => d.platform === p));
  const entries = new Map<string, TakeDownEntry>();
  for (const platform of platforms) {
    for (const d of down) {
      if (d.platform !== platform) continue;
      const key = `${platform}|${d.reason}`;
      const entry = entries.get(key);
      if (entry) entry.count += 1;
      else {
        entries.set(key, {
          platform,
          reason: d.reason,
          count: 1,
          ...(d.reason === "belowMinimum" ? { minimumCents: await watch.reads.myslabsMinimum() } : {}),
        });
      }
    }
  }
  const reasons = [...entries.values()];
  const data: ListingComesDownData = {
    code: LISTING_COMES_DOWN,
    platforms,
    reasons,
    // Only `copyVersion.changeVersion` moves a line onto another card.
    message: takeDownMessage(reasons, new Set(down.map((d) => d.listing)).size, moved.length > 0),
  };
  throw new ConvexError(data);
}

/**
 * `myslabsConnect.setMinimum`, raising: refuse when live slabs the old minimum
 * let through are priced under the new one, unless `takeDown` has `myslabs`.
 * A slab's price is what the fold reads off its copies (the drain's own).
 * `MINIMUM_CHECK_LINKS` live links are looked at; with none found there the
 * walk goes on, to `MINIMUM_WALK_LINKS`, `MINIMUM_CHECK_LINES` or the
 * transaction's read limit (`READ_BYTES_RESERVE`). `capped`
 * says there may be more, and a walk cut short with none found still refuses.
 */
export async function refuseMinimumTakeDown(
  ctx: MutationCtx,
  ownerId: string,
  oldCents: number,
  newCents: number,
  takeDown: ReadonlyArray<Platform> | undefined,
): Promise<void> {
  if (newCents <= oldCents || takeDown?.includes("myslabs")) return;
  const links = await ctx.db
    .query("myslabsListingLinks")
    .withIndex("by_owner_status", (q) => q.eq("ownerId", ownerId).eq("status", "live"))
    .take(MINIMUM_WALK_LINKS + 1);
  if (links.length === 0) return;
  let capped = links.length > MINIMUM_WALK_LINKS;
  const reads = new Reads(ctx, ownerId);
  const skuPart = await myslabsSkuOwnerPart(ownerId);
  const views = new Map<string, { before: ListingView; after: ListingView }>();
  let count = 0;
  for (const [index, link] of links.slice(0, MINIMUM_WALK_LINKS).entries()) {
    if (index === MINIMUM_CHECK_LINKS && count > 0) {
      capped = true;
      break;
    }
    let view = views.get(link.cardId);
    if (!view) {
      if (reads.linesRead >= MINIMUM_CHECK_LINES || !(await roomToRead(ctx))) {
        capped = true;
        break;
      }
      const lines = await reads.lines(link.cardId);
      // NEO-979: where a card's slabs are handed out (a distinct copy, or a
      // second card slab), key them as the drain does, from the card's links.
      const handedOut = lines.some((l) => l.distinct && l.homeIsBox) || link.listingKey.endsWith("-S");
      const rows = handedOut ? await reads.myslabsLinks(link.cardId) : null;
      const linkOf = rows ? (sku: string) => rows.get(sku) ?? null : undefined;
      view = {
        before: myslabsView(lines, oldCents, skuPart, linkOf),
        after: myslabsView(lines, newCents, skuPart, linkOf),
      };
      views.set(link.cardId, view);
    }
    if (!hasStock(view.after, link.listingKey)) continue;
    const lost = reasonsThatTakeItDown(view.before.reasons.get(link.listingKey) ?? new Set(), [
      view.after.reasons.get(link.listingKey) ?? new Set(),
    ]);
    if (lost.length > 0) count += 1;
  }
  if (count === 0 && !capped) return;
  const data: ListingComesDownData = {
    code: LISTING_COMES_DOWN,
    platforms: ["myslabs"],
    reasons: [{ platform: "myslabs", reason: "belowMinimum", count, minimumCents: newCents, capped }],
    message: minimumTakeDownMessage(count, newCents, capped),
  };
  throw new ConvexError(data);
}
