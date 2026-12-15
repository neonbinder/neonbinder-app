import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent } from "react";
import QrScanner from "qr-scanner";
import DialogFrame, { trapTab } from "@/components/modules/DialogFrame";
import NeonButton from "@/components/modules/NeonButton";
import { inertBackground } from "@/lib/dom/inert-background";
import { parseScannedLink, type ScannedLink } from "@/lib/sale/sticker-link";

export const NO_CAMERA = "Couldn't start the camera. Check that this page may use it, then try again.";

/**
 * The camera scanner, moved out of the sale page (NEO-831). It reads a QR and
 * hands `parseScannedLink`'s answer to `onScan`: a sticker (either link form)
 * or an old dollar-value `?amt=` code. Anything else keeps today's notice.
 * A dialog (never in the URL): Escape or Cancel closes it and focus goes back
 * to the button that opened it.
 */
export default function QrScannerModal({
  isOpen,
  onClose,
  onScan,
  opener,
}: {
  isOpen: boolean;
  onClose: () => void;
  onScan: (link: ScannedLink) => void;
  /** The button that opened this: focus goes back to it. */
  opener?: { current: HTMLElement | null };
}) {
  if (!isOpen) return null;
  return <Scanner onClose={onClose} onScan={onScan} opener={opener} />;
}

function Scanner({
  onClose,
  onScan,
  opener,
}: {
  onClose: () => void;
  onScan: (link: ScannedLink) => void;
  opener?: { current: HTMLElement | null };
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // Debounces the failure notice. The scanner re-decodes the same code many
  // times a second, and without this the 2s message would re-arm on every
  // frame and never clear while the code stayed in view.
  const reportedRef = useRef(false);
  // A scan closes the scanner; the frames still in flight must not scan again.
  const doneRef = useRef(false);
  const [status, setStatus] = useState<string | null>(null);

  const scanned = useEffectEvent((link: ScannedLink) => onScan(link));
  const close = useEffectEvent(() => onClose());

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scanner = new QrScanner(
      video,
      (result) => {
        if (doneRef.current) return;
        const link = parseScannedLink(result.data);
        if (link) {
          doneRef.current = true;
          scanned(link);
          close();
          return;
        }

        try {
          new URL(result.data); // validate it's a URL
        } catch {
          return; // not a URL, ignore
        }

        // A URL that is neither a sticker nor an `amt` is as far as we go (NEO-154):
        // never a server fetch of a foreign link (that was a request-forgery primitive).
        if (reportedRef.current) return;
        reportedRef.current = true;
        setStatus("No amount found in QR code");
        timer = setTimeout(() => {
          setStatus(null);
          reportedRef.current = false;
        }, 2000);
      },
      {
        preferredCamera: "environment",
        highlightScanRegion: true,
      },
    );

    void scanner.start().catch(() => {
      // No camera or no permission: the dialog stays, Cancel still closes it, and the status line says why.
      setStatus(NO_CAMERA);
    });

    return () => {
      if (timer) clearTimeout(timer);
      scanner.stop();
      scanner.destroy();
    };
  }, []);

  useEffect(() => {
    const back = opener?.current ?? null;
    const release = scrimRef.current ? inertBackground(scrimRef.current) : () => {};
    cancelRef.current?.focus();
    return () => {
      // Released before focus goes back: an inert element cannot take it.
      release();
      if (back?.isConnected) back.focus();
    };
  }, [opener]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    trapTab(event, scrimRef.current, { holdWhenEmpty: true });
  };

  return (
    <DialogFrame
      labelledBy={titleId}
      scrimClassName="fixed inset-0 z-[60] flex flex-col bg-surface text-ink outline-none"
      panelClassName="flex min-h-0 flex-1 flex-col"
      scrimRef={scrimRef}
      scrimProps={{ tabIndex: -1, onKeyDown }}
    >
      <div className="flex items-center justify-between p-4">
        <h2 id={titleId} className="text-lg font-semibold text-ink">
          Scan a card
        </h2>
        <NeonButton ref={cancelRef} variant="negative" type="button" onClick={onClose}>
          Cancel
        </NeonButton>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
      </div>
      <p role="status" className="min-h-12 px-4 py-3 text-center text-sm text-ink">
        {status}
      </p>
    </DialogFrame>
  );
}
