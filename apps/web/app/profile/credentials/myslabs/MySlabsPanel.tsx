import { useEffect, useId, useRef, useState, type ChangeEvent, type RefObject } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { api } from "@/convex/_generated/api";
import NeonButton from "@/components/modules/NeonButton";
import CopyButton from "@/components/modules/CopyButton";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import { Input } from "@/components/primitives/Input";
import { Switch } from "@/components/primitives/Switch";
import {
  CONSENT_HEADING,
  MYSLABS_CONSENT_LINE,
  MYSLABS_KEYS_URL,
  MYSLABS_NAME,
  pausedLine,
  sellerConflictLine,
} from "@/lib/marketplace/listing-copy";
import { centsToField, parseDollars } from "@/lib/marketplace/myslabs-money";
import { refusalSentence } from "../ebay/refusal";

/**
 * Profile → Credentials → MySlabs (NEO-749). MySlabs connects with one API key
 * the seller copies from their own MySlabs account (NB never goes and gets it:
 * the panel only says where it lives). The key is pasted once, masked, and
 * goes straight to the server; the panel never shows a stored key, only that
 * one is saved, and "Replace key" asks for the whole key again.
 *
 * Beside the connection, in the same panel: the three things the seller sets
 * for every slab NB makes (the lowest price it lists at, whether offers are
 * on, the one shipping amount), shown connected or not (before the key is
 * saved they sit above the key field, because connecting starts listing), and,
 * once connected, the webhook URL to copy into their MySlabs profile so sales
 * reach NB right away.
 *
 * Connection states, in the order the server decides them: not hooked up on
 * this NeonBinder, paused for everyone, the seller account in use by another
 * NB account, the key stopped working, connected, not connected. Every
 * refusal is an alert, the server's own sentence when it sent one; progress
 * is a polite status. A disconnect that couldn't take every slab down says how
 * many are still up, in an alert.
 *
 * Focus: after a key is saved, the heading (the field it came from is gone);
 * after Replace key, the field (and back to Replace key from Keep current key);
 * after disconnecting, the field; after backing out of the Disconnect confirm,
 * Disconnect. While the confirm is up the page
 * behind it is inert.
 */

type Connection = FunctionReturnType<typeof api.myslabsConnect.connectionState>;

type Phase =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; error: string }
  /** Disconnected; `notEnded` slabs couldn't be taken down. */
  | { kind: "disconnected"; notEnded: number };

const NOT_CONFIGURED_LINE = `${MYSLABS_NAME} isn't hooked up on this NeonBinder yet.`;
const SAVE_FAILED = `Couldn't reach ${MYSLABS_NAME} to save your key. Give it another try.`;
const DISCONNECT_FAILED = `Couldn't disconnect from ${MYSLABS_NAME}. Give it another try.`;
const KEY_MISSING = `Paste your ${MYSLABS_NAME} key first.`;
const AMOUNT_HINT = "Enter a dollar amount, like 10 or 12.50.";

/** The alert after a disconnect that couldn't take every NB slab down. */
function notEndedLine(n: number): string {
  const slabs = n === 1 ? "1 NeonBinder slab is" : `${n} NeonBinder slabs are`;
  const them = n === 1 ? "it" : "them";
  return `Disconnected, but ${slabs} still up on ${MYSLABS_NAME} and we couldn't take ${them} down. End ${them} on ${MYSLABS_NAME} so nothing sells that you no longer have.`;
}

const SECTION = "flex flex-col gap-4 rounded-md border border-rule p-4 sm:p-5";
const NOTE = "text-sm text-ink-3";
/** A live line: out of the flow while empty, in the accessibility tree always. */
const LIVE = "text-sm empty:absolute";
const LINK =
  "inline-flex min-h-6 items-center gap-1 rounded-sm py-0.5 text-sm font-medium text-neon-blue-text underline focus-outline max-sm:min-h-11";
const NOTICE = "rounded-md border border-notice-warn-rule bg-notice-warn-bg p-3 text-sm text-notice-warn-ink";

