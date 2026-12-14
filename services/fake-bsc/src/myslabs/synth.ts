/**
 * The fake MySlabs seller's answers (CONTRACT.md, "Fake MySlabs", "Slabs"):
 * create, read, update and delete a slab, and the seller's own lists. Pure
 * functions of the account state and the request, so the router, the control
 * routes and the sample walk all call them without HTTP.
 *
 * Field shapes follow the API spec (`/api/v2`) and the one capture of the real
 * API: a request's `price` and `shipping_cost` may be strings or numbers; an
 * API answer carries them as JSON numbers (the real slab responses do), while
 * the webhook's slab object keeps the spec's decimal strings. `external_id` is
 * stored and returned, a PUT carries the
 * whole slab (title, price, year, allow_offer, category, card_type,
 * publish_type). A refused write is DRF's `{field: [message]}`, the shapes
 * probed against the real API 2026-12-08 (NEO-761); a field the probe did not
 * reach uses the same pattern (CONTRACT.md lists which are which). What nothing
 * has answered (a PUT on a sold slab, an out-of-range page) is the fake's own
 * choice, listed in the contract as unconfirmed until a capture answers it.
 * A duplicate `external_id` is accepted (captured 2026-12-09, NEO-774): it is
 * not unique, so a create never looks one up.
 */
import { centsToNumber, centsToValue, MAX_SLABS, type FakePayment, type MyslabsAccountState, type Slab, type SlabEvent } from "./state";
import {
  badParamBody,
  fieldErrorBody,
  fieldNullBody,
  fieldRequiredBody,
  invalidChoiceMessage,
  invalidPublishTypeBody,
  MINIMUM_OFFER_REQUIRED_BODY,
  NOT_A_SELLER_BODY,
  NOT_FOUND_BODY,
  SERVER_ERROR_BODY,
} from "./errors";
import type { MyslabsAnswer } from "./oauth";
import type { MyslabsOp } from "./paths";

// ── The spec's enums ────────────────────────────────────────────────────────

export const PUBLISH_TYPES = ["SLABBED_CARD", "SLABBED_COMIC", "RAW_CARD_SINGLE", "RAW_CARD_LOT", "WAX", "RAW_COMIC_SINGLE", "RAW_COMIC_LOT"] as const;
export type PublishType = (typeof PUBLISH_TYPES)[number];

/** The human label the webhook's slab object carries (the API answers the enum). */
const PUBLISH_TYPE_LABELS: Record<PublishType, string> = {
  SLABBED_CARD: "Slabbed Card",
  SLABBED_COMIC: "Slabbed Comic",
  RAW_CARD_SINGLE: "Raw Card Single",
  RAW_CARD_LOT: "Raw Card Lot",
  WAX: "Wax",
  RAW_COMIC_SINGLE: "Raw Comic Single",
  RAW_COMIC_LOT: "Raw Comic Lot",
};

// The card lists are the real API's, in the order its refusals print them (the 2026-12-08 probe); the comic lists are the spec's.
export const CARD_CATEGORIES = ["BASEBALL", "BASKETBALL", "FOOTBALL", "HOCKEY", "SOCCER", "POKEMON", "FORMULA_ONE", "OTHER", "OTHER_NONSPORT"] as const;
export const COMIC_CATEGORIES = ["DC", "MARVEL", "OTHER", "IMAGE", "DARK_HORSE"] as const;
export const CARD_GRADERS = ["PSA", "BECKETT", "SGC", "CGC", "BVG", "CSG", "OTHER"] as const;
export const COMIC_GRADERS = ["CGC", "CGC_SIGNATURE", "CBCS", "CBCS_SIGNATURE"] as const;
export const CARD_CONDITIONS = ["MYSLABS_A", "MYSLABS_B", "MYSLABS_C", "MYSLABS_D", "MYSLABS_E"] as const;
export const COMIC_CONDITIONS = ["NEAR_MINT", "VERY_FINE", "FINE", "VERY_GOOD", "GOOD", "FAIR"] as const;
export const CARD_LOT_TYPES = ["INSERT_LOT", "PLAYER_LOT", "COMPLETE_SET", "PARTIAL_SET", "TEAM_SET", "OTHER"] as const;
export const COMIC_LOT_TYPES = ["SPEC_BOOK_LOT", "FULL_RUN", "PARTIAL_RUN", "OTHER"] as const;

