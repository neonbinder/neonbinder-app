import { useAction, useConvexAuth } from "convex/react";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only hop (NEO-749). An E2E spec visits
//   /testing/myslabs-fake?seller=1                  connect the caller's fake MySlabs seller (their own fake key, listing on)
//   /testing/myslabs-fake?seller=key                print the caller's fake MySlabs key, for typing into the Credentials panel
//   /testing/myslabs-fake?slabs=1                   list the slabs NeonBinder listed on the caller's fake seller
//   /testing/myslabs-fake?sell=<slabId>[&as=<how>]  move one slab through a sale; <how> is
//                                                   pending (sold, not yet paid), paid (the default) or nonpayment
//   /testing/myslabs-fake?end=<slabId>              end one slab as the collector would on MySlabs (their own seller session, DELETE)
//   /testing/myslabs-fake?poll=1                    run the caller's MySlabs sales poll now and wait for it
//   /testing/myslabs-fake?tracking=<slabId>&number=<trackingNumber>
//                                                   put a tracking number on one paid slab, as the seller
//                                                   would on MySlabs (NEO-810); MySlabs reports no carrier or date
//   /testing/myslabs-fake?vacation=on|off           put the caller's fake seller on vacation (its for-sale list answers empty), or back (NEO-819)
// This page waits for the Convex client to pick up the Clerk session, calls the
// matching auth-scoped testing action (the caller's own fake MySlabs seller
// only), prints the outcome and STAYS: the spec reads the status line, then goes
// on. Exactly one of seller / slabs / sell / end / poll / tracking / vacation per visit (`as`
// only beside `sell`, `number` only beside `tracking`). It mirrors /testing/ebay-fake.
//
// It exists because a spec has no other way to reach a Convex action, and the
// fake seller's key, slabs and sales are how the suite does what a real
// MySlabs account would do on its own.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; every action also
// fails closed on production Convex (no TESTING_RESET_SECRET there) and on a
// deployment whose MySlabs is not the fake.

const PREFIX = "[testing-myslabs-fake]";

/** Whole cents as the hop prints a price: `$12.00`. */
function usd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** The sale moves `?as=` names, in MySlabs' own webhook words. */
const SALE_EVENTS = {
  pending: "SOLD_PAYMENT_PENDING",
  paid: "PAYMENT_COMPLETE",
  nonpayment: "NON_PAYMENT",
} as const;
type SaleWord = keyof typeof SALE_EVENTS;

type Op =
  | { kind: "connect" }
  | { kind: "key" }
  | { kind: "slabs" }
  | { kind: "sell"; slabId: string; as: SaleWord }
  | { kind: "end"; slabId: string }
  | { kind: "tracking"; slabId: string; trackingNumber: string }
  | { kind: "poll" }
  | { kind: "vacation"; on: boolean };

const isSaleWord = (v: string): v is SaleWord => Object.prototype.hasOwnProperty.call(SALE_EVENTS, v);

/** The one operation the URL asks for, or the reason it is malformed. */
function readOp(params: URLSearchParams): Op | string {
  const asked = (["seller", "slabs", "sell", "end", "poll", "tracking", "vacation"] as const).filter((k) => params.has(k));
  if (asked.length !== 1) return "Give exactly one of ?seller=, ?slabs=1, ?sell=, ?end=, ?poll=1, ?tracking= or ?vacation=.";
  const [which] = asked;
  if (which !== "sell" && params.has("as")) return "?as= goes only beside ?sell=.";
  if (which !== "tracking" && params.has("number")) return "?number= goes only beside ?tracking=.";
  if (which === "poll") return params.get("poll") === "1" ? { kind: "poll" } : "Give exactly ?poll=1.";
  if (which === "vacation") {
    const vacation = params.get("vacation");
    if (vacation === "on") return { kind: "vacation", on: true };
    if (vacation === "off") return { kind: "vacation", on: false };
    return "?vacation= wants on or off.";
  }
  if (which === "slabs") return params.get("slabs") === "1" ? { kind: "slabs" } : "Give exactly ?slabs=1.";
  if (which === "seller") {
    const seller = params.get("seller");
    if (seller === "1") return { kind: "connect" };
    if (seller === "key") return { kind: "key" };
    return "?seller= wants 1 (connect) or key.";
  }
  if (which === "tracking") {
    const trackingId = params.get("tracking") ?? "";
    if (!/^[1-9][0-9]{0,15}$/.test(trackingId)) return "?tracking= wants a slab id (a whole number).";
    const trackingNumber = params.get("number") ?? "";
    if (!/^[A-Za-z0-9]{1,40}$/.test(trackingNumber)) return "?number= wants a tracking number (letters and digits).";
    return { kind: "tracking", slabId: trackingId, trackingNumber };
  }
  if (which === "end") {
    const endId = params.get("end") ?? "";
    return /^[1-9][0-9]{0,15}$/.test(endId) ? { kind: "end", slabId: endId } : "?end= wants a slab id (a whole number).";
  }
  const slabId = params.get("sell") ?? "";
  if (!/^[1-9][0-9]{0,15}$/.test(slabId)) return "?sell= wants a slab id (a whole number).";
  const as = params.get("as") ?? "paid";
  if (!isSaleWord(as)) return "?as= wants pending, paid or nonpayment.";
  return { kind: "sell", slabId, as };
}

