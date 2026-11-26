import { createContext, useContext, useEffect, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import WizardFooter from "@/components/SetSelector/WizardFooter";

/**
 * NEO-681 — where a step's footer goes.
 *
 * The page owns one slot at the bottom of the wizard card. A step (or the
 * dialog it hosts, through `renderFooter`) draws a `<StepFooter>` anywhere in
 * its tree; it portals into the slot, so Back and Next are in the same place
 * on every step, and registers what Enter does.
 */

interface FooterHostValue {
  slot: HTMLElement | null;
  goBack: (() => void) | null;
  setEnter: (press: (() => void) | null) => void;
}

const FooterHostContext = createContext<FooterHostValue | null>(null);

export function FooterHostProvider({
  value,
  children,
}: {
  value: FooterHostValue;
  children: ReactNode;
}) {
  return <FooterHostContext.Provider value={value}>{children}</FooterHostContext.Provider>;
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
  children?: ReactNode;
}

export function StepFooter({ nextLabel, onNext, held, reason, onBack, first, nextRef, children }: StepFooterProps) {
  const host = useContext(FooterHostContext);
  if (!host) throw new Error("StepFooter needs a FooterHostProvider");
  const { setEnter, slot } = host;

  useEffect(() => {
    setEnter(held ? null : onNext);
    return () => setEnter(null);
  }, [held, onNext, setEnter]);

  if (!slot) return null;
  const back = first ? undefined : (onBack ?? host.goBack ?? undefined);
  return createPortal(
    <WizardFooter
      onBack={back}
      nextLabel={nextLabel}
      onNext={onNext}
      held={held}
      reason={reason}
      nextRef={nextRef}
    >
      {children}
    </WizardFooter>,
    slot,
  );
}
