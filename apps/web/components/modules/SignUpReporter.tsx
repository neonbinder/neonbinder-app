import { useEffect, useRef } from "react";
import { useUser } from "@clerk/clerk-react";
import { useConvexAuth, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";

/** A Clerk account made within this window counts as a sign-up. */
export const SIGN_UP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * NEO-787: reports one `sign_up` usage event per page load when the signed-in
 * Clerk account is under 24 hours old. Renders nothing. Fire and forget: the
 * mutation's failure never reaches the page.
 */
export default function SignUpReporter(): null {
  const { isAuthenticated } = useConvexAuth();
  const { isLoaded, isSignedIn, user } = useUser();
  const record = useMutation(api.usageEvents.record);
  const sent = useRef(false);
  const createdAt = user?.createdAt ? new Date(user.createdAt).getTime() : null;

  useEffect(() => {
    if (sent.current || !isAuthenticated || !isLoaded || !isSignedIn || createdAt === null) return;
    if (Date.now() - createdAt >= SIGN_UP_WINDOW_MS) return;
    sent.current = true;
    void record({ event: "sign_up" }).catch(() => {});
  }, [isAuthenticated, isLoaded, isSignedIn, createdAt, record]);

  return null;
}