function TestingMyslabsFakeContent() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const getKey = useAction(api.testing.getMyFakeMyslabsKey);
  const connect = useAction(api.testing.connectMyFakeMyslabsSeller);
  const listSlabs = useAction(api.testing.listMyMyslabsSlabs);
  const markSlab = useAction(api.testing.markMyMyslabsSlab);
  const endSlab = useAction(api.testing.endMyMyslabsSlab);
  const setTracking = useAction(api.testing.setMyMyslabsTracking);
  const pollNow = useAction(api.testing.pollMySalesNow);
  const setVacation = useAction(api.testing.setMyMyslabsVacation);
  const [searchParams] = useSearchParams();
  const query = searchParams.toString();
  const [status, setStatus] = useState("Initializing...");
  const ranRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.VITE_CLERK_TESTING_ENABLED !== "true") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- status readout of an async driver effect; test-only page
      setStatus("Testing mode is not enabled in this environment.");
      return;
    }
    const op = readOp(new URLSearchParams(query));
    if (typeof op === "string") {
      setStatus(op);
      return;
    }
    if (isLoading) return;
    if (!isAuthenticated) {
      setStatus("Waiting for authentication...");
      return;
    }
    if (ranRef.current) return;
    ranRef.current = true;

    (async () => {
      try {
        if (op.kind === "connect") {
          setStatus("Connecting the seller...");
          await connect({});
          setStatus("Seller connected.");
        } else if (op.kind === "key") {
          setStatus("Reading the key...");
          const done = await getKey({});
          setStatus(`Seller key: ${done.key}`);
        } else if (op.kind === "slabs") {
          setStatus("Reading the slabs...");
          const done = await listSlabs({});
          const shown = done.slabs.map((s) => `slab ${s.id} ${s.status} ${usd(s.priceCents)} ship ${usd(s.shippingCents)}${s.minimumOfferCents === undefined ? "" : ` min ${usd(s.minimumOfferCents)}`} "${s.title}"`).join("; ");
          const count = done.total > done.slabs.length ? `${done.total} (showing ${done.slabs.length})` : String(done.total);
          setStatus(`Slabs: ${count}.${shown.length > 0 ? ` ${shown}.` : ""}`);
        } else if (op.kind === "sell") {
          setStatus("Marking the slab...");
          await markSlab({ slabId: op.slabId, event: SALE_EVENTS[op.as] });
          setStatus(`Slab ${op.slabId} marked ${op.as}.`);
        } else if (op.kind === "end") {
          setStatus("Ending the slab...");
          await endSlab({ slabId: op.slabId });
          setStatus(`Slab ${op.slabId} ended.`);
        } else if (op.kind === "tracking") {
          setStatus("Setting the tracking number...");
          await setTracking({ slabId: op.slabId, trackingNumber: op.trackingNumber });
          setStatus(`Slab ${op.slabId} tracking set.`);
        } else if (op.kind === "vacation") {
          setStatus("Setting vacation mode...");
          await setVacation({ on: op.on });
          setStatus(`Vacation mode ${op.on ? "on" : "off"}.`);
        } else {
          setStatus("Polling...");
          const done = await pollNow({ platform: "myslabs" });
          setStatus(`Polled: ${done.ordersRead} orders read, ${done.ordersStored} stored, ${done.linesApplied} lines applied.`);
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : JSON.stringify(e);
        setStatus(`Error: ${msg}`);
      }
    })();
  }, [isAuthenticated, isLoading, query, getKey, connect, listSlabs, markSlab, endSlab, setTracking, pollNow, setVacation]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm break-all">
        {PREFIX} {status}
      </p>
    </main>
  );
}

export default function TestingMyslabsFakePage() {
  return (
    <Suspense
      fallback={
        <main className="flex items-center justify-center min-h-screen bg-surface">
          <p role="status" className="text-ink-3 font-mono text-sm">{PREFIX} Loading…</p>
        </main>
      }
    >
      <TestingMyslabsFakeContent />
    </Suspense>
  );
}
