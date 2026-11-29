import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import MissingCredentialsBanner from "@/components/SetSelector/MissingCredentialsBanner";
import { usePausedPlatforms } from "@/src/hooks/usePausedPlatforms";

/**
 * NEO-681 — the Set Builder page's credentials gate, for the Set Up wizard:
 * the wizard reaches the same marketplaces, so it asks for the same sign-ins
 * (`app/admin/set-builder/page.tsx`: both sites required unless the operator
 * has paused one deployment-wide).
 */
const REQUIRED_SITES = ["buysportscards", "sportlots"];

export default function SetUpCredentialsGate({ children }: { children: ReactNode }) {
  const profile = useQuery(api.userProfile.getUserProfile);
  const paused = usePausedPlatforms();

  if (profile === undefined) {
    return <div className="p-6 text-center text-sm text-ink-3">Loading credentials…</div>;
  }

  const missing = REQUIRED_SITES.filter(
    (site) =>
      !paused.has(site) &&
      !profile?.siteCredentials?.some((c) => c.site === site && c.hasCredentials),
  );
  if (missing.length > 0) return <MissingCredentialsBanner missing={missing} />;

  return <>{children}</>;
}
