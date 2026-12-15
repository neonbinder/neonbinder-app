import { useId } from "react";
import { Link } from "react-router";
import { useQuery } from "convex/react";
import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { api } from "@/convex/_generated/api";
import PublicProfileEditor from "@/components/modules/PublicProfileEditor";
import { NEW_TAB_HINT } from "../../collection/final/binders/PrintShopLink";

export default function PublicProfilePanel() {
  // The SAVED username (never the one being typed): the link only points at a
  // page that exists. No saved username, or still loading: no link at all.
  const profile = useQuery(api.publicProfile.getMyPublicProfile);
  const savedUsername = profile?.username;
  const hintId = useId();

  return (
    <section className="space-y-6 p-6 border border-rule rounded-lg">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-xl font-semibold">Public Profile</h2>
        {savedUsername ? (
          <>
            <Link
              to={`/u/${savedUsername}`}
              target="_blank"
              rel="noopener"
              aria-describedby={hintId}
              className="inline-flex min-h-6 items-center gap-0.5 rounded-sm text-sm text-neon-blue-text underline underline-offset-2 hover:text-ink focus-outline"
            >
              View profile
              <ArrowTopRightOnSquareIcon
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
              />
            </Link>
            <span id={hintId} hidden>
              {NEW_TAB_HINT}
            </span>
          </>
        ) : null}
      </div>
      <PublicProfileEditor />
    </section>
  );
}
