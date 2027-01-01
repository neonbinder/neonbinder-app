// The fake eBay's Notification API and the signed ORDER_CONFIRMATION notice
// (NEO-1118, CONTRACT.md "Order notices"). In-process fake on 127.0.0.1 only;
// nothing here reaches eBay.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createVerify } from "node:crypto";
import { ADMIN_KEY, CALLER, LOADER, setLogSink, startFake } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { FAKE_EBAY_CLIENT_ID, FAKE_EBAY_CLIENT_SECRET } = require("../dist/src/ebay/tokens.js");
const { FAKE_EBAY_PUBLIC_KEY_ID } = require("../dist/src/ebay/notificationKey.js");
const { FAKE_EBAY_NOTIFICATION_DESTINATION_ID, EBAY_ORDER_TOPIC_ID } = require("../dist/src/ebay/notifications.js");
const { EBAY_ORDER_NOTICE_CAPTURES, EBAY_CAPTURE_ENDPOINTS, EBAY_REQUIRED_CAPTURES, ebaySynthesisedCapture } = require("../dist/src/ebay/captures.js");
const { sampleAnswers } = require("../dist/src/ebay/sample.js");
const { shapeOf } = require("../dist/src/shape.js");

const BASIC = `Basic ${Buffer.from(`${FAKE_EBAY_CLIENT_ID}:${FAKE_EBAY_CLIENT_SECRET}`).toString("base64")}`;
const BASE = "/ebay/api/commerce/notification/v1";
const SUBS = `${BASE}/subscription`;

async function ebay(fake, method, path, { token, body, form, extra = {} } = {}) {
  const headers = { ...fake.headers(CALLER), ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  } else if (form !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  }
  const res = await fetch(`${fake.base}${path}`, { method, headers, body: payload });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const tokenCall = (fake, form) => ebay(fake, "POST", "/ebay/api/identity/v1/oauth2/token", { form, extra: { authorization: BASIC } });

async function userToken(fake, ns, seller) {
  const c = await fake.call("POST", "/__fake/ebay/consent", { body: { ns, ...(seller ? { seller } : {}) } });
  const t = await tokenCall(fake, { grant_type: "authorization_code", code: c.body.code, redirect_uri: "nb-ru" });
  assert.equal(t.status, 200);
  return t.body.access_token;
}

async function appToken(fake) {
  return (await tokenCall(fake, { grant_type: "client_credentials" })).body.access_token;
}

const subscription = (over = {}) => ({
  topicId: "ORDER_CONFIRMATION",
  destinationId: FAKE_EBAY_NOTIFICATION_DESTINATION_ID,
  status: "ENABLED",
  payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: "1.0" },
  ...over,
});

const errorId = (r) => r.body.errors[0].errorId;
const idFrom = (r) => r.headers.get("location").split("/").pop();
const list = async (fake, token) => (await ebay(fake, "GET", SUBS, { token })).body;

