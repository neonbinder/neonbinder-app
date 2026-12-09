import { useQuery } from "convex/react";
import { useParams } from "react-router";
import { api } from "@/convex/_generated/api";
import { Loading, PublicNotFound, Shell } from "@/components/modules/PublicShell";
import ScanTimeline, { sortScansOldestFirst } from "@/components/modules/ScanTimeline";
import TrackingStatusPill from "@/components/modules/TrackingStatusPill";
import { SCAN_PAGE_TOKEN_RE } from "@/lib/shipping/scan-page-link";

/**
 * NEO-764 — the buyer's scan page: `/track/<token>`, logged out, read-only.
 *
 * A seller sends this link in place of EasyPost's. It shows the letter's
 * status, one line on what USPS scans mean, and the scans (time, USPS's words,
 * town) read live from the label row the webhooks already fill. The answer
 * comes from `convex/publicTracking.ts`, which returns only those fields: no
 * name, address, tracking number, cost or weight, so nothing here can show one.
 *
 * The token is a bearer credential: it never reaches a log, a title or an
 * error, and a bad shape never reaches the query at all. Every dead end (a
 * mistyped link, an unknown token) is the same not-found screen. `noindex`
 * comes with the shared shell. The view is one URL with no state of its own,
 * so a refresh or a pasted link shows the same thing.
 */

/** What a buyer is told it is looking at. Adapted from Label History's seller line. */
function Expectation() {
  return (
    <p className="text-sm text-ink-2">
      USPS scans a letter as it moves through their sorting machines. The last scan is your own post office
      marking it <span className="font-medium">out for delivery</span>. No scan ever confirms the mailbox, so that
      one is the finish line.
    </p>
  );
}

export default function BuyerScanPage() {
  const { token = "" } = useParams<{ token: string }>();
  const wellFormed = SCAN_PAGE_TOKEN_RE.test(token);
  const page = useQuery(api.publicTracking.scanPage, wellFormed ? { token } : "skip");

  if (!wellFormed || page === null) {
    return (
      <Shell username="" title={null}>
        <PublicNotFound message="This link isn't quite right. Ask your seller to send it again." />
      </Shell>
    );
  }

  if (page === undefined) {
    return (
      <Shell username="">
        <Loading />
      </Shell>
    );
  }

  const scans = sortScansOldestFirst(page.scans);
  return (
    <Shell username="" title="Mail tracking">
      <article className="mx-auto flex max-w-xl flex-col gap-4 py-6">
        <h1 className="text-2xl font-bold">Your mail, tracked</h1>
        <div>
          <TrackingStatusPill status={page.status} />
        </div>
        <Expectation />
        {scans.length === 0 ? (
          <p className="text-sm text-ink-3">First scan usually lands the day it&apos;s mailed. Check back in a few days.</p>
        ) : (
          <ScanTimeline scans={scans} label="USPS scans" />
        )}
      </article>
    </Shell>
  );
}
