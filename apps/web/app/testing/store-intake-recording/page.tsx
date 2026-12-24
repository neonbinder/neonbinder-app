import { useAction, useConvexAuth } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only recording hop (NEO-939). An E2E spec visits
//   /testing/store-intake-recording?recording=<url-encoded JSON>
// to store one scanned pair's recorded model answers
// (`api.testing.storeMyTestIntakeRecording`), then puts the printed file prefix
// at the start of the front photo's file name before uploading it. The page
// STAYS, so the spec can read the prefix.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the action itself fails
// closed on production Convex (no TESTING_RESET_SECRET there).

type Recording = FunctionArgs<typeof api.testing.storeMyTestIntakeRecording>["recording"];

/** The recording the URL asks for, or the reason it is malformed. */
function readRecording(raw: string | null): { recording: Recording } | string {
  if (!raw) return "Missing ?recording= parameter.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "?recording= is not valid JSON.";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "?recording= wants a JSON object.";
  }
  // The action's validator is the authority on the shape.
  return { recording: parsed as Recording };
}

export default function TestingStoreIntakeRecordingPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const store = useAction(api.testing.storeMyTestIntakeRecording);
  const [searchParams] = useSearchParams();
  const raw = searchParams.get("recording");
  const [status, setStatus] = useState("Initializing...");
  const ranRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.VITE_CLERK_TESTING_ENABLED !== "true") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- status readout of an async driver effect; test-only page
      setStatus("Testing mode is not enabled in this environment.");
      return;
    }
    const read = readRecording(raw);
    if (typeof read === "string") {
      setStatus(read);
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
        setStatus("Storing the recording...");
        const { filePrefix } = await store(read);
        setStatus(`File prefix: ${filePrefix}`);
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [isAuthenticated, isLoading, raw, store]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-store-intake-recording] {status}
      </p>
    </main>
  );
}
