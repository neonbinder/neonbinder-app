// `recorder ebay-notice check|setup` (NEO-1118) against a stub eBay: every
// request goes to a stub fetch. Nothing here reaches eBay.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { api, CERT, REFRESH } from "./ebay-stubs.mjs";

const require = createRequire(import.meta.url);
const { ebayNotice, parseArgs } = require("../dist/recorder/cli.js");
const { runNoticeCheck, runNoticeSetup, endpointPath, endpointProblem, verificationTokenProblem, PROBE_DESTINATION_ID, VERIFICATION_TOKEN_VAR } = require("../dist/recorder/ebay-notice.js");
const { EBAY_ORDER_NOTICE_CAPTURES } = require("../dist/src/ebay/captures.js");
const { GUARDED_SIGNALS } = require("../dist/recorder/ebay-capture.js");

const BASE = "/commerce/notification/v1";
const HOST = "private-deployment.example.com";
const ENDPOINT = `https://${HOST}/webhooks/ebay/order-confirmation`;
const EMAIL = "alerts@private.example.com";
const TOKEN = "verification-token-value-never-printed_123456";
const USER_ID = "SECRETUSERID";
const PRIVATE = [REFRESH, CERT, "v^1.1#ACCESS", HOST, EMAIL, TOKEN, USER_ID];

const assertPrivate = (text) => {
  for (const v of PRIVATE) assert.ok(!text.includes(v), `printed a private value: ${v.slice(0, 12)}`);
};

function sink() {
  const stored = [];
  return { stored, uploadCapture: async (c) => (stored.push(c), { verdict: "ok", paths: [] }) };
}

const errors = (status, errorId) => () => ({ status, body: { errors: [{ errorId, message: `about ${USER_ID}` }] } });
const probeSub = (id = "sub-probe", destinationId = PROBE_DESTINATION_ID) => ({ subscriptionId: id, topicId: "ORDER_CONFIRMATION", destinationId, status: "DISABLED", payload: { schemaVersion: "1.0" } });
/** A subscription of the seller's own that the probe must leave alone. */
const otherSub = () => ({ ...probeSub("real", "dest-secret-1"), topicId: "SOME_OTHER_TOPIC" });
const SUB_URL = "https://api.ebay.com/commerce/notification/v1/subscription";

/** eBay as the check sees it; `subs` is the seller's live subscription list. */
function checkRoutes(subs = [], over = {}) {
  return {
    [`GET ${BASE}/topic/ORDER_CONFIRMATION`]: () => ({
      status: 200,
      body: { topicId: "ORDER_CONFIRMATION", status: "ENABLED", scope: "USER", context: "ORDER", authorizationScopes: ["https://api.ebay.com/oauth/api_scope/commerce.notification.subscription"], supportedPayloads: [{ schemaVersion: "1.0", deprecated: false }] },
    }),
    [`GET ${BASE}/config`]: () => ({ status: 200, body: { alertEmail: EMAIL } }),
    [`GET ${BASE}/destination`]: () => ({
      status: 200,
      body: { total: 1, destinations: [{ destinationId: "dest-secret-1", name: USER_ID, status: "ENABLED", deliveryConfig: { endpoint: `https://${HOST}/webhooks/ebay/account-deletion`, verificationToken: TOKEN } }] },
    }),
    [`GET ${BASE}/subscription`]: () => ({ status: 200, body: { total: subs.length, subscriptions: [...subs] } }),
    [`DELETE ${BASE}/subscription/*`]: ({ path }) => {
      const i = subs.findIndex((s) => path.endsWith(`/${s.subscriptionId}`));
      if (i === -1) return { status: 404, body: { errors: [{ errorId: 195013 }] } };
      subs.splice(i, 1);
      return { status: 204 };
    },
    ...over,
  };
}

async function check(routes, { probe = false, exit } = {}) {
  const { api: a, stub } = api("production", routes);
  const lines = [];
  const s = sink();
  const out = await runNoticeCheck({ api: a, sink: s, probe, report: (l) => lines.push(l), ...(exit ? { exit } : {}) });
  return { out, stub, s, text: lines.join("\n") };
}

const writes = (stub) => stub.calls.filter((c) => c.method !== "GET" && c.path.startsWith(BASE)).map((c) => `${c.method} ${c.path}`);