const isComic = (t: PublishType): boolean => t === "SLABBED_COMIC" || t === "RAW_COMIC_SINGLE" || t === "RAW_COMIC_LOT";
const isGraded = (t: PublishType): boolean => t === "SLABBED_CARD" || t === "SLABBED_COMIC";
const categoriesOf = (t: PublishType): readonly string[] => (isComic(t) ? COMIC_CATEGORIES : CARD_CATEGORIES);
const gradersOf = (t: PublishType): readonly string[] => (t === "SLABBED_COMIC" ? COMIC_GRADERS : CARD_GRADERS);
const conditionsOf = (t: PublishType): readonly string[] | null =>
  t === "RAW_CARD_SINGLE" || t === "RAW_CARD_LOT" ? CARD_CONDITIONS : t === "RAW_COMIC_SINGLE" || t === "RAW_COMIC_LOT" ? COMIC_CONDITIONS : null;
const lotTypesOf = (t: PublishType): readonly string[] | null => (t === "RAW_CARD_LOT" ? CARD_LOT_TYPES : t === "RAW_COMIC_LOT" ? COMIC_LOT_TYPES : null);

function isPublishType(v: unknown): v is PublishType {
  return typeof v === "string" && (PUBLISH_TYPES as readonly string[]).includes(v);
}

// ── Limits ──────────────────────────────────────────────────────────────────

export const TITLE_MAX = 150;
export const DESCRIPTION_MAX = 10_000;
export const IMAGE_URL_MAX = 200;
export const EXTERNAL_ID_MAX = 255;
export const MAX_PAGE_COUNT = 100;
const MAX_MONEY_CENTS = 999_999_999;

/**
 * The fields a create or update must carry (spec order). On an update `card_type`
 * is required only when the slab is graded (and may be `null` there); a raw card's
 * PUT carries no `card_type` at all (NEO-763, U9: two real captures).
 */
const REQUIRED_CREATE = ["title", "price", "year", "publish_type", "category"] as const;
const REQUIRED_UPDATE = ["title", "price", "year", "allow_offer", "category", "card_type", "publish_type"] as const;

// ── Reading a slab body ─────────────────────────────────────────────────────

type Patch = Partial<Omit<Slab, "id" | "createdAt" | "updatedAt" | "viewCount" | "status" | "soldAt" | "payment" | "pendingOffers" | "envelopes">>;

/** A refusal is a 400 unless it says otherwise. */
type ReadResult = { ok: true; patch: Patch } | { ok: false; body: unknown; status?: number };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const present = (v: unknown): boolean => v !== undefined && v !== null && v !== "";

/** A decimal string (or a number) of at most two places to whole cents, or null. */
function readMoney(v: unknown): number | null {
  let cents: number;
  if (typeof v === "string") {
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(v)) return null;
    cents = Math.round(Number(v) * 100);
  } else if (typeof v === "number") {
    if (!Number.isFinite(v) || v < 0) return null;
    cents = Math.round(v * 100);
    if (Math.abs(cents / 100 - v) > 1e-9) return null;
  } else return null;
  return cents >= 0 && cents <= MAX_MONEY_CENTS ? cents : null;
}

function readImage(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length === 0 || v.length > IMAGE_URL_MAX || !/^https:\/\/[^\s/]+\S*$/.test(v)) return undefined;
  return v;
}

/**
 * Reads a create or update body. Required fields first, in the spec's order,
 * then each field's value. On an update the fields the body does not carry
 * stay as they are (`existing`).
 */
