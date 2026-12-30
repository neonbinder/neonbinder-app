// The fake MySlabs over HTTP: tokens, slabs, lists, sales, faults, resets,
// misses and captures. In-process fake on 127.0.0.1 only; nothing here
// reaches MySlabs.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CALLER, LOADER, startFake } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { NOT_AUTHENTICATED_BODY } = require("../dist/src/myslabs/errors.js");
const { FAKE_MYSLABS_CLIENT_SECRET, fakeMyslabsClientId, userForClientId } = require("../dist/src/myslabs/tokens.js");
const { MYSLABS_CAPTURE_ENDPOINTS } = require("../dist/src/myslabs/captures.js");
const { sampleAnswers } = require("../dist/src/myslabs/sample.js");
const { shapeOf } = require("../dist/src/shape.js");

const V2 = "/myslabs/api/v2";

/** A request to the fake's MySlabs surface, with the caller headers and an optional MySlabs token. */
async function ms(fake, method, path, { token, body, form, extra = {} } = {}) {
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
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, body: json, text };
}

const basic = (id, secret = FAKE_MYSLABS_CLIENT_SECRET) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
const tokenFor = async (fake, id, form = { grant_type: "client_credentials" }) => ms(fake, "POST", `${V2}/oauth2/token`, { form, extra: { authorization: basic(id) } });

/** A seller's token for a namespace, the way NB's connect gets one. */
async function seller(fake, ns, role = "seller") {
  const pair = await fake.call("POST", "/__fake/myslabs/client", { body: { ns, ...(role === "nonseller" ? { seller: false } : {}) } });
  assert.equal(pair.status, 200);
  const t = await ms(fake, "POST", `${V2}/oauth2/token`, { form: { grant_type: "client_credentials" }, extra: { authorization: basic(pair.body.clientId, pair.body.clientSecret) } });
  assert.equal(t.status, 200);
  return t.body.access_token;
}

const raw = (over = {}) => ({
  title: "2024 Sample Base #1 Vorkle",
  price: "12.50",
  shipping_cost: "3",
  year: 2024,
  publish_type: "RAW_CARD_SINGLE",
  category: "BASEBALL",
  condition: "MYSLABS_A",
  for_sale: true,
  allow_offer: false,
  slab_image_1: "https://www.neonbinder.io/placeholder-fixtures/01-vorkle-front.jpg",
  external_id: "NB3-card1-R-A",
  ...over,
});

/** How many slabs the fake holds for a namespace, by the control route (the API lists show only some of them). */
const slabsHeld = async (fake, ns) => (await fake.call("GET", `/__fake/myslabs/slabs?ns=${ns}`)).body.total;

const graded = (over = {}) => ({ ...raw(), publish_type: "SLABBED_CARD", card_type: "PSA", grade: 9.5, condition: undefined, allow_offer: true, minimum_offer: 40, ...over });

describe("fake MySlabs: tokens", () => {
  let fake;
  before(async () => {
    fake = await startFake();
  });
  after(() => fake.close());

  it("names the namespace in the client id and answers the spec's token shape", async () => {
    const pair = await fake.call("POST", "/__fake/myslabs/client", { body: { ns: "tok-ns-w0" } });
    assert.deepEqual(pair.body, { clientId: "fake-myslabs-s-tok-ns-w0", clientSecret: FAKE_MYSLABS_CLIENT_SECRET });
    assert.deepEqual(userForClientId(pair.body.clientId), { ns: "tok-ns-w0", role: "seller" });
    assert.equal(fakeMyslabsClientId("x1", "nonseller"), "fake-myslabs-n-x1");
    const t = await tokenFor(fake, pair.body.clientId, { grant_type: "client_credentials", scope: "read write" });
    assert.equal(t.status, 200);
    assert.equal(t.body.expires_in, 86400);
    assert.equal(t.body.token_type, "Bearer");
    assert.equal(t.body.scope, "read write");
    assert.equal(typeof t.body.access_token, "string");
    assert.equal(t.headers.get("cache-control"), "no-store");
  });

  it("defaults the grant and scope, as the spec does", async () => {
    const t = await tokenFor(fake, "fake-myslabs-s-tok-ns-w1", {});
    assert.equal(t.status, 200);
    assert.equal(t.body.scope, "read write");
    assert.equal((await tokenFor(fake, "fake-myslabs-s-tok-ns-w1", { grant_type: "client_credentials", scope: "read" })).body.scope, "read");
  });

  it("refuses a wrong secret, an unknown client, a missing header and a bad grant or scope", async () => {
    const wrong = await ms(fake, "POST", `${V2}/oauth2/token`, { form: { grant_type: "client_credentials" }, extra: { authorization: basic("fake-myslabs-s-tok-ns-w2", "nope") } });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, { error: "invalid_client" });
    assert.equal((await tokenFor(fake, "someone-real")).status, 401);
    assert.equal((await ms(fake, "POST", `${V2}/oauth2/token`, { form: { grant_type: "client_credentials" } })).status, 401);
    const grant = await tokenFor(fake, "fake-myslabs-s-tok-ns-w2", { grant_type: "password" });
    assert.equal(grant.status, 400);
    assert.deepEqual(grant.body, { error: "unsupported_grant_type" });
    assert.equal((await tokenFor(fake, "fake-myslabs-s-tok-ns-w2", { grant_type: "client_credentials", scope: "admin" })).status, 400);
  });

  it("a bad body on /__fake/myslabs/client is a 400", async () => {
    assert.equal((await fake.call("POST", "/__fake/myslabs/client", { body: { ns: "Bad NS" } })).status, 400);
    assert.equal((await fake.call("POST", "/__fake/myslabs/client", { body: { ns: "ok-ns", seller: "yes" } })).status, 400);
  });

  it("answers no call without the caller headers, and no slab call without a MySlabs token", async () => {
    const bare = await fetch(`${fake.base}${V2}/my/slabs`);
    assert.ok([401, 403].includes(bare.status));
    const noToken = await ms(fake, "GET", `${V2}/my/slabs`);
    assert.equal(noToken.status, 401);
    assert.deepEqual(noToken.body, { detail: "Authentication credentials were not provided." });
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: "msl_garbage" })).status, 401);
    // A BSC token is not a MySlabs token.
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: "tok-someone" })).status, 401);
  });
});

describe("fake MySlabs: an expired token", () => {
  it("answers 401 with the spec's NOT_AUTHENTICATED body once the clock passes the token's life (86400 s)", async () => {
    const clock = { t: Date.now() };
    const fake = await startFake({ now: () => clock.t });
    try {
      const tok = await seller(fake, "expiry-ns-w0");
      assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: tok })).status, 200);
      clock.t += 86400 * 1000 - 1;
      assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: tok })).status, 200);
      clock.t += 1;
      const expired = await ms(fake, "GET", `${V2}/my/slabs`, { token: tok });
      assert.equal(expired.status, 401);
      assert.deepEqual(expired.body, { detail: "Authentication credentials were not provided." });
      // A fresh grant works again.
      assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: await seller(fake, "expiry-ns-w0") })).status, 200);
    } finally {
      await fake.close();
    }
  });
});