describe("fake eBay: notification subscriptions", () => {
  let fake;
  before(async () => (fake = await startFake()));
  after(() => fake.close());

  it("exports the one destination id and topic", () => {
    assert.equal(FAKE_EBAY_NOTIFICATION_DESTINATION_ID, "fa4e0000-0000-4000-8000-00000000de57");
    assert.equal(EBAY_ORDER_TOPIC_ID, "ORDER_CONFIRMATION");
  });

  it("creates, lists, enables and deletes a seller's subscription", async () => {
    const token = await userToken(fake, "sub-ns-1");
    assert.deepEqual(await list(fake, token), { href: "/commerce/notification/v1/subscription?limit=20", limit: 20, total: 0, subscriptions: [] });

    const made = await ebay(fake, "POST", SUBS, { token, body: subscription({ status: "DISABLED" }) });
    assert.equal(made.status, 201);
    assert.equal(made.body, null);
    const id = idFrom(made);
    assert.match(made.headers.get("location"), /\/commerce\/notification\/v1\/subscription\/[0-9a-f-]{36}$/);

    const listed = await list(fake, token);
    assert.equal(listed.total, 1);
    const [s] = listed.subscriptions;
    assert.equal(s.subscriptionId, id);
    assert.equal(s.topicId, "ORDER_CONFIRMATION");
    assert.equal(s.destinationId, FAKE_EBAY_NOTIFICATION_DESTINATION_ID);
    assert.equal(s.status, "DISABLED");
    assert.deepEqual(s.payload, { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: "1.0" });

    assert.equal((await ebay(fake, "POST", `${SUBS}/${id}/enable`, { token })).status, 204);
    assert.equal((await ebay(fake, "POST", `${SUBS}/${id}/enable`, { token })).status, 204, "a retry is safe");
    assert.equal((await list(fake, token)).subscriptions[0].status, "ENABLED");

    assert.equal((await ebay(fake, "DELETE", `${SUBS}/${id}`, { token })).status, 204);
    assert.equal((await list(fake, token)).total, 0);
    for (const r of [await ebay(fake, "DELETE", `${SUBS}/${id}`, { token }), await ebay(fake, "POST", `${SUBS}/${id}/enable`, { token })]) {
      assert.equal(r.status, 404);
      assert.equal(errorId(r), 195013);
    }
  });

  it("refuses each bad field with eBay's error id, and a second subscription with 195012", async () => {
    const token = await userToken(fake, "sub-ns-2");
    const payload = subscription().payload;
    const cases = [
      [{ topicId: "MARKETPLACE_ACCOUNT_DELETION" }, 195027],
      [{ destinationId: "nbprobe-no-such-destination" }, 195007],
      [{ status: "ON" }, 195006],
      [{ payload: { ...payload, deliveryProtocol: "HTTP" } }, 195010],
      [{ payload: { ...payload, format: "XML" } }, 195009],
      [{ payload: { ...payload, schemaVersion: "2.0" } }, 195008],
    ];
    for (const [over, id] of cases) {
      const r = await ebay(fake, "POST", SUBS, { token, body: subscription(over) });
      assert.equal(r.status, 400, String(id));
      assert.equal(errorId(r), id);
      assert.equal(r.body.errors[0].domain, "API_NOTIFICATION");
    }
    assert.equal((await list(fake, token)).total, 0, "a refusal creates nothing");
    assert.equal((await ebay(fake, "POST", SUBS, { token, body: subscription() })).status, 201);
    const again = await ebay(fake, "POST", SUBS, { token, body: subscription() });
    assert.equal(again.status, 409);
    assert.equal(errorId(again), 195012);
  });

  it("keeps subscriptions per seller, takes only that seller's user token, and a reset drops them", async () => {
    const main = await userToken(fake, "sub-ns-3");
    const alt = await userToken(fake, "sub-ns-3", "alt");
    const made = await ebay(fake, "POST", SUBS, { token: main, body: subscription() });
    assert.equal(made.status, 201);
    assert.equal((await list(fake, alt)).total, 0);
    assert.equal((await ebay(fake, "DELETE", `${SUBS}/${idFrom(made)}`, { token: alt })).status, 404);
    const app = await appToken(fake);
    for (const token of [app, undefined]) assert.equal((await ebay(fake, "GET", SUBS, { token })).status, 401);
    await fake.call("POST", "/__fake/reset", { body: { ns: "sub-ns-3" } });
    assert.equal((await list(fake, main)).total, 0);
  });

  it("answers the topic to an app token only, and models no other topic", async () => {
    const app = await appToken(fake);
    const t = await ebay(fake, "GET", `${BASE}/topic/ORDER_CONFIRMATION`, { token: app });
    assert.equal(t.status, 200);
    assert.equal(t.body.topicId, "ORDER_CONFIRMATION");
    assert.equal(t.body.supportedPayloads[0].schemaVersion, "1.0");
    const user = await userToken(fake, "sub-ns-4");
    assert.equal((await ebay(fake, "GET", `${BASE}/topic/ORDER_CONFIRMATION`, { token: user })).status, 401);
    const other = await ebay(fake, "GET", `${BASE}/topic/SOMETHING_ELSE`, { token: app });
    assert.equal(other.status, 501);
    assert.equal(other.headers.get("x-nb-fake"), "unrecorded");
  });

  it("scripts the refusals its state never raises (403 195011) with an ebayError fault", async () => {
    const token = await userToken(fake, "sub-ns-5");
    await fake.call("POST", "/__fake/faults", {
      body: { ns: "sub-ns-5", rules: [{ match: { method: "POST", pathTemplate: "ebay/api/commerce/notification/v1/subscription" }, kind: "ebayError", status: 403, errorIds: [195011], times: 1 }] },
    });
    const refused = await ebay(fake, "POST", SUBS, { token, body: subscription() });
    assert.equal(refused.status, 403);
    assert.equal(errorId(refused), 195011);
    assert.equal((await ebay(fake, "POST", SUBS, { token, body: subscription() })).status, 201);
  });
});

