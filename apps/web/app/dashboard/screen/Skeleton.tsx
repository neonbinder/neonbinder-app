/**
 * NEO-845 — the quiet, still blocks a dashboard section wears until its own
 * data has answered. Roles only (`bg-raised`), no motion, hidden from a
 * reader: the page says "Loading your dashboard." once (`DashboardScreen`'s
 * one status line) instead of a live region per section. Each is only as tall
 * as its section needs to be when it is certain to show, and modest where the
 * section may turn out empty, so a skeleton that goes away moves little.
 */

/** One block the size of what is coming. */
export function Pending({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`rounded-2xl bg-raised ${className}`} />;
}

/** One blank line of text, as tall as the line it stands for. */
export function PendingLine({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`rounded-md bg-raised ${className}`} />;
}

/** The shelf's blank spines, as the page's old whole-screen placeholder drew them. */
export function PendingSpines() {
  return (
    <div aria-hidden="true" className="flex h-56 items-end gap-2 border-b-4 border-rule px-2">
      {[58, 50, 62, 46, 54].map((w, i) => (
        <div key={i} className="h-48 rounded-t-md bg-raised" style={{ width: w }} />
      ))}
    </div>
  );
}