describe("fake MySlabs: creating, reading, updating and deleting a slab", () => {
  let fake;
  let tok;
  before(async () => {
    fake = await startFake();
    tok = await seller(fake, "slab-ns-w0");
  });
  after(() => fake.close());

  it("creates a slab: 201, numeric price and shipping_cost, external_id kept, a link and the spec's fields", async () => {
    const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw() });
    assert.equal(r.status, 201);
    const s = r.body;
    assert.equal(typeof s.id, "number");
    // The real API answers numbers (captured), whatever the request carried.
    assert.equal(s.price, 12.5);
    assert.equal(s.shipping_cost, 3);
    assert.equal(s.external_id, "NB3-card1-R-A");
    assert.equal(s.publish_type, "RAW_CARD_SINGLE");
    assert.equal(s.condition, "MYSLABS_A");
    assert.equal(s.category, "BASEBALL");
    assert.equal(s.year, 2024);
    assert.equal(s.for_sale, true);
    assert.equal(s.sold, false);
    assert.equal(s.sold_date, null);
    assert.equal(s.allow_offer, false);
    assert.equal(s.status, "Buy It Now");
    assert.equal(s.slab_link, `https://myslabs.com/slab/view/${s.id}/`);
    assert.match(s.created_date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(s.updated_date, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(!("payment" in s), "an unpaid slab has no payment key");
    assert.equal(s.lot_type, null, "the API answers null on a slab without a lot type (captured)");
    assert.ok(!("grade" in s));
    assert.ok(!("minimum_offer" in s));
    assert.equal(typeof s.slab_image_1, "string");
    assert.equal(typeof s.slab_image_1_thumbnail, "string");
    assert.equal(s.slab_image_2, null);
  });

  it("price and shipping_cost are JSON numbers on every API answer (POST, GET, PUT, my/slabs, sold), strings or numbers in the request", async () => {
    const isNums = (x, price, ship, what) => {
      assert.equal(typeof x.price, "number", `${what} price`);
      assert.equal(typeof x.shipping_cost, "number", `${what} shipping_cost`);
      assert.equal(x.price, price, `${what} price value`);
      assert.equal(x.shipping_cost, ship, `${what} shipping value`);
    };
    for (const [price, ship, wantPrice, wantShip] of [
      ["12.50", "3", 12.5, 3],
      [12.5, 0, 12.5, 0],
      ["0.10", "0.07", 0.1, 0.07],
      ["1234567.89", null, 1234567.89, 0],
    ]) {
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ price, shipping_cost: ship, external_id: `NB3-num-${price}` }) });
      assert.equal(r.status, 201);
      isNums(r.body, wantPrice, wantShip, "POST");
      const id = r.body.id;
      isNums((await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body, wantPrice, wantShip, "GET");
      const put = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: raw({ price: "20.25", shipping_cost: "1.5" }) });
      isNums(put.body, 20.25, 1.5, "PUT");
      // A slab shows on the sold list once a buyer is committed.
      await fake.call("POST", "/__fake/myslabs/mark", { body: { ns: "slab-ns-w0", slabId: id, event: "SOLD_PAYMENT_PENDING" } });
      const mine = (await ms(fake, "GET", `${V2}/my/slabs?status=sold&page_count=100`, { token: tok })).body.find((x) => x.id === id);
      isNums(mine, 20.25, 1.5, "my/slabs");
    }
  });

  // Captured 2026-12-09 (NEO-774): external_id is not unique.
  it("a POST with an external_id another live slab holds is accepted: 201 and a new slab", async () => {
    const one = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-dup-live" }) });
    const two = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-dup-live" }) });
    assert.equal(one.status, 201);
    assert.equal(two.status, 201);
    assert.notEqual(two.body.id, one.body.id);
    assert.equal(two.body.external_id, "NB3-dup-live");
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${one.body.id}`, { token: tok })).status, 200);
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${two.body.id}`, { token: tok })).status, 200);
  });

  it("a GET of a slab reads back numbers and never a payment key before the buyer pays", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-nopay" }) })).body.id;
    const got = (await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body;
    assert.ok(!("payment" in got));
    assert.ok(!("minimum_offer" in got));
  });

  it("a graded slab carries grade and card_type, and minimum_offer only with allow_offer", async () => {
    const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: graded() });
    assert.equal(r.status, 201);
    assert.equal(r.body.grade, 9.5);
    assert.equal(r.body.card_type, "PSA");
    assert.equal(r.body.minimum_offer, 40);
    assert.ok(!("condition" in r.body));
    const off = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: graded({ allow_offer: false }) });
    assert.ok(!("minimum_offer" in off.body));
  });

  // The 2026-12-08 probe: offers on with no minimum_offer is refused in DRF's field-error shape, not the fake's `{error}` shape.
  const NO_MINIMUM = { allow_offer: ["minimum_offer is required if allow_offer is set to True"] };
  // The 2026-12-08 probe (NEO-761): offers on with an explicit null minimum_offer is a different 400 from the omitted one.
  const MINIMUM_NULL = { minimum_offer: ["This field may not be null."] };

  it("a create with allow_offer true and no minimum_offer is the real 400, and makes no slab", async () => {
    const before = await slabsHeld(fake, "slab-ns-w0");
    for (const [over, want] of [
      [{ allow_offer: true }, NO_MINIMUM],
      [{ allow_offer: true, minimum_offer: null }, MINIMUM_NULL],
    ]) {
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-nomin", ...over }) });
      assert.equal(r.status, 400, JSON.stringify(over));
      assert.deepEqual(r.body, want);
    }
    assert.equal(await slabsHeld(fake, "slab-ns-w0"), before);
  });

  it("a create with allow_offer true and a minimum_offer is accepted, and the answer carries the minimum as a number", async () => {
    const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ allow_offer: true, minimum_offer: "699.99", external_id: "NB3-min" }) });
    assert.equal(r.status, 201);
    assert.equal(r.body.allow_offer, true);
    assert.equal(r.body.minimum_offer, 699.99);
    const got = await ms(fake, "GET", `${V2}/slabs/${r.body.id}`, { token: tok });
    assert.equal(got.body.minimum_offer, 699.99);
    // allow_offer false with no minimum_offer stays accepted.
    const off = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ allow_offer: false, external_id: "NB3-nooffers" }) });
    assert.equal(off.status, 201);
    assert.ok(!("minimum_offer" in off.body));
  });

  it("the rule applies to the slab a PUT leaves: offers switched on without a minimum are refused, a kept minimum satisfies it", async () => {
    const created = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-put-offers" }) });
    const id = created.body.id;
    const put = (over) => ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: raw({ external_id: "NB3-put-offers", ...over }) });
    const refused = await put({ allow_offer: true });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body, NO_MINIMUM);
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body.allow_offer, false, "a refused PUT changes nothing");
    const nulled = await put({ allow_offer: true, minimum_offer: null });
    assert.deepEqual(nulled.body, MINIMUM_NULL);
    const ok = await put({ allow_offer: true, minimum_offer: 5 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.minimum_offer, 5);
    // The minimum is kept when a later PUT leaves it out: the slab as it stands still has one.
    const kept = await put({ allow_offer: true, price: "13.00" });
    assert.equal(kept.status, 200);
    assert.equal(kept.body.minimum_offer, 5);
    // Offers off with no minimum is fine, and the minimum is not shown.
    const off = await put({ allow_offer: false, minimum_offer: null });
    assert.equal(off.status, 200);
    assert.ok(!("minimum_offer" in off.body));
    // Switched on again with the minimum cleared: refused.
    assert.deepEqual((await put({ allow_offer: true })).body, NO_MINIMUM);
  });

  it("a missing required field or an invalid value is answered before the offers rule", async () => {
    const missing = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ allow_offer: true, title: undefined }) });
    assert.deepEqual(missing.body, { title: ["This field is required."] });
    const invalid = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ allow_offer: true, year: 1800 }) });
    assert.deepEqual(invalid.body, { year: ["Ensure this value is greater than or equal to 1900."] });
  });

  it("answers DRF's `This field is required.` for each missing required field (title, price, year probed; the others by the same pattern)", async () => {
    for (const f of ["title", "price", "year", "publish_type", "category"]) {
      const body = raw();
      delete body[f];
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body });
      assert.equal(r.status, 400, f);
      assert.deepEqual(r.body, { [f]: ["This field is required."] });
    }
    assert.deepEqual((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: "" }) })).body, { title: ["This field is required."] });
    // null is DRF's other answer (the probed pattern of minimum_offer).
    assert.deepEqual((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ price: null }) })).body, { price: ["This field may not be null."] });
  });

  it("validates the spec's enums and ranges", async () => {
    const bad = async (over, field) => {
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: { ...raw(), ...over } });
      assert.equal(r.status, 400, field);
      assert.deepEqual(Object.keys(r.body), [field], JSON.stringify(r.body));
      assert.ok(Array.isArray(r.body[field]) && r.body[field].length === 1 && typeof r.body[field][0] === "string", JSON.stringify(r.body));
    };
    await bad({ category: "TICKETS_MEMORABILIA" }, "category"); // not in the real list
    await bad({ category: "MARVEL" }, "category"); // a comic category on a card
    await bad({ category: "baseball" }, "category");
    await bad({ condition: "MYSLABS_F" }, "condition");
    await bad({ condition: "NEAR_MINT" }, "condition"); // a comic condition on a card
    await bad({ year: 1899 }, "year");
    await bad({ year: 2101 }, "year");
    await bad({ year: "2024" }, "year");
    await bad({ price: "12.505" }, "price");
    await bad({ price: "-1" }, "price");
    await bad({ price: "0" }, "price");
    await bad({ price: "abc" }, "price");
    await bad({ shipping_cost: "1.234" }, "shipping_cost");
    await bad({ title: 5 }, "title");
    await bad({ for_sale: "yes" }, "for_sale");
    await bad({ allow_offer: 1 }, "allow_offer");
    await bad({ slab_image_1: "http://x.example/a.jpg" }, "slab_image_1");
    await bad({ slab_image_1: `https://x.example/${"a".repeat(200)}` }, "slab_image_1");
    await bad({ external_id: "e".repeat(256) }, "external_id");
    // graded types
    const g = (over, field) => bad({ ...graded(), ...over }, field);
    await g({ card_type: "TAG" }, "card_type");
    await g({ card_type: "REDEMPTION" }, "card_type"); // the real list has OTHER, no REDEMPTION
    await g({ grade: 0 }, "grade");
    await g({ grade: 10.5 }, "grade");
    await g({ grade: "10" }, "grade");
    await bad({ publish_type: "SLABBED_COMIC", category: "BASEBALL" }, "category");
    await bad({ publish_type: "SLABBED_COMIC", category: "DC", card_type: "PSA", condition: undefined }, "card_type");
    await bad({ publish_type: "RAW_CARD_LOT", lot_type: "NOPE" }, "lot_type");
    // valid edges
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: graded({ grade: 1 }) })).status, 201);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: graded({ grade: 10 }) })).status, 201);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ publish_type: "RAW_CARD_LOT", lot_type: "PLAYER_LOT" }) })).status, 201);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ publish_type: "RAW_COMIC_SINGLE", category: "DC", condition: "NEAR_MINT" }) })).status, 201);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ price: 12.5 }) })).body.price, 12.5);
  });

  // The 2026-12-08 refusal probe of the real POST /slabs (NEO-761): one assertion per case, the exact body.
  describe("the real API's probed refusals", () => {
    const post = (body) => ms(fake, "POST", `${V2}/slabs`, { token: tok, body });
    const probeRaw = (over = {}) => ({
      title: "NB CAPTURE refusal probe",
      description: "probe",
      price: "999.99",
      shipping_cost: "0.00",
      year: 2026,
      category: "FOOTBALL",
      for_sale: false,
      allow_offer: true,
      minimum_offer: "699.99",
      external_id: "NB-probe",
      publish_type: "RAW_CARD_SINGLE",
      condition: "MYSLABS_A",
      ...over,
    });
    const probeGraded = (over = {}) => probeRaw({ publish_type: "SLABBED_CARD", card_type: "PSA", grade: 9, condition: undefined, ...over });
    const without = (body, key) => {
      const { [key]: _x, ...rest } = body;
      return rest;
    };
    const PUBLISH = "Invalid publish type. Expected one of ['SLABBED_CARD', 'SLABBED_COMIC', 'RAW_CARD_SINGLE', 'RAW_CARD_LOT', 'WAX', 'RAW_COMIC_SINGLE', 'RAW_COMIC_LOT']";

    it("a. title omitted", async () => {
      const r = await post(without(probeRaw(), "title"));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { title: ["This field is required."] });
    });
    it("b. price omitted", async () => {
      const r = await post(without(probeRaw(), "price"));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { price: ["This field is required."] });
    });
    it("c. year omitted", async () => {
      const r = await post(without(probeRaw(), "year"));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { year: ["This field is required."] });
    });
    it("d. an unknown category lists the real nine", async () => {
      const r = await post(probeRaw({ category: "NOPE" }));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, {
        category: ["Invalid category. Expected one of ['BASEBALL', 'BASKETBALL', 'FOOTBALL', 'HOCKEY', 'SOCCER', 'POKEMON', 'FORMULA_ONE', 'OTHER', 'OTHER_NONSPORT']"],
      });
    });
    it("e. an unknown condition lists MYSLABS_A to E", async () => {
      const r = await post(probeRaw({ condition: "NOPE" }));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { condition: ["Invalid condition. Expected one of ['MYSLABS_A', 'MYSLABS_B', 'MYSLABS_C', 'MYSLABS_D', 'MYSLABS_E']"] });
    });
    it("f. an unknown publish type is one message under condition, category, card_type and publish_type", async () => {
      const r = await post(probeRaw({ publish_type: "NOPE" }));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { condition: [PUBLISH], category: [PUBLISH], card_type: [PUBLISH], publish_type: [PUBLISH] });
    });
    it("g. a raw card without a condition is accepted", async () => {
      const r = await post(without(probeRaw({ external_id: "NB-probe-g" }), "condition"));
      assert.equal(r.status, 201);
      assert.ok(!("condition" in r.body));
    });
    it("h. a graded card without card_type, or with an unknown one, lists the real graders (OTHER, no REDEMPTION)", async () => {
      const want = { card_type: ["Invalid card type. Expected one of ['PSA', 'BECKETT', 'SGC', 'CGC', 'BVG', 'CSG', 'OTHER']"] };
      const omitted = await post(without(probeGraded(), "card_type"));
      assert.equal(omitted.status, 400);
      assert.deepEqual(omitted.body, want);
      const wrong = await post(probeGraded({ card_type: "NOPE" }));
      assert.equal(wrong.status, 400);
      assert.deepEqual(wrong.body, want);
      assert.equal((await post(probeGraded({ card_type: "OTHER", external_id: "NB-probe-h" }))).status, 201);
    });
    it("i. grade 11", async () => {
      const r = await post(probeGraded({ grade: 11 }));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { grade: ["Ensure this value is less than or equal to 10.0."] });
    });
    it("j. a title over 150 characters is a 500, and makes no slab", async () => {
      const before = await slabsHeld(fake, "slab-ns-w0");
      const r = await post(probeRaw({ title: "x".repeat(151), external_id: "NB-probe-j" }));
      assert.equal(r.status, 500);
      assert.equal(await slabsHeld(fake, "slab-ns-w0"), before);
      assert.equal((await post(probeRaw({ title: "x".repeat(150), external_id: "NB-probe-j2" }))).status, 201);
    });
    it("k. a minimum_offer above the price is accepted and stored", async () => {
      const r = await post(probeRaw({ minimum_offer: "1500.00", external_id: "NB-probe-k" }));
      assert.equal(r.status, 201);
      assert.equal(r.body.minimum_offer, 1500);
    });
    it("l. a minimum_offer of 0.00 is accepted", async () => {
      assert.equal((await post(probeRaw({ minimum_offer: "0.00", external_id: "NB-probe-l" }))).status, 201);
    });
    it("m. allow_offer false with a minimum_offer is accepted and the answer has no minimum_offer", async () => {
      const r = await post(probeRaw({ allow_offer: false, minimum_offer: "699.99", external_id: "NB-probe-m" }));
      assert.equal(r.status, 201);
      assert.ok(!("minimum_offer" in r.body));
    });
    it("n. allow_offer true with minimum_offer null", async () => {
      const r = await post(probeRaw({ minimum_offer: null }));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { minimum_offer: ["This field may not be null."] });
    });
    it("o. price and minimum_offer as JSON numbers are accepted, and answered as numbers", async () => {
      const r = await post(probeRaw({ price: 999.99, minimum_offer: 699.99, external_id: "NB-probe-o" }));
      assert.equal(r.status, 201);
      assert.equal(r.body.price, 999.99);
      assert.equal(r.body.minimum_offer, 699.99);
    });
    it("allow_offer true with minimum_offer omitted keeps the earlier capture's body", async () => {
      const r = await post(without(probeRaw(), "minimum_offer"));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { allow_offer: ["minimum_offer is required if allow_offer is set to True"] });
    });
  });

  it("a PUT on a raw single: card_type omitted is accepted (as the real API does, NEO-763), \"\" is accepted, null is refused", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-put-ct" }) })).body.id;
    const full = raw({ price: "11.00", external_id: "NB3-put-ct" });
    assert.ok(!("card_type" in full));
    const omitted = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: full });
    assert.equal(omitted.status, 200);
    assert.equal(omitted.body.card_type, null);
    assert.equal(omitted.body.price, 11);
    const empty = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: { ...full, price: "12.00", card_type: "" } });
    assert.equal(empty.status, 200);
    assert.equal(empty.body.card_type, null);
    assert.equal(empty.body.price, 12);
    // null is refused (the body text is inferred, see CONTRACT.md); the slab is left as it was.
    const nulled = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: { ...full, price: "13.00", card_type: null } });
    assert.equal(nulled.status, 400);
    assert.deepEqual(nulled.body, { card_type: ["This field may not be null."] });
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body.price, 12);
    // a POST is unchanged: a raw create may still carry card_type null
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ card_type: null, external_id: "NB3-post-null" }) })).status, 201);
  });

  it("a PUT with a bogus publish_type and no card_type is refused on publish_type, not card_type", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-put-bogus-pt" }) })).body.id;
    const full = raw({ price: "11.00", external_id: "NB3-put-bogus-pt" });
    assert.ok(!("card_type" in full));
    const r = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: { ...full, publish_type: "NOPE" } });
    assert.equal(r.status, 400);
    const PUBLISH = "Invalid publish type. Expected one of ['SLABBED_CARD', 'SLABBED_COMIC', 'RAW_CARD_SINGLE', 'RAW_CARD_LOT', 'WAX', 'RAW_COMIC_SINGLE', 'RAW_COMIC_LOT']";
    assert.deepEqual(r.body, { condition: [PUBLISH], category: [PUBLISH], card_type: [PUBLISH], publish_type: [PUBLISH] });
  });

  it("a graded PUT still must carry card_type (null is fine there); omitted is refused with the card-type message", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: graded({ external_id: "NB3-put-gr" }) })).body.id;
    const full = graded({ price: "15.00", external_id: "NB3-put-gr" });
    const { card_type: _drop, ...omitted } = full;
    const refused = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: omitted });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body, { card_type: ["Invalid card type. Expected one of ['PSA', 'BECKETT', 'SGC', 'CGC', 'BVG', 'CSG', 'OTHER']"] });
    const ok = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: full });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.card_type, "PSA");
    assert.equal(ok.body.price, 15);
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: { ...full, card_type: null } })).status, 200);
  });

  it("a PUT carries the whole slab: each required field is named when missing (card_type is a raw card's one exception)", async () => {
    const created = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-put-R-A" }) });
    const id = created.body.id;
    const full = raw({ price: "11.00", external_id: "NB3-put-R-A" });
    for (const f of ["title", "price", "year", "allow_offer", "category", "publish_type"]) {
      const body = { ...full };
      delete body[f];
      const r = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body });
      assert.equal(r.status, 400, f);
      assert.deepEqual(r.body, { [f]: ["This field is required."] });
    }
    const ok = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: full });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.id, id);
    assert.equal(ok.body.price, 11);
    assert.equal(ok.body.external_id, "NB3-put-R-A");
    // a field the PUT leaves out keeps its value
    const { external_id: _drop, ...noExternal } = full;
    const kept = await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: { ...noExternal, price: "10.00" } });
    assert.equal(kept.body.external_id, "NB3-put-R-A");
    assert.equal(kept.body.price, 10);
    // null clears it
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: { ...full, external_id: null } })).body.external_id, null);
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body.price, 11);
  });

  it("GET, PUT and DELETE of a slab that is not there are 404 `Not found`", async () => {
    for (const [m, body] of [["GET"], ["PUT", raw()], ["DELETE"]]) {
      const r = await ms(fake, m, `${V2}/slabs/99`, { token: tok, ...(body ? { body } : {}) });
      assert.equal(r.status, 404, m);
      assert.deepEqual(r.body, { detail: "Not found" });
    }
    assert.equal((await ms(fake, "GET", `${V2}/slabs/abc`, { token: tok })).status, 404);
  });

  it("DELETE answers 204 with no body, then the slab is gone; a second delete is 404", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-del-R-A" }) })).body.id;
    const del = await ms(fake, "DELETE", `${V2}/slabs/${id}?reject_pending_offers=true`, { token: tok });
    assert.equal(del.status, 204);
    assert.equal(del.text, "");
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).status, 404);
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: raw() })).status, 404);
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}`, { token: tok })).status, 404);
  });

  it("DELETE honours reject_pending_offers: refused with offers unless true", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-offers-R-A" }) })).body.id;
    assert.equal((await fake.call("POST", "/__fake/myslabs/offers", { body: { ns: "slab-ns-w0", slabId: id, count: 2 } })).status, 200);
    for (const q of ["", "?reject_pending_offers=false", "?reject_pending_offers=nope"]) {
      const r = await ms(fake, "DELETE", `${V2}/slabs/${id}${q}`, { token: tok });
      assert.equal(r.status, 403, q);
      assert.deepEqual(r.body, { detail: "Cannot delete a slab that is being paid for or has active offers" });
    }
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}?reject_pending_offers=true`, { token: tok })).status, 204);
    assert.equal((await fake.call("POST", "/__fake/myslabs/offers", { body: { ns: "slab-ns-w0", slabId: 12345, count: 1 } })).status, 404);
  });

  it("a malformed body or a non-JSON body is a 400, never an echo", async () => {
    const res = await fetch(`${fake.base}${V2}/slabs`, { method: "POST", headers: { ...fake.headers(CALLER), authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: '{"title": "SECRET-ECHO"' });
    assert.equal(res.status, 400);
    assert.ok(!(await res.text()).includes("SECRET-ECHO"));
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: [1] })).status, 400);
  });
});