describe("fake eBay: POST /__fake/ebay/order-notice", () => {
  let fake;
  before(async () => (fake = await startFake({ configOver: { FAKE_BSC_ADMIN_KEY: ADMIN_KEY } })));
  after(() => fake.close());

  const notice = (body) => fake.call("POST", "/__fake/ebay/order-notice", { body });
  const addOrder = async (ns, seller) => {
    const r = await fake.call("POST", "/__fake/ebay/orders", { body: { ns, ...(seller ? { seller } : {}), order: { lines: [{ sku: "NB2-a-NM", quantity: 2 }, { title: "Vorkle", quantity: 1 }] } } });
    assert.equal(r.status, 200);
    return r.body;
  };

  it("409s until the seller's subscription is ENABLED, then signs the exact body with the served key", async () => {
    const ns = "notice-ns-1";
    const token = await userToken(fake, ns);
    const added = await addOrder(ns);
    const orderId = added.orderIds[0];
    assert.equal((await notice({ ns, orderId })).status, 409, "no subscription");
    const made = await ebay(fake, "POST", SUBS, { token, body: subscription({ status: "DISABLED" }) });
    assert.equal((await notice({ ns, orderId })).status, 409, "disabled");
    await ebay(fake, "POST", `${SUBS}/${idFrom(made)}/enable`, { token });

    const r = await notice({ ns, orderId });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ["body", "signature"]);
    assert.equal(typeof r.body.body, "string");

    const header = JSON.parse(Buffer.from(r.body.signature, "base64").toString("utf8"));
    assert.equal(header.kid, FAKE_EBAY_PUBLIC_KEY_ID);
    assert.equal(header.alg, "ecdsa");
    assert.equal(header.digest, "SHA1");
    const key = await ebay(fake, "GET", `${BASE}/public_key/${header.kid}`, { token: await appToken(fake) });
    assert.equal(createVerify("sha1").update(r.body.body).verify(key.body.key, header.signature, "base64"), true);

    const me = await ebay(fake, "GET", "/ebay/apiz/commerce/identity/v1/user/", { token });
    const n = JSON.parse(r.body.body);
    assert.deepEqual(n.metadata, { topic: "ORDER_CONFIRMATION", schemaVersion: "1.0", deprecated: false });
    assert.equal(n.notification.publishAttemptCount, 1);
    assert.match(n.notification.notificationId, /^[0-9a-f-]{36}$/);
    for (const d of [n.notification.eventDate, n.notification.publishDate]) assert.ok(!Number.isNaN(Date.parse(d)), d);
    assert.deepEqual(n.notification.data.user, { userId: me.body.userId, username: me.body.username });
    assert.equal(n.notification.data.order.orderId, orderId);
    const lines = n.notification.data.order.orderLineItems;
    assert.deepEqual(lines.map((l) => [l.listingId, l.quantity]), added.orders[0].lines.map((l) => [l.listingId, l.quantity]));
    for (const l of lines) assert.deepEqual(Object.keys(l).sort(), ["listingId", "orderLineItemId", "quantity"]);
  });

  it("is per seller: an unknown order is 404, a malformed body 400, and it needs the caller's headers", async () => {
    const ns = "notice-ns-2";
    const token = await userToken(fake, ns, "alt");
    await ebay(fake, "POST", SUBS, { token, body: subscription() });
    const orderId = (await addOrder(ns, "alt")).orderIds[0];
    assert.equal((await notice({ ns, seller: "alt", orderId })).status, 200);
    assert.equal((await notice({ ns, orderId })).status, 409, "main has no subscription");
    assert.equal((await notice({ ns, seller: "alt", orderId: "00-00000-00000" })).status, 404);
    for (const body of [{ ns }, { ns, orderId: 5 }, { orderId }, { ns, seller: "third", orderId }]) {
      assert.equal((await notice(body)).status, 400, JSON.stringify(body));
    }
    const bare = await fetch(`${fake.base}/__fake/ebay/order-notice`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ns, seller: "alt", orderId }) });
    assert.equal(bare.status, 401);
  });

  it("logs nothing of the notice", async () => {
    const lines = [];
    setLogSink((l) => lines.push(typeof l === "string" ? l : JSON.stringify(l)));
    try {
      const ns = "notice-ns-3";
      const token = await userToken(fake, ns);
      await ebay(fake, "POST", SUBS, { token, body: subscription() });
      const orderId = (await addOrder(ns)).orderIds[0];
      const r = await notice({ ns, orderId });
      assert.ok(lines.length > 0, "the requests were logged, so the check below is not vacuous");
      const all = lines.join("\n");
      for (const secret of [r.body.signature, orderId, JSON.parse(r.body.body).notification.data.user.userId]) assert.ok(!all.includes(secret));
    } finally {
      setLogSink(() => {});
    }
  });
});

