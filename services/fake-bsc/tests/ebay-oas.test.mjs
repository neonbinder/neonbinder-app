// The fake eBay's synthesised answers against eBay's own OpenAPI contracts:
// every key path an answer carries must exist in the published 2xx schema of
// that operation (tests/fixtures/ebay-oas-response-paths.json). Synthesis may
// carry fewer fields than eBay; it must never invent one.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { sampleAnswers } = require("../dist/src/ebay/sample.js");
const { shapeOf } = require("../dist/src/shape.js");
const { renderOrder } = require("../dist/src/ebay/synth.js");
const { EBAY_CAPTURE_ENDPOINTS } = require("../dist/src/ebay/captures.js");
const fixture = require("./fixtures/ebay-oas-response-paths.json");

/** `{param}` names differ between eBay's contracts and the fake's templates: compare without them. */
const norm = (k) => k.replace(/\{[^}]+\}/g, "{}").replace(/\/$/, "");
const OAS = new Map(Object.entries(fixture.operations).map(([k, v]) => [norm(k), v]));

/** The OAS operation a capture endpoint name is, or null (the token endpoint and the 204 writes have no schema). */
function oasFor(name) {
  const m = /^(\w+) ebay\/(?:api|apiz|apim)\/([^ #]+)/.exec(name);
  return OAS.get(norm(`${m[1]} /${m[2].replace(/:[A-Za-z]+/g, "{}")}`)) ?? null;
}

/**
 * eBay's Inventory contract types `product.aspects` as a string, but the API
 * sends (and NB writes) a map of name to values. Paths below it are allowed.
 */
const isAspectsMap = (p) => /(^|\.)product\.aspects\./.test(p);

const answers = sampleAnswers();

describe("eBay OpenAPI conformance", () => {
  it("the sample walk answers every capture endpoint", () => {
    assert.deepEqual(Object.keys(answers).sort(), [...EBAY_CAPTURE_ENDPOINTS].sort());
  });

  for (const [name, a] of Object.entries(answers)) {
    if (a.status < 200 || a.status > 299 || a.body === undefined) continue;
    const op = oasFor(name);
    if (!op) continue;
    it(`${name} stays inside eBay's ${a.status} schema`, () => {
      const allowed = op[String(a.status)];
      assert.ok(allowed, `eBay documents no ${a.status} for ${name} (it has ${Object.keys(op).join(", ")})`);
      const invented = Object.keys(shapeOf(a.body)).filter((p) => !(p in allowed) && !isAspectsMap(p));
      assert.deepEqual(invented, []);
    });
  }

  it("a fulfilled order (fulfillmentHrefs, per-line fulfilment status) stays inside eBay's getOrders schema (NEO-810)", () => {
    const order = {
      orderId: "12-34567-89012",
      creationDate: "2026-12-14T00:00:00.000Z",
      lastModifiedDate: "2026-12-14T00:00:00.000Z",
      paymentStatus: "PAID",
      fulfillmentStatus: "FULFILLED",
      cancelled: false,
      lines: [{ lineItemId: "1", sku: "S", title: "T", quantity: 1, priceCents: 100, legacyItemId: "2" }],
      fulfillments: [{ fulfillmentId: "3", shipmentTrackingNumber: "T", shippingCarrierCode: "UPS", shippedDate: "2026-12-14T00:00:00.000Z", lineItems: [{ lineItemId: "1", quantity: 1 }] }],
    };
    const allowed = OAS.get(norm("GET /sell/fulfillment/v1/order"))["200"];
    const rendered = shapeOf({ orders: [renderOrder(order, "u")] });
    assert.ok("orders[].fulfillmentHrefs" in rendered);
    const invented = Object.keys(rendered).filter((p) => !(p in allowed));
    assert.deepEqual(invented, []);
  });

  it("an order with order-level, line-level and pending refunds stays inside eBay's getOrders schema (NEO-903)", () => {
    const base = { orderId: "12-34567-89012", creationDate: "2026-12-14T00:00:00.000Z", lastModifiedDate: "2026-12-14T00:00:00.000Z", paymentStatus: "PARTIALLY_REFUNDED", fulfillmentStatus: "NOT_STARTED", cancelled: false, fulfillments: [] };
    const refund = (n, status, lineIndex) => ({ refundId: `000000000${n}`, refundReferenceId: `ref${n}`, amountCents: 98, status, refundDate: "2026-12-15T00:00:00.000Z", lineIndex });
    const order = {
      ...base,
      lines: [{ lineItemId: "1", sku: "S", title: "T", quantity: 1, priceCents: 500, legacyItemId: "2" }],
      refunds: [refund(1, "REFUNDED", null), refund(2, "PENDING", 0)],
    };
    const allowed = OAS.get(norm("GET /sell/fulfillment/v1/order"))["200"];
    const rendered = shapeOf({ orders: [renderOrder(order, "u")] });
    assert.ok("orders[].paymentSummary.refunds[].refundStatus" in rendered);
    assert.ok("orders[].lineItems[].refunds[].refundReferenceId" in rendered);
    assert.deepEqual(Object.keys(rendered).filter((p) => !(p in allowed)), []);
    // With none, the empty array alone is rendered.
    const empty = shapeOf({ orders: [renderOrder({ ...order, refunds: [] }, "u")] });
    assert.ok("orders[].paymentSummary.refunds" in empty);
    assert.deepEqual(Object.keys(empty).filter((p) => !(p in allowed)), []);
  });

  it("the sample walk covers DELETE offer: a 204 with no body, so it adds nothing to the schema count below", () => {
    const del = answers["DELETE ebay/api/sell/inventory/v1/offer/:offerId"];
    assert.ok(del, "the walk answers deleteOffer");
    assert.equal(del.status, 204);
    assert.equal(del.body, undefined);
    // The offer it deletes is the one whose publish was refused (it also stays 400 in the refusal check).
    assert.equal(answers["POST ebay/api/sell/inventory/v1/offer/:offerId/publish #refused"].status, 400);
  });

  it("covers the operations NB reads (no silent skip)", () => {
    const checked = Object.entries(answers).filter(([n, a]) => a.status >= 200 && a.status < 300 && a.body !== undefined && oasFor(n));
    // 2xx answers with a body and a schema in the fixture: everything but the token endpoint, the opt_in 409,
    // `enable` (the sandbox answers it 200 with no body) and the Notification API's getTopic and
    // getSubscriptions reads (NEO-1118), whose paths ebay-order-notices.test.mjs checks instead.
    assert.equal(checked.length, 20, `checked ${checked.length} answers`);
  });

  it("eBay's error body is the documented ErrorDetailV3 envelope", () => {
    const refused = answers["POST ebay/api/sell/inventory/v1/offer/:offerId/publish #refused"];
    assert.equal(refused.status, 400);
    assert.deepEqual(Object.keys(shapeOf(refused.body)).sort(), ["", "errors", "errors[]", "errors[].category", "errors[].domain", "errors[].errorId", "errors[].message"]);
    // The sandbox refused publish with 25007, not 25002 (CONTRACT.md, "Write and read captures (eBay)").
    assert.equal(refused.body.errors[0].errorId, 25007);
  });

  it("enable answers 200 with no body, as the sandbox did", () => {
    const enable = answers["POST ebay/api/sell/inventory/v1/location/:merchantLocationKey/enable"];
    assert.equal(enable.status, 200);
    assert.equal(enable.body, undefined);
  });
});