export function readSlabBody(body: unknown, mode: "create" | "update", existing?: Slab): ReadResult {
  if (!isObj(body)) return { ok: false, body: { error: "The request body must be a JSON object" } };
  const required = mode === "create" ? REQUIRED_CREATE : REQUIRED_UPDATE;
  for (const f of required) {
    // `card_type` is nullable on the wire and judged below with the publish type: a graded body without it gets the card-type message, a raw PUT may omit it (NEO-763).
    if (f === "card_type") continue;
    if (!(present(body[f]) || (f === "allow_offer" && typeof body[f] === "boolean"))) return { ok: false, body: body[f] === null ? fieldNullBody(f) : fieldRequiredBody(f) };
  }
  const bad = (f: string, message: string): ReadResult => ({ ok: false, body: fieldErrorBody(f, message) });
  const NUMBER = "A valid number is required.";
  const patch: Patch = {};
  // Probed 2026-12-08: a title past 150 characters is a 500, so it is the last refusal (every validation passed, then the write failed).
  let titleTooLong = false;

  if (body.title !== undefined) {
    if (typeof body.title !== "string") return bad("title", "Not a valid string.");
    if (body.title.length > TITLE_MAX) titleTooLong = true;
    patch.title = body.title;
  }
  if (body.price !== undefined) {
    const c = readMoney(body.price);
    if (c === null || c === 0) return bad("price", NUMBER);
    patch.priceCents = c;
  }
  if (body.shipping_cost !== undefined) {
    if (body.shipping_cost === null) patch.shippingCents = 0;
    else {
      const c = readMoney(body.shipping_cost);
      if (c === null) return bad("shipping_cost", NUMBER);
      patch.shippingCents = c;
    }
  }
  if (body.year !== undefined) {
    if (typeof body.year !== "number" || !Number.isInteger(body.year)) return bad("year", "A valid integer is required.");
    if (body.year < 1900) return bad("year", "Ensure this value is greater than or equal to 1900.");
    if (body.year > 2100) return bad("year", "Ensure this value is less than or equal to 2100.");
    patch.year = body.year;
  }
  const publishType: PublishType | undefined = body.publish_type === undefined ? (existing?.publishType as PublishType | undefined) : isPublishType(body.publish_type) ? body.publish_type : undefined;
  if (body.publish_type !== undefined) {
    if (publishType === undefined) return { ok: false, body: invalidPublishTypeBody(PUBLISH_TYPES) };
    patch.publishType = publishType;
  }
  if (publishType === undefined) return { ok: false, body: fieldRequiredBody("publish_type") };

  const category = body.category === undefined ? existing?.category : body.category;
  if (body.category !== undefined && !(typeof category === "string" && categoriesOf(publishType).includes(category))) return bad("category", invalidChoiceMessage("category", categoriesOf(publishType)));
  if (typeof category === "string") patch.category = category;

  if (isGraded(publishType)) {
    const cardTypeRefused = bad("card_type", invalidChoiceMessage("card type", gradersOf(publishType)));
    if (present(body.card_type)) {
      if (typeof body.card_type !== "string" || !gradersOf(publishType).includes(body.card_type)) return cardTypeRefused;
      patch.cardType = body.card_type;
    } else if (body.card_type === undefined) return cardTypeRefused; // probed: a graded create without card_type
    else if (body.card_type === null) patch.cardType = null; // not probed: the fake keeps accepting null
    if (body.grade !== undefined && body.grade !== null) {
      if (typeof body.grade !== "number" || !Number.isFinite(body.grade)) return bad("grade", NUMBER);
      if (body.grade > 10) return bad("grade", "Ensure this value is less than or equal to 10.0."); // probed with 11
      if (body.grade < 1) return bad("grade", "Ensure this value is greater than or equal to 1.0.");
      patch.grade = body.grade;
    } else if (body.grade === null) patch.grade = null;
  } else {
    // Real MySlabs answered 400 to `card_type: null` on a raw single PUT (capture of
    // 2026-12-07) and 200 with the key omitted (2026-12-08, NEO-763). The body text was not
    // recorded, so the fake's DRF null message stands in (inferred).
    if (mode === "update" && body.card_type === null) return { ok: false, body: fieldNullBody("card_type") };
    patch.cardType = null;
    patch.grade = null;
  }
  const conditions = conditionsOf(publishType);
  if (conditions) {
    if (present(body.condition)) {
      if (typeof body.condition !== "string" || !conditions.includes(body.condition)) return bad("condition", invalidChoiceMessage("condition", conditions));
      patch.condition = body.condition;
    } else if (body.condition === null) patch.condition = null;
  } else patch.condition = null;
  const lots = lotTypesOf(publishType);
  if (lots) {
    if (present(body.lot_type)) {
      if (typeof body.lot_type !== "string" || !lots.includes(body.lot_type)) return bad("lot_type", invalidChoiceMessage("lot type", lots));
      patch.lotType = body.lot_type;
    } else if (body.lot_type === null) patch.lotType = null;
  } else patch.lotType = null;

  if (body.for_sale !== undefined) {
    if (typeof body.for_sale !== "boolean") return bad("for_sale", "Must be a valid boolean.");
    patch.forSale = body.for_sale;
  }
  if (body.allow_offer !== undefined) {
    if (typeof body.allow_offer !== "boolean") return bad("allow_offer", "Must be a valid boolean.");
    patch.allowOffer = body.allow_offer;
  }
  if (body.minimum_offer !== undefined) {
    if (body.minimum_offer === null) {
      // Probed: null with offers on is "may not be null" (not the omitted-field answer). With offers off the fake still takes null (not probed).
      if (patch.allowOffer ?? existing?.allowOffer ?? false) return { ok: false, body: fieldNullBody("minimum_offer") };
      patch.minimumOffer = null;
    } else {
      const c = readMoney(body.minimum_offer);
      if (c === null) return bad("minimum_offer", NUMBER);
      patch.minimumOffer = c / 100;
    }
  }
  for (const [key, field] of [["slab_image_1", "image1"], ["slab_image_2", "image2"]] as const) {
    if (body[key] === undefined) continue;
    const u = readImage(body[key]);
    if (u === undefined) return bad(key, "Enter a valid URL.");
    patch[field] = u;
  }
  if (body.external_id !== undefined) {
    if (body.external_id === null) patch.externalId = null;
    else if (typeof body.external_id !== "string") return bad("external_id", "Not a valid string.");
    else if (body.external_id.length < 1) return bad("external_id", "This field may not be blank.");
    else if (body.external_id.length > EXTERNAL_ID_MAX) return bad("external_id", `Ensure this field has no more than ${EXTERNAL_ID_MAX} characters.`);
    else patch.externalId = body.external_id;
  }
  if (body.description !== undefined) {
    if (body.description === null) patch.description = null;
    else if (typeof body.description !== "string") return bad("description", "Not a valid string.");
    else if (body.description.length > DESCRIPTION_MAX) return bad("description", `Ensure this field has no more than ${DESCRIPTION_MAX} characters.`);
    else patch.description = body.description;
  }
  // The real rule (the 2026-12-08 probe): the slab as it will stand allows offers with no minimum.
  const allowOffer = patch.allowOffer ?? existing?.allowOffer ?? false;
  const minimumOffer = patch.minimumOffer !== undefined ? patch.minimumOffer : (existing?.minimumOffer ?? null);
  if (allowOffer && minimumOffer === null) return { ok: false, body: MINIMUM_OFFER_REQUIRED_BODY };
  if (titleTooLong) return { ok: false, status: 500, body: SERVER_ERROR_BODY };
  return { ok: true, patch };
}

