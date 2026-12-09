import posthog from "posthog-js";
import { PostHogProvider as PHProvider } from "posthog-js/react";
import { useEffect } from "react";
import {
  e2eDiagnostic,
  e2eDiagnosticConfig,
  isE2E,
  readE2ETags,
} from "@/lib/observability/e2e-diagnostics";
import { scrubUrlSecrets } from "@/lib/observability/scrub-url-secrets";

declare global {
  interface Window {
    /** Set by the Playwright fixture before the app loads (NEO-392). */
    __NB_E2E?: unknown;
  }
}

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const posthogKey = import.meta.env.VITE_POSTHOG_KEY;

    if (!posthogKey) {
      console.warn(
        "PostHog key not found. PostHog analytics will not be initialized.",
      );
      return;
    }

    const base = {
      api_host:
        import.meta.env.VITE_POSTHOG_HOST || "https://us.posthog.com",
      ui_host: "https://us.posthog.com",
    };

    // Under E2E PostHog is a diagnostic recorder only: no automatic capture,
    // no recordings, surveys or external scripts, and only the named
    // diagnostic events leave the page. See lib/observability/e2e-diagnostics.
    // (NEO-13 switched it off here entirely for Maestro's CDP driver; Maestro
    // is gone since NEO-341.)
    if (isE2E()) {
      const diagnostic = e2eDiagnosticConfig();
      const keep = diagnostic.before_send;
      posthog.init(posthogKey, {
        ...base,
        ...diagnostic,
        before_send: [...(Array.isArray(keep) ? keep : keep ? [keep] : []), scrubUrlSecrets],
      });
      posthog.register(readE2ETags(window.__NB_E2E));
      e2eDiagnostic("e2e_page_start", { path: window.location.pathname });
      return;
    }

    // NEO-764: the address of a buyer's scan page is a bearer for one label's
    // scans. Landing there, nothing is recorded as DOM and nothing is kept
    // between visits (no cookie or storage, so no id ties this visit to another).
    const bearerPage = /^\/track\//i.test(window.location.pathname);

    posthog.init(posthogKey, {
      ...base,
      ...(bearerPage ? { disable_session_recording: true, persistence: "memory" as const } : {}),
      capture_exceptions: true,
      // NEO-415: the eBay return lands on /profile/ebay?code=…&state=… (and
      // forwards to Credentials at once); the first pageview, and anything else
      // carrying that landing address, must not ship them. NEO-434: autocapture
      // records a clicked photo's `src`, which holds its copy-photo bearer token.
      before_send: scrubUrlSecrets,
      // NEO-764: a `/track/<token>` link's href is a bearer for one label's scans,
      // and session recording captures an href as raw DOM that `before_send` never
      // sees, so the link is blocked from the recording.
      session_recording: { blockSelector: 'a[href*="/track/"]' },
      debug: import.meta.env.MODE === "development",
    });
  }, []);

  return <PHProvider client={posthog}>{children}</PHProvider>;
}
