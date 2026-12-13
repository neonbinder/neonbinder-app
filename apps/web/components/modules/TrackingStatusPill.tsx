import { describeTrackingStatus, type TrackingTone } from "@/lib/shipping/tracking-status";

/**
 * Pill colours per tone.
 *
 * All four foregrounds are theme roles (`text-ink-2`, `text-neon-*-text`), so
 * each is set once per mode in theme.css. The idle state sits on a filled chip
 * in `ink-2` rather than dim grey text on the bare page.
 */
export const TONE_CLASSES: Record<TrackingTone, string> = {
  idle: "border-control bg-raised/60 text-ink-2",
  moving: "border-neon-blue/60 bg-neon-blue/10 text-neon-blue-text",
  done: "border-neon-green/60 bg-neon-green/10 text-neon-green-text",
  warn: "border-neon-yellow/60 bg-neon-yellow/10 text-neon-yellow-text",
};

/**
 * The letter's status as a pill: words first, the tone a second channel, never
 * the only one (WCAG 1.4.1). Shared by Label History (the seller's row) and the
 * buyer's scan page (NEO-764), so the two can never word a status differently.
 * `status` is EasyPost's stored `tracker.status`, verbatim.
 */
export default function TrackingStatusPill({
  status,
  audience = "seller",
}: {
  status?: string;
  /** `buyer` words a problem for someone who cannot check USPS (NEO-764). */
  audience?: "seller" | "buyer";
}) {
  const described = describeTrackingStatus(status, audience);
  return (
    <span
      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_CLASSES[described.tone]}`}
    >
      {described.label}
    </span>
  );
}
