// The market prices on the seller sheet (CONTRACT.md, "Seller sheet market
// prices", NEO-1098): `POST /__fake/sheet-prices` and the rows it changes.
// This fake deploys to every branch, so with nothing set a row must stay
// exactly as it was before the control existed.
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startFake, resultsBody, idToken, CALLER, STRANGER, RESULTS_PATH } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { requestKey } = require("../dist/src/requestKey.js");
const { synthSheet, MAX_SHEET_PRICES, MAX_SHEET_PRICE } = require("../dist/src/synth/sheet.js");

const NS = "slug-w0";
const BSC = `tok-${NS}`;
const FILTERS = { sport: ["baseball"], year: ["1996"], setName: ["1996-score"] };
const ROWS = [
  { id: "c1", cardNo: "1", players: "A" },
  { id: "c2", cardNo: "2", players: "B" },
  { id: "c3", cardNo: "3", players: "C" },
];
const MARKET = ["lastSoldPrice", "leastPriceForType"];

/** A row's market keys only, so an absent key and a set one both show. */
const market = (row) => Object.fromEntries(MARKET.filter((k) => k in row).map((k) => [k, row[k]]));

describe("default rows", () => {
  const listing = {
    cardId: "c1",
    condition: "near_mint",
    productId: "p1",
    availableQuantity: 2,
    price: 0.5,
    sellerSku: "1|1",
    sellerImgFront: "f.jpg",
    sellerImgBack: "b.jpg",
    updatedTimestamp: "2026-11-01T00:00:00.000000",
    card: null,
  };
  const state = (over = {}) => ({ sellerId: "seller-1", listings: new Map([["c1|near_mint", listing]]), ...over });

  it("are exactly the rows served before the control existed, key for key", () => {
    const expected = [
      '{"productId":"p1","productType":"raw","cardId":"c1","price":"0.50","condition":"near_mint","availableQuantity":2,"active":true,"sellerId":"seller-1","sellerSku":"1|1","sellerImgFront":"f.jpg","sellerImgBack":"b.jpg","updatedTimestamp":"2026-11-01T00:00:00.000000","card":{"id":"c1","cardNo":"1","players":"A"}}',
      '{"productId":"<minted>","productType":"raw","cardId":"c2","price":"0","condition":"near_mint","availableQuantity":0,"active":false,"sellerId":"seller-1","updatedTimestamp":"1970-01-01T00:00:00.000000","card":{"id":"c2","cardNo":"2","players":"B"}}',
    ];
    for (const s of [state(), state({ sheetPrices: new Map() })]) {
      const rows = synthSheet(ROWS.slice(0, 2), s, "near_mint", 0);
      rows[1].productId = "<minted>";
      assert.deepEqual(rows.map((r) => JSON.stringify(r)), expected);
    }
  });
});