export default function MySlabsPanel({
  onHoldChange,
}: {
  /**
   * True while a key is being saved, the Disconnect confirm is up or a
   * disconnect is running: the page keeps this panel and its platform tabs
   * still until it settles, so neither a tab nor Back can unmount it
   * mid-request and drop what it has to say.
   */
  onHoldChange?: (holding: boolean) => void;
} = {}) {
  const connection = useQuery(api.myslabsConnect.connectionState, {});
  const saveKey = useAction(api.myslabsConnect.saveKey);
  const disconnect = useAction(api.myslabsConnect.disconnect);

  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [keyText, setKeyText] = useState("");
  const [keyError, setKeyError] = useState<string | undefined>(undefined);
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  // Settings typed but not saved yet. The settings section moves from above the
  // key field to under the connection once the key is saved, so it is rebuilt
  // there: this keeps what the seller typed from vanishing with it.
  const [settingsDraft, setSettingsDraft] = useState<SettingsDraft | null>(null);

  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLButtonElement>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);
  /** Backed out of the confirm: Disconnect gets focus back once the page is live again. */
  const restoreDisconnect = useRef(false);
  /** Where focus goes once the page has drawn what just happened. */
  const focusNext = useRef<null | "heading" | "key" | "replace">(null);

  const saving = phase.kind === "saving";
  const holding = saving || confirming || disconnecting;
  useEffect(() => {
    onHoldChange?.(holding);
  }, [holding, onHoldChange]);
  // Unmounting lets go, whatever it was holding.
  useEffect(() => () => onHoldChange?.(false), [onHoldChange]);

  const connected = connection?.connected === true;
  const keyShows = replacing || !connected;
  useEffect(() => {
    const next = focusNext.current;
    if (next === "heading" && ((phase.kind === "saved" && connected) || phase.kind === "disconnected")) {
      focusNext.current = null;
      headingRef.current?.focus();
    } else if (next === "key" && keyRef.current) {
      focusNext.current = null;
      keyRef.current.focus();
    } else if (next === "replace" && replaceRef.current) {
      focusNext.current = null;
      replaceRef.current.focus();
    }
    // A target that isn't in the page and can't come into it in this state
    // doesn't wait: left pending, it would pull focus later, when something
    // unrelated (a pause lifting) finally draws it.
    if (focusNext.current !== null && !focusCanLand(focusNext.current, phase, connection)) focusNext.current = null;
  }, [phase, connected, keyShows, connection]);

  useEffect(() => {
    if (!confirming && restoreDisconnect.current) {
      restoreDisconnect.current = false;
      disconnectRef.current?.focus();
    }
  }, [confirming]);

  const submitKey = async () => {
    if (saving) return;
    const key = keyText.trim();
    if (!key) {
      setKeyError(KEY_MISSING);
      keyRef.current?.focus();
      return;
    }
    setKeyError(undefined);
    setPhase({ kind: "saving" });
    try {
      const answer = await saveKey({ key });
      if (answer.ok) {
        // The key has done its job: nothing here holds it any longer.
        setKeyText("");
        setReplacing(false);
        focusNext.current = "heading";
        setPhase({ kind: "saved" });
      } else {
        setPhase({ kind: "error", error: answer.error });
      }
    } catch (error) {
      setPhase({ kind: "error", error: refusalSentence(error) ?? SAVE_FAILED });
    }
  };

  const confirmDisconnect = async () => {
    setDisconnecting(true);
    setDisconnectError(null);
    try {
      const answer = await disconnect({});
      if (!answer.ok) {
        setDisconnectError(DISCONNECT_FAILED);
        return;
      }
      // The key field is where focus goes, unless this state draws no key form
      // (paused for everyone): then the heading, which is always there.
      focusNext.current = connection?.configured && !connection.paused ? "key" : "heading";
      setConfirming(false);
      setReplacing(false);
      setKeyText("");
      setPhase({ kind: "disconnected", notEnded: answer.notEnded });
    } catch {
      setDisconnectError(DISCONNECT_FAILED);
    } finally {
      setDisconnecting(false);
    }
  };

  const openReplace = () => {
    setPhase({ kind: "idle" });
    focusNext.current = "key";
    setReplacing(true);
  };
  const closeReplace = () => {
    setReplacing(false);
    setKeyText("");
    setKeyError(undefined);
    focusNext.current = "replace";
  };

  const testMode = connection?.testMode === true;
  const disconnectButton = (
    <NeonButton
      ref={disconnectRef}
      type="button"
      variant="negative"
      outline
      onClick={() => {
        setDisconnectError(null);
        setConfirming(true);
      }}
      className="max-sm:min-h-11"
    >
      Disconnect {MYSLABS_NAME}
    </NeonButton>
  );
  const keyForm = (
    <KeyForm
      value={keyText}
      onChange={(next) => {
        setKeyText(next);
        if (keyError) setKeyError(undefined);
      }}
      error={keyError}
      busy={saving}
      onSubmit={() => void submitKey()}
      keyRef={keyRef}
      onKeep={replacing ? closeReplace : undefined}
    />
  );

  const settingsSection = connection?.configured ? (
    <SettingsSection settings={connection.settings} draft={settingsDraft} onDraft={setSettingsDraft} />
  ) : null;
  // Not connected with a key form drawn: the settings sit above it, inside the body.
  const settingsAboveKey = connection?.configured === true && !connection.paused && !connection.connected;

  let body = null;
  if (connection === undefined) {
    body = (
      <p role="status" className="text-sm text-ink-3">
        Checking your {MYSLABS_NAME} connection…
      </p>
    );
  } else if (!connection.configured) {
    body = <p className="text-sm text-ink-2">{NOT_CONFIGURED_LINE}</p>;
  } else if (connection.paused) {
    body = (
      <div className="space-y-4">
        <p className={NOTICE}>{pausedLine(MYSLABS_NAME)}</p>
        {connection.connected && disconnectButton}
      </div>
    );
  } else if (connection.connected && connection.sellerConflict) {
    body = (
      <div className="space-y-4">
        <p className={NOTICE}>{sellerConflictLine(MYSLABS_NAME)}</p>
        <p className="text-sm text-ink-2">
          Disconnect it here, then add the key for the {MYSLABS_NAME} seller account that belongs to you.
        </p>
        {disconnectButton}
      </div>
    );
  } else if (connection.connected && connection.needsReauth) {
    body = (
      <div className="space-y-4">
        <p className={NOTICE}>
          <strong className="block">Your {MYSLABS_NAME} key stopped working.</strong>
          Nothing goes up or comes in until you add it again. Your settings stay saved.
        </p>
        <KeySource />
        {keyForm}
        {disconnectButton}
      </div>
    );
  } else if (connection.connected) {
    body = (
      <div className="space-y-4">
        <p className="text-lg text-ink">Rockin&apos; on {MYSLABS_NAME}.</p>
        <p className="text-sm text-ink-2">
          Cards in your listed boxes that meet your minimum price go up on {MYSLABS_NAME}, and sales land in Inventory, under
          Sales. Disconnecting stops both.
        </p>
        {replacing ? (
          <>
            <KeySource />
            {keyForm}
          </>
        ) : (
          <div className="flex flex-col gap-3 sm:flex-row">
            <NeonButton
              ref={replaceRef}
              type="button"
              variant="secondary"
              outline
              onClick={openReplace}
              className="max-sm:min-h-11"
            >
              Replace key
            </NeonButton>
            {disconnectButton}
          </div>
        )}
      </div>
    );
  } else {
    body = (
      <div className="space-y-4">
        <p className="text-base text-ink">Connect your {MYSLABS_NAME} seller account with its API key.</p>
        {/* Above the key: connecting starts listing, so the minimum, offers and shipping are set first. */}
        {settingsSection}
        <KeySource />
        <p className={NOTICE}>
          <strong className="block">{CONSENT_HEADING}</strong>
          {MYSLABS_CONSENT_LINE}
        </p>
        {keyForm}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Inert while the confirm is up: only the dialog can be reached. */}
      <div className="space-y-6" inert={confirming || undefined}>
        <section aria-labelledby={headingId} className="flex flex-col gap-4">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="rounded-sm text-xl font-semibold text-ink focus-outline"
          >
            {MYSLABS_NAME}
          </h2>
          {testMode && (
            <p className="text-sm text-ink-3">
              Test mode: this NeonBinder talks to a stand-in {MYSLABS_NAME}, so nothing lists for real.
            </p>
          )}
          {body}
          {/* What just happened: always mounted, so it speaks when it fills. */}
          <PhaseLine
            phase={phase}
            connected={connected && !connection?.needsReauth && !connection?.paused && !connection?.sellerConflict}
          />
        </section>

        {!settingsAboveKey && settingsSection}
        {connection?.webhookUrl != null && <WebhookSection url={connection.webhookUrl} />}
      </div>

      {confirming && (
        <ConfirmDialog
          title={`Disconnect ${MYSLABS_NAME}?`}
          description={`We take down every ${MYSLABS_NAME} slab NeonBinder put up and stop bringing sales in. Slabs you made on ${MYSLABS_NAME} yourself stay untouched. Your cards and boxes stay right here.`}
          confirmLabel="Yes, disconnect"
          busyLabel="Disconnecting…"
          busy={disconnecting}
          error={disconnectError}
          onConfirm={() => void confirmDisconnect()}
          onCancel={() => {
            restoreDisconnect.current = true;
            setConfirming(false);
          }}
        />
      )}
    </div>
  );
}

