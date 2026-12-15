import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useLocation, useNavigate, useParams, Link } from "react-router";
import { api } from "@/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import NeonButton from "@/components/modules/NeonButton";
import { ForceDark } from "@/components/primitives/ForceDark";
import NoticeLine, { type Notice } from "@/app/collection/prototypes/p1/notice";
import { playerNames, setAndVariant } from "@/app/collection/final/data/labels";
import { useNoticeHold } from "@/app/collection/final/statusLine";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import { paymentLinks, type PayMethod } from "@/lib/sale/payment-links";
import { parseScannedLink, type ScannedLink } from "@/lib/sale/sticker-link";
import PaySheet from "./PaySheet";
import QrScannerModal from "./QrScannerModal";
import Receipt from "./Receipt";
import SaleFooter from "./SaleFooter";
import StackDock from "./StackDock";
import StackRow, { type RowView } from "./StackRow";
import {
  formatDollars,
  offerTooLow,
  rowKey,
  stackTotals,
  useSaleStack,
  type PricedRow,
  type Receipt as ReceiptData,
  type ReceiptAnswer,
  type ReceiptLine,
  type StackRow as StackRowData,
} from "./useSaleStack";

type Profile = NonNullable<FunctionReturnType<typeof api.publicProfile.getPublicProfileByUsername>>;

/** How long a removal can be taken back (the collection page's own toast time). */
const NOTICE_MS = 10_000;

/**
 * NEO-356: a seller's storefront page, dark in both modes. The seller's own
 * brand colours go on the header band only; every button is a NeonButton on
 * this dark ground, so the page keeps that ground whatever the visitor's
 * mode. `data-theme="dark"` on each root scopes the dark roles
 * (app/theme.css) to the page, and `ForceDark` holds the whole document dark
 * while the page is up, so the scanner and the pay sheet, which render outside
 * the page's root, are dark too.
 *
 * NEO-831: the page is the buyer's stack at a card show. Jason: "show the
 * actual cards in the cart as they scan", with prices live and rounded.
 */
export default function SalePage() {
  const { username } = useParams<{ username: string }>();
  const profile = useQuery(api.publicProfile.getPublicProfileByUsername, {
    username: username!,
  });

  if (profile === undefined) {
    return (
      <ForceDark>
        <div data-theme="dark" className="min-h-screen flex items-center justify-center bg-surface">
          <div className="w-8 h-8 rounded-full border-2 border-ink border-t-transparent animate-spin motion-reduce:animate-none" />
        </div>
      </ForceDark>
    );
  }

  if (profile === null) {
    return (
      <ForceDark>
        <div
          data-theme="dark"
          className="min-h-screen flex flex-col items-center justify-center gap-4 text-ink px-6 text-center bg-surface"
        >
          <h1 className="text-2xl font-bold">Profile not found</h1>
          <p className="text-ink-3">
            Create yours at{" "}
            <Link to="/" className="underline text-ink hover:opacity-80">
              NeonBinder
            </Link>
            .
          </p>
        </div>
      </ForceDark>
    );
  }

  // Keyed by seller: a rename redirect lands on the new name's own stack.
  return (
    <ForceDark>
      <SaleStack key={profile.username} username={username!} profile={profile} />
    </ForceDark>
  );
}

