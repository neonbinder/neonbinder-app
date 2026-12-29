import { useConvexAuth, useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only seed hop (NEO-956), the soccer twin of /testing/seed-hockey-suggestion.
// An E2E spec visits
//   /testing/seed-soccer-suggestion?suggestion=<url-encoded JSON of seedMyTestFootballSuggestion's args>
// with syncSource "espnSoccer" (the soccer night, men's and women's clubs) to
// plant one soccer sync suggestion on a player it made through the UI (found by
// exact name; see `api.testing.seedMyTestFootballSuggestion`), so the review
// screens have something to show without the nightly soccer sync. It takes
// `espnSoccerAthleteId` (men) or `espnWomensSoccerAthleteId`, 9000000 or more, a
// range no real ESPN id reaches. `season` is the season's START year. The night
// reads no managers, so the row takes no `source` and no `weeks`. Fixture links
// for Remove Sync Links go through /testing/seed-football-links.
//
// This page waits for the Convex client to pick up the Clerk session, calls the
// mutation, prints the outcome and STAYS: the spec reads the status line,
// closes this page and goes on.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the mutation itself
// fails closed on production Convex (no TESTING_RESET_SECRET there) and for a
// caller who is not an admin.

type SeedArgs = FunctionArgs<typeof api.testing.seedMyTestFootballSuggestion>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The suggestion the URL asks for, or the reason it is malformed. */
function readArgs(raw: string | null): SeedArgs | string {
  if (!raw) return "Missing ?suggestion= parameter.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "?suggestion= is not valid JSON.";
  }
  if (!isObject(parsed)) return "?suggestion= wants a JSON object.";
  // The mutation's validator is the authority on the shape.
  return parsed as SeedArgs;
}

export default function TestingSeedSoccerSuggestionPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const seed = useMutation(api.testing.seedMyTestFootballSuggestion);
  const [searchParams] = useSearchParams();
  const raw = searchParams.get("suggestion");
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
        setStatus(`Seeding ${args.kind}...`);
        await seed(args);
        setStatus(`Seeded ${args.kind} on ${args.targetName}.`);
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [isAuthenticated, isLoading, raw, seed]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-seed-soccer-suggestion] {status}
      </p>
    </main>
  );
}
