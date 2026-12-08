/**
 * One sample seller walked through NB's whole MySlabs flow, answer by answer:
 * token, create, read, update, the seller's lists, a sale, delete. The fake's
 * own answers, keyed by the capture endpoint names (`captures.ts`), so the
 * write captures and the unit tests read the same synthesis and none of them
 * can drift from it.
 */
import { tokenAnswer, type MyslabsAnswer } from "./oauth";
import { MYSLABS_ROUTES, type MyslabsOp } from "./paths";
import { newAccountState } from "./state";
import { answerSlabs, markSlab } from "./synth";
import { createMyslabsTokens, FAKE_MYSLABS_CLIENT_SECRET, fakeMyslabsClientId } from "./tokens";

const SAMPLE_NOW = Date.parse("2026-01-02T03:04:05.000Z");

/** The variant of the create capture the second POST with a reused `external_id` is filed under. */
export const DUPLICATE = "duplicate";
/** The variant of the update (and of the create) capture a refused write (a 4xx other than 401 or 429) is filed under. */
export const REFUSED = "refused";
/** The variant of the `my/slabs` capture that lists sold slabs. */
export const SOLD = "sold";

/** The capture endpoint name of an op, with an optional variant (`#sold`). */
export function endpointName(op: MyslabsOp, variant?: string): string {
  const r = MYSLABS_ROUTES.find((x) => x.op === op);
  if (!r) throw new Error(`no route for ${op}`);
  return `${r.method} ${r.template}${variant ? ` #${variant}` : ""}`;
}

/** The body NB's drain (and the recorder's capture) sends for a raw card. */
export function sampleCreateBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "2024 Sample Base #1 Vorkle",
    price: "12.50",
    shipping_cost: "0.00",
    year: 2024,
    publish_type: "RAW_CARD_SINGLE",
    category: "BASEBALL",
    condition: "MYSLABS_A",
    for_sale: true,
    allow_offer: true,
    minimum_offer: "8.75",
    slab_image_1: "https://www.neonbinder.io/placeholder-fixtures/01-vorkle-front.jpg",
    external_id: "NB3-samplecard-R-A",
    ...over,
  };
}

let cached: Record<string, MyslabsAnswer> | null = null;

/** Every sample answer, by capture endpoint name. Computed once. */
export function sampleAnswers(): Record<string, MyslabsAnswer> {
  if (cached) return cached;
  const out: Record<string, MyslabsAnswer> = {};
  const tokens = createMyslabsTokens({ secret: "sample", now: () => SAMPLE_NOW });
  const basic = `Basic ${Buffer.from(`${fakeMyslabsClientId("sample")}:${FAKE_MYSLABS_CLIENT_SECRET}`).toString("base64")}`;
  out[endpointName("token")] = tokenAnswer(tokens, basic, { grant_type: "client_credentials", scope: "read write" });

  const account = newAccountState();
  const call = (op: MyslabsOp, extra: { params?: Record<string, string>; query?: string; body?: unknown } = {}): MyslabsAnswer =>
    answerSlabs(account, { op, params: extra.params ?? {}, query: new URLSearchParams(extra.query ?? ""), body: extra.body, now: SAMPLE_NOW, seller: true });

  const created = call("createSlab", { body: sampleCreateBody() });
  out[endpointName("createSlab")] = created;
  const id = String((created.body as { id: number }).id);
  out[endpointName("getSlab")] = call("getSlab", { params: { slabId: id } });
  out[endpointName("updateSlab")] = call("updateSlab", {
    params: { slabId: id },
    body: sampleCreateBody({ price: "11.00", card_type: null }),
  });
  // The fake's own refusal of a PUT: a required field missing, in DRF's `{field: [message]}` shape (probed on POST, NEO-761). What real MySlabs refuses on a PUT comes from a capture.
  const { title: _omitted, ...withoutTitle } = sampleCreateBody({ price: "11.00", card_type: null });
  out[endpointName("updateSlab", REFUSED)] = call("updateSlab", { params: { slabId: id }, body: withoutTitle });
  // The refused create: offers on and no minimum_offer (real MySlabs: HTTP 400, 2026-12-08 probe).
  const { minimum_offer: _noMinimum, ...withoutMinimum } = sampleCreateBody({ external_id: "NB3-samplecard-R-NOMIN" });
  out[endpointName("createSlab", REFUSED)] = call("createSlab", { body: withoutMinimum });
  out[endpointName("mySlabs")] = call("mySlabs", { query: "status=for-sale&page=1&page_count=1" });
  out[endpointName("createSlab", DUPLICATE)] = call("createSlab", { body: sampleCreateBody() });

  // A sale, for the sold list.
  const sold = call("createSlab", { body: sampleCreateBody({ external_id: "NB3-samplecard-R-B" }) });
  const soldId = (sold.body as { id: number }).id;
  markSlab(account, soldId, "SOLD_PAYMENT_PENDING", SAMPLE_NOW);
  markSlab(account, soldId, "PAYMENT_COMPLETE", SAMPLE_NOW);
  out[endpointName("mySlabs", SOLD)] = call("mySlabs", { query: "status=sold&page=1&page_count=1" });

  out[endpointName("deleteSlab")] = call("deleteSlab", { params: { slabId: id }, query: "reject_pending_offers=true" });
  cached = out;
  return out;
}
