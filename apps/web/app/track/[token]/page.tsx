import { useState } from "react";
import { useQuery } from "convex/react";
import { useParams } from "react-router";
import { api } from "@/convex/_generated/api";
import { Loading, PublicNotFound, Shell } from "@/components/modules/PublicShell";
import ScanTimeline, { sortScansOldestFirst, type TimelineScan } from "@/components/modules/ScanTimeline";
import TrackingStatusPill from "@/components/modules/TrackingStatusPill";
import { SCAN_PAGE_TOKEN_RE } from "@/lib/shipping/scan-page-link";
import { describeTrackingStatus, formatScanPlace, formatScanTime, glossScanMessage } from "@/lib/shipping/tracking-status";

/**
 * NEO-764 — the buyer's scan page: `/track/<token>`, logged out, read-only.
 *
 * A seller sends this link in place of EasyPost's. It shows the letter's
 * status, its latest scan, the scans (time, USPS's words, town) and one note
 * on what USPS scans mean, read live from the label row the webhooks already
 * fill. The answer comes from `convex/publicTracking.ts`, which returns only
 * those fields: no name, address, tracking number, cost or weight, so nothing
 * here can show one.
 *
 * The token is a bearer credential: it never reaches a log, a title or an
 * error, and a bad shape never reaches the query at all. Every dead end (a
 * mistyped link, an unknown token) is the same not-found screen. `noindex`
 * comes with the shared shell. The view is one URL with no state of its own,
 * so a refresh or a pasted link shows the same thing.
 */

/** What a buyer is told it is looking at, after the scans. Not shown for a problem. */
function Expectation() {
  return (
    <p className="text-sm text-ink-2">
      Heads up: USPS scans letters in their sorting machines, not at your mailbox. Once your post office marks it{" "}
      <span className="font-medium">out for delivery</span>, that&apos;s the last scan you&apos;ll get. Go check the
      mailbox!
    </p>
  );
}

/**
 * Says the new status aloud when it changes while the page is open (a webhook
 * landing a scan), never on the first load: the page's own reading covers that.
 * The region is mounted empty and filled on a change.
 */
function StatusAnnouncer({ text }: { text: string }) {
  const [seen, setSeen] = useState(text);
  const [announcement, setAnnouncement] = useState("");
  if (text !== seen) {
    setSeen(text);
    setAnnouncement(text);
  }
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {announcement}
    </div>
  );
}

/** The newest scan in one line, worded as Label History words its "Latest scan". */
function LatestScan({ scan }: { scan: TimelineScan }) {
  const place = formatScanPlace(scan);
  return (
    <p className="text-sm text-ink-2">
      <span className="text-ink-3">Latest scan: </span>
      {glossScanMessage(scan.message)}
      {place && (
        <>
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, </span>
          {place}
        </>
      )}
      <span aria-hidden="true"> · </span>
      <span className="sr-only">, </span>
      <time dateTime={new Date(scan.at).toISOString()}>{formatScanTime(scan.at)}</time>
    </p>
  );
}

export default function BuyerScanPage() {
  const { token = "" } = useParams<{ token: string }>();
  const wellFormed = SCAN_PAGE_TOKEN_RE.test(token);
  const page = useQuery(api.publicTracking.scanPage, wellFormed ? { token } : "skip");

  if (!wellFormed || page === null) {
    return (
      <Shell username="" title="Can't find that envelope">
        <PublicNotFound
          title="Can't find that envelope"
          message="This link isn't quite right. Ask your seller to send it again."
        />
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
  const newest = scans.length > 0 ? scans[scans.length - 1] : undefined;
  const described = describeTrackingStatus(page.status, "buyer");
  const problem = described.tone === "warn";
  return (
    <Shell username="" title="Mail tracking">
      <article className="mx-auto flex max-w-xl flex-col gap-4 py-6">
        <h1 className="text-2xl font-bold">Your cards are in the mail</h1>
        <p>
          <span className="sr-only">Status: </span>
          <TrackingStatusPill status={page.status} audience="buyer" />
        </p>
        <StatusAnnouncer text={described.label} />
        {newest && <LatestScan scan={newest} />}
        {scans.length === 0 ? (
          !problem && (
            <p className="text-sm text-ink-3">
              No scans yet. USPS usually scans a letter within a day or two of mailing. Check back tomorrow!
            </p>
          )
        ) : (
          <div className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold">Every scan</h2>
            <ScanTimeline scans={scans} label="USPS scans" />
          </div>
        )}
        {!problem && <Expectation />}
      </article>
    </Shell>
  );
}
