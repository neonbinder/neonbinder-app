// The stub MySlabs the recorder tests share. Every MySlabs answer is a
// function here; nothing reaches MySlabs. It models just enough of the API to
// walk the capture: tokens, slabs, lists, delete, and the buyer PII a real
// sold page carries (which must never leave the recorder).
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { MyslabsApi } = require("../dist/recorder/myslabs-api.js");

export const CLIENT_ID = "myslabs-client-id-value-never-printed";
export const CLIENT_SECRET = "myslabs-secret-value-never-printed";
export const NOW = Date.parse("2026-12-08T12:00:00.000Z");
export const DATE = "20261208";
export const IMAGE = "https://www.neonbinder.io/placeholder-fixtures/01-vorkle-front.jpg";
export const TOKEN = "TOKEN-VALUE-never-printed";

/** A real sold page's PII, which the sanitiser must drop. */
export const PII = ["Jane Realbuyer", "jane.real@example.com", "42 Real Street", "Realville", "78701-1234", "555-0100"];

const piiSale = () => ({
  id: 9001,
  title: "Someone's real sold slab",
  status: "Sold BIN",
  sold: true,
  for_sale: false,
  sold_date: "2026-07-15T18:32:04.123Z",
  price: "150.00",
  payment: {
    id: 9021,
    completion_date: "2026-07-15T18:32:04.123Z",
    buyer: PII[0],
    buyer_email: PII[1],
    invoice_id: "INV-9021",
    price: "150.00",
    fee: "6.75",
    buyer_shipping_address: { name: PII[0], line1: PII[2], city: PII[3], zip: PII[4], phone: PII[5], country: "US" },
    tracking_number: null,
  },
});

const realForSale = () => ({ id: 8001, title: "A real slab for sale", status: "Buy It Now", sold: false, for_sale: true, sold_date: null, price: "10.00", external_id: null, payment: null });

/**
 * A stub MySlabs. `over` replaces any handler by "METHOD /path" (no query; the
 * path under /api/v2). Every request is recorded. State: `slabs` is the set of
 * slabs the capture's own calls made.
 */
export function stubMyslabs(over = {}, opts = {}) {
  const calls = [];
  const slabs = new Map();
  let next = 5000;
  const state = { slabs, calls, usedExternal: new Set(), duplicateRefused: opts.duplicateRefused ?? false, putOnDeleted: opts.putOnDeleted ?? 404, acceptNoMinimum: opts.acceptNoMinimum ?? false };
  const json = (status, body, headers = {}) => ({ status, body, headers });
  const hosted = (s) => ({ ...s, slab_image_1: `https://s3.example.invalid/media/${s.id}_1.jpg?sig=SECRET-SIGNATURE`, slab_image_1_thumbnail: "https://s3.example.invalid/t.jpg" });

  const defaults = {
    "POST /oauth2/token": () => json(200, { access_token: TOKEN, expires_in: 86400, token_type: "Bearer", scope: "read write" }),
    "POST /slabs": ({ body }) => {
      const b = JSON.parse(body);
      // The real rule (2026-12-08 probe): offers on and no minimum_offer is a 400 in DRF's field-error shape.
      if (b.allow_offer === true && (b.minimum_offer === undefined || b.minimum_offer === null) && !state.acceptNoMinimum) {
        return json(400, { allow_offer: ["minimum_offer is required if allow_offer is set to True"] });
      }
      if (state.duplicateRefused && state.usedExternal.has(b.external_id)) return json(400, { error: "A slab with this external_id already exists" });
      state.usedExternal.add(b.external_id);
      next += 1;
      const slab = hosted({ id: next, ...b, status: "Not for Sale", sold: false, sold_date: null, payment: null });
      slabs.set(next, slab);
      return json(201, slab);
    },
    "GET /slabs/*": ({ path }) => {
      const s = slabs.get(Number(path.split("/").pop()));
      return s ? json(200, s) : json(404, { detail: "Not found" });
    },
    "PUT /slabs/*": ({ path, body }) => {
      const id = Number(path.split("/").pop());
      const s = slabs.get(id);
      if (!s) return json(state.putOnDeleted, { detail: "Not found" });
      const upd = hosted({ ...s, ...JSON.parse(body) });
      slabs.set(id, upd);
      return json(200, upd);
    },
    "DELETE /slabs/*": ({ path }) => {
      const id = Number(path.split("/").pop());
      return slabs.delete(id) ? json(204) : json(404, { detail: "Not found" });
    },
    "GET /my/slabs": ({ query }) => {
      const status = query.get("status");
      if (status === "sold") return json(200, [piiSale()]);
      const q = query.get("query") ?? "";
      const mine = [...slabs.values()].filter((s) => s.for_sale !== false && s.title.includes(q));
      return json(200, q ? mine : [realForSale()]);
    },
  };

  const handlers = { ...defaults, ...over };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const path = u.pathname.replace(/^\/api\/v2/, "");
    const body = typeof init.body === "string" ? init.body : "";
    const record = { method, host: u.hostname, path, fullPath: u.pathname, query: Object.fromEntries(u.searchParams), body, headers: init.headers ?? {}, redirect: init.redirect };
    calls.push(record);
    const exact = `${method} ${path}`;
    const h = handlers[exact] ?? Object.entries(handlers).find(([k]) => k.endsWith("/*") && exact.startsWith(k.slice(0, -1)))?.[1];
    if (path !== "/oauth2/token" && init.headers?.authorization !== `Bearer ${TOKEN}`) return new Response(JSON.stringify({ detail: "Authentication credentials were not provided." }), { status: 401 });
    const out = h ? h({ method, path, query: u.searchParams, body, calls }) : json(404, { detail: "Not found" });
    if (out instanceof Error) throw out;
    const headers = new Headers({ "content-type": "application/json", ...(out.headers ?? {}) });
    return new Response(out.body === undefined ? null : JSON.stringify(out.body), { status: out.status, headers });
  };
  return { calls, fetchImpl, state };
}

export function api(over = {}, opts = {}, apiOver = {}) {
  const stub = stubMyslabs(over, opts);
  let t = NOW;
  const sleeps = [];
  const a = new MyslabsApi({
    creds: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
    fetchImpl: stub.fetchImpl,
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    ...apiOver,
  });
  return { api: a, stub, sleeps };
}

export function sink() {
  const uploads = [];
  return { uploads, uploadCapture: async (c) => (uploads.push(c), { verdict: "ok", paths: [] }) };
}
