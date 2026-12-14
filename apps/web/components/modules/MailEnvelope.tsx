import { useId, useState } from "react";
import { formatScanPlace } from "@/lib/shipping/tracking-status";

/**
 * NEO-764 — the buyer's hero: the letter itself. A white envelope with an
 * airmail edge in the two brand neons, lit like the tracking share preview
 * (`/og/label.png`) in dark and standing on a hard cyan offset in light.
 *
 * It is paper, so it paints with the paper roles in both modes. Nothing on it is
 * an address: the data has none, so the address area says only "Your cards" over
 * two writing lines. What it does show is real:
 * - top left, the return address: the seller's store (round logo and name,
 *   as the shell shows a collector; the initial in a circle with no photo or a
 *   dead one), with a hidden "Sent by" ahead of the name. `seller` is absent
 *   when the seller has no public profile, and then the corner is empty.
 * - top right, a stamp carrying the NeonBinder mark, and once USPS has scanned
 *   the letter a round postmark over its edge: the first scan's town and day.
 * - bottom left, the day the label was bought, as plain text (NEO-810: an order
 *   that is on no label has none, so the line is left out).
 * Everything drawn (stamp, postmark, address lines) is decorative and hidden
 * from readers; the page's words are the same without it.
 */

const AIRMAIL_EDGE =
  "repeating-linear-gradient(135deg, var(--neon-green) 0 14px, var(--paper) 14px 22px, var(--neon-blue) 22px 36px, var(--paper) 36px 44px)";

/** The lit edge in dark; `--glow` is 0 in light, where the offset shadow takes over. */
const EDGE_GLOW = "drop-shadow(0 0 16px rgb(0 213 88 / calc(0.35 * var(--glow))))";

function Stamp() {
  return (
    <span aria-hidden="true" className="relative block h-[3.5625rem] w-[2.625rem] shrink-0 bg-neon-green sm:h-[4.125rem] sm:w-12">
      {/* The perforated edge: paper dots cut into the green. */}
      <span className="absolute inset-0 border-[3px] border-dotted border-paper" />
      <span className="absolute inset-1.5 flex items-center justify-center border border-on-neon-green/70">
        <span className="brand-mark-mask block h-6 w-6 text-on-neon-green sm:h-[1.6875rem] sm:w-[1.6875rem]" />
      </span>
    </span>
  );
}

/** Wavy cancellation lines and a ring with the town round the top and the day in the middle. */
function Postmark({ place, at }: { place: string; at: number }) {
  const arc = useId().replace(/[^a-zA-Z0-9]/g, "");
  const date = new Date(at);
  const day = date.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toUpperCase();
  const year = date.toLocaleDateString(undefined, { year: "numeric" });
  // The town runs along the top of the ring: the longer the name, the smaller the type.
  const size = Math.max(5.5, Math.min(9, 112 / Math.max(place.length, 1) / 0.68));
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 170 100"
      className="pointer-events-none absolute right-0 top-0 h-[6.2rem] w-[10.5rem] -rotate-6 text-on-paper/75 mix-blend-multiply sm:h-[7rem] sm:w-[11.9rem] @max-[15rem]:h-auto @max-[15rem]:w-[55%]"
      fill="none"
      stroke="currentColor"
    >
      <circle cx="92" cy="50" r="44" strokeWidth="2.5" />
      <circle cx="92" cy="50" r="31" strokeWidth="1" />
      {[28, 44, 60, 76].map((y) => (
        <path key={y} d={`M138 ${y} q9 -7 18 0 t12 0`} strokeWidth="2" strokeLinecap="round" />
      ))}
      {place && (
        <>
          <path id={arc} d="M 55 50 A 37 37 0 0 1 129 50" stroke="none" />
          <text fill="currentColor" stroke="none" fontSize={size} fontWeight="700" letterSpacing="0.4" textAnchor="middle">
            <textPath href={`#${arc}`} startOffset="50%">
              {place}
            </textPath>
          </text>
        </>
      )}
      <text x="92" y="52" fill="currentColor" stroke="none" fontSize="14" fontWeight="800" textAnchor="middle">
        {day}
      </text>
      <text x="92" y="65" fill="currentColor" stroke="none" fontSize="9" fontWeight="600" textAnchor="middle">
        {year}
      </text>
    </svg>
  );
}

export default function MailEnvelope({
  seller,
  purchasedAt,
  firstScan,
}: {
  seller?: { name: string; photoUrl?: string };
  purchasedAt?: number;
  /** The oldest scan, once there is one: the postmark's town and day. */
  firstScan?: { at: number; city?: string; state?: string };
}) {
  const bought = purchasedAt === undefined ? undefined : new Date(purchasedAt);
  // A logo that fails to load (a dead address) falls back to the initial, so the
  // corner never keeps an empty gap. Keyed on the address, so a new one gets a try.
  const [failedLogo, setFailedLogo] = useState<string | undefined>(undefined);
  const showLogo = seller?.photoUrl !== undefined && seller.photoUrl !== failedLogo;
  return (
    <div
      className="rounded-lg p-1.5 shadow-offset"
      style={{ backgroundImage: AIRMAIL_EDGE, filter: EDGE_GLOW }}
    >
      {/* The envelope measures itself in rem, so large text, not just a small phone, is what tips the corner:
          once the row is under 15rem the stamp takes its own line and the store's name drops below it,
          where the postmark (sized to the row there) can't reach. */}
      <div className="@container flex min-h-[15rem] flex-col overflow-hidden rounded-md bg-paper p-4 text-on-paper sm:min-h-[16.5rem] sm:p-5">
        <div className="relative flex items-start justify-between gap-3 @max-[15rem]:flex-col-reverse @max-[15rem]:items-stretch">
          {seller ? (
            <p className="flex min-w-0 max-w-[calc(100%-8.5rem)] items-center gap-2 sm:max-w-[calc(100%-9.5rem)] @max-[15rem]:max-w-full @max-[15rem]:flex-wrap">
              {showLogo ? (
                <img
                  src={seller.photoUrl}
                  alt=""
                  onError={() => setFailedLogo(seller.photoUrl)}
                  className="h-9 w-9 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-on-paper text-sm font-bold text-paper"
                >
                  {Array.from(seller.name)[0]?.toUpperCase() ?? ""}
                </span>
              )}
              <span className="sr-only">Sent by </span>
              <span className="min-w-0 break-words text-sm font-semibold leading-tight">{seller.name}</span>
            </p>
          ) : (
            <span />
          )}
          <div className="@max-[15rem]:self-end">
            <Stamp />
            {firstScan && <Postmark place={formatScanPlace(firstScan)} at={firstScan.at} />}
          </div>
        </div>
        <div aria-hidden="true" className="my-auto flex flex-col gap-3 py-5 pl-[12%]">
          <p className="text-xl font-semibold sm:text-2xl">Your cards</p>
          <span className="block h-px bg-on-paper/25" />
          <span className="block h-px bg-on-paper/25" />
        </div>
        {bought && (
          <p className="text-xs text-on-paper/70">
            Label bought{" "}
            <time dateTime={bought.toISOString()}>{bought.toLocaleDateString(undefined, { dateStyle: "medium" })}</time>
          </p>
        )}
      </div>
    </div>
  );
}