/**
 * Whether the focus target a pending move names can still draw, going by the
 * connection the page last heard. Unknown or in-between (the query hasn't
 * caught up with an action yet) counts as "can", so the move waits for it.
 */
function focusCanLand(target: "heading" | "key" | "replace", phase: Phase, connection: Connection | undefined): boolean {
  if (connection === undefined) return true;
  switch (target) {
    case "heading":
      return phase.kind === "saved" || phase.kind === "disconnected";
    case "key":
      return connection.configured && !connection.paused;
    case "replace":
      return connection.connected && !connection.paused && !connection.sellerConflict && !connection.needsReauth;
  }
}

/** `connected`: the key is saved and live now, so "Key saved" is still true. */
function PhaseLine({ phase, connected }: { phase: Phase; connected: boolean }) {
  const error = phase.kind === "error" || (phase.kind === "disconnected" && phase.notEnded > 0);
  let text = "";
  if (phase.kind === "saving") text = `Checking your key with ${MYSLABS_NAME}…`;
  else if (phase.kind === "saved") text = connected ? `Key saved. ${MYSLABS_NAME} is connected.` : "";
  else if (phase.kind === "disconnected")
    text =
      phase.notEnded > 0
        ? notEndedLine(phase.notEnded)
        : `Disconnected from ${MYSLABS_NAME}. Every slab NeonBinder put up there is down.`;
  else if (phase.kind === "error") text = phase.error;
  // `empty:absolute`: out of the flow while empty (still in the tree, so it
  // speaks when it fills), so it leaves no phantom gap at the card's foot.
  return (
    <p
      key={error ? "error" : "ok"}
      role={error ? "alert" : "status"}
      aria-live={error ? undefined : "polite"}
      className={`text-sm empty:absolute ${error ? "text-neon-pink-text" : phase.kind === "saved" ? "text-neon-green-text" : "text-ink-3"}`}
    >
      {text}
    </p>
  );
}

