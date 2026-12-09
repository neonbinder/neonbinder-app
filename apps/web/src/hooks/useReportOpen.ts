import { useEffect, useRef } from "react";

/**
 * NEO-771 — tells a parent when a component's dialog opens and closes, so the
 * parent can hold sibling triggers inert while it is up (Player Management's
 * MLB and football undo-link triggers). Reports `true` on open, and `false` on
 * close or when the component unmounts while open (a player switch), so a
 * sibling never stays inert.
 */
export function useReportOpen(open: boolean, onOpenChange?: (open: boolean) => void): void {
  const report = useRef(onOpenChange);
  useEffect(() => {
    report.current = onOpenChange;
  }, [onOpenChange]);
  useEffect(() => {
    if (!open) return;
    report.current?.(true);
    return () => report.current?.(false);
  }, [open]);
}
