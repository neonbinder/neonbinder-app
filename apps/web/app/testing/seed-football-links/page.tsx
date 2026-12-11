import { useConvexAuth, useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only seed hop (NEO-771). An E2E spec visits
//   /testing/seed-football-links?links=<url-encoded JSON of seedMyTestFootballLinks's args>
// to give a player it made through the UI its football links, and/or a team it
// made its football team code (NEO-772: or the college ids), all fixture values (found by exact name; see
// `api.testing.seedMyTestFootballLinks`), so the take-off control and an
// undo-link's stint list have something to act on without the nightly
// football sync. Same shape as `/testing/seed-mlb-fields`: wait for the Convex
// client to pick up the Clerk session, call the mutation, print the outcome and
// STAY. The slot names travel only inside the URL's JSON; this page never
// names one.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the mutation itself
// fails closed on production Convex (no TESTING_RESET_SECRET there) and for a
// caller who is not an admin.

type LinksArgs = FunctionArgs<typeof api.testing.seedMyTestFootballLinks>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The links the URL asks for, or the reason it is malformed. */
function readArgs(raw: string | null): LinksArgs | string {
  if (!raw) return "Missing ?links= parameter.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "?links= is not valid JSON.";
  }
  if (!isObject(parsed)) return "?links= wants a JSON object.";
  // The mutation's validator is the authority on the shape.
  return parsed as LinksArgs;
}

export default function TestingSeedFootballLinksPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const seed = useMutation(api.testing.seedMyTestFootballLinks);
  const [searchParams] = useSearchParams();
  const raw = searchParams.get("links");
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
        setStatus("Seeding football links...");
        await seed(args);
        setStatus("Seeded football links.");
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [isAuthenticated, isLoading, raw, seed]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-seed-football-links] {status}
      </p>
    </main>
  );
}
