import { useConvexAuth, useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only seed hop (NEO-677). An E2E spec visits
//   /testing/seed-mlb-fields?fields=<url-encoded JSON of seedMyTestMlbFields's args>
// to plant the NEO-676 fields (a player's birth date and MLB id, a team's
// parent clubs, a league's minor-league classes) on rows it made through the UI
// (found by exact name; see `api.testing.seedMyTestMlbFields`), so the MLB
// review screens have something for a suggestion to disagree with. Same shape
// as `/testing/seed-mlb-suggestion`: wait for the Convex client to pick up the
// Clerk session, call the mutation, print the outcome and STAY.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the mutation itself
// fails closed on production Convex (no TESTING_RESET_SECRET there) and for a
// caller who is not an admin.

type FieldsArgs = FunctionArgs<typeof api.testing.seedMyTestMlbFields>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The fields the URL asks for, or the reason it is malformed. */
function readArgs(raw: string | null): FieldsArgs | string {
  if (!raw) return "Missing ?fields= parameter.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "?fields= is not valid JSON.";
  }
  if (!isObject(parsed)) return "?fields= wants a JSON object.";
  // The mutation's validator is the authority on the shape.
  return parsed as FieldsArgs;
}

export default function TestingSeedMlbFieldsPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const seed = useMutation(api.testing.seedMyTestMlbFields);
  const [searchParams] = useSearchParams();
  const raw = searchParams.get("fields");
  const [status, setStatus] = useState("Initializing...");
  const ranRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.VITE_CLERK_TESTING_ENABLED !== "true") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- status readout of an async driver effect; test-only page
      setStatus("Testing mode is not enabled in this environment.");
      return;
    }
    const args = readArgs(raw);
    if (typeof args === "string") {
      setStatus(args);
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
        setStatus("Seeding MLB fields...");
        await seed(args);
        setStatus("Seeded MLB fields.");
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [isAuthenticated, isLoading, raw, seed]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-seed-mlb-fields] {status}
      </p>
    </main>
  );
}