describe("fake eBay: order notice shapes and captures", () => {
  // Response paths of eBay's commerce_notification_v1 contract (OpenAPI v1.6.7), for the reads the fake answers.
  const OAS = {
    "GET ebay/api/commerce/notification/v1/topic/:topicId": [
      "", "authorizationScopes", "authorizationScopes[]", "context", "description", "filterable", "scope", "status", "supportedPayloads", "supportedPayloads[]",
      "supportedPayloads[].deliveryProtocol", "supportedPayloads[].deprecated", "supportedPayloads[].format", "supportedPayloads[].format[]", "supportedPayloads[].schemaVersion", "topicId",
    ],
    "GET ebay/api/commerce/notification/v1/subscription": [
      "", "href", "limit", "next", "subscriptions", "subscriptions[]", "subscriptions[].creationDate", "subscriptions[].destinationId", "subscriptions[].filterId",
      "subscriptions[].payload", "subscriptions[].payload.deliveryProtocol", "subscriptions[].payload.format", "subscriptions[].payload.schemaVersion", "subscriptions[].status",
      "subscriptions[].subscriptionId", "subscriptions[].topicId", "total",
    ],
  };

  it("the reads carry no field eBay's contract does not", () => {
    const answers = sampleAnswers();
    for (const [name, allowed] of Object.entries(OAS)) {
      assert.deepEqual(Object.keys(shapeOf(answers[name].body)).filter((p) => !allowed.includes(p)), [], name);
    }
  });

  it("accepts its capture names and requires none of them", async () => {
    for (const e of EBAY_ORDER_NOTICE_CAPTURES) {
      assert.ok(EBAY_CAPTURE_ENDPOINTS.includes(e), e);
      assert.ok(!EBAY_REQUIRED_CAPTURES.includes(e), e);
    }
    const fake = await startFake();
    try {
      const before = (await fake.call("GET", "/__fake/health")).body.writeCaptures.missing;
      const store = (body) => fake.call("POST", "/__fake/write-captures", { email: LOADER, admin: true, body });
      for (const endpoint of EBAY_ORDER_NOTICE_CAPTURES) {
        const s = ebaySynthesisedCapture(endpoint);
        const r = await store({ endpoint, status: s.status, shape: s.shape });
        assert.equal(r.body.verdict, "ok", `${endpoint}: ${r.body.paths}`);
      }
      assert.deepEqual((await fake.call("GET", "/__fake/health")).body.writeCaptures.missing, before);
      // A seller with no subscription, whether eBay sends an empty list or none.
      const name = "GET ebay/api/commerce/notification/v1/subscription";
      const empty = { href: "/x", limit: 20, total: 0 };
      for (const body of [empty, { ...empty, subscriptions: [] }]) {
        assert.equal((await store({ endpoint: name, status: 200, shape: shapeOf(body) })).body.verdict, "ok");
      }
    } finally {
      await fake.close();
    }
  });
});

// ── NEO-1124: consented scopes and the ITEM_MARKED_SHIPPED topic ───────────

const SCOPE = "https://api.ebay.com/oauth/api_scope";
const FIVE = [SCOPE, `${SCOPE}/sell.inventory`, `${SCOPE}/sell.account`, `${SCOPE}/sell.fulfillment`, `${SCOPE}/commerce.identity.readonly`];
const SHIPPING = `${SCOPE}/commerce.shipping`;
const WITH_SHIPPING = [...FIVE, SHIPPING].join(" ");
const shippedSub = (over = {}) => subscription({ topicId: "ITEM_MARKED_SHIPPED", ...over });

