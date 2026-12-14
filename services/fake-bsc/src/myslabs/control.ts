/**
 * The fake MySlabs' test controls (CONTRACT.md, "Fake MySlabs", "Test
 * controls"): run-scoped, rules 1 and 2 like `/__fake/orders`, mounted on the
 * control router under `/myslabs/...`. They never POST a webhook themselves:
 * the E2E posts the envelope the control hands back to NB's webhook URL.
 */
import type { RequestHandler, Router } from "express";
import { isNamespace } from "../namespace";
import type { StateStore } from "../state";
import { accountOf, isSlabEvent, type SlabEvent } from "./state";
import { markSlab, slabWire } from "./synth";
import { FAKE_MYSLABS_CLIENT_SECRET, fakeMyslabsClientId } from "./tokens";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function readSlabId(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= Number.MAX_SAFE_INTEGER ? v : null;
}

export const MAX_LIST = 1000;

export function mountMyslabsControls(router: Router, deps: { state: StateStore; now: () => number; json: RequestHandler }): void {
  const { state, now, json } = deps;

  /** The fixed client pair of a namespace's fake account (a seller, or `seller: false` for a non-seller). */
  router.post("/myslabs/client", json, (req, res) => {
    const b = isObj(req.body) ? req.body : {};
    if (!isNamespace(b.ns) || (b.seller !== undefined && typeof b.seller !== "boolean")) {
      res.status(400).json({ error: "body needs {ns, seller?: boolean}" });
      return;
    }
    res.json({ clientId: fakeMyslabsClientId(b.ns, b.seller === false ? "nonseller" : "seller"), clientSecret: FAKE_MYSLABS_CLIENT_SECRET });
  });

  /** Moves a slab through a sale and answers the webhook envelope of that event. */
  router.post("/myslabs/mark", json, (req, res) => {
    const b = isObj(req.body) ? req.body : {};
    const slabId = readSlabId(b.slabId);
    if (!isNamespace(b.ns) || slabId === null || !isSlabEvent(b.event)) {
      res.status(400).json({ error: "body needs {ns, slabId, event: SOLD_PAYMENT_PENDING|PAYMENT_COMPLETE|NON_PAYMENT}" });
      return;
    }
    const r = markSlab(accountOf(state.get(b.ns)), slabId, b.event, now());
    if (!r.ok) {
      res.status(r.status).json({ error: r.error });
      return;
    }
    res.json({ ok: true, slabId, event: b.event, envelope: r.envelope });
  });

  /** The exact webhook envelope a marked event produced (409 if the slab never had that event). */
  router.post("/myslabs/webhook-envelope", json, (req, res) => {
    const b = isObj(req.body) ? req.body : {};
    const slabId = readSlabId(b.slabId);
    if (!isNamespace(b.ns) || slabId === null || !isSlabEvent(b.event)) {
      res.status(400).json({ error: "body needs {ns, slabId, event}" });
      return;
    }
    const slab = accountOf(state.get(b.ns)).slabs.get(slabId);
    if (!slab) {
      res.status(404).json({ error: "no such slab" });
      return;
    }
    const envelope = slab.envelopes[b.event as SlabEvent];
    if (envelope === undefined) {
      res.status(409).json({ error: "that event has not been marked on this slab" });
      return;
    }
    res.json({ ok: true, envelope });
  });

  /** Puts pending offers on a slab, so a delete with and without `reject_pending_offers` can be tried. */
  router.post("/myslabs/offers", json, (req, res) => {
    const b = isObj(req.body) ? req.body : {};
    const slabId = readSlabId(b.slabId);
    const count = typeof b.count === "number" && Number.isInteger(b.count) && b.count >= 0 && b.count <= 100 ? b.count : null;
    if (!isNamespace(b.ns) || slabId === null || count === null) {
      res.status(400).json({ error: "body needs {ns, slabId, count: 0-100}" });
      return;
    }
    const slab = accountOf(state.get(b.ns)).slabs.get(slabId);
    if (!slab) {
      res.status(404).json({ error: "no such slab" });
      return;
    }
    slab.pendingOffers = count;
    res.json({ ok: true, slabId, pendingOffers: count });
  });

  /**
   * Sets `payment.tracking_number` on a paid slab, as a seller adds it after the sale. MySlabs names no
   * carrier and no shipped date (swagger `payment`), so there is nowhere to put either. The API shows the
   * payment only once paid, so a slab not yet paid is refused; `updated_date` moves with the change.
   */
  router.post("/myslabs/tracking", json, (req, res) => {
    const b = isObj(req.body) ? req.body : {};
    const slabId = readSlabId(b.slabId);
    const tracking = typeof b.trackingNumber === "string" && /^[\x20-\x7e]{1,64}$/.test(b.trackingNumber) ? b.trackingNumber : null;
    if (!isNamespace(b.ns) || slabId === null || tracking === null) {
      res.status(400).json({ error: "body needs {ns, slabId, trackingNumber: 1-64 printable characters}" });
      return;
    }
    const slab = accountOf(state.get(b.ns)).slabs.get(slabId);
    if (!slab) {
      res.status(404).json({ error: "no such slab" });
      return;
    }
    if (slab.status !== "SOLD" || !slab.payment || slab.payment.completionDate === null) {
      res.status(409).json({ error: "the slab is not paid" });
      return;
    }
    slab.payment.trackingNumber = tracking;
    slab.updatedAt = now();
    res.json({ ok: true, slabId, trackingNumber: tracking });
  });

  /**
   * NEO-819: puts the namespace's seller account in or out of vacation mode. While it is on, `GET /my/slabs`
   * for `status=for-sale` and for no status answers `[]` whatever the account holds (what the real list did on
   * 2026-12-09, before MySlabs support named vacation mode as the cause); the sold list and a read by id are
   * unchanged. Off by default; a namespace reset clears it with the rest of the account. Idempotent.
   */
  router.post("/myslabs/vacation", json, (req, res) => {
    const b = isObj(req.body) ? req.body : {};
    if (!isNamespace(b.ns) || typeof b.on !== "boolean") {
      res.status(400).json({ error: "body needs {ns, on: boolean}" });
      return;
    }
    accountOf(state.get(b.ns)).vacation = b.on;
    res.json({ ok: true, vacation: b.on });
  });

  /** A namespace's slabs, newest first, as the API shows them (a paid sale's payment included, with its synthetic buyer). */
  router.get("/myslabs/slabs", (req, res) => {
    if (!isNamespace(req.query.ns)) {
      res.status(400).json({ error: "query needs ns" });
      return;
    }
    const limitRaw = typeof req.query.limit === "string" && /^\d{1,4}$/.test(req.query.limit) ? Number(req.query.limit) : 200;
    const limit = Math.min(Math.max(limitRaw, 1), MAX_LIST);
    const all = [...accountOf(state.get(req.query.ns)).slabs.values()].sort((a, b) => b.id - a.id);
    res.json({
      total: all.length,
      slabs: all.slice(0, limit).map((s) => ({ ...slabWire(s, "api", s.payment), internal: { status: s.status, pendingOffers: s.pendingOffers } })),
    });
  });
}
