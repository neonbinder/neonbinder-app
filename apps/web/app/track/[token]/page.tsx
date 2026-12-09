import { useState } from "react";
import { useQuery } from "convex/react";
import { useParams } from "react-router";
import { api } from "@/convex/_generated/api";
import { Loading, PublicNotFound, Shell } from "@/components/modules/PublicShell";
import ScanTimeline, { sortScansOldestFirst } from "@/components/modules/ScanTimeline";
import TrackingStatusPill from "@/components/modules/TrackingStatusPill";
import { SCAN_PAGE_TOKEN_RE } from "@/lib/shipping/scan-page-link";
import { describeTrackingStatus } from "@/lib/shipping/tracking-status";

/**
 * NEO-764 — the buyer's scan page: `/track/<token>`, logged out, read-only.
 *
 * A seller sends this link in place of EasyPost's. It shows the letter's
 * status, the scans (time, USPS's words, town) and one note
 * on what USPS scans mean, read live from the label row the webhooks already
 * fill. The answer comes from `convex/publicTracking.ts`, which returns only
 * those fields, plus the seller's public store name and logo and the day the
 * label was bought: no recipient, address, tracking number, cost or weight, so
 * nothing here can show one.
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
    <p className="text-sm text-ink-3">
      Heads up: USPS scans letters in their sorting machines, not at your mailbox. Once your post office marks it{" "}
      <span className="font-medium">out for delivery</span>, that&apos;s the last scan you&apos;ll get. Go check the
      mailbox!
    </p>
  );
}

/**
 * Which envelope this is, for a buyer waiting on several: the seller's store
 * (name and round logo, as the shell shows a collector) and the day the label
 * was bought. Plain text, never a link: the page's only links stay the shell's.
 * The name sits beside the logo, so the logo is decorative. A profile with no
 * photo gets the initial in a circle, like the shell's. `seller` is absent when
 * the seller has no public profile, and then only the date shows.
 */
function Envelope({
  seller,
  purchasedAt,
}: {
  seller?: { name: string; photoUrl?: string };
  purchasedAt: number;
}) {
  const bought = new Date(purchasedAt);
  // A logo that fails to load (a dead address) falls back to the initial, so the
  // row never keeps an empty gap. Keyed on the address, so a new one gets a try.
  const [failedLogo, setFailedLogo] = useState<string | undefined>(undefined);
  const showLogo = seller?.photoUrl !== undefined && seller.photoUrl !== failedLogo;
  return (
    <div className="flex flex-col gap-1">
      {seller && (
        <p className="flex min-w-0 items-center gap-2">
          {showLogo ? (
            <img
              src={seller.photoUrl}
              alt=""
              onError={() => setFailedLogo(seller.photoUrl)}
              className="h-8 w-8 shrink-0 rounded-full object-cover"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-raised text-sm font-bold"
            >
              {Array.from(seller.name)[0]?.toUpperCase() ?? ""}
            </span>
          )}
          <span className="sr-only">Sent by </span>
          <span className="min-w-0 break-words font-semibold">{seller.name}</span>
        </p>
      )}
      <p className="text-sm text-ink-2">
        Label bought{" "}
        <time dateTime={bought.toISOString()}>{bought.toLocaleDateString(undefined, { dateStyle: "medium" })}</time>
      </p>
    </div>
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

export default function BuyerScanPage() {
  const { token = "" } = useParams<{ token: string }>();
  const wellFormed = SCAN_PAGE_TOKEN_RE.test(token);
  const page = useQuery(api.publicTracking.scanPage, wellFormed ? { token } : "skip");

  if (!wellFormed || page === null) {
    return (
      <Shell username="" title="Can't find that envelope" narrow>
        <PublicNotFound
          title="Can't find that envelope"
          message="This link isn't quite right. Ask your seller to send it again."
        />
      </Shell>
    );
  }

  if (page === undefined) {
    return (
      <Shell username="" narrow>
        <Loading />
      </Shell>
    );
  }

  const scans = sortScansOldestFirst(page.scans);
  const described = describeTrackingStatus(page.status, "buyer");
  const problem = described.tone === "warn";
  return (
    <Shell username="" title="Mail tracking" narrow>
      <article className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">{problem ? "Your envelope hit a snag" : "Your cards are in the mail"}</h1>
        <Envelope seller={page.seller} purchasedAt={page.purchasedAt} />
        <p>
          <span className="sr-only">Status: </span>
          <TrackingStatusPill status={page.status} audience="buyer" />
        </p>
        <StatusAnnouncer text={described.label} />
        {scans.length === 0 ? (
          !problem && (
            <p className="text-sm text-ink-2">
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