describe("ebay-notice check: reads", () => {
  it("refreshes with no scope, reads with the right token, writes nothing and prints no private value", async () => {
    const { out, stub, s, text } = await check(checkRoutes([probeSub("real", "dest-secret-1")]));
    assert.equal(out.ok, true);
    const grants = stub.calls.filter((c) => c.path === "/identity/v1/oauth2/token").map((c) => Object.fromEntries(new URLSearchParams(c.body)));
    assert.equal(grants[0].grant_type, "refresh_token");
    assert.ok(!("scope" in grants[0]), "the refresh grant sends no scope");
    assert.equal(grants[1].grant_type, "client_credentials");
    assert.deepEqual(writes(stub), []);
    assert.match(text, /status ENABLED, scope USER, context ORDER/);
    assert.match(text, /authorization scopes: https:\/\/api\.ebay\.com\/oauth\/api_scope\/commerce\.notification\.subscription/);
    assert.match(text, /schema versions: 1\.0/);
    assert.match(text, /count: 1\n {2}status ENABLED, endpoint path \/webhooks\/ebay\/account-deletion/);
    assert.match(text, /topic ORDER_CONFIRMATION, status DISABLED, schema version 1\.0/);
    assertPrivate(text);
    assert.ok(!text.includes("dest-secret-1"), "destination ids are not printed by check");
    assert.deepEqual(s.stored.map((c) => c.endpoint).sort(), ["GET ebay/api/commerce/notification/v1/subscription", "GET ebay/api/commerce/notification/v1/topic/:topicId"]);
    assert.equal(out.stored, 2);
  });

  it("carries on past a missing config and a 403 on subscriptions, and says what they mean", async () => {
    const { out, text, s } = await check(checkRoutes([], { [`GET ${BASE}/config`]: errors(404, 195003), [`GET ${BASE}/subscription`]: errors(403, 1100) }));
    assert.equal(out.ok, true);
    assert.match(text, /no notification config yet/);
    assert.match(text, /HTTP 403, errorIds 1100\n {2}means: this user token may not read subscriptions/);
    assert.equal(s.stored.length, 1, "a refused read is not stored");
    assertPrivate(text);
  });

  it("stops on the first 401 with nothing stored", async () => {
    const { out, stub, s, text } = await check(checkRoutes([], { [`GET ${BASE}/config`]: errors(401, 1001) }), { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /stopped: .*unauthorized, HTTP 401, errorIds 1001/);
    assert.ok(!stub.calls.some((c) => c.path === `${BASE}/destination`));
    assert.deepEqual(s.stored, []);
  });

  it("names a refused refresh grant's OAuth error and sends nothing else", async () => {
    const { out, stub, text } = await check({ "POST /identity/v1/oauth2/token": () => ({ status: 400, body: { error: "invalid_grant", error_description: USER_ID } }) });
    assert.equal(out.ok, false);
    assert.match(text, /token_refused, HTTP 400.*\n {2}OAuth error: invalid_grant/);
    assert.equal(stub.calls.length, 1);
    assertPrivate(text);
  });
});

describe("ebay-notice check: what is shown and what is carried past", () => {
  it('shows "(not shown)" for an email in a named field or an endpoint that is no URL', async () => {
    const { text } = await check(
      checkRoutes([{ ...probeSub("real", "dest-secret-1"), payload: { schemaVersion: EMAIL } }], {
        [`GET ${BASE}/topic/ORDER_CONFIRMATION`]: () => ({ status: 200, body: { status: "ENABLED", scope: "USER", context: EMAIL } }),
        [`GET ${BASE}/destination`]: () => ({ status: 200, body: { destinations: [{ status: EMAIL, deliveryConfig: { endpoint: `${HOST}/webhooks` } }] } }),
      }),
    );
    assert.match(text, /context \(not shown\)/);
    assert.match(text, /status \(not shown\), endpoint path \(not shown\)/);
    assert.match(text, /status DISABLED, schema version \(not shown\)/);
    assertPrivate(text);
  });

  for (const [path, meaning] of [
    ["topic/ORDER_CONFIRMATION", /did not describe the topic/],
    ["config", /means: unexpected answer/],
    ["destination", /destinations could not be read/],
    ["subscription", /subscriptions could not be read/],
  ]) {
    it(`carries on past a 400 reading ${path}`, async () => {
      const { out, stub, text } = await check(checkRoutes([], { [`GET ${BASE}/${path}`]: errors(400, 195000) }));
      assert.equal(out.ok, true);
      assert.match(text, meaning);
      assert.equal(stub.calls.filter((c) => c.method === "GET" && c.path.startsWith(BASE)).length, 4);
    });
  }

  it("says there are more when a list has a next page", async () => {
    const more = () => ({ status: 200, body: { destinations: [], subscriptions: [], next: "/next" } });
    const { text } = await check(checkRoutes([], { [`GET ${BASE}/destination`]: more, [`GET ${BASE}/subscription`]: more }));
    assert.equal(text.match(/count: 0 \(first page; there are more\)/g)?.length, 2);
  });

  it("fails when the shapes cannot be stored", async () => {
    const { api: a } = api("production", checkRoutes());
    const lines = [];
    const broken = { uploadCapture: async () => { throw new Error("fake is down"); } };
    const out = await runNoticeCheck({ api: a, sink: broken, probe: false, report: (l) => lines.push(l) });
    assert.equal(out.ok, false);
    assert.match(lines.join("\n"), /the shapes could not be stored/);
  });
});

describe("ebay-notice check --probe-subscribe", () => {
  const post = (answer) => ({ [`POST ${BASE}/subscription`]: answer });

  it("sends one DISABLED subscription to a made-up destination", async () => {
    const { stub } = await check(checkRoutes([], post(errors(400, 195007))), { probe: true });
    const sent = stub.calls.find((c) => c.method === "POST" && c.path === `${BASE}/subscription`);
    assert.deepEqual(JSON.parse(sent.body), { topicId: "ORDER_CONFIRMATION", destinationId: PROBE_DESTINATION_ID, status: "DISABLED", payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: "1.0" } });
  });

  for (const [status, errorId, meaning] of [
    [403, 195011, /not authorized: the seller's consent needs a notification subscription scope/],
    [400, 195007, /scopes consented today are enough/],
  ]) {
    it(`reads ${status}/${errorId}, stores the refusal and deletes nothing`, async () => {
      const { out, stub, s, text } = await check(checkRoutes([], post(errors(status, errorId))), { probe: true });
      assert.equal(out.ok, true);
      assert.match(text, meaning);
      assert.deepEqual(writes(stub), [`POST ${BASE}/subscription`]);
      assert.equal(s.stored.at(-1).endpoint, "POST ebay/api/commerce/notification/v1/subscription #refused");
      assertPrivate(text);
    });
  }

  const created = (subs, location = true) =>
    post(() => {
      subs.push(probeSub());
      return { status: 201, ...(location ? { location: "https://api.ebay.com/commerce/notification/v1/subscription/sub-probe" } : {}) };
    });

  for (const location of [true, false]) {
    it(`deletes what a 201 made at once (${location ? "from Location" : "found in the list"}) and says so`, async () => {
      const subs = [otherSub()];
      const { out, stub, s, text } = await check(checkRoutes(subs, created(subs, location)), { probe: true });
      assert.equal(out.ok, true);
      assert.match(text, /eBay CREATED a subscription/);
      assert.match(text, /deleted 1 probe subscription\(s\)/);
      assert.deepEqual(writes(stub), [`POST ${BASE}/subscription`, `DELETE ${BASE}/subscription/sub-probe`]);
      assert.deepEqual(subs.map((x) => x.subscriptionId), ["real"], "only the probe's own is touched");
      const names = s.stored.map((c) => c.endpoint);
      assert.ok(names.includes("DELETE ebay/api/commerce/notification/v1/subscription/:subscriptionId"));
      assert.ok(names.every((n) => EBAY_ORDER_NOTICE_CAPTURES.includes(n)));
    });
  }

  it("says NOT deleted, and fails, when the delete keeps failing", async () => {
    const subs = [];
    const { out, stub, text } = await check(checkRoutes(subs, { ...created(subs), [`DELETE ${BASE}/subscription/*`]: errors(400, 195000) }), { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /NOT deleted/);
    assert.equal(writes(stub).filter((w) => w.startsWith("DELETE")).length, 4, "the direct try and three rounds");
  });

  it("does not call a 201 deleted when nothing was deleted", async () => {
    const { out, text } = await check(checkRoutes([], post(() => ({ status: 201 }))), { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /NOT deleted/);
  });

  it("looks for a subscription after no answer or a 500, and removes it", async () => {
    for (const answer of [() => new Error("socket"), errors(500, 195000)]) {
      const subs = [];
      const routes = checkRoutes(subs, post((req) => (subs.push(probeSub()), answer(req))));
      const { out, text } = await check(routes, { probe: true });
      assert.equal(out.ok, true);
      assert.match(text, /deleted 1 probe subscription/);
      assert.equal(subs.length, 0);
    }
  });

  it("on 409 removes an earlier probe's leftover, and never a real subscription", async () => {
    for (const [sub, left] of [[probeSub(), 0], [otherSub(), 1]]) {
      const subs = [sub];
      const { out, text } = await check(checkRoutes(subs, post(errors(409, 195012))), { probe: true });
      assert.equal(out.ok, true);
      assert.match(text, /already exists on this seller/);
      assert.equal(subs.length, left);
    }
  });

  it("sends no POST while the order topic has a subscription to another destination", async () => {
    const subs = [probeSub("real", "dest-secret-1")];
    const { out, stub, s, text } = await check(checkRoutes(subs, created(subs)), { probe: true });
    assert.equal(out.ok, true);
    assert.match(text, /probe not sent: this seller already has an ORDER_CONFIRMATION subscription to another destination/);
    assert.deepEqual(writes(stub), []);
    assert.equal(subs.length, 1);
    assert.ok(s.stored.every((c) => !c.endpoint.startsWith("POST ")));
    assertPrivate(text);
  });

  it("sends no POST when the list before it has more pages", async () => {
    const more = () => ({ status: 200, body: { subscriptions: [], next: "/next" } });
    const { out, stub, text } = await check(checkRoutes([], { [`GET ${BASE}/subscription`]: more, ...post(errors(400, 195007)) }), { probe: true });
    assert.equal(out.ok, true);
    assert.match(text, /probe not sent: the subscription list has more pages/);
    assert.deepEqual(writes(stub), []);
  });

  it("deletes nothing when a 2xx names a subscription that was there before", async () => {
    const subs = [otherSub()];
    const { out, stub, text } = await check(checkRoutes(subs, post(() => ({ status: 201, location: `${SUB_URL}/real` }))), { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /there before the probe: it is not deleted by that id/);
    assert.match(text, /NOT deleted/);
    assert.deepEqual(writes(stub), [`POST ${BASE}/subscription`]);
    assert.equal(subs.length, 1);
  });

  for (const [errorId, meaning] of [
    [195015, /scopes consented today are enough/],
    [999, /not one of the expected answers/],
  ]) {
    it(`reads a 400/${errorId} refusal`, async () => {
      const { text } = await check(checkRoutes([], post(errors(400, errorId))), { probe: true });
      assert.match(text, meaning);
    });
  }

  /** The list reads fine until the POST, then answers `after`. */
  const listFailsAfterPost = (answer, after, extra = {}) => {
    let posted = false;
    return checkRoutes([], {
      ...post(() => ((posted = true), answer())),
      [`GET ${BASE}/subscription`]: () => (posted ? after() : { status: 200, body: { subscriptions: [] } }),
      ...extra,
    });
  };
  const readsAfterPost = (stub) => {
    const at = stub.calls.findIndex((c) => c.method === "POST" && c.path === `${BASE}/subscription`);
    return stub.calls.slice(at + 1).filter((c) => c.method === "GET" && c.path === `${BASE}/subscription`).length;
  };

  for (const [how, after] of [["answers 400", errors(400, 195000)], ["gets no answer", () => new Error("socket")]]) {
    it(`says NOT deleted after three tries when a 500 POST is followed by a list that ${how}`, async () => {
      const { out, stub, text } = await check(listFailsAfterPost(errors(500, 195000), after), { probe: true });
      assert.equal(out.ok, false);
      assert.match(text, /NOT deleted/);
      assert.equal(readsAfterPost(stub), 3);
    });
  }

  it("counts a 204 delete of the created id as deleted even when the list cannot be read", async () => {
    const routes = listFailsAfterPost(
      () => ({ status: 201, location: "https://api.ebay.com/commerce/notification/v1/subscription/sub-probe" }),
      errors(400, 195000),
      { [`DELETE ${BASE}/subscription/*`]: () => ({ status: 204 }) },
    );
    const { out, text } = await check(routes, { probe: true });
    assert.equal(out.ok, true);
    assert.match(text, /deleted 1 probe subscription/);
  });

  /** The list is refused until the POST; then `subs` reads as usual. */
  const unreadableBefore = (subs, answer) => {
    let posted = false;
    return checkRoutes(subs, {
      ...post(() => ((posted = true), answer())),
      [`GET ${BASE}/subscription`]: () => (posted ? { status: 200, body: { subscriptions: [...subs] } } : { status: 403, body: { errors: [{ errorId: 1100 }] } }),
    });
  };

  it("after an unreadable list, never deletes by the id a 2xx names", async () => {
    const subs = [otherSub()];
    const { out, stub, text } = await check(unreadableBefore(subs, () => ({ status: 201, location: `${SUB_URL}/real` })), { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /NOT deleted/);
    assert.deepEqual(writes(stub), [`POST ${BASE}/subscription`]);
    assert.equal(subs.length, 1);
  });

  it("a 200 list with no JSON object is unreadable, not empty: no delete by the id a 2xx names", async () => {
    const routes = checkRoutes([], { [`GET ${BASE}/subscription`]: () => ({ status: 200 }), [`POST ${BASE}/subscription`]: () => ({ status: 201, location: `${SUB_URL}/real` }) });
    const { out, stub, text } = await check(routes, { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /NOT deleted/);
    assert.ok(!stub.calls.some((c) => c.method === "DELETE"));
  });

  it("after an unreadable list, deletes what the list read afterwards shows at the probe's destination", async () => {
    const subs = [otherSub()];
    const answer = () => (subs.push(probeSub()), { status: 201, location: `${SUB_URL}/real` });
    const { out, stub, text } = await check(unreadableBefore(subs, answer), { probe: true });
    assert.equal(out.ok, true);
    assert.match(text, /deleted 1 probe subscription/);
    assert.deepEqual(writes(stub), [`POST ${BASE}/subscription`, `DELETE ${BASE}/subscription/sub-probe`]);
  });

  it("says NOT deleted, and deletes nothing, when neither list can be read", async () => {
    const routes = checkRoutes([], {
      [`GET ${BASE}/subscription`]: errors(400, 195000),
      ...post(() => ({ status: 201, location: `${SUB_URL}/sub-probe` })),
    });
    const { out, stub, text } = await check(routes, { probe: true });
    assert.equal(out.ok, false);
    assert.match(text, /NOT deleted/);
    assert.deepEqual(writes(stub), [`POST ${BASE}/subscription`]);
  });

  it("is not satisfied by a list with more pages, even after deleting what it shows", async () => {
    for (const leftover of [false, true]) {
      const subs = [];
      let posted = false;
      const routes = checkRoutes(subs, {
        ...post(() => {
          posted = true;
          if (leftover) subs.push(probeSub());
          return { status: 201, location: `${SUB_URL}/sub-probe` };
        }),
        [`GET ${BASE}/subscription`]: () => ({ status: 200, body: { subscriptions: [...subs], ...(posted ? { next: "/next" } : {}) } }),
        [`DELETE ${BASE}/subscription/*`]: () => (subs.splice(0), { status: 204 }),
      });
      const { out, text } = await check(routes, { probe: true });
      assert.equal(out.ok, false, `leftover ${leftover}`);
      assert.match(text, /more pages: it does not show/);
      assert.match(text, /NOT deleted/);
      assert.equal(subs.length, 0);
    }
  });

  for (const dots of [".", ".."]) {
    it(`never puts "${dots}" into a delete path, from Location or from the list`, async () => {
      const subs = [];
      const answer = () => (subs.push(probeSub(dots)), { status: 201, location: `${SUB_URL}/${dots}` });
      const { out, stub, text } = await check(checkRoutes(subs, post(answer)), { probe: true });
      assert.equal(out.ok, false);
      assert.match(text, /NOT deleted/);
      assert.ok(!stub.calls.some((c) => c.method === "DELETE"));
    });
  }

  it("probes with the first well-formed schema version that is not deprecated", async () => {
    const topic = () => ({ status: 200, body: { supportedPayloads: [{ schemaVersion: "1.0", deprecated: true }, { schemaVersion: "bad" }, { schemaVersion: "2.0" }] } });
    const { stub } = await check(checkRoutes([], { [`GET ${BASE}/topic/ORDER_CONFIRMATION`]: topic, ...post(errors(400, 195007)) }), { probe: true });
    const sent = stub.calls.find((c) => c.method === "POST" && c.path === `${BASE}/subscription`);
    assert.equal(JSON.parse(sent.body).payload.schemaVersion, "2.0");
  });

  it("holds the first stop signal until the delete is done; a second stops at once", async () => {
    const before = GUARDED_SIGNALS.map((s) => process.listenerCount(s));
    const subs = [];
    const exits = [];
    const routes = checkRoutes(subs, post(() => {
      subs.push(probeSub());
      process.emit("SIGINT", "SIGINT");
      return { status: 201 };
    }));
    const first = await check(routes, { probe: true, exit: (c) => exits.push(c) });
    assert.equal(first.out.ok, true);
    assert.match(first.text, /interrupt ignored/);
    assert.equal(subs.length, 0);
    assert.deepEqual(exits, []);
    const twice = checkRoutes([], post(() => {
      process.emit("SIGINT", "SIGINT");
      process.emit("SIGINT", "SIGINT");
      return { status: 400, body: { errors: [{ errorId: 195007 }] } };
    }));
    await check(twice, { probe: true, exit: (c) => exits.push(c) });
    assert.deepEqual(exits, [130]);
    assert.deepEqual(GUARDED_SIGNALS.map((s) => process.listenerCount(s)), before);
  });
});

// ── setup ──────────────────────────────────────────────────────────────────

function setupRoutes({ config = true, destinations = [] } = {}, over = {}) {
  return {
    [`GET ${BASE}/config`]: () => (config ? { status: 200, body: { alertEmail: "someone@private.example.com" } } : { status: 404, body: { errors: [{ errorId: 195003 }] } }),
    [`PUT ${BASE}/config`]: () => ({ status: 204 }),
    [`GET ${BASE}/destination`]: () => ({ status: 200, body: { total: destinations.length, destinations: [...destinations] } }),
    [`POST ${BASE}/destination`]: () => ({ status: 201, location: "https://api.ebay.com/commerce/notification/v1/destination/dest-new-1" }),
    ...over,
  };
}

async function setup(routes, endpoint = ENDPOINT) {
  const { api: a, stub } = api("production", routes);
  const lines = [];
  const out = await runNoticeSetup({ api: a, endpoint, alertEmail: EMAIL, verificationToken: TOKEN, report: (l) => lines.push(l) });
  return { out, stub, text: lines.join("\n") };
}

describe("ebay-notice setup", () => {
  it("creates the config when there is none, then the destination, and prints its id", async () => {
    const { out, stub, text } = await setup(setupRoutes({ config: false }));
    assert.deepEqual(out, { ok: true, destinationId: "dest-new-1" });
    assert.match(text, /destination id: dest-new-1/);
    assert.deepEqual(writes(stub), [`PUT ${BASE}/config`, `POST ${BASE}/destination`]);
    const body = (m) => JSON.parse(stub.calls.find((c) => c.method === m && c.path.startsWith(BASE)).body);
    assert.deepEqual(body("PUT"), { alertEmail: EMAIL });
    assert.deepEqual(body("POST"), { name: "neonbinder-order-notices", status: "ENABLED", deliveryConfig: { endpoint: ENDPOINT, verificationToken: TOKEN } });
    assertPrivate(text);
    assert.ok(!stub.calls.some((c) => c.body.includes("refresh_token")), "setup needs no user token");
  });

  it("leaves an existing config and never updates or deletes another destination", async () => {
    const other = { destinationId: "dest-old", status: "ENABLED", deliveryConfig: { endpoint: `https://${HOST}/webhooks/ebay/account-deletion`, verificationToken: TOKEN } };
    const { out, stub, text } = await setup(setupRoutes({ destinations: [other] }));
    assert.equal(out.ok, true);
    assert.deepEqual(writes(stub), [`POST ${BASE}/destination`]);
    assertPrivate(text);
  });

  it("run again creates nothing and prints the id of the destination it holds", async () => {
    const mine = { destinationId: "dest-new-1", status: "ENABLED", deliveryConfig: { endpoint: ENDPOINT, verificationToken: TOKEN } };
    const { out, stub, text } = await setup(setupRoutes({ destinations: [mine] }));
    assert.deepEqual(out, { ok: true, destinationId: "dest-new-1" });
    assert.deepEqual(writes(stub), []);
    assert.match(text, /already exists/);
    assertPrivate(text);
  });

  it("writes no destination when the config or the list cannot be read", async () => {
    for (const over of [{ [`GET ${BASE}/config`]: errors(400, 195000) }, { [`GET ${BASE}/destination`]: errors(400, 195000) }, { [`GET ${BASE}/destination`]: errors(500, 195000) }]) {
      const { out, stub } = await setup(setupRoutes({}, over));
      assert.equal(out.ok, false);
      assert.deepEqual(writes(stub), []);
    }
  });

  it("reports a refused create, and an unanswered one as safe to run again", async () => {
    const refused = await setup(setupRoutes({}, { [`POST ${BASE}/destination`]: errors(400, 195020) }));
    assert.equal(refused.out.ok, false);
    assert.match(refused.text, /HTTP 400, errorIds 195020\neBay refused the destination/);
    assertPrivate(refused.text);
    const lost = await setup(setupRoutes({}, { [`POST ${BASE}/destination`]: () => new Error("socket") }));
    assert.equal(lost.out.ok, false);
    assert.match(lost.text, /may have been created: run setup again/);
  });

  it("sends nothing after a refused config", async () => {
    const { out, stub } = await setup(setupRoutes({ config: false }, { [`PUT ${BASE}/config`]: errors(400, 195000) }));
    assert.equal(out.ok, false);
    assert.deepEqual(writes(stub), [`PUT ${BASE}/config`]);
    assert.ok(!stub.calls.some((c) => c.path === `${BASE}/destination`));
  });

  it("reads the new id from the list when a 201 has no Location", async () => {
    const destinations = [];
    const routes = setupRoutes({}, {
      [`GET ${BASE}/destination`]: () => ({ status: 200, body: { destinations: [...destinations] } }),
      [`POST ${BASE}/destination`]: () => (destinations.push({ destinationId: "dest-listed", status: "ENABLED", deliveryConfig: { endpoint: ENDPOINT } }), { status: 201 }),
    });
    const { out } = await setup(routes);
    assert.deepEqual(out, { ok: true, destinationId: "dest-listed" });
  });

  it("fails without a second create when the new id is in neither Location nor the list", async () => {
    const { out, stub, text } = await setup(setupRoutes({}, { [`POST ${BASE}/destination`]: () => ({ status: 201 }) }));
    assert.equal(out.ok, false);
    assert.match(text, /run setup again/);
    assert.deepEqual(writes(stub), [`POST ${BASE}/destination`]);
  });

  it("names a 409 as a conflict", async () => {
    const { out, text } = await setup(setupRoutes({}, { [`POST ${BASE}/destination`]: errors(409, 195021) }));
    assert.equal(out.ok, false);
    assert.match(text, /conflicts with a destination it holds/);
  });

  it("fails on an existing destination whose id is malformed", async () => {
    const mine = { destinationId: "a b", status: "ENABLED", deliveryConfig: { endpoint: ENDPOINT } };
    const { out, stub, text } = await setup(setupRoutes({ destinations: [mine] }));
    assert.deepEqual(out, { ok: false, destinationId: null });
    assert.match(text, /destination id: \(not shown\)/);
    assert.deepEqual(writes(stub), []);
  });

  it("creates nothing when the destination list has more pages and none matches", async () => {
    const { out, stub, text } = await setup(setupRoutes({}, { [`GET ${BASE}/destination`]: () => ({ status: 200, body: { destinations: [], next: "/next" } }) }));
    assert.equal(out.ok, false);
    assert.match(text, /more pages.*no destination was created/);
    assert.deepEqual(writes(stub), []);
  });

  it("finds a matching destination on a first page that has more", async () => {
    const mine = { destinationId: "dest-new-1", status: "ENABLED", deliveryConfig: { endpoint: ENDPOINT } };
    const { out, stub } = await setup(setupRoutes({}, { [`GET ${BASE}/destination`]: () => ({ status: 200, body: { destinations: [mine], next: "/next" } }) }));
    assert.deepEqual(out, { ok: true, destinationId: "dest-new-1" });
    assert.deepEqual(writes(stub), []);
  });

  const LOOSE = `https://${HOST.toUpperCase()}:443/webhooks/ebay/order-confirmation`;

  it("compares endpoints as normalised URLs on both sides and sends the normalised one", async () => {
    for (const [given, held] of [[LOOSE, ENDPOINT], [ENDPOINT, LOOSE]]) {
      const mine = { destinationId: "dest-new-1", status: "ENABLED", deliveryConfig: { endpoint: held } };
      const { out, stub } = await setup(setupRoutes({ destinations: [mine] }), given);
      assert.deepEqual(out, { ok: true, destinationId: "dest-new-1" });
      assert.deepEqual(writes(stub), []);
    }
    const { stub } = await setup(setupRoutes(), LOOSE);
    const sent = stub.calls.find((c) => c.method === "POST" && c.path === `${BASE}/destination`);
    assert.equal(JSON.parse(sent.body).deliveryConfig.endpoint, ENDPOINT);
  });

  it('does not take ".." from Location as the new destination id', async () => {
    const routes = setupRoutes({}, { [`POST ${BASE}/destination`]: () => ({ status: 201, location: "https://api.ebay.com/commerce/notification/v1/destination/.." }) });
    const { out, text } = await setup(routes);
    assert.deepEqual(out, { ok: false, destinationId: null });
    assert.ok(!text.includes("destination id: .."));
  });

  it("creates no destination when the list answers 200 with no JSON object", async () => {
    for (const body of [undefined, []]) {
      const { out, stub, text } = await setup(setupRoutes({}, { [`GET ${BASE}/destination`]: () => ({ status: 200, body }) }));
      assert.deepEqual(out, { ok: false, destinationId: null });
      assert.match(text, /destinations could not be read; no destination was created/);
      assert.deepEqual(writes(stub), []);
    }
  });

  it("hides a path segment of 20 characters or more", () => {
    assert.equal(endpointPath(`https://${HOST}/webhooks/${"k".repeat(20)}/x`), "/webhooks/<hidden>/x");
    assert.equal(endpointPath(`https://${HOST}/webhooks/${"k".repeat(19)}`), `/webhooks/${"k".repeat(19)}`);
  });

  it("takes a verification token of 32 to 80 letters, digits, _ or -", () => {
    for (const n of [32, 80]) assert.equal(verificationTokenProblem("a".repeat(n)), null, `${n}`);
    for (const bad of ["a".repeat(31), "a".repeat(81), `${"a".repeat(39)}!`]) assert.notEqual(verificationTokenProblem(bad), null, `${bad.length}`);
  });

  it("refuses an endpoint over 500 characters or with a fragment", () => {
    assert.match(endpointProblem(`https://a.example.com/${"x".repeat(500)}`), /too long/);
    assert.match(endpointProblem("https://a.example.com/x#f"), /fragment/);
    for (const bare of ["https://a.example.com/x?", "https://a.example.com/x#"]) assert.match(endpointProblem(bare), /query or fragment/, bare);
  });

  it("takes only a public https endpoint", () => {
    assert.equal(endpointProblem(ENDPOINT), null);
    for (const bad of ["http://a.example.com/x", "https://localhost/x", "https://10.0.0.1/x", "https://[::1]/x", "https://u:p@a.example.com/x", "https://a.example.com/x?t=1", "nope"]) {
      assert.notEqual(endpointProblem(bad), null, bad);
    }
  });
});

// ── CLI ────────────────────────────────────────────────────────────────────

async function quietly(fn) {
  const out = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (out.push(String(s)), true);
  try {
    return { result: await fn(), text: out.join("") };
  } finally {
    process.stderr.write = write;
  }
}

function seam(routes = {}) {
  const built = [];
  const holder = {};
  return {
    built,
    holder,
    ebayApi: async (env) => {
      built.push(env);
      const made = api(env, routes);
      holder.stub = made.stub;
      return made.api;
    },
  };
}

const run = (argv, deps) => quietly(() => ebayNotice(argv[0], parseArgs(["ebay-notice", ...argv.slice(1)]).flags, deps));

describe("ebay-notice through the CLI", () => {
  it("the command line takes the sub-command (dry run: nothing is read or sent)", () => {
    const cwd = fileURLToPath(new URL("..", import.meta.url));
    const cli = (...args) => spawnSync(process.execPath, ["dist/recorder/cli.js", "ebay-notice", ...args], { cwd, encoding: "utf8", env: {} });
    const dry = cli("check");
    assert.equal(dry.status, 0);
    assert.match(dry.stderr, /dry run: nothing sent/);
    assert.equal(cli().status, 1);
  });

  it("check without --yes is a dry run that reads no credential", async () => {
    const s = seam();
    const { result, text } = await run(["check", "--prod", "--probe-subscribe"], s);
    assert.equal(result, 0);
    assert.match(text, /nbprobe-no-such-destination/);
    assert.match(text, /dry run: nothing sent/);
    assert.deepEqual(s.built, []);
  });

  it("check runs on the sandbox by default, without --fake stores nothing, and asks nothing", async () => {
    const s = seam(checkRoutes());
    const { result, text } = await run(["check", "--yes"], { ebayApi: s.ebayApi, typeToConfirm: () => assert.fail("asked") });
    assert.equal(result, 0);
    assert.deepEqual(s.built, ["sandbox"]);
    assert.match(text, /no --fake: the shapes are not stored/);
    assert.deepEqual(writes(s.holder.stub), []);
  });

  it("the production probe needs the word typed back before any credential is read", async () => {
    const s = seam(checkRoutes());
    const asked = [];
    const { result, text } = await run(["check", "--prod", "--probe-subscribe", "--yes"], { ebayApi: s.ebayApi, typeToConfirm: async (_q, e) => (asked.push(e), false) });
    assert.equal(result, 0);
    assert.deepEqual(asked, ["ORDER_CONFIRMATION"]);
    assert.match(text, /not confirmed; nothing sent/);
    assert.deepEqual(s.built, []);
  });

  it("setup without --confirm refuses, sends nothing and prints no token, email or host", async () => {
    const s = seam();
    const { result, text } = await run(["setup", "--prod", "--endpoint", ENDPOINT, "--alert-email", EMAIL], { ...s, env: { [VERIFICATION_TOKEN_VAR]: TOKEN } });
    assert.equal(result, 1);
    assert.match(text, /refused: nothing sent without --confirm/);
    assert.match(text, /endpoint path \/webhooks\/ebay\/order-confirmation/);
    assert.match(text, /is set in this process's environment/);
    assert.deepEqual(s.built, []);
    assertPrivate(text);
  });

  it("setup with --confirm sends it", async () => {
    const s = seam(setupRoutes());
    const { result, text } = await run(["setup", "--endpoint", ENDPOINT, "--alert-email", EMAIL, "--confirm"], { ebayApi: s.ebayApi, env: { [VERIFICATION_TOKEN_VAR]: TOKEN } });
    assert.equal(result, 0);
    assert.match(text, /destination id: dest-new-1/);
    assertPrivate(text);
  });

  const PROD_SETUP = ["setup", "--prod", "--endpoint", ENDPOINT, "--alert-email", EMAIL, "--confirm"];
  const prodDeps = (s) => ({ ebayApi: s.ebayApi, env: { [VERIFICATION_TOKEN_VAR]: TOKEN }, typeToConfirm: () => assert.fail("asked") });

  for (const [how, extra] of [
    ["without --confirm-prod", []],
    ["with a bare --confirm-prod", ["--confirm-prod"]],
    ["with the wrong --confirm-prod", ["--confirm-prod", "ORDER_CONFIRMATION"]],
    ["with --yes instead", ["--yes"]],
  ]) {
    it(`production setup ${how} is refused before any credential is read`, async () => {
      const s = seam(setupRoutes());
      const { result, text } = await run([...PROD_SETUP, ...extra], prodDeps(s));
      assert.equal(result, 1);
      assert.match(text, /refused: nothing sent\. A production run needs Jason's go/);
      assert.deepEqual(s.built, []);
      assertPrivate(text);
    });
  }

  it("production setup runs with the right --confirm-prod, asking nothing on a terminal", async () => {
    for (const extra of [["--confirm-prod", "neonbinder-order-notices"], ["--confirm-prod=neonbinder-order-notices"]]) {
      const s = seam(setupRoutes());
      const { result } = await run([...PROD_SETUP, ...extra], prodDeps(s));
      assert.equal(result, 0);
      assert.deepEqual(s.built, ["production"]);
      assert.deepEqual(writes(s.holder.stub), [`POST ${BASE}/destination`]);
    }
  });

  it("--confirm-prod does not stand in for --confirm", async () => {
    const s = seam(setupRoutes());
    const argv = [...PROD_SETUP.filter((a) => a !== "--confirm"), "--confirm-prod", "neonbinder-order-notices"];
    const { result, text } = await run(argv, prodDeps(s));
    assert.equal(result, 1);
    assert.match(text, /without --confirm/);
    assert.deepEqual(s.built, []);
  });

  it("refuses secrets as flags, a bad token from the environment, and an unknown action, quoting no value", async () => {
    const s = seam();
    const base = ["setup", "--endpoint", ENDPOINT, "--alert-email", EMAIL, "--confirm"];
    for (const [argv, env, why] of [
      [[...base, "--verification-token", TOKEN], {}, /not accepted/],
      [["check", "--refresh-token", REFRESH], {}, /not accepted/],
      [base, {}, /EBAY_ORDER_NOTICE_VERIFICATION_TOKEN must be/],
      [base, { [VERIFICATION_TOKEN_VAR]: "short-secret" }, /EBAY_ORDER_NOTICE_VERIFICATION_TOKEN must be/],
      [["setup", "--alert-email", EMAIL], {}, /needs --endpoint/],
      [["check", "--probe-subscribe", "yes"], {}, /takes no value/],
      [["status"], {}, /check or setup/],
    ]) {
      await assert.rejects(
        () => quietly(() => ebayNotice(argv[0], parseArgs(["ebay-notice", ...argv.slice(1)]).flags, { ...s, env })),
        (err) => {
          assert.match(err.message, why);
          assert.ok(!err.message.includes("short-secret"));
          assertPrivate(err.message);
          return true;
        },
      );
    }
    assert.deepEqual(s.built, []);
  });

  for (const [what, endpoint, email, why, bad] of [
    ["a malformed alert email", ENDPOINT, "nope", /--alert-email is not an email address/, "nope"],
    ["an http endpoint", "http://a.example.com/x", EMAIL, /--endpoint must be https/, "a.example.com"],
  ]) {
    it(`setup refuses ${what}, quoting no value and building nothing`, async () => {
      const s = seam(setupRoutes());
      await assert.rejects(
        () => run(["setup", "--endpoint", endpoint, "--alert-email", email, "--confirm"], { ebayApi: s.ebayApi, env: { [VERIFICATION_TOKEN_VAR]: TOKEN } }),
        (err) => {
          assert.match(err.message, why);
          assert.ok(!err.message.includes(bad));
          return true;
        },
      );
      assert.deepEqual(s.built, []);
    });
  }

  const FAKE = ["--fake", "http://127.0.0.1:9"];

  it("check --fake stores the shapes through the sink", async () => {
    const s = seam(checkRoutes());
    const kept = sink();
    const { result } = await run(["check", "--yes", ...FAKE], { ebayApi: s.ebayApi, sink: () => kept });
    assert.equal(result, 0);
    assert.equal(kept.stored.length, 2);
  });

  it("check --fake builds no eBay client when the sink cannot be made", async () => {
    const s = seam(checkRoutes());
    const broken = () => {
      throw new Error("no fake keys");
    };
    await assert.rejects(() => run(["check", "--yes", ...FAKE], { ebayApi: s.ebayApi, sink: broken }), /no fake keys/);
    assert.deepEqual(s.built, []);
  });

  it("check exits 2 when the token is refused", async () => {
    const s = seam({ "POST /identity/v1/oauth2/token": () => ({ status: 400, body: { error: "invalid_grant" } }) });
    const { result } = await run(["check", "--yes"], { ebayApi: s.ebayApi });
    assert.equal(result, 2);
  });

  it("setup exits 2 when the destination is refused", async () => {
    const s = seam(setupRoutes({}, { [`POST ${BASE}/destination`]: errors(400, 195020) }));
    const { result } = await run(["setup", "--endpoint", ENDPOINT, "--alert-email", EMAIL, "--confirm"], { ebayApi: s.ebayApi, env: { [VERIFICATION_TOKEN_VAR]: TOKEN } });
    assert.equal(result, 2);
  });

  it("the production probe sends one POST once the word is typed back", async () => {
    const s = seam(checkRoutes([], { [`POST ${BASE}/subscription`]: errors(400, 195007) }));
    const { result } = await run(["check", "--prod", "--probe-subscribe", "--yes"], { ebayApi: s.ebayApi, typeToConfirm: async () => true });
    assert.equal(result, 0);
    assert.deepEqual(writes(s.holder.stub), [`POST ${BASE}/subscription`]);
  });

  for (const argv of [["check", "--probe-subscribe", "--yes"], ["check", "--prod", "--yes"]]) {
    it(`asks for no typed word on ${argv.join(" ")}`, async () => {
      const s = seam(checkRoutes([], { [`POST ${BASE}/subscription`]: errors(400, 195007) }));
      let asked = 0;
      const { result } = await run(argv, { ebayApi: s.ebayApi, typeToConfirm: async () => ((asked += 1), false) });
      assert.equal(result, 0);
      assert.equal(asked, 0);
    });
  }
});