// ── Rendering ───────────────────────────────────────────────────────────────

const iso = (ms: number): string => new Date(ms).toISOString();

function statusLabel(s: Slab): string {
  if (s.status === "PAYMENT_PENDING") return "Payment Pending";
  if (s.status === "SOLD") return "Sold BIN";
  return s.forSale ? "Buy It Now" : "Not for Sale";
}

function paymentWire(p: FakePayment | null): Record<string, unknown> | null {
  if (!p) return null;
  return {
    id: p.id,
    completion_date: p.completionDate,
    buyer: p.buyer,
    buyer_email: p.buyerEmail,
    invoice_id: p.invoiceId,
    price: centsToValue(p.priceCents),
    fee: centsToValue(p.feeCents),
    buyer_shipping_address: p.completionDate === null ? null : p.address,
    tracking_number: p.trackingNumber,
  };
}

/** A slab as the API and the webhook carry it. `payment` is the caller's choice (the API: paid sales only, and the key is absent without one). */
export function slabWire(s: Slab, form: "api" | "webhook", payment: FakePayment | null): Record<string, unknown> {
  const type = s.publishType as PublishType;
  const hosted = (n: 1 | 2, thumb: boolean): string | null => ((n === 1 ? s.image1 : s.image2) === null ? null : `https://fake.myslabs.invalid/media/${thumb ? "thumb/" : ""}${s.id}_${n}.jpg`);
  return {
    id: s.id,
    title: s.title,
    description: s.description,
    status: statusLabel(s),
    sold: s.status !== "ON_SALE",
    for_sale: s.status === "ON_SALE" && s.forSale,
    sold_date: s.soldAt === null ? null : iso(s.soldAt),
    created_date: iso(s.createdAt).slice(0, 10),
    updated_date: iso(s.updatedAt),
    year: s.year,
    card_type: s.cardType,
    slab_link: `https://myslabs.com/slab/view/${s.id}/`,
    // The API answers null on a slab without a lot type (captured); the webhook doc shows a string.
    lot_type: s.lotType ?? (form === "webhook" ? "" : null),
    allow_offer: s.allowOffer,
    // The API answers numbers (captured); the webhook doc says strings.
    price: form === "webhook" ? centsToValue(s.priceCents) : centsToNumber(s.priceCents),
    shipping_cost: form === "webhook" ? centsToValue(s.shippingCents) : centsToNumber(s.shippingCents),
    view_count: s.viewCount,
    slab_image_1: hosted(1, false),
    slab_image_1_thumbnail: hosted(1, true),
    slab_image_2: hosted(2, false),
    slab_image_2_thumbnail: hosted(2, true),
    external_id: s.externalId,
    publish_type: form === "webhook" ? PUBLISH_TYPE_LABELS[type] : s.publishType,
    ...(isGraded(type) && s.grade !== null ? { grade: s.grade } : {}),
    ...(conditionsOf(type) && s.condition !== null ? { condition: s.condition } : {}),
    category: s.category,
    ...(s.allowOffer && s.minimumOffer !== null ? { minimum_offer: s.minimumOffer } : {}),
    // The captured API answer has no `payment` key on an unpaid slab; the webhook's is `null` until paid.
    ...(form === "webhook" || payment !== null ? { payment: paymentWire(payment) } : {}),
  };
}