describe("POST /__fake/sheet-prices", () => {
  let fake;
  before(async () => (fake = null));
  beforeEach(async () => {
    if (fake) await fake.close();
    fake = await startFake();
    fake.catalogue.primeForTests([
      {
        key: requestKey({ method: "POST", path: RESULTS_PATH, body: resultsBody(FILTERS) }),
        allowlistVersion: 1,
        endpoint: "results",
        request: { method: "POST", path: RESULTS_PATH, query: [], body: resultsBody(FILTERS) },
        response: { status: 200, body: ROWS },
        recordedAt: new Date().toISOString(),
      },
    ]);
  });
  after(() => fake.close());

  const set = (prices, ns = NS) => fake.call("POST", "/__fake/sheet-prices", { body: { ns, prices } });
  const sheet = async (condition, bsc = BSC) => {
    const r = await fake.call("POST", "/api/seller/bulk-upload/results", {
      bsc,
      body: { condition, currentListings: true, productType: "raw", page: 0, size: 5000, sort: "default", filters: FILTERS },
    });
    assert.equal(r.status, 200);
    return r.body.results;
  };
  const marketOf = async (condition, bsc) => (await sheet(condition, bsc)).map(market);

  it("puts no market key on any row until a test sets one", async () => {
    assert.deepEqual(await marketOf("near_mint"), [{}, {}, {}]);
  });

  it("puts numbers on the named cards only, and only the keys that were set", async () => {
    const r = await set([
      { cardId: "c1", lastSoldPrice: 13.5, leastPriceForType: 0.25 },
      { cardId: "c2", lastSoldPrice: 0.46 },
    ]);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, prices: 2 });
    const rows = await sheet("near_mint");
    assert.deepEqual(rows.map(market), [{ lastSoldPrice: 13.5, leastPriceForType: 0.25 }, { lastSoldPrice: 0.46 }, {}]);
    assert.equal(rows[0].price, "0", "the seller's own price is untouched");
  });

  it("carries them on a listed row as on a blank one", async () => {
    await set([{ cardId: "c1", leastPriceForType: 0.25 }]);
    const sellerId = (await fake.call("GET", "/api/marketplace/user/profile", { bsc: BSC })).body.sellerProfile.sellerId;
    const put = await fake.call("PUT", "/api/seller/bulk-upload", {
      bsc: BSC,
      body: { sellerId, listings: [{ cardId: "c1", condition: "near_mint", availableQuantity: 1, price: 2 }] },
    });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.listings.map(market), [{}]);
    const [listed] = await sheet("near_mint");
    assert.equal(listed.price, "2.00");
    assert.deepEqual(market(listed), { leastPriceForType: 0.25 });
  });

  it("applies an entry with no condition to every condition; a condition's own entry replaces it whole", async () => {
    await set([
      { cardId: "c1", lastSoldPrice: 1, leastPriceForType: 2 },
      { cardId: "c1", condition: "excellent", lastSoldPrice: 0.5 },
      { cardId: "c2", condition: "excellent", leastPriceForType: 3 },
    ]);
    assert.deepEqual(await marketOf("near_mint"), [{ lastSoldPrice: 1, leastPriceForType: 2 }, {}, {}]);
    assert.deepEqual(await marketOf("excellent"), [{ lastSoldPrice: 0.5 }, { leastPriceForType: 3 }, {}]);
  });

  it("leaves them off an \"all\" or \"\" read, whose rows are templates for no one condition", async () => {
    await set([{ cardId: "c1", lastSoldPrice: 1 }]);
    for (const condition of ["all", "ALL", ""]) assert.deepEqual(await marketOf(condition), [{}, {}, {}], condition);
  });

  it("rounds to cents and accepts 0 and the ceiling", async () => {
    await set([{ cardId: "c1", lastSoldPrice: 0, leastPriceForType: MAX_SHEET_PRICE }, { cardId: "c2", lastSoldPrice: 0.456 }]);
    assert.deepEqual(await marketOf("near_mint"), [{ lastSoldPrice: 0, leastPriceForType: MAX_SHEET_PRICE }, { lastSoldPrice: 0.46 }, {}]);
  });

  it("replaces the namespace's set, so a repeat is the same and [] clears it", async () => {
    await set([{ cardId: "c1", lastSoldPrice: 1 }]);
    await set([{ cardId: "c2", lastSoldPrice: 2 }]);
    await set([{ cardId: "c2", lastSoldPrice: 2 }]);
    assert.deepEqual(await marketOf("near_mint"), [{}, { lastSoldPrice: 2 }, {}]);
    assert.deepEqual((await set([])).body, { ok: true, prices: 0 });
    assert.deepEqual(await marketOf("near_mint"), [{}, {}, {}]);
  });

  it("is per namespace, and a reset of the namespace or its prefix clears it", async () => {
    const other = "other-w1";
    await set([{ cardId: "c1", lastSoldPrice: 1 }]);
    await set([{ cardId: "c1", lastSoldPrice: 9 }], other);
    assert.deepEqual((await marketOf("near_mint"))[0], { lastSoldPrice: 1 });
    assert.deepEqual((await marketOf("near_mint", `tok-${other}`))[0], { lastSoldPrice: 9 });

    await fake.call("POST", "/__fake/reset", { body: { ns: NS } });
    assert.deepEqual((await marketOf("near_mint"))[0], {});
    assert.deepEqual((await marketOf("near_mint", `tok-${other}`))[0], { lastSoldPrice: 9 }, "the other run keeps its own");

    await fake.call("POST", "/__fake/reset", { body: { prefix: "other-" } });
    assert.deepEqual((await marketOf("near_mint", `tok-${other}`))[0], {});
  });

  it("refuses a bad body with nothing applied", async () => {
    await set([{ cardId: "c1", lastSoldPrice: 1 }]);
    const good = { cardId: "c2", lastSoldPrice: 2 };
    for (const [prices, error] of [
      [undefined, "prices must be an array"],
      [{}, "prices must be an array"],
      [[good, null], "prices[1]: not an object"],
      [[good, { lastSoldPrice: 1 }], "prices[1]: cardId"],
      [[good, { cardId: "a|b", lastSoldPrice: 1 }], "prices[1]: cardId"],
      [[good, { cardId: "c3" }], "prices[1]: needs lastSoldPrice or leastPriceForType"],
      [[good, { cardId: "c3", condition: "", lastSoldPrice: 1 }], "prices[1]: condition"],
      [[good, { cardId: "c3", condition: "all", lastSoldPrice: 1 }], "prices[1]: condition"],
      [[good, { cardId: "c3", condition: 1, lastSoldPrice: 1 }], "prices[1]: condition"],
      [[good, { cardId: "c3", condition: "x".repeat(33), lastSoldPrice: 1 }], "prices[1]: condition"],
      [[good, { cardId: "c3", lastSoldPrice: "1.00" }], "prices[1]: lastSoldPrice"],
      [[good, { cardId: "c3", lastSoldPrice: -0.01 }], "prices[1]: lastSoldPrice"],
      [[good, { cardId: "c3", leastPriceForType: MAX_SHEET_PRICE + 1 }], "prices[1]: leastPriceForType"],
      [[good, { cardId: "c3", lastSoldPrice: 1, leastPriceForType: null }], "prices[1]: leastPriceForType"],
      [[good, { cardId: "c2", lastSoldPrice: 3 }], "prices[1]: repeats a cardId and condition"],
      [Array.from({ length: MAX_SHEET_PRICES + 1 }, (_, i) => ({ cardId: `n${i}`, lastSoldPrice: 1 })), `at most ${MAX_SHEET_PRICES} prices`],
    ]) {
      const r = await set(prices);
      assert.equal(r.status, 400, error);
      assert.deepEqual(r.body, { error }, JSON.stringify(prices)?.slice(0, 200));
    }
    assert.equal((await set([good], "Bad NS")).status, 400);
    assert.deepEqual(await marketOf("near_mint"), [{ lastSoldPrice: 1 }, {}, {}]);
  });

  it("takes a 64-character cardId with a 32-character condition, and refuses a 65-character cardId", async () => {
    const condition = "x".repeat(32);
    assert.deepEqual((await set([{ cardId: "a".repeat(64), condition, lastSoldPrice: 1 }])).body, { ok: true, prices: 1 });
    const r = await set([{ cardId: "a".repeat(65), condition, lastSoldPrice: 1 }]);
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: "prices[0]: cardId" });
  });

  it("takes the most entries one call allows", async () => {
    const prices = Array.from({ length: MAX_SHEET_PRICES }, (_, i) => ({ cardId: `${"a".repeat(24)}${i}`, condition: "near_mint", lastSoldPrice: 1234.56, leastPriceForType: 1234.56 }));
    assert.deepEqual((await set(prices)).body, { ok: true, prices: MAX_SHEET_PRICES });
  });

  it("needs the caller key and an allowed identity, like the other run-scoped controls", async () => {
    const body = { ns: NS, prices: [{ cardId: "c1", lastSoldPrice: 1 }] };
    const post = (headers) => fetch(`${fake.base}/__fake/sheet-prices`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const { "x-nb-fake-bsc-key": key, ...noKey } = fake.headers(CALLER);
    assert.ok(key);
    for (const headers of [noKey, { ...fake.headers(CALLER), "x-nb-fake-id-token": idToken(STRANGER) }]) {
      const r = await post(headers);
      assert.ok(r.status === 401 || r.status === 403, String(r.status));
    }
    assert.equal((await post(fake.headers(CALLER))).status, 200, "no admin key needed");
  });
});
