import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only seed hop (NEO-771). An E2E spec visits
//   /testing/seed-football-stint-label?label=<url-encoded label>
// to set what a managing stint is called on the football sport row ("Head
// coach"), or, with an empty `?label=`, to remove it (see
// `api.testing.seedMyTestFootballStintLabel`). Same shape as
// `/testing/seed-football-suggestion`: wait for the Convex client to pick up
// the Clerk session, call the mutation, print the outcome and STAY.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the mutation itself
// fails closed on production Convex (no TESTING_RESET_SECRET there) and for a
// caller who is not an admin.

export default function TestingSeedFootballStintLabelPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const seed = useMutation(api.testing.seedMyTestFootballStintLabel);
  const [searchParams] = useSearchParams();
  const label = searchParams.get("label");
  const [status, setStatus] = useState("Initializing...");
  const ranRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.VITE_CLERK_TESTING_ENABLED !== "true") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- status readout of an async driver effect; test-only page
      setStatus("Testing mode is not enabled in this environment.");
      return;
    }
    if (label === null) {
      setStatus("Missing ?label= parameter.");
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
        setStatus("Seeding stint label...");
        await seed({ label });
        const trimmed = label.trim();
        setStatus(trimmed.length > 0 ? `Seeded stint label ${trimmed}.` : "Removed stint label.");
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [isAuthenticated, isLoading, label, seed]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-seed-football-stint-label] {status}
      </p>
    </main>
  );
}
