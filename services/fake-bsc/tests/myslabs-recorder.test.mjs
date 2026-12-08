// The MySlabs recorder against a STUBBED MySlabs: every answer is a stub
// function, so nothing reaches MySlabs. Covers the client's pinning, pacing,
// cap and stop rules, the credentials handling (never on disk, never printed),
// the PII sanitiser, the capture's plan and cleanup, and myslabs-undo.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CLIENT_ID, CLIENT_SECRET, DATE, IMAGE, NOW, PII, TOKEN, api, sink, stubMyslabs } from "./myslabs-stubs.mjs";

const require = createRequire(import.meta.url);
const { MyslabsApi, MyslabsStop, MIN_MYSLABS_INTERVAL_MS, MYSLABS_API_BASE, errorTextOf, throttleSeconds } = require("../dist/recorder/myslabs-api.js");
const { readMyslabsCredentials, credentialsPresent } = require("../dist/recorder/myslabs-credentials.js");
const {
  CAPTURE_TITLE,
  captureExternalId,
  capturePlanLines,
  checkImageUrl,
  createBody,
  failureLines,
  findingsLines,
  runMyslabsCapture,
  runMyslabsUndo,
  sanitiseBody,
  updateBody,
  undoPlanLines,
} = require("../dist/recorder/myslabs-capture.js");
const { myslabsCapture, myslabsUndo, parseArgs, readSlabIds, writeCaptureFiles } = require("../dist/recorder/cli.js");
const { MYSLABS_CAPTURE_ENDPOINTS, myslabsCaptureSlug } = require("../dist/src/myslabs/captures.js");
const { endpointName } = require("../dist/src/myslabs/sample.js");

const EXTERNAL = captureExternalId(NOW);
const flags = (o) => parseArgs(["x", ...Object.entries(o).flatMap(([k, v]) => (v === true ? [k] : [k, v]))]).flags;

/** Runs `fn` with stderr captured (the CLI's `say`); answers its result and the text. */
async function withStderr(fn) {
  const out = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (out.push(String(s)), true);
  try {
    return { result: await fn(), text: out.join("") };
  } finally {
    process.stderr.write = write;
  }
}

