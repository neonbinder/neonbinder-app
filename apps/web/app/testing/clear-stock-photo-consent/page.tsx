import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";

// Test-only "never asked" landing page (NEO-976). An E2E spec visits
//   /testing/clear-stock-photo-consent?redirect=<final> (default /dashboard)
// to forget the caller's answer to the one-time stock photo question
// (`api.testing.clearMyTestStockPhotoConsent`), then is forwarded. The
// per-account reset records "no", so the question opens for no other spec.
//
// Only functional when VITE_CLERK_TESTING_ENABLED=true; the mutation itself
// also fails closed on production Convex (no TESTING_RESET_SECRET there).
export default function TestingClearStockPhotoConsentPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const clear = useMutation(api.testing.clearMyTestStockPhotoConsent);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirect = searchParams.get("redirect") || "/dashboard";
  const [status, setStatus] = useState("Initializing...");
  const ranRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.VITE_CLERK_TESTING_ENABLED !== "true") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- status readout of an async driver effect; test-only page
      setStatus("Testing mode is not enabled in this environment.");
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
        setStatus("Clearing the answer...");
        await clear({});
        setStatus("Cleared. Redirecting...");
        navigate(redirect);
      } catch (e: unknown) {
        setStatus(`Error: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    })();
  }, [clear, isAuthenticated, isLoading, navigate, redirect]);

  return (
    <main className="flex items-center justify-center min-h-screen bg-surface">
      <p role="status" className="text-ink-3 font-mono text-sm">
        [testing-clear-stock-photo-consent] {status}
      </p>
    </main>
  );
}
