import { CheckCircleIcon } from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";

/**
 * NEO-759 — "Report to our crew" on the logged-out demo (the dashboard's
 * Sync status and the Inventory Sync status tab, both on fake data). Sends
 * nothing: it flips the button to "Reported to our crew" so the state can be
 * seen, and focus follows it onto that line, as the real report's does
 * (`ReportToCrew`). Its state is its own, so it holds as long as the set it
 * sits under is drawn.
 */
export default function DemoReport({ setLabel, marketplace }: { setLabel: string; marketplace: string }) {
  const [reported, setReported] = useState(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  // Armed by a press, spent on the render it brings: the pressed button is gone by then, so focus goes to the line that replaced it.
  const focusStatus = useRef(false);
  useEffect(() => {
    if (!focusStatus.current) return;
    focusStatus.current = false;
    statusRef.current?.focus();
  });
  if (reported) {
    return (
      <p
        ref={statusRef}
        tabIndex={-1}
        role="status"
        className="mt-2 flex items-center gap-2 rounded-sm text-sm font-semibold text-neon-green-text focus-outline"
      >
        <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
        <span>
          Reported to our crew
          <span className="sr-only">
            {" "}
            about {setLabel} on {marketplace}
          </span>
        </span>
      </p>
    );
  }
  return (
    <div className="mt-2">
      <NeonButton
        variant="secondary"
        outline
        size="2"
        className="max-sm:min-h-11"
        onClick={() => {
          focusStatus.current = true;
          setReported(true);
        }}
      >
        Report to our crew
        <span className="sr-only">
          {" "}
          about {setLabel} on {marketplace}
        </span>
      </NeonButton>
    </div>
  );
}