describe("fake MySlabs: namespaces stay apart, non-sellers get 403", () => {
  let fake;
  before(async () => {
    fake = await startFake();
  });
  after(() => fake.close());

  it("one namespace's slabs are invisible to another", async () => {
    const a = await seller(fake, "iso-a");
    const b = await seller(fake, "iso-b");
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: a, body: raw() })).body.id;
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${id}`, { token: b })).status, 404);
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}`, { token: b })).status, 404);
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: b, body: raw() })).status, 404);
    assert.deepEqual((await ms(fake, "GET", `${V2}/my/slabs?page_count=10`, { token: b })).body, []);
    assert.equal(await slabsHeld(fake, "iso-a"), 1);
    assert.equal(await slabsHeld(fake, "iso-b"), 0);
  });

  it("a non-seller's slab writes answer the spec's 403; its reads work and are empty", async () => {
    const n = await seller(fake, "iso-c", "nonseller");
    for (const [m, p, body] of [["POST", "/slabs", raw()], ["PUT", "/slabs/1", raw()]]) {
      const r = await ms(fake, m, `${V2}${p}`, { token: n, body });
      assert.equal(r.status, 403, m);
      assert.deepEqual(r.body, { detail: "Must have a seller account to create a slab" });
    }
    assert.deepEqual((await ms(fake, "GET", `${V2}/my/slabs`, { token: n })).body, []);
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/1`, { token: n })).status, 404);
  });
});

describe("fake MySlabs: the seller's lists", () => {
  let fake;
  let tok;
  const NS = "list-ns-w0";
  const ids = {};
  before(async () => {
    fake = await startFake();
    tok = await seller(fake, NS);
    const make = async (name, over) => {
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: `Slab ${name}`, external_id: `NB3-${name}`, ...over }) });
      assert.equal(r.status, 201);
      ids[name] = r.body.id;
    };
    await make("alpha", { price: "30" });
    await make("beta", { price: "10" });
    await make("gamma", { price: "20", title: "Gamma Judge rookie" });
    await make("hidden", { price: "99", for_sale: false });
    await make("sold", { price: "50" });
    await fake.call("POST", "/__fake/myslabs/mark", { body: { ns: NS, slabId: ids.sold, event: "SOLD_PAYMENT_PENDING" } });
  });
  after(() => fake.close());

  const list = (qs) => ms(fake, "GET", `${V2}/my/slabs${qs}`, { token: tok });
  const titles = (r) => r.body.map((s) => s.title.replace(/^Slab /, ""));

  // Probed 2026-12-13 (NEO-819), vacation mode off: the seller's live slabs, as a bare array.
  it("the for-sale list, with a status or without one, lists the account's live for-sale slabs and no other", async () => {
    assert.equal(await slabsHeld(fake, NS), 5);
    // No status lists the same as `for-sale`; with no page_count it is one slab (the default sort is price_desc).
    assert.deepEqual(titles(await list("")), ["alpha"]);
    for (const qs of ["?page_count=10", "?status=for-sale&page_count=10", "?status=for-sale&page_count=50&sort=created_date_asc", "?page_count=50&sort=created_date_desc"]) {
      const r = await list(qs);
      assert.equal(r.status, 200, qs);
      assert.ok(Array.isArray(r.body), qs);
      // Not the sold slab, not the for_sale:false one (U8, unanswered: the fake leaves it off).
      assert.deepEqual([...titles(r)].sort(), ["Gamma Judge rookie", "alpha", "beta"], qs);
    }
    const one = (await list("?status=for-sale&page_count=10&sort=price_asc")).body[0];
    assert.equal(one.external_id, "NB3-beta");
    assert.equal(one.for_sale, true);
    assert.equal(one.status, "Buy It Now");
    assert.equal(typeof one.price, "number");
  });

  it("the for-sale query searches titles only, all terms, any case: an external_id finds nothing", async () => {
    assert.deepEqual(titles(await list("?status=for-sale&query=alpha&page_count=10")), ["alpha"]);
    assert.deepEqual(titles(await list("?query=judge%20ROOKIE&page_count=10")), ["Gamma Judge rookie"]);
    assert.deepEqual([...titles(await list("?query=Slab&page_count=10"))].sort(), ["alpha", "beta"]);
    for (const qs of ["?query=NB3-alpha&page_count=100", "?status=for-sale&query=NB3-beta", `?query=${ids.alpha}`, "?query=nothing-has-this"]) {
      const r = await list(qs);
      assert.equal(r.status, 200, qs);
      assert.deepEqual(r.body, [], qs);
    }
    // The sold slab is not on the for-sale list, however its title is searched.
    assert.deepEqual((await list("?status=for-sale&query=sold")).body, []);
  });

  it("the for-sale list sorts by price and pages with page and page_count (page_count defaults to 1); a page past the end is []", async () => {
    assert.equal((await list("?status=for-sale")).body.length, 1);
    assert.deepEqual(titles(await list("?status=for-sale&page_count=10&sort=price_desc")), ["alpha", "Gamma Judge rookie", "beta"]);
    assert.deepEqual(titles(await list("?status=for-sale&page_count=10&sort=price_asc")), ["beta", "Gamma Judge rookie", "alpha"]);
    assert.deepEqual(titles(await list("?page_count=2&page=1&sort=price_asc")), ["beta", "Gamma Judge rookie"]);
    assert.deepEqual(titles(await list("?page_count=2&page=2&sort=price_asc")), ["alpha"]);
    const past = await list("?status=for-sale&page=3&page_count=2");
    assert.equal(past.status, 200);
    assert.deepEqual(past.body, []);
  });

  it("the sold list is unchanged: a sale from payment pending on", async () => {
    const r = await list("?status=sold&page_count=10&sort=completion_date_desc");
    assert.deepEqual(titles(r), ["sold"]);
    assert.equal(r.body[0].status, "Payment Pending");
    assert.equal(r.body[0].sold, true);
    assert.equal(r.body[0].sold_date, null);
    assert.ok(!("payment" in r.body[0]), "no payment key until the buyer has paid");
    assert.equal(typeof r.body[0].price, "number");
    assert.equal(typeof r.body[0].shipping_cost, "number");
    assert.deepEqual(titles(await list("?status=sold&query=SOLD")), ["sold"]);
    assert.deepEqual((await list("?status=sold&query=alpha")).body, []);
  });

  it("the sold list pages with page and page_count (page_count defaults to 1) and sorts", async () => {
    for (const [name, price] of [["s1", "10"], ["s2", "30"], ["s3", "20"]]) {
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: `Slab ${name}`, external_id: `NB3-${name}`, price }) });
      await fake.call("POST", "/__fake/myslabs/mark", { body: { ns: NS, slabId: r.body.id, event: "SOLD_PAYMENT_PENDING" } });
    }
    assert.equal((await list("?status=sold")).body.length, 1);
    assert.deepEqual(titles(await list("?status=sold&page_count=2&page=1&sort=price_desc")), ["sold", "s2"]);
    assert.deepEqual(titles(await list("?status=sold&page_count=2&page=2&sort=price_desc")), ["s3", "s1"]);
    assert.deepEqual((await list("?status=sold&page=9&page_count=2")).body, []);
  });

  it("refuses a bad status, sort, page or page_count with 400 and a detail", async () => {
    for (const [qs, p] of [["?status=archived", "status"], ["?sort=nope", "sort"], ["?sort=completion_date_asc", "sort"], ["?status=sold&sort=created_date_asc", "sort"], ["?page=0", "page"], ["?page=x", "page"], ["?page_count=0", "page_count"], ["?page_count=101", "page_count"]]) {
      const r = await list(qs);
      assert.equal(r.status, 400, qs);
      assert.deepEqual(r.body, { detail: `Invalid ${p} param` });
    }
  });

  it("an unknown status answers 400 Invalid status param, on both lists, whatever else the query says", async () => {
    for (const qs of ["?status=archived", "?status=", "?status=FOR-SALE", "?status=on-sale&query=alpha", "?status=all&page_count=10"]) {
      for (const path of ["my/slabs", "slabs"]) {
        const r = await ms(fake, "GET", `${V2}/${path}${qs}`, { token: tok });
        assert.equal(r.status, 400, `${path}${qs}`);
        assert.deepEqual(r.body, { detail: "Invalid status param" }, `${path}${qs}`);
      }
    }
  });

  // Captured 2026-12-09 (NEO-774): the public search never returns a slab made through the API.
  it("GET /slabs (the public search) never returns a slab made through the API, for any query, sold or for sale", async () => {
    for (const qs of ["", "?page_count=10", "?status=for-sale&query=alpha", "?query=NB3-alpha", "?query=Gamma%20Judge%20rookie&page_count=100", "?status=sold&page_count=10", "?status=sold&query=sold"]) {
      const r = await ms(fake, "GET", `${V2}/slabs${qs}`, { token: tok });
      assert.equal(r.status, 200, qs);
      assert.deepEqual(r.body, [], qs);
    }
  });

  it("a slab reads by id", async () => {
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${ids.alpha}`, { token: tok })).status, 200);
  });
});