/** Where the key comes from, and that NB never goes and gets it. */
function KeySource() {
  return (
    <div className="space-y-1">
      <p className="text-sm text-ink-2">
        Copy your key from {MYSLABS_NAME} and paste it below. NeonBinder never fetches it for you, and you need an Approved
        Seller account.
      </p>
      <a href={MYSLABS_KEYS_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
        Find your key on {MYSLABS_NAME}
        <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-4 w-4" />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </div>
  );
}

function KeyForm({
  value,
  onChange,
  error,
  busy,
  onSubmit,
  keyRef,
  onKeep,
}: {
  value: string;
  onChange: (next: string) => void;
  error: string | undefined;
  busy: boolean;
  onSubmit: () => void;
  keyRef: RefObject<HTMLInputElement | null>;
  /** Replacing a saved key: the way back out without changing it. */
  onKeep?: () => void;
}) {
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <Input
        ref={keyRef}
        label={`${MYSLABS_NAME} key`}
        type="password"
        className="min-h-11"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        aria-required="true"
        error={error}
      />
      <div className="flex flex-col gap-3 sm:flex-row">
        <NeonButton
          type="submit"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          className="max-sm:min-h-11"
        >
          {busy ? "Saving key…" : "Save key"}
        </NeonButton>
        {onKeep && (
          <NeonButton
            type="button"
            variant="negative"
            outline
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onKeep();
            }}
            className="max-sm:min-h-11"
          >
            Keep current key
          </NeonButton>
        )}
      </div>
    </form>
  );
}