/** The API's slab: its payment appears only once the buyer has paid. */
export function apiSlab(s: Slab): Record<string, unknown> {
  return slabWire(s, "api", s.payment && s.payment.completionDate !== null ? s.payment : null);
}

// ── The seller's calls ──────────────────────────────────────────────────────

export interface SlabCall {
  op: MyslabsOp;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  now: number;
  /** A seller, or an account that is not an approved seller. */
  seller: boolean;
}

const FOR_SALE_SORTS = ["created_date_desc", "created_date_asc", "updated_date_desc", "updated_date_asc", "price_desc", "price_asc"];
const SOLD_SORTS = ["completion_date_desc", "completion_date_asc", "price_desc", "price_asc"];

function slabIdOf(params: Record<string, string>): number | null {
  const v = params.slabId;
  return typeof v === "string" && /^[1-9]\d{0,14}$/.test(v) ? Number(v) : null;
}

function intParam(q: URLSearchParams, name: string, def: number, max: number): number | null {
  const raw = q.get(name);
  if (raw === null) return def;
  if (!/^\d{1,9}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= max ? n : null;
}

/**
 * `status`, `query`, `sort`, `page`, `page_count` of `GET /slabs` and `GET
 * /my/slabs`. What the real API does with a slab made through the API:
 *
 *   - `GET /my/slabs` lists the seller's live slabs, as a bare array, for
 *     `status=for-sale` and for no status (read-only probe 2026-12-13, vacation
 *     mode off: all 6 live slabs, both created-date sorts). `query` matches the
 *     title only (a slab's `external_id` as the query found nothing, a title
 *     word found every slab holding it), and a page past the end is `200 []`.
 *     `status=sold` lists real sales.
 *   - While the seller's account is in vacation mode the for-sale and no-status
 *     lists answer `[]` whatever the account holds (NEO-774, 2026-12-09; MySlabs
 *     support named the cause afterwards). The sold list is not affected.
 *   - `GET /slabs` (everyone's) never lists an API slab for any query (captured
 *     2026-12-09, not re-probed since).
 *
 * Whether a `for_sale:false` slab is on the for-sale list is unanswered (U8);
 * the fake leaves it off, as its `for_sale` field says it is not for sale.
 */
export function listSlabs(account: MyslabsAccountState | null, q: URLSearchParams, scope: "public" | "mine"): MyslabsAnswer {
  const status = q.get("status") ?? "for-sale";
  if (status !== "for-sale" && status !== "sold") return { status: 400, body: badParamBody("status") };
  const sort = q.get("sort") ?? "price_desc";
  if (!(status === "sold" ? SOLD_SORTS : FOR_SALE_SORTS).includes(sort)) return { status: 400, body: badParamBody("sort") };
  const page = intParam(q, "page", 1, 1_000_000);
  if (page === null) return { status: 400, body: badParamBody("page") };
  const pageCount = intParam(q, "page_count", 1, MAX_PAGE_COUNT);
  if (pageCount === null) return { status: 400, body: badParamBody("page_count") };
  const terms = (q.get("query") ?? "").toLowerCase().split(/\s+/).filter((t) => t.length > 0);

  // The public search never finds an API slab (above); vacation mode hides the seller's for-sale list.
  if (scope === "public") return { status: 200, body: [] };
  if (status === "for-sale" && account?.vacation === true) return { status: 200, body: [] };
  // `sold` lists a sale from the moment a buyer is committed (payment pending) on; `for-sale` lists what is live.
  const rows = [...(account?.slabs.values() ?? [])].filter((s) => (status === "sold" ? s.status !== "ON_SALE" : s.status === "ON_SALE" && s.forSale));
  const matching = rows.filter((s) => terms.every((t) => s.title.toLowerCase().includes(t)));
  const key = (s: Slab): number => {
    if (sort.startsWith("price")) return s.priceCents;
    if (sort.startsWith("created")) return s.createdAt;
    if (sort.startsWith("updated")) return s.updatedAt;
    return s.soldAt ?? 0;
  };
  const dir = sort.endsWith("_asc") ? 1 : -1;
  matching.sort((a, b) => (key(a) - key(b)) * dir || (a.id - b.id) * dir);
  const from = (page - 1) * pageCount;
  return { status: 200, body: matching.slice(from, from + pageCount).map(apiSlab) };
}

export function answerSlabs(account: MyslabsAccountState | null, call: SlabCall): MyslabsAnswer {
  const { op } = call;
  if (op === "listSlabs" || op === "mySlabs") return listSlabs(account, call.query, op === "listSlabs" ? "public" : "mine");

  if (op === "createSlab") {
    if (!call.seller || !account) return { status: 403, body: NOT_A_SELLER_BODY };
    const read = readSlabBody(call.body, "create");
    if (!read.ok) return { status: read.status ?? 400, body: read.body };
    if (account.slabs.size >= MAX_SLABS) return { status: 400, body: { error: "Too many slabs" } };
    const p = read.patch;
    account.lastSlabId += 1;
    const slab: Slab = {
      id: account.lastSlabId,
      title: p.title!,
      description: p.description ?? null,
      publishType: p.publishType!,
      category: p.category!,
      cardType: p.cardType ?? null,
      lotType: p.lotType ?? null,
      grade: p.grade ?? null,
      condition: p.condition ?? null,
      year: p.year!,
      priceCents: p.priceCents!,
      shippingCents: p.shippingCents ?? 0,
      forSale: p.forSale ?? true,
      allowOffer: p.allowOffer ?? false,
      minimumOffer: p.minimumOffer ?? null,
      image1: p.image1 ?? null,
      image2: p.image2 ?? null,
      externalId: p.externalId ?? null,
      createdAt: call.now,
      updatedAt: call.now,
      viewCount: 0,
      status: "ON_SALE",
      soldAt: null,
      payment: null,
      pendingOffers: 0,
      envelopes: {},
    };
    account.slabs.set(slab.id, slab);
    return { status: 201, body: apiSlab(slab) };
  }

  const id = slabIdOf(call.params);
  const found = id === null || !account ? undefined : account.slabs.get(id);

  if (op === "getSlab") {
    if (!found) return { status: 404, body: NOT_FOUND_BODY };
    return { status: 200, body: apiSlab(found) };
  }

  if (op === "updateSlab") {
    if (!call.seller) return { status: 403, body: NOT_A_SELLER_BODY };
    if (!found) return { status: 404, body: NOT_FOUND_BODY };
    const read = readSlabBody(call.body, "update", found);
    if (!read.ok) return { status: read.status ?? 400, body: read.body };
    // Not in the spec (the open question on a PUT of a sold slab): refused like the delete is.
    if (found.status !== "ON_SALE") return { status: 403, body: { detail: found.status === "SOLD" ? "Cannot update a sold slab" : "Cannot update a slab that is being paid for" } };
    Object.assign(found, read.patch, { updatedAt: call.now });
    return { status: 200, body: apiSlab(found) };
  }

  if (op === "deleteSlab") {
    if (!found || !account) return { status: 404, body: NOT_FOUND_BODY };
    if (found.status === "SOLD") return { status: 403, body: { detail: "Cannot delete a sold slab" } };
    const reject = (call.query.get("reject_pending_offers") ?? "false").toLowerCase() === "true";
    if (found.status === "PAYMENT_PENDING" || (found.pendingOffers > 0 && !reject)) {
      return { status: 403, body: { detail: "Cannot delete a slab that is being paid for or has active offers" } };
    }
    account.slabs.delete(found.id);
    return { status: 204 };
  }
  return { status: 404, body: NOT_FOUND_BODY };
}

// ── Sales (the control routes) ──────────────────────────────────────────────

const FIRST_NAMES = ["Alex", "Sam", "Jordan", "Casey", "Riley"];

function syntheticPayment(account: MyslabsAccountState, s: Slab): FakePayment {
  account.lastPaymentId += 1;
  const n = account.lastPaymentId;
  const buyer = `${FIRST_NAMES[n % FIRST_NAMES.length]} Fakebuyer`;
  return {
    id: n,
    completionDate: null,
    buyer,
    buyerEmail: `buyer-${n}@fake.invalid`,
    invoiceId: `INV-${n}`,
    priceCents: s.priceCents,
    feeCents: Math.round(s.priceCents * 0.045),
    address: { name: buyer, line1: "1 Fake Street", city: "Austin", state: "TX", zip: "78701", country: "US" },
    trackingNumber: null,
  };
}

export type MarkResult = { ok: true; envelope: unknown } | { ok: false; status: 404 | 409; error: string };

/** The webhook envelope for `event` (CONTRACT.md, "Fake MySlabs", "Sales"). */
export function envelopeFor(s: Slab, event: SlabEvent, at: number): Record<string, unknown> {
  const payment = event === "SOLD_PAYMENT_PENDING" ? null : s.payment;
  return { slab: slabWire(s, "webhook", payment), event_type: event, event_timestamp: iso(event === "PAYMENT_COMPLETE" && s.soldAt !== null ? s.soldAt : at) };
}

/**
 * Moves a slab through a sale. Legal: ON_SALE -> pending (SOLD_PAYMENT_PENDING),
 * ON_SALE or pending -> paid (PAYMENT_COMPLETE; the first is a Buy It Now paid
 * at once), pending -> back on sale (NON_PAYMENT). Stores the envelope as it
 * was at that moment, so a test can send events out of order.
 */
export function markSlab(account: MyslabsAccountState, slabId: number, event: SlabEvent, now: number): MarkResult {
  const s = account.slabs.get(slabId);
  if (!s) return { ok: false, status: 404, error: "no such slab" };
  if (event === "SOLD_PAYMENT_PENDING") {
    if (s.status !== "ON_SALE" || !s.forSale) return { ok: false, status: 409, error: "the slab is not on sale" };
    s.status = "PAYMENT_PENDING";
    s.soldAt = null;
    s.payment = syntheticPayment(account, s);
  } else if (event === "PAYMENT_COMPLETE") {
    if (s.status === "SOLD") return { ok: false, status: 409, error: "the slab is already paid" };
    if (s.status === "ON_SALE" && !s.forSale) return { ok: false, status: 409, error: "the slab is not on sale" };
    if (!s.payment) s.payment = syntheticPayment(account, s);
    s.status = "SOLD";
    s.soldAt = now;
    s.payment.completionDate = iso(now);
  } else {
    if (s.status !== "PAYMENT_PENDING") return { ok: false, status: 409, error: "the slab is not awaiting payment" };
    s.status = "ON_SALE";
    s.soldAt = null;
  }
  s.updatedAt = now;
  const envelope = envelopeFor(s, event, now);
  s.envelopes[event] = envelope;
  return { ok: true, envelope };
}