/** Consent (with `scope` when given) and the code grant: the whole session. */
async function session(fake, ns, scope, seller) {
  const c = await fake.call("POST", "/__fake/ebay/consent", { body: { ns, ...(seller ? { seller } : {}), ...(scope === undefined ? {} : { scope }) } });
  assert.equal(c.status, 200);
  const t = await tokenCall(fake, { grant_type: "authorization_code", code: c.body.code, redirect_uri: "nb-ru" });
  assert.equal(t.status, 200);
  return { token: t.body.access_token, refresh: t.body.refresh_token };
}

const refreshCall = (fake, refresh, scope) => tokenCall(fake, { grant_type: "refresh_token", refresh_token: refresh, ...(scope === undefined ? {} : { scope }) });

/** The status of creating the shipped subscription with `token`; a 201 is deleted again. */
async function canSubscribeShipped(fake, token) {
  const r = await ebay(fake, "POST", SUBS, { token, body: shippedSub() });
  if (r.status === 201) assert.equal((await ebay(fake, "DELETE", `${SUBS}/${idFrom(r)}`, { token })).status, 204);
  else assert.equal(errorId(r), 195011);
  return r.status;
}

describe("fake eBay: consented scopes", () => {
  let fake;
  before(async () => (fake = await startFake({ configOver: { FAKE_BSC_ADMIN_KEY: ADMIN_KEY } })));
  after(() => fake.close());

  it("a refresh with no scope keeps the consent", async () => {
    const s = await session(fake, "scope-ns-1", WITH_SHIPPING);
    assert.equal(await canSubscribeShipped(fake, s.token), 201);
    const r = await refreshCall(fake, s.refresh);
    assert.equal(r.status, 200);
    assert.equal(await canSubscribeShipped(fake, r.body.access_token), 201);
  });

  it("a consented subset refreshes, and the access token holds only that", async () => {
    const s = await session(fake, "scope-ns-2", WITH_SHIPPING);
    for (const [scope, status] of [[FIVE.join(" "), 403], [SHIPPING, 201], [`${SCOPE}/sell.inventory.readonly ${SCOPE}/commerce.identity.readonly`, 403], [WITH_SHIPPING, 201]]) {
      const r = await refreshCall(fake, s.refresh, scope);
      assert.equal(r.status, 200, scope);
      assert.equal(await canSubscribeShipped(fake, r.body.access_token), status, scope);
    }
  });

  it("a scope that was not consented is invalid_scope: today's five when none were recorded", async () => {
    const s = await session(fake, "scope-ns-3");
    for (const scope of [WITH_SHIPPING, SHIPPING, `${SCOPE}/sell.marketing`, ""]) {
      const r = await refreshCall(fake, s.refresh, scope);
      assert.equal(r.status, 400, scope);
      assert.equal(r.body.error, "invalid_scope", scope);
    }
    for (const scope of [undefined, FIVE.join(" "), `${SCOPE}/sell.account.readonly ${SCOPE}`]) {
      assert.equal((await refreshCall(fake, s.refresh, scope)).status, 200, String(scope));
    }
    const narrow = await session(fake, "scope-ns-3b", SCOPE);
    assert.equal((await refreshCall(fake, narrow.refresh, `${SCOPE}/sell.inventory`)).body.error, "invalid_scope");
    assert.equal(await canSubscribeShipped(fake, s.token), 403);
  });

  it("the consent control refuses a scope it does not know", async () => {
    for (const scope of ["", `${SCOPE}/sell.marketing`, `${SHIPPING}.readonly`, 5, [SHIPPING], null]) {
      const r = await fake.call("POST", "/__fake/ebay/consent", { body: { ns: "scope-ns-4", scope } });
      assert.equal(r.status, 400, JSON.stringify(scope));
      assert.deepEqual(r.body, { error: "scope" });
    }
  });

  it("an app token cannot be asked for a seller scope", async () => {
    const r = await tokenCall(fake, { grant_type: "client_credentials", scope: `${SCOPE}/sell.inventory` });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_scope");
  });
});

