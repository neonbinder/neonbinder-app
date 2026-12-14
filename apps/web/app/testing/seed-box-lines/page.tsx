import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only seed hop (NEO-815). An E2E spec visits
//   /testing/seed-box-lines?box=<containerId>&card=<cardId>&lines=<n>[&unbuilt=1]
// (`unbuilt=1` leaves the box's section rows unbuilt, as a box that predates them) to write <n> (1-1,000) lines of that catalog card into one of the caller's own
// boxes (`api.testing.seedMyTestBoxLines`), or
//   /testing/seed-box-lines?box=<containerId>&clear=1
// to take up to 1,000 lines back out (`api.testing.clearMyTestBoxLines`), the
// spec's clean-up: nothing in the app empties a box of thousands of lines. The
// spec reads the box id off the open box's address bar (`b=`) and the card id off
// an open card drawer's (`detail=`). One call per visit, so each visit is one
// bounded write the spec waits on; a spec visits again to go higher.
// This page waits for the Convex client to pick up the Clerk session, calls the
// mutation, prints the outcome and STAYS: the spec reads the status line,
// closes this page and goes on.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the mutations
// themselves fail closed on production Convex (no TESTING_RESET_SECRET there)
// and touch only the caller's own box.

type Ask = { kind: "seed"; box: string; card: string; lines: number; unbuilt: boolean } | { kind: "clear"; box: string };

/** What the URL asks for, or the reason it is malformed. */
function readAsk(params: URLSearchParams): Ask | string {
  const box = params.get("box");
  if (!box) return "Missing ?box= parameter.";
  if (params.get("clear") === "1") return { kind: "clear", box };
  const card = params.get("card");
  if (!card) return "Missing ?card= parameter.";
  const lines = Number(params.get("lines"));
  if (!Number.isInteger(lines) || lines < 1 || lines > 1000) return "?lines= wants a whole number from 1 to 1000.";
  return { kind: "seed", box, card, lines, unbuilt: params.get("unbuilt") === "1" };
}

export default function TestingSeedBoxLinesPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const seed = useMutation(api.testing.seedMyTestBoxLines);
  const clear = useMutation(api.testing.clearMyTestBoxLines);
  const [searchParams] = useSearchParams();
  const [status, setStatus] = useState("Initializing...");
  const ranRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.VITE_CLERK_TESTING_ENABLED !== "true") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- status readout of an async driver effect; test-only page
      setStatus("Testing mode is not enabled in this environment.");
      return;
    }
    const ask = readAsk(searchParams);
    if (typeof ask === "string") {
      setStatus(ask);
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
        if (ask.kind === "clear") {
          setStatus("Clearing...");
          const { cleared } = await clear({ containerId: ask.box });
          setStatus(`Cleared ${cleared} lines.`);
        } else {
          setStatus("Seeding...");
          const { written } = await seed({
            containerId: ask.box,
            cardIds: Array.from({ length: ask.lines }, () => ask.card),
            ...(ask.unbuilt ? { unbuilt: true as const } : {}),
          });
          setStatus(`Seeded ${written} lines.`);
        }
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [isAuthenticated, isLoading, searchParams, seed, clear]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-seed-box-lines] {status}
      </p>
    </main>
  );
}