describe("fake MySlabs: a slab leaves the for-sale list", () => {
  let fake;
  let tok;
  const NS = "list-ns-exit";
  before(async () => {
    fake = await startFake();
    tok = await seller(fake, NS);
  });
  after(() => fake.close());

  it("a deleted slab and a slab put to for_sale:false are both gone from the list, an untouched one stays", async () => {
    const ids = {};
    for (const name of ["gone", "off", "kept"]) {
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: `Exit ${name}`, external_id: `NB3-exit-${name}` }) });
      assert.equal(r.status, 201);
      ids[name] = r.body.id;
    }
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${ids.gone}`, { token: tok })).status, 204);
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${ids.off}`, { token: tok, body: raw({ title: "Exit off", for_sale: false }) })).status, 200);
    const list = await ms(fake, "GET", `${V2}/my/slabs?status=for-sale&page_count=10`, { token: tok });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((s) => s.id), [ids.kept]);
  });
});

describe("fake MySlabs: the for-sale list's created and updated sorts", () => {
  let fake;
  let tok;
  let t = 1_800_000_000_000;
  const NS = "list-ns-clock";
  before(async () => {
    fake = await startFake({ now: () => t });
    tok = await seller(fake, NS);
  });
  after(() => fake.close());

  it("sorts by created_date and updated_date, newest or oldest first", async () => {
    const ids = {};
    for (const name of ["one", "two", "three"]) {
      t += 1000;
      const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: `Clock ${name}`, external_id: `NB3-clock-${name}` }) });
      assert.equal(r.status, 201);
      ids[name] = r.body.id;
    }
    // "one" is touched last, so it is newest by updated_date and oldest by created_date.
    t += 1000;
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${ids.one}`, { token: tok, body: raw({ title: "Clock one", price: "13" }) })).status, 200);
    const order = async (sort) => (await ms(fake, "GET", `${V2}/my/slabs?status=for-sale&page_count=10&sort=${sort}`, { token: tok })).body.map((s) => s.title.replace("Clock ", ""));
    assert.deepEqual(await order("created_date_asc"), ["one", "two", "three"]);
    assert.deepEqual(await order("created_date_desc"), ["three", "two", "one"]);
    assert.deepEqual(await order("updated_date_desc"), ["one", "three", "two"]);
    assert.deepEqual(await order("updated_date_asc"), ["two", "three", "one"]);
  });
});

describe("fake MySlabs: vacation mode (test control)", () => {
  let fake;
  let tok;
  const NS = "vac-ns-w0";
  before(async () => {
    fake = await startFake();
    tok = await seller(fake, NS);
    const live = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: "Vac live", external_id: "NB3-vac-live" }) });
    const sold = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ title: "Vac sold", external_id: "NB3-vac-sold" }) });
    assert.equal(live.status, 201);
    await fake.call("POST", "/__fake/myslabs/mark", { body: { ns: NS, slabId: sold.body.id, event: "SOLD_PAYMENT_PENDING" } });
    Object.assign(fake, { liveId: live.body.id, soldId: sold.body.id });
  });
  after(() => fake.close());

  const vacation = (ns, on) => fake.call("POST", "/__fake/myslabs/vacation", { body: { ns, on } });
  const mine = (qs) => ms(fake, "GET", `${V2}/my/slabs${qs}`, { token: tok });

  it("is off by default: the live slab is listed", async () => {
    assert.deepEqual((await mine("?status=for-sale&page_count=10")).body.map((s) => s.title), ["Vac live"]);
  });

  it("on: the for-sale list and the no-status list answer [], the sold list and a read by id are unchanged; off: listed again", async () => {
    const on = await vacation(NS, true);
    assert.equal(on.status, 200);
    assert.deepEqual(on.body, { ok: true, vacation: true });
    for (const qs of ["", "?page_count=10", "?status=for-sale&page_count=50&sort=created_date_asc", "?status=for-sale&query=Vac"]) {
      const r = await mine(qs);
      assert.equal(r.status, 200, qs);
      assert.deepEqual(r.body, [], qs);
    }
    assert.deepEqual((await mine("?status=sold&page_count=10")).body.map((s) => s.title), ["Vac sold"]);
    assert.equal((await ms(fake, "GET", `${V2}/slabs/${fake.liveId}`, { token: tok })).status, 200);
    // A bad parameter is still refused while on.
    assert.equal((await mine("?status=for-sale&sort=nope")).status, 400);
    // Idempotent.
    assert.equal((await vacation(NS, true)).status, 200);
    assert.deepEqual((await mine("")).body, []);

    assert.deepEqual((await vacation(NS, false)).body, { ok: true, vacation: false });
    assert.deepEqual((await mine("?status=for-sale&page_count=10")).body.map((s) => s.title), ["Vac live"]);
  });

  it("is per namespace", async () => {
    const other = await seller(fake, "vac-ns-other");
    await ms(fake, "POST", `${V2}/slabs`, { token: other, body: raw({ title: "Other live", external_id: "NB3-other-live" }) });
    await vacation(NS, true);
    try {
      assert.deepEqual((await mine("")).body, []);
      assert.deepEqual((await ms(fake, "GET", `${V2}/my/slabs?page_count=10`, { token: other })).body.map((s) => s.title), ["Other live"]);
    } finally {
      await vacation(NS, false);
    }
  });

  it("a namespace reset clears it", async () => {
    const ns = "vac-ns-reset";
    const t2 = await seller(fake, ns);
    await ms(fake, "POST", `${V2}/slabs`, { token: t2, body: raw({ title: "Reset live", external_id: "NB3-reset-live" }) });
    await vacation(ns, true);
    assert.deepEqual((await ms(fake, "GET", `${V2}/my/slabs`, { token: t2 })).body, []);
    assert.equal((await fake.call("POST", "/__fake/reset", { body: { ns } })).status, 200);
    // The slabs go with the reset; a new one is listed, so vacation mode is off again.
    await ms(fake, "POST", `${V2}/slabs`, { token: t2, body: raw({ title: "Reset again", external_id: "NB3-reset-again" }) });
    assert.deepEqual((await ms(fake, "GET", `${V2}/my/slabs?page_count=10`, { token: t2 })).body.map((s) => s.title), ["Reset again"]);
  });

  it("refuses a body without a namespace or a boolean", async () => {
    for (const body of [{}, { ns: "Bad NS", on: true }, { ns: NS }, { ns: NS, on: "yes" }, { ns: NS, on: 1 }]) {
      assert.equal((await fake.call("POST", "/__fake/myslabs/vacation", { body })).status, 400, JSON.stringify(body));
    }
  });

  it("is not available without the caller's control rights", async () => {
    const res = await fetch(`${fake.base}/__fake/myslabs/vacation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ns: NS, on: true }) });
    assert.ok([401, 403].includes(res.status));
  });
});