describe("fake eBay: ITEM_MARKED_SHIPPED", () => {
  let fake;
  before(async () => (fake = await startFake({ configOver: { FAKE_BSC_ADMIN_KEY: ADMIN_KEY } })));
  after(() => fake.close());

  const notice = (body) => fake.call("POST", "/__fake/ebay/order-notice", { body });
  const addOrder = async (ns, order = {}) => {
    const r = await fake.call("POST", "/__fake/ebay/orders", { body: { ns, order: { lines: [{ sku: "NB2-a-NM", quantity: 2 }, { title: "Vorkle", quantity: 1 }], ...order } } });
    assert.equal(r.status, 200);
    return r.body;
  };
  const ship = async (ns, orderId, trackingNumber, shippedDateMs) => {
    const r = await fake.call("POST", "/__fake/ebay/fulfillments", { body: { ns, orderId, trackingNumber, carrierCode: "USPS", shippedDateMs } });
    assert.equal(r.status, 200);
  };
  const verified = async (r) => {
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(r.body).sort(), ["body", "signature"]);
    const header = JSON.parse(Buffer.from(r.body.signature, "base64").toString("utf8"));
    const key = await ebay(fake, "GET", `${BASE}/public_key/${header.kid}`, { token: await appToken(fake) });
    assert.equal(createVerify("sha1").update(r.body.body).verify(key.body.key, header.signature, "base64"), true);
    return JSON.parse(r.body.body);
  };

  it("answers the topic to an app token", async () => {
    const t = await ebay(fake, "GET", `${BASE}/topic/ITEM_MARKED_SHIPPED`, { token: await appToken(fake) });
    assert.equal(t.status, 200);
    assert.equal(t.body.topicId, "ITEM_MARKED_SHIPPED");
    assert.equal(t.body.scope, "USER");
    assert.equal(t.body.supportedPayloads[0].schemaVersion, "1.0");
  });

  it("is 403 195011 without the shipping scope and creates nothing; the order topic is unaffected", async () => {
    const { token } = await session(fake, "ship-ns-1");
    const r = await ebay(fake, "POST", SUBS, { token, body: shippedSub() });
    assert.equal(r.status, 403);
    assert.equal(errorId(r), 195011);
    assert.equal((await list(fake, token)).total, 0);
    assert.equal((await ebay(fake, "POST", SUBS, { token, body: subscription() })).status, 201);
  });

  it("is one per topic per seller beside the order one: list, enable, delete, 195012", async () => {
    const { token } = await session(fake, "ship-ns-2", WITH_SHIPPING);
    assert.equal((await ebay(fake, "POST", SUBS, { token, body: subscription() })).status, 201);
    const made = await ebay(fake, "POST", SUBS, { token, body: shippedSub({ status: "DISABLED" }) });
    assert.equal(made.status, 201);
    const again = await ebay(fake, "POST", SUBS, { token, body: shippedSub() });
    assert.equal(again.status, 409);
    assert.equal(errorId(again), 195012);
    const listed = await list(fake, token);
    assert.deepEqual(listed.subscriptions.map((s) => [s.topicId, s.status]), [["ORDER_CONFIRMATION", "ENABLED"], ["ITEM_MARKED_SHIPPED", "DISABLED"]]);
    assert.equal((await ebay(fake, "POST", `${SUBS}/${idFrom(made)}/enable`, { token })).status, 204);
    assert.equal((await list(fake, token)).subscriptions[1].status, "ENABLED");
    assert.equal((await ebay(fake, "DELETE", `${SUBS}/${idFrom(made)}`, { token })).status, 204);
    assert.deepEqual((await list(fake, token)).subscriptions.map((s) => s.topicId), ["ORDER_CONFIRMATION"]);
  });

  it("needs an ENABLED shipped subscription and a FULFILLED order, then signs the notice", async () => {
    const ns = "ship-ns-3";
    const { token } = await session(fake, ns, WITH_SHIPPING);
    const added = await addOrder(ns);
    const orderId = added.orderIds[0];
    const shipped = () => notice({ ns, orderId, topic: "ITEM_MARKED_SHIPPED" });
    await ebay(fake, "POST", SUBS, { token, body: subscription() });
    assert.equal((await shipped()).status, 409, "the order topic's subscription is not enough");
    const made = await ebay(fake, "POST", SUBS, { token, body: shippedSub({ status: "DISABLED" }) });
    assert.equal((await shipped()).status, 409, "disabled");
    await ebay(fake, "POST", `${SUBS}/${idFrom(made)}/enable`, { token });

    const early = await shipped();
    assert.equal(early.status, 409);
    assert.deepEqual(early.body, { error: "the order is not FULFILLED" });

    const at = Date.parse("2026-03-02T10:00:00.000Z");
    await ship(ns, orderId, "9400FAKE1", at - 1000);
    await ship(ns, orderId, "9400FAKE2", at);
    const n = await verified(await shipped());
    const order = await verified(await notice({ ns, orderId }));
    const [line] = order.notification.data.order.orderLineItems;
    assert.deepEqual(n.metadata, { topic: "ITEM_MARKED_SHIPPED", schemaVersion: "1.0", deprecated: false });
    assert.deepEqual(Object.keys(n.notification), ["notificationId", "eventDate", "publishDate", "publishAttemptCount", "data"]);
    assert.match(n.notification.notificationId, /^[0-9a-f-]{36}$/);
    assert.equal(n.notification.eventDate, "2026-03-02T10:00:00.000Z");
    assert.ok(!Number.isNaN(Date.parse(n.notification.publishDate)));
    assert.equal(n.notification.publishAttemptCount, 1);
    // The wrapper production sends; no field sits directly in data.
    assert.deepEqual(n.notification.data, {
      itemMarkedShipped: {
        publicUserId: order.notification.data.user.userId,
        username: order.notification.data.user.username,
        orderId,
        lineItemId: line.orderLineItemId,
        itemId: line.listingId,
        transactionId: line.orderLineItemId,
        trackingNumber: "9400FAKE2",
        carrier: "USPS",
        shippedDate: "2026-03-02T10:00:00.000Z",
      },
    });
    assert.equal((await notice({ ns, orderId: "00-00000-00000", topic: "ITEM_MARKED_SHIPPED" })).status, 404);
  });

  it("an order injected as FULFILLED has empty tracking and carrier, and shipped when it was last modified", async () => {
    const ns = "ship-ns-4";
    const { token } = await session(fake, ns, WITH_SHIPPING);
    await ebay(fake, "POST", SUBS, { token, body: shippedSub() });
    const orderId = (await addOrder(ns, { fulfillmentStatus: "FULFILLED" })).orderIds[0];
    const addedBy = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { data, eventDate } = (await verified(await notice({ ns, orderId, topic: "ITEM_MARKED_SHIPPED" }))).notification;
    const { trackingNumber, carrier, shippedDate } = data.itemMarkedShipped;
    assert.equal(trackingNumber, "");
    assert.equal(carrier, "");
    // Adding the order was its last change; the notice goes out later.
    assert.ok(Date.parse(shippedDate) <= addedBy, "not the time of the notice");
    assert.equal(eventDate, shippedDate);
  });

  it("the default notice is the order notice, byte for byte as before; another topic is 400", async () => {
    const ns = "ship-ns-5";
    const { token } = await session(fake, ns);
    await ebay(fake, "POST", SUBS, { token, body: subscription() });
    const creationDateMs = Date.parse("2026-03-01T09:00:00.000Z");
    const added = await addOrder(ns, { orderId: "11-22222-33333", creationDateMs });
    const orderId = added.orderIds[0];
    const me = (await ebay(fake, "GET", "/ebay/apiz/commerce/identity/v1/user/", { token })).body;
    for (const topic of [undefined, "ORDER_CONFIRMATION"]) {
      const r = await notice({ ns, orderId, ...(topic ? { topic } : {}) });
      const n = await verified(r);
      const lineIds = n.notification.data.order.orderLineItems.map((l) => l.orderLineItemId);
      const expected = JSON.stringify({
        metadata: { topic: "ORDER_CONFIRMATION", schemaVersion: "1.0", deprecated: false },
        notification: {
          notificationId: n.notification.notificationId,
          eventDate: "2026-03-01T09:00:00.000Z",
          publishDate: n.notification.publishDate,
          publishAttemptCount: 1,
          data: {
            user: { userId: me.userId, username: me.username },
            order: {
              orderId,
              orderLineItems: added.orders[0].lines.map((l, i) => ({ orderLineItemId: lineIds[i], listingId: l.listingId, quantity: l.quantity })),
            },
          },
        },
      });
      assert.equal(r.body.body, expected);
    }
    for (const topic of ["MARKETPLACE_ACCOUNT_DELETION", "", null, 1]) {
      assert.equal((await notice({ ns, orderId, topic })).status, 400, JSON.stringify(topic));
    }
  });
});