/** What the seller typed in the two amount fields and hasn't saved. */
type SettingsDraft = { minimum: string; shipping: string };

type FormLine = { kind: "saving" | "saved" | "error"; text: string } | null;

/**
 * What the seller sets for every slab NB makes: offers (a switch that flips at
 * once, an optimistic update on the connection state, rolled back with an
 * alert when the save fails), and the lowest price NB lists at and the one
 * shipping amount (a form; Enter in either saves). Every change re-queues the
 * slabs on the server.
 */
function SettingsSection({
  settings,
  draft,
  onDraft,
}: {
  settings: Connection["settings"];
  /** Unsaved amounts from a section that was rebuilt (see the panel); read once, on mount. */
  draft: SettingsDraft | null;
  onDraft: (draft: SettingsDraft | null) => void;
}) {
  const headingId = useId();
  const switchId = useId();
  const setMinimum = useMutation(api.myslabsConnect.setMinimum);
  const setShipping = useMutation(api.myslabsConnect.setShipping);
  const setOffers = useMutation(api.myslabsConnect.setOffers).withOptimisticUpdate((local, args) => {
    const current = local.getQuery(api.myslabsConnect.connectionState, {});
    if (!current) return;
    local.setQuery(api.myslabsConnect.connectionState, {}, {
      ...current,
      settings: { ...current.settings, allowOffers: args.on },
    });
  });

  const [offersFailed, setOffersFailed] = useState(false);
  const flip = async (on: boolean) => {
    setOffersFailed(false);
    try {
      await setOffers({ on });
    } catch {
      setOffersFailed(true);
    }
  };

  const [minimum, setMinimumText] = useState(draft?.minimum ?? centsToField(settings.minimumCents));
  const [shipping, setShippingText] = useState(draft?.shipping ?? centsToField(settings.shippingCents));
  const [dirty, setDirty] = useState(draft !== null);
  const [seen, setSeen] = useState(`${settings.minimumCents}|${settings.shippingCents}`);
  const [errors, setErrors] = useState<{ minimum?: string; shipping?: string }>({});
  const [line, setLine] = useState<FormLine>(null);
  const busy = line?.kind === "saving";
  const minimumRef = useRef<HTMLInputElement>(null);
  const shippingRef = useRef<HTMLInputElement>(null);
  const focusField = useRef<HTMLInputElement | null>(null);

  // What's saved changed (a save from another tab): refill, unless the seller is mid-edit.
  const key = `${settings.minimumCents}|${settings.shippingCents}`;
  if (key !== seen) {
    setSeen(key);
    if (!dirty) {
      setMinimumText(centsToField(settings.minimumCents));
      setShippingText(centsToField(settings.shippingCents));
    }
  }

  // After the errors render (aria-invalid and the message on the field), focus the first.
  useEffect(() => {
    focusField.current?.focus();
    focusField.current = null;
  }, [errors]);

  const edit = (field: "minimum" | "shipping", set: (v: string) => void) => (e: ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    setDirty(true);
    onDraft({
      minimum: field === "minimum" ? e.target.value : minimum,
      shipping: field === "shipping" ? e.target.value : shipping,
    });
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const submit = async () => {
    if (busy) return;
    const minimumCents = parseDollars(minimum);
    const shippingCents = parseDollars(shipping);
    if (minimumCents === null || shippingCents === null) {
      focusField.current = minimumCents === null ? minimumRef.current : shippingRef.current;
      setErrors({
        ...(minimumCents === null ? { minimum: AMOUNT_HINT } : {}),
        ...(shippingCents === null ? { shipping: AMOUNT_HINT } : {}),
      });
      setLine(null);
      return;
    }
    setErrors({});
    setLine({ kind: "saving", text: "Saving…" });
    try {
      if (minimumCents !== settings.minimumCents) await setMinimum({ cents: minimumCents });
      if (shippingCents !== settings.shippingCents) await setShipping({ cents: shippingCents });
      setMinimumText(centsToField(minimumCents));
      setShippingText(centsToField(shippingCents));
      setDirty(false);
      onDraft(null);
      setLine({ kind: "saved", text: "Saved. These apply to every slab NeonBinder makes." });
    } catch (error) {
      setLine({ kind: "error", text: refusalSentence(error) ?? `That didn't save. Give it another try.` });
    }
  };

  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <h3 id={headingId} className="text-lg font-semibold text-ink">
        Listing settings
      </h3>
      <div className="space-y-1">
        {/* The whole row is the label: a 44px target, and the switch's name. */}
        <label htmlFor={switchId} className="flex min-h-11 cursor-pointer items-center gap-3">
          <Switch id={switchId} checked={settings.allowOffers} onCheckedChange={(on) => void flip(on)} />
          <span className="text-sm font-medium text-ink">Take offers</span>
        </label>
        <p
          key={offersFailed ? "failed" : "ok"}
          role={offersFailed ? "alert" : "status"}
          aria-live={offersFailed ? undefined : "polite"}
          className={`${LIVE} ${offersFailed ? "text-neon-pink-text" : "text-ink-3"}`}
        >
          {offersFailed ? "That didn't save, so offers are back how they were. Give it another try." : ""}
        </p>
      </div>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            ref={minimumRef}
            label="Minimum price ($)"
            className="min-h-11"
            value={minimum}
            onChange={edit("minimum", setMinimumText)}
            inputMode="decimal"
            autoComplete="off"
            aria-required="true"
            error={errors.minimum}
          />
          <Input
            ref={shippingRef}
            label="Shipping ($)"
            className="min-h-11"
            value={shipping}
            onChange={edit("shipping", setShippingText)}
            inputMode="decimal"
            autoComplete="off"
            aria-required="true"
            error={errors.shipping}
          />
        </div>
        <NeonButton
          type="submit"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          className="self-start max-sm:min-h-11"
        >
          {busy ? "Saving…" : "Save settings"}
        </NeonButton>
        <p
          key={line?.kind === "error" ? "error" : "ok"}
          role={line?.kind === "error" ? "alert" : "status"}
          aria-live={line?.kind === "error" ? undefined : "polite"}
          className={`${LIVE} ${line?.kind === "error" ? "text-neon-pink-text" : "text-ink-3"}`}
        >
          {line?.kind === "saving" ? "" : (line?.text ?? "")}
        </p>
      </form>
    </section>
  );
}

/** The seller's own webhook address, to paste into their MySlabs profile so sales come in right away. */
function WebhookSection({ url }: { url: string }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <div className="space-y-1">
        <h3 id={headingId} className="text-lg font-semibold text-ink">
          Webhook
        </h3>
        <p className={NOTE}>
          Paste this into your {MYSLABS_NAME} profile so sales reach NeonBinder right away. It&apos;s yours alone, so keep it
          private.
        </p>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <Input
            label="Webhook URL"
            className="min-h-11"
            value={url}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="flex flex-col gap-1 sm:pb-2.5">
          <CopyButton
            tone="blue"
            value={url}
            copyLabel="Copy webhook URL"
            copiedMessage="Webhook URL copied."
            failedMessage="Couldn't copy. Select the URL and copy it by hand."
          >
            Copy
          </CopyButton>
        </div>
      </div>
    </section>
  );
}
