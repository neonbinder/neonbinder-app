import { deliveryProgress, type StopState } from "@/lib/shipping/delivery-progress";

/**
 * NEO-764 — the buyer's progress rail: four stops on one lit line, Label bought
 * to Out for delivery. A picture of the status and the scan count (see
 * `deliveryProgress`), never a promise of when the next stop comes.
 *
 * Words carry the state (an ordered list, each stop's state said aloud, the
 * current one marked `aria-current="step"`); the colour is a second channel.
 * Passed stops are neon green with a check. A problem status (`problem`) paints
 * only the current stop in the status pill's warn yellow, with a "!", and leaves
 * the rest as it is. The current stop also wears a solid ring that does not move
 * (the halo is a glow, gone in light), so done and current differ in every mode.
 * The line to a reached stop is lit; the rest stays unlit. Only the halo on a
 * current stop moves, a few beats and not on the last stop, and not under
 * reduced motion.
 */

const STATE_WORDS: Record<StopState, string> = { done: "done", current: "current", upcoming: "not yet" };

/** The halo is a glow in dark; light draws it as a hard ring instead (`--glow` is 0 on paper). */
const LIT_LINE = "bg-neon-green-text shadow-[0_0_8px_rgb(0_213_88/calc(0.6*var(--glow)))]";

function Marker({ state, problem, last }: { state: StopState; problem: boolean; last: boolean }) {
  const warn = problem && state === "current";
  if (state === "upcoming") {
    return <span aria-hidden="true" className="relative z-10 h-7 w-7 rounded-full border-2 border-control bg-surface" />;
  }
  return (
    <span aria-hidden="true" className="relative z-10 flex h-7 w-7 items-center justify-center">
      {state === "current" && (
        <span
          className={`absolute -inset-1.5 rounded-full ${warn ? "bg-neon-yellow/25" : "bg-neon-green/25"} ${last ? "" : "motion-safe:animate-[pulse_2s_ease-in-out_2]"}`}
        />
      )}
      <span
        className={`relative flex h-7 w-7 items-center justify-center rounded-full ${
          warn
            ? "bg-neon-yellow text-on-neon-yellow shadow-[0_0_12px_rgb(255_230_0/calc(0.7*var(--glow)))]"
            : "bg-neon-green text-on-neon-green shadow-[0_0_12px_rgb(0_213_88/calc(0.7*var(--glow)))]"
        } ${
          state === "current"
            ? `ring-2 ring-offset-2 ring-offset-panel ${warn ? "ring-neon-yellow-text" : "ring-neon-green-text"}`
            : ""
        }`}
      >
        {warn ? (
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <path d="M8 3.5v5" />
            <path d="M8 12.2v.1" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 16 16"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
        )}
      </span>
    </span>
  );
}

export default function DeliveryRail({
  status,
  scanCount,
  problem,
}: {
  status?: string;
  scanCount: number;
  /** The status is one the buyer should ask the seller about (tone `warn`). */
  problem: boolean;
}) {
  const stops = deliveryProgress(status, scanCount);
  return (
    <ol role="list" aria-label="Delivery progress" className="grid grid-cols-4">
      {stops.map((stop, index) => (
        <li
          key={stop.label}
          aria-current={stop.state === "current" ? "step" : undefined}
          className="relative flex flex-col items-center gap-2.5 text-center"
        >
          {index > 0 && (
            <span
              aria-hidden="true"
              className={`absolute right-1/2 top-3.5 h-0.5 w-full -translate-y-1/2 rounded-full ${
                stop.state === "upcoming" ? "bg-rule-strong" : LIT_LINE
              }`}
            />
          )}
          <Marker state={stop.state} problem={problem} last={index === stops.length - 1} />
          <span
            className={`w-full min-w-0 text-[0.6875rem] leading-snug [overflow-wrap:anywhere] hyphens-auto min-[360px]:px-0.5 min-[360px]:text-xs sm:px-2 sm:text-sm ${
              stop.state === "upcoming" ? "text-ink-3" : stop.state === "current" ? "font-semibold text-ink" : "text-ink-2"
            }`}
          >
            {stop.label}
            <span className="sr-only">, {STATE_WORDS[stop.state]}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
