import { useAction, useConvexAuth, useMutation } from "convex/react";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only hop (NEO-552). An E2E spec visits
//   /testing/bsc-fake?rules=<url-encoded JSON array of fault rules>   set the caller's fake BSC faults
//   /testing/bsc-fake?order=<url-encoded JSON order>                  add one order to the caller's fake seller history
//                                                                    (an item may name the card by `listedCardNumber`; the server resolves it, exactly one, NEO-555)
//   /testing/bsc-fake?clear=faults|gate|all                           drop the faults and/or the deployment's BSC call gate
//   /testing/bsc-fake?clear=lane                                      cancel the caller's own queued BSC team lookups (NEO-644)
//   /testing/bsc-fake?poll=1                                          run the caller's BSC sales poll now and wait for it (NEO-555)
//   /testing/bsc-fake?ship=<url-encoded JSON>                         mark one of the caller's fake orders shipped (NEO-810):
//                                                                    {orderNo?|orderId?, trackingNumber, shippedDateMs?}
//   /testing/bsc-fake?prices=<url-encoded JSON array>                 replace the market prices on the caller's fake seller sheet (NEO-1098);
//                                                                    [] clears them. {nbCardId | cardId, condition?, lastSoldPrice?, leastPriceForType?}
// This page waits for the Convex client to pick up the Clerk session, calls
// the matching auth-scoped testing action (the caller's own fake BuySportsCards
// account only), prints the outcome and STAYS: the spec reads the status line,
// then goes on. Exactly one parameter per visit.
//
// It exists because a spec has no other way to reach a Convex action, and the
// fake's faults (a 429, a hang, a delay, a 503) are how the suite makes
// BuySportsCards misbehave now that no spec talks to the real one.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; every action also
// fails closed on production Convex (no TESTING_RESET_SECRET there) and on a
// deployment that talks to the real BuySportsCards.

type Op =
  | { kind: "rules"; rules: unknown }
  | { kind: "order"; order: unknown }
  | { kind: "ship"; ship: Record<string, unknown> }
  | { kind: "prices"; prices: unknown }
  | { kind: "clear"; what: "faults" | "gate" | "all" }
  | { kind: "lane" }
  | { kind: "poll" };

/** The one operation the URL asks for, or the reason it is malformed. */
function readOp(params: URLSearchParams): Op | string {
  const asked = (["rules", "order", "clear", "poll", "ship", "prices"] as const).filter((k) => params.has(k));
  if (asked.length !== 1) return "Give exactly one of ?rules=, ?order=, ?clear=, ?poll=1, ?ship= or ?prices=.";
  const [which] = asked;
  if (which === "poll") return params.get("poll") === "1" ? { kind: "poll" } : "Give exactly ?poll=1.";
  if (which === "clear") {
    const what = params.get("clear");
    if (what === "lane") return { kind: "lane" };
    return what === "faults" || what === "gate" || what === "all" ? { kind: "clear", what } : "?clear= wants faults, gate, all or lane.";
  }
  try {
    const parsed: unknown = JSON.parse(params.get(which) ?? "");
    if (which === "ship") {
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? { kind: "ship", ship: parsed as Record<string, unknown> }
        : "?ship= wants a JSON object.";
    }
    if (which === "prices") {
      return Array.isArray(parsed) ? { kind: "prices", prices: parsed } : "?prices= wants a JSON array.";
    }
    return which === "rules" ? { kind: "rules", rules: parsed } : { kind: "order", order: parsed };
  } catch {
    return `?${which}= is not valid JSON.`;
  }
}

function TestingBscFakeContent() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const setFaults = useAction(api.testing.setMyBscFaults);
  const addOrder = useAction(api.testing.addMyBscOrder);
  const clearFaults = useAction(api.testing.clearMyBscFaults);
  const clearGate = useAction(api.testing.clearBscCallGate);
  const pollNow = useAction(api.testing.pollMySalesNow);
  const shipOrder = useAction(api.testing.shipMyBscOrder);
  const setSheetPrices = useAction(api.testing.setMyBscSheetPrices);
  const cancelLane = useMutation(api.testing.cancelMyBscTeamChecks);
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
        if (op.kind === "rules") {
          setStatus("Setting fault rules...");
          const done = await setFaults({ rules: op.rules as Parameters<typeof setFaults>[0]["rules"] });
          setStatus(`Fault rules set: ${done.rules}.`);
        } else if (op.kind === "order") {
          setStatus("Adding the order...");
          const done = await addOrder({ order: op.order as Parameters<typeof addOrder>[0]["order"] });
          setStatus(`Order added: ${done.items} items.`);
        } else if (op.kind === "poll") {
          setStatus("Polling...");
          const done = await pollNow({ platform: "bsc" });
          setStatus(`Polled: ${done.ordersRead} orders read, ${done.ordersStored} stored, ${done.linesApplied} lines applied.`);
        } else if (op.kind === "ship") {
          setStatus("Shipping the order...");
          await shipOrder(op.ship as Parameters<typeof shipOrder>[0]);
          setStatus("Order shipped.");
        } else if (op.kind === "prices") {
          setStatus("Setting the sheet prices...");
          const done = await setSheetPrices({ prices: op.prices as Parameters<typeof setSheetPrices>[0]["prices"] });
          setStatus(`Sheet prices set: ${done.prices}.`);
        } else if (op.kind === "lane") {
          setStatus("Clearing...");
          const done = await cancelLane({});
          setStatus(`Cleared: lane, ${done.cancelled} queued team lookups.`);
        } else {
          setStatus("Clearing...");
          if (op.what === "faults" || op.what === "all") await clearFaults({});
          if (op.what === "gate" || op.what === "all") await clearGate({});
          setStatus(`Cleared: ${op.what}.`);
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : JSON.stringify(e);
        setStatus(`Error: ${msg}`);
      }
    })();
  }, [isAuthenticated, isLoading, query, setFaults, addOrder, clearFaults, clearGate, pollNow, shipOrder, setSheetPrices, cancelLane]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-bsc-fake] {status}
      </p>
    </main>
  );
}

export default function TestingBscFakePage() {
  return (
    <Suspense
      fallback={
        <main className="flex items-center justify-center min-h-screen bg-surface">
          <p role="status" className="text-ink-3 font-mono text-sm">[testing-bsc-fake] Loading…</p>
        </main>
      }
    >
      <TestingBscFakeContent />
    </Suspense>
  );
}