describe("fake MySlabs: sales (test controls)", () => {
  let fake;
  let tok;
  const NS = "sale-ns-w0";
  before(async () => {
    fake = await startFake();
    tok = await seller(fake, NS);
  });
  after(() => fake.close());

  const make = async (external) => (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: graded({ external_id: external }) })).body.id;
  const mark = (slabId, event) => fake.call("POST", "/__fake/myslabs/mark", { body: { ns: NS, slabId, event } });

  it("SOLD_PAYMENT_PENDING: stored, no payment shown, still unpaid; the envelope is the spec's", async () => {
    const id = await make("NB3-sale-1");
    const m = await mark(id, "SOLD_PAYMENT_PENDING");
    assert.equal(m.status, 200);
    const e = m.body.envelope;
    assert.equal(e.event_type, "SOLD_PAYMENT_PENDING");
    assert.match(e.event_timestamp, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    assert.equal(e.slab.id, id);
    assert.equal(e.slab.status, "Payment Pending");
    assert.equal(e.slab.sold, true);
    assert.equal(e.slab.for_sale, false);
    assert.equal(e.slab.sold_date, null);
    assert.equal(e.slab.payment, null);
    assert.equal(e.slab.publish_type, "Slabbed Card");
    assert.equal(e.slab.price, "12.50");
    assert.equal(e.slab.external_id, "NB3-sale-1");
    const got = (await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body;
    assert.equal(got.sold_date, null);
    assert.ok(!("payment" in got));
    assert.equal(got.publish_type, "SLABBED_CARD");
  });

  it("tracking control sets payment.tracking_number on a paid slab and the slab read shows it (NEO-810)", async () => {
    const id = await make("NB3-track-1");
    const track = (body) => fake.call("POST", "/__fake/myslabs/tracking", { body: { ns: NS, slabId: id, ...body } });
    // Not sold, then sold but unpaid: refused.
    assert.equal((await track({ trackingNumber: "9400111899223197428490" })).status, 409);
    await mark(id, "SOLD_PAYMENT_PENDING");
    assert.equal((await track({ trackingNumber: "9400111899223197428490" })).status, 409);
    await mark(id, "PAYMENT_COMPLETE");
    const before = (await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body;
    assert.equal(before.payment.tracking_number, null);
    const set = await track({ trackingNumber: "9400111899223197428490" });
    assert.equal(set.status, 200);
    assert.deepEqual(set.body, { ok: true, slabId: id, trackingNumber: "9400111899223197428490" });
    const got = (await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body;
    assert.equal(got.payment.tracking_number, "9400111899223197428490");
    // MySlabs' payment has no carrier and no shipped date, and the fake adds none.
    assert.deepEqual(Object.keys(got.payment).sort(), Object.keys(before.payment).sort());
    assert.ok(Date.parse(got.updated_date) >= Date.parse(before.updated_date));
    const sold = (await ms(fake, "GET", `${V2}/my/slabs?status=sold&page_count=50`, { token: tok })).body;
    assert.equal(sold.find((x) => x.id === id).payment.tracking_number, "9400111899223197428490");
  });

  it("tracking control refuses an unknown slab and a malformed body", async () => {
    assert.equal((await fake.call("POST", "/__fake/myslabs/tracking", { body: { ns: NS, slabId: 1, trackingNumber: "TRACK0001" } })).status, 404);
    const id = await make("NB3-track-2");
    for (const body of [{ ns: NS, slabId: id }, { ns: NS, slabId: id, trackingNumber: "" }, { ns: NS, slabId: 0, trackingNumber: "T1" }, { ns: "Bad NS", slabId: id, trackingNumber: "T1" }]) {
      assert.equal((await fake.call("POST", "/__fake/myslabs/tracking", { body })).status, 400, JSON.stringify(body));
    }
  });

  it("PAYMENT_COMPLETE sets sold_date and a payment with synthetic buyer fields", async () => {
    const id = await make("NB3-sale-2");
    await mark(id, "SOLD_PAYMENT_PENDING");
    const m = await mark(id, "PAYMENT_COMPLETE");
    assert.equal(m.status, 200);
    const s = m.body.envelope.slab;
    assert.equal(s.status, "Sold BIN");
    assert.match(s.sold_date, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(m.body.envelope.event_timestamp, s.sold_date);
    assert.equal(s.payment.completion_date, s.sold_date);
    assert.match(s.payment.buyer_email, /@fake\.invalid$/);
    assert.equal(typeof s.payment.buyer, "string");
    assert.equal(s.payment.price, "12.50");
    assert.equal(typeof s.payment.fee, "string");
    assert.equal(s.payment.buyer_shipping_address.country, "US");
    assert.equal(s.payment.tracking_number, null);
    // The webhook's slab object keeps the spec's decimal strings; the API's carries numbers.
    assert.equal(s.price, "12.50");
    assert.equal(s.shipping_cost, "3.00");
    // The API shows the payment now, and the sold list holds the slab.
    const got = (await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body;
    assert.equal(got.sold_date, s.sold_date);
    assert.equal(got.payment.id, s.payment.id);
    assert.equal(got.price, 12.5);
    assert.equal(got.shipping_cost, 3);
    const sold = await ms(fake, "GET", `${V2}/my/slabs?status=sold&page_count=50`, { token: tok });
    assert.ok(sold.body.some((x) => x.id === id));
    // On the sold list the slab's own price and shipping_cost are numbers; the payment's price and fee stay strings.
    const row = sold.body.find((x) => x.id === id);
    assert.equal(typeof row.price, "number");
    assert.equal(typeof row.shipping_cost, "number");
    assert.equal(row.price, 12.5);
    assert.equal(row.shipping_cost, 3);
    assert.equal(typeof row.payment.price, "string");
    assert.equal(typeof row.payment.fee, "string");
    assert.equal(row.payment.price, "12.50");
    // The webhook form keeps a string lot_type; the API form is null.
    assert.equal(s.lot_type, "");
    assert.equal(row.lot_type, null);
    // A sold slab can be neither updated nor deleted.
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}?reject_pending_offers=true`, { token: tok })).body.detail, "Cannot delete a sold slab");
    assert.equal((await ms(fake, "PUT", `${V2}/slabs/${id}`, { token: tok, body: graded({ card_type: "PSA" }) })).status, 403);
    assert.equal((await mark(id, "PAYMENT_COMPLETE")).status, 409);
  });

  it("a Buy It Now paid at once goes straight to PAYMENT_COMPLETE", async () => {
    const id = await make("NB3-sale-3");
    const m = await mark(id, "PAYMENT_COMPLETE");
    assert.equal(m.status, 200);
    assert.ok(m.body.envelope.slab.payment.id > 0);
  });

  it("NON_PAYMENT puts a pending slab back on sale, with a payment that never completed", async () => {
    const id = await make("NB3-sale-4");
    assert.equal((await mark(id, "NON_PAYMENT")).status, 409);
    await mark(id, "SOLD_PAYMENT_PENDING");
    // A slab being paid for cannot be deleted.
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}?reject_pending_offers=true`, { token: tok })).status, 403);
    const m = await mark(id, "NON_PAYMENT");
    assert.equal(m.status, 200);
    const s = m.body.envelope.slab;
    assert.equal(s.status, "Buy It Now");
    assert.equal(s.sold, false);
    assert.equal(s.for_sale, true);
    assert.equal(s.sold_date, null);
    assert.equal(s.payment.completion_date, null);
    assert.equal(s.payment.buyer_shipping_address, null);
    const got = (await ms(fake, "GET", `${V2}/slabs/${id}`, { token: tok })).body;
    assert.ok(!("payment" in got));
    assert.equal((await fake.call("GET", `/__fake/myslabs/slabs?ns=${NS}`)).body.slabs.find((x) => x.id === id).internal.status, "ON_SALE");
    assert.ok(!(await ms(fake, "GET", `${V2}/my/slabs?status=sold&page_count=50`, { token: tok })).body.some((x) => x.id === id), "back on sale: not on the sold list");
    // and it can be sold again, with a new payment
    const again = await mark(id, "SOLD_PAYMENT_PENDING");
    assert.equal(again.status, 200);
  });

  it("webhook-envelope returns the exact envelope marked, even out of order; 409 for an event never marked", async () => {
    const id = await make("NB3-sale-5");
    const pending = await mark(id, "SOLD_PAYMENT_PENDING");
    const env = async (event) => fake.call("POST", "/__fake/myslabs/webhook-envelope", { body: { ns: NS, slabId: id, event } });
    assert.equal((await env("PAYMENT_COMPLETE")).status, 409);
    const paid = await mark(id, "PAYMENT_COMPLETE");
    assert.deepEqual((await env("PAYMENT_COMPLETE")).body.envelope, paid.body.envelope);
    // the pending envelope still shows the sale as pending
    const again = await env("SOLD_PAYMENT_PENDING");
    assert.deepEqual(again.body.envelope, pending.body.envelope);
    assert.equal(again.body.envelope.slab.status, "Payment Pending");
    assert.equal((await fake.call("POST", "/__fake/myslabs/webhook-envelope", { body: { ns: NS, slabId: 1, event: "NON_PAYMENT" } })).status, 404);
    assert.equal((await fake.call("POST", "/__fake/myslabs/webhook-envelope", { body: { ns: NS, slabId: id, event: "SOLD" } })).status, 400);
  });

  it("the controls never call out: a mark only changes the fake's own state", async () => {
    const id = await make("NB3-sale-6");
    const before = Date.now();
    const m = await mark(id, "SOLD_PAYMENT_PENDING");
    assert.equal(m.status, 200);
    assert.ok(Date.now() - before < 2000);
  });

  it("a slab that is not for sale cannot be sold; unknown slabs and bad bodies are refused", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ for_sale: false, external_id: "NB3-nfs" }) })).body.id;
    assert.equal((await mark(id, "SOLD_PAYMENT_PENDING")).status, 409);
    assert.equal((await mark(id, "PAYMENT_COMPLETE")).status, 409);
    assert.equal((await mark(424242, "NON_PAYMENT")).status, 404);
    assert.equal((await fake.call("POST", "/__fake/myslabs/mark", { body: { ns: "Bad NS", slabId: 1, event: "NON_PAYMENT" } })).status, 400);
    assert.equal((await fake.call("POST", "/__fake/myslabs/mark", { body: { ns: NS, slabId: "1", event: "NON_PAYMENT" } })).status, 400);
  });

  it("lists a namespace's slabs for a test, newest first, with a limit", async () => {
    const r = await fake.call("GET", `/__fake/myslabs/slabs?ns=${NS}&limit=2`);
    assert.equal(r.status, 200);
    assert.equal(r.body.slabs.length, 2);
    assert.ok(r.body.total >= 6);
    assert.ok(r.body.slabs[0].id > r.body.slabs[1].id);
    assert.ok(r.body.slabs[0].internal.status);
    assert.equal((await fake.call("GET", "/__fake/myslabs/slabs")).status, 400);
  });
});