const secretFree = (text, what = "output") => {
  for (const v of [CLIENT_SECRET, CLIENT_ID, TOKEN, Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")]) assert.ok(!text.includes(v), `${what} holds a credential`);
};
/** For stored shapes and files: no key may even name a buyer, a mail or an address. */
const shapeFree = (text, what = "shapes") => {
  assert.ok(!/buyer|mail|address|phone|zip|line1|first_name|last_name/i.test(text), `${what} names a PII key`);
};
const piiFree = (text, what = "output") => {
  for (const v of PII) assert.ok(!text.includes(v), `${what} holds buyer PII: ${v}`);
  for (const k of ["buyer", "buyer_email", "buyer_shipping_address"]) assert.ok(!new RegExp(`"${k}"`).test(text), `${what} names the key ${k}`);
};

const run = (a, s, over = {}) => {
  const lines = [];
  return runMyslabsCapture({ api: a, sink: s ?? null, now: NOW, imageUrl: IMAGE, report: (l) => lines.push(l), exit: () => {}, ...over }).then((out) => ({ out, lines }));
};

describe("MySlabs recorder client", () => {
  it("talks to one host only, never follows a redirect, and sends the Basic pair only on the token call", async () => {
    const { api: a, stub } = api({ "GET /x": () => ({ status: 200, body: {} }) });
    await a.grantToken();
    await a.call({ label: "GET x", method: "GET", path: "/x" });
    assert.ok(stub.calls.every((c) => c.host === "myslabs.com" && c.fullPath.startsWith("/api/v2/")));
    assert.ok(stub.calls.every((c) => c.redirect === "error"));
    assert.match(stub.calls[0].headers.authorization, /^Basic /);
    assert.equal(stub.calls[1].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(new URLSearchParams(stub.calls[0].body).get("grant_type"), "client_credentials");
    // a path that climbs out of /api/v2 is refused before it is sent
    await assert.rejects(() => a.attempt({ label: "GET x", method: "GET", path: "/../x" }), /refusing a URL outside/);
    assert.equal(stub.calls.length, 2);
    assert.equal(MYSLABS_API_BASE, "https://myslabs.com/api/v2");
  });

  it("paces calls a second apart and caps a run", async () => {
    const { api: a, sleeps } = api({ "GET /x": () => ({ status: 200, body: {} }) }, {}, { maxCalls: 4 });
    await a.grantToken();
    for (let i = 0; i < 3; i++) await a.call({ label: "GET x", method: "GET", path: "/x" });
    assert.deepEqual(sleeps, [MIN_MYSLABS_INTERVAL_MS, MIN_MYSLABS_INTERVAL_MS, MIN_MYSLABS_INTERVAL_MS]);
    await assert.rejects(() => a.call({ label: "GET x", method: "GET", path: "/x" }), (e) => e instanceof MyslabsStop && e.reason === "cap");
  });

  it("one grant a run (two for the cleanup's re-grant), and no call before a grant", async () => {
    const { api: a } = api({});
    await assert.rejects(() => a.attempt({ label: "GET x", method: "GET", path: "/x" }), /no token/);
    await a.grantToken();
    await assert.rejects(() => a.grantToken(), /one token grant/);
    await a.grantToken({ regrant: true });
    await assert.rejects(() => a.grantToken({ regrant: true }), /one token grant/);
  });

  it("stops on the first 401, 429 (naming the seconds), 5xx, timeout or network error; never retries", async () => {
    for (const [status, reason] of [[401, "unauthorized"], [429, "rate_limited"], [500, "server_error"], [503, "server_error"]]) {
      const { api: a, stub } = api({ "GET /x": () => ({ status, body: { detail: "Request was throttled. Expected available in 3599 seconds." } }) });
      await a.grantToken();
      const err = await a.call({ label: "GET x", method: "GET", path: "/x" }).catch((e) => e);
      assert.ok(err instanceof MyslabsStop, String(status));
      assert.equal(err.reason, reason);
      assert.equal(err.status, status);
      if (status === 429) assert.equal(err.retryAfterSeconds, 3599);
      assert.equal(stub.calls.filter((c) => c.path === "/x").length, 1);
    }
    const t = api({ "GET /x": () => Object.assign(new Error("boom TOKEN"), { name: "TimeoutError" }) });
    await t.api.grantToken();
    assert.equal((await t.api.call({ label: "GET x", method: "GET", path: "/x" }).catch((e) => e)).reason, "timeout");
    const n = api({ "GET /x": () => new Error(`socket reset ${CLIENT_SECRET}`) });
    await n.api.grantToken();
    const err = await n.api.call({ label: "GET x", method: "GET", path: "/x" }).catch((e) => e);
    assert.equal(err.reason, "network");
    secretFree(`${err.message}\n${err.stack}`, "a network error");
  });

  it("a refused or malformed token ends the run without a value in the error", async () => {
    const refused = api({ "POST /oauth2/token": () => ({ status: 401, body: { error: "invalid_client" } }) });
    const e1 = await refused.api.grantToken().catch((e) => e);
    assert.equal(e1.reason, "unauthorized");
    const bad = api({ "POST /oauth2/token": () => ({ status: 200, body: { nope: 1 } }) });
    assert.equal((await bad.api.grantToken().catch((e) => e)).reason, "token_malformed");
    const refused400 = api({ "POST /oauth2/token": () => ({ status: 400, body: { error: "unsupported_grant_type" } }) });
    assert.equal((await refused400.api.grantToken().catch((e) => e)).reason, "token_refused");
  });

  it("records header names and the values of rate-limit headers only", async () => {
    const { api: a } = api({ "GET /x": () => ({ status: 200, body: {}, headers: { "x-ratelimit-remaining": "59", "retry-after": "1", "set-cookie": "session=COOKIE-VALUE", "x-other": "OTHER-VALUE" } }) });
    await a.grantToken();
    const r = await a.call({ label: "GET x", method: "GET", path: "/x" });
    assert.deepEqual(r.limitHeaders, { "x-ratelimit-remaining": "59", "retry-after": "1" });
    assert.ok(r.headerNames.includes("set-cookie") && r.headerNames.includes("x-other"));
    assert.ok(!JSON.stringify(r).includes("COOKIE-VALUE") && !JSON.stringify(r).includes("OTHER-VALUE"));
  });

  it("forget() blanks the credentials, including the caller's own object", async () => {
    const creds = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
    const a = new MyslabsApi({ creds, fetchImpl: stubMyslabs().fetchImpl });
    a.forget();
    assert.deepEqual(creds, { clientId: "", clientSecret: "" });
  });

  it("reads the throttle seconds and error text from a body, bounded and printable", () => {
    assert.equal(throttleSeconds({ detail: "Request was throttled. Expected available in 3 seconds." }), 3);
    assert.equal(throttleSeconds({ detail: "other" }), null);
    assert.equal(errorTextOf({ detail: "a\u0000b".repeat(200) }).length, 200);
    assert.equal(errorTextOf({ error: "The field 'x' is required" }), "The field 'x' is required");
    assert.equal(errorTextOf("nope"), null);
    assert.ok(!/[^\x20-\x7e]/.test(errorTextOf({ detail: "café\n" })));
  });
});

describe("MySlabs credentials: environment only, never printed", () => {
  it("reads both variables from the environment and removes them from it", () => {
    const env = { MYSLABS_CLIENT_ID: CLIENT_ID, MYSLABS_CLIENT_SECRET: CLIENT_SECRET };
    assert.deepEqual(credentialsPresent(env), { clientId: true, clientSecret: true });
    assert.deepEqual(readMyslabsCredentials(env), { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    assert.deepEqual(env, {});
    assert.deepEqual(credentialsPresent(env), { clientId: false, clientSecret: false });
  });

  it("a missing or malformed variable is an error that names the variable, never a value", () => {
    assert.throws(() => readMyslabsCredentials({ MYSLABS_CLIENT_SECRET: CLIENT_SECRET }), /MYSLABS_CLIENT_ID is not set/);
    assert.throws(() => readMyslabsCredentials({ MYSLABS_CLIENT_ID: CLIENT_ID }), /MYSLABS_CLIENT_SECRET is not set/);
    for (const [env, offending] of [
      [{ MYSLABS_CLIENT_ID: "has space", MYSLABS_CLIENT_SECRET: CLIENT_SECRET }, "has space"],
      [{ MYSLABS_CLIENT_ID: "has:colon", MYSLABS_CLIENT_SECRET: CLIENT_SECRET }, "has:colon"],
      [{ MYSLABS_CLIENT_ID: CLIENT_ID, MYSLABS_CLIENT_SECRET: "sec ret" }, "sec ret"],
    ]) {
      const err = (() => {
        try {
          readMyslabsCredentials({ ...env });
        } catch (e) {
          return e;
        }
        return null;
      })();
      assert.ok(err, offending);
      assert.ok(!err.message.includes(offending), "the error quotes the value");
      assert.ok(!err.message.includes(CLIENT_SECRET) && !err.message.includes(CLIENT_ID));
    }
  });

  it("a credential is never a flag", async () => {
    for (const f of ["--client-id", "--client-secret", "--secret", "--token", "--key", "--api-key"]) {
      await assert.rejects(() => withStderr(() => myslabsCapture(flags({ [f]: "v" }))), /is not accepted/);
      await assert.rejects(() => withStderr(() => myslabsUndo(flags({ [f]: "v" }))), /is not accepted/);
    }
  });
});

describe("sanitiseBody and the shapes taken from it", () => {
  it("drops buyer, email, address and name keys at every depth, and keeps the rest", () => {
    const body = [{ id: 1, buyer: PII[0], payment: { id: 2, buyer_email: PII[1], buyer_shipping_address: { line1: PII[2] }, shipper_email: PII[1], contact_phone: PII[5], price: "1.00", nested: [{ first_name: "A", zip: "1", keep: true }] } }];
    const out = sanitiseBody(body);
    assert.deepEqual(out, [{ id: 1, payment: { id: 2, price: "1.00", nested: [{ keep: true }] } }]);
    piiFree(JSON.stringify(out));
  });

  it("is bounded in depth", () => {
    let v = { x: 1 };
    for (let i = 0; i < 100; i++) v = { a: v };
    assert.doesNotThrow(() => JSON.stringify(sanitiseBody(v)));
  });
});

describe("myslabs-capture: the plan", () => {
  it("prints exactly what the run sends: the create body, the one title, no secret", () => {
    const lines = capturePlanLines(IMAGE, EXTERNAL);
    const text = lines.join("\n");
    assert.ok(text.includes(JSON.stringify(createBody(IMAGE, EXTERNAL))));
    assert.ok(text.includes(JSON.stringify(updateBody(IMAGE, EXTERNAL))));
    assert.ok(text.includes("<redacted>"));
    assert.ok(text.includes("reject_pending_offers=true"));
    secretFree(text, "the plan");
    const b = createBody(IMAGE, EXTERNAL);
    assert.equal(b.for_sale, false);
    assert.equal(b.title, CAPTURE_TITLE);
    assert.ok(b.title.startsWith("NB CAPTURE"));
    assert.equal(b.slab_image_1, IMAGE);
    assert.equal(b.external_id, `NBCAPTURE-${DATE}`);
    assert.equal(updateBody(IMAGE, EXTERNAL).card_type, null);
  });

  it("the image URL must be https, short, plain", () => {
    assert.equal(checkImageUrl(IMAGE), IMAGE);
    for (const bad of ["http://x.example/a.jpg", "ftp://x.example/a.jpg", "not a url", `https://x.example/${"a".repeat(200)}`, "https://user:pw@x.example/a.jpg", "https://x.example/a b.jpg", ""]) {
      assert.throws(() => checkImageUrl(bad), bad);
    }
  });
});

describe("myslabs-capture: the run", () => {
  it("creates one slab, walks the calls, deletes it, verifies, and stores shapes only", async () => {
    const { api: a, stub } = api();
    const s = sink();
    const { out, lines } = await run(a, s);
    assert.equal(out.ok, true, out.reason);
    // The calls, in order (the token call included).
    assert.deepEqual(
      stub.calls.map((c) => `${c.method} ${c.path}`),
      [
        "POST /oauth2/token",
        "POST /slabs",
        "GET /slabs/5001",
        "PUT /slabs/5001",
        "GET /my/slabs",
        "GET /my/slabs",
        "GET /my/slabs",
        "DELETE /slabs/5001",
        "GET /slabs/5001",
        "PUT /slabs/5001",
        "GET /slabs/5001",
        "POST /slabs",
        "DELETE /slabs/5002",
        "GET /slabs/5001",
        "GET /slabs/5002",
      ],
    );
    assert.equal(stub.state.slabs.size, 0, "nothing left on the account");
    // Exactly the planned bodies.
    assert.deepEqual(JSON.parse(stub.calls[1].body), createBody(IMAGE, EXTERNAL));
    assert.deepEqual(JSON.parse(stub.calls[3].body), updateBody(IMAGE, EXTERNAL));
    assert.equal(stub.calls[7].query.reject_pending_offers, "true");
    assert.deepEqual(stub.calls[5].query, { status: "for-sale", page: "1", page_count: "50", query: "NB CAPTURE" });
    assert.equal(stub.calls[6].query.status, "sold");
    assert.equal(stub.calls[6].query.page_count, "1");
    // Every capture name is one the fake accepts, and each holds a status and a shape only.
    const names = s.uploads.map((u) => u.endpoint);
    for (const n of names) assert.ok(MYSLABS_CAPTURE_ENDPOINTS.includes(n), n);
    assert.deepEqual(
      [...names].sort(),
      [endpointName("token"), endpointName("createSlab"), endpointName("getSlab"), endpointName("updateSlab"), endpointName("mySlabs"), endpointName("mySlabs", "sold"), endpointName("deleteSlab"), endpointName("createSlab", "duplicate")].sort(),
    );
    for (const u of s.uploads) assert.deepEqual(Object.keys(u).sort(), ["endpoint", "shape", "status"]);
    assert.equal(s.uploads.find((u) => u.endpoint === endpointName("createSlab")).status, 201);
    assert.equal(s.uploads.find((u) => u.endpoint === endpointName("deleteSlab")).status, 204);
    assert.equal(out.stored, 8);
    // Nothing a response held leaves: no credential, no PII.
    const everything = JSON.stringify({ uploads: s.uploads, captures: out.captures, findings: out.findings, lines });
    secretFree(everything, "the stored output");
    piiFree(everything, "the stored output");
    shapeFree(JSON.stringify({ uploads: s.uploads, captures: out.captures, findings: out.findings }), "the stored output");
    assert.ok(!everything.includes("SECRET-SIGNATURE"), "a URL's query leaked");
    assert.ok(!everything.includes("A real slab for sale"), "a real slab's title leaked");
  });

  it("the sold page's buyer keys are gone from the stored shape, the rest stays", async () => {
    const { api: a } = api();
    const s = sink();
    await run(a, s);
    const sold = s.uploads.find((u) => u.endpoint === endpointName("mySlabs", "sold"));
    assert.ok(sold.shape["[].payment"], "payment object kept");
    assert.ok(sold.shape["[].payment.fee"] && sold.shape["[].payment.invoice_id"] && sold.shape["[].payment.completion_date"]);
    for (const k of Object.keys(sold.shape)) assert.ok(!/buyer|mail|address|phone|zip|line1|city/.test(k), k);
  });

  it("answers the unknowns in plain lines", async () => {
    const { api: a } = api({ "GET /slabs/*": ({ path }) => ({ status: path.endsWith("5001") ? 200 : 404, body: path.endsWith("5001") ? { id: 5001, title: CAPTURE_TITLE, sold_date: null } : { detail: "Not found" } }) });
    const { out } = await run(a, null);
    const text = findingsLines(out.findings).join("\n");
    assert.match(text, /U1 external image URL: accepted \(HTTP 201\); slab_image_1 came back as https:\/\/s3\.example\.invalid\/media\/5001_1\.jpg \(a different URL: MySlabs re-hosted it\)/);
    assert.ok(!text.includes("SECRET-SIGNATURE"));
    assert.match(text, /U2 rate-limit headers: none seen/);
    assert.match(text, /all response header names seen: content-type/);
    assert.match(text, /U3 duplicate external_id after a delete: ACCEPTED \(HTTP 201\)/);
    assert.match(text, /U4 PUT on a deleted slab: HTTP 404 "Not found"/);
    assert.match(text, /U5 my\/slabs answer: for-sale page is an array \(1 item\(s\)\); sold page is an array \(1 item\(s\)\)/);
    assert.match(text, /U6 GET slabs\/<id> carries sold_date: yes/);
    assert.match(text, /U7 non-seller 403: no 403 seen/);
    assert.match(text, /U8 a for_sale:false slab in the for-sale list: hidden/);
  });

  it("U3: a refused duplicate, U1: the same URL back, U2: limit headers, U8: visible", async () => {
    const { api: a } = api(
      {
        "POST /slabs": (() => {
          let n = 5000;
          const used = new Set();
          return ({ body }) => {
            const b = JSON.parse(body);
            if (used.has(b.external_id)) return { status: 400, body: { error: "A slab with this external_id already exists" }, headers: { "x-ratelimit-remaining": "40", "x-ratelimit-limit": "60" } };
            used.add(b.external_id);
            n += 1;
            return { status: 201, body: { id: n, ...b, status: "Not for Sale", payment: null }, headers: { "x-ratelimit-remaining": "41" } };
          };
        })(),
        "DELETE /slabs/*": () => ({ status: 204 }),
        "GET /slabs/*": () => ({ status: 404, body: { detail: "Not found" } }),
        "PUT /slabs/*": () => ({ status: 404, body: { detail: "Not found" } }),
        "GET /my/slabs": ({ query }) => ({ status: 200, body: query.get("query") ? [{ id: 5001, title: CAPTURE_TITLE }] : { count: 1, results: [] } }),
      },
      {},
    );
    const { out } = await run(a, null);
    assert.equal(out.ok, true, out.reason);
    const text = findingsLines(out.findings).join("\n");
    assert.match(text, /came back as https:\/\/www\.neonbinder\.io\/placeholder-fixtures\/01-vorkle-front\.jpg \(the URL we sent, unchanged\)/);
    assert.match(text, /U2 rate-limit headers seen:[\s\S]*x-ratelimit-remaining: 41 {3}\(POST slabs\)[\s\S]*x-ratelimit-limit: 60 {3}\(POST slabs\)/);
    assert.match(text, /U3 duplicate external_id after a delete: REFUSED \(HTTP 400\): "A slab with this external_id already exists"/);
    assert.match(text, /U5 my\/slabs answer: for-sale page is an object with keys \[count, results\]/);
    assert.match(text, /U8 .*: VISIBLE \(listed\)/);
  });

  it("a PUT on a deleted slab that works brings the slab back: it is deleted again", async () => {
    const { api: a, stub } = api({
      "PUT /slabs/*": ({ path, body }) => {
        const id = Number(path.split("/").pop());
        // "resurrects": the slab exists again after a PUT on the deleted id
        stub.state.slabs.set(id, { id, ...JSON.parse(body), for_sale: false });
        return { status: 200, body: { id } };
      },
    });
    const { out } = await run(a, null);
    assert.equal(out.ok, true, out.reason);
    assert.equal(out.findings.u4.resurrected, true);
    assert.equal(stub.state.slabs.size, 0);
    assert.match(findingsLines(out.findings).join("\n"), /IT CAME BACK; it was deleted again/);
  });

  it("a create refused with 403 (not a seller) is U7, writes one request, stores nothing", async () => {
    const { api: a, stub } = api({ "POST /slabs": () => ({ status: 403, body: { detail: "Must have a seller account to create a slab" } }) });
    const s = sink();
    const { out, lines } = await run(a, s);
    assert.equal(out.ok, false);
    assert.equal(out.writes, 1);
    assert.deepEqual(s.uploads, []);
    assert.equal(out.leftovers.length, 0);
    assert.equal(out.unknownCreate, false);
    assert.deepEqual(out.findings.u7, { status: 403, text: "Must have a seller account to create a slab" });
    assert.match(findingsLines(out.findings).join("\n"), /U7 403 seen: HTTP 403 "Must have a seller account to create a slab"/);
    assert.ok(lines.some((l) => /not an approved seller/.test(l)));
    assert.equal(stub.calls.filter((c) => c.method === "DELETE").length, 0);
  });

  it("a 429 mid-run stops, names the seconds, deletes what was made, verifies, uploads nothing", async () => {
    const { api: a, stub } = api({ "PUT /slabs/*": () => ({ status: 429, body: { detail: "Request was throttled. Expected available in 3599 seconds." } }) });
    const s = sink();
    const { out } = await run(a, s);
    assert.equal(out.ok, false);
    assert.equal(out.stage, "write");
    assert.match(out.reason, /rate_limited, HTTP 429, available again in 3599 s/);
    assert.equal(out.findings.throttledSeconds, 3599);
    assert.equal(stub.state.slabs.size, 0);
    assert.deepEqual(out.leftovers, []);
    assert.deepEqual(s.uploads, []);
    assert.ok(out.captures.length > 0, "the shapes seen are kept for --out");
    assert.match(findingsLines(out.findings).join("\n"), /a 429 named 3599 seconds/);
  });

  it("a 401 on create is a refusal: no slab is assumed", async () => {
    const { api: a } = api({ "POST /slabs": () => ({ status: 401, body: { detail: "x" } }) });
    const { out } = await run(a, null);
    assert.equal(out.unknownCreate, false);
    assert.equal(out.ok, false);
  });

  it("a create whose answer never came may have landed: the failure says so and names the undo command", async () => {
    const { api: a } = api({ "POST /slabs": () => Object.assign(new Error("reset"), { name: "TimeoutError" }) });
    const { out } = await run(a, sink());
    assert.equal(out.ok, false);
    assert.equal(out.unknownCreate, true);
    const lines = failureLines(out).join("\n");
    assert.match(lines, /THE CLEANUP COULD NOT BE VERIFIED/);
    assert.match(lines, /may exist/);
    assert.match(lines, /myslabs-undo --yes/);
    secretFree(lines, "the failure lines");
  });

  describe("the duplicate-create POST (step 7) may have landed", () => {
    // The first create answers normally and is deleted; the second POST (same external_id) is the one that fails.
    const secondPostFails = (fail) => {
      let posts = 0;
      const h = {
        "POST /slabs": ({ body }) => {
          posts += 1;
          if (posts === 2) return fail();
          const slab = { id: 5001, ...JSON.parse(body), status: "Not for Sale", sold: false, sold_date: null, payment: null };
          h.stub.state.slabs.set(5001, slab);
          return { status: 201, body: slab };
        },
      };
      return h;
    };

    for (const [what, fail] of [
      ["times out", () => Object.assign(new Error("reset"), { name: "TimeoutError" })],
      ["answers 500", () => ({ status: 500, body: null })],
    ]) {
      it(`a second POST that ${what} leaves unknownCreate set: the cleanup is not reported verified`, async () => {
        const h = secondPostFails(fail);
        const { api: a, stub } = api(h);
        h.stub = stub;
        const { out } = await run(a, sink());
        assert.equal(out.ok, false);
        assert.equal(out.stage, "cleanup");
        assert.equal(out.unknownCreate, true);
        assert.deepEqual(out.leftovers, []);
        const text = failureLines(out).join("\n");
        assert.match(text, /THE CLEANUP COULD NOT BE VERIFIED/);
        assert.match(text, /myslabs-undo --yes/);
        assert.doesNotMatch(text, /the cleanup removed what the run made \(verified\)/);
        secretFree(text, "the failure lines");
      });
    }

    it("a second POST that is refused (400) is a definite answer: nothing was made, the run is ok", async () => {
      const { api: a } = api({}, { duplicateRefused: true });
      const { out } = await run(a, sink());
      assert.equal(out.unknownCreate, false);
      assert.equal(out.ok, true, out.reason);
    });

    it("a second POST that answers 401 or 429 is a refusal too: no slab is assumed", async () => {
      for (const status of [401, 429]) {
        const h = secondPostFails(() => ({ status, body: { detail: "Request was throttled. Expected available in 5 seconds." } }));
        const { api: a, stub } = api(h);
        h.stub = stub;
        const { out } = await run(a, sink());
        assert.equal(out.unknownCreate, false, String(status));
      }
    });
  });

  it("with a lost create id the failure lines say the undo cannot see a not-for-sale slab and the owner must look on myslabs.com", () => {
    const text = failureLines({ ok: false, stage: "cleanup", reason: "x", writes: 1, stored: 0, uploadFailed: 0, captures: [], findings: {}, leftovers: [], unknownCreate: true }).join("\n");
    assert.match(text, /cannot see a slab that is not for sale/);
    assert.match(text, /check their listings on myslabs\.com/);
    // A known id is a delete-by-id the undo can do: no such caveat.
    const known = failureLines({ ok: false, stage: "cleanup", reason: "x", writes: 1, stored: 0, uploadFailed: 0, captures: [], findings: {}, leftovers: [5001], unknownCreate: false }).join("\n");
    assert.doesNotMatch(known, /cannot see a slab that is not for sale/);
    assert.match(known, /myslabs-undo --slab-id 5001 --yes/);
  });

  it("findings keep the picture URL without its query, and list facts come from the sanitised body", async () => {
    const signed = `${IMAGE}?sig=SECRET-QUERY-VALUE`;
    const { api: a, stub } = api({
      "POST /slabs": ({ body }) => {
        const slab = { id: 5001, ...JSON.parse(body), status: "Not for Sale", sold: false, sold_date: null, payment: null };
        stub.state.slabs.set(5001, slab);
        return { status: 201, body: slab };
      },
      "GET /my/slabs": () => ({ status: 200, body: { buyer_email: PII[1], buyer: PII[0], count: 1, results: [] } }),
    });
    const { out, lines } = await run(a, null, { imageUrl: signed });
    assert.equal(out.findings.u1.sent, IMAGE);
    assert.equal(out.findings.u1.sameAsSent, true, "the comparison still uses the raw value");
    assert.deepEqual(out.findings.u5.forSale, { top: "object", keys: ["count", "results"], items: null });
    const text = `${JSON.stringify(out.findings)}\n${findingsLines(out.findings).join("\n")}\n${lines.join("\n")}`;
    assert.ok(!text.includes("SECRET-QUERY-VALUE"));
    piiFree(text);
    shapeFree(JSON.stringify(out.findings.u5));
  });

  it("the cleanup tries a delete up to three times and re-grants once on a 401", async () => {
    let tries = 0;
    const { api: a, stub } = api({
      "PUT /slabs/*": () => ({ status: 429, body: { detail: "Request was throttled. Expected available in 5 seconds." } }),
      "DELETE /slabs/*": ({ path }) => {
        tries += 1;
        if (tries === 1) return { status: 500, body: null };
        if (tries === 2) return { status: 401, body: null };
        stub.state.slabs.delete(Number(path.split("/").pop()));
        return { status: 204 };
      },
    });
    // the 401 re-grant answers a new token the stub accepts
    const { out, lines } = await run(a, sink());
    assert.equal(out.ok, false);
    assert.equal(tries, 3);
    assert.equal(stub.calls.filter((c) => c.path === "/oauth2/token").length, 2);
    assert.deepEqual(out.leftovers, []);
    assert.ok(lines.some((l) => /cleanup: DELETE slabs\/<id> answered HTTP 500 \(try 1 of 3\)/.test(l)));
  });

  it("a slab that cannot be verified gone is reported with its id and the undo command, with no value", async () => {
    const { api: a } = api({ "DELETE /slabs/*": () => ({ status: 500, body: null }), "GET /slabs/*": () => ({ status: 200, body: { id: 5001, title: CAPTURE_TITLE } }) });
    const { out } = await run(a, sink());
    assert.equal(out.ok, false);
    assert.equal(out.stage, "cleanup");
    assert.deepEqual(out.leftovers, [5001]);
    const text = failureLines(out).join("\n");
    assert.match(text, /Slab id\(s\): 5001/);
    assert.match(text, /myslabs-undo --slab-id 5001 --yes/);
    secretFree(text, "the failure lines");
  });

  it("uploads that the fake refuses are counted, the rest still go, and the run is not ok", async () => {
    const { api: a } = api();
    let n = 0;
    const s = {
      uploads: [],
      uploadCapture: async (c) => {
        n += 1;
        if (n === 2) throw new Error(`fake said ${CLIENT_SECRET}`);
        s.uploads.push(c);
        return { verdict: "shape_drift", paths: ["price"] };
      },
    };
    const { out, lines } = await run(a, s);
    assert.equal(out.ok, false);
    assert.equal(out.uploadFailed, 1);
    assert.equal(out.stored, 7);
    assert.ok(lines.some((l) => /fake verdict shape_drift; differs: price/.test(l)));
    secretFree(lines.join("\n"), "the report");
    assert.match(failureLines(out).join("\n"), /the slab was deleted \(verified\), but 1 capture/);
  });

  it("guards the stop signals for the whole run, and a second one prints the leftovers and exits", async () => {
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const before = signals.map((s) => process.listenerCount(s));
    let during = null;
    const { api: a } = api({
      "GET /slabs/*": ({ path }) => {
        during ??= signals.map((s) => process.listenerCount(s));
        return { status: 404, body: { detail: path } };
      },
    });
    await run(a, null);
    assert.deepEqual(during, before.map((n) => n + 1));
    assert.deepEqual(signals.map((s) => process.listenerCount(s)), before);

    const exits = [];
    let fired = false;
    const second = api({
      "PUT /slabs/*": () => {
        if (!fired) {
          fired = true;
          process.emit("SIGINT", "SIGINT");
          process.emit("SIGINT", "SIGINT");
        }
        return { status: 200, body: { id: 5001 } };
      },
    });
    const { lines } = await run(second.api, null, { exit: (c) => exits.push(c) });
    assert.deepEqual(exits, [130]);
    assert.ok(lines.some((l) => /interrupt ignored/.test(l)));
    assert.ok(lines.some((l) => /THE CLEANUP COULD NOT BE VERIFIED\. Slab id\(s\): 5001/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /myslabs-undo --slab-id 5001 --yes/.test(l)));
  });
});

describe("myslabs-capture (the command)", () => {
  const withEnv = async (fn) => {
    process.env.MYSLABS_CLIENT_ID = CLIENT_ID;
    process.env.MYSLABS_CLIENT_SECRET = CLIENT_SECRET;
    try {
      return await fn();
    } finally {
      delete process.env.MYSLABS_CLIENT_ID;
      delete process.env.MYSLABS_CLIENT_SECRET;
    }
  };

  it("without --yes it is a dry run: the plan with the secret redacted, nothing built, nothing sent", async () => {
    await withEnv(async () => {
      const { result, text } = await withStderr(() =>
        myslabsCapture(flags({ "--image-url": IMAGE }), () => NOW, {
          myslabsApi: () => {
            throw new Error("the dry run must not build a client");
          },
        }),
      );
      assert.equal(result, 0);
      assert.match(text, /dry run: nothing sent/);
      assert.match(text, /MYSLABS_CLIENT_ID is set, MYSLABS_CLIENT_SECRET is set/);
      assert.match(text, /Basic base64\(<MYSLABS_CLIENT_ID>:<redacted>\)/);
      secretFree(text, "the dry run");
      // the variables were not even read
      assert.equal(process.env.MYSLABS_CLIENT_SECRET, CLIENT_SECRET);
    });
  });

  it("the dry run works with no image and no credentials, and says so", async () => {
    const { result, text } = await withStderr(() => myslabsCapture(flags({}), () => NOW));
    assert.equal(result, 0);
    assert.match(text, /<--image-url>/);
    assert.match(text, /MYSLABS_CLIENT_ID is NOT set/);
  });

  it("--yes needs a picture and somewhere to put the shapes, before any credential is read", async () => {
    const trap = { myslabsApi: () => { throw new Error("must not read credentials"); } };
    const quiet = (args) => withStderr(() => myslabsCapture(flags(args), () => NOW, trap));
    await assert.rejects(() => quiet({ "--yes": true }), /--image-url/);
    await assert.rejects(() => quiet({ "--yes": true, "--image-url": IMAGE }), /--fake <url>.*--out <dir>/);
    // a bad picture is refused even in a dry run
    await assert.rejects(() => quiet({ "--image-url": "http://x.example/a.jpg" }), /https/);
    await assert.rejects(() => quiet({ "--yes": true, "--image-url": "http://x.example/a.jpg", "--out": "x" }), /https/);
  });

  it("--yes with --out writes shape files and findings, none holding a credential or PII, and prints the answers", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "myslabs-out-"));
    try {
      await withEnv(async () => {
        const stub = stubMyslabs();
        const { result, text } = await withStderr(() =>
          myslabsCapture(flags({ "--yes": true, "--image-url": IMAGE, "--out": dir }), () => NOW, {
            myslabsApi: () => new MyslabsApi({ creds: readMyslabsCredentials(), fetchImpl: stub.fetchImpl, now: () => NOW, sleep: async () => {} }),
          }),
        );
        assert.equal(result, 0, text);
        assert.match(text, /answers:/);
        assert.match(text, /U1 external image URL: accepted/);
        assert.match(text, /done: 0 capture\(s\) stored; the slab was deleted \(verified\)/);
        secretFree(text, "the output");
        piiFree(text, "the output");
        // the environment was consumed, not left for a child process
        assert.equal(process.env.MYSLABS_CLIENT_SECRET, undefined);
        const files = await readdir(dir);
        assert.ok(files.includes("myslabs-findings.json"));
        for (const n of MYSLABS_CAPTURE_ENDPOINTS) assert.ok(files.includes(`${myslabsCaptureSlug(n)}.json`), n);
        for (const f of files) {
          const body = await readFile(path.join(dir, f), "utf8");
          secretFree(body, f);
          piiFree(body, f);
          shapeFree(body, f);
          assert.ok(!body.includes("SECRET-SIGNATURE"), f);
          JSON.parse(body);
        }
        const created = JSON.parse(await readFile(path.join(dir, `${myslabsCaptureSlug(endpointName("createSlab"))}.json`), "utf8"));
        assert.deepEqual(Object.keys(created).sort(), ["capturedAt", "endpoint", "shape", "status"]);
        assert.equal(created.status, 201);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("--yes with --fake uploads each shape through the sink", async () => {
    await withEnv(async () => {
      const stub = stubMyslabs();
      const s = sink();
      const { result, text } = await withStderr(() =>
        myslabsCapture(flags({ "--yes": true, "--image-url": IMAGE, "--fake": "http://127.0.0.1:1" }), () => NOW, {
          myslabsApi: () => new MyslabsApi({ creds: readMyslabsCredentials(), fetchImpl: stub.fetchImpl, now: () => NOW, sleep: async () => {} }),
          sink: () => s,
        }),
      );
      assert.equal(result, 0, text);
      assert.equal(s.uploads.length, 8);
      assert.match(text, /done: 8 capture\(s\) stored/);
    });
  });

  it("a failed run exits 2 and still writes the shapes it saw to --out", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "myslabs-out-"));
    try {
      await withEnv(async () => {
        const stub = stubMyslabs({ "PUT /slabs/*": () => ({ status: 429, body: { detail: "Request was throttled. Expected available in 60 seconds." } }) });
        const { result, text } = await withStderr(() =>
          myslabsCapture(flags({ "--yes": true, "--image-url": IMAGE, "--out": dir }), () => NOW, {
            myslabsApi: () => new MyslabsApi({ creds: readMyslabsCredentials(), fetchImpl: stub.fetchImpl, now: () => NOW, sleep: async () => {} }),
          }),
        );
        assert.equal(result, 2);
        assert.match(text, /a 429 named 60 seconds/);
        assert.ok((await readdir(dir)).includes("myslabs-findings.json"));
        secretFree(text, "the output");
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a token refusal prints a stop with no credential", async () => {
    await withEnv(async () => {
      const stub = stubMyslabs({ "POST /oauth2/token": () => ({ status: 401, body: { error: "invalid_client" } }) });
      const { result, text } = await withStderr(() =>
        myslabsCapture(flags({ "--yes": true, "--image-url": IMAGE, "--out": "/nonexistent-never-written" }), () => NOW, {
          myslabsApi: () => new MyslabsApi({ creds: readMyslabsCredentials(), fetchImpl: stub.fetchImpl, now: () => NOW, sleep: async () => {} }),
        }),
      );
      assert.equal(result, 2);
      assert.match(text, /unauthorized/);
      secretFree(text, "the output");
    });
  });
});

describe("myslabs-undo", () => {
  const seed = (stub) => {
    const mk = (id, title) => stub.state.slabs.set(id, { id, title, for_sale: true });
    mk(7001, "NB CAPTURE — test listing, deleted automatically");
    mk(7002, "NB CAPTURE leftover two");
    mk(7003, "A real slab with NB CAPTURE inside its title");
    mk(7004, "A real slab");
  };

  it("deletes every slab titled NB CAPTURE... and nothing else, then verifies", async () => {
    const { api: a, stub } = api();
    seed(stub);
    const out = await runMyslabsUndo(a, []);
    assert.equal(out.ok, true);
    assert.deepEqual([...stub.state.slabs.keys()].sort(), [7003, 7004]);
    assert.deepEqual(stub.calls.filter((c) => c.method === "DELETE").map((c) => c.path).sort(), ["/slabs/7001", "/slabs/7002"]);
    assert.ok(stub.calls.filter((c) => c.method === "DELETE").every((c) => c.query.reject_pending_offers === "true"));
    assert.ok(out.lines.some((l) => /verified: slab 7001 is gone/.test(l)));
  });

  it("--slab-id: a slab with another title is left alone; a missing one is already gone; a capture slab hidden from the list is deleted", async () => {
    const { api: a, stub } = api({ "GET /my/slabs": () => ({ status: 200, body: [] }) });
    seed(stub);
    const out = await runMyslabsUndo(a, [7004, 99999, 7001]);
    assert.equal(out.ok, true);
    assert.deepEqual([...stub.state.slabs.keys()].sort(), [7002, 7003, 7004]);
    assert.ok(out.lines.some((l) => /slab 7004: left alone/.test(l)));
    assert.ok(out.lines.some((l) => /slab 99999: already gone/.test(l)));
  });

  it("reports a slab it could not take down", async () => {
    const { api: a, stub } = api({ "DELETE /slabs/*": () => ({ status: 403, body: { detail: "Cannot delete a sold slab" } }) });
    seed(stub);
    const out = await runMyslabsUndo(a, []);
    assert.equal(out.ok, false);
    assert.ok(out.lines.some((l) => /NOT verified: slab 7001 answered HTTP 200/.test(l)));
  });

  it("the command is a dry run without --yes; the plan names every request", async () => {
    const { result, text } = await withStderr(() =>
      myslabsUndo(flags({ "--slab-id": "12,34" }), {
        myslabsApi: () => {
          throw new Error("the dry run must not build a client");
        },
      }),
    );
    assert.equal(result, 0);
    assert.match(text, /dry run: nothing sent/);
    assert.ok(undoPlanLines([12, 34]).every((l) => text.includes(l)));
    assert.match(text, /slabs\/12/);
    secretFree(text);
  });

  it("with no --slab-id and nothing found it does not say all is well: it is not ok and says the undo cannot see a not-for-sale slab", async () => {
    const { api: a } = api();
    const out = await runMyslabsUndo(a, []);
    assert.equal(out.ok, false);
    const text = out.lines.join("\n");
    assert.match(text, /only sees slabs for sale/);
    assert.match(text, /not for sale/);
    assert.match(text, /myslabs\.com/);
    // The command exits non-zero on it.
    process.env.MYSLABS_CLIENT_ID = CLIENT_ID;
    process.env.MYSLABS_CLIENT_SECRET = CLIENT_SECRET;
    try {
      const stub = stubMyslabs();
      const { result } = await withStderr(() =>
        myslabsUndo(flags({ "--yes": true }), { myslabsApi: () => new MyslabsApi({ creds: readMyslabsCredentials(), fetchImpl: stub.fetchImpl, now: () => NOW, sleep: async () => {} }) }),
      );
      assert.equal(result, 2);
    } finally {
      delete process.env.MYSLABS_CLIENT_ID;
      delete process.env.MYSLABS_CLIENT_SECRET;
    }
  });

  it("with --slab-id given and the slab already gone it stays ok (the owner named it)", async () => {
    const { api: a } = api();
    const out = await runMyslabsUndo(a, [99999]);
    assert.equal(out.ok, true);
    assert.doesNotMatch(out.lines.join("\n"), /only sees slabs for sale/);
  });

  it("--yes runs it, prints the lines, and never the credentials", async () => {
    process.env.MYSLABS_CLIENT_ID = CLIENT_ID;
    process.env.MYSLABS_CLIENT_SECRET = CLIENT_SECRET;
    try {
      const stub = stubMyslabs();
      seed(stub);
      const { result, text } = await withStderr(() =>
        myslabsUndo(flags({ "--yes": true }), { myslabsApi: () => new MyslabsApi({ creds: readMyslabsCredentials(), fetchImpl: stub.fetchImpl, now: () => NOW, sleep: async () => {} }) }),
      );
      assert.equal(result, 0, text);
      assert.match(text, /delete slab 7001: HTTP 204/);
      secretFree(text, "the output");
    } finally {
      delete process.env.MYSLABS_CLIENT_ID;
      delete process.env.MYSLABS_CLIENT_SECRET;
    }
  });

  it("--slab-id is a short list of positive whole numbers", () => {
    assert.deepEqual(readSlabIds(undefined), []);
    assert.deepEqual(readSlabIds("1, 22,333"), [1, 22, 333]);
    for (const bad of ["0", "-1", "1.5", "a", "", "1,,2", true, Array.from({ length: 21 }, (_, i) => i + 1).join(",")]) assert.throws(() => readSlabIds(bad), String(bad).slice(0, 20));
  });
});

describe("writeCaptureFiles", () => {
  it("writes one file per capture plus the findings, and refuses a path that is a file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "myslabs-files-"));
    try {
      const outcome = { captures: [{ endpoint: endpointName("token"), status: 200, shape: { "": ["object"] } }], findings: { x: 1 } };
      const written = await writeCaptureFiles(path.join(dir, "sub"), outcome, NOW);
      assert.equal(written.length, 2);
      await assert.rejects(() => writeCaptureFiles(written[0], outcome, NOW), /not a directory/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
