import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import WizardFooter from "@/components/SetSelector/WizardFooter";

/**
 * NEO-681 — where a step's footer goes.
 *
 * The page owns one slot at the bottom of the wizard card. A step (or the
 * dialog it hosts, through `renderFooter`) draws a `<StepFooter>` anywhere in
 * its tree; it portals into the slot, so Back and Next are in the same place
 * on every step, and registers what Enter does.
 *
 * Two footers can be mounted at once: a step that hosts a dialog draws its
 * own (`fallback`) for the moments the dialog is not on screen (a refusal, a
 * message, "nothing to reconcile"), and the dialog draws another through
 * `renderFooter`. The host shows exactly one, the dialog's while it is there.
 */

interface FooterHostBase {
  slot: HTMLElement | null;
  goBack: (() => void) | null;
  setEnter: (press: (() => void) | null) => void;
  /** NEO-724 — the wizard's Next is waiting on a slow read: the footer's Next is `aria-busy`. */
  nextBusy?: boolean;
}

interface FooterHostValue extends FooterHostBase {
  /** The footer that is drawn right now. */
  activeId: string | null;
  claim: (id: string, rank: number) => () => void;
}

const FooterHostContext = createContext<FooterHostValue | null>(null);

interface Claim {
  id: string;
  rank: number;
}

export function FooterHostProvider({
  value,
  children,
}: {
  value: FooterHostBase;
  children: ReactNode;
}) {
  const [claims, setClaims] = useState<readonly Claim[]>([]);
  const claim = useCallback((id: string, rank: number) => {
    setClaims((prev) => [...prev.filter((c) => c.id !== id), { id, rank }]);
    return () => setClaims((prev) => prev.filter((c) => c.id !== id));
  }, []);
  // The highest rank wins; among equals, the latest to mount.
  const activeId = claims.reduce<Claim | null>((best, c) => (!best || c.rank >= best.rank ? c : best), null)?.id ?? null;
  const { slot, goBack, setEnter, nextBusy } = value;
  const merged = useMemo<FooterHostValue>(
    () => ({ slot, goBack, setEnter, nextBusy, activeId, claim }),
    [slot, goBack, setEnter, nextBusy, activeId, claim],
  );
  return <FooterHostContext.Provider value={merged}>{children}</FooterHostContext.Provider>;
}

export interface StepFooterProps {
  nextLabel: string;
  onNext: () => void;
  held?: boolean;
  reason?: ReactNode;
  /** Replaces the wizard's own Back (a hosted dialog's discard guard goes first). */
  onBack?: () => void;
  /** Hide Back, as on the first step. */
  first?: boolean;
  nextRef?: Ref<HTMLButtonElement>;
  /** A step that can be passed over: a pink button just before Next. */
  skip?: { label?: string; onSkip: () => void };
  /**
   * The step's own footer, for the moments the dialog it hosts is not on
   * screen. Yields to any other footer that is mounted.
   */
  fallback?: boolean;
  children?: ReactNode;
}

export function StepFooter({
  nextLabel,
  onNext,
  held,
  reason,
  onBack,
  first,
  nextRef,
  skip,
  fallback,
  children,
}: StepFooterProps) {
  const host = useContext(FooterHostContext);
  if (!host) throw new Error("StepFooter needs a FooterHostProvider");
  const { setEnter, slot, claim, activeId } = host;
  const id = useId();
  const active = activeId === id;
  const rank = fallback ? 0 : 1;

  useLayoutEffect(() => claim(id, rank), [claim, id, rank]);

  useEffect(() => {
    if (!active) return;
    setEnter(held ? null : onNext);
    return () => setEnter(null);
  }, [active, held, onNext, setEnter]);

  if (!slot || !active) return null;
  const back = first ? undefined : (onBack ?? host.goBack ?? undefined);
  return createPortal(
    <WizardFooter
      onBack={back}
      nextLabel={nextLabel}
      onNext={onNext}
      held={held}
      busy={host.nextBusy}
      reason={reason}
      nextRef={nextRef}
      skip={skip}
    >
      {children}
    </WizardFooter>,
    slot,
  );
}