function SaleStack({ username, profile }: { username: string; profile: Profile }) {
  const location = useLocation();
  const navigate = useNavigate();
  const convex = useConvex();
  const record = useMutation(api.inPersonSales.record);
  const stack = useSaleStack(username);
  const { rows, addSticker, addExtra, removeRow, restoreRow } = stack;

  const stackPath = `/u/${username}/sale`;
  const view = new URLSearchParams(location.search).get("view");

  const [scannerOpen, setScannerOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const scanRef = useRef<HTMLButtonElement>(null);
  const payRef = useRef<HTMLButtonElement>(null);

  // ── live cards ───────────────────────────────────────────────────────────
  const tokens = useMemo(
    () => rows.flatMap((r) => (r.kind === "sticker" ? [r.token] : [])),
    [rows],
  );
  const liveStack = useQuery(api.inPersonSales.stack, tokens.length > 0 ? { username, tokens } : "skip");
  // The last answer stays on screen while a new one loads, so a scan never blanks the rows.
  const [lastStack, setLastStack] = useState(liveStack);
  if (liveStack !== undefined && liveStack !== lastStack) setLastStack(liveStack);
  const byToken = useMemo(() => new Map((lastStack ?? []).map((e) => [e.token, e])), [lastStack]);
  const byTokenRef = useRef(byToken);
  useEffect(() => {
    byTokenRef.current = byToken;
  }, [byToken]);

  const { views, priced, waiting } = useMemo(() => {
    const views: RowView[] = [];
    const priced: PricedRow[] = [];
    let waiting = false;
    for (const row of rows) {
      if (row.kind === "extra") {
        const p: PricedRow = { key: row.id, sticker: false, listCents: row.cents, quantity: 1 };
        priced.push(p);
        views.push({ kind: "extra", key: row.id, cents: row.cents });
        continue;
      }
      const entry = byToken.get(row.token);
      if (!entry) {
        waiting = true;
        views.push({ kind: "loading", key: row.token });
      } else if (entry.state === "elsewhere") {
        views.push({ kind: "elsewhere", key: row.token, token: row.token, username: entry.username });
      } else if (entry.state === "gone" || Math.min(row.quantity, entry.available) < 1) {
        views.push({ kind: "gone", key: row.token });
      } else {
        const quantity = Math.min(row.quantity, entry.available);
        priced.push({ key: row.token, sticker: true, listCents: Math.round(entry.dollars * 100), quantity });
        views.push({ kind: "card", key: row.token, entry, quantity, cents: 0 });
      }
    }
    return { views, priced, waiting };
  }, [rows, byToken]);

  const totals = useMemo(() => stackTotals(priced, stack.changedCents), [priced, stack.changedCents]);

  // ── scanning ─────────────────────────────────────────────────────────────
  const said = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = useCallback((text: string) => {
    setScanNote(text);
    clearTimeout(said.current);
    said.current = setTimeout(() => setScanNote(null), 4000);
  }, []);
  useEffect(() => () => clearTimeout(said.current), []);

  /** One more of a card; D2: up to the quantity the seller holds. */
  const addScanned = useCallback(
    (token: string) => {
      const known = byTokenRef.current.get(token);
      const held = known?.state === "card" ? known.available : undefined;
      const outcome = addSticker(token, held);
      if (outcome === "none_left") {
        const players = known?.state === "card" ? playerNames(known.card) : "";
        const name = known?.state === "card" ? `${players ? `${players} ` : ""}#${known.card.cardNumber}` : "this card";
        say(`That's all the seller has of ${name}.`);
      }
      else if (outcome === "full") say("Your stack is full.");
      else setScanNote(null);
    },
    [addSticker, say],
  );

  const handleScan = useCallback(
    async (link: ScannedLink) => {
      if (link.kind === "amt") {
        addExtra(Math.round(link.dollars * 100));
        return;
      }
      // A sticker for this seller adds; another seller's goes to their stack.
      if (link.username === username) {
        addScanned(link.token);
        return;
      }
      const owner = await convex.query(api.inPersonSales.stickerOwner, { token: link.token }).catch(() => null);
      if (owner && owner.username !== username) {
        navigate(`/u/${owner.username}/sale?sku=${link.token}`);
        return;
      }
      addScanned(link.token);
    },
    [addExtra, addScanned, convex, navigate, username],
  );
  const closeScanner = useCallback(() => setScannerOpen(false), []);

  // ── the link's own `sku` and `amt`, taken once and stripped ──────────────
  const params = new URLSearchParams(location.search);
  const skuRaw = params.get("sku");
  const amtRaw = params.get("amt");
  const skuLink = skuRaw
    ? parseScannedLink(`https://neonbinder.io/u/${username}/sale?sku=${encodeURIComponent(skuRaw)}`)
    : null;
  const skuToken = skuLink?.kind === "sticker" ? skuLink.token : null;
  // The sticker's owner now: a seller who changed their username still gets the scan (the redirect).
  const owner = useQuery(api.inPersonSales.stickerOwner, skuToken ? { token: skuToken } : "skip");
  const consumedRef = useRef<string | null>(null);

  const consume = useEffectEvent(() => {
    if (skuRaw === null && amtRaw === null) {
      consumedRef.current = null;
      return;
    }
    const key = `${amtRaw ?? ""}|${skuRaw ?? ""}`;
    if (consumedRef.current === key) return;
    if (skuToken && owner === undefined) return; // wait for the owner's answer
    consumedRef.current = key;
    const amt = amtRaw !== null ? parseScannedLink(`https://neonbinder.io/?amt=${encodeURIComponent(amtRaw)}`) : null;
    if (skuToken && owner && owner.username !== username) {
      const carry = amt?.kind === "amt" ? `&amt=${encodeURIComponent(amtRaw!)}` : "";
      navigate(`/u/${owner.username}/sale?sku=${skuToken}${carry}`, { replace: true });
      return;
    }
    // Jason: old `?amt=` links "keep working", as an Extra row.
    if (amt?.kind === "amt") addExtra(Math.round(amt.dollars * 100));
    if (skuToken) addScanned(skuToken);
    // Consumed, then stripped with `replace`: a refresh never adds them again.
    const rest = new URLSearchParams(location.search);
    rest.delete("sku");
    rest.delete("amt");
    const search = rest.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true });
  });
  useEffect(() => {
    consume();
  }, [skuRaw, amtRaw, owner]);

  // ── removing, with an undo ───────────────────────────────────────────────
  const [notice, setNotice] = useState<Notice | null>(null);
  const lastNoticeId = useRef(0);
  // The toast waits while the pointer rests on it or the keyboard is in it, so Undo is never
  // taken away mid-reach (WCAG 2.2.1). The collection page's own line holds the same way.
  const held = useNoticeHold();
  useEffect(() => {
    if (!notice || held) return;
    const { id } = notice;
    const t = setTimeout(() => setNotice((prev) => (prev?.id === id ? null : prev)), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice, held]);

  const rowName = (row: StackRowData): string => {
    if (row.kind === "extra") return `Extra ${formatDollars(row.cents)}`;
    const entry = byToken.get(row.token);
    if (entry?.state !== "card") return "card";
    const players = playerNames(entry.card);
    return `${players ? `${players} ` : ""}#${entry.card.cardNumber}`;
  };

  // After a removal the Remove button the keyboard was on is gone: focus goes to the next row's
  // Remove (the previous row's at the end of the list), and to Scan a card when nothing is left.
  const afterRemove = useRef<{ key: string | null } | null>(null);
  useEffect(() => {
    const pending = afterRemove.current;
    if (!pending) return;
    afterRemove.current = null;
    const next = pending.key
      ? document.querySelector<HTMLElement>(`[data-remove-row="${CSS.escape(pending.key)}"]`)
      : null;
    (next ?? scanRef.current)?.focus();
  }, [rows]);

  const remove = (key: string) => {
    const at = views.findIndex((v) => v.key === key);
    const removed = removeRow(key);
    if (!removed) return;
    afterRemove.current = { key: views[at + 1]?.key ?? views[at - 1]?.key ?? null };
    const { row, index } = removed;
    setNotice({
      id: ++lastNoticeId.current,
      message: `Removed ${rowName(row)}`,
      undo: () => restoreRow(row, index),
    });
  };
  const undoRemove = () => {
    notice?.undo?.();
    setNotice({ id: ++lastNoticeId.current, message: "Undone." });
  };

  // ── paying ───────────────────────────────────────────────────────────────
  const links = useMemo(() => paymentLinks(profile, totals.totalCents / 100), [profile, totals.totalCents]);

  const receiptLines = (): ReceiptLine[] =>
    views.flatMap((v): ReceiptLine[] => {
      if (v.kind === "extra") {
        return [{ key: v.key, label: `Extra ${formatDollars(v.cents)}`, detail: null, quantity: 1, cents: totals.rowCents[v.key] ?? v.cents }];
      }
      if (v.kind !== "card") return [];
      const players = playerNames(v.entry.card);
      return [
        {
          key: v.key,
          label: `${players ? `${players} ` : ""}#${v.entry.card.cardNumber}`,
          detail: setAndVariant(v.entry.card),
          quantity: v.quantity,
          cents: totals.rowCents[v.key] ?? 0,
        },
      ];
    });

  /**
   * The pay tap. Jason: payment apps "still ... done more 'by hand'", so the
   * link opens in this same tap: `window.open` stays synchronous inside the
   * click (a popup blocker only allows a window opened by the tap itself), and
   * `record` is fired without being awaited first. A stack of only Extra rows
   * records nothing (S2).
   */
  const pay = (method: PayMethod, href?: string) => {
    const cartId = stack.cartId;
    const lines = priced.filter((p) => p.sticker).map((p) => ({ token: p.key, quantity: p.quantity }));
    let answer: ReceiptAnswer = "none";
    if (lines.length > 0) {
      answer = "sending";
      void record({
        username,
        cartId,
        lines,
        method,
        expectedListCents: totals.stickerListCents,
        ...(totals.changed ? { agreedCents: totals.stickerAgreedCents } : {}),
      }).then(
        (result) =>
          stack.setReceiptAnswer(
            cartId,
            result.state === "refused"
              ? result.reason === "too_many_waiting" || result.reason === "prices_changed"
                ? result.reason
                : "failed"
              : result.state,
            result.state === "refused" ? undefined : result.orderNo,
          ),
        () => stack.setReceiptAnswer(cartId, "failed"),
      );
    }
    if (href) window.open(href, "_blank", "noopener,noreferrer");
    const receipt: ReceiptData = { cartId, method, cents: totals.totalCents, lines: receiptLines(), answer };
    stack.setReceipt(receipt);
    setSheetOpen(false);
    navigate({ pathname: location.pathname, search: "?view=paid" });
  };

  const showReceipt = view === "paid";
  const receipt = stack.receipt;
  const live = useQuery(
    api.inPersonSales.cartStatus,
    showReceipt && receipt && (receipt.answer === "pending" || receipt.answer === "paid")
      ? { username, cartId: receipt.cartId }
      : "skip",
  );
  // A new view starts without the last view's toast ("Undone." must not follow the buyer onto the receipt).
  const [noticeView, setNoticeView] = useState(showReceipt);
  if (noticeView !== showReceipt) {
    setNoticeView(showReceipt);
    setNotice(null);
  }
  // No receipt to show (a pasted link, a cleared stack): back to the stack.
  useEffect(() => {
    if (showReceipt && !receipt) navigate(stackPath, { replace: true });
  }, [showReceipt, receipt, navigate, stackPath]);

  // Leaving the receipt for the stack: the receipt's buttons are gone, so the keyboard starts at "Your stack".
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingNext = useRef(false);
  useEffect(() => {
    if (showReceipt || !headingNext.current) return;
    headingNext.current = false;
    headingRef.current?.focus();
  }, [showReceipt]);
  const backToStack = () => {
    headingNext.current = true;
    navigate(stackPath, { replace: true });
  };
  const startNew = () => {
    stack.startNew();
    setNotice(null);
    backToStack();
  };

  const color1 = profile.brandColor1 ?? "#0a0a0a";
  const color2 = profile.brandColor2 ?? "#1a1a2e";
  const name = profile.displayName ?? profile.username;
  useDocumentTitle(`${showReceipt ? "Paid" : "Your stack"} · ${name}`);

  return (
    <div data-theme="dark" className="flex min-h-screen flex-col bg-surface text-ink">
      {/* The seller's brand lives on this band and nowhere else. */}
      <header style={{ backgroundImage: `linear-gradient(135deg, ${color1}, ${color2})` }} className="bg-surface px-4 py-5">
        <div className="mx-auto flex max-w-md items-center gap-3">
          {profile.photoUrl && (
            <img src={profile.photoUrl} alt="" className="size-12 shrink-0 rounded-full border-2 border-ink/40 object-cover" />
          )}
          <p className="min-w-0 rounded-full bg-surface/75 px-4 py-2 text-lg font-semibold wrap-anywhere text-ink">{name}</p>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md flex-1">
        {showReceipt ? (
          receipt && (
            <Receipt
              receipt={receipt}
              live={live}
              onBackToStack={backToStack}
              onStartNew={startNew}
            />
          )
        ) : (
          <>
            <div className="px-4 pt-6 pb-3">
              <h1 ref={headingRef} tabIndex={-1} className="rounded-sm text-2xl font-bold text-ink focus-outline">
                Your stack
              </h1>
              <p role="status" className="min-h-5 text-sm text-ink-2">
                {scanNote}
              </p>
            </div>

            {rows.length === 0 ? (
              <div className="mx-4 flex flex-col items-start gap-4 rounded-lg border border-panel-rule bg-panel p-5 shadow-offset">
                <p className="text-ink">Nothing in the stack yet.</p>
                <NeonButton ref={scanRef} type="button" variant="secondary" onClick={() => setScannerOpen(true)}>
                  Scan a card
                </NeonButton>
              </div>
            ) : (
              <ul className="space-y-3 px-4">
                {views.map((v) => (
                  <StackRow
                    key={v.key}
                    view={v.kind === "card" ? { ...v, cents: totals.rowCents[v.key] ?? 0 } : v.kind === "extra" ? { ...v, cents: totals.rowCents[v.key] ?? v.cents } : v}
                    onRemove={() => remove(v.key)}
                  />
                ))}
              </ul>
            )}
          </>
        )}

        <SaleFooter profile={profile} />
      </main>

      {/* The undo toast sits above the dock (the dock publishes its height) and comes before it in the tab order. */}
      <div
        className="pointer-events-none fixed inset-x-4 z-40 mx-auto max-w-md"
        style={{ bottom: "calc(var(--sale-dock-height, 0px) + 0.75rem)" }}
      >
        <div className="pointer-events-auto">
          <NoticeLine notice={notice} onUndo={undoRemove} onDismiss={() => setNotice(null)} />
        </div>
      </div>

      {!showReceipt && rows.length > 0 && (
        <StackDock
          totalCents={totals.totalCents}
          listCents={totals.listCents}
          changed={totals.changed}
          waiting={waiting}
          scanRef={scanRef}
          payRef={payRef}
          tooLow={(cents) => offerTooLow(priced, cents)}
          onUseTotal={(cents) => stack.setChangedCents(cents === totals.listCents ? null : cents)}
          onBackToList={() => stack.setChangedCents(null)}
          onScan={() => setScannerOpen(true)}
          onPay={() => setSheetOpen(true)}
        />
      )}

      {sheetOpen && <PaySheet links={links} opener={payRef} onPick={pay} onClose={() => setSheetOpen(false)} />}
      <QrScannerModal isOpen={scannerOpen} onClose={closeScanner} onScan={handleScan} opener={scanRef} />
    </div>
  );
}