describe("fake MySlabs: faults", () => {
  let fake;
  let tok;
  const NS = "mfault-ns-w0";
  before(async () => {
    fake = await startFake();
    tok = await seller(fake, NS);
  });
  after(() => fake.close());

  const faults = (rules) => fake.call("POST", "/__fake/faults", { body: { ns: NS, rules } });

  it("429 answers the throttle body naming the seconds, and retry-after when given", async () => {
    assert.equal((await faults([{ match: { method: "GET", pathTemplate: "myslabs/api/v2/my/slabs" }, kind: "429", retryAfterS: 90, times: 1 }])).status, 200);
    const r = await ms(fake, "GET", `${V2}/my/slabs`, { token: tok });
    assert.equal(r.status, 429);
    assert.deepEqual(r.body, { detail: "Request was throttled. Expected available in 90 seconds." });
    assert.equal(r.headers.get("retry-after"), "90");
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: tok })).status, 200);
    await faults([{ match: { method: "*", pathTemplate: "myslabs/*" }, kind: "429", times: 1 }]);
    const noSeconds = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw() });
    assert.equal(noSeconds.status, 429);
    assert.match(noSeconds.body.detail, /^Request was throttled\. Expected available in \d+ seconds\.$/);
  });

  it("unauthorized answers 401 for `times`, then the call goes through", async () => {
    await faults([{ match: { method: "*", pathTemplate: "myslabs/api/v2/slabs*" }, kind: "unauthorized", times: 1 }]);
    const first = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw() });
    assert.equal(first.status, 401);
    assert.deepEqual(first.body, { detail: "Authentication credentials were not provided." });
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw() })).status, 201);
  });

  it("forbidden answers the non-seller 403 on a seller", async () => {
    await faults([{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs" }, kind: "forbidden", times: 1 }]);
    const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw() });
    assert.equal(r.status, 403);
    assert.deepEqual(r.body, { detail: "Must have a seller account to create a slab" });
    // `times: 1` is spent: the next call goes through.
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-forbidden-after" }) })).status, 201);
  });

  it("myslabsRefusal on a card answers the recorded 400 for that card's POST and PUT only", async () => {
    const sku = (card, key = "R-A") => `NB3-0a1b2c3d-${card}-${key}`;
    const REFUSAL = { grade: ["Ensure this value is less than or equal to 10.0."] };
    const made = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardKept1") }) });
    assert.equal(made.status, 201);
    await faults([
      { match: { method: "*", pathTemplate: "myslabs/api/v2/slabs*", cardId: "cardBad1" }, kind: "myslabsRefusal", times: 3 },
    ]);
    // Another card, and a call that names none, go through.
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardOther") }) })).status, 201);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-notasku" }) })).status, 201);
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: tok })).status, 200);
    // The targeted card: a POST (any listing key) and a PUT of the slab, the same body, no slab made.
    const before = await slabsHeld(fake, NS);
    const post = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardBad1", "R-B") }) });
    assert.equal(post.status, 400);
    assert.deepEqual(post.body, REFUSAL);
    const put = await ms(fake, "PUT", `${V2}/slabs/${made.body.id}`, { token: tok, body: raw({ external_id: sku("cardBad1") }) });
    assert.equal(put.status, 400);
    assert.deepEqual(put.body, REFUSAL);
    assert.equal(await slabsHeld(fake, NS), before);
    // times: 3 leaves one; the rule never matched the other card's calls above.
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardBad1", "R-C") }) })).status, 400);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardBad1", "R-D") }) })).status, 201);
  });

  it("a card-scoped myslabsRefusal never reaches a call with no good token, and keeps its times", async () => {
    const OWNER = "mfault-ns-card-owner";
    const ownerTok = await seller(fake, OWNER);
    const card = "cardScoped1";
    const body = raw({ external_id: `NB3-0a1b2c3d-${card}-R-A` });
    assert.equal(
      (await fake.call("POST", "/__fake/faults", { body: { ns: OWNER, rules: [{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs", cardId: card }, kind: "myslabsRefusal", times: 1 }] } })).status,
      200,
    );
    const none = await ms(fake, "POST", `${V2}/slabs`, { body });
    assert.equal(none.status, 401);
    assert.deepEqual(none.body, NOT_AUTHENTICATED_BODY);
    const bogus = await ms(fake, "POST", `${V2}/slabs`, { token: "not-a-real-token", body });
    assert.equal(bogus.status, 401);
    assert.deepEqual(bogus.body, NOT_AUTHENTICATED_BODY);
    // The owning namespace's rule was not spent by either call.
    const refused = await ms(fake, "POST", `${V2}/slabs`, { token: ownerTok, body });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body, { grade: ["Ensure this value is less than or equal to 10.0."] });
  });

  it("myslabsRefusal without a card answers every matching write", async () => {
    await faults([{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs" }, kind: "myslabsRefusal", times: 1 }]);
    const r = await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-0a1b2c3d-anyCard-R-A" }) });
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { grade: ["Ensure this value is less than or equal to 10.0."] });
  });

  it("a forbidden rule with times: 2 answers 403 twice, then expires", async () => {
    await faults([{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs" }, kind: "forbidden", times: 2 }]);
    for (let i = 0; i < 2; i++) assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: `NB3-forbidden-${i}` }) })).status, 403);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-forbidden-pass" }) })).status, 201);
  });

  it("a slab-id template and the other kinds work", async () => {
    const id = (await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: "NB3-f1" }) })).body.id;
    await faults([{ match: { method: "DELETE", pathTemplate: "myslabs/api/v2/slabs/:slabId" }, kind: "503", times: 1 }]);
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}`, { token: tok })).status, 503);
    assert.equal((await ms(fake, "DELETE", `${V2}/slabs/${id}`, { token: tok })).status, 204);
  });

  it("the token endpoint is scoped by its client id", async () => {
    await faults([{ match: { method: "POST", pathTemplate: "myslabs/api/v2/oauth2/token" }, kind: "429", retryAfterS: 5, times: 1 }]);
    const other = await tokenFor(fake, "fake-myslabs-s-other-ns");
    assert.equal(other.status, 200);
    const hit = await tokenFor(fake, `fake-myslabs-s-${NS}`);
    assert.equal(hit.status, 429);
    assert.equal(hit.body.detail, "Request was throttled. Expected available in 5 seconds.");
  });

  it("marketplace kinds are refused on templates of another marketplace", async () => {
    assert.equal((await faults([{ match: { method: "GET", pathTemplate: "marketplace/user/profile" }, kind: "forbidden" }])).status, 400);
    assert.equal((await faults([{ match: { method: "GET", pathTemplate: "ebay/api/x" }, kind: "forbidden" }])).status, 400);
    assert.equal((await faults([{ match: { method: "GET", pathTemplate: "marketplace/user/profile" }, kind: "unauthorized" }])).status, 400);
    assert.equal((await faults([{ match: { method: "GET", pathTemplate: "myslabs/api/v2/x" }, kind: "ebayError", status: 400, errorIds: [1] }])).status, 400);
    assert.equal((await faults([{ match: { method: "GET", pathTemplate: "myslabs/api/v2/x" }, kind: "unauthorized" }])).status, 200);
    assert.equal((await faults([{ match: { method: "POST", pathTemplate: "marketplace/user/profile" }, kind: "myslabsRefusal" }])).status, 400);
    assert.equal((await faults([{ match: { method: "POST", pathTemplate: "ebay/sell/inventory/v1/offer" }, kind: "myslabsRefusal" }])).status, 400);
    assert.equal((await faults([{ match: { method: "POST", pathTemplate: "marketplace/user/profile" }, kind: "myslabsLostCreate" }])).status, 400);
    assert.equal((await faults([{ match: { method: "POST", pathTemplate: "ebay/sell/inventory/v1/offer" }, kind: "myslabsLostCreate" }])).status, 400);
  });

  // NEO-774: the create is made, then the answer is 503, so the caller never learns the id.
  it("myslabsLostCreate makes the slab, answers 503 in its place, and spends one of its times", async () => {
    const LOST = "mfault-ns-lost";
    const lostTok = await seller(fake, LOST);
    const set = (rules) => fake.call("POST", "/__fake/faults", { body: { ns: LOST, rules } });
    assert.equal((await set([{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs" }, kind: "myslabsLostCreate", times: 1 }])).status, 200);
    // A read does not spend it: the rule is for POST /slabs only.
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: lostTok })).status, 200);
    assert.equal(await slabsHeld(fake, LOST), 0);
    const lost = await ms(fake, "POST", `${V2}/slabs`, { token: lostTok, body: raw({ external_id: "NB3-lost-1" }) });
    assert.equal(lost.status, 503);
    assert.deepEqual(lost.body, { message: "Service Unavailable" });
    assert.ok(!JSON.stringify(lost.body).includes("NB3-lost-1"), "the caller learns nothing of the slab");
    assert.equal(await slabsHeld(fake, LOST), 1);
    const held = (await fake.call("GET", `/__fake/myslabs/slabs?ns=${LOST}`)).body.slabs[0];
    assert.equal(held.external_id, "NB3-lost-1");
    // The next create is a normal 201, a second slab (nothing found the first one).
    const again = await ms(fake, "POST", `${V2}/slabs`, { token: lostTok, body: raw({ external_id: "NB3-lost-1" }) });
    assert.equal(again.status, 201);
    assert.notEqual(again.body.id, held.id);
    assert.equal(await slabsHeld(fake, LOST), 2);
  });

  it("myslabsLostCreate stays in its own namespace: another namespace's seller still gets 201", async () => {
    const LOST = "mfault-ns-lost-own";
    const OTHER = "mfault-ns-lost-other";
    const otherTok = await seller(fake, OTHER);
    assert.equal((await fake.call("POST", "/__fake/faults", { body: { ns: LOST, rules: [{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs" }, kind: "myslabsLostCreate" }] } })).status, 200);
    const r = await ms(fake, "POST", `${V2}/slabs`, { token: otherTok, body: raw({ external_id: "NB3-lost-other" }) });
    assert.equal(r.status, 201);
    assert.equal(await slabsHeld(fake, OTHER), 1);
    assert.equal(await slabsHeld(fake, LOST), 0);
  });

  it("myslabsLostCreate is for POST slabs only: another method or template is refused when set, and a card-scoped rule loses only that card's create", async () => {
    for (const match of [
      { method: "*", pathTemplate: "myslabs/api/v2/slabs" },
      { method: "PUT", pathTemplate: "myslabs/api/v2/slabs/:slabId" },
      { method: "POST", pathTemplate: "myslabs/api/v2/slabs*" },
      { method: "POST", pathTemplate: "myslabs/*" },
      { method: "POST", pathTemplate: "myslabs/api/v2/oauth2/token" },
    ]) {
      assert.equal((await faults([{ match, kind: "myslabsLostCreate" }])).status, 400, JSON.stringify(match));
    }
    const sku = (card) => `NB3-0a1b2c3d-${card}-R-A`;
    const before = await slabsHeld(fake, NS);
    assert.equal((await faults([{ match: { method: "POST", pathTemplate: "myslabs/api/v2/slabs", cardId: "cardLost1" }, kind: "myslabsLostCreate", times: 1 }])).status, 200);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardOther") }) })).status, 201);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardLost1") }) })).status, 503);
    assert.equal(await slabsHeld(fake, NS), before + 2);
    assert.equal((await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw({ external_id: sku("cardLost1") }) })).status, 201);
  });
});

describe("fake MySlabs: logs, misses, resets", () => {
  let fake;
  before(async () => {
    fake = await startFake();
  });
  after(() => fake.close());

  it("an unmodelled path is a 501 unrecorded and a method-and-template miss", async () => {
    const tok = await seller(fake, "miss-ns-w0");
    const r = await ms(fake, "PATCH", `${V2}/payments/not-a-time-777/tracking`, { token: tok, body: { tracking_number: "SECRET" } });
    assert.equal(r.status, 501);
    assert.equal(r.headers.get("x-nb-fake"), "unrecorded");
    const m = (await fake.call("GET", "/__fake/misses?ns=miss-ns-w0")).body.misses;
    assert.equal(m.length, 1);
    assert.equal(m[0].kind, "needs-model");
    assert.equal(m[0].method, "PATCH");
    assert.ok(!JSON.stringify(m).includes("not-a-time-777"));
    assert.ok(!JSON.stringify(m).includes("SECRET"));
  });

  it("logs the route template, never a slab id", async () => {
    const { setLogSink } = await import("./helpers.mjs");
    const lines = [];
    setLogSink((l) => lines.push(typeof l === "string" ? l : JSON.stringify(l)));
    const tok = await seller(fake, "log-ns-w0");
    await ms(fake, "GET", `${V2}/slabs/918273645`, { token: tok });
    await new Promise((r) => setTimeout(r, 20));
    setLogSink(() => {});
    const text = lines.join("\n");
    assert.ok(text.includes("myslabs/api/v2/slabs/:slabId"), text);
    assert.ok(!text.includes("918273645"));
  });

  it("/__fake/reset clears a namespace's slabs; /__fake/reset-all revokes every token", async () => {
    const tok = await seller(fake, "reset-ns-w0");
    await ms(fake, "POST", `${V2}/slabs`, { token: tok, body: raw() });
    assert.equal((await fake.call("GET", "/__fake/myslabs/slabs?ns=reset-ns-w0")).body.total, 1);
    assert.equal((await fake.call("POST", "/__fake/reset", { body: { ns: "reset-ns-w0" } })).status, 200);
    assert.equal((await fake.call("GET", "/__fake/myslabs/slabs?ns=reset-ns-w0")).body.total, 0);
    // Tokens survive a reset, as the other marketplaces' do.
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: tok })).status, 200);
    assert.equal((await fake.call("POST", "/__fake/reset-all", { email: LOADER, admin: true })).status, 200);
    assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: tok })).status, 401);
  });

  it("a token minted by another fake instance (another admin key) is refused", async () => {
    const other = await startFake({ configOver: { FAKE_BSC_ADMIN_KEY: "z".repeat(40) } });
    try {
      const foreign = await seller(other, "key-ns-w0");
      assert.equal((await ms(fake, "GET", `${V2}/my/slabs`, { token: foreign })).status, 401);
    } finally {
      await other.close();
    }
  });
});

describe("fake MySlabs: captures", () => {
  let fake;
  before(async () => {
    fake = await startFake();
  });
  after(() => fake.close());

  const store = (endpoint, status, shape) => fake.call("POST", "/__fake/write-captures", { email: LOADER, admin: true, body: { endpoint, status, shape } });

  it("each capture name accepts the fake's own synthesised answer and says ok", async () => {
    const answers = sampleAnswers();
    assert.deepEqual(Object.keys(answers).sort(), [...MYSLABS_CAPTURE_ENDPOINTS].sort());
    for (const endpoint of MYSLABS_CAPTURE_ENDPOINTS) {
      const a = answers[endpoint];
      const r = await store(endpoint, a.status, a.body === undefined ? {} : shapeOf(a.body));
      assert.equal(r.status, 200, endpoint);
      assert.equal(r.body.verdict, "ok", `${endpoint}: ${r.body.paths}`);
    }
    const list = await fake.call("GET", "/__fake/write-captures", { email: LOADER, admin: true });
    assert.equal(list.body.captures.filter((c) => c.endpoint.includes("myslabs/")).length, MYSLABS_CAPTURE_ENDPOINTS.length);
  });

  it("a sold-list capture with the buyer fields dropped (PII) still checks ok", async () => {
    const a = sampleAnswers()["GET myslabs/api/v2/my/slabs #sold"];
    const stripped = JSON.parse(JSON.stringify(a.body));
    for (const s of stripped) {
      delete s.payment.buyer;
      delete s.payment.buyer_email;
      delete s.payment.buyer_shipping_address;
    }
    const r = await store("GET myslabs/api/v2/my/slabs #sold", 200, shapeOf(stripped));
    assert.equal(r.body.verdict, "ok", String(r.body.paths));
    // ...and an empty sold page says nothing against the fake.
    assert.equal((await store("GET myslabs/api/v2/my/slabs #sold", 200, shapeOf([]))).body.verdict, "ok");
  });

  it("a capture whose shapes disagree is shape_drift; one that lacks a required path names it", async () => {
    const a = sampleAnswers()["POST myslabs/api/v2/slabs"];
    const shape = shapeOf(a.body);
    const wrong = { ...shape, price: ["string"] };
    const r = await store("POST myslabs/api/v2/slabs", 201, wrong);
    assert.equal(r.body.verdict, "shape_drift");
    assert.ok(r.body.paths.includes("price"));
    const { external_id: _x, ...without } = shape;
    assert.ok((await store("POST myslabs/api/v2/slabs", 201, without)).body.paths.includes("external_id"));
    // a different status class
    assert.ok((await store("POST myslabs/api/v2/slabs", 400, shape)).body.paths.includes("$status"));
    // the refused duplicate (U3) is filed under its own name and reports the status difference
    const dup = await store("POST myslabs/api/v2/slabs #duplicate", 400, shapeOf({ error: "x" }));
    assert.ok(dup.body.paths.includes("$status"));
  });

  it("a refused PUT has its own capture name; the fake's own refusal is a 400 and a differing real one is shape_drift, never a guess", async () => {
    const name = "PUT myslabs/api/v2/slabs/:slabId #refused";
    assert.ok(MYSLABS_CAPTURE_ENDPOINTS.includes(name));
    const mine = sampleAnswers()[name];
    assert.equal(mine.status, 400);
    assert.deepEqual(mine.body, { title: ["This field is required."] });
    const ok = await store(name, 400, shapeOf(mine.body));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.verdict, "ok");
    // A real refusal in another shape is reported, and the PUT validation does not change on it.
    const real = await store(name, 400, shapeOf({ detail: ["x"], card_type: ["x"] }));
    assert.equal(real.body.verdict, "shape_drift");
    assert.ok(real.body.paths.length > 0);
    // A real refusal in another shape does not change the PUT validation (NEO-763 changed it from the two raw-PUT captures, not from this).
  });

  it("an unknown MySlabs name is refused", async () => {
    assert.equal((await store("POST myslabs/api/v2/nope", 200, { "": ["object"] })).status, 400);
  });

  it("MySlabs captures are never on the required list, and survive a restart of the store", async () => {
    const health = await fake.call("GET", "/__fake/health");
    assert.ok(health.body.writeCaptures.missing.every((m) => !m.includes("myslabs/")));
    const restarted = await startFake({ store: fake.store });
    try {
      const list = await restarted.call("GET", "/__fake/write-captures", { email: LOADER, admin: true });
      assert.ok(list.body.captures.some((c) => c.endpoint === "POST myslabs/api/v2/slabs"));
    } finally {
      await restarted.close();
    }
  });
});

describe("fake MySlabs: sample answers match the spec's field names", () => {
  it("a created slab has every field of the webhook doc's slab object", () => {
    const a = sampleAnswers()["POST myslabs/api/v2/slabs"].body;
    for (const f of ["id", "title", "description", "status", "sold", "for_sale", "sold_date", "created_date", "updated_date", "year", "card_type", "slab_link", "lot_type", "allow_offer", "price", "shipping_cost", "view_count", "slab_image_1", "slab_image_1_thumbnail", "slab_image_2", "slab_image_2_thumbnail", "external_id", "publish_type", "category"]) {
      assert.ok(f in a, f);
    }
    // The API form has no payment key until the buyer pays; the webhook's slab object always has one.
    assert.ok(!("payment" in a));
  });
});
